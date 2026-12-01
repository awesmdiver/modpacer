'use strict';
// Which of two builds of the SAME version is newer (a tester's report on 2.0.1-test1: dev7 installed, dev9 and dev10 in the folder, "Up to date").
// A build can be put in order only when both sides carry the same label before a number (dev7, dev9, dev10: compared as numbers, any case), or the same
// {build} / {date} piece against what ModPacer knows it installed. Anything else is 'unknown': an order is never invented.
//
// A "side" is { variant, build, buildLabel, date, version }: what a file name reads as, what ModPacer remembers it installed, or just { variant } from
// Vortex's own Variant field. Pure functions: no files, no network.

// Numbers after these words name a flavour (a runtime, a game edition), not a build: x86 / x64, DX11 / DX12, AE640 / AE1170.
const FLAVOUR_WORDS = new Set(['x', 'dx', 'se', 'ae', 'sse', 'vr', 'le', 'gog']);
const SERIES_RE = /^([A-Za-z](?:[A-Za-z ._-]*[A-Za-z])?)[ ._#-]*(\d{1,9})$/;

const lower = (v) => String(v || '').trim().toLowerCase();
const squash = (v) => lower(v).replace(/[^a-z0-9]/g, '');

// "dev10" -> { label: 'dev', num: 10 }; "release", "SE", "x64" -> null.
function parseSeries(text) {
    const m = SERIES_RE.exec(String(text || '').trim());
    if (!m) return null;
    const label = m[1].toLowerCase().replace(/[^a-z]/g, '');
    return FLAVOUR_WORDS.has(label) ? null : { label, num: Number(m[2]) };
}

// The one name a variant is followed and listed under: every build of one numbered series is the same one; anything else is its own flavour.
function seriesId(variant) {
    const s = parseSeries(variant);
    return s ? `#${s.label}` : lower(variant);
}

// The label and number of a side: its {build} piece (labelled by its variant, else by the pattern's own word before {build}), else a numbered variant.
function keyOf(side) {
    if (side && side.build !== null && side.build !== undefined) return { label: squash(side.variant || side.buildLabel), num: Number(side.build) };
    return side ? parseSeries(side.variant) : null;
}

function byDate(a, b) {
    if (!a || !b) return null;
    return a === b ? 'same' : (a < b ? 'newer' : 'older');
}

// -> 'newer' (`seen` is the higher build) | 'same' | 'older' | 'unknown'. The same order of words as compareVersions(have, seen). Only for two builds of one version.
function compareBuilds(have, seen) {
    if (!have || !seen) return 'unknown';
    const a = keyOf(have), b = keyOf(seen);
    if (a && b) {
        if (a.label !== b.label) return 'unknown';
        if (a.num !== b.num) return a.num < b.num ? 'newer' : 'older';
        return byDate(have.date, seen.date) || 'same';
    }
    if (a || b || lower(have.variant) !== lower(seen.variant)) return 'unknown';
    return byDate(have.date, seen.date) || 'unknown';
}

// The words shown beside the version for a build read from a file name: its variant, its build number ("dev10" when the pattern says dev{build}), else its date.
// A piece that already IS the version (a pattern with no {version}) is not said twice. -> string | null
function buildText(side) {
    if (!side) return null;
    const parts = [];
    if (side.variant) parts.push(String(side.variant));
    if (side.build !== null && side.build !== undefined && String(side.build) !== side.version) {
        const word = side.buildLabel && lower(side.buildLabel) !== 'build' ? side.buildLabel : null;
        parts.push(word && !side.variant ? `${word}${side.build}` : `build ${side.build}`);
    }
    if (side.date && String(side.date).split('-').join('.') !== side.version && (side.build === null || side.build === undefined)) parts.push(String(side.date));
    return parts.length ? parts.join(' ') : null;
}

// What is kept of one build (an observation, a download, an install): only these fields.
function pickBuild(side) {
    if (!side) return null;
    return {
        file: side.file || null, version: side.version || null, variant: side.variant || null,
        build: side.build === null || side.build === undefined ? null : side.build, buildLabel: side.buildLabel || null, date: side.date || null,
    };
}

module.exports = { parseSeries, seriesId, compareBuilds, buildText, pickBuild, FLAVOUR_WORDS };
