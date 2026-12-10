'use strict';
// 2026-10-05 (the director's screenshot: a raw "API rate limit exceeded" block under four rows): GitHub's unauthenticated budget is 60 calls an hour for a whole
// internet connection, so every call is now remembered on disk with its ETag (a repeat sends If-None-Match, and a 304 does not count against the budget), an answer
// younger than 6 hours is used without asking at all, the remaining budget is read from every answer (below 10 left, optional lookups such as release dates stop so the
// budget stays for the downloads a person clicks), and an error that reaches the page is one plain sentence (friendlyError), never GitHub's own JSON.
//
// Resolves a Hub catalog entry's `external_url` (a GitHub release tag page or a bare releases
// page) to a real release + its downloadable asset(s), via GitHub's own REST API -- no token, so
// every call below counts against GitHub's unauthenticated 60-requests-an-hour budget. That's a
// real, disclosed constraint: this app makes at most one or two of these calls per plugin that
// actually has an update, not per plugin checked (the catalog itself is fetched separately, via
// catalog.js's own codeload-zip approach, which doesn't touch this budget at all).

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const dataDir = require('./data-dir');
const { compareVersions } = require('./version-compare');
const { downloadToFile } = require('./download-file');

const ARCHIVE_EXT_RE = /\.(7z|zip|rar)$/i;

// ---- what GitHub told us about the budget, and what was already asked ----
const FRESH_MS = 6 * 60 * 60 * 1000; // an answer younger than this is used without asking
const RECHECK_MS = 10 * 60 * 1000; // Check now / a download asks again about any saved answer older than this (free when unchanged)
const HUB_AHEAD_MIN_MS = 60 * 1000; // a Hub that is ahead of GitHub's own answer is not asked about again within a minute of the last ask
const RESERVE = 10; // below this many calls left, optional lookups stop
const NO_RESET_WAIT_MS = 15 * 60 * 1000; // a limit with no reset time: "a little while"
const limit = { remaining: null, resetAt: null }; // from x-ratelimit-remaining / x-ratelimit-reset of the latest answer

// Tests point this at a stand-in (http://127.0.0.1:port); the real one is https://api.github.com.
function apiBase() {
    const url = process.env.MODPACER_GITHUB_API_URL;
    if (!url) return { lib: https, hostname: 'api.github.com', port: undefined };
    const u = new URL(url);
    return { lib: u.protocol === 'http:' ? http : https, hostname: u.hostname, port: u.port || undefined };
}
function cachePath() { return dataDir.dataPath('cache', 'github-releases.json'); }
function readCache() { try { return JSON.parse(fs.readFileSync(cachePath(), 'utf8')) || {}; } catch { return {}; } }
// One entry is saved by reading the file again at that moment, changing only that entry and replacing the file in one step. All of it is synchronous (nothing can
// run in between), so two lookups that overlap each add their own entry and never lose the other's. The new file is written beside the old one and renamed over it,
// so a crash mid-write leaves the old file whole.
function saveEntry(apiPath, entry) {
    try {
        const file = cachePath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const cache = readCache();
        cache[apiPath] = entry;
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
        fs.renameSync(tmp, file);
    } catch { /* a cache that cannot be saved only costs calls */ }
}
function noteHeaders(headers) {
    const remaining = Number(headers['x-ratelimit-remaining']);
    const reset = Number(headers['x-ratelimit-reset']);
    if (Number.isFinite(remaining)) limit.remaining = remaining;
    if (Number.isFinite(reset) && reset > 0) limit.resetAt = reset * 1000;
}
// True while GitHub says nothing is left and the reset time has not come.
function limitedNow() { return limit.remaining === 0 && (!limit.resetAt || Date.now() < limit.resetAt); }
// Optional lookups (release dates) only run while enough of the budget is left for what a person clicks.
function optionalAllowed() { return !limitedNow() && (limit.remaining === null || limit.remaining >= RESERVE); }
// What is already remembered for a path, with no call at all (null when nothing, a 404, or older than maxAgeMs).
function peekCached(apiPath, maxAgeMs = FRESH_MS) {
    const hit = readCache()[apiPath];
    return hit && hit.body && Date.now() - hit.fetchedAt < maxAgeMs ? hit.body : null;
}
// True when an answer (or a remembered 404) younger than 6 hours is on disk: asking again would cost nothing.
function isFresh(apiPath) {
    const hit = readCache()[apiPath];
    return !!hit && Date.now() - hit.fetchedAt < FRESH_MS;
}
// Text from the Hub or GitHub put into a log line: version characters only and at most 60 long, so it can never add a line of its own.
function logSafe(t) { return String(t == null ? '' : t).replace(/[^A-Za-z0-9.+_/-]/g, '?').slice(0, 60); }
function budget() { return { remaining: limit.remaining, resetAt: limit.resetAt }; }
function resetBudgetForTests() { limit.remaining = null; limit.resetAt = null; }

function githubError(message, props) { return Object.assign(new Error(message), { githubApi: true }, props); }
function rateLimitError(resetAt, detail) { return githubError(`GitHub API rate limit reached${detail ? ': ' + detail : ''}`, { statusCode: 403, rateLimited: true, resetAt: resetAt || null }); }

// The one plain sentence for a GitHub failure that reaches a row, a banner or a download (the full text only goes to the log).
function resetTimeText(resetAt) {
    try { return new Date(resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch { return null; }
}
function friendlyError(e) {
    if (e && e.rateLimited) {
        const t = e.resetAt ? resetTimeText(e.resetAt) : null;
        return t ? `GitHub is limiting requests from your internet connection. Try again after ${t}.` : 'GitHub is limiting requests from your internet connection. Try again in a little while.';
    }
    return "Couldn't reach GitHub. Check your internet and try again.";
}

function rawRequest(apiPath, etag) {
    return new Promise((resolve, reject) => {
        const base = apiBase();
        const headers = { 'User-Agent': 'modpacer', Accept: 'application/vnd.github+json' };
        if (etag) headers['If-None-Match'] = etag;
        const req = base.lib.request({ hostname: base.hostname, port: base.port, path: apiPath, method: 'GET', headers }, (res) => {
            const chunks = [];
            res.on('data', (d) => chunks.push(d));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', (e) => { require('./update-log').logRequestFailure(base.hostname, `no answer (${e && e.code ? e.code : 'network error'})`); reject(githubError(`GitHub API request failed: ${e.message}`)); });
        req.setTimeout(20000, () => req.destroy(new Error('timed out')));
        req.end();
    });
}

// One GitHub API call, through the on-disk memory. `optional`: a lookup nobody clicked for (a release date): it never spends the last of the budget, and when it
// cannot run it throws an error with `skipped` set (the caller shows nothing, no error line).
// `maxAgeMs`: a saved answer older than this is asked about again (with its ETag, so an unchanged one is free); default 6 hours. `hubVersion`: the version the Hub
// lists; a saved `latest` answer whose release is OLDER than it is asked about again whatever its age. An early re-ask that fails or is limited keeps the saved answer.
async function apiRequest(apiPath, { optional = false, maxAgeMs = FRESH_MS, hubVersion = null } = {}) {
    const hit = readCache()[apiPath];
    const now = Date.now();
    const answerOf = (h) => { if (h.status === 404) throw githubError('GitHub API request failed (HTTP 404): not found', { statusCode: 404 }); return h.body; };
    const savedVersion = hit && hit.body && hubVersion ? versionOfTag(hit.body.tag_name) : null;
    const hubAhead = !!savedVersion && compareVersions(savedVersion, hubVersion) === 'newer'; // (compareVersions(have, listed) is 'newer' when the listed one is newer)
    const earlyAsk = !!hit && now - hit.fetchedAt < FRESH_MS && ((now - hit.fetchedAt >= maxAgeMs && hit.status !== 404) || (hubAhead && now - hit.fetchedAt >= HUB_AHEAD_MIN_MS)); // would have been used without asking
    if (hit && now - hit.fetchedAt < FRESH_MS && !earlyAsk) return answerOf(hit); // young enough: no call at all
    if (earlyAsk) {
        if (limitedNow() || (optional && !optionalAllowed())) return answerOf(hit);
        try {
            const r = await rawRequest(apiPath, hit.etag);
            noteHeaders(r.headers);
            if (r.status === 304) { saveEntry(apiPath, { ...hit, fetchedAt: now }); return answerOf(hit); }
            if (r.status === 200) {
                const body = JSON.parse(r.text);
                saveEntry(apiPath, { etag: r.headers.etag || null, body, fetchedAt: now });
                if (hubAhead) require('./update-log').logArea('github', `the Hub lists ${logSafe(hubVersion)}, ahead of the saved answer for ${logSafe(apiPath)} (${logSafe(savedVersion)}): saved answer replaced, GitHub now says ${logSafe(versionOfTag(body.tag_name)) || 'unknown'}`);
                return body;
            }
            if (r.status === 404) { saveEntry(apiPath, { status: 404, fetchedAt: now }); return answerOf({ status: 404 }); }
            if (r.status === 429 || (r.status === 403 && (/rate limit/i.test(r.text) || r.headers['x-ratelimit-remaining'] === '0'))) {
                if (!limit.resetAt && r.headers['retry-after']) limit.resetAt = now + Number(r.headers['retry-after']) * 1000;
                limit.remaining = 0;
            }
        } catch (e) { if (e && e.statusCode === 404) throw e; /* a failed early re-ask keeps the saved answer */ }
        return answerOf(hit);
    }
    if (optional && !optionalAllowed()) {
        if (hit) return answerOf(hit); // an older answer is better than none for something nobody clicked
        throw githubError('GitHub lookup skipped (budget reserved for downloads)', { skipped: true, rateLimited: limitedNow(), resetAt: limit.resetAt });
    }
    if (limitedNow()) {
        if (hit) return answerOf(hit);
        throw rateLimitError(limit.resetAt);
    }
    const r = await rawRequest(apiPath, hit && hit.etag);
    noteHeaders(r.headers);
    if (r.status === 304 && hit) { // unchanged: free, and the answer is fresh again
        saveEntry(apiPath, { ...hit, fetchedAt: now });
        return answerOf(hit);
    }
    if (r.status === 200) {
        let body;
        try { body = JSON.parse(r.text); } catch (e) { throw githubError(`GitHub API returned unparseable JSON: ${e.message}`); }
        saveEntry(apiPath, { etag: r.headers.etag || null, body, fetchedAt: now });
        return body;
    }
    if (r.status !== 404) require('./update-log').logRequestFailure(apiBase().hostname, `HTTP ${r.status}`); // a 404 is an ordinary "try the next spelling"
    if (r.status === 404) { // remembered too: a stale link's guessed tags are asked about once per six hours, not every start
        saveEntry(apiPath, { status: 404, fetchedAt: now });
    }
    const rateLimited = r.status === 429 || (r.status === 403 && (/rate limit/i.test(r.text) || r.headers['x-ratelimit-remaining'] === '0'));
    if (rateLimited) {
        if (!limit.resetAt && r.headers['retry-after']) limit.resetAt = now + Number(r.headers['retry-after']) * 1000;
        limit.remaining = 0;
        throw Object.assign(rateLimitError(limit.resetAt || now + NO_RESET_WAIT_MS, r.text.slice(0, 300)), { statusCode: r.status });
    }
    throw githubError(`GitHub API request failed (HTTP ${r.status}): ${r.text.slice(0, 300)}`, { statusCode: r.status });
}

// Parses a GitHub URL into {owner, repo, tag} -- tag is null for a bare "/releases" page (means
// "use the latest release"). Returns null if the URL isn't recognizably GitHub-shaped.
function parseGitHubUrl(url) {
    const m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)(?:\/releases(?:\/tag\/([^/?#]+))?)?/.exec(url || '');
    if (!m) return null;
    return { owner: m[1], repo: m[2].replace(/\.git$/, ''), tag: m[3] ? decodeURIComponent(m[3]) : null };
}

async function resolveRelease(externalUrl, opts) {
    const parsed = parseGitHubUrl(externalUrl);
    if (!parsed) throw new Error(`Not a recognizable GitHub URL: ${externalUrl}`);
    const path = parsed.tag
        ? `/repos/${parsed.owner}/${parsed.repo}/releases/tags/${encodeURIComponent(parsed.tag)}`
        : `/repos/${parsed.owner}/${parsed.repo}/releases/latest`;
    return module.exports.apiRequest(path, opts);
}

// The version a release tag stands for ("v4.1.0", "4.1.0", "v3.9.14-beta25" -> 4.1.0 / 4.1.0 / 3.9.14-beta25), or null when the tag says
// no version at all. Compared with the Hub entry's own version to catch a link that points at a different release.
function versionOfTag(tag) {
    const v = String(tag || '').trim().replace(/^\D*/, '');
    return v && compareVersions(v, v) !== 'unknown' ? v : null;
}

// The release the row's version actually is (the Hub lists a version AND a link; the author can bump one and forget the
// other -- real case: version 4.1.0, link still .../releases/tag/v4.0.1). Resolves `externalUrl` as written, except when it
// is a pinned tag OLDER than `wantedVersion`: then it looks for the release of `wantedVersion` in the same repo (tags
// v<version>, <version>, then releases/latest only if that one IS the wanted version).
// Returns { release, linkVersion } -- `release` is null only when the link is stale AND no release of the wanted version
// exists (`linkVersion` is then the stale link's version). A bare releases page, a link that agrees, and a link whose
// version can't be read are all left exactly as before.
async function resolveReleaseForVersion(externalUrl, wantedVersion, opts0) {
    const api = module.exports;
    const parsed = parseGitHubUrl(externalUrl);
    const wanted = versionOfTag(wantedVersion);
    // A lookup somebody asked for (not an optional one such as a release date) never reads an answer older than RECHECK_MS without asking again (a free 304 when unchanged).
    const opts = opts0 && opts0.optional ? opts0 : { maxAgeMs: RECHECK_MS, ...opts0 };
    const linkVersion = parsed && parsed.tag ? versionOfTag(parsed.tag) : null;
    if (!parsed || !parsed.tag || !wanted || !linkVersion || compareVersions(linkVersion, wanted) !== 'newer') {
        // a link to "latest": a saved answer older than the version the Hub lists is asked about again at once
        return { release: await api.resolveRelease(externalUrl, parsed && !parsed.tag && wanted && !opts.optional ? { ...opts, hubVersion: wanted } : opts), linkVersion };
    }
    const base = `/repos/${parsed.owner}/${parsed.repo}/releases`;
    const bare = String(wantedVersion).replace(/^v/i, '');
    for (const tag of [`v${bare}`, bare]) {
        try {
            const release = await api.apiRequest(`${base}/tags/${encodeURIComponent(tag)}`, opts);
            if (compareVersions(versionOfTag(release.tag_name || tag), wanted) === 'same') return { release, linkVersion };
        } catch (e) {
            if (e.statusCode !== 404) throw e; // not found just means: try the next spelling
        }
    }
    try {
        const latest = await api.apiRequest(`${base}/latest`, opts.optional ? opts : { ...opts, hubVersion: wanted });
        if (compareVersions(versionOfTag(latest.tag_name), wanted) === 'same') return { release: latest, linkVersion };
    } catch (e) {
        if (e.statusCode !== 404) throw e;
    }
    return { release: null, linkVersion };
}

// Picks the mod's archive among a release's assets, or says it cannot (queue: programs-that-are-not-mods-get-a-download-page-link-only-never-an-install).
// The old rule took the BIGGEST .7z/.zip/.rar, which cannot choose among several: a release with seven files (two installers, the helper program's zip,
// its -update zip, two tarballs and SkyrimNetMultiProxy.zip) handed "MultiProxy-Courier-1.11.zip" to Vortex as if it were the mod.
// The rule now: one archive -> that one. Several -> leave out the ones that are plainly not the mod (source, debug symbols, docs), and take the one whose
// name holds the mod's Hub name or title AND the version; no such one, or more than one, and NOTHING is chosen: the person picks (`choose`), or, when every archive is
// plainly not the mod, it is `ambiguous: <how many>` (they fetch it themselves).
// `hint` = { id, title, version, remembered }; without it (an old caller) a lone archive is still chosen and several are ambiguous.
const NOT_THE_MOD_RE = /(?:^|[^a-z])(?:source|sources|src|debug|symbols|pdb|docs?|documentation|readme)(?:[^a-z]|$)/i;
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function nameFits(assetName, hint) {
    const n = squash(assetName.replace(ARCHIVE_EXT_RE, ''));
    const slug = squash(String(hint.id || '').split('.').slice(1).join('.'));
    const title = squash(hint.title);
    const version = squash(String(hint.version || '').replace(/^v/i, ''));
    const named = (slug && n.includes(slug)) || (title && n.includes(title));
    return !!named && !!version && n.includes(version);
}
// A name with the release's version, the extension and the separators taken out, for "does it hold the mod's own name". With `anyVersion`, every other dotted number
// ("2.5", "v1.6.1170") is taken out too. Not by default: a mod's own name can hold such a number, and an extra can start to look like the mod without its own.
function bareName(assetName, hint, anyVersion) {
    let n = String(assetName || '').replace(ARCHIVE_EXT_RE, '').toLowerCase();
    const v = String(hint.version || '').replace(/^v/i, '').toLowerCase();
    if (v) n = n.split(v).join(' ');
    if (anyVersion) n = n.replace(/v?\d+(?:\.\d+)+/g, ' ');
    return squash(n);
}
function holdsModName(assetName, hint, anyVersion) {
    const n = bareName(assetName, hint, anyVersion);
    const slug = squash(String(hint.id || '').split('.').slice(1).join('.'));
    const title = squash(hint.title);
    // either holds the other: "Relationships-2.5.1.zip" is the file of "SkyrimNet Relationships" (the file name is the end of the mod's name)
    const holds = (name) => name.length > 1 && (n.includes(name) || (n.length >= 5 && name.includes(n)));
    return !!n && (holds(slug) || holds(title));
}
// Returns { chosen, otherCandidates, ambiguous, choose, extras, why }.
//   chosen   the mod's archive, or null
//   extras   [asset] other real archives of a release whose mod is clear (a one-time add-on: listed on the row, never fetched by Update)
//   choose   [asset] two or more archives that could each be the mod (the person picks one); chosen is null then
//   why      a short phrase for update.log
// "A clear mod plus extras": exactly ONE archive holds the mod's own name and it is the biggest archive of the release. "Pick one": two or more archives hold the name and
// are of similar size (none under half of the biggest), so each could be the mod (variants of one mod). Anything else: the person picks among the mod-like archives.
function pickModArchiveAsset(release, hint = {}) {
    const assets = (release && release.assets) || [];
    const archiveAssets = assets.filter((a) => ARCHIVE_EXT_RE.test(a.name));
    const none = { chosen: null, otherCandidates: [], ambiguous: 0, choose: [], extras: [], why: '' };
    if (archiveAssets.length === 0) return none;
    if (archiveAssets.length === 1) return { ...none, chosen: archiveAssets[0] };
    const modLike = archiveAssets.filter((a) => !NOT_THE_MOD_RE.test(a.name));
    const pool = modLike.length ? modLike : archiveAssets;
    const pick = pool.length === 1 ? pool : pool.filter((a) => nameFits(a.name, hint));
    if (pick.length === 1) return { ...none, chosen: pick[0], otherCandidates: archiveAssets.filter((a) => a !== pick[0]), extras: pool.filter((a) => a !== pick[0]), why: pool.length === 1 ? '' : `${archiveAssets.length} archives: one is the mod (its name has the mod's name), ${pool.length - 1 === 1 ? 'one is an extra' : (pool.length - 1) + ' are extras'}` };
    const biggest = Math.max(...pool.map((a) => a.size || 0));
    const named = pool.filter((a) => holdsModName(a.name, hint));
    // clear = the only one with the mod's name, the biggest, and everything else is far smaller (an add-on, not a second build): a release of several similar files is never "clear"
    const isClear = (list) => list.length === 1 && (list[0].size || 0) >= biggest && pool.every((a) => a === list[0] || (a.size || 0) * 2 <= (list[0].size || 0));
    let clear = isClear(named) ? named[0] : null;
    // No file holds the name as written: look again with other version numbers taken out ("Relationships-2.5.zip" in release 2.5.1). This only ever settles a clear
    // pick; it never shortens the list the person is asked about. Not when they have a remembered choice (`hint.remembered`): that choice stays in charge.
    if (!named.length && !hint.remembered) {
        const loose = pool.filter((a) => holdsModName(a.name, hint, true));
        if (isClear(loose)) clear = loose[0];
    }
    if (clear) {
        return { ...none, chosen: clear, otherCandidates: archiveAssets.filter((a) => a !== clear), extras: pool.filter((a) => a !== clear), why: `${archiveAssets.length} archives: one is the mod (its name has the mod's name), ${pool.length - 1 === 1 ? 'one is an extra' : (pool.length - 1) + ' are extras'}` };
    }
    const similar = named.filter((a) => (a.size || 0) >= biggest / 2);
    if (modLike.length && similar.length >= 2) {
        return { ...none, choose: similar, extras: pool.filter((a) => !similar.includes(a)), why: `${archiveAssets.length} archives, either could be the mod: asked the person` };
    }
    // None clearly the mod: the person picks among the archives that are not plainly something else. Source, debug, docs and readme files are never listed.
    if (modLike.length >= 2) return { ...none, choose: modLike, why: `${archiveAssets.length} archives, none clearly the mod: asked the person` };
    return { ...none, ambiguous: archiveAssets.length };
}

// Where a release file may come from (github.com itself, and the hosts GitHub redirects release files to).
const GITHUB_DOWNLOAD_HOSTS = ['github.com', '*.github.com', '*.githubusercontent.com'];

// GitHub lists a checksum for a release file (`digest`: "sha256:<64 hex>"); when it is there the saved file must match it, otherwise nothing is checked beyond the size, as before.
function digestOf(asset) {
    const m = /^sha256:([0-9a-f]{64})$/i.exec(String(asset && asset.digest || ''));
    return m ? m[1].toLowerCase() : null;
}
async function downloadAsset(asset, destPath, { onProgress } = {}) {
    return downloadToFile(asset.browser_download_url, destPath, {
        expectedSha256: digestOf(asset),
        headers: { 'User-Agent': 'modpacer' },
        allowedHosts: GITHUB_DOWNLOAD_HOSTS,
        expectedSize: asset.size > 0 ? asset.size : null,
        onProgress,
    });
}

module.exports = { digestOf, parseGitHubUrl, versionOfTag, resolveRelease, resolveReleaseForVersion, pickModArchiveAsset, downloadAsset, apiRequest, friendlyError, optionalAllowed, peekCached, isFresh, budget, resetBudgetForTests, RESERVE, FRESH_MS, RECHECK_MS };
