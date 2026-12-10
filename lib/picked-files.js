'use strict';
// The files the person picked with "Import file". Such a file is theirs: ModPacer never deletes, moves or writes over it, also when it already sits in the
// downloads folder and whatever fails afterwards. Every place that deletes or overwrites a download asks has() first. Kept in state.json, so it holds after a restart.
// Remembered by path only, on purpose: a file that was damaged since it was picked is still the person's.

const fs = require('fs');
const path = require('path');
const downloadState = require('./download-state');

function key(file) {
    let full = path.resolve(file);
    try { full = fs.realpathSync.native(full); } catch { /* compared as written */ }
    return process.platform === 'win32' ? full.toLowerCase() : full;
}

function add(file) {
    const k = key(file);
    const list = downloadState.pickedFiles();
    if (!list.includes(k)) downloadState.setPickedFiles([...list, k]);
}

function has(file) { return !!file && downloadState.pickedFiles().includes(key(file)); }

// ModPacer is about to write a NEW file here (nothing is there now): a note about an earlier file of that name no longer applies.
function forgetIfGone(file) {
    if (fs.existsSync(file)) return;
    const k = key(file);
    const list = downloadState.pickedFiles();
    if (list.includes(k)) downloadState.setPickedFiles(list.filter((x) => x !== k));
}

module.exports = { add, has, forgetIfGone };
