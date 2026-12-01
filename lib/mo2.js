'use strict';
// Mod Organizer 2 support (queue: ask-which-mod-manager, 2026-10-01). READ-ONLY: this never writes
// anything into MO2's folders -- MO2 installs the update itself, from the downloaded archive.
//
// Reads each installed mod's version from MO2's own mods folder (the "Mod Staging Folder" setting
// doubles as MO2's mods folder): the mod's meta.ini version first, then the version in the file
// name (the archive name MO2 recorded, then the mod's own folder name), and otherwise reports
// nothing at all so the caller falls back to the mod's own manifest -- the same fallback order the
// Vortex path uses, just without Vortex.

const fs = require('fs');
const path = require('path');
const vortexUpdate = require('./vortex-update');
const { joinCI } = require('./ci-path');
const { compareVersions, isLoneInteger, isDotted } = require('./version-compare');

// Mod Organizer 2 writes `version=d2026.10.17.0` (a leading d, a four-digit year, dotted parts) for a mod installed by hand: a DATE STAMP, never a version.
function isDateStamp(v) { return /^d(19|20)\d{2}(\.\d+)+$/i.test(String(v || '').trim()); }

// [General] section of an MO2 meta.ini -> { version, installationFile, modId, url, dateStamp } (any may be ''; modId is the Nexus mod id, 0 / -1 mean none;
// a date-stamp version lands in dateStamp and leaves version empty). MO2 writes `key=value` lines; keys are matched case-insensitively. Never throws.
function readMetaIni(modRoot) {
    const out = { version: '', installationFile: '', modId: '', url: '', dateStamp: '', gameName: '', newestVersion: '' };
    let text;
    try {
        text = fs.readFileSync(path.join(modRoot, 'meta.ini'), 'utf8');
    } catch {
        return out;
    }
    let inGeneral = false;
    let repository = '';
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        const section = /^\[(.+)\]$/.exec(line);
        if (section) { inGeneral = section[1].toLowerCase() === 'general'; continue; }
        if (!inGeneral) continue;
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        const key = line.slice(0, eq).trim().toLowerCase();
        let value = line.slice(eq + 1).trim();
        if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
        if (key === 'version') { if (isDateStamp(value)) out.dateStamp = value; else out.version = value; }
        else if (key === 'installationfile') out.installationFile = value;
        else if (key === 'modid') out.modId = value;
        else if (key === 'url') out.url = value;
        else if (key === 'gamename') out.gameName = value;
        else if (key === 'newestversion') out.newestVersion = value;
        else if (key === 'repository') repository = value;
    }
    if (isDateAsModId(out.modId, out.installationFile) || isGuessFromOtherSource(out.modId, repository, out.installationFile)) { out.modId = ''; out.newestVersion = ''; } // MO2's "newest" was asked about that wrong mod too
    return out;
}

// Nexus's newer download names end in a time stamp ("MagelightUI 1.10.0 193303 1.10.0 2026-11-28T16-32Z pQ0AZWsdD.zip"). Installed without a note beside it,
// Mod Organizer 2 reads the MONTH out of that stamp as the Nexus mod id and saves it in the mod's meta.ini. A saved id that is exactly that month is such a
// misreading, not the mod's id, so ModPacer ignores it.
function isDateAsModId(modId, installationFile) {
    const m = /(?:19|20)\d{2}-(\d{2})-\d{2}T\d{2}-\d{2}(?:-\d{2})?Z/i.exec(String(installationFile || ''));
    return !!m && /^\d+$/.test(String(modId || '')) && Number(modId) === Number(m[1]);
}

// A mod installed from a GitHub or folder download with ModPacer's note (repository GitHub or Local): Mod Organizer 2 still reads a number out of some such file
// names ("Dated-Build-2026-11-28-nightly.zip" -> 2026) and saves it as the Nexus mod id. A saved id that is one of the file name's own numbers is that guess.
function isGuessFromOtherSource(modId, repository, installationFile) {
    return /^(github|local)$/i.test(String(repository || '')) && /^[1-9]\d*$/.test(String(modId || ''))
        && (String(installationFile || '').match(/\d+/g) || []).includes(String(modId));
}

// The installed version MO2 itself knows for this mod folder: meta.ini's version, else the version
// in the recorded archive name, else the folder's own name. null if none of those has one.
function readModVersion(modsFolder, modFolderName) {
    return readModRecord(modsFolder, modFolderName).version;
}
// The version in an archive's file name ("Physical-Diaries-2.0.1.zip", "OStimNet_v2.5.6_SkyrimNet_v25.zip" -> 2.5.6): the first dotted version, so a later
// "v25" (the SkyrimNet build the author targets) is never taken. null when the name has none.
function versionFromArchiveName(fileName) {
    return vortexUpdate.extractVersionFromFileName(String(fileName || '').replace(/\.(zip|7z|rar)$/i, ''));
}
// What Mod Organizer 2 itself records for a mod folder: { version, from, detail }. The meta.ini version and the version in the archive name the mod was
// installed from compete -- the NEWER wins (a hand install from GitHub has no meta.ini version at all, and a renamed or updated mod can keep an old one);
// the mod folder's own name is only the last resort. from: 'meta.ini' | 'archive name' | 'folder name' | null.
// A date stamp in meta.ini is no version at all (dateStamp reports it so the update log can say it was ignored).
function readModRecord(modsFolder, modFolderName) {
    const meta = readMetaIni(path.join(modsFolder, modFolderName));
    const dateStamp = meta.dateStamp;
    const archive = versionFromArchiveName(meta.installationFile);
    // A bare whole number is a file label, not the version, when the archive's name has a dotted one (Vortex held "17" for a 1.8.0 file; MO2 can too).
    if (meta.version && isLoneInteger(meta.version) && archive && isDotted(archive)) return { version: archive, from: 'archive name', detail: meta.installationFile, dateStamp, rule: `Mod Organizer 2's version is a lone number (${meta.version}), so the archive name's ${archive} was used` };
    if (meta.version && archive && compareVersions(meta.version, archive) === 'newer') return { version: archive, from: 'archive name', detail: meta.installationFile, dateStamp };
    if (meta.version) return { version: meta.version, from: 'meta.ini', detail: null, dateStamp };
    if (archive) return { version: archive, from: 'archive name', detail: meta.installationFile, dateStamp };
    const folder = vortexUpdate.extractVersionFromFileName(modFolderName);
    return folder ? { version: folder, from: 'folder name', detail: null, dateStamp } : { version: null, from: null, detail: null, dateStamp };
}

// What MO2's own meta.ini says about Nexus, read only: the Nexus mod id (modid, with gameName skyrimspecialedition or none) and MO2's own "a newer version exists"
// (newestVersion, written when the person ran Check for updates in MO2, above version). `vortexNewerFile` is the row's generic "the mod manager says newer" flag.
function nexusFacts(modsFolder, modFolderName) {
    const meta = readMetaIni(path.join(modsFolder, modFolderName));
    const ok = /^[1-9]\d*$/.test(meta.modId) && (!meta.gameName || /^(skyrimse|skyrimspecialedition|skyrimvr)$/i.test(meta.gameName)); // MO2 writes gameName=SkyrimSE
    const record = readModRecord(modsFolder, modFolderName);
    const have = record.version; // the best installed version (a lone number never beats a dotted archive name)
    const newer = !!(have && meta.newestVersion && !(isLoneInteger(have) && isDotted(meta.newestVersion)) && compareVersions(have, meta.newestVersion) === 'newer');
    // recordedVersion / archiveVersion / installationFile / versionRule are what the engine's lone-number rule and the release-date second opinion read (the same facts Vortex's record gives).
    return { metaNexusModId: ok ? Number(meta.modId) : null, vortexNewerFile: newer, recordedVersion: meta.version || null, archiveVersion: versionFromArchiveName(meta.installationFile) || null, installationFile: meta.installationFile || null, versionRule: record.rule || null };
}

// Which mod folder under MO2's mods folder holds this SkyrimNet plugin -- the same manifest scan
// the Vortex path uses (SKSE/Plugins/SkyrimNet/external/<id>/manifest.json, with or without a
// Data/ level). If more than one mod holds it (an old copy kept alongside), the one whose manifest
// was written most recently wins. null when none does.
function findModFolderForPlugin(modsFolder, pluginId) {
    let names;
    try {
        names = fs.readdirSync(modsFolder);
    } catch {
        return null;
    }
    let best = null;
    for (const name of names) {
        const modRoot = path.join(modsFolder, name);
        const manifest = vortexUpdate.findManifestPath(modRoot, pluginId);
        if (!manifest) continue;
        let mtime = 0;
        try { mtime = fs.statSync(manifest).mtimeMs; } catch { /* keep 0 */ }
        if (!best || mtime > best.mtime) best = { name, mtime };
    }
    return best ? best.name : null;
}

// Same shape as vortex-update.js's resolveVortexInfoBatch, so the engine can use either:
// { [pluginId]: { version, source: null, nexusModId: null, vortexModId: null, mo2ModFolder } } --
// but ONLY for a plugin whose version was actually found, so a plugin MO2 can't tell us about falls
// back to its own manifest exactly as it does without any mod manager.
function resolveInfoBatch(pluginIds, modsFolder) {
    const out = {};
    if (!modsFolder) return out;
    for (const pluginId of pluginIds) {
        const folder = findModFolderForPlugin(modsFolder, pluginId);
        if (!folder) continue;
        const version = readModVersion(modsFolder, folder);
        if (!version) continue;
        out[pluginId] = { version, source: null, nexusModId: null, vortexModId: null, mo2ModFolder: folder, ...nexusFacts(modsFolder, folder) };
    }
    return out;
}

// How many add-on folders (with a manifest) a mod folder holds under SKSE\Plugins\SkyrimNet\external. A mod that holds several (SkyrimNet's own output
// mod, a bundle) has ONE meta.ini version that says nothing about any single add-on in it.
function addonCountIn(modRoot) {
    let n = 0;
    for (const rel of [['SKSE', 'Plugins', 'SkyrimNet', 'external'], ['Data', 'SKSE', 'Plugins', 'SkyrimNet', 'external']]) {
        let dir;
        try { dir = joinCI(modRoot, ...rel); fs.readdirSync(dir); } catch { continue; }
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'manifest.json'))) n++;
        }
    }
    return n;
}

// The installed version of each add-on, from the add-on's OWN files (2026-10-20). `plugins` carry `.manifest` (read from the winning enabled copy) and
// `.where.mods` (the enabled mods that hold it, highest first). The version is the manifest's, unless the mod that holds ONLY this add-on records a newer
// one (meta.ini / archive name / folder name): a stale value never beats a newer one, whichever side is stale (a renamed folder keeps an old meta.ini;
// some authors never bump the inner manifest). A mod that merely contains other things, or holds several add-ons, contributes nothing.
// Same shape as resolveInfoBatch; an add-on with nothing to add is left out, so it falls back to its manifest exactly as before.
function resolveInfoForPlugins(plugins, modsFolder, compare) {
    const out = {};
    for (const p of plugins) {
        const mod = p.where && p.where.mods && p.where.mods[0];
        if (!mod) continue;
        // Read where the scan FOUND the mod; the global setting is only the fallback (a wrong or multi-folder setting never hides a real mod folder).
        const dir = (p.where.dirs && p.where.dirs.get(mod)) || modsFolder;
        if (!dir) continue;
        if (p.where.winner === null) continue; // the copy that wins in the game is in Overwrite: no mod record speaks for it, its own manifest does
        const root = path.join(dir, mod);
        if (addonCountIn(root) > 1) continue;
        const fromMod = readModVersion(dir, mod);
        if (!fromMod) continue;
        const fromManifest = (p.manifest && p.manifest.version) || null;
        const version = fromManifest && compare(fromManifest, fromMod) !== 'newer' && compare(fromManifest, fromMod) !== 'unknown' ? fromManifest : fromMod;
        out[p.id] = { version, source: null, nexusModId: null, vortexModId: null, mo2ModFolder: mod, ...nexusFacts(dir, mod) };
    }
    return out;
}

module.exports = { isDateAsModId, nexusFacts, isDateStamp, readMetaIni, readModVersion, readModRecord, versionFromArchiveName, findModFolderForPlugin, resolveInfoBatch, resolveInfoForPlugins, addonCountIn };
