'use strict';
// The note Mod Organizer 2 keeps beside a download (`<archive>.meta`). With one, MO2 shows the right mod name when the person installs from its Downloads tab and can
// offer Replace; without one it guesses from the file name. Written only when the person turned "Fill in download details for Mod Organizer 2" on and agreed to the
// downloads folder (lib/app-config.js mo2DownloadNotes / mo2DownloadNotesFolder).
//
// The behaviour and the key names were learned from Mod Organizer 2's public source (facts only; this code is our own: docs/roadmap/ideas-from-mod-organizer-2.md):
//   - an `[General]` ini file in Qt's QSettings format; MO2 shows its warning icon when `repository` is Nexus (also when the key is missing) and modID or fileID is 0;
//   - the proposed name: the installed mod with the same gameName + modID, else `modName`, else a guess from the file name;
//   - a note whose archive is missing is deleted by MO2, so a note is written only after the archive has its final name.
//
// Rules: a value already in a note is never replaced (MO2's or the person's); only missing keys are added, and a note that already has modID and fileID is left alone.
// Existing bytes are kept exactly. Nothing here ever throws to the caller: a note that cannot be written never fails a download.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- Mod Organizer 2's value format (Qt QSettings, ini) ----------
// Quotes when the value holds ; , = or starts or ends with a space (an unquoted comma would be read as a list). Backslash and quote are escaped. Everything outside
// plain ASCII is written as \x<hex> (so the file reads the same whatever the system's code page is), and a hex digit right after such an escape is escaped too, or it
// would be read as part of it. A value starting with @ is doubled (Qt reads a single leading @ as a special type).
function encodeValue(value) {
    let s = String(value == null ? '' : value);
    if (s.startsWith('@')) s = '@' + s;
    const named = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '"': '\\"', '\\': '\\\\' };
    let out = '';
    let quote = /^ | $/.test(s);
    let afterHex = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        const code = s.charCodeAt(i);
        if (code === 0) continue;
        if (c === ';' || c === ',' || c === '=') quote = true;
        if (afterHex && /[0-9a-fA-F]/.test(c)) { out += '\\x' + code.toString(16); continue; }
        afterHex = false;
        if (Object.prototype.hasOwnProperty.call(named, c)) { out += named[c]; continue; }
        if (code < 0x20 || code >= 0x7f) { out += '\\x' + code.toString(16); afterHex = true; continue; }
        out += c;
    }
    return quote ? `"${out}"` : out;
}

const KEY_ORDER = ['gameName', 'modID', 'fileID', 'url', 'name', 'description', 'modName', 'version', 'newestVersion', 'fileCategory', 'repository', 'author', 'uploader', 'uploaderUrl'];
const present = (v) => v !== undefined && v !== null && String(v).trim() !== '';
const positive = (v) => /^[1-9]\d*$/.test(String(v == null ? '' : v).trim());

// MO2's short game name for a Nexus game address. Mod Organizer 2 calls both Skyrim SE and VR downloads from Nexus's Special Edition pages SkyrimSE.
const GAME_NAMES = { skyrimspecialedition: 'SkyrimSE', skyrim: 'Skyrim' };

// The Nexus note: only what Nexus really gave for this exact file. `file` is its entry in the mod's file list (or an MD5 search's file_details), `mod` the mod's own
// details (may be null). -> the values, or null when the mod id or the file id is not known (a note without them would only keep MO2's warning).
function nexusValues({ gameDomain, modId, file, mod = null }) {
    const gameName = GAME_NAMES[String(gameDomain || '').toLowerCase()];
    const fileId = file && file.file_id;
    if (!gameName || !positive(modId) || !positive(fileId)) return null;
    if (mod && present(mod.mod_id) && String(mod.mod_id) !== String(modId)) mod = null; // not this mod's details
    const v = { gameName, modID: Number(modId), fileID: Number(fileId), repository: 'Nexus' };
    const put = (key, value) => { if (present(value)) v[key] = String(value).trim(); };
    put('name', file.name);
    put('version', file.version || file.mod_version);
    if (positive(file.category_id)) v.fileCategory = Number(file.category_id);
    // The Nexus `category` is left out on purpose: in a Mod Organizer 2 2.5.2 whose Nexus categories are not mapped, it stops the install with a "No category found"
    // question (seen in a stand-in, 2026-11-28).
    if (mod) {
        put('modName', mod.name);
        put('author', mod.author);
        put('uploader', mod.uploaded_by);
        put('uploaderUrl', mod.uploaded_users_profile_url);
    }
    return v;
}

// A download that is not from Nexus (GitHub, a folder on this PC): the installed MO2 mod's own folder name, so MO2 proposes it and offers Replace. No Nexus id, ever.
// `repository` only has to be something other than Nexus (MO2's warning and its "Query Info" are for Nexus alone).
const SOURCE_NAMES = { github: 'GitHub', folder: 'Local' };
function otherValues({ modFolderName, source, gameName = 'SkyrimSE' }) {
    if (!present(modFolderName) || !SOURCE_NAMES[source]) return null;
    return { gameName, modName: String(modFolderName), repository: SOURCE_NAMES[source] };
}

// ---------- reading an existing note (to add only what is missing) ----------
// Text is handled as latin1, one character per byte, so every byte already there is written back unchanged.
function readNote(text) {
    const lines = text.split('\n');
    const keys = new Map(); // lower-case key -> raw value, [General] (and the keys before any section) only
    let inGeneral = true;
    let generalAt = -1; // the [General] line
    let end = -1; // the last non-empty line of [General]
    lines.forEach((raw, i) => {
        const line = raw.replace(/^ï»¿/, '').trim();
        const section = /^\[(.*)\]$/.exec(line);
        if (section) { inGeneral = section[1].trim().toLowerCase() === 'general'; if (inGeneral) { generalAt = i; end = i; } return; }
        if (!inGeneral) return;
        const eq = line.indexOf('=');
        if (eq < 1) return;
        keys.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
        end = i;
    });
    return { lines, keys, generalAt, end };
}

const unquoted = (raw) => String(raw == null ? '' : raw).replace(/^"(.*)"$/, '$1').trim();

// -> { text, added: [keys] } | { text: null, why }
function mergeNote(existing, values) {
    if (existing.includes('\u0000')) return { text: null, why: 'the note there is not plain text, so it is left as it is' };
    const note = readNote(existing);
    const has = (k) => note.keys.has(k.toLowerCase());
    const old = (k) => unquoted(note.keys.get(k.toLowerCase()));
    if (positive(old('modID')) && positive(old('fileID'))) return { text: null, why: 'a note is already there with the mod and file ids' };
    // A note about something else: another mod's id or another file's id already in it is never added to.
    for (const k of ['modID', 'fileID']) if (positive(old(k)) && present(values[k]) && old(k) !== String(values[k])) return { text: null, why: `a note is already there with a different ${k}` };
    // A note that says it came from somewhere else keeps its own story: no Nexus ids are put into it, and none of ours goes into a Nexus one.
    if (has('repository') && values.repository && (old('repository') === 'Nexus') !== (values.repository === 'Nexus')) return { text: null, why: 'a note is already there for another source' };
    const added = KEY_ORDER.filter((k) => present(values[k]) && !has(k));
    if (!added.length) return { text: null, why: 'the note already there has nothing missing' };
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    const extra = added.map((k) => `${k}=${encodeValue(values[k])}`);
    if (note.generalAt < 0 && note.end < 0) { // no [General] and no loose keys: a section of its own at the top
        return { text: ['[General]', ...extra].join(eol) + eol + existing, added };
    }
    const cr = eol === '\r\n' ? '\r' : '';
    const lines = note.lines.slice();
    if (note.end === lines.length - 1) lines[note.end] = lines[note.end].replace(/\r$/, '') + cr; // the last line had no line end
    lines.splice(note.end + 1, 0, ...extra.map((l) => l + cr));
    let text = lines.join('\n');
    if (!text.endsWith('\n')) text += eol;
    return { text, added };
}

function newNoteText(values) {
    return ['[General]', ...KEY_ORDER.filter((k) => present(values[k])).map((k) => `${k}=${encodeValue(values[k])}`)].join('\r\n') + '\r\n';
}

const notePathOf = (archivePath) => `${archivePath}.meta`;

// Whether the note beside this archive already says which mod and file it is (nothing left to look up).
function hasIds(archivePath) {
    try {
        const { keys } = readNote(fs.readFileSync(notePathOf(archivePath), 'latin1'));
        return positive(unquoted(keys.get('modid'))) && positive(unquoted(keys.get('fileid')));
    } catch { return false; }
}

const sameFolder = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// The switch is on AND the person agreed to this very downloads folder.
function notesOn(cfg) {
    return !!cfg && cfg.modManager === 'mo2' && cfg.mo2DownloadNotes === true && sameFolder(cfg.mo2DownloadNotesFolder, cfg.downloadFolder);
}

// Writes (or completes) the note beside a finished archive. -> { ok: true, wrote: 'new' | 'added', keys } | { ok: false, why, failed? }. Never throws.
// Only an archive that is there under its final name and sits directly in the agreed folder gets one. The note is written whole beside its place and then put there,
// so MO2 (which watches the folder) never reads half a note; a note that appears in the meantime is not overwritten.
function writeNote(archivePath, values, { folder }) {
    let tmp = null;
    try {
        if (!values) return { ok: false, why: 'not enough is known about this file' };
        if (!sameFolder(path.dirname(archivePath), folder)) return { ok: false, why: 'the file is not in the downloads folder you agreed to' };
        if (!/\.(zip|7z|rar)$/i.test(archivePath) || !fs.statSync(archivePath).isFile()) return { ok: false, why: 'not a finished archive' };
        const target = notePathOf(archivePath);
        let existing = null;
        try { existing = fs.readFileSync(target, 'latin1'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        let text;
        let keys;
        if (existing === null) {
            text = newNoteText(values);
            keys = KEY_ORDER.filter((k) => present(values[k]));
        } else {
            const merged = mergeNote(existing, values);
            if (merged.text === null) return { ok: false, why: merged.why };
            text = merged.text;
            keys = merged.added;
        }
        tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        fs.writeFileSync(tmp, text, { encoding: 'latin1', flag: 'wx' });
        if (existing !== null) { fs.renameSync(tmp, target); tmp = null; return { ok: true, wrote: 'added', keys }; }
        try {
            fs.linkSync(tmp, target); // fails when a note is there by now
        } catch (e) {
            if (e.code === 'EEXIST') return { ok: false, why: 'a note appeared while ModPacer was writing, so it is left as it is' };
            fs.copyFileSync(tmp, target, fs.constants.COPYFILE_EXCL); // a drive without hard links
        }
        return { ok: true, wrote: 'new', keys };
    } catch (e) {
        return { ok: false, failed: true, why: (e && e.code) || (e && e.message) || 'unknown error' };
    } finally {
        if (tmp) { try { fs.rmSync(tmp, { force: true }); } catch { /* a leftover .tmp is ignored by Mod Organizer 2 */ } }
    }
}

function md5OfFile(file) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('md5');
        const s = fs.createReadStream(file);
        s.on('data', (d) => h.update(d)); s.on('error', reject); s.on('end', () => resolve(h.digest('hex')));
    });
}

// An MD5 search's answers -> the one that is this file of this mod, or null. The same file can be listed more than once; the one with this file name wins, and with
// several left nothing is chosen.
function pickHashHit(results, { modId, fileName }) {
    const mine = (Array.isArray(results) ? results : []).filter((r) => r && r.mod && r.file_details && String(r.mod.mod_id) === String(modId));
    if (mine.length <= 1) return mine[0] || null;
    const named = mine.filter((r) => String(r.file_details.file_name || '').toLowerCase() === String(fileName || '').toLowerCase());
    return named.length === 1 ? named[0] : null;
}

module.exports = { encodeValue, nexusValues, otherValues, mergeNote, newNoteText, notePathOf, hasIds, notesOn, writeNote, md5OfFile, pickHashHit, GAME_NAMES };
