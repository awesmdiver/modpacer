'use strict';
// Which Vortex copy of a followed mod is the one the person is using. A tester installed dev8 to dev11 by hand, each as its own Vortex mod, while ModPacer stayed on the
// dev7 it was linked to: an Update then replaced (removed) the switched-off dev7 and left dev11 on. Pure functions: no files, no Vortex, no network.
//
// Two Vortex mods are copies of one followed mod only when
//   - Vortex shows them under the same name (the way the add pop-up groups copies), OR the followed folder's own file-name pattern reads the very same {name} from both
//     archives (a copy installed by hand is shown under its file name, which carries the build, so the first test can never join two of those); and
//   - when the pattern reads a {name} from both, those names are the same (whatever Vortex shows); and
//   - they are not two flavours: two variants must be builds of one series (dev7, dev11); SE and AE never are. With a variant on one side only, it must be a numbered build.
// Never a looser match than that.

const nameMatch = require('./vortex-name-match');
const folderSource = require('./folder-source');
const { parseSeries, seriesId, compareBuilds, pickBuild } = require('./build-compare');
const { compareVersions } = require('./version-compare');

const lower = (v) => String(v || '').trim().toLowerCase();
const textOf = (v) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, 40);

// The file-name patterns of the mod's folder sources, compiled.
function patternsOf(rec) {
    const out = [];
    for (const s of (rec && rec.sources) || []) if (s && s.type === 'folder') { const c = folderSource.parsePattern(s.pattern); if (c.ok) out.push(c); }
    return out;
}
// What one Vortex mod's archive name reads as with those patterns, or null. The archive Vortex records comes first; a record with none is read from the mod's own id.
function readCopy(mod, key, patterns) {
    const a = (mod && mod.attributes) || {};
    const names = [a.fileName, a.logicalFileName, `${key}.zip`].filter((n) => typeof n === 'string' && n);
    for (const n of names) for (const p of patterns) { const r = folderSource.readName(n, p); if (r.ok) return { ...r, file: folderSource.cleanPiece(n, 150) }; }
    return null;
}
// The facts two copies are compared by.
function factsOfCopy(mod, key, patterns) {
    const read = readCopy(mod, key, patterns);
    const variant = (read && read.variant) || textOf(mod && mod.attributes && mod.attributes.variant);
    return { shown: lower(nameMatch.displayNameOf(mod, key)), name: read && read.name ? lower(read.name) : '', variant: variant || '' };
}
function sameFlavour(a, b) {
    if (a && b) return seriesId(a) === seriesId(b);
    if (a || b) return !!parseSeries(a || b);
    return true;
}
function sameMod(a, b) {
    if (a.name && b.name && a.name !== b.name) return false;
    if (!((a.shown && a.shown === b.shown) || (a.name && a.name === b.name))) return false;
    return sameFlavour(a.variant, b.variant);
}
const usable = (mod) => !!mod && (!mod.state || mod.state === 'installed') && mod.type !== 'collection' && !(mod.attributes && mod.attributes.type === 'collection');
// What is known of the linked copy: read from Vortex while it is there, else what was saved of it (an older saved link: its name and its mod id).
function linkedFacts(link, mods, patterns) {
    const live = mods[link.key];
    if (live) return factsOfCopy(live, link.key, patterns);
    if (link.copy) return link.copy;
    const f = factsOfCopy({ attributes: { variant: link.seenVariant || '' } }, link.key, patterns);
    return { ...f, shown: lower(link.name) };
}
// The other installed Vortex mods that are copies of the one described by `facts`: [mod ids].
function copiesAmong(mods, facts, patterns, skip = new Set()) {
    const out = [];
    for (const [key, mod] of Object.entries(mods || {})) if (!skip.has(key) && usable(mod) && sameMod(facts, factsOfCopy(mod, key, patterns))) out.push(key);
    return out;
}
// The one clearly newest of several switched-on copies (the version, then the build), or null: an order is never invented.
function highest(keys, { mods, versionOf, patterns }) {
    const sides = keys.map((key) => {
        const read = readCopy(mods[key], key, patterns);
        const variant = textOf(mods[key] && mods[key].attributes && mods[key].attributes.variant);
        return { key, version: versionOf(key), build: read ? pickBuild(read) : (variant ? { variant } : null) };
    });
    const beats = (a, b) => { // is a strictly newer than b?
        if (!a.version || !b.version) return false;
        const v = compareVersions(b.version, a.version);
        if (v === 'newer') return true;
        return v === 'same' && !!a.build && !!b.build && compareBuilds(b.build, a.build) === 'newer';
    };
    const best = sides.find((a) => sides.every((b) => a === b || beats(a, b)));
    return best ? best.key : null;
}
// -> { key: the copy to follow, why: 'off' | 'gone' } | { key: null, unsure: true } (several are on and cannot be put in order) | { key: null }
// `enabled`: a Set of the switched-on mod ids. `taken`: ids other followed mods are linked to (never taken over).
function copyInUse(rec, mgr, enabled, taken = new Set()) {
    const link = rec.managerLink;
    const here = !!mgr.mods[link.key];
    if (here && enabled.has(link.key)) return { key: null };
    const patterns = patternsOf(rec);
    const facts = linkedFacts(link, mgr.mods, patterns);
    const on = copiesAmong(mgr.mods, facts, patterns, new Set([link.key, ...taken])).filter((k) => enabled.has(k));
    if (on.length === 0) return { key: null };
    const key = on.length === 1 ? on[0] : highest(on, { mods: mgr.mods, versionOf: mgr.versionOf, patterns });
    return key ? { key, why: here ? 'off' : 'gone' } : { key: null, unsure: true };
}

module.exports = { patternsOf, readCopy, factsOfCopy, linkedFacts, copiesAmong, sameMod, sameFlavour, highest, copyInUse };
