'use strict';
// "Import file": a mod the person had to download themselves (a site ModPacer cannot download from, Nexus without Premium). This file only picks the file, reads what its
// name says and copies it into the downloads folder. The install itself is the ordinary one (lib/plugin-updater-engine.js importDownloaded, then updatePlugin).
// The person's own file is only ever read: never moved, never deleted, and nothing in the downloads folder is ever overwritten.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { chooseDownloadFileName } = require('./download-naming');

const ARCHIVE_RE = /\.(zip|7z|rar)$/i;
const TITLE = 'Choose mod file';

// false when this system has no window to pick a file with: the page then shows a box to type the path in.
function canPick() {
    return true;
}

// -> the file the person picked, or null when they cancelled.
function pickFile({ initialDir } = {}) {
    return require('./vortex-sync/win-dialog').pickOpenFileAsync({ title: TITLE, initialDir, filter: 'Mod files (*.zip;*.7z;*.rar)|*.zip;*.7z;*.rar' });
}

// A file the import may read at all: an absolute path to an existing .zip, .7z or .rar.
function isArchiveFile(filePath) {
    try { return typeof filePath === 'string' && path.isAbsolute(filePath) && ARCHIVE_RE.test(filePath) && fs.statSync(filePath).isFile(); } catch { return false; }
}

// Nexus names its downloads "<name>-<mod id>-<version, dashed>-<upload time>". -> { name, modId, version } | null
function nexusName(fileName) {
    const base = String(fileName || '').replace(ARCHIVE_RE, '').replace(/ \(\d+\)$/, '');
    const m = /^(.+?)-(\d{1,7})-((?:v?\d+[a-z]?-)*v?\d+[a-z]?)-(\d{9,11})$/i.exec(base);
    return m ? { name: m[1], modId: Number(m[2]), version: m[3].replace(/^v/i, '').replace(/-/g, '.') } : null;
}

// The version the file's own name gives, or null (the caller then uses the listed latest).
function versionFromName(fileName) {
    const nx = nexusName(fileName);
    if (nx) return nx.version;
    return require('./vortex-update').extractVersionFromFileName(String(fileName || '').replace(ARCHIVE_RE, ''));
}

const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Does this file's name look like it is this mod? A "no" only asks the person; it never refuses. `nexusModId`: the mod's own Nexus number when known.
function looksLikeMod(fileName, row, { nexusModId = null } = {}) {
    const nx = nexusName(fileName);
    if (nx && nexusModId) return nx.modId === Number(nexusModId);
    const bare = squash((nx ? nx.name : String(fileName || '').replace(ARCHIVE_RE, '')).replace(/ \(\d+\)$/, '').replace(/v?\d+(?:\.\d+)+/gi, ' '));
    if (!bare) return false;
    const names = [row.title, row.hubTitle, row.manifestTitle, row.installedAs, String(row.id || '').split('.').slice(1).join('.')]
        .map(squash).flatMap((n) => [n, n.replace(/^skyrimnet/, '')]).filter((n) => n.length > 2);
    return names.some((n) => bare.includes(n) || (bare.length >= 5 && n.includes(bare)));
}

function sha256(file) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
    });
}

function sameFolder(a, b) {
    const real = (p) => { let r = path.resolve(p); try { r = fs.realpathSync.native(r); } catch { /* compared as written */ } return process.platform === 'win32' ? r.toLowerCase() : r; };
    return real(a) === real(b);
}

// The file as it sits in the downloads folder: itself when it is already there; else a copy. A file of the same name with the same bytes is reused (so a download the mod
// manager already knows is not added a second time); a DIFFERENT file of that name is left alone and the copy gets "name (1)". -> { path, fileName, size, copied }
async function intoDownloadFolder(filePath, downloadFolder, { pluginTitle, pluginId, version } = {}) {
    const size = fs.statSync(filePath).size;
    if (sameFolder(path.dirname(filePath), downloadFolder)) return { path: filePath, fileName: path.basename(filePath), size, copied: false };
    const wanted = chooseDownloadFileName(path.basename(filePath), { pluginTitle, pluginId, newVersion: version });
    const ext = path.extname(wanted);
    const stem = wanted.slice(0, wanted.length - ext.length);
    let mine = null;
    for (let n = 0; ; n++) {
        const name = n === 0 ? wanted : `${stem} (${n})${ext}`;
        const dest = path.join(downloadFolder, name);
        if (fs.existsSync(dest)) {
            if (fs.statSync(dest).size !== size) continue;
            mine = mine || await sha256(filePath);
            if (await sha256(dest) === mine) return { path: dest, fileName: name, size, copied: false };
            continue;
        }
        try {
            await fs.promises.copyFile(filePath, dest, fs.constants.COPYFILE_EXCL);
        } catch (e) {
            if (e.code === 'EEXIST') continue;
            try { fs.rmSync(dest, { force: true }); } catch { /* the half copy this call made */ }
            throw e;
        }
        return { path: dest, fileName: name, size, copied: true };
    }
}

module.exports = { ARCHIVE_RE, canPick, pickFile, isArchiveFile, nexusName, versionFromName, looksLikeMod, intoDownloadFolder };
