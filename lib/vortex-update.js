'use strict';
// The "Update" flow: swap an old plugin mod for a freshly-downloaded new version inside Vortex,
// through the Vortex Bridge (lib/vortex-helper-client.js, copied verbatim -- see
// TECHNICAL.md), carrying over collection membership, enabled state, and FOMOD install choices.
// Never touches the old download/archive record -- only the MOD record (removeModsRecordOnly),
// so the old archive genuinely stays in Vortex's downloads list untouched.
//
// The actual swap (updateInVortex/_finishSwap) is still NOT run against a real Vortex -- never on
// the director's own install, per every build task's own explicit instruction -- tested only
// against tests/fake-helper.js (he closed his real Vortex for a few minutes, twice now, so that
// suite could run for real instead of skipping itself; see TECHNICAL.md). Collection MATCHING
// (which rule, if any, identifies an installed mod) IS verified read-only against the director's
// own real Vortex (2026-10-01). One real finding from that read: real collections do NOT always
// carry a `tag` -- his own 58-member "SkyrimNet" collection references every mod by plain Vortex
// id, no tag at all -- so a moved rule never carrying one (see buildMovedReference's own comment)
// matches what real collections actually do, not just an untested worst case. The new mod-record
// attribute shape below is also modeled on a real, live-read record (his own real BioForge-1.0.0,
// installed natively by Vortex itself after he reinstalled it -- see TECHNICAL.md), not guessed.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const helperClient = require('./vortex-helper-client');
const waitLog = require('./vortex-wait-log');
const { buildModFromLiveData } = require('./mod-identity');
const modRefMatch = require('./mod-reference-match');
const followedCopy = require('./followed-copy');
const collectionMembership = require('./collection-membership');
const { compareVersions, isLoneInteger, isDotted } = require('./version-compare');
const installArchive = require('./install-archive');
const appConfig = require('./app-config');
const vortexInfoCache = require('./vortex-info-cache');
const updateLog = require('./update-log');
const downloadState = require('./download-state');
const oldCleanup = require('./old-download-cleanup');
const oldCopyStore = require('./old-copy-store');
const vctRemoval = require('./vct-removal');
const { dataPath } = require('./data-dir');
const modManager = require('./mod-manager');
const updateProgress = require('./update-progress');
const modPlugins = require('./mod-plugins');
const modHold = require('./mod-list-hold');

function hashFileMd5(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('md5');
        const stream = fs.createReadStream(filePath);
        stream.on('data', (d) => hash.update(d));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', reject);
    });
}

// Resolves a path segment by segment, matching each entry against the real directory listing
// case-insensitively (queue: fix-update-button-folder-layout, 2026-09-30) -- NTFS being
// case-insensitive isn't something to rely on by accident, and some plugin authors capitalize
// "external"/"Plugins" differently. Returns the real, on-disk path if every segment matched, or
// null the moment one doesn't.
function resolveCaseInsensitive(root, parts) {
    let current = root;
    for (const part of parts) {
        let entries;
        try {
            entries = fs.readdirSync(current);
        } catch {
            return null;
        }
        const match = entries.find((e) => e.toLowerCase() === part.toLowerCase());
        if (!match) return null;
        current = path.join(current, match);
    }
    return current;
}

// A real Vortex staging folder has NO `Data\` level -- a mod's folder holds exactly what gets
// deployed INTO Data (director, 2026-09-30, from his own real install:
// `<staging folder>\BioForge-1.0.0\SKSE\Plugins\SkyrimNet\external\oldcustard.bioforge\`).
// Checked first, since it's the real, common case; a `Data`-prefixed layout is still accepted
// second in case some mod happens to pack it that way.
function findManifestPath(modRoot, pluginId) {
    const noData = resolveCaseInsensitive(modRoot, ['SKSE', 'Plugins', 'SkyrimNet', 'external', pluginId, 'manifest.json']);
    if (noData) return noData;
    return resolveCaseInsensitive(modRoot, ['Data', 'SKSE', 'Plugins', 'SkyrimNet', 'external', pluginId, 'manifest.json']);
}

// The freshly-extracted manifest.json's own version string -- a fallback for when the catalog's
// own reported version is empty (see _finishSwap's own comment). Best-effort: a missing/unreadable/
// malformed manifest, or a manifest with no version field, just means no fallback is available
// (empty string), never a thrown error during an update.
function readExtractedVersion(modRoot, pluginId) {
    const manifestPath = findManifestPath(modRoot, pluginId);
    if (!manifestPath) return '';
    try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        return (manifest && manifest.version) || '';
    } catch {
        return '';
    }
}

// Finds which live Vortex mod's staging folder contains this plugin's deployed
// SKSE\Plugins\SkyrimNet\external\<id>\ folder. Needs `vortexStagingFolder` (Settings) -- the one
// deliberate addition beyond the mockup, flagged in the handoff: the Helper's own live /mods
// response gives each mod's installationPath (a folder NAME, not a full path), and there is
// currently no live way to ask Vortex for its staging ROOT, so a manual setting is the only
// honest option without adding a new Helper endpoint (out of scope for this project).
//
// Vortex keeps older versions of a mod around, and an entry made without install info (no version, no file name, no mod id) can sit
// beside the real one -- so several entries can hold the same plugin (queue: pick-the-real-vortex-entry-when-a-mod-is-listed-twice,
// 2026-10-04: Relationships 1.7.0 with no version next to 2.0.0, Kinship 1.9.6 next to 1.9.7; the old code took whichever came first).
// The installed one is chosen: entries with install info beat ones without; then the ones enabled in the active profile
// (`enabledModKeys`, when given); then the highest version; then the latest install time. Older copies are never reported.
function entryVersion(mod) {
    const attrs = (mod && mod.attributes) || {};
    return attrs.version || attrs.modVersion || extractVersionFromFileName(attrs.logicalFileName || attrs.fileName) || null;
}
// The version used to ORDER copies of one mod (2026-11-19, Magelight UI): a lone number ("17") in Vortex's own version is not a version when the record also carries a dotted one,
// the same order the lone-number rule uses (Vortex's own modVersion, then the archive name). `via` names the source for the log; null when nothing better than the raw value exists.
function resolvedEntryVersion(mod) {
    const attrs = (mod && mod.attributes) || {};
    const raw = entryVersion(mod);
    if (!raw || !isLoneInteger(raw)) return { version: raw, raw, via: null };
    const tries = [["Vortex's own mod version", attrs.modVersion], ["the archive name's", extractVersionFromFileName(attrs.logicalFileName || attrs.fileName)]];
    const pick = tries.find(([, v]) => isDotted(v));
    return pick ? { version: String(pick[1]).trim(), raw, via: pick[0] } : { version: raw, raw, via: null };
}
function entryHasInfo(mod) {
    const attrs = (mod && mod.attributes) || {};
    return !!(attrs.version || attrs.modVersion || attrs.logicalFileName || attrs.fileName || attrs.modId || attrs.fileId || attrs.fileMD5);
}
function installTimeMs(mod) {
    const t = Date.parse(String(((mod && mod.attributes) || {}).installTime || ''));
    return Number.isNaN(t) ? 0 : t;
}
function pickInstalledEntry(candidates, enabledModKeys) {
    let pool = candidates;
    const withInfo = pool.filter((c) => entryHasInfo(c.mod));
    if (withInfo.length > 0) pool = withInfo;
    if (Array.isArray(enabledModKeys)) {
        const enabled = pool.filter((c) => enabledModKeys.includes(c.modId));
        if (enabled.length > 0) pool = enabled;
    }
    return pool.slice().sort((a, b) => {
        const va = resolvedEntryVersion(a.mod).version; const vb = resolvedEntryVersion(b.mod).version;
        const byVersion = compareVersions(va, vb); // 'newer' = b is the higher one
        if (byVersion === 'newer') return 1;
        if (byVersion === 'older') return -1;
        return installTimeMs(b.mod) - installTimeMs(a.mod);
    })[0];
}
// pluginId (the Hub's id) -> the Vortex mod id that check() paired it with by name. Set once per check; never persisted.
let pairedMods = {};
function setPairedMods(map) { pairedMods = { ...(map || {}) }; }
// ModPacer 2.0: a tracked mod the person said is a given Vortex mod (its row id -> that mod's id), added to this check's pairing so its update finds its old mod.
function addPairedMods(map) { pairedMods = { ...pairedMods, ...(map || {}) }; }
function findOwningModId(pluginId, allMods, enabledModKeys) {
    const cfg = appConfig.loadConfig();
    if (!cfg.vortexStagingFolder) return { modId: null, reason: 'no_staging_folder_configured' };
    // A mod recognised by NAME (vortex-name-match.js: a sure match, or a "Yes, same mod") has no plugin folder to look for: the check named its Vortex mod.
    const paired = pairedMods[pluginId];
    if (paired && allMods[paired]) return { modId: paired, reason: null };
    const candidates = [];
    for (const [modId, mod] of Object.entries(allMods)) {
        const installationPath = mod.installationPath || modId;
        const modRoot = path.join(cfg.vortexStagingFolder, installationPath);
        if (findManifestPath(modRoot, pluginId)) candidates.push({ modId, mod });
    }
    if (candidates.length === 0) return { modId: null, reason: 'not_found' };
    return { modId: pickInstalledEntry(candidates, enabledModKeys).modId, reason: null };
}

// Every collection mod's own rules[], read straight out of the /mods payload we already have (the
// Helper relays Vortex's untouched mods subtree, so each collection's `rules` array comes through
// there -- same live data /rules/:id reads). Zero extra requests: this used to call GET /rules/:id for
// EVERY collection in Vortex (32 on the director's install), one at a time, which on a still-loading
// Vortex meant 32 timeouts -- and put unrelated collections' names in the player's window (queue:
// vortex-ready-quiet-window, 2026-10-01). A collection record with no rules array counts as no rules.
function getRulesByCollection(allMods) {
    const map = {};
    for (const [id, mod] of Object.entries(allMods)) {
        if (mod && mod.type === 'collection') map[id] = Array.isArray(mod.rules) ? mod.rules : [];
    }
    return map;
}

// Matches via modRefMatch.testModReference (Vortex's own real mod-reference logic, ported --
// see that module's own header comment) against the RAW live mod record, not a pre-shaped
// "identity" object -- a plain Vortex-mod-id reference (the real bug here) only has anything to
// match against the real record's own `id`/`attributes`, never a derived summary of them.
// Which collections a mod is in, by Vortex's OWN rule (lib/collection-membership.js: what the Mods page's Collection column shows), one hit per
// rule that puts the mod in a collection (a collection can hold more than one). `rulesByCollection` is kept for callers; the answer comes from
// the full mod list, since a collection's membership is decided by its rules AND by which mods exist.
function matchCollectionsFromRules(oldModId, allMods) {
    const hits = [];
    for (const { collectionModId, rules } of collectionMembership.membershipOf(oldModId, allMods)) {
        for (const oldRule of rules) hits.push({ collectionModId, oldRule });
    }
    return hits;
}

// Every live mod whose own rules[] contains a requires/recommends rule identifying oldModId.
async function findCollectionsReferencing(oldModId, allMods) {
    return matchCollectionsFromRules(oldModId, allMods, getRulesByCollection(allMods));
}

// Strips a trailing version-looking segment off a mod id -- "iActions-0.6.6" -> "iActions",
// "BioForge-1.0.1" -> "BioForge", "PGPatcher Output" -> unchanged (no version-looking suffix at
// all). Used only to recognize a STALE reference as an older identity for a plugin this app still
// manages -- never for anything else, since it's a name heuristic, not a real identity check.
function stripVersionSuffix(name) {
    return String(name || '').replace(/[-_ ]v?\d+(\.\d+)*[a-zA-Z0-9.+-]*$/, '');
}

// True if `candidateId` looks like an OLDER identity for the same plugin now living at
// `currentModId`, via either naming scheme this app has ever used -- queue:
// repair-repoints-leftover-rules, 2026-10-01. Real reported case: PGPatcher Output's own `after`
// rule named "iActions-0.6.6", a dead id from the update BEFORE this app's own naming fix landed,
// which has no real matching data (fileMD5 etc) left to test against at all -- only the id/name
// pattern survives.
//   - The OLD `${pluginId}-${newVersion}` naming scheme this app used before Vortex-style naming:
//     candidateId starts with "<pluginId>-" (e.g. "oldcustard.bioforge-1.0.1").
//   - The CURRENT archive-basename scheme: candidateId and currentModId share the same name once a
//     trailing version is stripped from both (e.g. "iActions-0.6.6" vs "iActions-0.6.7" -> both
//     "iActions"). Never matches when nothing looks version-like, so it can't accidentally claim an
//     unrelated same-named mod with no version at all.
function isOlderIdentityForPlugin(candidateId, pluginId, currentModId) {
    if (!candidateId || !currentModId || candidateId === currentModId) return false;
    if (pluginId && candidateId.startsWith(`${pluginId}-`)) return true;
    const candidateBase = stripVersionSuffix(candidateId);
    if (!candidateBase || candidateBase === candidateId) return false; // nothing version-like was stripped -- too weak a signal to act on
    return candidateBase === stripVersionSuffix(currentModId);
}

// Every REGULAR (non-collection) mod whose own rules[] -- before/after/requires/recommends/
// conflicts, any type -- identifies oldModId via a REAL identity match (fileMD5/logicalFileName/
// etc, straight off the live /mods payload -- confirmed live, 2026-10-01, that a real mod's own
// `rules` array comes through on getAllMods() directly, same as a collection's), PLUS -- any mod,
// collections included -- whose rule's `reference.id` looks like an OLDER identity for the SAME
// plugin (isOlderIdentityForPlugin, above), a reference with no real matching data left to test at
// all. The real-identity check stays collection-excluded (their requires/recommends membership is
// findCollectionsReferencing's own job, via a real exact match; scanning them again here for THAT
// would double-apply the same rule change) -- but the name-heuristic check deliberately covers
// collections too, since findCollectionsReferencing never catches a multi-generation-old id this
// way at all. `pluginId` is optional (previewing callers that don't have it yet just skip the
// name-heuristic half).
function findOtherModsReferencingInOwnRules(oldModId, allMods, pluginId) {
    const oldModRecord = allMods[oldModId];
    if (!oldModRecord) return [];
    const hits = [];
    for (const [modId, mod] of Object.entries(allMods)) {
        if (modId === oldModId || !Array.isArray(mod.rules)) continue;
        for (const rule of mod.rules) {
            const ref = rule.reference || {};
            const realMatch = mod.type !== 'collection' && modRefMatch.testModReference(oldModRecord, ref);
            const olderIdentityMatch = ref.id && isOlderIdentityForPlugin(ref.id, pluginId, oldModId);
            if (realMatch || olderIdentityMatch) hits.push({ modId, oldRule: rule });
        }
    }
    return hits;
}

// True when `mod` already has some OTHER rule (not `excludeRule`) whose reference plainly
// identifies `targetModId` -- a pragmatic, bare-id check rather than a full testModReference, since
// every real reference on this install turns out to be exactly this shape (plain Vortex id). Used
// to decide "repoint a stale rule" vs. "just remove it, it would only duplicate one that's already
// there" (task's own explicit "no double membership" rule, generalized to any referencing mod, not
// just collections).
function hasExistingRuleForMod(mod, targetModId, excludeRule) {
    if (!Array.isArray(mod && mod.rules)) return false;
    return mod.rules.some((r) => r !== excludeRule && r.reference && r.reference.id === targetModId);
}

// Which of the OLD mod's own rules[] (before/after/requires/recommends/conflicts -- whatever it
// actually has) are safe to copy onto the new mod unchanged. A rule is skipped, never copied, when
// its own `reference` matches NO currently-installed mod at all -- carrying forward a reference
// that's already dangling would just be inventing a second broken copy of the same dead rule
// (task's own explicit instruction: "never invent rules"). The old mod itself is excluded from the
// match scan -- a rule can never legitimately reference its own owner.
function carryableOwnRules(oldModRecord, allMods, oldModId) {
    const rules = Array.isArray(oldModRecord && oldModRecord.rules) ? oldModRecord.rules : [];
    const kept = [];
    const skipped = [];
    for (const rule of rules) {
        const matchesSomeMod = Object.entries(allMods).some(([id, m]) => id !== oldModId && modRefMatch.testModReference(m, rule.reference));
        (matchesSomeMod ? kept : skipped).push(rule);
    }
    return { kept, skipped };
}

// The old mod's own file-override choices (which mod wins a conflicting deployed file) -- carried
// onto the new mod's own record, filtered to entries naming a file that still actually exists in
// the NEW staging content (the task's own explicit "where the files still exist" scope -- a
// version bump can drop or rename files, so an override naming one that's gone would be inventing
// a claim about a file that isn't there). ~70% confidence, disclosed plainly rather than assumed:
// real Vortex's own native "Replace" flow copies this SAME property straight across
// (`fileOverrides: existingMod.fileOverrides`, confirmed via its real InstallManager.ts source),
// which is the evidence this is the right real property name and that a direct, untransformed
// copy is the right shape of fix (unlike rules, a fileOverride names a FILE, not another mod's
// identity, so there's nothing to re-point the way buildMovedReference does for rules). What's NOT
// independently confirmed: this install has zero real non-empty example to test the exact entry
// shape against, and whether createMod's own relay to the real create-mod event persists an
// incoming fileOverrides field the same way Vortex's native replace's own direct reducer write
// does. Assumes the common real shape (a plain array of relative file path strings) -- if that
// assumption is wrong, the filter below just conservatively drops the entry rather than crashing or
// inventing one, the same safe-failure direction every other uncertain case in this file takes.
function carryableFileOverrides(oldModRecord, newStagingPath) {
    const overrides = Array.isArray(oldModRecord && oldModRecord.fileOverrides) ? oldModRecord.fileOverrides : [];
    return overrides.filter((entry) => typeof entry === 'string' && fs.existsSync(path.join(newStagingPath, entry)));
}

// Keeps a moved rule's reference in the SAME STYLE the old one used -- an id reference becomes the
// new mod's own Vortex id, an MD5 reference the new archive's MD5, a logicalFileName reference the
// new archive's own file name, and so on (queue: recognize-collections-by-vortex-name, 2026-10-01;
// director's own real report: a personal collection referencing every member by plain Vortex id was
// never recognized at all under the old fileMD5/Nexus-id/tag-only matcher). `type`/`extra`/every
// other rule-level field is left exactly as the old rule had it -- only `reference` is rebuilt.
//
// `tag` is never carried over or invented: a freshly created mod record has no Vortex-assigned tag
// (that's something Vortex's own download manager assigns, not something createMod can set), so a
// stale old tag would point at nothing and an invented one would be worse than having none at all.
// The other identity fields the old reference used (id/fileMD5/logicalFileName/repo) are what still
// correctly re-identify the new mod once moved.
function buildMovedReference(oldReference, newModId, newMod) {
    const ref = { ...oldReference };
    delete ref.tag;
    if (oldReference.id !== undefined) ref.id = newModId;
    if (oldReference.fileMD5 !== undefined) ref.fileMD5 = newMod.source.md5;
    if (oldReference.logicalFileName !== undefined) ref.logicalFileName = newMod.source.logicalFilename;
    if (oldReference.fileSize !== undefined) ref.fileSize = newMod.source.fileSize;
    if (oldReference.versionMatch !== undefined) ref.versionMatch = newMod.source.version;
    if (oldReference.description !== undefined) ref.description = newMod.name;
    if (oldReference.repo !== undefined) {
        if (newMod.source.type === 'nexus') {
            ref.repo = { ...oldReference.repo, modId: String(newMod.source.modId), fileId: String(newMod.source.fileId) };
        } else {
            // The new copy isn't Nexus-sourced -- a repo reference still pointing at the OLD
            // file's Nexus ids would be actively wrong, so fall back to fileMD5 instead (added
            // if the old reference didn't already carry one).
            delete ref.repo;
            if (ref.fileMD5 === undefined) ref.fileMD5 = newMod.source.md5;
        }
    }
    return ref;
}

function buildMembershipRule(oldRule, newModId, newMod) {
    return { ...oldRule, reference: buildMovedReference(oldRule.reference || {}, newModId, newMod) };
}

// Vortex's own real new-mod naming (confirmed via source read, modIdManager.ts's
// deriveModInstallName + InstallManager.ts's own archive-basename-without-extension) -- NOT this
// app's earlier invented `${pluginId}-${newVersion}` scheme, which never matched what Vortex
// itself would have called the mod on a normal install (the real reported bug: "BioForge-1.0.1.zip"
// landed as "oldcustard.bioforge-1.0.1", not "BioForge-1.0.1").
//
// Collision handling: real Vortex's own answer is a live, interactive "replace / create a variant
// / rename" modal (InstallManager.ts's queryUserReplace) -- there is no headless equivalent in
// Vortex itself, and vortex-collection-tools doesn't replicate one either (it either reuses a
// known modId or trusts a freshly-downloaded archive name is unique). This function's own
// collision fallback is therefore THIS project's own judgment call, not a port of anything: the
// same "(1)", "(2)", ... suffix convention Windows Explorer itself uses for a colliding file name
// -- disclosed here and in the handoff rather than assumed to be exactly what Vortex would have
// done.
//
// `archiveMd5` is what tells a genuine name collision (a DIFFERENT mod that happens to already
// use this name) apart from a leftover record from an earlier, failed attempt at installing this
// SAME archive -- a taken name whose own fileMD5 already matches is reused as-is rather than
// spawning a needless "(1)" on every retry: createMod is itself idempotent for the same modId (see
// vortex-helper-client.js's own createMod comment), so this is a clean retry, never a duplicate.
function resolveAvailableModId(baseName, allMods, archiveMd5) {
    for (let n = 0; ; n++) {
        const candidate = n === 0 ? baseName : `${baseName} (${n})`;
        const existing = allMods[candidate];
        if (!existing) return candidate;
        if (existing.attributes && existing.attributes.fileMD5 === archiveMd5) return candidate;
    }
}

// Reuses an existing Vortex download record for this exact archive -- matched by MD5 first, then by file name -- before ever registering a brand new one.
// PORTED from Vortex Collection Tools, lib/update-collection-v2-runner.js (resolveDownloadIdForArchive, resolveDownloadIdByLocalPath, resolveOrRegisterArchiveId),
// including its 2026-08-29 fix (queue: modpacer-gets-vct-fixes-for-a-failed-downloads-read-and-a-blind-mod-removal-retry, 2026-10-05; the first copy here had lost it):
// a downloads read that FAILED (the Bridge timed out or answered an error) is NOT the same as "confirmed no match". Treating it as no match registered the archive
// again, leaving a second, duplicate download row for the same file (confirmed live in VCT: byte-identical downloads registered under different ids). A failed
// read gets exactly one more FRESH attempt; still failing, nothing is registered and the archiveId is left unset this time (cheap and recoverable: a later update
// gets another chance), never a blind registration.
// Return contract (resolveDownloadIdForArchive): { archiveId } for a match; null for a CONFIRMED no match (the read succeeded and nothing matches); undefined for
// a read that FAILED. Callers must not treat undefined like null.
async function resolveDownloadIdForArchive(md5, prefetchedDownloads) {
    // Real downloads lists can contain entries with no computed fileMD5 of their own: without this guard, `undefined === undefined` false-matches the first such
    // entry (VCT, 2026-08-30). Nothing real to match by: a confirmed no-match, not undetermined.
    if (!md5) return null;
    try {
        const data = prefetchedDownloads || await helperClient.getAllDownloads();
        if (!data || !data.files) return undefined; // read failed: NOT the same as "confirmed no match"
        for (const [downloadId, file] of Object.entries(data.files)) {
            if (file.fileMD5 && file.fileMD5 === md5) return { archiveId: downloadId };
        }
        return null; // confirmed: the read succeeded and nothing matches
    } catch {
        return undefined; // read failed
    }
}

// The final guard, by file name, immediately before registering (VCT, 2026-09-01): a download Vortex's own downloader registered a moment ago can have no fileMD5
// computed on it YET, so the MD5 check finds nothing and a second registration would follow. The file name does not depend on Vortex having finished hashing.
async function resolveDownloadIdByLocalPath(archiveBasename, prefetchedDownloads) {
    try {
        const data = prefetchedDownloads || await helperClient.getAllDownloads();
        if (!data || !data.files) return null;
        for (const [downloadId, file] of Object.entries(data.files)) {
            if (file.localPath === archiveBasename) return downloadId;
        }
        return null;
    } catch {
        return null;
    }
}

// Returns the archive id (an existing download's, or a newly registered one), or null when it is not known (never registers on an undetermined read).
async function resolveOrRegisterArchiveId(fileName, md5, fileSize) {
    // One read of the (large) downloads list serves the MD5 match and the file-name check; a failed read gets one more fresh read.
    let downloads = null;
    try { downloads = await helperClient.getAllDownloads(); } catch { downloads = null; }
    let existing = await resolveDownloadIdForArchive(md5, downloads || {});
    if (existing === undefined) {
        try { downloads = await helperClient.getAllDownloads(); } catch { downloads = null; }
        existing = await resolveDownloadIdForArchive(md5, downloads || {}); // one more real, FRESH read
    }
    if (existing) return existing.archiveId;
    if (existing === undefined) {
        updateLog.logUpdate(`archiveId resolution undetermined for ${fileName} (the downloads read kept failing): archiveId left unset this pass, nothing registered`);
        return null; // still undetermined: do NOT register blind
    }
    const byName = await resolveDownloadIdByLocalPath(fileName, downloads || {});
    if (byName) return byName; // avoided a duplicate registration
    const registered = await helperClient.registerLocalDownload(crypto.randomUUID(), fileName, fileSize);
    if (!registered) updateLog.logUpdate(`registerLocalDownload failed for ${fileName}: archiveId left unset this pass`);
    return registered || null;
}

// Finds the OLD download the robust way (task's own explicit instruction, real reported gap): the
// old mod's own `archiveId` first -- the most direct, authoritative link, when it has one -- then
// MD5, then file name. NOT solely fileMD5: a real mod's own attributes.fileMD5 isn't always where
// the identifying hash lives relative to a GENUINE Vortex download record, and relying on it alone
// meant the delete step could silently never find anything to remove even though a perfectly good
// archiveId/download record existed all along.
function findOldDownloadId(downloadsData, { archiveId, md5, fileName }) {
    if (!downloadsData || !downloadsData.files) return null;
    if (archiveId && downloadsData.files[archiveId]) return archiveId;
    if (md5) {
        const byMd5 = Object.entries(downloadsData.files).find(([, f]) => f.fileMD5 && f.fileMD5 === md5);
        if (byMd5) return byMd5[0];
    }
    if (fileName) {
        const byName = Object.entries(downloadsData.files).find(([, f]) => f.localPath === fileName);
        if (byName) return byName[0];
    }
    return null;
}

// ---------------------------------------------------------------------------------------------
// THE ORDER OF AN UPDATE (director's design, 2026-10-01; queue: update-delete-old-and-deploy-ask):
//   1. READ everything about the old mod that has to survive -- its own rules, other mods' rules that point at it,
//      its collection membership, file overrides, enabled state, install choices -- into a snapshot (memory + a file
//      in the data folder until the update is fully done), so nothing depends on asking a busy Vortex later.
//   2. (changed 2026-10-05) The old mod stays put while the new one goes in, so a failed install leaves the old one untouched.
//   3. INSTALL the new mod: files, record, download link, enabled state. Once Vortex shows it installed and enabled, the OLD COPY is
//      removed THROUGH THE BRIDGE (see "THE OLD COPY" below: Vortex's own removal when its folder and archive are there, record-only
//      otherwise), and the update is only "Updated" once the old mod, its archive and its folder are checked gone.
//   4. APPLY the saved rules in ONE batch, then read Vortex back and confirm every rule took.
//   5. THEN remove the old download through the Bridge (when the setting is on, and the new version is fully in).
// If step 3 fails the player still has the old version, untouched (it is only removed after the new one is confirmed in).
// A rule write that doesn't confirm after retries is NOT a failed update (the mod is installed): it is reported as a
// partial result with the snapshot kept, and "Try again" re-applies just that part.
// ---------------------------------------------------------------------------------------------

function snapshotDir() { return dataPath('pending-updates'); }
function writeSnapshot(snapshot) {
    const file = path.join(snapshotDir(), `${String(snapshot.pluginId).replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now()}.json`);
    fs.mkdirSync(snapshotDir(), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(snapshot, null, 2), 'utf8');
    return file;
}
function readSnapshot(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function removeSnapshot(file) {
    try { if (file) fs.rmSync(file, { force: true }); } catch { /* best effort */ }
}

// Step 1: what must survive (pure -- no Vortex calls).
function buildUpdateSnapshot({ pluginId, oldModId, allMods, enabledModKeys, oldMod }) {
    const oldRecord = JSON.parse(JSON.stringify(allMods[oldModId] || {}));
    const attrs = oldRecord.attributes || {};
    return {
        version: 1, pluginId, createdAt: new Date().toISOString(), oldModId, oldRecord,
        wasEnabled: enabledModKeys.includes(oldModId),
        oldDownload: { archiveId: oldRecord.archiveId || null, md5: attrs.fileMD5 || null, fileName: attrs.fileName || attrs.logicalFileName || null, fileSize: attrs.fileSize || null },
        choices: (oldMod && oldMod.choices) || null,
    };
}

// The rule moves as ONE list of { modId, remove?, add?, kind } (pure). `kind` is for the report only (stripped before sending).
function planRuleItems({ oldModId, oldRecord, allMods, pluginId, newModId, newMod, referencingCollections, includeOwn = true }) {
    const items = [];
    for (const { collectionModId, oldRule } of referencingCollections) {
        items.push({ kind: 'membership', modId: collectionModId, remove: oldRule, add: buildMembershipRule(oldRule, newModId, newMod) });
    }
    // includeOwn false: the carry-over after "Removing old mods" in an Update all (the new mod's own rules were carried in pass 1).
    const { kept: ownRulesToCopy, skipped: skippedOwnRules } = includeOwn ? carryableOwnRules(oldRecord, allMods, oldModId) : { kept: [], skipped: [] };
    for (const rule of ownRulesToCopy) items.push({ kind: 'own', modId: newModId, add: rule });
    const modsWithFreshMembership = new Set(items.filter((i) => i.kind === 'membership').map((i) => i.modId));
    for (const { modId: referencingModId, oldRule } of findOtherModsReferencingInOwnRules(oldModId, allMods, pluginId)) {
        const wouldDuplicate = modsWithFreshMembership.has(referencingModId) || hasExistingRuleForMod(allMods[referencingModId], newModId, oldRule);
        if (wouldDuplicate) items.push({ kind: 'remove_duplicate', modId: referencingModId, remove: oldRule });
        else items.push({ kind: 'repoint', modId: referencingModId, remove: oldRule, add: buildMembershipRule(oldRule, newModId, newMod) });
    }
    return { items, skippedOwnRules };
}

const stripKind = ({ kind, ...rest }) => rest; // eslint-disable-line no-unused-vars
function stableStringify(v) {
    if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
    return JSON.stringify(v);
}

// Is this the rule that was asked for? Vortex (reducers/mods.ts, read for facts) keeps the rule as dispatched, then REWRITES parts of its reference later: cacheModReference
// sets reference.idHint to the mod it resolved (so the stored rule no longer equals the one ModPacer sent, whose idHint was the OLD mod's name: the 2026-11-04 SeverActions
// false "didn't carry over"), and ruleEqual ignores archiveId, description and instructions. So a rule is "the same" when its type matches and its reference points at the
// same mod: by the reference's id when it has one (Vortex's own membership test looks at nothing else), else by the other reference fields without idHint and the ignored three.
const IGNORED_REF_FIELDS = ['idHint', 'archiveId', 'description', 'instructions'];
function refKey(ref) {
    const out = {};
    for (const [k, v] of Object.entries(ref || {})) if (v !== undefined && !IGNORED_REF_FIELDS.includes(k)) out[k] = v;
    return stableStringify(out);
}
function ruleMatches(rule, wanted) {
    if (!rule || !wanted || rule.type !== wanted.type) return false;
    const a = rule.reference || {}, b = wanted.reference || {};
    if (a.id && b.id) return a.id === b.id;
    return refKey(a) === refKey(b);
}
const INVERSE_TYPE = { before: 'after', after: 'before' };

// True when Vortex's own state shows this change in place: the rule to add is there, the rule to remove is gone.
function ruleItemApplied(item, mods) {
    const mod = mods && mods[item.modId];
    if (!mod) return false;
    return ruleItemAppliedIn(item, Array.isArray(mod.rules) ? mod.rules : []);
}
function ruleItemAppliedIn(item, rules) {
    const addOk = !item.add || rules.some((r) => ruleMatches(r, item.add));
    const removeOk = !item.remove || (item.add && ruleMatches(item.remove, item.add)) || !rules.some((r) => ruleMatches(r, item.remove));
    return addOk && removeOk;
}
// "A before B" on A and "B after A" on B are ONE relationship (Vortex stores a rule on one mod or on both). The add half of an item also counts as done when the other mod holds the
// mirror rule: { type: inverse, reference: this mod }. `otherRules` = the other mod's rules.
function mirrorHolds(item, otherRules) {
    const inv = item.add && INVERSE_TYPE[item.add.type];
    if (!inv || !Array.isArray(otherRules)) return false;
    return otherRules.some((r) => r && r.type === inv && r.reference && r.reference.id === item.modId);
}
// The mod an item's add points at (when the reference names one by id), for the mirror look.
function otherModOf(item) { return item.add && item.add.reference && item.add.reference.id || null; }

// A rule named for the log: "before PGPatcher Output on SeverActions-4.7.0" -- no paths.
function ruleLabel(item) {
    const r = item.add || item.remove || {};
    const ref = r.reference || {};
    const target = ref.idHint && ref.id && ref.idHint !== ref.id ? `${ref.id}` : (ref.id || ref.idHint || ref.logicalFileName || 'a mod');
    return `${item.kind} ${item.add ? 'adds' : 'removes'} "${r.type || 'rule'} ${target}" on ${item.modId}`;
}

// Pauses between confirmation reads (2026-10-05, the real SeverActions update: Vortex was too busy to answer the read-back, and the rules, which had taken, were
// reported as "didn't carry over"). A busy Vortex gets time, not a request storm: 5 s, 10, 20, 25, 30 = about 90 s in all. Tests shorten them.
let rulesRetryDelaysMs = [5000, 10000, 20000, 25000, 30000];
function setRulesRetryDelays(list) { rulesRetryDelaysMs = list; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One read-back of the given rule changes, with the light read (GET /rules/:modId, one mod). The whole mod list is never read for this (2026-10-13): a mod the Bridge answers
// 404 for is not in Vortex, so a change that has to ADD a rule to it is not there, and a change that only removes one has nothing left to remove.
// Sorts each item into done (Vortex shows it), missing (a read SUCCEEDED and it is not there) or unknown (the read could not be done).
async function readBackRules(pending) {
    const out = { done: [], missing: [], unknown: [], why: new Map() };
    const byMod = new Map();
    for (const i of pending) { if (!byMod.has(i.modId)) byMod.set(i.modId, []); byMod.get(i.modId).push(i); }
    let silent = false; // Vortex did not answer: the rest of the round is not asked (each ask is a timeout)
    const others = new Map(); // the other side of a before/after rule, read at most once a round: modId -> rules | null (could not be read)
    const readOther = async (modId) => {
        if (others.has(modId)) return others.get(modId);
        let rules = null;
        if (!silent) { const r = await helperClient.readRulesOnce(modId); if (r.status === 'ok') rules = r.rules; else if (r.status === 'unreachable') silent = true; }
        others.set(modId, rules);
        return rules;
    };
    const held = modHold.get();
    const disabledNote = (modId) => (held && Array.isArray(held.enabledModKeys) && held.mods && held.mods[modId] && !held.enabledModKeys.includes(modId) ? `the other mod, ${modId}, is disabled` : null);
    for (const [modId, list] of byMod) {
        let own = null;
        if (!silent) {
            const r = await helperClient.readRulesOnce(modId);
            if (r.status === 'ok') own = r.rules;
            else if (r.status === 'notfound') own = 'notfound';
            else silent = true;
        }
        for (const i of list) {
            if (own === null) { out.unknown.push(i); out.why.set(i, 'Vortex did not answer'); continue; }
            if (own === 'notfound') { (i.add ? out.missing : out.done).push(i); continue; }
            if (ruleItemAppliedIn(i, own)) { out.done.push(i); continue; }
            // Not on this mod. One relationship is stored on one side or both (Vortex), so look for its mirror on the other mod before calling it missing.
            const other = otherModOf(i);
            const removeOk = !i.remove || (i.add && ruleMatches(i.remove, i.add)) || !own.some((r) => ruleMatches(r, i.remove));
            if (other && INVERSE_TYPE[i.add && i.add.type] && removeOk && !own.some((r) => ruleMatches(r, i.add))) {
                const rules = await readOther(other);
                if (rules && mirrorHolds(i, rules)) { out.done.push(i); continue; }
                if (!rules) { out.unknown.push(i); out.why.set(i, disabledNote(other) || `the other mod, ${other}, could not be read`); continue; }
            }
            out.missing.push(i);
        }
    }
    return out;
}

// Step 4. Sends the changes in ONE batch (unless { send: false }: only confirm), then reads Vortex back. Three outcomes per change: confirmed; MISSING (a read that
// succeeded does not show it: re-sent ONCE, then read again; still missing = failed); UNCONFIRMED (the read could not be done: only the READ is repeated, with a
// patient back-off, never the apply). A change a successful read shows is already there is never sent again.
// Returns { allApplied, failed: [really missing], unconfirmed: [could not be checked] }.
async function applyAndConfirmRules(items, { send = true } = {}) {
    if (items.length === 0) return { allApplied: true, failed: [], unconfirmed: [] };
    if (send) await helperClient.applyRuleChangesBatchOnce(items.map(stripKind));
    let pending = items.slice();
    const resent = new Set();
    const failed = [];
    const why = new Map(); // item -> why it could not be checked, for the log
    for (let attempt = 0; ; attempt++) {
        const rb = await readBackRules(pending);
        for (const [i, w] of rb.why) why.set(i, w);
        failed.push(...rb.missing.filter((i) => resent.has(i)));
        const toSend = rb.missing.filter((i) => !resent.has(i));
        pending = [...toSend, ...rb.unknown];
        if (toSend.length > 0) { await helperClient.applyRuleChangesBatchOnce(toSend.map(stripKind)); for (const i of toSend) resent.add(i); }
        if (pending.length === 0 || attempt >= rulesRetryDelaysMs.length) break;
        await sleep(rulesRetryDelaysMs[attempt]);
    }
    for (const i of failed) updateLog.logUpdate(`[rules] missing: ${ruleLabel(i)} (Vortex answered and does not show it)`);
    for (const i of pending) updateLog.logUpdate(`[rules] could not be checked: ${ruleLabel(i)} (${why.get(i) || 'Vortex did not answer'})`);
    return { allApplied: failed.length === 0 && pending.length === 0, failed, unconfirmed: pending };
}

// Rollback for a failed install (step 3): the old mod's record, recreated exactly as it was from the snapshot (its staging
// folder was never touched), its download link, its enabled state -- then confirmed present. false if any of that fails.
async function restoreOldVersion(snapshot) {
    const rec = snapshot.oldRecord;
    if (!(await helperClient.createMod(snapshot.oldModId, rec))) return false;
    if (rec.archiveId) await helperClient.setDownloadInstalled(rec.archiveId, snapshot.oldModId);
    if (snapshot.wasEnabled) await helperClient.setModEnabled(snapshot.oldModId, true);
    return (await vctRemoval.probeMod(snapshot.oldModId)) === 'listed';
}

// Step 5: delete the old download -- the archive FILE and its Vortex download record -- but only when it is CERTAIN which download that is and nothing
// else needs it. Done the way Vortex Collection Tools' Update Collection does it (lib/vct-removal.js, a port): the archive is found by the old mod's archive id (no MD5 check) and the file is
// deleted with the same plain delete; the record is then removed through the Bridge. The Bridge's /downloads/remove is no longer used (it fails on some Vortex
// versions). Never throws; every decision is written to logs/update.log (not the page). Returns { deleted, reason }.
async function deleteOldDownload({ pluginId, oldDownload, allMods, excludeIds, cfg }) {
    return vctRemoval.removeOldArchive({ oldDownload, allMods, excludeIds, cfg, log: (msg) => updateLog.logUpdate(`[${pluginId}] old download: ${msg}`) });
}

// Removes the old mod's staging folder -- only ever from inside Vortex's staging folder, never the folder itself.
function cleanupOldStaging(stagingPath) {
    const cfg = appConfig.loadConfig();
    if (!stagingPath || !cfg.vortexStagingFolder) return false;
    const rel = path.relative(cfg.vortexStagingFolder, stagingPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    try { fs.rmSync(stagingPath, { recursive: true, force: true }); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------------------------
// THE OLD COPY (queue: a-mod-only-shows-updated-once-the-old-copy-is-fully-gone, 2026-10-05; director: "Before we show Updated we need to
// verify the mod is gone from Vortex, the archive and the staging directory. Until it is fully deleted, it is not Updated." and "we just do what
// is needed; the Bridge has the ability to remove a mod, we call that, not delete it directly").
// Everything goes through the Bridge, the way Vortex Collection Tools does it (remove-collection-runner.js, duplicate-version-cleanup.js):
//   - the old MOD: when its staging folder really has files AND its archive is there, Vortex's own real removal (removeMods: undeploys, deletes the
//     staging folder, removes the record); otherwise record-only (a real removal of a folder that is already gone shows a blocking "Mod not found"
//     dialog in Vortex). One retry on a failure.
//   - the old DOWNLOAD, Update Collection's way (lib/vct-removal.js, a port): found by the old mod's archive id in the Bridge's downloads list (no hash rule), the archive FILE deleted with the
//     same plain delete (the Bridge's /downloads/remove is not used: it fails on some Vortex versions), then its record removed through the Bridge. The shared-
//     archive checks are kept.
//   - then LOOK (the Bridge's lists, the file system), never trusting that a call returned: (a) the old mod id is not in /mods, (b) the old staging folder is gone.
//     The old ARCHIVE is not a check (2026-10-28): a file left in the downloads folder is logged and retried by the old-download check, never a failed update.
// The one fallback (a plain delete, nothing is backed up) is for the staging folder: only after the Bridge's real removal was asked and did not take it, the mod's record is gone but the folder is still
// there, it is inside Vortex's staging folder (never the folder itself) and no listed mod uses it: ModPacer removes it itself and logs it. No deploy decision anywhere.
// ---------------------------------------------------------------------------------------------
let oldCopyWait = { tries: 8, ms: 500 };
function setOldCopyWaitTiming(t) { oldCopyWait = { ...oldCopyWait, ...t }; }

const stagingHasRealFiles = vctRemoval.stagingHasRealFiles; // ported from Vortex Collection Tools (lib/vct-removal.js)

// Inside Vortex's staging folder, never the folder itself.
function insideStaging(stagingRoot, p) {
    if (!stagingRoot || !p) return false;
    const rel = path.relative(path.resolve(stagingRoot), path.resolve(p));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function readDownloads() { try { return await helperClient.getAllDownloads(); } catch { return null; } }

// Where the old archive sits on disk (from Vortex's own record when it has one, else the saved file name), or null.
function archivePathOf(cfg, downloadsData, oldDownload) {
    const id = findOldDownloadId(downloadsData, oldDownload || {});
    const rec = id && downloadsData.files[id];
    const name = (rec && rec.localPath) || (oldDownload && oldDownload.fileName) || null;
    return name && cfg.downloadFolder ? path.resolve(cfg.downloadFolder, name) : null;
}

// What an old copy still has on disk, which decides how Vortex is asked to remove it: a real removal when its staging folder really has files AND its archive is there
// (found by the downloads list, the file name, or Update Collection's size-and-MD5 search), record-only otherwise. `downloads`: the downloads list, already read (or null).
async function classifyOldCopy(entry, downloads, cfg) {
    const stagingExists = stagingHasRealFiles(entry.oldStagingPath);
    const ap = archivePathOf(cfg, downloads, entry.oldDownload);
    let archiveFound = !!(ap && fs.existsSync(ap));
    if (!archiveFound && entry.oldDownload && entry.oldDownload.md5 && entry.oldDownload.fileSize && cfg.downloadFolder) { // archive-locator.js: by its exact size and MD5
        try { archiveFound = !!(await vctRemoval.locateArchive(cfg.downloadFolder, { md5: entry.oldDownload.md5, fileSize: entry.oldDownload.fileSize })); } catch { archiveFound = false; }
    }
    // Record-only is chosen only when the archive is VERIFIED missing: with the downloads list unread (a busy Vortex) and no archive found by name or hash, nothing is known, so nothing is decided.
    const hasIdentity = !!(entry.oldDownload && (entry.oldDownload.archiveId || entry.oldDownload.md5 || entry.oldDownload.fileName));
    return { stagingExists, archiveExists: archiveFound, unverified: !archiveFound && !downloads && hasIdentity };
}

// ---------------------------------------------------------------------------------------------
// THE GUARD every removal of an old copy goes through (queue: modpacer-never-removes-an-old-copy-unless-vortex-read-fresh-..., 2026-10-23).
// Real case: a note from an earlier update said "remove STFU-v1.2.1, the new STFU-v1.3.0 is in"; the player then removed 1.3.0 by hand and kept 1.2.1, and the next start of ModPacer
// removed 1.2.1 on the strength of the note alone. Now nothing is removed on a note: Vortex's mod list is read fresh and the NEW version must be there (installed, switched on, its files
// on disk) and the old one must still be the older version of the same add-on. judgeNote is the pure test; confirmNewVersions reads and judges (one read for many notes).
// ---------------------------------------------------------------------------------------------
const NOTE_REASON_TEXT = {
    new_missing: 'the new version is not installed in Vortex any more',
    new_disabled: 'the new version is switched off in Vortex while the old one is on',
    old_not_older: 'the old copy is not an older version of the new one',
    mismatch: 'the note no longer matches what Vortex holds',
    old_changed: 'the copy that is switched on changed while the update ran',
};
// A followed mod only (`entry.copies`, taken when the update started): did the person change which copy is switched on meanwhile? Then the old copy may no longer be the one
// they meant to replace. True when another copy was switched on since, or the old one was switched off while another one is on.
function copiesChanged(entry, mods, enabled, newId) {
    const c = entry.copies;
    if (!c || c.oldKey !== entry.oldModId) return false;
    const patterns = followedCopy.patternsOf({ sources: c.patterns.map((pattern) => ({ type: 'folder', pattern })) });
    const on = followedCopy.copiesAmong(mods, c.facts, patterns, new Set([entry.oldModId, newId])).filter((k) => enabled.includes(k));
    return on.some((k) => !c.othersOn.includes(k)) || (c.oldOn && !enabled.includes(entry.oldModId) && on.length > 0);
}
// -> { ok: true, newModId } | { ok: false, reason: 'new_missing' | 'new_disabled' | 'old_not_older' | 'mismatch' }. `data` = { mods, enabledModKeys } as the Bridge listed them.
function judgeNote(entry, data, cfg = appConfig.loadConfig()) {
    const mods = (data && data.mods) || {};
    const enabled = (data && data.enabledModKeys) || [];
    const installed = (m) => !!m && (!m.state || m.state === 'installed');
    const hasFiles = (id) => !!cfg.vortexStagingFolder && stagingHasRealFiles(path.join(cfg.vortexStagingFolder, (mods[id] && mods[id].installationPath) || id));
    const oldMod = mods[entry.oldModId] || null;
    let newId = entry.newModId && entry.newModId !== entry.oldModId ? entry.newModId : null;
    if (!installed(newId && mods[newId]) || !hasFiles(newId)) { // the recorded new copy is gone: another installed copy of the SAME add-on with a higher version counts
        newId = null;
        const oldVersion = oldMod ? resolvedEntryVersion(oldMod).version : null;
        for (const [id, m] of Object.entries(mods)) {
            if (id === entry.oldModId || !installed(m) || m.type === 'collection' || !cfg.vortexStagingFolder) continue;
            if (!findManifestPath(path.join(cfg.vortexStagingFolder, m.installationPath || id), entry.pluginId)) continue;
            if (!hasFiles(id) || (oldVersion && compareVersions(oldVersion, resolvedEntryVersion(m).version) !== 'newer')) continue;
            newId = id;
            if (enabled.includes(id)) break;
        }
    }
    if (!newId) return { ok: false, reason: 'new_missing' };
    const newMod = mods[newId];
    if (oldMod) {
        const ov = resolvedEntryVersion(oldMod); const nv = resolvedEntryVersion(newMod);
        const rel = compareVersions(ov.version, nv.version);
        if (ov.via) updateLog.logUpdate(`[update] ${entry.pluginId}: the old copy's version is a lone number (${ov.raw}), so ${ov.via} ${ov.version} was compared with the new copy's ${nv.version}`);
        // A newer BUILD of the same version (dev7 -> dev10, from a followed folder): the note says ModPacer saw the order when it installed, and it holds only for the very copy it installed.
        const nextBuild = rel === 'same' && entry.newerBuild === true && newId === entry.newModId;
        if ((rel === 'same' && !nextBuild) || rel === 'older') { updateLog.logUpdate(`[update] ${entry.pluginId}: compared old ${ov.version} with new ${nv.version}: ${rel}`); return { ok: false, reason: 'old_not_older' }; } // 'unknown' is allowed: the note's own ids say which is which
    }
    if (oldMod && copiesChanged(entry, mods, enabled, newId)) return { ok: false, reason: 'old_changed' };
    if (!enabled.includes(newId) && oldMod && enabled.includes(entry.oldModId)) return { ok: false, reason: 'new_disabled' }; // both off = the player's choice (a mod kept disabled)
    return { ok: true, newModId: newId };
}

// Reads Vortex's mod list FRESH (a full read, never the held list) and judges each entry. `settle`: a mod that was only just installed may take a moment to show as listed and switched on, so
// "missing" / "switched off" are looked at again for up to the install wait. Returns a Map oldModId -> verdict, or null when the list could not be read (nothing is removed then).
async function confirmNewVersions(entries, { settle = false } = {}) {
    const cfg = appConfig.loadConfig();
    const until = Date.now() + (settle ? Math.min(installWaitTiming.timeoutMs, 60_000) : 0);
    for (;;) {
        const data = await readFullModList('before removing an old copy');
        if (!data || !data.mods || Object.keys(data.mods).length === 0) {
            if (Date.now() >= until) return null;
        } else {
            const out = new Map();
            for (const e of entries) out.set(e.oldModId, judgeNote(e, data, cfg));
            const waiting = [...out.values()].some((v) => !v.ok && (v.reason === 'new_missing' || v.reason === 'new_disabled'));
            if (!settle || !waiting || Date.now() >= until) return out;
        }
        await new Promise((r) => setTimeout(r, installWaitTiming.pollMs));
    }
}

// A note that failed the test is dropped (it is no longer true), once, with one line in the log. Nothing else is touched: the old mod, its archive and its record stay.
function dropRefusedNote(entry, reason) {
    if (reason === 'new_missing') updateLog.logUpdate(`[update] the new version of ${entry.pluginId} is not in Vortex any more, so the unfinished removal of the old copy was dropped; ${entry.newVersion || 'the new version'} is offered as an update again`);
    else updateLog.logUpdate(`[update] not removing the old copy of ${entry.pluginId}: ${NOTE_REASON_TEXT[reason] || reason}`);
    const saved = oldCopyStore.get(entry.pluginId);
    if (saved && saved.oldModId === entry.oldModId) oldCopyStore.remove(entry.pluginId);
    deferredSwaps.delete(entry.pluginId);
}

// Removes what is left of an old copy and checks it is all gone. `entry` ={ pluginId, oldModId, oldStagingPath, oldDownload, newModId, newFileName, deleteArchive }.
// `phase`: 'mod' (the mod and its folder only) or 'all' (also the old download). The update runs 'all' right after the old mod's removal, BEFORE plugins and rules and whatever
// the rules outcome (2026-10-05, the real SeverActions update: the archive belongs to the old mod, which is already gone from Vortex, and has nothing to do with the rules).
// `onDownload`: called just before the archive step (the row's step log).
// Vortex is asked about ONE mod at a time (the light read), never for its whole mod list (2026-10-13). A mod Vortex no longer lists is not sent a removal (the Update all pass
// "Removing old mods" removes them together, one call, and then calls this for the archive and the checks).
// Returns { complete, left: ['mod' | 'archive' | 'folder' | 'bridge'], download } -- never throws; every decision is in logs/update.log.
async function removeOldCopy(entry, { phase = 'all', onDownload = null, validated = false, settle = false } = {}) {
    const log = (msg) => updateLog.logUpdate(`[${entry.pluginId}] old copy: ${msg}`);
    const cfg = appConfig.loadConfig();
    const left = [];
    let download = { attempted: false };
    try {
        // THE GUARD: never on a note alone. Vortex's list is read fresh and must still hold the new version, installed and switched on (see confirmNewVersions). `validated`: the caller already did this for the whole batch.
        if (!validated) {
            const verdicts = await confirmNewVersions([entry], { settle });
            if (!verdicts) { log("Vortex's mod list could not be read: nothing was removed, the note stays"); return { complete: false, left: ['bridge'], download, silentBeforeSend: true }; }
            const v = verdicts.get(entry.oldModId);
            if (!v.ok) { dropRefusedNote(entry, v.reason); return { complete: false, left: ['mod'], download, refused: v.reason }; }
            if (v.newModId && v.newModId !== entry.newModId) entry = { ...entry, newModId: v.newModId };
        }
        const first = await vctRemoval.probeMod(entry.oldModId);
        if (first === 'unknown') { log("Vortex did not answer when asked about the old mod: nothing changed"); return { complete: false, left: ['bridge'], download, silentBeforeSend: true }; }
        // (1) the mod
        let removalNoAnswer = false; // the removal was sent, Vortex never answered it and still lists the mod: "too busy", not "refused"
        if (first === 'listed') {
            const downloads = await readDownloads();
            const { stagingExists, archiveExists, unverified } = await classifyOldCopy(entry, downloads, cfg);
            if (unverified) { log("Vortex did not answer for its downloads: the old copy is left for later, nothing was removed"); return { complete: false, left: ['bridge'], download, silentBeforeSend: true }; }
            const { ok, real, unreadable, noAnswer } = await vctRemoval.removeModThroughBridge(entry.oldModId, { stagingExists, archiveExists, stagingRoot: cfg.vortexStagingFolder, stagingPath: entry.oldStagingPath }, log);
            if (unreadable) { log('Vortex did not answer: the old copy is left for later, nothing was removed'); return { complete: false, left: ['bridge'], download, silentBeforeSend: true }; }
            removalNoAnswer = !ok && !!noAnswer;
            log(`old mod ${entry.oldModId}: ${real ? "Vortex's own removal (its folder and archive are there)" : `record-only (${!stagingExists ? 'its staging folder has no files left' : 'its archive was not found on disk'}, so nothing is left for Vortex to undeploy)`}${ok ? '' : ' -- FAILED'}`);
        }
        // (2) the download: right after the mod (Update Collection's order), whatever happens to the rules later. Never while Vortex still lists the old mod.
        const hasIdentity = !!(entry.oldDownload && (entry.oldDownload.archiveId || entry.oldDownload.md5 || entry.oldDownload.fileName));
        const wantsDownload = phase === 'all' && entry.deleteArchive && hasIdentity;
        const afterMod = wantsDownload ? await vctRemoval.probeMod(entry.oldModId) : null;
        const modsUnreadable = afterMod === 'unknown';
        const modStillListed = modsUnreadable || afterMod === 'listed';
        if (afterMod === 'gone') modHold.noteRemoved(entry.oldModId);
        if (modsUnreadable) log('Vortex did not answer after the removal: its archive is left alone for now');
        else if (modStillListed) log('Vortex still lists the old mod: its archive is left alone for now');
        if (wantsDownload && !modStillListed) {
            if (onDownload) onDownload();
            const held = modHold.get();
            let r = null;
            for (let attempt = 1; attempt <= 2; attempt++) {
                r = await deleteOldDownload({ pluginId: entry.pluginId, oldDownload: entry.oldDownload, allMods: (held && held.mods) || {}, excludeIds: [entry.oldModId, entry.newModId], cfg });
                if (r.deleted === true || r.deleted === 'record_only' || oldCleanup.LEFT_ALONE_ON_PURPOSE.includes(r.reason)) break;
            }
            download = { attempted: true, ...r };
            const dlName = r.fileName || (entry.oldDownload && entry.oldDownload.fileName) || 'file';
            if (r.deleted === true || r.deleted === 'record_only') updateLog.logUpdate(`[${entry.pluginId}] the old download ${dlName} was removed with the old version`);
            else if (!oldCleanup.LEFT_ALONE_ON_PURPOSE.includes(r.reason)) {
                // An old file in a folder is not worth a warning on the row: one plain line says why, and the old-download check tries again at the next check (no row warning, never a failed update).
                const why = r.reason === 'downloads_unavailable' ? 'Vortex did not answer for its downloads' : r.fileGone === false ? 'the file could not be deleted (it may be in use)' : r.recordGone === false ? "Vortex still lists it" : (r.reason || 'it could not be finished');
                updateLog.logUpdate(`[${entry.pluginId}] the old download ${dlName} was not removed (${why}); trying again at the next check`);
                downloadState.addPendingCleanup({
                    pluginId: entry.pluginId, fileName: r.fileName || (entry.oldDownload && entry.oldDownload.fileName) || entry.oldDownload.archiveId, archiveId: entry.oldDownload.archiveId || null,
                    md5: entry.oldDownload.md5 || null, fileSize: entry.oldDownload.fileSize || null, newFileName: entry.newFileName || null, oldModId: entry.oldModId, newModId: entry.newModId, waitingOnRules: false,
                });
            }
        }
        // (3) look: the two checks that make an update "Updated" (the old mod is gone from Vortex, its staging folder is gone), with a moment for Vortex to finish what it was asked.
        // The old ARCHIVE is not one of them (director, 2026-10-28): a file left in the downloads folder is never a failed update.
        const check = { mod: false, folder: false, unreadable: false };
        let unanswered = 0; // reads in a row that got no answer: a busy Vortex is asked less often
        for (let i = 0; i < oldCopyWait.tries; i++) {
            // Once Vortex has shown the old mod gone it is not asked again; the folder is looked at on disk.
            const p = check.mod ? 'gone' : await vctRemoval.probeMod(entry.oldModId);
            if (p === 'unknown') { check.unreadable = true; unanswered += 1; }
            else {
                check.unreadable = false; unanswered = 0;
                if (!check.mod) check.mod = p === 'gone';
                if (check.mod) modHold.noteRemoved(entry.oldModId);
                check.folder = !fs.existsSync(entry.oldStagingPath);
            }
            if (!check.unreadable && check.mod && check.folder) break;
            if (i < oldCopyWait.tries - 1) await new Promise((r) => setTimeout(r, helperClient.pollDelay(oldCopyWait.ms, unanswered)));
        }
        // THE FALLBACK for the folder (a plain delete; nothing is backed up): the Bridge's real removal (Update Collection's way) was asked and the mod's record is gone, but the folder is still there. Only inside Vortex's staging folder (never the folder itself), and only when no listed mod uses it. Logged.
        if (!check.unreadable && !check.folder && insideStaging(cfg.vortexStagingFolder, entry.oldStagingPath)) {
            if ((await vctRemoval.probeMod(entry.oldModId)) === 'gone') {
                const target = path.resolve(entry.oldStagingPath).toLowerCase();
                const held = modHold.get();
                const used = Object.entries((held && held.mods) || {}).some(([id, m]) => id !== entry.oldModId && m && m.installationPath && path.resolve(cfg.vortexStagingFolder, m.installationPath).toLowerCase() === target);
                if (!used) {
                    cleanupOldStaging(entry.oldStagingPath);
                    check.folder = !fs.existsSync(entry.oldStagingPath);
                    log(check.folder ? "Vortex left the old mod's folder, so ModPacer deleted it itself (no copy is kept)" : "Vortex left the old mod's folder, and ModPacer could not delete it");
                } else log('Vortex left the folder but a listed mod uses it: left alone');
            }
        }
        if (check.unreadable) left.push('bridge');
        else if (removalNoAnswer && !check.mod) { // Vortex never answered the removal and still lists the old mod: the row says it was too busy; the old copy is kept for a later try
            left.push('busy');
            log('Vortex busy; old version kept for retry');
        } else {
            if (!check.mod) left.push('mod');
            if (!check.folder) left.push('folder');
        }
        log(left.length === 0 ? 'gone: its Vortex record and its staging folder' : `still there: ${left.join(', ')}`);
        return { complete: left.length === 0, left, download };
    } catch (e) {
        log(`stopped by an error: ${e.message}`);
        return { complete: false, left: left.length ? left : ['bridge'], download };
    }
}

// A saved entry's retry (the row's Try again, and the next run of ModPacer): asks Vortex's state first, then does the whole removal again.
async function finishOldCopy(entry) {
    const state = await getWritableState();
    if (state !== 'connected') return { complete: false, left: ['bridge'], reason: state };
    return removeOldCopy(entry, { phase: 'all' });
}

// "Installed" means Vortex says so. ModPacer hands the install to Vortex, then PAUSES (pauseMs, 30 s) before the first look: right after the hand-over Vortex's Mods page still
// reads "Never Installed" (2026-10-27, iActions for SkyrimNet: the deploy question came up while Vortex had not finished). Then the Bridge is asked for the mod (GET /mods) and
// modShowsInstalled checks three things: installed (state), switched on (unless it was off before the update), and the new version. Not yet true: asked again every few seconds
// (pollMs, slower while Vortex does not answer) up to timeoutMs from the hand-over (300 s). The download's own link to the mod is no signal: ModPacer sets it itself right after the
// hand-over (setDownloadInstalled), so it was true at once. Returns { ok, seconds, signal } or { ok: false, seconds, listed }.
let installWaitTiming = { timeoutMs: 300_000, pauseMs: 30_000, pollMs: 4000 };
function setInstallWaitTiming(t) {
    const { fastMs, slowMs, fastPolls, ...rest } = t || {}; // the old fast/slow pair is one poll now: slowMs still sets it for the tests that pass it
    installWaitTiming = { ...installWaitTiming, ...rest, ...(slowMs !== undefined ? { pollMs: slowMs } : {}) };
}
function modShowsInstalled(data, { modId, version, expectEnabled, oldModId }) {
    const mod = data && data.mods && data.mods[modId];
    if (!mod) return false;
    if (mod.state && mod.state !== 'installed') return false;
    if (version && entryVersion(mod) !== version) return false;
    if (expectEnabled && !(data.enabledModKeys || []).includes(modId)) return false;
    if (oldModId && oldModId !== modId && data.mods[oldModId]) return false;
    return true;
}
async function waitForVortexInstall(check) {
    const t = installWaitTiming;
    const started = Date.now();
    const secs = () => Math.round((Date.now() - started) / 100) / 10;
    const note = (line) => updateLog.logUpdate(`[${check.pluginId || check.modId}] ${line}`);
    if (t.pauseMs > 0) {
        note(`waiting ${Math.round(t.pauseMs / 1000)} s before asking Vortex whether ${check.modId} is installed`);
        await new Promise((r) => setTimeout(r, t.pauseMs));
    }
    let polls = 0;
    let unanswered = 0; // reads in a row that got no answer: a busy Vortex is asked less and less often
    let listed = false;
    let shownVersion = null; // the version Vortex last showed for this mod, so a mismatch with the version sent can be said plainly
    for (;;) {
        polls += 1;
        const data = await helperClient.getAllMods();
        unanswered = data ? 0 : unanswered + 1;
        const mod = data && data.mods && data.mods[check.modId];
        listed = !!mod;
        if (mod) shownVersion = entryVersion(mod) || null;
        const ok =!!data && modShowsInstalled(data, { modId: check.modId, version: check.version, expectEnabled: check.expectEnabled });
        const enabled = !!data && (data.enabledModKeys || []).includes(check.modId);
        note(`ask ${polls} (${secs()} s): ${!data ? 'Vortex did not answer' : !mod ? 'not listed yet' : `state ${mod.state || 'unknown'}, version ${entryVersion(mod) || 'none'}, ${enabled ? 'switched on' : 'switched off'}`}${ok ? ': installed' : ''}`);
        if (ok) return { ok: true, seconds: secs(), signal: 'Vortex lists it as installed, at the new version' + (check.expectEnabled ? ' and switched on' : '') };
        if (Date.now() - started >= t.timeoutMs) return { ok: false, seconds: secs(), listed, shownVersion };
        await new Promise((r) => setTimeout(r, helperClient.pollDelay(t.pollMs, unanswered)));
    }
}

// What Vortex needs to know a mod is "from Nexus" (queue: nexus-details-in-vortex, 2026-10-11). Facts from Vortex's public source (read for facts only):
//  * the "missing identification information" warning (VersionIconButton.tsx -> util/modUpdateState.js isIdValid) goes away when a Nexus-sourced mod has
//    attributes.fileId (or revisionId); so fileId is the one that matters, and modId + downloadGame + source are what update checks and collections read.
//  * Vortex's own install also stores category (Nexus's category_id), author, pictureUrl, modName and uploadedTimestamp from the Nexus API
//    (nexus_integration/index.tsx processAttributes); nothing refills them later for a mod installed without them, so they are sent when the API answered.
// `id` = { gameDomain, modId, fileId?, info?, file? } built by the engine; only keys with a real value are sent. Never anything secret.
function nexusAttributes(id) {
    if (!id || !id.modId) return {};
    const info = id.info || {}, file = id.file || {};
    const out = { source: 'nexus', modId: Number(id.modId), downloadGame: id.gameDomain || 'skyrimspecialedition' };
    if (id.fileId) out.fileId = Number(id.fileId);
    if (info.name) out.modName = info.name;
    if (info.author) out.author = info.author;
    if (info.category_id) out.category = info.category_id;
    if (info.picture_url) out.pictureUrl = info.picture_url;
    if (file.uploaded_timestamp) out.uploadedTimestamp = file.uploaded_timestamp;
    return out;
}

// ---------------------------------------------------------------------------------------------
// UPDATE ALL, IN TWO PASSES (queue: update-all-installs-every-new-mod-first-then-removes-the-old-mods-together-in-one-call..., 2026-10-13; director: "Removing all the old mods at the
// end, in one call, like Update Collection does, is fine. We would just need to make sure we say Removing old mods.").
// Each mod's update used to remove its own old mod and carry its own rules, and each of those took Vortex about 70 s and 32 s. Now, inside an Update all (`defer: true`):
//   PASS 1, per mod, in the order shown: extract, snapshot, install the new copy, wait until Vortex lists it, switch its plugins on, carry the new mod's OWN rules. The old copy stays
//     installed and the mod is remembered here (deferredSwaps) and in pending-old-copies.json, so nothing is lost if Vortex stops answering.
//   PASS 2, "Removing old mods" (finishDeferred): ONE removal for all the old mods of the mods whose pass 1 worked, ONE look at Vortex, then the old downloads, per mod.
//   PASS 3 (finishDeferred): the rest of the carry-over (collections, other mods' rules) as ONE rules batch for the whole list, read back once.
// A single update (`defer` not set) does everything for its mod in the old order. The end state is the same either way. A mod whose pass 1 failed keeps its old copy.
// ---------------------------------------------------------------------------------------------
const deferredSwaps = new Map(); // pluginId -> everything pass 2 and pass 3 need (memory only; the files are the snapshot and pending-old-copies.json)
function isDeferred(pluginId) { return deferredSwaps.has(pluginId); }
function deferredIds() { return [...deferredSwaps.keys()]; }
function clearDeferred() { deferredSwaps.clear(); }
function deferredResult(ctx) {
    return { ok: true, deferred: true, oldModId: ctx.oldModId, newModId: ctx.newModId, wasEnabled: ctx.wasEnabled, plugins: ctx.plugins, fomodWarnings: ctx.fomodWarnings, fresh: false };
}

// The new copy must be in exactly the old copy's collections: whatever Vortex (or a leftover rule that happens to match its name) added is taken out again. Worked out from the
// held mod list, which already shows the new mod and the rule moves ModPacer made (never a new read of Vortex's list). `entries`: [{ pluginId, newModId, oldCollectionIds }], all
// taken out in ONE batch. Returns Map pluginId -> { carried: [names], removedExtra: [names], failedItems: [items], unconfirmedItems: [items] }.
async function takeOutExtraCollections(entries, fallbackMods) {
    const held = modHold.get();
    const mods = (held && held.mods) || fallbackMods || {};
    const names = (ids) => ids.map((id) => collectionMembership.collectionName(mods, id));
    const out = new Map();
    const extraItems = []; const byItem = new Map();
    for (const e of entries) {
        const rec = { carried: names(e.oldCollectionIds || []), removedExtra: [], failedItems: [], unconfirmedItems: [] };
        out.set(e.pluginId, rec);
        if (!mods[e.newModId]) continue; // the new copy is not in the list: nothing to compare
        const extra = collectionMembership.membershipOf(e.newModId, mods).filter((m) => !(e.oldCollectionIds || []).includes(m.collectionModId));
        for (const { collectionModId, rules } of extra) for (const rule of rules) { const item = { kind: 'extra', modId: collectionModId, remove: rule }; extraItems.push(item); byItem.set(item, e.pluginId); }
        if (extra.length > 0) {
            rec.removedExtra = names(extra.map((x) => x.collectionModId));
            updateLog.logUpdate(`[${e.pluginId}] the new copy was in collections the old copy was not in (${rec.removedExtra.join(', ')}): taken out again`);
        }
    }
    if (extraItems.length === 0) return out;
    const res = await applyAndConfirmRules(extraItems);
    for (const i of res.failed) out.get(byItem.get(i)).failedItems.push(i);
    for (const i of res.unconfirmed) out.get(byItem.get(i)).unconfirmedItems.push(i);
    modHold.noteRules(extraItems.filter((i) => !res.failed.includes(i) && !res.unconfirmed.includes(i)));
    return out;
}

// What one finished update tells the page (and the log): the same shape whichever way it ran. `ruleItems` = every rule change planned for this mod; `ruleResult` = the outcome of
// applying them ({ failed, unconfirmed }); `collections` = what takeOutExtraCollections said for this mod ({ carried, removedExtra, failedItems, unconfirmedItems }).
function finalizeSwap({ pluginId, oldModId, newModId, fresh, wasEnabled, enableOk, plugins, oldCopy, oldCopyEntry, oldDownloadResult, oldStagingPath, ruleItems, ruleResult, collections, snapshot, snapshotPath, skippedOwnRules, fileOverridesToCopy, fomodWarnings }) {
    const failedKeys = new Set([...ruleResult.failed, ...ruleResult.unconfirmed].map((i) => stableStringify(stripKind(i))));
    const confirmed = (item) => !failedKeys.has(stableStringify(stripKind(item)));
    const membershipMoves = ruleItems.filter((i) => i.kind === 'membership').map((i) => ({ collectionModId: i.modId, ok: confirmed(i) }));
    const ruleMoves = ruleItems.filter((i) => i.kind === 'repoint' || i.kind === 'remove_duplicate')
        .map((i) => ({ modId: i.modId, ok: confirmed(i), action: i.kind === 'repoint' ? 'repointed' : 'removed_duplicate' }));
    const partial = [];
    // 'rules' = a read that SUCCEEDED shows a change missing; 'rules_unchecked' = Vortex could not be asked (too busy), so nothing is known to be wrong.
    if (ruleResult.failed.length > 0 || collections.failedItems.length > 0) partial.push('rules');
    else if (ruleResult.unconfirmed.length > 0 || collections.unconfirmedItems.length > 0) partial.push('rules_unchecked');
    if (!enableOk) { partial.push('enable'); snapshot.enableFailed = true; }

    // The old copy was removed (mod, archive, folder) before the rules. What is still there is remembered and removed again later (Try again, the next check). A partial rules outcome is
    // kept separately (the snapshot and its Try again) and never holds the archive back.
    if (oldCopyEntry) {
        if (oldCopy.refused) oldCopyStore.remove(pluginId); // the guard found the new version missing: no note survives that
        else if (!oldCopy.complete) oldCopyStore.add({ ...oldCopyEntry, left: oldCopy.left, waitingOnRules: partial.length > 0 });
        else oldCopyStore.remove(pluginId);
    }
    const lastItems = ruleItems;
    if (fresh) {
        updateLog.logUpdate(`[${pluginId}] installed as new (${newModId})${partial.length ? `; not everything worked (${partial.join(', ')})` : ''}${updateProgress.timing(pluginId)}`);
    } else if (partial.length === 0) {
        removeSnapshot(snapshotPath);
        updateLog.logUpdate(`[${pluginId}] collections carried: ${collections.carried.length}${collections.carried.length ? ` (${collections.carried.join(', ')})` : ''}; rule changes: ${lastItems.filter((i) => i.kind !== 'membership').length}`);
        updateLog.logUpdate(`[${pluginId}] update complete (${oldModId} -> ${newModId})${updateProgress.timing(pluginId)}`);
    } else {
        snapshot.ruleItems = lastItems;
        fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2), 'utf8');
        updateLog.logUpdate(`[${pluginId}] update installed but not everything carried over (${partial.join(', ')}); ${ruleResult.failed.length + collections.failedItems.length} rule change(s) missing, ${ruleResult.unconfirmed.length + collections.unconfirmedItems.length} could not be checked; snapshot kept at ${snapshotPath}${updateProgress.timing(pluginId)}`);
    }
    return {
        ok: true, oldModId, newModId, wasEnabled,
        collections: { carried: collections.carried, removedExtra: collections.removedExtra, failedExtra: collections.failedItems.length, unconfirmedExtra: collections.unconfirmedItems.length },
        membershipMoves, ruleMoves, skippedOwnRules, fileOverridesToCopy, fomodWarnings,
        partial, failedRuleCount: ruleResult.failed.length + ruleResult.unconfirmed.length + collections.failedItems.length + collections.unconfirmedItems.length,
        oldDownload: oldDownloadResult, oldStagingPath, oldCopy: { complete: oldCopy.complete && partial.length === 0, left: oldCopy.left, waitingOnRules: partial.length > 0, ...(oldCopy.refused ? { refused: oldCopy.refused } : {}) }, plugins,
        snapshotPath: partial.length === 0 || fresh ? null : snapshotPath,
        fresh,
    };
}

// The short pause before plugins Vortex would not switch on are checked once more (tests set it to 0).
let pluginRecheckMs = 3000;
function setPluginRecheckMs(ms) { pluginRecheckMs = ms; }

// The mod's plugins, a second switch separate from the mod's: only when the mod itself is on. Returns { turnedOn, failed, heldOff }.
async function switchPluginsOn({ pluginId, newStagingPath, oldPluginStates, enableDisabled, wasEnabled, enableOk }) {
    const plugins = { turnedOn: 0, failed: [], heldOff: [] };
    if (wasEnabled && enableOk) {
        const plugPlan = modPlugins.planPlugins({ newNames: modPlugins.listPluginFiles(newStagingPath), oldStates: enableDisabled ? {} : oldPluginStates, modWasEnabled: true }); // a mod just switched on: all its plugins are new to the list
        plugins.heldOff = plugPlan.heldOff;
        if (plugPlan.enable.length > 0) {
            updateProgress.step(pluginId, 'enabling_plugins');
            const r = await modPlugins.enablePlugins(plugPlan.enable);
            plugins.turnedOn = r.turnedOn.length;
            plugins.failed = r.failed;
            updateLog.logUpdate(`[${pluginId}] plugins: turned on ${r.turnedOn.length} of ${plugPlan.enable.length}${r.failed.length ? `; Vortex would not switch on ${r.failed.join(', ')} yet (tried again before the deploy)` : ''}`);
            // Vortex can be a moment behind: ask once more, after a short pause, before anything is called a failure.
            if (r.failed.length > 0) {
                await new Promise((res) => setTimeout(res, pluginRecheckMs));
                const states = await modPlugins.readPluginStates(r.failed);
                const nowOn = r.failed.filter((n) => states[n] === 'on');
                plugins.turnedOn += nowOn.length;
                plugins.failed = r.failed.filter((n) => states[n] !== 'on');
                updateLog.logUpdate(`[${pluginId}] plugins turned on ${plugins.turnedOn}, rechecked: ${plugins.failed.length === 0 ? 'enabled' : 'not enabled'}`);
            }
        }
        if (plugPlan.heldOff.length > 0) {
            const putBack = await modPlugins.keepOff(plugPlan.heldOff);
            updateLog.logUpdate(`[${pluginId}] plugins left off, as the person had them: ${plugPlan.heldOff.join(', ')}${putBack.length ? `; switched back off after the swap: ${putBack.join(', ')}` : ''}`);
        }
    }
    return plugins;
}

// Installs never overlap (queue: an-update-that-fails-because-vortex-is-busy..., 2026-10-28): Vortex keeps working on a mod for a while after it first lists it
// (plugin scanning, deploy bookkeeping), and an install sent on top of that timed out. Before the next mod's install starts, Vortex is asked about the previous
// new mod until it answers quickly twice in a row (up to the usual wait). Tests shorten the pauses with setVortexWaitTiming and setIdleTiming.
let lastInstall = null; // { pluginId, modId, at }
let idleTiming = { quickMs: 3000, pauseMs: 1000, forgetMs: 10 * 60 * 1000 };
function setIdleTiming(t) { idleTiming = { ...idleTiming, ...t }; }
function forgetLastInstall() { lastInstall = null; }
async function waitForPreviousInstall(pluginId) {
    const prev = lastInstall;
    if (!prev || prev.pluginId === pluginId) return;
    if (Date.now() - prev.at > idleTiming.forgetMs) { lastInstall = null; return; }
    const started = Date.now();
    updateLog.logUpdate(`[${pluginId}] waiting for Vortex to finish ${prev.pluginId} before starting ${pluginId}`);
    let quick = 0;
    while (Date.now() - started < vortexWait.totalMs) {
        const state = await waitForVortexAnswer({ budgetMs: vortexWait.totalMs - (Date.now() - started) });
        if (state !== 'connected') break;
        const t0 = Date.now();
        const p = await vctRemoval.probeMod(prev.modId);
        if (p !== 'unknown' && Date.now() - t0 <= idleTiming.quickMs) { quick += 1; if (quick >= 2) break; } else quick = 0;
        await new Promise((r) => setTimeout(r, quick ? idleTiming.pauseMs : vortexWait.pollMs));
    }
    updateLog.logUpdate(`[${pluginId}] Vortex is ${quick >= 2 ? 'idle' : 'still busy (waited ' + Math.round((Date.now() - started) / 1000) + ' s)'}; starting ${pluginId}`);
}

// Fills in Vortex's Variant field on the mod ModPacer has just installed and seen installed: that one attribute, that one mod (the Bridge's set-attributes, safe to repeat, as
// Collection Tools uses it). A busy or silent Vortex is waited for and asked once more, as the install itself is. The Variant is a label: it never fails or marks an update
// (ModPacer remembers the build itself), so one log line is all that is said.
async function writeVariant(pluginId, modId, variant) {
    try {
        let ok = await helperClient.setModAttributes(modId, { variant });
        if (!ok) {
            const why = helperClient.lastFailure('/mods/set-attributes');
            if (why && why.busy && (await waitForVortexAnswer()) === 'connected') ok = await helperClient.setModAttributes(modId, { variant });
        }
        if (ok) modHold.noteAttributes(modId, { variant });
        const why = ok ? null : helperClient.lastFailure('/mods/set-attributes');
        updateLog.logUpdate(ok ? `[${pluginId}] Vortex's Variant for ${modId} set to ${variant}`
            : `[${pluginId}] Vortex's Variant for ${modId} was not set (${why ? why.text : 'Vortex gave no reason'}); the update itself is not affected`);
    } catch (e) {
        updateLog.logUpdate(`[${pluginId}] Vortex's Variant for ${modId} was not set (${e.message}); the update itself is not affected`);
    }
}

async function _finishSwap({ pluginId, archivePath, newVersion, oldModId, oldMod, allMods, enabledModKeys, plan, displayName, urlKind, ifDisabled, nexusIdentity, newerBuild = false, variant = null, copies = null, defer = false }) {
    const cfg = appConfig.loadConfig();
    const archiveFileName = path.basename(archivePath);
    const archiveBaseName = path.basename(archivePath, path.extname(archivePath));
    const archiveMd5 = await hashFileMd5(archivePath);
    const archiveStat = fs.statSync(archivePath);
    // A name another mod of this Update all just took is not free either (the held list shows it; allMods IS the held list, edited as mods are created).
    const newModId = resolveAvailableModId(archiveBaseName, allMods, archiveMd5);
    const newStagingPath = path.join(cfg.vortexStagingFolder, newModId);
    await waitForPreviousInstall(pluginId);
    // Pure local work first (nothing in Vortex changes yet): a bad archive fails here, before the old mod is touched.
    updateProgress.step(pluginId, 'extracting');
    await installArchive.extractPlan(plan, archivePath, newStagingPath);

    // A blank catalog version falls back to the extracted manifest's own version (see readExtractedVersion).
    const resolvedVersion = newVersion || readExtractedVersion(newStagingPath, pluginId) || '';
    const isFomod = plan.kind === 'fomod';
    const sourceType = urlKind === 'nexus' ? 'nexus' : 'offsite';
    const newMod = {
        name: displayName || newModId,
        source: { type: sourceType, md5: archiveMd5, fileSize: archiveStat.size, version: resolvedVersion, logicalFilename: archiveFileName },
        choices: isFomod ? { type: 'fomod', options: plan.choicesUsed.options } : undefined,
    };
    // Reuses a download Vortex already has for this exact archive before registering a new one (the "two rows" fix).
    const archiveId = await resolveOrRegisterArchiveId(archiveFileName, archiveMd5, archiveStat.size);
    // A mod that is not in Vortex at all (oldModId null) is installed as new: every step that needs an old copy is skipped
    // (no snapshot, no rules carried over, no old mod removed, no old-download cleanup), and the new mod is switched on.
    const fresh = !oldModId;
    const oldModRecord = fresh ? {} : (allMods[oldModId] || {});
    const fileOverridesToCopy = fresh ? [] : carryableFileOverrides(oldModRecord, newStagingPath);
    const oldInstallationPath = oldModRecord.installationPath || oldModId;
    const oldStagingPath = fresh ? null : path.join(cfg.vortexStagingFolder, oldInstallationPath);

    // 1. READ -- the snapshot, and the rule plan worked out from it, before anything in Vortex changes.
    let snapshot = { wasEnabled: true, oldDownload: null };
    let ruleItems = [];
    let skippedOwnRules = [];
    let snapshotPath = null;
    let oldCollectionIds = null; // the collections the old copy was in at the moment of the update (null for a fresh install)
    let oldPluginStates = null; // each of the old mod's plugins: on / off / ghosted / unknown, read now while Vortex still lists them
    if (!fresh) {
        const dataFolder = cfg.skyrimInstallPath ? path.join(cfg.skyrimInstallPath, 'Data') : null;
        oldPluginStates = await modPlugins.readPluginStates(modPlugins.listPluginFiles(oldStagingPath), { dataFolder });
        snapshot = buildUpdateSnapshot({ pluginId, oldModId, allMods, enabledModKeys, oldMod });
        const referencingCollections = matchCollectionsFromRules(oldModId, allMods, getRulesByCollection(allMods));
        ({ items: ruleItems, skippedOwnRules } = planRuleItems({ oldModId, oldRecord: oldModRecord, allMods, pluginId, newModId, newMod, referencingCollections }));
        snapshot.newModId = newModId;
        snapshot.ruleItems = ruleItems;
        // The collections the old copy is in right now (Vortex's own view): the new copy must end in exactly these.
        oldCollectionIds = [...new Set(referencingCollections.map((h) => h.collectionModId))];
        snapshot.collectionIds = oldCollectionIds;
        snapshotPath = writeSnapshot(snapshot);
        updateLog.logUpdate(`[${pluginId}] update ${oldModId} -> ${newModId}: snapshot saved (${ruleItems.length} rule change(s)) at ${snapshotPath}`);

    } else {
        updateLog.logUpdate(`[${pluginId}] not in Vortex: installing ${newModId} as new (no old copy to replace)`);
    }

    // 3. INSTALL the new mod.
    updateProgress.step(pluginId, 'installing');
    const newRecord = {
        id: newModId, state: 'installed', type: '', installationPath: newModId,
        ...(archiveId ? { archiveId } : {}), // a sibling of attributes on the real mod record, never nested inside it
        ...(fileOverridesToCopy.length > 0 ? { fileOverrides: fileOverridesToCopy } : {}),
        attributes: {
            // name = the mod's own folder/id; customFileName = the nicer display name (the same split Vortex itself uses).
            name: newModId,
            installTime: new Date().toISOString(),
            ...(displayName ? { customFileName: displayName } : {}),
            fileName: archiveFileName,
            logicalFileName: archiveFileName,
            fileMD5: archiveMd5,
            fileSize: archiveStat.size,
            version: resolvedVersion,
            // "unknown", not "offsite": the real value Vortex assigns a plain archive install with no recognized provenance.
            source: sourceType === 'nexus' ? 'nexus' : 'unknown',
            ...(isFomod ? { installerChoices: newMod.choices } : {}),
            ...(sourceType === 'nexus' ? nexusAttributes(nexusIdentity) : {}), // a GitHub mod sends none of it
        },
    };
    let created = await helperClient.createMod(newModId, newRecord);
    let why = created ? null : helperClient.lastFailure('/mods/create');
    if (!created) {
        // ALWAYS say why: one plain line with the reason, and one short debug line with the call's own error.
        updateLog.logUpdate(`[${pluginId}] the install failed: ${why ? why.text : 'Vortex gave no reason'}`);
        updateLog.logArea('vortex', `[${pluginId}] create-mod: ${why ? `busy=${why.busy} refused=${why.refused} status=${why.status || 'none'}` : 'no error recorded'}`);
        // Vortex busy or silent: wait for it to be idle, then try once more (create-mod is safe to repeat: the same id just overwrites the same record).
        // A refusal (an error answer) or a closed Vortex is not retried.
        if (why && why.busy) {
            updateLog.logUpdate(`[${pluginId}] Vortex was busy: waiting for it to answer, then trying the install once more (try 2 of 2)`);
            const state = await waitForVortexAnswer();
            if (state === 'connected') {
                created = await helperClient.createMod(newModId, newRecord);
                if (created) updateLog.logUpdate(`[${pluginId}] try 2 of 2 worked`);
                else { why = helperClient.lastFailure('/mods/create'); updateLog.logUpdate(`[${pluginId}] try 2 of 2 failed too: ${why ? why.text : 'Vortex gave no reason'}`); }
            } else updateLog.logUpdate(`[${pluginId}] try 2 of 2 not made: Vortex did not come back (${state})`);
        }
    }
    const failDetail = why ? why.text : null;
    if (!created && fresh) {
        fs.rmSync(newStagingPath, { recursive: true, force: true });
        updateLog.logUpdate(`[${pluginId}] installing as new failed; nothing was changed`);
        return { ok: false, reason: 'install_failed', detail: failDetail };
    }
    if (!created) {
        // The old mod is only removed AFTER the new one is confirmed in, so it is still exactly as it was: nothing to restore.
        // A Vortex that does not answer is NOT "the old version is gone": ask again after it has answered, and only a real "not listed" starts a restore.
        let stillThere = await vctRemoval.probeMod(oldModId);
        for (let i = 0; i < 3 && stillThere === 'unknown'; i++) { await waitForVortexAnswer(); stillThere = await vctRemoval.probeMod(oldModId); }
        if (stillThere === 'unknown') {
            updateLog.logUpdate(`[${pluginId}] the install failed and Vortex would not say whether the old version is still listed; nothing was restored (its saved record is at ${snapshotPath})`);
            return { ok: false, reason: 'vortex_unfinished', snapshotPath, detail: failDetail };
        }
        fs.rmSync(newStagingPath, { recursive: true, force: true });
        removeSnapshot(snapshotPath);
        if (stillThere === 'listed') {
            updateLog.logUpdate(`[${pluginId}] installing the new version failed; the old version was never touched`);
            return { ok: false, reason: 'update_failed_restored', detail: failDetail };
        }
        updateLog.logUpdate(`[${pluginId}] installing the new version failed AND Vortex no longer lists the old version; its saved record is at ${snapshotPath}`);
        const restored = await restoreOldVersion(snapshot);
        if (restored) return { ok: false, reason: 'update_failed_restored', detail: failDetail };
        fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2), 'utf8');
        updateLog.logUpdate(`[${pluginId}] the old version could not be put back: ${(helperClient.lastFailure('/mods/create') || {}).text || 'Vortex did not list it afterwards'}`);
        return { ok: false, reason: 'update_failed_restore_failed', snapshotPath, detail: failDetail };
    }
    // The download's own side of the link (needs Helper v0.21.0+; a no-op on an older one, never blocks the update).
    if (archiveId) await helperClient.setDownloadInstalled(archiveId, newModId);
    // A mod that was OFF in Vortex: the person chose to enable it with the update ('enable') or keep it off (anything else: the old "change nothing" rule).
    const enableDisabled = ifDisabled === 'enable' && !snapshot.wasEnabled;
    const wasEnabled = enableDisabled ? true : snapshot.wasEnabled;
    const enableOk = wasEnabled ? await helperClient.setModEnabled(newModId, true) : true;
    modHold.noteCreated(newModId, newRecord, wasEnabled && enableOk); // the held mod list shows what ModPacer just did (no new read of Vortex's list)

    // 3a. WAIT for Vortex to really have it: listed (asked about this one mod only, the light read). Nothing after this (plugins, rules, "Updated",
    // the deploy offer) runs before then.
    const sentAt = Date.now();
    updateLog.logUpdate(`[${pluginId}] install sent to Vortex (${newModId})`);
    updateProgress.step(pluginId, 'waiting_for_vortex');
    const seen = await waitForVortexInstall({ pluginId, modId: newModId, version: resolvedVersion, expectEnabled: wasEnabled && enableOk });
    if (!seen.ok) {
        if (seen.shownVersion && resolvedVersion && seen.shownVersion !== resolvedVersion) updateLog.logUpdate(`[${pluginId}] ModPacer sent version ${resolvedVersion} (the file's real version) but Vortex shows ${seen.shownVersion}`);
        updateLog.logUpdate(`[${pluginId}] Vortex had not finished installing ${newModId} after ${Math.round((Date.now() - sentAt) / 1000)} s (${seen.listed ? 'its record is listed but the install is not finished' : 'not listed'}); left out of the deploy`);
        return { ok: false, reason: 'vortex_unfinished', snapshotPath };
    }
    updateLog.logUpdate(`[${pluginId}] Vortex showed ${newModId} as installed after ${seen.seconds} s (${seen.signal})`);
    lastInstall = { pluginId, modId: newModId, at: Date.now() };
    if (variant) await writeVariant(pluginId, newModId, variant); // the new record is made without one: the old copy's is never carried over
    // 3a'. THE OLD COPY, first part: the old mod and its staging folder, through the Bridge (never a direct delete). The old download follows in step 5.
    const od0 = snapshot.oldDownload || {};
    const oldCopyEntry = fresh ? null : {
        pluginId, oldModId, oldStagingPath, oldDownload: { archiveId: od0.archiveId || null, md5: od0.md5 || null, fileName: od0.fileName || null, fileSize: od0.fileSize || null },
        newModId, newVersion: resolvedVersion || null, newFileName: archiveFileName, deleteArchive: !!cfg.deleteOldDownloadAfterUpdate,
        ...(newerBuild ? { newerBuild: true } : {}),
        ...(copies && copies.oldKey === oldModId ? { copies } : {}),
    };
    let oldCopy = { complete: true, left: [] };
    if (oldCopyEntry && !defer) {
        // The old mod and then its archive, right here (after waiting for a busy Vortex; the 'removing_old' step is set there): before the plugins and the rules, and whatever their outcome (the archive belongs to the old mod, which is gone).
        oldCopy = await removeOldCopyPatiently(oldCopyEntry, { pluginId, onDownload: () => updateProgress.step(pluginId, 'deleting_old_download') });
    }

    // 3b. THE PLUGINS -- a second switch, separate from the mod's. Only when the mod itself is on (it was, or this is a fresh
    // install that was just switched on): a mod the person turned off is left exactly as it was, plugins included.
    const plugins = await switchPluginsOn({ pluginId, newStagingPath, oldPluginStates, enableDisabled, wasEnabled, enableOk });

    // 4. APPLY the saved rules in one batch and confirm they took (the step only shows when there are rules to carry). In an Update all only the new mod's OWN rules go now (they do
    // not depend on the old copy being gone); the rest is carried for every mod at once, after "Removing old mods".
    const ownOnly = defer && !fresh;
    const nowItems = ownOnly ? ruleItems.filter((i) => i.kind === 'own') : ruleItems;
    if (nowItems.length > 0) updateProgress.step(pluginId, 'carrying_rules');
    const ruleResult = await applyAndConfirmRules(nowItems);
    {
        const bad = new Set([...ruleResult.failed, ...ruleResult.unconfirmed]);
        modHold.noteRules(nowItems.filter((i) => !bad.has(i)));
    }

    if (ownOnly) {
        // PASS 1 ends here. The old copy stays installed and is listed for a retry; the snapshot (with the whole rule plan) is on disk.
        fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2), 'utf8');
        oldCopyStore.add({ ...oldCopyEntry, left: ['mod'], waitingOnRules: true, deferred: true });
        const ctx = {
            pluginId, oldModId, newModId, newMod, oldModRecord, oldStagingPath, oldCopyEntry, snapshot, snapshotPath, oldCollectionIds, plugins, wasEnabled, enableOk,
            ownItems: nowItems, ownResult: ruleResult, skippedOwnRules, fileOverridesToCopy, fomodWarnings: isFomod ? plan.warnings : [],
        };
        deferredSwaps.set(pluginId, ctx);
        updateLog.logUpdate(`[${pluginId}] installed (${newModId}); the old copy (${oldModId}) waits for "Removing old mods"${updateProgress.timing(pluginId)}`);
        return deferredResult(ctx);
    }

    // 4b. The new copy must be in exactly the old copy's collections (worked out from the held list, which shows the rule moves just made).
    let collections = { carried: [], removedExtra: [], failedItems: [], unconfirmedItems: [] };
    if (!fresh && oldCollectionIds) {
        const extra = await takeOutExtraCollections([{ pluginId, newModId, oldCollectionIds }], allMods);
        collections = extra.get(pluginId);
    }
    return finalizeSwap({
        pluginId, oldModId, newModId, fresh, wasEnabled, enableOk, plugins, oldCopy, oldCopyEntry, oldDownloadResult: (oldCopy && oldCopy.download) || { attempted: false }, oldStagingPath,
        ruleItems, ruleResult, collections, snapshot, snapshotPath, skippedOwnRules, fileOverridesToCopy, fomodWarnings: isFomod ? plan.warnings : [],
    });
}

// A mod whose NEW version Vortex already lists (an earlier try installed it, then ModPacer or Vortex stopped before the old copy was removed): installing it again would make a second
// copy of the same version, so "Update" / "Try again" never sends the install. Looks at the mods Vortex holds for this mod's folder. Returns null (nothing installed yet: install as
// usual) or { newModId, oldModId } (oldModId null when there is no older copy left).
function findInstalledNew(pluginId, allMods, enabledModKeys, newVersion) {
    if (!newVersion) return null;
    const cfg = appConfig.loadConfig();
    if (!cfg.vortexStagingFolder) return null;
    const candidates = [];
    for (const [modId, mod] of Object.entries(allMods)) {
        if (mod.state && mod.state !== 'installed') continue;
        if (findManifestPath(path.join(cfg.vortexStagingFolder, mod.installationPath || modId), pluginId)) candidates.push({ modId, mod });
    }
    const news = candidates.filter((c) => entryVersion(c.mod) === newVersion);
    if (news.length === 0) return null;
    const olds = candidates.filter((c) => !news.includes(c));
    // The old copy is the one that is switched on, or the only other one. Among several switched-off copies none is known to be the one being replaced, so none is removed.
    const on = olds.filter((c) => (enabledModKeys || []).includes(c.modId));
    const old = on.length > 0 ? pickInstalledEntry(on, enabledModKeys) : (olds.length === 1 ? olds[0] : null);
    return { newModId: pickInstalledEntry(news, enabledModKeys).modId, oldModId: old ? old.modId : null };
}

// Takes up a new version that is already in Vortex as if this run had just installed it (pass 1 done): the same remembered state, so pass 2 and 3 finish it. Nothing is installed.
async function adoptInstalledNew({ pluginId, found, allMods, enabledModKeys, displayName, ifDisabled }) {
    const cfg = appConfig.loadConfig();
    const { newModId, oldModId } = found;
    const newRecord = allMods[newModId] || {};
    const attrs = newRecord.attributes || {};
    if (!oldModId) {
        updateLog.logUpdate(`[${pluginId}] the new version (${newModId}) is already in Vortex and no older copy is left: nothing to install`);
        return { ok: true, fresh: false, oldModId: null, newModId, wasEnabled: enabledModKeys.includes(newModId), plugins: { turnedOn: 0, failed: [], heldOff: [] }, partial: [], oldCopy: { complete: true, left: [], waitingOnRules: false }, snapshotPath: null, alreadyInstalled: true };
    }
    const oldModRecord = allMods[oldModId] || {};
    const oldMod = buildModFromLiveData(allMods, oldModId);
    const snapshot = buildUpdateSnapshot({ pluginId, oldModId, allMods, enabledModKeys, oldMod });
    const sourceType = attrs.source === 'nexus' ? 'nexus' : 'offsite';
    const newMod = { name: displayName || newModId, source: { type: sourceType, md5: attrs.fileMD5, fileSize: attrs.fileSize, version: attrs.version || '', logicalFilename: attrs.logicalFileName || attrs.fileName, ...(sourceType === 'nexus' ? { modId: attrs.modId, fileId: attrs.fileId } : {}) } };
    const referencingCollections = matchCollectionsFromRules(oldModId, allMods, getRulesByCollection(allMods));
    const { items: ruleItems, skippedOwnRules } = planRuleItems({ oldModId, oldRecord: oldModRecord, allMods, pluginId, newModId, newMod, referencingCollections });
    const oldCollectionIds = [...new Set(referencingCollections.map((h) => h.collectionModId))];
    snapshot.newModId = newModId; snapshot.ruleItems = ruleItems; snapshot.collectionIds = oldCollectionIds;
    const snapshotPath = writeSnapshot(snapshot);
    const oldStagingPath = path.join(cfg.vortexStagingFolder, oldModRecord.installationPath || oldModId);
    const newStagingPath = path.join(cfg.vortexStagingFolder, newRecord.installationPath || newModId);
    const oldPluginStates = await modPlugins.readPluginStates(modPlugins.listPluginFiles(oldStagingPath), { dataFolder: cfg.skyrimInstallPath ? path.join(cfg.skyrimInstallPath, 'Data') : null });
    const enableDisabled = ifDisabled === 'enable' && !snapshot.wasEnabled;
    const wasEnabled = enableDisabled ? true : snapshot.wasEnabled;
    const enableOk = wasEnabled && !enabledModKeys.includes(newModId) ? await helperClient.setModEnabled(newModId, true) : true;
    const plugins = await switchPluginsOn({ pluginId, newStagingPath, oldPluginStates, enableDisabled, wasEnabled, enableOk });
    const ownItems = ruleItems.filter((i) => i.kind === 'own');
    const ownResult = await applyAndConfirmRules(ownItems);
    { const bad = new Set([...ownResult.failed, ...ownResult.unconfirmed]); modHold.noteRules(ownItems.filter((i) => !bad.has(i))); }
    const od0 = snapshot.oldDownload || {};
    const oldCopyEntry = { pluginId, oldModId, oldStagingPath, oldDownload: { archiveId: od0.archiveId || null, md5: od0.md5 || null, fileName: od0.fileName || null, fileSize: od0.fileSize || null }, newModId, newVersion: attrs.version || null, newFileName: attrs.fileName || null, deleteArchive: !!cfg.deleteOldDownloadAfterUpdate };
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2), 'utf8');
    oldCopyStore.add({ ...oldCopyEntry, left: ['mod'], waitingOnRules: true, deferred: true });
    const ctx = { pluginId, oldModId, newModId, newMod, oldModRecord, oldStagingPath, oldCopyEntry, snapshot, snapshotPath, oldCollectionIds, plugins, wasEnabled, enableOk, ownItems, ownResult, skippedOwnRules, fileOverridesToCopy: [], fomodWarnings: [] };
    deferredSwaps.set(pluginId, ctx);
    updateLog.logUpdate(`[${pluginId}] the new version (${newModId}) is already in Vortex: not installed again; the old copy (${oldModId}) waits for "Removing old mods"`);
    return deferredResult(ctx);
}

// The Bridge's answer, awaited patiently. Vortex that is busy (installing, scanning plugins) answers late or not at all for a while: 'vortex_running_helper_unreachable' and
// 'vortex_starting' are worth waiting for; Vortex closed, the Bridge missing or too old, or Mod Organizer 2 are not, and come back at once. Returns the last state ('connected' when it answered).
// `onWait` is called once, the first time it did not answer.
let vortexWait = { totalMs: 300_000, pollMs: 4000 };
function setVortexWaitTiming(t) { vortexWait = { ...vortexWait, ...t }; }
async function waitForVortexAnswer({ budgetMs = vortexWait.totalMs, onWait = null } = {}) {
    const started = Date.now();
    let told = false;
    let lastState = null, lastNoteAt = 0;
    // The update log's story of this wait (logging only): when it begins, when its state changes or every 30 s, and how it ends.
    const note = (line) => { try { updateLog.logArea('vortex', line); } catch { /* logging only */ } };
    const end = (state) => {
        if (!told) return;
        const waited = waitLog.dur(Date.now() - started);
        if (state === 'connected') note(`Vortex answered after ${waited} (the wait after an update)`);
        else if (state === 'vortex_running_helper_unreachable' || state === 'vortex_starting') note(`gave up after ${waited} (the wait after an update); the old copy is left for later`);
        else note(`stopped waiting after ${waited}: its state is now ${state}`);
    };
    for (;;) {
        const state = await getWritableState();
        if (state === 'connected') { end(state); return state; }
        if (state !== 'vortex_running_helper_unreachable' && state !== 'vortex_starting') { end(state); return state; }
        if (Date.now() - started >= budgetMs) { end(state); return state; }
        if (!told) {
            told = true;
            updateLog.logUpdate('[update] Vortex is not answering yet: waiting for it');
            note(`waiting for Vortex after an update: begins; ${waitLog.beginLine(state, applyStartingWindow(state))}; will wait up to ${waitLog.dur(budgetMs)}`);
            lastState = state; lastNoteAt = Date.now();
            if (onWait) onWait(state);
        } else if (state !== lastState || Date.now() - lastNoteAt >= 30_000) {
            note(`waiting for Vortex after an update: ${waitLog.dur(Date.now() - started)} so far; state ${state}; asked: ${waitLog.askedText(state)}`);
            lastState = state; lastNoteAt = Date.now();
        }
        await new Promise((r) => setTimeout(r, vortexWait.pollMs));
    }
}

// A single update's old copy, after its install: waits for a busy Vortex to answer (the same patient wait as Update all, the row saying "Waiting for Vortex..."), then removes the old copy
// once. Nothing is sent while Vortex is silent; a removal that WAS sent is never sent again (removeOldCopy looks first). If Vortex stays silent the whole wait, the new version stays
// installed and { complete: false, left: ['bridge'] } is returned, so the saved entry is finished by itself at the next check.
async function removeOldCopyPatiently(entry, { pluginId, onDownload = null } = {}) {
    const giveUpAt = Date.now() + vortexWait.totalMs;
    const onWait = () => { updateProgress.ensure(pluginId); updateProgress.markWaiting(pluginId); }; // keeps the step the row is on (begin() would wipe it and leave a bare "Updating...")
    const busy = { complete: false, left: ['bridge'], download: { attempted: false } };
    try {
        // At most two goes: the wait for Vortex, the removal, and, only when Vortex went silent before anything was sent, one more wait and one more go. Never an endless loop.
        for (let go = 1; ; go++) {
            const state = await waitForVortexAnswer({ budgetMs: giveUpAt - Date.now(), onWait });
            if (state !== 'connected') { updateLog.logUpdate(`[${pluginId}] old copy: Vortex did not answer in time: the old copy is left for later`); return busy; }
            updateProgress.step(pluginId, 'removing_old');
            const r = await removeOldCopy(entry, { phase: 'all', onDownload, settle: true });
            if (!r.silentBeforeSend || go >= 2 || Date.now() >= giveUpAt) return r;
            onWait();
            await new Promise((res) => setTimeout(res, vortexWait.pollMs));
        }
    } catch (e) {
        updateLog.logUpdate(`[${pluginId}] old copy: stopped by an error (${e.message}): the old copy is left for later`);
        return busy;
    }
}

// PASS 2 AND PASS 3 of an Update all: "Removing old mods", then the carry-over, for the given mods (their pass 1 already worked). Never throws for an expected outcome.
// Returns { results: { pluginId: <the same result a single update gives> }, lost: [pluginId...], reason? }. A mod Vortex could not be asked about is `lost`: it stays installed with
// its old copy still there, listed, its snapshot saved, and a later call (the row's Try again, the page's Retry) finishes it. Nothing is sent to Vortex twice.
//
// `patient` (the page's Update all): Vortex is busy right after seven installs and answers late, so instead of giving up at the first silence this waits for it (every few seconds, up to
// vortexWait.totalMs; the rows say "Waiting for Vortex..." meanwhile), and a round that loses Vortex halfway is asked again for only the mods left. A removal is never sent twice: every round
// starts by looking at the mod list (removeModsBatch's own probe), and an old copy that is already gone counts as done. Without `patient` (Try again, the automatic finish at a check) it asks once.
// A mod already being finished by another caller is skipped here (neither a result nor lost).
const finishing = new Set();
async function finishDeferred(pluginIds, { patient = false } = {}) {
    const all = [...new Set(pluginIds)].map((id) => deferredSwaps.get(id)).filter((c) => c && !finishing.has(c.pluginId));
    const out = { results: {}, lost: [] };
    if (all.length === 0) return out;
    for (const c of all) finishing.add(c.pluginId);
    const giveUpAt = Date.now() + (patient ? vortexWait.totalMs : 0);
    let todo = all;
    try {
        for (;;) {
            let state;
            if (patient) {
                state = await waitForVortexAnswer({ budgetMs: giveUpAt - Date.now(), onWait: () => { for (const c of todo) { updateProgress.begin(c.pluginId); updateProgress.markWaiting(c.pluginId); } } });
            } else state = await getWritableState();
            if (state !== 'connected') { out.lost = todo.map((c) => c.pluginId); out.reason = state; return out; }
            const round = await finishRound(todo);
            Object.assign(out.results, round.results);
            out.lost = round.lost;
            if (round.reason) out.reason = round.reason; else delete out.reason;
            if (round.lost.length === 0 || !patient || Date.now() >= giveUpAt) return out;
            updateLog.logUpdate(`[update] Vortex stopped answering during "Removing old mods": waiting for it, ${round.lost.length} mod(s) left`);
            todo = todo.filter((c) => round.lost.includes(c.pluginId));
            for (const c of todo) { updateProgress.begin(c.pluginId); updateProgress.markWaiting(c.pluginId); }
            await new Promise((r) => setTimeout(r, vortexWait.pollMs));
        }
    } finally {
        for (const c of all) { finishing.delete(c.pluginId); updateProgress.end(c.pluginId); }
    }
}
async function finishRound(ctxs) {
    const out = { results: {}, lost: [] };
    const cfg = appConfig.loadConfig();
    const t0 = Date.now();
    for (const c of ctxs) { updateProgress.begin(c.pluginId); updateProgress.step(c.pluginId, 'removing_old'); }
    const endProgress = (c) => updateProgress.end(c.pluginId);
    try {
        // ---- PASS 2: Removing old mods ----
        updateLog.logUpdate(`[update] Removing old mods: ${ctxs.length} mod(s)`);
        // THE GUARD for the whole list, one fresh read: a mod whose new version is not in Vortex any more (installed, switched on) is not touched; Vortex unreadable = nothing is removed, all are kept for later.
        const verdicts = await confirmNewVersions(ctxs.map((c) => c.oldCopyEntry));
        if (!verdicts) { updateLog.logUpdate("[update] Vortex's mod list could not be read: no old mod was removed, the notes stay"); out.lost = ctxs.map((c) => c.pluginId); out.reason = 'vortex_running_helper_unreachable'; for (const c of ctxs) endProgress(c); return out; }
        const refused = new Map();
        for (const c of ctxs) { const v = verdicts.get(c.oldModId); if (!v.ok) { dropRefusedNote(c.oldCopyEntry, v.reason); refused.set(c.pluginId, v.reason); } else if (v.newModId !== c.newModId) c.oldCopyEntry = { ...c.oldCopyEntry, newModId: v.newModId }; }
        const downloads = await readDownloads(); // read once for the whole list (it decides real removal or record-only, per mod)
        const entries = []; const unverified = new Set();
        for (const c of ctxs) {
            if (refused.has(c.pluginId)) continue;
            const k = await classifyOldCopy(c.oldCopyEntry, downloads, cfg);
            if (k.unverified) { unverified.add(c.pluginId); updateLog.logUpdate(`[${c.pluginId}] old copy: Vortex did not answer for its downloads: left for later, nothing removed`); continue; }
            entries.push({ modId: c.oldModId, stagingPath: c.oldStagingPath, ...k });
        }
        const removal = await vctRemoval.removeModsBatch(entries, { staging: cfg.vortexStagingFolder, log: (msg) => updateLog.logUpdate(`[update] old mods: ${msg}`) });
        const copies = new Map();
        for (const c of ctxs) {
            if (refused.has(c.pluginId)) { // nothing is claimed: the new version is not in Vortex, the old copy and its archive stay, the row is a normal update again
                out.results[c.pluginId] = { ok: true, oldModId: c.oldModId, newModId: c.newModId, oldCopy: { complete: false, left: ['mod'], refused: refused.get(c.pluginId), waitingOnRules: false }, partial: [], plugins: c.plugins };
                endProgress(c); continue;
            }
            if (unverified.has(c.pluginId)) { out.lost.push(c.pluginId); endProgress(c); continue; }
            const r = removal.results[c.oldModId] || { ok: false };
            if (r.unreadable) { out.lost.push(c.pluginId); endProgress(c); continue; }
            if (r.ok) {
                modHold.noteRemoved(c.oldModId);
                copies.set(c.pluginId, await removeOldCopy(c.oldCopyEntry, { phase: 'all', validated: true, onDownload: () => updateProgress.step(c.pluginId, 'deleting_old_download') })); // the old download, then the three checks
            } else {
                copies.set(c.pluginId, { complete: false, left: ['mod'], download: { attempted: false } }); // still listed: it stays, and is listed for a retry; never removed a second time here
                updateLog.logUpdate(`[${c.pluginId}] old copy: Vortex still lists ${c.oldModId} after the removal${r.blockedReason ? ` (${r.blockedReason})` : ''}: it stays, listed for a retry`);
            }
        }
        const active = ctxs.filter((c) => copies.has(c.pluginId));
        if (active.length === 0) { if (out.lost.length > 0) out.reason = 'vortex_running_helper_unreachable'; return out; }
        if (out.lost.length > 0) out.reason = 'vortex_running_helper_unreachable';

        // ---- PASS 3: the carry-over, ONE rules batch for the whole list ----
        const goneOld = new Set(active.filter((c) => { const l = copies.get(c.pluginId).left; return !l.includes('mod') && !l.includes('bridge') && !l.includes('busy'); }).map((c) => c.oldModId));
        const held = modHold.get() || (await loadAllMods());
        const view = { ...((held && held.mods) || {}) };
        for (const c of active) if (goneOld.has(c.oldModId)) view[c.oldModId] = c.oldModRecord; // an old mod that is gone is still what the plan reads its rules from
        const planned = new Map(); const all = []; const seen = new Set();
        for (const c of active) {
            const refs = matchCollectionsFromRules(c.oldModId, view, getRulesByCollection(view));
            const { items } = planRuleItems({ oldModId: c.oldModId, oldRecord: c.oldModRecord, allMods: view, pluginId: c.pluginId, newModId: c.newModId, newMod: c.newMod, referencingCollections: refs, includeOwn: false });
            const later = items.filter((i) => !goneOld.has(i.modId)); // a change on an old mod that is gone has nothing left to change
            planned.set(c.pluginId, later);
            for (const i of later) { const k = stableStringify(stripKind(i)); if (!seen.has(k)) { seen.add(k); all.push(i); } }
        }
        for (const c of active) if (planned.get(c.pluginId).length > 0) updateProgress.step(c.pluginId, 'carrying_rules');
        const ruleResult = await applyAndConfirmRules(all);
        { const bad = new Set([...ruleResult.failed, ...ruleResult.unconfirmed]); modHold.noteRules(all.filter((i) => !bad.has(i))); }
        const extras = await takeOutExtraCollections(active.map((c) => ({ pluginId: c.pluginId, newModId: c.newModId, oldCollectionIds: c.oldCollectionIds })), null);

        // ---- each mod's own result ----
        for (const c of active) {
            const mine = planned.get(c.pluginId);
            const mineKeys = new Set(mine.map((i) => stableStringify(stripKind(i))));
            const mineFailed = ruleResult.failed.filter((i) => mineKeys.has(stableStringify(stripKind(i))));
            const mineUnconfirmed = ruleResult.unconfirmed.filter((i) => mineKeys.has(stableStringify(stripKind(i))));
            const myRuleResult = { failed: [...c.ownResult.failed, ...mineFailed], unconfirmed: [...c.ownResult.unconfirmed, ...mineUnconfirmed] };
            const myItems = [...c.ownItems, ...mine];
            const oldCopy = copies.get(c.pluginId);
            const result = finalizeSwap({
                pluginId: c.pluginId, oldModId: c.oldModId, newModId: c.newModId, fresh: false, wasEnabled: c.wasEnabled, enableOk: c.enableOk, plugins: c.plugins, oldCopy, oldCopyEntry: c.oldCopyEntry,
                oldDownloadResult: oldCopy.download || { attempted: false }, oldStagingPath: c.oldStagingPath, ruleItems: myItems, ruleResult: myRuleResult, collections: extras.get(c.pluginId),
                snapshot: c.snapshot, snapshotPath: c.snapshotPath, skippedOwnRules: c.skippedOwnRules, fileOverridesToCopy: c.fileOverridesToCopy, fomodWarnings: c.fomodWarnings,
            });
            out.results[c.pluginId] = result;
            deferredSwaps.delete(c.pluginId);
            endProgress(c);
        }
        updateLog.logUpdate(`[update] Removing old mods and carrying the rules: ${active.length} mod(s) in ${updateLog.formatDuration(Date.now() - t0)}`);
        return out;
    } finally {
        for (const c of ctxs) updateProgress.end(c.pluginId);
    }
}

// "Try again" for a partial update: re-applies ONLY the rule changes Vortex doesn't show yet (and the enabled flag if that
// failed), then -- once everything is confirmed -- does the old-download deletion that was held back. Reads the snapshot
// the update left behind. Returns { ok, reason?, partial?, oldDownload? }.
async function retryCarryOver(snapshotPath) {
    const snapshot = readSnapshot(snapshotPath);
    if (!snapshot) return { ok: false, reason: 'snapshot_missing' };
    const state = await getWritableState();
    if (state !== 'connected') return { ok: false, reason: state };
    // Reads first: what a successful read shows is already there is never sent again; only what is missing is, once.
    const result = await applyAndConfirmRules(snapshot.ruleItems || [], { send: false });
    let enableOk = true;
    if (snapshot.enableFailed) enableOk = await helperClient.setModEnabled(snapshot.newModId, true);
    const partial = [];
    if (result.failed.length > 0) partial.push('rules');
    else if (result.unconfirmed.length > 0) partial.push('rules_unchecked');
    if (!enableOk) partial.push('enable');
    if (partial.length > 0) {
        updateLog.logUpdate(`[${snapshot.pluginId}] try again: still not everything (${partial.join(', ')})`);
        return { ok: false, reason: 'not_confirmed', partial };
    }
    const cfg = appConfig.loadConfig();
    let oldDownload = { attempted: false };
    let oldCopy = { complete: true, left: [] };
    const saved = oldCopyStore.get(snapshot.pluginId);
    if (saved) {
        oldCopy = await removeOldCopy({ ...saved, deleteArchive: !!cfg.deleteOldDownloadAfterUpdate }, { phase: 'all' });
        oldDownload = oldCopy.download || oldDownload;
        if (oldCopy.complete) oldCopyStore.remove(snapshot.pluginId);
        else oldCopyStore.update(snapshot.pluginId, { left: oldCopy.left, waitingOnRules: false });
    }
    removeSnapshot(snapshotPath);
    updateLog.logUpdate(`[${snapshot.pluginId}] try again: everything carried over`);
    return { ok: true, partial: [], oldDownload, oldCopy: { complete: oldCopy.complete, left: oldCopy.left } };
}

// Fetches the Helper's live state and resolves which mod owns pluginId -- shared by updateInVortex
// and finishFomodWizard so both start from the exact same real, current data. Returns
// {ok:false, reason} directly (not thrown) for every "expected" outcome this shares with its
// callers' own early-return contract.
async function _loadOwningMod(pluginId) {
    const connectionState = await getWritableState();
    if (connectionState !== 'connected') return { ok: false, reason: connectionState };

    const allModsData = await loadAllMods();
    if (!allModsData) return { ok: false, reason: 'vortex_starting' };
    const { mods: allMods, enabledModKeys } = allModsData;

    const { modId: oldModId, reason } = findOwningModId(pluginId, allMods, enabledModKeys);
    if (!oldModId && reason === 'not_found' && Object.keys(allMods).length > 0) {
        // Not in Vortex at all: installed as new. Nothing old exists, so no old choices, rules or mod to remove.
        return { ok: true, fresh: true, allMods, enabledModKeys, oldModId: null, oldMod: { name: null, choices: undefined } };
    }
    if (!oldModId) return { ok: false, reason: reason || 'not_found' };

    const oldMod = buildModFromLiveData(allMods, oldModId);
    if (!oldMod) return { ok: false, reason: 'not_found' };

    return { ok: true, allMods, enabledModKeys, oldModId, oldMod };
}

// The full swap: download an archive is already done by the caller (plugin-updater-engine.js) --
// this takes it from there. Returns {ok, reason?, detail?}. Never throws for an "expected" outcome
// (mod not found, nothing to carry over) -- only a genuine unexpected failure propagates.
//
// On a FOMOD, the result is reason 'fomod_mismatch': the caller shows the picker screen (prepareFomodWizard) and nothing is installed.
async function updateInVortex(pluginId, archivePath, newVersion, { displayName, urlKind, ifDisabled, nexusIdentity, newerBuild = false, variant = null, copies = null, defer = false } = {}) {
    // An Update all picked up again (Vortex stopped answering, then Retry): a mod whose pass 1 already worked is never installed twice.
    if (defer && deferredSwaps.has(pluginId)) return deferredResult(deferredSwaps.get(pluginId));
    const loaded = await _loadOwningMod(pluginId);
    if (!loaded.ok) return loaded;
    const { allMods, enabledModKeys, oldModId, oldMod } = loaded; // oldModId is null for a mod that is not in Vortex yet (a fresh install)

    // The new version is already in Vortex (an earlier try): never install it a second time; only its old copy and its rules are left.
    const found = findInstalledNew(pluginId, allMods, enabledModKeys, newVersion);
    if (found) return adoptInstalledNew({ pluginId, found, allMods, enabledModKeys, displayName, ifDisabled });

    // FOMOD plan, carrying over the old choices -- a mismatch is returned to the caller (the web
    // UI shows the wizard), never guessed at here.
    const plan = await installArchive.planInstall(archivePath, oldMod.choices);
    if (plan.kind === 'fomod-mismatch') {
        return { ok: false, reason: 'fomod_mismatch', detail: { kind: plan.kind, reason: plan.reason } };
    }
    if (plan.kind === 'fomod') plan.choicesUsed = oldMod.choices;

    return _finishSwap({ pluginId, archivePath, newVersion, oldModId, oldMod, allMods, enabledModKeys, plan, displayName, urlKind, ifDisabled, nexusIdentity, newerBuild, variant, copies, defer });
}

// Which of these mods are switched OFF in Vortex right now (read fresh, for the "enable it or keep it disabled?" question).
// Returns the plugin ids; a mod Vortex cannot be read for, or that is not in Vortex, is never listed.
async function disabledModIds(pluginIds) {
    if (modManager.isMo2() || pluginIds.length === 0) return [];
    if ((await getHelperConnectionState()) !== 'connected') return [];
    const data = await loadAllMods();
    if (!data) return [];
    return pluginIds.filter((id) => {
        const { modId } = findOwningModId(id, data.mods, data.enabledModKeys);
        return !!modId && !data.enabledModKeys.includes(modId);
    });
}

// Of the rows the check just resolved (`infoById`, from resolveVortexInfoBatch), which are switched off in Vortex -- worked out from the ONE complete read that
// check made (no request per row). null = no live, complete read to go by (Vortex closed, no Bridge, still loading, or the answer came from memory): nothing is judged.
function disabledFromLastRead(infoById) {
    const l = lastLoadedMods();
    if (!l || !l.mods || Object.keys(l.mods).length === 0 || !Array.isArray(l.enabledModKeys)) return null;
    const out = [];
    for (const [id, info] of Object.entries(infoById || {})) {
        if (!info || info.fromCache || !info.vortexModId || !l.mods[info.vortexModId]) continue;
        if (!l.enabledModKeys.includes(info.vortexModId)) out.push(id);
    }
    return out;
}

// Resumes an update after the player stepped through the picker screen (queue: updater-v1-polish,
// 2026-09-30) -- `picks` is what the screen reports: { [stepIdx]: { [groupIdx]: number[] } }, plugin indices
// into the NEW archive's own FOMOD. Re-fetches the
// Helper's live state fresh (rather than trusting anything cached from the earlier mismatch call)
// -- the player may have taken a while clicking through the wizard, and Vortex's own live state is
// the only thing that's ever trusted here.
async function finishFomodWizard(pluginId, archivePath, newVersion, picks, { displayName, urlKind, ifDisabled, nexusIdentity, newerBuild = false, variant = null, copies = null, defer = false, again = false } = {}) {
    const file = path.basename(archivePath);
    updateLog.logUpdate(`[${pluginId}] FOMOD options ${again ? 'already confirmed are used again (the options screen is not shown twice)' : 'confirmed'} for ${file}: installing`);
    // One install per update: a try that comes back after a silent Vortex never installs a second copy (same guards as updateInVortex).
    if (defer && deferredSwaps.has(pluginId)) return deferredResult(deferredSwaps.get(pluginId));
    const loaded = await _loadOwningMod(pluginId);
    if (!loaded.ok) {
        updateLog.logUpdate(`[${pluginId}] FOMOD install not started: Vortex did not answer (${loaded.reason}); the confirmed options are kept for the next try`);
        return loaded;
    }
    const { allMods, enabledModKeys, oldModId, oldMod } = loaded;
    const found = findInstalledNew(pluginId, allMods, enabledModKeys, newVersion);
    if (found) return adoptInstalledNew({ pluginId, found, allMods, enabledModKeys, displayName, ifDisabled });

    const { plan, choices } = await installArchive.planInstallWithPicks(archivePath, picks);
    plan.choicesUsed = choices;

    return _finishSwap({ pluginId, archivePath, newVersion, oldModId, oldMod, allMods, enabledModKeys, plan, displayName, urlKind, ifDisabled, nexusIdentity, newerBuild, variant, copies, defer });
}

// The FOMOD screen's data for one mod, WITHOUT installing anything: the new archive's parsed options, the old
// recorded choices (the screen pre-fills from them), and its preview images registered for GET /api/fomod-image.
// { ok:true, picker } for a FOMOD; { ok:true, picker:null } for a plain archive (no screen to show). The page asks
// this when the player presses a FOMOD row's Update, and for each FOMOD mod an Update all reaches.
async function prepareFomodWizard(pluginId, archivePath) {
    const loaded = await _loadOwningMod(pluginId);
    if (!loaded.ok) return loaded;
    const plan = await installArchive.planInstall(archivePath, loaded.oldMod.choices);
    if (plan.kind !== 'fomod-mismatch') return { ok: true, picker: null };
    const { parsedFomod, imageCacheToken } = await installArchive.prepareFomodScreen(archivePath, pluginId);
    updateLog.logUpdate(`[${pluginId}] FOMOD options screen opened for ${path.basename(archivePath)} (nothing is installed until Finish)`);
    const recorded = loaded.oldMod.choices && loaded.oldMod.choices.type === 'fomod' ? loaded.oldMod.choices : undefined;
    return {
        ok: true,
        picker: {
            modId: pluginId,
            // Something recorded -> its picks pre-fill the screen (marked as the previous pick); nothing -> a fresh FOMOD.
            reason: recorded ? 'mismatch' : 'open',
            parsedFomod,
            existingChoices: recorded,
            installedFileState: { available: false },
            imageCacheToken,
        },
    };
}

// For the "Before it updates" confirm card -- what Update would do, without doing it. Returns
// null if the Helper isn't reachable or the mod can't be found (the caller falls back to no
// Update button at all in that case, per the task's own spec).
async function previewUpdate(pluginId) {
    const loaded = await _loadOwningMod(pluginId);
    if (!loaded.ok) return null;
    const { allMods, oldModId, oldMod } = loaded;
    if (loaded.fresh) return { oldModId: null, oldModName: null, collectionNames: [], notInVortex: true };
    const referencingCollections = await findCollectionsReferencing(oldModId, allMods);
    const collectionNames = [...new Set(referencingCollections.map(({ collectionModId }) => {
        const c = allMods[collectionModId];
        return (c && c.attributes && (c.attributes.customFileName || c.attributes.name)) || collectionModId;
    }))];
    return { oldModId, oldModName: oldMod.name, collectionNames };
}

// Recomputes "can Update" for a whole batch of already-downloaded plugin ids in one pass (queue:
// fix-update-button-folder-layout, 2026-09-30) -- the Plugins tab calls this every time it asks for
// state, not only once right after a download, so a row whose owning mod wasn't findable yet
// (Helper not running, staging folder not set, or the match itself failing -- the original bug
// here) picks up its Update button the moment all three line up, with no re-download needed. One
// shared Helper fetch (allMods + every collection's rules) for the whole batch, never one Helper
// round trip per row. Returns `{ [pluginId]: { preview: {...}|null, reason: string|null } }` --
// `reason` is only ever meaningful when `preview` is null, and is the same vocabulary
// `_loadOwningMod` already uses elsewhere ('helper_unavailable', 'no_staging_folder_configured',
// 'not_found').
async function previewUpdatesBatch(pluginIds) {
    const out = {};
    if (pluginIds.length === 0) return out;

    const connectionState = applyStartingWindow(await getWritableState());
    if (connectionState !== 'connected') {
        for (const id of pluginIds) out[id] = { preview: null, reason: connectionState };
        return out;
    }
    const allModsData = await loadAllMods();
    if (!allModsData) {
        for (const id of pluginIds) out[id] = { preview: null, reason: 'vortex_starting' };
        return out;
    }
    const { mods: allMods } = allModsData;
    const rulesByCollection = getRulesByCollection(allMods);

    for (const pluginId of pluginIds) {
        const { modId: oldModId, reason } = findOwningModId(pluginId, allMods, allModsData.enabledModKeys);
        if (!oldModId && reason === 'not_found' && Object.keys(allMods).length > 0) {
            // Not in Vortex at all: nothing old to replace, so the row just offers Install (no old rules, no old mod to remove).
            out[pluginId] = { preview: { oldModId: null, oldModName: null, collectionNames: [], notInVortex: true }, reason: null };
            continue;
        }
        if (!oldModId) {
            out[pluginId] = { preview: null, reason: reason || 'not_found' };
            continue;
        }
        const oldMod = buildModFromLiveData(allMods, oldModId);
        if (!oldMod) {
            out[pluginId] = { preview: null, reason: 'not_found' };
            continue;
        }
        const referencingCollections = matchCollectionsFromRules(oldModId, allMods, rulesByCollection);
        const collectionNames = [...new Set(referencingCollections.map(({ collectionModId }) => {
            const c = allMods[collectionModId];
            return (c && c.attributes && (c.attributes.customFileName || c.attributes.name)) || collectionModId;
        }))];
        out[pluginId] = { preview: { oldModId, oldModName: oldMod.name, collectionNames }, reason: null };
    }
    return out;
}

// A /mods request (the one big read) that fails or times out is NOT retried straight away: after a
// failure every caller gets "not available" for a while (10 s, doubling to 60 s on repeats) instead of
// sending the same heavy request into a Vortex that can't answer it yet (queue: vortex-ready-quiet-window,
// 2026-10-01). A success clears it. resetBackoff() is for tests.
let modsBackoffStep = 0;
let modsBackoffUntil = 0;
// THE ONE FULL READ of Vortex's mod list (2026-10-13, director: "We only do a full mod-list read when the application starts up or Check now is clicked."). Only
// resolveVortexInfoBatch and modsForPairing (the check ModPacer runs when it starts and on Check now) call this on purpose; a list that has nothing in it is not
// held (Vortex has not loaded yet). `reason` is for the record (lib/mod-list-hold.js readLog).
async function readFullModList(reason) {
    if (Date.now() < modsBackoffUntil) return null;
    modHold.recordRead(reason);
    const data = await helperClient.getAllMods({ reuseProbe: reason === 'check' }); // a check takes the list the "ready" probe just got (the probe is the same read)
    if (!data) {
        modsBackoffStep = modsBackoffStep ? Math.min(modsBackoffStep * 2, 60_000) : 10_000;
        modsBackoffUntil = Date.now() + modsBackoffStep;
        helperClient.noteReadFailed(); // busy again: it has to prove it is ready (two good reads) before anyone is sent real work
        return null;
    }
    modsBackoffStep = 0;
    modsBackoffUntil = 0;
    try { waitLog.noteSlowList(); } catch { /* logging only */ }
    if (Object.keys(data.mods).length > 0) modHold.set(data);
    return data;
}
// Everything except the check asks THIS: the list held from the last full read, which ModPacer keeps up to date with what it does itself (lib/mod-list-hold.js).
// Only when no full read has worked yet (Vortex was still loading at start-up, so the start-up read never got a list) is the missing start-up read made here, once.
async function loadAllMods() {
    const h = modHold.get();
    return h && !modHold.isStale() ? h : readFullModList('start-up read, still missing');
}
function resetBackoff() { modsBackoffStep = 0; modsBackoffUntil = 0; listLookedEmpty = false; modHold.clear(); }
// The last resolve got a mod list with nothing in it from a Vortex that has had mods: it has not loaded yet (the rows wait and retry).
let listLookedEmpty = false;
function lastListLookedEmpty() { return listLookedEmpty; }
// True while a failed big read is still being waited out (the rows say "Waiting for Vortex...").
function isModsReadBackingOff() { return modsBackoffStep > 0; }

// "Vortex is starting" (queue: no-fake-downloading, 2026-10-01). Vortex running but its Helper not
// answering yet is normal for the first stretch after Vortex opens, and looks identical to a Helper
// that is never going to answer. For STARTING_WINDOW_MS after we first see that state it is reported
// as 'vortex_starting' (rows say "Waiting for Vortex..."); only if it persists past that does it
// become the real 'vortex_running_helper_unreachable' (the "try restarting Vortex" notice). Any other
// state resets the clock. Tests set the window with setStartingWindowMs.
let startingWindowMs = 90_000;
let silentSince = null;
function setStartingWindowMs(ms) { startingWindowMs = ms; silentSince = null; }
function applyStartingWindow(state, now = Date.now()) {
    if (state !== 'vortex_running_helper_unreachable') { silentSince = null; return state; }
    if (silentSince === null) silentSince = now;
    return now - silentSince < startingWindowMs ? 'vortex_starting' : state;
}

// True if Helper's own real HTTP server is answering right now -- the SIMPLE, binary question
// most of this file already asks via helperClient.checkHelperAvailable. getHelperConnectionState
// below is the richer, THREE-way version of this same question, for callers that need to tell a
// closed Vortex apart from an open-but-unreachable one.
async function getHelperConnectionState() {
    const state = await computeHelperConnectionState();
    if (connectionListener) { try { connectionListener(applyStartingWindow(state)); } catch { /* a listener must never break a check */ } }
    return state;
}

// The state for anything that CHANGES Vortex or needs a newer Bridge route (an update, Try again, the old copy's removal, the update preview, the deploy): the connection
// state, except 'helper_outdated' when the Bridge answered but reports a version older than MIN_HELPER_VERSION (2026-10-05). Those operations are held back then, with the
// same sentence on the page, instead of half-working. A Bridge whose version could not be read is never "outdated". Reading Vortex (the version check) is not held back.
async function getWritableState() {
    const state = await getHelperConnectionState();
    return state === 'connected' && helperClient.bridgeIsTooOld() ? 'helper_outdated' : state;
}

// Told the (start-up-window-adjusted) state every time it is worked out -- the black window's plain
// "Vortex is starting... / ready" lines hang off this (lib/console-notes.js).
let connectionListener = null;
function setConnectionListener(fn) { connectionListener = fn; }

async function computeHelperConnectionState() {
    // Mod Organizer 2 chosen (queue: ask-which-mod-manager, 2026-10-01): no Helper, no checks, no
    // retries -- MO2 installs the update itself, so there is nothing to ask Vortex about.
    if (modManager.isMo2()) return 'mo2_manual';
    const reachable = await helperClient.checkHelperAvailable(helperClient.skyrimGameId());
    if (reachable) {
        // Listening is not the same as ready: Vortex may still be loading and too busy for anything but
        // /health. Until a real (tiny) request is answered it is "starting" -- nobody sends it real work.
        return (await helperClient.checkHelperResponsive()) ? 'connected' : 'vortex_starting';
    }
    helperClient.resetReadiness();
    // The Bridge answered, but Vortex has a game open that is not Skyrim: reading it would list the wrong game's mods.
    if (helperClient.otherGameOpen()) return 'vortex_other_game';
    // Not answering. If the Helper extension isn't even installed, say THAT -- opening Vortex or
    // restarting it can't help. (A real answer from it in the past counts as installed.)
    if (!modManager.isHelperInstalled()) return 'helper_not_installed';
    // Real reported case, queue: helper-down-message-and-version-fallback, 2026-10-01: Vortex's
    // own log showed "listen EADDRINUSE" at startup -- something else already held port 59595, so
    // the Helper's own server never bound at all, even though Vortex itself was genuinely running.
    // checkHelperAvailable alone can't distinguish this from Vortex simply not being open.
    return helperClient.isVortexRunning() ? 'vortex_running_helper_unreachable' : 'vortex_not_running';
}

// This project's own invented heuristic -- NOT a port of anything (confirmed via a thorough real-
// source research pass, queue: helper-down-message-and-version-fallback, 2026-10-01: Vortex itself
// has no filename-to-version guessing logic anywhere in its own real source -- every real version
// Vortex ever shows comes from metadata it already has, Nexus's own API or a local meta.json
// (mod_management/util/extractors.ts's real attributeExtractor/upgradeExtractor, both read only
// `meta.fileVersion`), never derived from a file's own name). Used only as a fallback when Vortex's
// own real version attribute is genuinely empty (confirmed real case: the director's own real
// OStimNet record has `attributes.version === ""`).
//
// Finds the first dotted, version-looking group (digits-dot-digits, one optional further dot) in
// the name -- requiring a dot is what correctly tells a real version apart from an unrelated
// undotted number elsewhere in the name, the real case this has to get right:
// "OStimNet_v2.5.2_SkyrimNet_v25.zip" must read 2.5.2, never 25 -- "_v25" has no dot at all, so
// it's never even a candidate. Returns null, never a guess, when nothing dotted and version-shaped
// is found. A real, disclosed limitation: this only ever returns the FIRST such match, so a name
// mentioning two dotted numbers (a mod version AND, say, a game/SKSE version) trusts whichever
// comes first -- true for every real plugin name seen on this install, where the mod's own version
// always comes first.
function extractVersionFromFileName(fileName) {
    if (!fileName) return null;
    const match = /\d+\.\d+(?:\.\d+){0,2}/.exec(fileName);
    if (match) return match[0];
    // Some authors write the version with dashes or underscores ("SQOSPatcher-v0-3.zip" is 0.3). That needs a "v" in front, or the numbers at the very end of the
    // name ("Mod_0_3"): a bare "12-3" in the middle of a name is an id or a date, never read as a version.
    const dashed = /(?:^|[^A-Za-z0-9])v(\d{1,3})[-_](\d{1,3})(?:[-_](\d{1,3}))?(?![0-9])/i.exec(fileName)
        || /[A-Za-z][-_ ](\d{1,3})[-_](\d{1,3})(?:[-_](\d{1,3}))?$/.exec(fileName.replace(/\.(zip|7z|rar)$/i, ''));
    return dashed ? dashed.slice(1).filter((p) => p !== undefined).join('.') : null;
}

// Resolves each installed plugin's OWN Vortex-reported identity -- its real installed version
// (`attributes.version`, falling back to `attributes.modVersion`, then a filename-derived guess
// when Vortex's own version is genuinely empty -- see extractVersionFromFileName) and where it was
// actually installed FROM (source + Nexus mod id) -- in one shared Helper fetch for the whole
// batch (queue: compare-against-vortex-version, 2026-10-01). check() calls this once per run so the
// Plugins tab compares against what the player actually sees in Vortex, not just the plugin's own
// inner manifest.json: confirmed real, the director's own Lover's Ledger installed Vortex mod
// reports version 1.1.0 while its inner manifest.json still says 1.0.2 (the author never bumped
// it) -- the Plugin Hub's own listing form defines its "version" field as the hosted mod's own
// version, i.e. the same thing Vortex shows, so Vortex's own reported value is the authoritative
// one whenever a match exists.
//
// Every real resolution (live, this call) is remembered via vortex-info-cache.js (queue:
// helper-down-message-and-version-fallback, 2026-10-01) -- the real reported bug: when the Helper
// went briefly unreachable, this used to return `{}` for everything, and every caller's own
// fallback to the plugin's inner manifest version then looked exactly as confident as a real
// Vortex-confirmed one, even though it's genuinely less reliable. Now, whenever the Helper can't be
// reached at all, this returns the REMEMBERED entry for each plugin instead (tagged `fromCache:
// true`) rather than nothing -- a plugin that's NEVER been resolved via Vortex (live or
// remembered) still correctly gets no entry at all, so callers that fall back to the manifest only
// for THOSE plugins keep doing exactly that, unaffected.
// Plugins the last COMPLETE read of Vortex's mod list had no entry for (installed for SkyrimNet, not in Vortex). Empty whenever the read was not complete.
let notInVortex = new Set();
function notInVortexIds() { return new Set(notInVortex); }
// The last COMPLETE read of Vortex's mod list, kept for the name matching in the same check (no second heavy request). Cleared at the start of every resolve.
let lastLoaded = null;
function lastLoadedMods(maxAgeMs = 120_000) { return lastLoaded && Date.now() - lastLoaded.at <= maxAgeMs ? lastLoaded : null; }
// The list for name matching when the resolve did not read it (no installed plugins to resolve): one read, with the same backoff as every other.
async function modsForPairing() {
    const have = lastLoadedMods();
    if (have) return have;
    if (modManager.isMo2() || (await getHelperConnectionState()) !== 'connected') return null;
    const data = await readFullModList('check');
    if (!data || Object.keys(data.mods).length === 0) return null;
    lastLoaded = { mods: data.mods, enabledModKeys: data.enabledModKeys, at: Date.now() };
    return lastLoaded;
}
// A fresh full read that also becomes "the list just read" (what the followed mods are judged against). null: Vortex did not give one.
async function refreshModList(reason) {
    const data = await readFullModList(reason);
    if (!data || Object.keys(data.mods).length === 0) return null;
    lastLoaded = { mods: data.mods, enabledModKeys: data.enabledModKeys, at: Date.now() };
    return lastLoaded;
}
// What a Vortex mod record says about itself, in the shape resolveVortexInfoBatch reports (the version falls back to the one in its name: "STFU.v1.2.0").
// What Vortex's own record says about versions and about a newer file (the Bridge passes the record's attributes on whole; read from a real record, 2026-11-19):
// `version` (what Vortex shows; can be a lone number), `modVersion` (Vortex's own copy of the mod version), `fileId` (the Nexus file installed), `newestFileId` and
// `newestVersion` (what Vortex's own "Check for updates" found), `uploadedTimestamp`. Vortex compares file ids, not version text: a different newestFileId means a newer file exists.
function versionFacts(raw) {
    const attrs = (raw && raw.attributes) || {};
    const fileId = attrs.fileId != null && attrs.fileId !== '' ? String(attrs.fileId) : null;
    const newestFileId = attrs.newestFileId != null && attrs.newestFileId !== '' ? String(attrs.newestFileId) : null;
    return {
        // the mod's own Variant field: free text the person typed, shown beside the version (control characters out, 40 characters at most)
        variant: String(attrs.variant == null ? '' : attrs.variant).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, 40) || null,
        recordedVersion: attrs.version || attrs.modVersion || null,
        modVersion: attrs.modVersion || null,
        archiveVersion: extractVersionFromFileName(attrs.logicalFileName || attrs.fileName),
        fileId,
        newestFileId,
        newestVersion: attrs.newestVersion || null,
        vortexNewerFile: !!(fileId && newestFileId && fileId !== newestFileId),
    };
}
function describeVortexMod(allMods, vortexModId) {
    const raw = allMods[vortexModId];
    if (!raw) return null;
    const mod = buildModFromLiveData(allMods, vortexModId);
    return {
        ...versionFacts(raw),
        vortexModId,
        version: entryVersion(raw) || extractVersionFromFileName(vortexModId),
        source: mod ? mod.source.type : 'offsite',
        nexusModId: mod && mod.source.type === 'nexus' ? mod.source.modId : null,
    };
}
// Vortex attribute the "It's <version>" button writes beside `version` (same value), so the row can tell a version the player vouched for from one Vortex recorded.
const SET_BY_PLAYER_ATTR = 'modpacerSetVersion';
async function resolveVortexInfoBatch(pluginIds) {
    notInVortex = new Set();
    lastLoaded = null;
    const out = {};
    if (pluginIds.length === 0) return out;
    if (modManager.isMo2()) return out; // never contact the Vortex Helper under MO2
    const rememberedOnly = () => {
        for (const pluginId of pluginIds) {
            const remembered = vortexInfoCache.get(pluginId);
            if (remembered) out[pluginId] = { ...remembered, fromCache: true };
        }
        return out;
    };
    // Only a READY Vortex is asked for anything; otherwise what Vortex last said, from memory.
    if ((await getHelperConnectionState()) !== 'connected') return rememberedOnly();
    const allModsData = await readFullModList('check');
    if (!allModsData) return rememberedOnly();
    const { mods: allMods, enabledModKeys } = allModsData;
    // A read that answers but lists nothing, from a Vortex that has listed mods before, is a list that has not loaded: not live data.
    if (Object.keys(allMods).length === 0 && vortexInfoCache.hasAny()) { listLookedEmpty = true; return rememberedOnly(); }
    listLookedEmpty = false;
    lastLoaded = { mods: allMods, enabledModKeys, at: Date.now() };

    for (const pluginId of pluginIds) {
        const { modId: vortexModId, reason: ownerReason } = findOwningModId(pluginId, allMods, enabledModKeys);
        if (!vortexModId) { if (ownerReason === 'not_found') notInVortex.add(pluginId); continue; }
        const raw = allMods[vortexModId];
        const mod = buildModFromLiveData(allMods, vortexModId);
        const attrs = raw.attributes || {};
        // The version in the name of the archive the mod came from (its file name, or the mod's own folder name, which Vortex takes from the archive).
        // The mod's own folder name is never read for a version (an entry made without install info can be an old stale copy), only the archive's file name.
        const archiveVersion = extractVersionFromFileName(attrs.logicalFileName || attrs.fileName);
        const version = entryVersion(raw) || archiveVersion;
        const info = {
            ...versionFacts(raw),
            vortexModId,
            version,
            archiveVersion,
            recordedVersion: attrs.version || attrs.modVersion || null,
            vortexModName: attrs.modName || attrs.customFileName || attrs.logicalFileName || attrs.fileName || null, // for the match record (lib/match-records.js)
            archiveFileName: attrs.fileName || attrs.logicalFileName || null,
            archiveMd5: attrs.fileMD5 || null,
            // "It's <version>" writes this next to the version, so a wrong click can be taken back (clearSetVersion in the engine).
            setByPlayer: !!(attrs.version && attrs[SET_BY_PLAYER_ATTR] === attrs.version),
            source: mod ? mod.source.type : 'offsite', // 'nexus' | 'offsite'
            nexusModId: mod && mod.source.type === 'nexus' ? mod.source.modId : null,
        };
        out[pluginId] = info;
        vortexInfoCache.record(pluginId, info);
    }
    return out;
}

module.exports = {
    entryVersion, resolvedEntryVersion, SET_BY_PLAYER_ATTR, classifyOldCopy, readDownloads, readSnapshot, snapshotDir, resolveCaseInsensitive, // for lib/leftover-check.js
    setVortexWaitTiming, setIdleTiming, forgetLastInstall, setPluginRecheckMs, waitForVortexAnswer, setInstallWaitTiming, modShowsInstalled, nexusAttributes, finishDeferred, isDeferred, deferredIds, clearDeferred,
    updateInVortex, finishFomodWizard, prepareFomodWizard, previewUpdate, previewUpdatesBatch, resolveVortexInfoBatch,
    findOwningModId, findCollectionsReferencing, matchCollectionsFromRules, buildMembershipRule,
    resolveAvailableModId, resolveOrRegisterArchiveId, deleteOldDownload, retryCarryOver, cleanupOldStaging, removeOldCopy, finishOldCopy, judgeNote, confirmNewVersions, dropRefusedNote, setOldCopyWaitTiming, stagingHasRealFiles, setRulesRetryDelays, applyAndConfirmRules, ruleItemApplied,
    findOtherModsReferencingInOwnRules, carryableOwnRules, carryableFileOverrides,
    stripVersionSuffix, isOlderIdentityForPlugin, hasExistingRuleForMod, buildMovedReference,
    getHelperConnectionState, getWritableState, extractVersionFromFileName, findManifestPath,
    disabledModIds, disabledFromLastRead, lastLoadedMods, modsForPairing, refreshModList, findInstalledNew, describeVortexMod, setPairedMods, addPairedMods,
    applyStartingWindow, setStartingWindowMs, setConnectionListener, resetBackoff, isModsReadBackingOff, lastListLookedEmpty, pickInstalledEntry, notInVortexIds, getRulesByCollection,
};
