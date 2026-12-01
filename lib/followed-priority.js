'use strict';
// A mod the person follows (a folder, GitHub, LoversLab) can also have a Plugin Hub row for the same mod. The followed one takes priority (director, 2026-11-30): while that is
// provable, the Hub row is held back from the working list, so nothing that reads the list (the page, counts, Update all, downloads, the notification, the headless check, the
// older-versions look) can act on it, and it goes back the moment the proof ends (Stop tracking). Nothing in Vortex or Mod Organizer 2 is read or changed here.
//
// Provably the same, and never anything looser:
//   Vortex           the Hub row's Vortex mod is the one the follow is linked to, or a copy of it by lib/followed-copy.js;
//   Mod Organizer 2  the Hub row is exactly one mod folder, the linked one.
// What was proven is remembered on the followed mod (`sameHub`: the Hub row's id and the mods it was proven with), because the copy installed by an update may not be one the
// Hub recognises: its listing then reads "not installed" and Install would add a second switched-on copy. A follow with no link in the mod manager, or an application, proves nothing.

const followedCopy = require('./followed-copy');
const { compareVersions } = require('./version-compare');

const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// The mod (Vortex mod id, or Mod Organizer 2 folders) a Hub row says it is.
function modsOf(row, mgr, mo2Folders) {
    if (mgr.manager === 'mo2') return mo2Folders.get(row.id) || [];
    return row.vortexModId ? [row.vortexModId] : [];
}
function linkOf(rec, mgr) {
    const link = rec && rec.kind !== 'application' && rec.managerLink;
    return link && mgr && link.manager === mgr.manager && link.key ? link : null;
}
// Is this Hub row provably the followed mod, from what the mod manager says now?
function provenNow(rec, link, row, mgr, mo2Folders) {
    const held = modsOf(row, mgr, mo2Folders);
    if (held.length !== 1) return false;
    const key = held[0];
    if (mgr.manager === 'mo2') return sameName(key, link.key);
    if (key === link.key) return true;
    const mods = (mgr.live && mgr.mods) || null;
    if (!mods || !mods[key]) return false;
    const patterns = followedCopy.patternsOf(rec);
    return followedCopy.sameMod(followedCopy.linkedFacts(link, mods, patterns), followedCopy.factsOfCopy(mods[key], key, patterns));
}
// Was it proven before? Holds while the Hub row names no mod, one it was proven with, or one that cannot be looked at now. A different mod that is there says otherwise.
function remembered(rec, row, mgr, mo2Folders) {
    const was = (rec.sameHub || []).find((m) => m.manager === mgr.manager && m.id === row.id);
    if (!was) return false;
    return modsOf(row, mgr, mo2Folders).every((key) => was.keys.includes(key) || !mgr.live || !(mgr.mods || {})[key]);
}
function claim(rec, row, mgr, mo2Folders) {
    const link = linkOf(rec, mgr);
    if (!link) return false;
    return provenNow(rec, link, row, mgr, mo2Folders) || remembered(rec, row, mgr, mo2Folders);
}
// Writes the proof on the record. -> true when something new was written.
function note(rec, row, mgr, mo2Folders) {
    const list = Array.isArray(rec.sameHub) ? rec.sameHub : [];
    let was = list.find((m) => m.manager === mgr.manager && m.id === row.id);
    const fresh = [rec.managerLink.key, ...modsOf(row, mgr, mo2Folders)].filter((k, i, all) => all.indexOf(k) === i && !(was && was.keys.includes(k)));
    if (was && fresh.length === 0) return false;
    if (!was) { was = { id: row.id, manager: mgr.manager, keys: [] }; rec.sameHub = [...list, was]; }
    was.keys.push(...fresh);
    return true;
}

// The Hub version the followed row would otherwise say nothing about: above what the person has and above what the followed place offers. Never a guess, and not a skipped one.
function hubAhead(hub, mine) {
    const v = hub.latestVersion;
    const known = [mine.installedNowVersion || mine.installedVersion, mine.latestVersion].filter(Boolean);
    if (!v || hub.skipping || known.length === 0) return null;
    return known.every((k) => compareVersions(k, v) === 'newer') ? v : null;
}
// What the followed row keeps of the Hub row: its page on the plugins site, its cover and description, the adult mark. Never `hubId`: installs, visits and exclusions of a
// followed mod are not the Hub's.
function keepOnRow(mine, hub) {
    mine.sameHub = hub ? { hubId: hub.hubId, hasCover: !!hub.hasCover, coverAdult: !!hub.coverAdult, newer: hubAhead(hub, mine) } : null;
    mine.hubUrl = hub ? hub.hubUrl : null;
    mine.nsfw = !!(hub && hub.nsfw && !mine.notInstalled); // (a not-installed adult row is hidden while the adult switch is off; the followed row never is)
}

// Puts back what was held, then holds what is provably followed now. `list` (the page's rows) is changed in place.
// `held`: what the last call held, [{ at, row }]. `leaveAlone(row)`: a Hub row that is not to be moved (the person excluded it, or work on it is unfinished).
// -> { held, taken: [{ hub, rec }], changed: the records that have something new to save }
function apply(list, held, { records, mgr, mo2Folders = new Map(), leaveAlone = () => false }) {
    for (const h of held || []) if (!list.some((r) => r.id === h.row.id)) list.splice(Math.min(h.at, list.length), 0, h.row);
    const out = { held: [], taken: [], changed: [] };
    const mine = new Map(list.filter((r) => r.tracked).map((r) => [r.id, r]));
    const kept = new Map(); // followed row id -> the Hub row it keeps the details of
    for (let at = 0, i = 0; i < list.length; at++) {
        const row = list[i];
        const rec = !row.tracked && !leaveAlone(row) && mgr
            ? records.find((r) => mine.has(r.id) && linkOf(r, mgr) && provenNow(r, r.managerLink, row, mgr, mo2Folders)) || records.find((r) => mine.has(r.id) && claim(r, row, mgr, mo2Folders))
            : null;
        if (!rec) { i++; continue; }
        if (note(rec, row, mgr, mo2Folders) && !out.changed.includes(rec)) out.changed.push(rec);
        if (!kept.has(rec.id)) kept.set(rec.id, row);
        out.held.push({ at, row });
        out.taken.push({ hub: row, rec });
        list.splice(i, 1);
    }
    for (const [id, row] of mine) keepOnRow(row, kept.get(id) || null);
    return out;
}

module.exports = { apply, claim, hubAhead };
