/**
 * Change recorder for ModMender (Bridge 0.33.0): writes every mod change Vortex makes, in order, with the
 * state before and after, to one file per game, and keeps a picture of the mods so a restart can find what
 * changed while nothing was watching.
 *
 * WHAT IS HOOKED, AND WHY (Vortex source clone 5a8fe5c, read 2026-12-02):
 *  - api.onStateChange(['persistent','mods'])  -- install, update, remove, rules. ExtensionManager's
 *    stateChangeHandler calls back (previous, current) once per store change that touches the branch. Redux
 *    keeps unchanged mod records by reference, so a change is found by comparing record references (cheap on
 *    4,500 mods) and only the changed records are read.
 *  - api.onStateChange(['persistent','profiles'])  -- turned on / off (modState[modId].enabled), per profile.
 *  - api.onStateChange(['loadOrder'])  -- plugins on / off and load order moves. gamebryo-plugin-management's
 *    own slice; it only ever holds the ACTIVE profile's plugins, so it is re-read silently after a profile
 *    switch instead of recording the whole swap as changes.
 *  - api.onStateChange(['settings','profiles','activeProfileId'])  -- profile switched.
 *  - events 'will-install-collection' / 'did-install-collection' (collections/util/InstallDriver.ts 942, 1136)
 *    -- every change between the two carries the collection's batch id.
 *  - event 'did-install-mod' (InstallManager.ts) -- re-checks that one mod, so a reinstall that left every
 *    recorded field the same is still written down ("reinstalled").
 *  - async event 'will-remove-mod' (mod_management/eventHandlers.ts 872) -- refreshes the mod's last known
 *    state right before Vortex deletes it. Always resolves; never delays or blocks the removal.
 *  The state watchers are the source of truth (they see every change whatever made it: the player, a
 *  collection, Vortex Collection Tools, ModPacer); the events only add batch ids and the reinstall case.
 *
 * Nothing here may break Vortex: every callback is wrapped, every failure is logged once and dropped, and
 * all file writes go through one small async queue. Nothing from Vortex's login or the Nexus API key is
 * read; download web addresses are stored without their query string.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');

const FORMAT = 1;
const MAX_QUEUE = Number(process.env.VB_TEST_HISTORY_MAX_QUEUE) || 20000; // entries waiting to be written
const WRITE_CHUNK = 2000; // entries per append
const RETRY_MS = Number(process.env.VB_TEST_HISTORY_RETRY_MS) || 5000;
const MAX_WRITE_TRIES = 3; // a chunk that fails this many times is dropped and counted in a gap entry
const STATE_SAVE_QUIET_MS = Number(process.env.VB_TEST_HISTORY_SAVE_MS) || 15000;
const STATE_SAVE_MAX_WAIT_MS = 120000;
const REINSTALL_QUIET_MS = 5000; // did-install-mod this soon after an installed/updated entry is that same install
const PROFILE_SWITCH_SETTLE_MS = 15000; // load order changes this soon after a switch are the new profile loading
const INDEX_EVERY = 500; // one byte-offset index point per this many lines
const READ_LIMIT_DEFAULT = 500;
const READ_LIMIT_MAX = 5000;

// ---------------------------------------------------------------- small helpers

function stableStringify(v) {
    if (v === undefined) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined)
        .map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

// When two of a mod's rules are the same rule (0.36.1). Vortex's own ruleEqual (reducers/mods.ts) compares {type, reference}
// with undefined values and archiveId, description and instructions left out of the reference. On top of that, idHint
// (a lookup shortcut Vortex fills in for itself) and a versionMatch of "*" (any version: says no more than none at all):
// Vortex re-saves every rule of a mod with only those changed, which the whole-rule compare recorded as hundreds of
// removed+added pairs in one batch. Kept identical to ModRewind's lib/rule-key.js so the two agree.
function ruleKey(rule) {
    if (!rule || typeof rule !== 'object') return '';
    const ref = { ...(rule.reference || {}) };
    delete ref.archiveId; delete ref.description; delete ref.instructions; delete ref.idHint;
    if (ref.versionMatch === '*') delete ref.versionMatch;
    const sorted = (o) => (o && typeof o === 'object' && !Array.isArray(o)
        ? Object.keys(o).sort().reduce((a, k) => { a[k] = sorted(o[k]); return a; }, {})
        : o);
    return JSON.stringify({ type: rule.type, reference: sorted(ref) });
}

const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const nn = (v) => (v === undefined ? null : v);

// A download's web address without anything that could identify the player: nxm and Nexus links carry a
// per-download key, expiry and user id in the query; other sites may carry tokens. Query and fragment go.
function cleanUrl(url) {
    if (typeof url !== 'string' || !url) return null;
    const cut = url.search(/[?#]/);
    return cut === -1 ? url : url.slice(0, cut);
}

// Vortex's modName (mod_management/util/modName.ts): customFileName, logicalFileName, fileName, name, then
// the staging folder. Re-implemented (a vortex-api name in the manifest is not proof of a runtime export).
function modDisplayName(mod, id) {
    const a = (mod && mod.attributes) || {};
    return a.customFileName || a.logicalFileName || a.fileName || a.name || (mod && mod.installationPath) || id;
}

// Nexus (game, mod id, file id) when Vortex has them, else the download's web address, else 'unknown'.
function modSource(mod, gameId, downloads) {
    const a = (mod && mod.attributes) || {};
    if (a.modId !== undefined && a.modId !== null && (a.source === undefined || a.source === 'nexus')) {
        return { type: 'nexus', game: a.downloadGame || gameId, modId: a.modId, fileId: nn(a.fileId) };
    }
    const dl = mod && mod.archiveId && downloads ? downloads[mod.archiveId] : undefined;
    const url = dl && Array.isArray(dl.urls) ? cleanUrl(dl.urls.find((u) => typeof u === 'string')) : null;
    if (url) return { type: 'url', url };
    return 'unknown';
}

// What tells a new version of a mod from another mod (0.38.0): the attributes Vortex's own grouping reads
// (mod_management/util/modGrouping.ts) plus the archive's md5 and size. Copied as Vortex stores them
// (types/IMod.ts; newestFileId is also the string 'unknown', checkModsVersion.ts), and left out when Vortex has
// none. The Nexus page number is already in `source.modId`. Deliberately not in FIELDS: a change to one of these
// alone is never a history entry (every update check rewrites newestFileId, and an older Bridge's last-state
// has none of them).
const VERSION_KEYS = ['logicalFileName', 'newestFileId', 'fileMD5', 'fileSize'];

function versionKeys(attributes) {
    const out = {};
    for (const k of VERSION_KEYS) {
        const v = attributes[k];
        if (v !== undefined && v !== null && v !== '') out[k] = v;
    }
    return out;
}

// The parts of a mod record the history keeps. installerChoices is copied word for word (or null).
function extractMod(mod, id, gameId, downloads) {
    const a = (mod && mod.attributes) || {};
    const dl = mod && mod.archiveId && downloads ? downloads[mod.archiveId] : undefined;
    return {
        name: modDisplayName(mod, id),
        version: nn(a.version),
        archiveId: nn(mod && mod.archiveId),
        archiveName: (dl && typeof dl.localPath === 'string' ? dl.localPath : null) || nn(a.fileName),
        fileId: nn(a.fileId),
        source: modSource(mod, gameId, downloads),
        installerChoices: a.installerChoices === undefined ? null : a.installerChoices,
        rules: Array.isArray(mod && mod.rules) ? mod.rules : [],
        state: nn(mod && mod.state),
        ...versionKeys(a),
    };
}

function summary(m) {
    if (!m) return null;
    const out = { version: m.version, archiveId: m.archiveId, archiveName: m.archiveName, fileId: m.fileId, installerChoices: m.installerChoices };
    for (const k of VERSION_KEYS) if (m[k] !== undefined) out[k] = m[k];
    return out;
}

function enabledMap(profile) {
    const out = {};
    const ms = (profile && profile.modState) || {};
    for (const id of Object.keys(ms)) if (ms[id] && ms[id].enabled === true) out[id] = true;
    return out;
}

// ---------------------------------------------------------------- plugins the game always loads
//
// The game's own masters and DLCs, and every plugin the game folder's Creation Club list (Skyrim.ccc) names,
// _ResourcePack.esl included: "native" in Vortex. Vortex never saves these in plugins.txt (PluginPersistor
// skips them) and its Plugins page draws them as always on (`plugin.enabled || plugin.isNative`,
// gamebryo_plugin_management/views/PluginList.tsx). The `enabled` flag it keeps for them in state.loadOrder
// is filler: false when the list is read back from plugins.txt, true after a sort or deploy re-adds them. It
// flipped all 80 of them on and off several times a day in a real history (2026-12-03) with no real change,
// so it is never read as the plugin being turned on or off, and it reads as on.
//
// Decided the way Vortex decides (gamebryo_plugin_management/util/gameSupport.ts, read 2026-12-03):
// state.session.plugins.pluginList[id].isNative for the active game, plus (right before the Plugins page has
// loaded, and for a game that is not active) Vortex's built-in list for the game, copied below, and the lines
// of <game folder>\Skyrim.ccc, exactly what applyNativePlugins adds to it. Ids are state.loadOrder's keys.
const NATIVE_BUILT_IN = {
    skyrimse: ['skyrim.esm', 'update.esm', 'dawnguard.esm', 'hearthfires.esm', 'dragonborn.esm',
        'ccbgssse002-exoticarrows.esl', 'ccbgssse003-zombies.esl', 'ccbgssse004-ruinsedge.esl',
        'ccbgssse006-stendarshammer.esl', 'ccbgssse007-chrysamere.esl', 'ccbgssse010-petdwarvenarmoredmudcrab.esl',
        'ccbgssse014-spellpack01.esl', 'ccbgssse019-staffofsheogorath.esl', 'ccbgssse021-lordsmail.esl',
        'ccmtysse001-knightsofthenine.esl', 'ccqdrsse001-survivalmode.esl', 'cctwbsse001-puzzledungeon.esm',
        'cceejsse001-hstead.esl'],
    skyrimvr: ['skyrim.esm', 'update.esm', 'dawnguard.esm', 'hearthfires.esm', 'dragonborn.esm', 'skyrimvr.esm'],
};
const NATIVE_CCC = { skyrimse: 'Skyrim.ccc' };
const cccCache = new Map(); // file -> { mtimeMs, ids }

function readCcc(file) {
    let st;
    try { st = fs.statSync(file); } catch { return []; }
    const hit = cccCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.ids;
    let ids;
    try { ids = fs.readFileSync(file, 'latin1').split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean); } catch { ids = []; }
    cccCache.set(file, { mtimeMs: st.mtimeMs, ids });
    return ids;
}

function nativePluginIds(state, gameId) {
    const out = new Set(NATIVE_BUILT_IN[gameId] || []);
    try {
        const disc = state && state.settings && state.settings.gameMode && state.settings.gameMode.discovered;
        const folder = disc && disc[gameId] ? disc[gameId].path : null;
        if (typeof folder === 'string' && folder && NATIVE_CCC[gameId]) {
            for (const id of readCcc(path.join(folder, NATIVE_CCC[gameId]))) out.add(id);
        }
        const sp = state && state.settings && state.settings.profiles;
        const prof = sp && sp.activeProfileId && state.persistent && state.persistent.profiles ? state.persistent.profiles[sp.activeProfileId] : null;
        const list = state && state.session && state.session.plugins ? state.session.plugins.pluginList : null;
        if (prof && prof.gameId === gameId && list && typeof list === 'object') {
            for (const id of Object.keys(list)) if (list[id] && list[id].isNative === true) out.add(id.toLowerCase());
        }
    } catch { /* the built-in list still stands */ }
    return out;
}

const isPluginOnOff = (e) => !!e && (e.kind === 'pluginEnabled' || e.kind === 'pluginDisabled');

function pluginEntries(loadOrder, natives) {
    const out = {};
    for (const id of Object.keys(loadOrder || {})) {
        const e = loadOrder[id];
        if (!e || typeof e !== 'object') continue;
        const enabled = e.enabled === true || (!!natives && natives.has(id));
        out[id] = { name: nn(e.name), enabled, loadOrder: typeof e.loadOrder === 'number' ? e.loadOrder : -1 };
    }
    return out;
}

function profileIdsFor(state, gameId) {
    const profiles = (state.persistent && state.persistent.profiles) || {};
    return Object.keys(profiles).filter((p) => profiles[p] && profiles[p].gameId === gameId);
}

function activeProfileFor(state, gameId) {
    const s = state.settings && state.settings.profiles;
    const last = s && s.lastActiveProfile ? s.lastActiveProfile[gameId] : undefined;
    return nn(last);
}

// The full picture of one game: per profile the enabled mods, every installed mod, and the active profile's
// plugins and load order. Mods that are not installed yet (still downloading or installing) are left out:
// they enter the history when Vortex marks them installed.
function buildPicture(state, gameId, seq, now) {
    const raw = (state.persistent && state.persistent.mods && state.persistent.mods[gameId]) || {};
    const downloads = (state.persistent && state.persistent.downloads && state.persistent.downloads.files) || {};
    const mods = {};
    for (const id of Object.keys(raw)) {
        if (raw[id] && raw[id].state === 'installed') mods[id] = extractMod(raw[id], id, gameId, downloads);
    }
    const profiles = {};
    for (const pid of profileIdsFor(state, gameId)) {
        const p = state.persistent.profiles[pid];
        profiles[pid] = { name: p.name || pid, enabled: enabledMap(p) };
    }
    const activeProfileId = activeProfileFor(state, gameId);
    return {
        format: FORMAT,
        gameId,
        takenAt: new Date(now).toISOString(),
        seq: seq === undefined ? null : seq,
        activeProfileId,
        profiles,
        mods,
        plugins: { profileId: activeProfileId, entries: pluginEntries(state.loadOrder, nativePluginIds(state, gameId)) },
    };
}

// ---------------------------------------------------------------- diffs (shared by live watching and start-up)

const FIELDS = ['version', 'archiveId', 'fileId', 'installerChoices'];

// Compares one mod's last known state with its new one. Returns { entries, merged }: a value that appears
// where there was none (Vortex filling in a version after install) is not a change and only updates `merged`.
function diffOneMod(id, before, after, base) {
    const entries = [];
    if (before && !after) {
        entries.push({ ...base, kind: 'removed', modId: id, modName: before.name, source: before.source, before, after: null });
        return { entries, merged: null };
    }
    if (!before && after) {
        entries.push({ ...base, kind: 'installed', modId: id, modName: after.name, source: after.source, before: null, after });
        return { entries, merged: after };
    }
    let changed = false;
    for (const f of FIELDS) {
        const b = before[f];
        const a = after[f];
        if (b === null || a === null) continue; // fill-in (or a value dropped): not an update
        if (stableStringify(b) !== stableStringify(a)) changed = true;
    }
    if (changed) {
        entries.push({ ...base, kind: 'updated', modId: id, modName: after.name, source: after.source, before: summary(before), after: summary(after) });
    }
    const beforeRules = new Map(before.rules.map((r) => [ruleKey(r), r]));
    const afterRules = new Map(after.rules.map((r) => [ruleKey(r), r]));
    for (const [k, r] of beforeRules) {
        if (!afterRules.has(k)) entries.push({ ...base, kind: 'ruleRemoved', modId: id, modName: after.name, source: after.source, before: r, after: null });
    }
    for (const [k, r] of afterRules) {
        if (!beforeRules.has(k)) entries.push({ ...base, kind: 'ruleAdded', modId: id, modName: after.name, source: after.source, before: null, after: r });
    }
    // Keep the newest value of every field, but never forget one Vortex has dropped.
    const merged = { ...after };
    for (const f of ['version', 'archiveId', 'archiveName', 'fileId', 'installerChoices']) {
        if (merged[f] === null && before[f] !== null && !changed) merged[f] = before[f];
    }
    return { entries, merged };
}

function diffEnabled(prevEnabled, curEnabled, nameOf, sourceOf, base) {
    const entries = [];
    const ids = new Set([...Object.keys(prevEnabled || {}), ...Object.keys(curEnabled || {})]);
    for (const id of ids) {
        const b = has(prevEnabled, id);
        const a = has(curEnabled, id);
        if (b === a) continue;
        entries.push({ ...base, kind: a ? 'enabled' : 'disabled', modId: id, modName: nameOf(id), source: sourceOf(id), before: { enabled: b }, after: { enabled: a } });
    }
    return entries;
}

// Longest increasing subsequence (indexes into `arr`), O(n log n).
function lisIndexes(arr) {
    const tails = [];
    const tailIdx = [];
    const prev = new Array(arr.length).fill(-1);
    for (let i = 0; i < arr.length; i++) {
        let lo = 0;
        let hi = tails.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < arr[i]) lo = mid + 1; else hi = mid; }
        tails[lo] = arr[i];
        tailIdx[lo] = i;
        prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
    }
    const out = new Set();
    let k = tailIdx[tails.length - 1];
    while (k !== undefined && k !== -1) { out.add(k); k = prev[k]; }
    return out;
}

// Plugins turned on or off, and plugins whose place in the load order moved. A move is reported only for
// the plugins that really moved (everything outside the longest run that kept its relative order), each with
// the plugin it now follows, so one drag is one entry, not hundreds of shifted numbers. A plugin the game
// always loads (`natives`, see nativePluginIds) is never reported on or off; its moves still count.
function diffPlugins(prevEntries, curEntries, base, natives) {
    const entries = [];
    for (const id of Object.keys(curEntries)) {
        if (!has(prevEntries, id)) continue; // a new plugin arrives with its mod: not a separate change
        const b = prevEntries[id];
        const a = curEntries[id];
        if (b.enabled !== a.enabled && !(natives && natives.has(id))) {
            entries.push({ ...base, kind: a.enabled ? 'pluginEnabled' : 'pluginDisabled', modId: null, modName: null, plugin: a.name || b.name || id, pluginId: id, source: 'unknown', before: { enabled: b.enabled }, after: { enabled: a.enabled } });
        }
    }
    const order = (map) => Object.keys(map).filter((id) => map[id].loadOrder >= 0).sort((x, y) => map[x].loadOrder - map[y].loadOrder);
    const prevOrder = order(prevEntries).filter((id) => has(curEntries, id) && curEntries[id].loadOrder >= 0);
    const curOrder = order(curEntries).filter((id) => has(prevEntries, id) && prevEntries[id].loadOrder >= 0);
    const curRank = new Map(curOrder.map((id, i) => [id, i]));
    const ranks = prevOrder.map((id) => curRank.get(id));
    const kept = lisIndexes(ranks);
    for (let i = 0; i < prevOrder.length; i++) {
        if (kept.has(i)) continue;
        const id = prevOrder[i];
        const ci = curRank.get(id);
        entries.push({
            ...base, kind: 'loadOrderMoved', modId: null, modName: null, plugin: curEntries[id].name || id, pluginId: id, source: 'unknown',
            before: { loadOrder: prevEntries[id].loadOrder, after: i > 0 ? prevOrder[i - 1] : null },
            after: { loadOrder: curEntries[id].loadOrder, after: ci > 0 ? curOrder[ci - 1] : null },
        });
    }
    return entries;
}

// Everything that differs between an older picture and a newer one.
function diffPictures(prev, cur, base, natives) {
    const entries = [];
    const profileName = (pid) => (cur.profiles[pid] && cur.profiles[pid].name) || (prev.profiles[pid] && prev.profiles[pid].name) || null;
    if (prev.activeProfileId !== cur.activeProfileId) {
        entries.push({ ...base, kind: 'profileSwitched', modId: null, modName: null, source: 'unknown',
            before: { profileId: prev.activeProfileId, profileName: profileName(prev.activeProfileId) },
            after: { profileId: cur.activeProfileId, profileName: profileName(cur.activeProfileId) } });
    }
    const ids = new Set([...Object.keys(prev.mods), ...Object.keys(cur.mods)]);
    for (const id of ids) {
        entries.push(...diffOneMod(id, prev.mods[id] || null, cur.mods[id] || null, base).entries);
    }
    const nameOf = (id) => (cur.mods[id] || prev.mods[id] || {}).name || id;
    const sourceOf = (id) => (cur.mods[id] || prev.mods[id] || {}).source || 'unknown';
    for (const pid of Object.keys(cur.profiles)) {
        if (!prev.profiles[pid]) continue;
        const pbase = { ...base, profileId: pid, profileName: cur.profiles[pid].name };
        entries.push(...diffEnabled(prev.profiles[pid].enabled, cur.profiles[pid].enabled, nameOf, sourceOf, pbase));
    }
    if (prev.plugins && cur.plugins && prev.plugins.profileId === cur.plugins.profileId) {
        entries.push(...diffPlugins(prev.plugins.entries || {}, cur.plugins.entries || {}, base, natives));
    }
    return entries;
}

// ---------------------------------------------------------------- reading the file

// Lines of a history file from a byte offset, parsed; a torn or broken line (a write cut off by a crash or
// still being written) is skipped.
async function readLinesFrom(file, start, onEntry) {
    const handle = await fs.promises.open(file, 'r');
    try {
        const buf = Buffer.alloc(1 << 20);
        const decoder = new StringDecoder('utf8'); // a character split across two reads stays whole
        let pos = start;
        let rest = '';
        let lineStart = start;
        for (;;) {
            const { bytesRead } = await handle.read(buf, 0, buf.length, pos);
            if (bytesRead === 0) break;
            pos += bytesRead;
            const text = rest + decoder.write(buf.subarray(0, bytesRead));
            const lines = text.split('\n');
            rest = lines.pop();
            for (const line of lines) {
                const offset = lineStart;
                lineStart += Buffer.byteLength(line, 'utf8') + 1;
                let entry = null;
                try { entry = JSON.parse(line); } catch { entry = null; }
                if (entry && typeof entry.seq === 'number' && onEntry(entry, offset) === false) return;
            }
        }
        // `rest` is a last line with no newline yet: torn or half-written, skipped.
    } finally {
        await handle.close();
    }
}

async function lastByte(file) {
    const handle = await fs.promises.open(file, 'r');
    try {
        const { size } = await handle.stat();
        if (!size) return null;
        const b = Buffer.alloc(1);
        await handle.read(b, 0, 1, size - 1);
        return b[0];
    } finally {
        await handle.close();
    }
}

// The last complete entry's running number, read from the end of the file (0 when there is none).
async function readLastSeq(file) {
    let size;
    try { size = (await fs.promises.stat(file)).size; } catch { return { lastSeq: 0, size: 0 }; }
    const handle = await fs.promises.open(file, 'r');
    try {
        let chunk = 256 * 1024;
        for (;;) {
            const start = Math.max(0, size - chunk);
            const buf = Buffer.alloc(size - start);
            await handle.read(buf, 0, buf.length, start);
            const lines = buf.toString('utf8').split('\n');
            if (start > 0) lines.shift(); // probably cut in the middle
            lines.pop(); // after the last newline: empty or torn
            for (let i = lines.length - 1; i >= 0; i--) {
                try {
                    const e = JSON.parse(lines[i]);
                    if (e && typeof e.seq === 'number') return { lastSeq: e.seq, size };
                } catch { /* torn: keep looking */ }
            }
            if (start === 0) return { lastSeq: 0, size };
            chunk *= 4;
        }
    } finally {
        await handle.close();
    }
}

// ---------------------------------------------------------------- the recorder

function createRecorder(opts) {
    const api = opts.api;
    const log = opts.log || (() => {});
    const now = opts.now || Date.now;
    const games = opts.games || ['skyrimse', 'skyrimvr'];
    const settleMs = opts.settleMs !== undefined ? opts.settleMs : (Number(process.env.VB_TEST_HISTORY_SETTLE_MS) || 1000);
    const settleChecks = opts.settleChecks === undefined ? 3 : opts.settleChecks;
    const settleMaxChecks = opts.settleMaxChecks === undefined ? 60 : opts.settleMaxChecks;
    let dir = opts.dir || null;

    const logged = new Set();
    function logOnce(key, message, detail) {
        if (logged.has(key)) return;
        logged.add(key);
        try { log('warn', `[vortex-bridge] change history: ${message}`, detail); } catch { /* never */ }
    }
    function safe(key, fn) {
        return (...args) => {
            try { return fn(...args); }
            catch (err) { logOnce(key, `${key} failed; recording goes on`, err && err.message); return undefined; }
        };
    }

    function historyDir() {
        if (dir) return dir;
        let userData = null;
        try {
            const util = require('vortex-api').util;
            if (util && typeof util.getVortexPath === 'function') userData = util.getVortexPath('userData');
        } catch { userData = null; }
        // Fallback: every Vortex extension loads from <userData>/plugins/<id>, so two levels up from this
        // folder is userData (same derivation getVortexPaths in index.js uses). Never inside our own folder.
        if (typeof userData !== 'string' || !userData) userData = path.resolve(__dirname, '..', '..');
        dir = path.join(userData, 'vortex-bridge', 'change-history');
        return dir;
    }
    const files = (gameId) => {
        const d = historyDir();
        return {
            dir: d,
            history: path.join(d, `${gameId}.jsonl`),
            picture: path.join(d, `${gameId}.picture.json`),
            lastState: path.join(d, `${gameId}.last-state.json`),
            meta: path.join(d, `${gameId}.meta.json`),
        };
    };

    // ---- writers, one per game
    const writers = {};
    function writer(gameId) {
        if (writers[gameId]) return writers[gameId];
        const w = {
            gameId, queue: [], lastSeq: 0, size: 0, ready: null, writing: false, timer: null,
            lost: 0, lostReason: null, tries: 0, index: [], indexBuilt: false, meta: null,
        };
        w.ready = (async () => {
            const f = files(gameId);
            await fs.promises.mkdir(f.dir, { recursive: true });
            const { lastSeq, size } = await readLastSeq(f.history);
            w.lastSeq = lastSeq;
            w.size = size;
            w.torn = size > 0 && (await lastByte(f.history)) !== 0x0a; // a cut-off last line: start ours on a fresh line
            try { w.meta = JSON.parse(await fs.promises.readFile(f.meta, 'utf8')); } catch { w.meta = null; }
            if (!w.meta || typeof w.meta !== 'object') w.meta = { recordingSince: null, gaps: [] };
            if (!Array.isArray(w.meta.gaps)) w.meta.gaps = [];
        })().catch((err) => { logOnce('init-' + gameId, `could not open the history for ${gameId}`, err && err.message); });
        writers[gameId] = w;
        return w;
    }

    function enqueue(gameId, entries) {
        if (!entries.length) return;
        const w = writer(gameId);
        for (const e of entries) {
            if (w.queue.length >= MAX_QUEUE) {
                w.lost++;
                w.lostReason = w.lostReason || 'queue-full';
                logOnce('overflow-' + gameId, 'the write queue is full; entries are being dropped (a gap entry will say how many)');
                continue;
            }
            w.queue.push(e);
        }
        schedule(w, 0);
    }

    function schedule(w, ms) {
        if (w.timer || w.writing) return;
        w.timer = setTimeout(() => { w.timer = null; flush(w).catch(() => {}); }, ms);
    }

    async function saveMeta(w) {
        const f = files(w.gameId);
        const tmp = f.meta + '.tmp';
        await fs.promises.writeFile(tmp, JSON.stringify(w.meta));
        await fs.promises.rename(tmp, f.meta);
    }

    function serialize(w, entries) {
        const lines = [];
        const kept = [];
        let seq = w.lastSeq;
        for (const e of entries) {
            let line;
            try { line = JSON.stringify({ seq: seq + 1, ...e }); }
            catch (err) { w.lost++; w.lostReason = w.lostReason || 'unwritable-entry'; logOnce('stringify', 'an entry could not be written', err && err.message); continue; }
            seq++;
            lines.push(line);
            kept.push(seq);
        }
        return { text: lines.length ? lines.join('\n') + '\n' : '', seqs: kept, lines };
    }

    function gapEntry(w) {
        return { time: new Date(now()).toISOString(), game: w.gameId, kind: 'gap', reason: w.lostReason, lostEntries: w.lost,
            profileId: null, profileName: null, modId: null, modName: null, before: null, after: null, source: 'unknown', batch: null };
    }

    async function flush(w) {
        if (w.writing) return;
        w.writing = true;
        try {
            await w.ready;
            while (w.queue.length || w.lost) {
                const chunk = w.queue.slice(0, WRITE_CHUNK);
                const gapCount = w.lost;
                const gapReason = w.lostReason;
                const withGap = gapCount ? [gapEntry(w), ...chunk] : chunk;
                const { text, seqs, lines } = serialize(w, withGap);
                const f = files(w.gameId);
                try {
                    if (text) await fs.promises.appendFile(f.history, (w.torn ? '\n' : '') + text);
                } catch (err) {
                    w.tries++;
                    logOnce('write-' + w.gameId, 'writing the history failed; retrying', err && err.message);
                    if (w.tries >= MAX_WRITE_TRIES) {
                        w.queue.splice(0, chunk.length);
                        w.lost += chunk.length;
                        w.lostReason = w.lostReason || 'write-failed';
                        w.tries = 0;
                    }
                    w.writing = false;
                    schedule(w, RETRY_MS);
                    return;
                }
                w.tries = 0;
                w.queue.splice(0, chunk.length);
                let offset = w.size + (w.torn && text ? 1 : 0);
                if (text) w.torn = false;
                for (let i = 0; i < lines.length; i++) {
                    if (w.indexBuilt && seqs[i] % INDEX_EVERY === 1) w.index.push({ seq: seqs[i], offset });
                    offset += Buffer.byteLength(lines[i], 'utf8') + 1;
                }
                w.size = offset;
                if (seqs.length) w.lastSeq = seqs[seqs.length - 1];
                let metaChanged = false;
                if (!w.meta.recordingSince && seqs.length) { w.meta.recordingSince = withGap[0].time; metaChanged = true; }
                if (gapCount) {
                    w.meta.gaps.push({ seq: seqs[0], time: withGap[0].time, reason: gapReason, lostEntries: gapCount });
                    w.lost -= gapCount; // anything lost while this chunk was written gets its own gap entry next
                    if (!w.lost) w.lostReason = null;
                    metaChanged = true;
                    logged.delete('overflow-' + w.gameId);
                    logged.delete('write-' + w.gameId);
                }
                if (metaChanged) await saveMeta(w).catch((err) => logOnce('meta', 'could not save the history notes', err && err.message));
            }
        } catch (err) {
            logOnce('flush', 'the history writer stopped on an error; it will try again', err && err.message);
            w.writing = false;
            schedule(w, RETRY_MS);
            return;
        }
        w.writing = false;
    }

    // Last-chance write when Vortex closes: the queue and the last known state, synchronously.
    function flushSync() {
        for (const gameId of Object.keys(writers)) {
            const w = writers[gameId];
            if (w.writing || !w.queue.length) continue;
            try {
                const { text, seqs } = serialize(w, w.lost ? [gapEntry(w), ...w.queue] : w.queue);
                if (text) fs.appendFileSync(files(gameId).history, (w.torn ? '\n' : '') + text);
                w.queue = [];
                w.torn = false;
                w.lost = 0;
                if (seqs.length) w.lastSeq = seqs[seqs.length - 1];
            } catch { /* closing: nothing more to do */ }
        }
        if (cache && stateDirty) {
            try { fs.writeFileSync(files(cache.gameId).lastState, JSON.stringify({ ...cache, seq: writer(cache.gameId).lastSeq })); } catch { /* closing */ }
        }
    }

    // ---- the in-memory copy of the active game's last known state
    let cache = null; // same shape as a picture
    let rawMods = null; // the last mods subtree seen, to find changed records by reference
    let rawProfiles = null;
    let generation = 0;
    let lastSwitchAt = 0;
    const batchStack = [];
    let collectionBatch = null;
    let autoCount = 0;
    let stateDirty = false;
    let saveTimer = null;
    let firstDirtyAt = 0;
    const recentlyWritten = new Map(); // modId -> when an installed/updated entry was last written for it

    function currentBatch(count) {
        if (batchStack.length) return batchStack[batchStack.length - 1].id;
        if (collectionBatch) return collectionBatch;
        return count > 1 ? `auto-${now()}-${++autoCount}` : null;
    }

    function baseEntry(gameId, profileId) {
        const pid = profileId === undefined ? (cache ? cache.activeProfileId : null) : profileId;
        const pname = pid && cache && cache.profiles[pid] ? cache.profiles[pid].name : null;
        return { time: new Date(now()).toISOString(), game: gameId, profileId: pid, profileName: pname };
    }

    function record(entries, opts2 = {}) {
        if (!entries.length || !cache) return;
        const batch = opts2.batch !== undefined ? opts2.batch : currentBatch(entries.length);
        const out = entries.map((e) => ({ ...e, batch: nn(batch), ...(opts2.whileNotWatching ? { whileNotWatching: true } : {}) }));
        enqueue(cache.gameId, out);
        markDirty();
    }

    function markDirty() {
        stateDirty = true;
        if (!firstDirtyAt) firstDirtyAt = now();
        clearTimeout(saveTimer);
        const wait = Math.min(STATE_SAVE_QUIET_MS, Math.max(0, firstDirtyAt + STATE_SAVE_MAX_WAIT_MS - now()));
        saveTimer = setTimeout(() => { saveLastState().catch(() => {}); }, wait);
    }

    async function saveLastState() {
        saveTimer = null;
        if (!cache || !stateDirty) return;
        stateDirty = false;
        firstDirtyAt = 0;
        const f = files(cache.gameId);
        const w = writer(cache.gameId);
        try {
            await w.ready;
            await fs.promises.mkdir(f.dir, { recursive: true });
            const tmp = f.lastState + '.tmp';
            await fs.promises.writeFile(tmp, JSON.stringify({ ...cache, seq: w.lastSeq + w.queue.length }));
            await fs.promises.rename(tmp, f.lastState);
        } catch (err) {
            stateDirty = true;
            logOnce('last-state', 'could not save the last known mod state', err && err.message);
        }
    }

    // ---- live watchers
    const onMods = safe('mods watcher', (_prev, cur) => {
        if (!cache) return;
        const g = cache.gameId;
        const curGame = cur && cur[g];
        const prevGame = rawMods;
        rawMods = curGame;
        if (curGame === prevGame || !curGame) return;
        const state = api.store.getState();
        const downloads = (state.persistent && state.persistent.downloads && state.persistent.downloads.files) || {};
        const base = baseEntry(g);
        const entries = [];
        const ids = new Set([...Object.keys(curGame), ...Object.keys(prevGame || {})]);
        for (const id of ids) {
            const before = prevGame ? prevGame[id] : undefined;
            const after = curGame[id];
            if (before === after && has(cache.mods, id) === (!!after && after.state === 'installed')) continue;
            const known = cache.mods[id] || null;
            const fresh = after && after.state === 'installed' ? extractMod(after, id, g, downloads) : null;
            if (!known && !fresh) continue; // not installed yet
            if (known && !fresh && after) continue; // being reinstalled: wait for it to finish
            const { entries: e, merged } = diffOneMod(id, known, fresh, base);
            entries.push(...e);
            if (e.some((x) => x.kind === 'installed' || x.kind === 'updated')) recentlyWritten.set(id, now());
            if (merged) cache.mods[id] = merged; else delete cache.mods[id];
        }
        if (entries.length) record(entries); else markDirty();
    });

    const onProfiles = safe('profiles watcher', (_prev, cur) => {
        if (!cache || !cur) return;
        const prevAll = rawProfiles;
        rawProfiles = cur;
        if (prevAll === cur) return;
        const g = cache.gameId;
        const entries = [];
        const nameOf = (id) => (cache.mods[id] && cache.mods[id].name) || modDisplayName(rawMods && rawMods[id], id);
        const sourceOf = (id) => (cache.mods[id] && cache.mods[id].source) || 'unknown';
        for (const pid of Object.keys(cur)) {
            const p = cur[pid];
            if (!p || p.gameId !== g || (prevAll && prevAll[pid] === p)) continue;
            const enabled = enabledMap(p);
            if (!cache.profiles[pid]) { cache.profiles[pid] = { name: p.name || pid, enabled }; continue; }
            cache.profiles[pid].name = p.name || pid;
            entries.push(...diffEnabled(cache.profiles[pid].enabled, enabled, nameOf, sourceOf, baseEntry(g, pid)));
            cache.profiles[pid].enabled = enabled;
        }
        for (const pid of Object.keys(cache.profiles)) if (!cur[pid]) delete cache.profiles[pid];
        if (entries.length) record(entries); else markDirty();
    });

    const onLoadOrder = safe('load order watcher', (_prev, cur) => {
        if (!cache) return;
        const natives = nativePluginIds(api.store.getState(), cache.gameId);
        const entriesNow = pluginEntries(cur, natives);
        const active = cache.activeProfileId;
        if (cache.plugins.profileId !== active || now() - lastSwitchAt < PROFILE_SWITCH_SETTLE_MS) {
            cache.plugins = { profileId: active, entries: entriesNow }; // the new profile's plugins loading
            markDirty();
            return;
        }
        const entries = diffPlugins(cache.plugins.entries, entriesNow, baseEntry(cache.gameId), natives);
        cache.plugins.entries = entriesNow;
        if (entries.length) record(entries); else markDirty();
    });

    const onActiveProfile = safe('profile switch watcher', (prevId, curId) => {
        if (!cache || !curId || prevId === curId) return;
        const state = api.store.getState();
        const p = state.persistent && state.persistent.profiles ? state.persistent.profiles[curId] : undefined;
        if (!p || p.gameId !== cache.gameId) return; // a different game: gamemode-activated starts it over
        const before = cache.activeProfileId;
        if (before === curId) return;
        lastSwitchAt = now();
        cache.activeProfileId = curId;
        if (!cache.profiles[curId]) cache.profiles[curId] = { name: p.name || curId, enabled: enabledMap(p) };
        const name = (pid) => (cache.profiles[pid] ? cache.profiles[pid].name : null);
        record([{ ...baseEntry(cache.gameId, curId), kind: 'profileSwitched', modId: null, modName: null, source: 'unknown',
            before: { profileId: before, profileName: name(before) }, after: { profileId: curId, profileName: name(curId) } }]);
    });

    // Vortex emits did-install-mod after the record is in the store, so the mods watcher has already written
    // "installed" or "updated" for a real change. When it wrote nothing for this mod just now, the install
    // went over the same version and archive: a reinstall, written down so the run history can see it.
    const onDidInstallMod = safe('did-install-mod hook', (gameId, _archiveId, modId) => {
        if (!cache || gameId !== cache.gameId || !modId) return;
        const known = cache.mods[modId];
        if (!known) return;
        const last = recentlyWritten.get(modId);
        if (last !== undefined && now() - last < REINSTALL_QUIET_MS) return;
        recentlyWritten.set(modId, now());
        record([{ ...baseEntry(gameId), kind: 'reinstalled', modId, modName: known.name, source: known.source, before: summary(known), after: summary(known) }]);
    });

    const onWillRemoveMod = (gameId, modId) => {
        try {
            if (cache && gameId === cache.gameId && modId && cache.mods[modId]) {
                const state = api.store.getState();
                const mod = state.persistent.mods && state.persistent.mods[gameId] ? state.persistent.mods[gameId][modId] : undefined;
                if (mod) {
                    const fresh = extractMod(mod, modId, gameId, (state.persistent.downloads || {}).files || {});
                    for (const f of Object.keys(fresh)) if (fresh[f] === null && cache.mods[modId][f] !== null) fresh[f] = cache.mods[modId][f];
                    cache.mods[modId] = fresh;
                }
            }
        } catch (err) { logOnce('will-remove-mod hook', 'will-remove-mod hook failed; recording goes on', err && err.message); }
        return Promise.resolve();
    };

    const onWillInstallCollection = safe('collection hook', (gameId, collectionId) => {
        collectionBatch = `collection-${collectionId}-${now()}`;
    });
    const onDidInstallCollection = safe('collection hook', () => { collectionBatch = null; });

    // ---- start-up: the picture and what changed while nothing was watching
    function waitForSettle(gameId, gen) {
        return new Promise((resolve) => {
            let lastKey = null;
            let stable = 0;
            let checks = 0;
            const tick = () => {
                if (gen !== generation) { resolve(false); return; }
                checks++;
                let key = null;
                try {
                    const state = api.store.getState();
                    const mods = state.persistent && state.persistent.mods ? state.persistent.mods[gameId] : undefined;
                    const pid = activeProfileFor(state, gameId);
                    key = mods && pid ? `${pid}:${Object.keys(mods).length}` : null;
                } catch { key = null; }
                if (key !== null && key === lastKey) stable++; else stable = 0;
                lastKey = key;
                if ((key !== null && stable >= settleChecks - 1) || checks >= settleMaxChecks) { resolve(key !== null); return; }
                setTimeout(tick, settleMs);
            };
            tick();
        });
    }

    async function readJson(file) {
        try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { return null; }
    }

    async function writeJsonAtomic(file, value) {
        const tmp = file + '.tmp';
        await fs.promises.writeFile(tmp, JSON.stringify(value));
        await fs.promises.rename(tmp, file);
    }

    async function onGameActivated(gameId) {
        const gen = ++generation;
        if (cache && stateDirty) await saveLastState().catch(() => {});
        cache = null;
        if (!games.includes(gameId)) return;
        try {
            const settled = await waitForSettle(gameId, gen);
            if (gen !== generation) return;
            if (!settled) { logOnce('settle-' + gameId, `Vortex did not finish loading ${gameId}'s mods; not recording this session`); return; }
            const w = writer(gameId);
            await w.ready;
            if (gen !== generation) return;
            const f = files(gameId);
            const previous = (await readJson(f.lastState)) || (await readJson(f.picture));
            if (gen !== generation) return;
            const state = api.store.getState();
            const picture = buildPicture(state, gameId, w.lastSeq + w.queue.length, now());
            cache = picture;
            rawMods = state.persistent.mods[gameId];
            rawProfiles = state.persistent.profiles;
            const base = { time: picture.takenAt, game: gameId, profileId: picture.activeProfileId,
                profileName: picture.profiles[picture.activeProfileId] ? picture.profiles[picture.activeProfileId].name : null };
            const counts = { mods: Object.keys(picture.mods).length, profiles: Object.keys(picture.profiles).length, plugins: Object.keys(picture.plugins.entries).length };
            if (previous && previous.format === FORMAT && previous.mods && previous.profiles) {
                const startBatch = `startup-${now()}`;
                const diffs = diffPictures(previous, picture, base, nativePluginIds(state, gameId));
                record([{ ...base, kind: 'watchStarted', modId: null, modName: null, source: 'unknown', before: null, after: counts }], { batch: null });
                record(diffs, { batch: startBatch, whileNotWatching: true });
            } else {
                record([{ ...base, kind: 'recordingStarted', modId: null, modName: null, source: 'unknown', before: null, after: counts }], { batch: null });
            }
            picture.seq = w.lastSeq + w.queue.length; // the picture already includes every entry up to here
            await writeJsonAtomic(f.picture, picture);
            stateDirty = true;
            await saveLastState();
        } catch (err) {
            logOnce('start-' + gameId, `could not take the starting picture for ${gameId}`, err && err.message);
        }
    }

    // ---- public
    function attach() {
        try {
            if (typeof api.onStateChange === 'function') {
                api.onStateChange(['persistent', 'mods'], onMods);
                api.onStateChange(['persistent', 'profiles'], onProfiles);
                api.onStateChange(['loadOrder'], onLoadOrder);
                api.onStateChange(['settings', 'profiles', 'activeProfileId'], onActiveProfile);
            } else {
                logOnce('no-onStateChange', 'this Vortex has no onStateChange; changes are not recorded');
            }
            if (api.events && typeof api.events.on === 'function') {
                api.events.on('did-install-mod', onDidInstallMod);
                api.events.on('will-install-collection', onWillInstallCollection);
                api.events.on('did-install-collection', onDidInstallCollection);
            }
            if (typeof api.onAsync === 'function') api.onAsync('will-remove-mod', onWillRemoveMod);
            if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
                window.addEventListener('beforeunload', () => { try { flushSync(); } catch { /* closing */ } });
            }
        } catch (err) {
            logOnce('attach', 'could not start watching Vortex', err && err.message);
        }
    }

    function beginBatch(label) {
        const token = { id: `${label}-${now()}-${++autoCount}` };
        batchStack.push(token);
        return token;
    }
    function endBatch(token) {
        const i = batchStack.indexOf(token);
        if (i !== -1) batchStack.splice(i, 1);
    }

    async function idle() {
        if (saveTimer) { clearTimeout(saveTimer); await saveLastState(); }
        for (const gameId of Object.keys(writers)) {
            const w = writers[gameId];
            await w.ready;
            while (w.queue.length || w.writing || w.timer || w.lost) {
                if (w.timer) { clearTimeout(w.timer); w.timer = null; }
                if (!w.writing) await flush(w); else await new Promise((r) => setTimeout(r, 5));
            }
        }
    }

    function stop() {
        generation++;
        clearTimeout(saveTimer);
        for (const w of Object.values(writers)) clearTimeout(w.timer);
    }

    // ---- reading, for the routes
    async function buildIndex(w, file) {
        if (w.indexBuilt) return;
        const index = [];
        await readLinesFrom(file, 0, (e, offset) => { if (e.seq % INDEX_EVERY === 1) index.push({ seq: e.seq, offset }); });
        if (!w.indexBuilt) { w.index = index; w.indexBuilt = true; }
    }

    async function readHistory(gameId, since, limit) {
        const w = writer(gameId);
        await w.ready;
        const f = files(gameId);
        const n = Math.max(1, Math.min(READ_LIMIT_MAX, Number.isFinite(limit) ? Math.floor(limit) : READ_LIMIT_DEFAULT));
        const after = Number.isFinite(since) ? since : 0;
        if (!fs.existsSync(f.history)) return { gameId, entries: [], lastSeq: w.lastSeq, more: false };
        await buildIndex(w, f.history);
        let start = 0;
        for (const p of w.index) { if (p.seq <= after + 1) start = p.offset; else break; }
        // Filtered on read, the file is never rewritten: on/off entries for a plugin the game always loads
        // were written by Bridges before 0.36.0 from Vortex's filler flag (see nativePluginIds) and are noise.
        let natives = null;
        try { natives = nativePluginIds(api.store.getState(), gameId); } catch { natives = new Set(NATIVE_BUILT_IN[gameId] || []); }
        const entries = [];
        let more = false;
        await readLinesFrom(f.history, start, (e) => {
            if (e.seq <= after) return true;
            if (isPluginOnOff(e) && typeof e.pluginId === 'string' && natives.has(e.pluginId.toLowerCase())) return true;
            if (entries.length >= n) { more = true; return false; }
            entries.push(e);
            return true;
        });
        return { gameId, entries, lastSeq: w.lastSeq, more };
    }

    async function info(gameId) {
        const w = writer(gameId);
        await w.ready;
        const f = files(gameId);
        let firstSeq = null;
        let size = 0;
        try { size = (await fs.promises.stat(f.history)).size; } catch { size = 0; }
        if (size) await readLinesFrom(f.history, 0, (e) => { firstSeq = e.seq; return false; });
        return {
            gameId,
            recording: !!cache && cache.gameId === gameId,
            firstSeq,
            lastSeq: w.lastSeq || null,
            fileSize: size,
            recordingSince: w.meta ? w.meta.recordingSince : null,
            gaps: w.meta ? w.meta.gaps : [],
            waitingToWrite: w.queue.length,
        };
    }

    function picturePath(gameId) {
        return files(gameId).picture;
    }

    return {
        attach, onGameActivated, beginBatch, endBatch, readHistory, info, picturePath, idle, stop, flushSync,
        // tests
        _cache: () => cache, _historyDir: historyDir,
    };
}

module.exports = { ruleKey, createRecorder, buildPicture, diffPictures, diffPlugins, nativePluginIds, cleanUrl, modSource, extractMod, readLastSeq };
