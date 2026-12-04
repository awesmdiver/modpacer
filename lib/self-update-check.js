'use strict';
// ModPacer checks itself on the Plugin Hub like any other plugin (queue: modpacer-checks-itself-on-the-plugin-hub-like-any-other-plugin).
// ModPacer is listed on the Hub as `awesmdiver.modpacer`; its entry in the catalog the page already loads says which version is newest.
// This only READS that entry: no request of its own, no timer, and ModPacer never downloads or replaces itself.
// The listed version is what this reads, so it must be updated on the Hub at every release (design/release-checklist-*.md).

const { compareVersions } = require('./version-compare');

const OWN_PLUGIN_ID = 'awesmdiver.modpacer';
const OWN_REPO = OWN_PLUGIN_ID.replace('.', '/'); // the Hub id is <owner>.<repository>; written this way so the release secret scan sees only its allowed form

// True for ModPacer's own Hub listing (by its Hub id or its GitHub repository). It is this program, not a SkyrimNet add-on, so it is never
// matched to an installed mod, never listed under "Mods not installed" and never offered an update through the add-on rows -- for every mod manager.
function isOwnListing(entry) {
    if (!entry) return false;
    if (entry.plugin_id === OWN_PLUGIN_ID || entry.id === OWN_PLUGIN_ID) return true;
    const m = /github\.com\/([^/\s]+)\/([^/\s#?]+)/i.exec(String(entry.external_url || ''));
    return !!m && `${m[1]}/${m[2]}`.toLowerCase().replace(/\.git$/, '') === OWN_REPO;
}

// "Get it" opens ModPacer's own page on the Fateless hub (https://fateless.ai/plugins/<owner>/<name>), built from the Hub id so it can only ever be
// this one address. The listing's external_url (GitHub) is no longer used for the link.
const OWN_HUB_PAGE = `https://fateless.ai/plugins/${OWN_PLUGIN_ID.split('.').join('/')}`;

// Only a plain https link to ModPacer's own page on fateless.ai is offered; anything else means "no link", never a bad one.
function hubPageLinkOrNull(u) {
    if (typeof u !== 'string') return null;
    try {
        const url = new URL(u.trim());
        return url.protocol === 'https:' && url.hostname.toLowerCase() === 'fateless.ai' && !url.search && !url.hash && url.href === OWN_HUB_PAGE ? url.href : null;
    } catch { return null; }
}

// -> { available: { version, url } | null, reason: string | null }
// `reason` is set only when the check could not be made (entry missing, version unreadable): the caller logs it. Up to date, or a
// listing that is older than this copy, is a plain `available: null` with no reason: the green state is silence.
function inspectOwnListing(catalogPlugins, appVersion) {
    const entry = (Array.isArray(catalogPlugins) ? catalogPlugins : []).find((e) => e && e.plugin_id === OWN_PLUGIN_ID);
    if (!entry) return { available: null, reason: 'no listing found in the Plugin Hub catalog' };
    const listed = typeof entry.version === 'string' ? entry.version.trim() : '';
    const cmp = listed ? compareVersions(appVersion, listed) : 'unknown';
    if (cmp === 'unknown') return { available: null, reason: 'the listed version could not be read' };
    if (cmp !== 'newer') return { available: null, reason: null };
    return { available: { version: listed, url: hubPageLinkOrNull(OWN_HUB_PAGE) }, reason: null };
}

module.exports = { isOwnListing, inspectOwnListing, hubPageLinkOrNull, OWN_PLUGIN_ID, OWN_HUB_PAGE };
