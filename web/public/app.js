'use strict';

function $(id) { return document.getElementById(id); }

// The project's public page: the one place its address is written on the page (the ModPacer name at the top opens it through the same open-link action as every other link).
const MODPACER_PAGE_URL = 'https://github.com/awesmdiver/modpacer';

// The one place every call to ModPacer's server goes through. X-ModPacer is what tells the server the call came from this page
// (another website cannot send a custom header without a permission check ModPacer never grants).
function modpacerFetch(url, opts) {
    const o = opts || {};
    return fetch(url, { ...o, headers: { ...(o.headers || {}), 'X-ModPacer': '1' } });
}

async function api(method, url, body) {
    // While an update runs the page's state reads are "quiet": the server answers from what it holds and sends Vortex nothing (no preview or deploy-needed reads between two mods).
    if (url === '/api/state' && (batchRunning || singleUpdating)) url = '/api/state?quiet=1';
    if (url.startsWith('/api/state')) lastStateQuiet = url.includes('quiet=1');
    const res = await modpacerFetch(url, {
        method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); if (data.kind) err.kind = data.kind; if (data.fileName) err.fileName = data.fileName; throw err; }
    return data;
}

// A link from outside text (a Hub listing) is only ever followed when it is a plain web address: never javascript:, data: and the like.
function webUrl(u) {
    return /^https?:\/\//i.test(String(u == null ? '' : u).trim()) ? String(u).trim() : '';
}

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// A small, SAFE Markdown subset for a catalog entry's own changelog text -- real ones seen live
// use headings, bold, and links (e.g. "## 🐛 Fixes", "**NPCs with non-English names**",
// "([#1](https://github.com/.../issues/1))"). Escapes the WHOLE input first, then only ever adds
// tags on top of the already-escaped text -- a raw "<script>" (or anything else) in a catalog
// entry can never come back out as a real tag, and a link's href is only ever kept if it's
// genuinely http(s) (never "javascript:"/"data:" etc.) -- anything else stays as plain escaped
// text instead of becoming a link. Everything not explicitly handled here (tables, images,
// blockquotes, code fences) is deliberately left as plain text, per "strip anything else".
function inlineMarkdown(escapedText) {
    let t = escapedText.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return t;
}
function renderMarkdownSafe(md) {
    if (!md) return '';
    const lines = escapeHtml(md).split(/\r?\n/);
    const out = [];
    let inList = false;
    const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
    for (const line of lines) {
        const heading = /^#{1,6}\s+(.*)$/.exec(line);
        const listItem = /^[-*]\s+(.*)$/.exec(line);
        if (heading) {
            closeList();
            out.push(`<div class="ch-heading">${inlineMarkdown(heading[1])}</div>`);
        } else if (listItem) {
            if (!inList) { out.push('<ul>'); inList = true; }
            out.push(`<li>${inlineMarkdown(listItem[1])}</li>`);
        } else if (line.trim() === '') {
            closeList();
        } else {
            closeList();
            out.push(`<div>${inlineMarkdown(line)}</div>`);
        }
    }
    closeList();
    return out.join('');
}

// --- Tabs ---
document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
        $('main').style.display = tab.dataset.tab === 'main' ? 'block' : 'none';
        $('settings').style.display = tab.dataset.tab === 'settings' ? 'block' : 'none';
        $('help').style.display = tab.dataset.tab === 'help' ? 'block' : 'none';
        if (tab.dataset.tab === 'help') loadHelp();
        // Re-fetch live state every time the Plugins tab is shown (queue:
        // plugins-tab-notice-saved-settings, 2026-09-30) -- a setting changed while looking at
        // Settings (a download folder, the Skyrim folder, Mod Staging Folder, the Nexus key) should
        // never need a Check now just to show up here; switching back is itself the signal to look
        // again. Cheap and idempotent even when nothing changed.
        if (tab.dataset.tab === 'main') refreshState();
        // Settings: read everything again, so a folder setup just saved (or any change made elsewhere) and the Bridge line are never stale.
        if (tab.dataset.tab === 'settings') refreshSettingsFromServer();
    });
});

// --- Help tab (queue: help-tab-pages-instead-of-expand-and-collapse-cards, 2026-11-22) ---
// The guide is release/HELP.md rendered by the server (GET /api/help). The list on the left (four groups) picks ONE page; it shows alone on the right.
// Nothing opens or closes. The tab opens on "The page at a glance" every time unless a link names a page (`#help/<section id>` or openHelpPage(id)). No icons.
const HELP_FIRST_PAGE = 'the-page-at-a-glance';
const HELP_MISSING_TEXT = "The guide isn't here right now. Reinstalling ModPacer brings it back.";
// The groups of the list, in order. A section the list does not name goes into Start here (and tests/test-help-tab.js fails until it is placed on purpose).
const HELP_GROUPS = [ // the section ids (the guide's own headings, lower-cased with dashes)
    { name: 'Start here', ids: ['the-page-at-a-glance', 'adding-a-mod-you-follow-yourself-beta', 'the-browser-helper-only-for-loverslab'] },
    { name: 'Your mods', ids: ['the-menu-skipping-and-excluding', 'disabled-mods', 'empty-placeholder-plugins-dummy-masters', 'newer-versions-on-github-or-nexus', 'requires-x', 'visits-endorsements-and-the-plugins-page'] },
    { name: 'Mod managers', ids: ['vortex-bridge-for-vortex-users', 'installing-and-updating', 'how-to-change-your-mod-manager-in-modpacer', 'adult-nsfw-mods'] },
    { name: 'For mod authors', ids: ['for-mod-authors'] },
    { name: 'Privacy and trouble', ids: ['privacy', 'fixing-a-stuck-update', 'stuck'] },
];
function helpGroupOf(id) {
    const g = HELP_GROUPS.find((x) => x.ids.includes(id));
    return g ? g.name : HELP_GROUPS[0].name;
}
let helpLoaded = false;
let helpWantedPage = null; // a page a link asked for before the guide was drawn
function reducedMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
async function loadHelp() {
    if (helpLoaded) { showHelpPage(helpWantedPage || HELP_FIRST_PAGE); helpWantedPage = null; return; }
    let data;
    try { data = await api('GET', '/api/help'); } catch { data = { ok: false }; }
    const box = $('helpBody');
    if (!data || !data.ok) { box.innerHTML = `<p class="muted" id="helpMissing">${escapeHtml(HELP_MISSING_TEXT)}</p>`; return; }
    helpLoaded = true;
    const withGroup = data.sections.map((s) => ({ ...s, group: helpGroupOf(s.id) }));
    const toc = HELP_GROUPS.map((g) => {
        const items = withGroup.filter((s) => s.group === g.name);
        if (!items.length) return '';
        return `<div class="help-group">${escapeHtml(g.name)}</div>` + items.map((s) => `<a href="#help/${escapeHtml(s.id)}" data-action="help-goto" data-help-id="${escapeHtml(s.id)}">${escapeHtml(s.title)}</a>`).join('');
    }).join('');
    const pages = withGroup.map((s) => `<section class="help-sec help-page${s.id === 'for-mod-authors' ? ' help-authors' : ''}" id="help-${escapeHtml(s.id)}" data-help-sec="${escapeHtml(s.id)}" hidden><div class="help-eyebrow">${escapeHtml(s.group)}</div><h2 class="help-sec-h">${escapeHtml(s.title)}${s.parts ? `<span class="help-count">${s.parts} parts</span>` : ''}</h2><div class="help-body">${s.html}</div></section>`).join('');
    box.innerHTML = `<h1>Help</h1><div class="help-lead">${data.lead}</div><div class="help-layout"><nav class="help-toc" aria-label="Contents">${toc}</nav><div class="help-main">${pages}</div></div>`;
    showHelpPage(helpWantedPage || HELP_FIRST_PAGE);
    helpWantedPage = null;
}
// Shows one page and hides the rest; an unknown id shows the first page.
function showHelpPage(id) {
    const pages = [...document.querySelectorAll('.help-page')];
    if (!pages.length) return;
    const on = pages.find((p) => p.dataset.helpSec === id) || pages.find((p) => p.dataset.helpSec === HELP_FIRST_PAGE) || pages[0];
    pages.forEach((p) => { p.hidden = p !== on; });
    document.querySelectorAll('.help-toc a').forEach((a) => { const isOn = a.dataset.helpId === on.dataset.helpSec; a.classList.toggle('on', isOn); if (isOn) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    document.documentElement.scrollTop = 0;
}
// Opens the Help tab on one page (a link in ModPacer that points into Help goes here).
function openHelpPage(id) {
    helpWantedPage = id;
    const tab = document.querySelector('.tab[data-tab="help"]');
    if (tab) tab.click();
}
window.openHelpPage = openHelpPage;
function helpPageFromHash() {
    const m = /^#help\/([a-z0-9-]+)$/i.exec(window.location.hash || '');
    return m ? m[1].toLowerCase() : null;
}
window.addEventListener('hashchange', () => { const id = helpPageFromHash(); if (id) openHelpPage(id); });
if (helpPageFromHash()) openHelpPage(helpPageFromHash()); // the address form: opened straight on that page
document.addEventListener('click', (e) => {
    const el = e.target.closest ? e.target.closest('[data-action="help-goto"]') : null;
    if (!el) return;
    e.preventDefault();
    showHelpPage(el.dataset.helpId);
});

// --- Plugins tab ---
let pollTimer = null;
let pollEvery = 0; // the timer's interval in ms; 0 = no timer
let autoCheckPending = true; // the page was just opened: a check starts by itself, so never show the empty "Not checked yet" card first
let listShownOnce = false; // the list card has appeared: from then on a check never hides it again (renderPlugins)
let vortexStartingByPlayer = false; // true while the Start Vortex popup is waiting (see startVortexUi)
let lastRenderedState = null;
// "Update all" batch (queue: fix-update-all, 2026-10-01): which row is being updated right now, whether a batch is
// running (locks every Update / Update all button), and whether it stopped because Vortex stopped answering.
let updatingId = null;
let batchRunning = false;
// Real steps of the updates running right now, from the server (state.updateProgress: { [id]: { label, waiting, blockedBy } }), and the
// rows of an Update all still waiting their turn.
let liveProgress = {};
let batchWaiting = new Set();
// A release with several files that could each be the mod (row.releaseChoice): which rows have the list open, which file is chosen, which have "Remember my choice" ticked.
// Nothing is chosen or ticked until the person does it. Kept here (not in the row) because the rows are drawn again on every poll.
const pickOpen = new Set(), pickChosen = new Map(), pickRemember = new Set(), gettingExtra = new Set();
// Rows whose "What's new" the player opened with Show more. Kept here for the same reason: an updating row is drawn again every poll and
// used to snap shut about a second after it was opened (director, 2026-12-01). Lasts for the session; a page reload forgets it.
const changesOpen = new Set();
// The "What's new" block of a row: long text starts collapsed with Show more, unless the player opened it.
function whatsNewHtml(row) {
    const rendered = renderMarkdownSafe(row.changelog);
    const isLong = row.changelog.length > 220 || (row.changelog.match(/\r?\n/g) || []).length > 2;
    const collapseId = `changes-${row.id}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const open = isLong && changesOpen.has(String(row.id));
    return `<div class="changes">
            <b>What's new:</b>
            <div class="${isLong && !open ? 'ch-body ch-collapsed' : 'ch-body'}" id="${collapseId}">${rendered}</div>
            ${isLong ? `<a href="#" class="ch-toggle" data-action="toggle-changes" data-target="${collapseId}" data-id="${escapeHtml(row.id)}">${open ? 'Show less' : 'Show more'}</a>` : ''}
        </div>`;
}
function fileSizeText(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} ${n === 1 ? 'byte' : 'bytes'}`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
// "Choose file" and the list under the row. -> { action, below }
function pickRowParts(row) {
    const id = escapeHtml(row.id);
    const open = pickOpen.has(row.id);
    const chosen = pickChosen.get(row.id);
    const files = row.releaseChoice.files || [];
    const waiting = batchRunning ? '<div class="muted" style="font-size:0.75rem;text-align:right">Waiting for you</div>' : '';
    const howMany = `<div class="muted" style="font-size:0.75rem;text-align:right">${row.releaseChoice.count || files.length} files available</div>`;   // under the button, where the eye already is
    if (!open) return { action: `<button data-action="choose-file" data-id="${id}"${batchRunning ? ' disabled' : ''}>Choose file</button>${howMany}${waiting}`, below: '' };
    const opts = files.map((f) => `<label class="pick-opt"><input type="radio" name="pick-${id}" value="${escapeHtml(f.name)}" data-pick-file="${id}"${chosen === f.name ? ' checked' : ''}><span class="fn">${escapeHtml(f.name)}</span><span class="sz">${escapeHtml(fileSizeText(f.size))}</span></label>`).join('');
    return {
        action: `<button class="primary" data-action="update-chosen" data-id="${id}"${chosen && !batchRunning ? '' : ' disabled'}>${row.notInstalled ? 'Install' : 'Update'}</button>${howMany}${waiting}`,
        below: `<div class="picker">${opts}<label class="pick-remember"><input type="checkbox" data-pick-remember="${id}"${pickRemember.has(row.id) ? ' checked' : ''}><span>Remember my choice</span></label></div>`,
    };
}
// "Import file" (Vortex): a mod the person had to download themselves. The server opens the file window; with none (some desktops) the path is typed under the row.
const importBusy = new Set(); // the file window is open, or the picked file is being copied in
const importTyping = new Map(); // mod id -> the path typed so far
const NEXUS_IMPORT_LINE = 'Download from Nexus, then press <b>Import file</b>.<br>Have Nexus Premium? Add your API key in <b>Settings</b> for automatic downloads.';
function importButton(row) {
    const work = updateWorkHtml(row);
    if (work) return work;
    const off = downloadFolderMissing || batchRunning || importBusy.has(row.id);
    const title = downloadFolderMissing ? ' title="Pick a download folder in Settings first"' : '';
    return `<button class="primary" data-action="import-file" data-id="${escapeHtml(row.id)}"${off ? ' disabled' : ''}${title}>Import file</button>`;
}
function importPathLine(row) {
    if (!importTyping.has(row.id)) return '';
    const id = escapeHtml(row.id);
    return `<div class="ni-same" style="grid-column:1 / -1"><span class="ni-same-q">Full file path:</span><span class="ni-same-btns"><input type="text" class="import-path" data-id="${id}" value="${escapeHtml(importTyping.get(row.id))}" size="40" spellcheck="false" aria-label="File path"><button class="primary" data-action="import-typed" data-id="${id}">Import file</button><button class="btn-muted" data-action="import-cancel" data-id="${id}">Cancel</button></span></div>`;
}
document.addEventListener('input', (e) => {
    const t = e.target;
    if (t && t.classList && t.classList.contains('import-path')) importTyping.set(t.dataset.id, t.value);
});
function askImportAnyway(title) {
    const text = `This file doesn't look like ${title}.`;
    return new Promise((resolve) => {
        const overlay = $('importAskOverlay');
        const p = $('importAskText');
        p.textContent = text; p.title = text; // clamped to three lines: the full text is the tooltip
        overlay.style.display = 'flex';
        const done = (v) => {
            overlay.style.display = 'none';
            document.removeEventListener('keydown', onKey, true);
            overlay.onclick = $('importAskCancelBtn').onclick = $('importAskOkBtn').onclick = null;
            resolve(v);
        };
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
        document.addEventListener('keydown', onKey, true);
        overlay.onclick = (e) => { if (e.target === overlay) done(false); };
        $('importAskCancelBtn').onclick = () => done(false);
        $('importAskOkBtn').onclick = () => done(true);
        $('importAskCancelBtn').focus();
    });
}
// Picks the file, then goes the way a download that just finished goes: the switched-off question, the confirm card or the FOMOD screen (a mod new to Vortex installs at once).
async function importFileClick(id, body = {}) {
    if (importBusy.has(id)) return;
    importBusy.add(id);
    if (lastRenderedState) renderPlugins(lastRenderedState);
    const url = `/api/plugins/${encodeURIComponent(id)}/import-file`;
    const before = ((lastRenderedState && lastRenderedState.rows) || []).find((r) => r.id === id);
    const isNew = !!(before && before.notInstalled);
    let reply = null;
    try {
        reply = await api('POST', url, body);
        if (reply && reply.reason === 'confirm') {
            const yes = await askImportAnyway((reply.row && reply.row.title) || id);
            reply = await api('POST', url, yes ? { anyway: true } : { cancel: true });
        }
    } catch { reply = null; } finally { importBusy.delete(id); }
    if (reply && reply.reason === 'no_chooser') importTyping.set(id, '');
    else if (reply && reply.ok) importTyping.delete(id);
    await refreshState();
    if (!reply || !reply.ok) return; // cancelled, or the row says why
    dropLeftover();
    let row = reply.row;
    for (let i = 0; i < 2 && row && row.status === 'downloaded' && !row.updatePreview; i++) { // "can Update" may need a moment with Vortex
        const st = await api('GET', '/api/state');
        row = ((st && st.rows) || []).find((x) => x.id === id) || row;
    }
    await refreshState();
    if (!row || row.status !== 'downloaded' || !row.updatePreview) return; // the row says why, with its button
    if (row.isFomod) {
        let gate = 'cancel';
        markWorking([id]);
        try { gate = await disabledGate([id]); } finally { workingDone([id], { render: gate === 'cancel' }); }
        if (gate !== 'cancel') await pickOptionsClick(id);
    } else if (isNew) await runSingleUpdate(id);
    else await startUpdate(id);
}
// The quiet line for a release's extra file(s).
function extrasHtml(row) {
    if (!Array.isArray(row.releaseExtras) || row.releaseExtras.length === 0) return '';
    if (row.status === 'updated' || row.status === 'deployed' || row.isProgram) return '';
    return row.releaseExtras.map((e) => `<div class="extra-line"><span>Also available:</span><span class="fn">${escapeHtml(e.name)}</span><span class="sz">${escapeHtml(fileSizeText(e.size))}</span><button data-action="get-extra" data-id="${escapeHtml(row.id)}" data-name="${escapeHtml(e.name)}"${gettingExtra.has(row.id + '|' + e.name) || batchRunning ? ' disabled' : ''}>Get</button></div>`).join('');
}
// Update all runs in two passes: every mod is installed first (its old copy stays), then "Removing old mods" removes them together and carries the rules.
// batchDeferred = the mods installed so far whose old copy waits (their rows keep saying Updating...); removingOldMods = the second pass is running.
let batchDeferred = new Set();
let removingOldMods = false;
let waitingForVortex = false; // an Update all is waiting for a busy Vortex to answer (between two installs)
// What the last Update all left in Vortex, for the one amber line under the summary: { installed, silent } (silent = Vortex was not answering). Shown only while old copies are still there.
let batchLeftNote = null;
let vortexLostNotice = false;
let deployBusy = false; // the Deploy popup is open (hides the summary-line Deploy button meanwhile)
// How the last deploy ended when it needs saying on the page itself: 'still_needed' | 'not_confirmed' | null (cleared when a deploy starts).
let deployNotice = null;
const DEPLOY_STILL_NEEDED_TEXT = 'Vortex says it still needs to deploy. Open Vortex and press Deploy there.';
// The note after a good deploy: the usual reminder, or (when ModPacer switched every one of the new plugins on itself) a calmer one.
// A finished deploy says one warm line; the plugin reminder (#deployDoneNote) shows ONLY when something may need the person.
const DEPLOY_DONE_TEXT = 'Deployment is complete. Enjoy the game.';
const DEPLOY_NOT_CONFIRMED_TEXT = "Vortex didn't confirm the deploy, so it isn't marked as deployed. Press Retry to try again.";
const DEPLOY_FAILED_TEXT = 'Vortex could not complete the deployment. You can try again from here, or open Vortex and click Deploy Mods directly.';
// Update all follows along and finishes with a Deploy banner (queue: update-all-follows-along-and-deploys-at-the-end, 2026-10-04;
// the rules live in update-follow.js). followBatch: scroll to the mod being updated until the player scrolls away themselves.
let followBatch = false;
// The helper stopped answering mid-update (queue: helper-not-answering-says-retry-and-finishes-the-update, 2026-10-04):
// leftover = { ids } (the mod that was in flight first, then the rest, in order); retryStage = idle | busy | still;
// pickingUp = how many are left while the page carries on after a successful Retry (0 = not picking up).
let leftover = null;
let retryStage = 'idle';
let pickingUp = 0;
let singleUpdating = false; // one mod's own Update is in flight (Deploy isn't offered meanwhile either)
let cleaningOldDownloads = false; // the page is waiting on the old-download check (POST /api/cleanup-old-downloads)
let batchOutcome = null; // { attempted, updated } of the Update all that just finished; drives the banner
let deployBannerDismissed = false; // "Not yet" was pressed: the plain "Updated, not deployed yet" line shows instead
// Set once per renderPlugins() call, read by renderRow() -- avoids threading a second argument
// through the existing rows.map(renderRow) call (queue: fill-staging-folder-keep-changelogs,
// 2026-09-30).
let downloadFolderMissing = false;

// The top-right ↗ icon (queue: plugin-rows-revision-3-dates-icons-legend, 2026-10-01) -- replaces
// the old inline "GitHub release ↗"/"Nexus page ↗" text link, repeated on every single row.
// `role="img"` + `aria-label` so a screen reader gets "Mod page", not a bare glyph.
// A click through to the mod's own page counts as a visit on the plugins page (the arrow, Open on Nexus). Only rows the Hub knows carry the id.
function visitAttr(row) { return row.hubId ? ` data-visit-id="${escapeHtml(row.id)}"` : ''; }
// "<n> visits · <m> endorsed" under a row's title block, from the catalog's own counts. Nothing at all for a mod without counts.
function formatCount(n) { return Number(n).toLocaleString('en-US'); }
function countsLine(row) {
    const s = row.stats;
    if (!s) return '';
    const when = lastRenderedState && lastRenderedState.statsAsOf ? new Date(lastRenderedState.statsAsOf) : null;
    const title = when && !Number.isNaN(when.getTime()) ? ` title="Counts as of ${escapeHtml(when.toLocaleString())}"` : '';
    return `<div class="counts"${title}>${formatCount(s.downloads)} ${plural(s.downloads, 'visit', 'visits')} &middot; ${formatCount(s.endorsements)} endorsed</div>`;
}
function releaseIcon(row) {
    if (!webUrl(row.externalUrl)) return '';
    // On a row whose Hub link is out of date the icon is the way to the download, and its hover says so.
    const label = row.linkOutOfDate ? linkOutOfDateWords(row).hover : (row.isApplication ? 'Release page' : 'Mod page');
    return `<a href="${escapeHtml(webUrl(row.externalUrl))}"${visitAttr(row)} target="_blank" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" role="img">&#8599;</a>`;
}
// The words for a row whose Hub link points at an older release than the version the Hub lists (final wording by Gemini,
// design/gemini-link-out-of-date-line.md). The short line shows on a narrow window (style.css: .link-ood).
function linkOutOfDateWords(row) {
    const n = row.linkOutOfDate.newVersion;
    const o = row.linkOutOfDate.oldVersion;
    let where = 'Vortex or MO2';
    return {
        long: `The Hub lists ${n}, but its link only has ${o}. Use the mod page to download the update and install it manually in ${where}.`,
        short: `The Hub lists ${n} but links to ${o}. Use the mod page to download the update and install manually in ${where}.`,
        hover: `Open the mod page to download version ${n} manually.`,
    };
}
// A mod followed from a folder on this PC: its build is already here, so no word on its row says "download", and one press copies it and goes on to the update.
function isFolderMod(row) { return row.urlKind === 'folder' && !row.isApplication; }
// A folder mod with a build to install: Update (or Update all) copies it first.
function folderReady(r) { return isFolderMod(r) && r.status === 'update_available' && !r.notInstalled && !r.noDownload && !r.isProgram && currentManager !== 'mo2'; }
// The green ⬇ -- shows only once the archive is genuinely on disk (status downloaded), never for
// "downloading" or "updated". This is what replaces the old "Downloaded" status's own meaning.
function downloadedIcon(row) {
    if (row.status !== 'downloaded' || isFolderMod(row)) return ''; // a folder mod has nothing to download
    return `<span class="done" title="Downloaded" aria-label="Downloaded" role="img">&#11015;</span>`;
}
// The small "sliders" icon on a FOMOD mod's row: Update opens the options screen first. Same rule as the row's button.
const FOMOD_ICON_TEXT = 'Opens the FOMOD options screen first';
function showsFomodIcon(row) {
    return row.status === 'downloaded' && !!(row.fomodMismatch || (row.isFomod && row.updatePreview));
}
function fomodIcon(row) {
    if (!showsFomodIcon(row)) return '';
    return `<span class="fomod" tabindex="0" title="${FOMOD_ICON_TEXT}" aria-label="${FOMOD_ICON_TEXT}" role="img">${FOMOD_SVG}</span>`;
}
const FOMOD_SVG = '<svg viewBox="0 0 16 16" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2 4.5h12M2 11.5h12"/><circle cx="5.5" cy="4.5" r="1.7" fill="var(--bg, #000)"/><circle cx="10.5" cy="11.5" r="1.7" fill="var(--bg, #000)"/></svg>';
// The second small icon next to the Mod page arrow: the mod's own page on the plugins site. The fateless.ai icon (the cyan rune on a dark rounded
// square, used with Min's permission, 2026-10-04): a brand mark, so it keeps its own colours (web/public/fateless-icon.svg, drawn as plain paths).
const HUB_ICON_TEXT = 'See this mod on the plugins page';
const HUB_SVG = '<img src="fateless-icon.svg" width="16" height="16" alt="" aria-hidden="true">';
function hubIcon(row) {
    if (!row.hubUrl) return '';
    return `<a class="hub-ico" href="${escapeHtml(row.hubUrl)}" target="_blank" rel="noopener" title="${HUB_ICON_TEXT}" aria-label="${HUB_ICON_TEXT}" role="img">${HUB_SVG}</a>`;
}
// A row status: a small coloured dot and a word, no border (kind: ok = green, info = blue, warn = amber, off = grey).
const LEFT_HUB_HOVER = "This mod is no longer in SkyrimNet's Plugin Hub list, so ModPacer cannot check it for updates. It is still installed.";
// One link line under the status or button when GitHub's newest full release is newer than the Hub's and the installed one (row.githubCurrent, from the server). Nothing otherwise.
function githubCurrentHtml(row) {
    const g = row && row.githubCurrent;
    if (row && row.currentWinner === 'nexus') return ''; // both are ahead and Nexus is the higher one: its line is the one line
    if (g && row.willInstallVersion === g.version) return ''; // the Update row already says this number (it installs it): never a second line for the same version
    if (!g || !g.version || !/^https:\/\/github\.com\//i.test(String(g.url || ''))) return '';
    return `<a class="gh-current" href="${escapeHtml(g.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`Open version ${g.version} on GitHub`)}" data-gh-current>${escapeHtml(`Current GitHub version: ${g.version}`)}</a>`;
}
// The same one link line for Nexus (row.nexusCurrent, from the server, only with the person's saved key): "Current Nexus version: 1.9.3", opening the mod's Files tab. The link is
// only ever drawn when it is the fixed Nexus address of a skyrimspecialedition mod; the version is escaped.
function nexusCurrentHtml(row) {
    const n = row && row.nexusCurrent;
    if (!n || !n.version || row.currentWinner === 'github' || !/^https:\/\/www\.nexusmods\.com\/skyrimspecialedition\/mods\/\d+\?tab=files$/.test(String(n.url || ''))) return '';
    return `<a class="gh-current" href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`Open version ${n.version} on Nexus`)}" data-nexus-current>${escapeHtml(`Current Nexus version: ${n.version}`)}</a>`;
}
function statHtml(kind, text, attrs = '') {
    return `<span class="st"${attrs}><span class="sdot ${kind}"></span>${text}</span>`;
}
// A small amber-outlined tag after the title of an adult (NSFW) listing, wherever it shows.
function nsfwPill(row) {
    return row.nsfw ? '<span class="nsfw-pill" title="Adult content">NSFW</span>' : '';
}
function rowIconsHtml(row) {
    const icons = [fomodIcon(row), releaseIcon(row), hubIcon(row), downloadedIcon(row), rowMoreButton(row)].filter(Boolean).join('');
    return icons ? `<div class="icons">${icons}</div>` : '';
}

// ---- The "..." menu on every row (2026-11-19): Skip this update (a row with an update) and Exclude this mod (every row). None on a row that is already excluded or skipped.
// One menu at a time, opened by a click, closed by a click elsewhere or Escape; the arrow keys move between its items.
// A small muted line under the title when the mod the person has is named differently from the Hub's name for it (row.installedAs, set only for a match made across spellings).
function installedAsLine(row) {
    return row && row.installedAs ? `<div class="muted">Installed as ${escapeHtml(row.installedAs)}</div>` : '';
}
// ---- ModPacer 2.0, part 1: a mod the person added with the + button (row.tracked). Its three honest states: read (an ordinary row), "Version needs confirmation" and "Can't read
// the page" (a warning line, an Open page button and, for the first, I checked it; never an Update button). A short second line says when GitHub could not be read just now.
const capitalWord = (t) => String(t).charAt(0).toUpperCase() + String(t).slice(1);
// The small word after the author: "from GitHub" for one source; for several, which one the row follows (and the pin), with what the others have: "Following the folder (newest) · GitHub has 1.4.0".
function trackedMeta(row) {
    const t = row.tracked;
    if (!t) return null;
    // a newer version only the Plugin Hub lists (its own row is not shown beside this one)
    const hub = row.sameHub && row.sameHub.newer ? [`Plugin Hub has ${escapeHtml(row.sameHub.newer)}`] : [];
    if (!t.follow) return ['from ' + escapeHtml(t.from)].concat(hub).join(' &middot; ');
    const others = (t.others || []).map((o) => `${escapeHtml(capitalWord(o.label))} has ${escapeHtml(o.version)}`);
    return [escapeHtml(t.follow)].concat(others, hub).join(' &middot; ');
}
// An application (a program that is only tracked): calm, never the mod Download behaviour. A new version: Download (asks where to save) when the release carries an installer or
// an archive that works here, else Open release page; and "I've updated it". A followed folder: Open folder.
function appAction(row) {
    const t = row.tracked, id = escapeHtml(row.id);
    // "I've updated it" lives in the "..." menu; it is a button on the row only when the row has no other button (then it is the one way forward).
    const updated = (main) => main ? '' : `<button data-action="app-updated" data-id="${id}">I've updated it</button>`;
    const page = webUrl(row.externalUrl) ? `<button data-action="open-link" data-url="${escapeHtml(webUrl(row.externalUrl))}">Open release page</button>` : '';
    if (row.status === 'downloaded') { const b = row.appSaved ? `<button data-action="tracked-open-saved" data-id="${id}">Open folder</button>` : ''; return statHtml('ok', 'Downloaded') + b + updated(b); }
    if (row.status === 'update_available') {
        if (t.kind === 'folder') return `<button data-action="tracked-open-folder" data-id="${id}" data-source="${escapeHtml(t.sourceId || '')}">Open folder</button>`;
        if ((t.appFiles || []).length > 0) return `<button class="primary" data-action="app-download" data-id="${id}">Download</button>`;
        return `${page}${updated(page)}`;
    }
    return statHtml('ok', 'Up to date');
}
const APP_NONE_LINE = 'This release has no installer or archive. Open the release page to get it.';
function trackedHeld(row) { return !!(row.tracked && (row.tracked.state === 'confirm' || row.tracked.state === 'cannot' || row.tracked.state === 'ask')); }
function trackedHeldAction(row) {
    const t = row.tracked, id = escapeHtml(row.id);
    if (t.state === 'ask') { // two places that cannot be compared: one button for each, asked once and remembered
        return statHtml('warn', escapeHtml(t.word || '')) + (t.ask ? t.ask.sources : []).map((s) => `<button data-action="tracked-choose-source" data-id="${id}" data-source="${escapeHtml(s.id)}">Follow ${escapeHtml(s.label)}</button>`).join('');
    }
    const open = t.kind === 'folder'
        ? `<button data-action="tracked-open-folder" data-id="${id}" data-source="${escapeHtml(t.sourceId || '')}">Open folder</button>` // a followed folder: the file manager, never a web page
        : (webUrl(t.openUrl) ? `<button data-action="open-link" data-url="${escapeHtml(webUrl(t.openUrl))}">Open page</button>` : '');
    // "Accept this version" lives in the "..." menu; it is a button here only when there is no page to open (then it is the one way forward).
    const checked = t.state === 'confirm' && !open ? `<button class="btn-muted" data-action="tracked-checked" data-id="${id}">Accept this version</button>` : '';
    return statHtml('warn', escapeHtml(t.word || '')) + open + checked;
}
// "Check now" is bold in the two approved lines that tell a person to click it (the text is escaped first).
function boldCheckNow(html) {
    return html.replace(/(Leave one on, then click |Copying stopped twice\. Click )Check now/, '$1<b>Check now</b>');
}
function trackedLine(row) {
    const t = row.tracked;
    if (!t) return '';
    const lines = [];
    if (t.line) lines.push(t.line);
    if (t.temp) lines.push(t.temp);
    for (const n of (t.notes || [])) lines.push(n); // a place that was left out, and why
    const dates = t.also && t.also.dates && t.also.dates.length ? `<div class="muted">${escapeHtml(t.also.dates.slice(0, 3).join(' \u00b7 '))}</div>` : ''; // a LoversLab page's own dates: extra text, never what decides an update
    return lines.map((l) => `<div class="req-warn">&#9888;&#65039; ${boldCheckNow(escapeHtml(l))}</div>`).join('') + dates;
}
function rowMoreButton(row) {
    if (!row.inExcluded && (row.unverifiedExcluded || row.dummyMaster)) return ''; // a row in the Excluded section has its own menu (Include again); a skipped row's menu holds Stop skipping
    return `<button type="button" class="row-more" data-action="row-menu" data-id="${escapeHtml(row.id)}" title="Mod options" aria-label="Mod options" aria-haspopup="menu" aria-expanded="false">&#8943;</button>`;
}
let rowMenuEl = null, rowMenuBtn = null;
function closeRowMenu(refocus) {
    if (rowMenuBtn) { rowMenuBtn.setAttribute('aria-expanded', 'false'); rowMenuBtn.classList.remove('open'); if (refocus) rowMenuBtn.focus(); }
    if (rowMenuEl) rowMenuEl.remove();
    rowMenuEl = null; rowMenuBtn = null;
}
// The secondary actions that used to sit on a row as small buttons or text links (2026-11-22): each is a menu item with its old label, in front of the older items.
// A row keeps one of them as a button only when it is the row's one way forward (see appAction, trackedHeldAction, renderRow, notInstalledAction).
function rowMoreItems(row, item) {
    let html = '';
    const plain = !row.tracked && !trackedHeld(row) && !row.isApplication && !row.vortexWaiting && !row.oldCopyLeft && !row.skipping;
    if (row.skipping) return item('stop-skipping', 'Stop skipping', '');
    if (row.isProgram && !row.isApplication && !row.tracked) {
        if (row.notInstalled) { if (!row.unverifiedExcluded && !row.dummyMaster && !trackedHeld(row) && programButton(row)) html += item('have-open', 'I have this', ''); }
        else if (row.iHaveThis) {
            if ((row.status === 'update_available' || row.status === 'needs_you') && programButton(row)) html += item('have-updated', 'I updated it', '');
            html += item('have-undo', "I don't have this", '');
        }
    }
    if (plain && !row.isProgram && !row.notInstalled) {
        if (row.status === 'unknown_version' && row.installedVersionUnknown && row.vortexModId && row.latestVersion && !row.vortexInfoFromCache) {
            const it = item('set-known-version', `It's ${escapeHtml(row.latestVersion)}`, '');
            html += batchRunning ? it.replace('<button ', '<button disabled ') : it;
        }
        if (row.status === 'up_to_date' && row.versionSetByPlayer && row.vortexModId && !row.vortexInfoFromCache) html += item('update-anyway', 'Update anyway', '');
    }
    if (row.hasSavedChoice && !row.releaseChoice && !row.isProgram && row.status !== 'updated' && row.status !== 'deployed' && !updateWorkHtml(row)) html += item('forget-file-choice', 'Change file', '');
    return html;
}
function openRowMenu(btn) {
    const same = rowMenuBtn === btn;
    closeRowMenu(false);
    if (same) return;
    const inExcluded = !!(btn.closest && btn.closest('.sec[data-section="excluded"]'));
    const row = inExcluded ? { id: btn.dataset.id } : ((lastRenderedState && lastRenderedState.rows) || []).find((r) => r.id === btn.dataset.id);
    if (!row) return;
    const version = row.willInstallVersion || row.latestVersion;
    const canSkip = !row.notInstalled && version && ['update_available', 'needs_you', 'downloaded'].includes(row.status);
    const item = (action, title, small) => `<button type="button" role="menuitem" class="row-menu-item" data-action="${action}" data-id="${escapeHtml(row.id)}">${title}${small ? `<small>${small}</small>` : ''}</button>`;
    const menu = document.createElement('div');
    menu.className = 'row-menu'; menu.setAttribute('role', 'menu');
    if (row.tracked) { // a mod added with the + button: its own three actions (the Hub's Skip and Exclude do not apply)
        const srcs = row.tracked.sources || [];
        const forSource = (action, title, small, sid) => item(action, title, small).replace('<button ', `<button data-source="${escapeHtml(sid)}" `);
        const multi = srcs.length > 1;
        let html = '';
        if (multi) { // which place to follow: pin one (exactly that one, never a quiet switch to another), or go back to the newest
            for (const s of srcs) if (!s.pinned) html += forSource('menu-use-source', `Use ${escapeHtml(s.label)}`, 'Follow only this place.', s.id);
            if (srcs.some((s) => s.pinned)) html += item('menu-unpin', 'Unpin', 'Go back to following the newest.');
        }
        const hasGithub = srcs.length ? srcs.some((s) => s.type === 'github') : row.tracked.kind !== 'folder' && row.tracked.kind !== 'loverslab';
        const hasPage = srcs.some((s) => s.type === 'loverslab');
        const hasFolder = srcs.length ? srcs.some((s) => s.type === 'folder') : row.tracked.kind === 'folder';
        if (hasGithub || hasPage) html += item('menu-update-link', 'Update the link', hasPage && !hasGithub ? 'Choose a different LoversLab page.' : 'Choose a different GitHub page.');
        if (hasFolder) html += item('menu-choose-folder', 'Choose another folder', 'Look in a different folder for the same builds.');
        if (srcs.length < 2) html += item('menu-add-source', 'Add another source', 'Another place to look for the same mod.');
        if (multi) for (const s of srcs) html += forSource('menu-remove-source', `Remove ${escapeHtml(s.label)}`, 'Stop looking there. The other place stays.', s.id);
        const checkedItem = row.tracked.state === 'confirm' ? item('menu-i-checked', 'Accept this version', 'You have looked at it yourself.') : item('menu-i-checked', 'Update version', "I've updated to the new version.");
        const appItems = row.tracked.app ? item('menu-app-updated', "I've updated it", 'You installed the new version yourself.') + (row.tracked.state === 'confirm' ? checkedItem : '') : checkedItem;
        menu.innerHTML = rowMoreItems(row, item) + html + appItems + item('menu-stop-tracking', 'Stop tracking', 'ModPacer stops following it. Nothing is removed from your mods.');
    } else if (row.skipping && !inExcluded) menu.innerHTML = rowMoreItems(row, item);
    else menu.innerHTML = inExcluded ?item('menu-include', 'Include again', '') : (rowMoreItems(row, item) + (canSkip ?item('menu-skip', 'Skip this update', `Pass on ${escapeHtml(version)}. We'll still check for future updates.`) : '') + item('menu-exclude', 'Exclude this mod', 'Never check or update it.'));
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.left = `${Math.max(8, Math.round(r.right - menu.offsetWidth))}px`;
    btn.setAttribute('aria-expanded', 'true'); btn.classList.add('open');
    rowMenuEl = menu; rowMenuBtn = btn;
    const items = [...menu.querySelectorAll('.row-menu-item')].filter((b) => !b.disabled);
    if (items.length) items[0].focus();
    menu.addEventListener('keydown', (e) => {
        if (!items.length) return;
        const i = items.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); closeRowMenu(true); }
        else if (e.key === 'Tab') closeRowMenu(false);
    });
}
document.addEventListener('click', (e) => { if (rowMenuEl && !(e.target.closest && (e.target.closest('.row-menu') || e.target.closest('.row-more')))) closeRowMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && rowMenuEl) closeRowMenu(true); });
async function skipUpdateClick(id) {
    let state = null;
    try { state = await api('POST', `/api/plugins/${encodeURIComponent(id)}/skip-update`); } catch { state = null; }
    if (!state) { try { state = await api('GET', '/api/state'); } catch { state = null; } }
    if (state) renderPlugins(state);
    try { await loadSettings(); } catch { /* the list is read again the next time Settings opens */ }
}


// "Sep 26, 2026" -- a release date already resolved server-side (GitHub's own published_at, or a
// Nexus file's own upload date); never guessed here, an unparseable/missing value just renders no
// line at all, same as the server already deciding not to cache one.
function formatReleaseDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// The rows an "Update all" covers: downloaded, with a working update preview. A FOMOD mod is included: the batch pauses on
// it and shows its options screen (it never installs without one).
// A pick-one row (a release with several files that could each be the mod) counts too once the person has a file chosen right now: Update all downloads that exact file and
// updates it, as the row's own Update would. The choice lives on this page only (pickChosen); with none chosen the row still waits for the person.
function hasChosenFile(r) {
    const chosen = pickChosen.get(r.id);
    return !!(chosen && r.status === 'needs_you' && r.releaseChoice && !r.isProgram && (r.releaseChoice.files || []).some((f) => f.name === chosen));
}
function updatableRows(rows) {
    return (rows || []).filter((r) => (r.status === 'downloaded' && r.updatePreview && !r.oldCopyLeft) || hasChosenFile(r) || folderReady(r));
}

// A downloaded row with no button: the one line saying why, or that the answer is still coming. Never nothing.
function noUpdateLine(row) {
    const text = rowState.waitingLine(row.updateUnavailableReason || 'Waiting for Vortex…', vortexStartingByPlayer);
    return `<div class="muted" style="font-size:0.75rem;text-align:right">${escapeHtml(text)}</div>`;
}
// Downloaded rows still without their answer (any section, not-installed ones too).
function rowsAwaitingAnswer(rows) {
    return rows.filter((r) => r.status === 'downloaded' && !r.updatePreview && !r.oldCopyLeft && !r.isApplication && (r.previewWaiting || !r.updateUnavailableReason));
}
// How often the page asks for the state by itself: every second while something is moving (or a row is waiting for Vortex), every few seconds while all that is
// left is a row Vortex could not be asked about (closed, or not answering), 0 when there is nothing to wait for.
const POLL_BUSY_MS = 1000;
const POLL_UNANSWERED_MS = 5000;
function pollEveryMs(busy, rows) {
    if (busy) return POLL_BUSY_MS;
    const waiting = rowsAwaitingAnswer(rows);
    if (waiting.length === 0) return 0;
    return waiting.some((r) => /^Waiting for Vortex/.test(r.updateUnavailableReason || 'Waiting for Vortex')) ? POLL_BUSY_MS : POLL_UNANSWERED_MS;
}

// A version with the mod's variant beside it in muted text ("1.11.0 dev7"). Free text, so escaped; a long one is cut with an ellipsis, in full on hover.
// With no variant it is the version alone, exactly as it always was.
function verWith(version, variant, extra = '') {
    const text = escapeHtml(version);
    if (!variant) return extra ? `<span class="${extra}">${text}</span>` : text;
    return `<span class="vside${extra ? ` ${extra}` : ''}"><span>${text}</span><span class="vnt" title="${escapeHtml(variant)}">${escapeHtml(variant)}</span></span>`;
}

function renderRow(row) {
    // Author only -- the release link moved into the top-right icon (queue:
    // plugin-rows-revision-3-dates-icons-legend, 2026-10-01; previously joined with releaseLink()
    // here, repeating "GitHub release ↗" as plain text on every single row).
    const metaBits = [row.author ? escapeHtml(row.author) : null, trackedMeta(row)].filter(Boolean);
    // Only show the old-→-new arrow when the versions actually differ -- an up-to-date row
    // has installedVersion === latestVersion, and showing "0.11.1→0.11.1" (real bug, live) is
    // never useful. Anything actually newer (update_available/downloading/downloaded/updated)
    // still gets the arrow even if, in principle, latestVersion could ever equal installedVersion
    // for some other reason -- the comparison is the honest signal, not the status string.
    // installedVersionUnknown (queue: helper-down-message-and-version-fallback, 2026-10-01): Vortex
    // HAS tracked this plugin, but its own version genuinely isn't known right now -- shown as a
    // real "?" on the left, never silently replaced by the latest version alone (which would read
    // like it's already up to date).
    // Once an update is done the row shows only the version it is on now, not old -> new (director, 2026-11-04).
    // The version it will really install (GitHub ahead of the Hub, bare link) and the one that really went in (row.installedNowVersion) win over the Hub's text.
    const toVer = row.willInstallVersion || row.latestVersion;
    const toVariant = row.willInstallVersion ? null : row.latestVariant;
    const toHtml = () => verWith(toVer, toVariant, 'new');
    // a newer build of the same version: the two numbers match and only the variant tells them apart
    const newBuild = !!toVariant && toVariant !== row.installedVariant && ['update_available', 'queued', 'downloading', 'downloaded', 'needs_you'].includes(row.status);
    const verDone = (row.status === 'updated' || row.status === 'deployed') && (row.installedNowVersion || row.latestVersion);
    const verHtml = verDone
        ? verWith(row.installedNowVersion || row.latestVersion, row.latestVariant)
        : row.installedVersionUnknown && row.vortexWaiting
        ? (toVer ? `&hellip;<span class="arrow">&rarr;</span>${toHtml()}` : '&hellip;')
        : row.installedVersionUnknown
        ? (toVer ? `?<span class="arrow">&rarr;</span>${toHtml()}` : '?')
        : row.latestVersion && row.installedVersion && (row.latestVersion !== row.installedVersion || newBuild) && row.status !== 'up_to_date' && row.status !== 'unknown_version'   // an up-to-date row never shows an arrow: a mod newer than the Hub's (0.11.1 against the Hub's 0.11.0) is not a downgrade
            ? `${verWith(row.installedVersion, row.installedVariant)}<span class="arrow">&rarr;</span>${toHtml()}`
            : row.installedVersion ? verWith(row.installedVersion, row.installedVariant) : verWith(row.latestVersion || '?', row.latestVariant);
    const dateText = formatReleaseDate(row.releaseDate);
    const dateHtml = dateText ? `<div class="dt">${escapeHtml(dateText)}</div>` : '';
    // Vortex's own version wins over the plugin's inner manifest.json (queue:
    // compare-against-vortex-version, 2026-10-01) -- the inner one, when it disagrees, goes in a
    // tooltip rather than just vanishing, so a real mismatch is still visible on request.
    // installedVersionUnknown gets its own short, plain explanation instead (queue:
    // helper-down-message-and-version-fallback, 2026-10-01) -- it isn't a mismatch, it's "Vortex
    // can't confirm this right now," a different situation worth its own wording, and the one
    // whose last known value is still being shown says so too.
    const verTitle = row.installedVersionUnknown
        ? ' title="Vortex can\'t confirm this mod\'s version right now. See the notice above."'
        : row.vortexInfoFromCache
            ? ' title="Showing the last version Vortex reported, from before it stopped answering."'
            : row.manifestVersionNote ? ` title="${escapeHtml(row.manifestVersionNote)}"` : '';

    let action = '';
    let changesHtml = '';
    const inProgress = rowState.inProgressView(row);
    // A row whose update is running (or waiting its turn in Update all) shows that, never the plain Update button.
    const updateWork = row.status === 'downloaded' ? updateWorkHtml(row) : '';
    if (trackedHeld(row)) {
        action = trackedHeldAction(row); // ModPacer 2.0: "Version needs confirmation" or "Can't read the page": never an Update button
    } else if (row.status === 'disabled') {
        // Switched off in the mod manager (the "Ignore disabled mods" switch): nothing to do for it and nothing to say; the Disabled section already says it.
    } else if (inProgress) {
        // queued -> "Waiting to download..." with no bar; downloading -> real bytes, and a bar only when
        // the real size is known (rules live in row-state.js).
        action = statHtml('info', escapeHtml(inProgress.label))
            + (inProgress.bar != null ? `<div class="bar"><i style="width:${inProgress.bar}%"></i></div>` : '');
    } else if (row.noDownload && row.status === 'update_available') {
        // a LoversLab page: the download needs the person signed in and clicking the site's own button, so the only action is to open the page
        // With Vortex the person then imports what they downloaded; the page is the icon above.
        if (currentManager !== 'mo2' && !row.isProgram) action = importButton(row);
        else action = webUrl(row.externalUrl) ? `<button class="primary" data-action="open-link" data-url="${escapeHtml(webUrl(row.externalUrl))}">Open page</button>` : '';
    } else if (row.isApplication) {
        action = appAction(row);
        if (row.status === 'update_available' && row.tracked.appNone && row.tracked.kind !== 'folder') changesHtml += `<div class="muted">${escapeHtml(APP_NONE_LINE)}</div>`;
    } else if (row.oldCopyLeft) {
        // The new version is in, but the old copy (its Vortex record, its archive, its staging folder) is not fully gone: never a tick. The error line under
        // the row says what is left; Try again removes it again through the Vortex Bridge and looks.
        // While Try again runs the row shows the usual working word, so the click is never silent; then it finishes, or says what is left.
        action = updateWorkHtml(row) || `<button data-action="retry-carry-over" data-id="${escapeHtml(row.id)}"${batchRunning ? ' disabled' : ''}>Remove old version</button>`;
    } else if (row.status === 'downloaded') {
        // No "Downloaded" status here anymore -- the ⬇ icon above now carries that same meaning
        // (director, from the live page: repeated with an Update button right next to it, the
        // pill was saying the same thing twice).
        if (updateWork) {
            action = updateWork;
        } else if (row.fomodMismatch || (row.isFomod && row.updatePreview)) {
            // A FOMOD always shows its options screen: this button IS its Update (the icon above says so).
            action = `<button class="primary" data-action="open-wizard" data-id="${escapeHtml(row.id)}"${batchRunning ? ' disabled' : ''}>${updateLabel(row)}</button>${notInVortexNote(row)}`;
        } else if (row.updatePreview) {
            action = `<button class="primary" data-action="update" data-id="${escapeHtml(row.id)}"${batchRunning ? ' disabled' : ''}>${updateLabel(row)}</button>${notInVortexNote(row)}`;
        } else {
            action = noUpdateLine(row);
        }
    } else if ((row.status === 'updated' || row.status === 'deployed') && row.carryOver) {
        // Installed, but something didn't carry over: never a clean tick over a partial result. "Try again" redoes just that part.
        // While Try again runs the row shows the usual working word at once (never a button that seems to do nothing), then finishes or says what is left.
        // Two different sentences: Vortex was too busy to be asked (nothing known to be wrong) vs a read that succeeded and found a rule missing.
        const unchecked = Array.isArray(row.carryOver.partial) && row.carryOver.partial.length > 0 && row.carryOver.partial.every((p) => p === 'rules_unchecked');
        action = updateWorkHtml(row)
            || `<div class="muted" style="font-size:0.75rem;text-align:right">${unchecked ? "Installed. ModPacer couldn't check its rules because Vortex was busy." : "Installed, but some of its rules didn't carry over."}</div>`
            + `<button data-action="retry-carry-over" data-id="${escapeHtml(row.id)}"${batchRunning ? ' disabled' : ''}>Try again</button>`;
    } else if (row.status === 'deployed') {
        action = statHtml('ok', 'Deployed') + pluginsNoteHtml(row);
    } else if (row.status === 'updated') {
        const leftOff = !!row.vortexUpdateResult && row.vortexUpdateResult.wasEnabled === false;
        action = statHtml(leftOff ? 'off' : 'ok', row.installedNew ? 'Installed' : 'Updated') + (leftOff ? '<div class="muted" style="font-size:0.75rem;text-align:right">Disabled in Vortex</div>' : pluginsNoteHtml(row));
    } else if (row.status === 'update_available') {
        // A folder mod: "Update" does both steps in one press. With Mod Organizer 2 ModPacer only copies the build to the downloads folder: "Get".
        const mo2 = currentManager === 'mo2';
        const label = !isFolderMod(row) ? 'Download' : mo2 ? 'Get' : 'Update';
        const press = isFolderMod(row) && !mo2 ? 'folder-update' : 'download';
        action = copyingIds.has(row.id) ? `${statHtml('info', 'Copying\u2026')}<div class="bar busy"><i></i></div>`
            : updateWorkHtml(row) ? updateWorkHtml(row) // its turn in Update all
            : downloadFolderMissing
                ? `<button class="primary" disabled title="Pick a download folder in Settings first">${label}</button>`
                : `<button class="primary" data-action="${press}" data-id="${escapeHtml(row.id)}"${batchRunning && isFolderMod(row) ? ' disabled' : ''}>${label}</button>`;
        if (row.vortexWaiting) action += `<div class="muted" style="font-size:0.75rem;text-align:right">Waiting for Vortex…</div>`;
        else if (row.notInVortex) action += notInVortexNote(row);
    } else if (row.status === 'needs_you' && row.releaseChoice && !row.isProgram) {
        const parts = pickRowParts(row);
        action = updateWorkHtml(row) || parts.action;
        changesHtml += parts.below;
    } else if (row.status === 'needs_you' && row.linkOutOfDate) {
        // No button at all: this tool can't install the version the Hub lists. The release-page icon above is the way to it.
        const words = linkOutOfDateWords(row);
        changesHtml = `<div class="changes link-ood"><span class="link-ood-long">${escapeHtml(words.long)}</span><span class="link-ood-short">${escapeHtml(words.short)}</span></div>`;
    } else if (row.status === 'needs_you') {
        if (currentManager !== 'mo2' && !row.isProgram) {
            action = importButton(row);
            if (row.urlKind === 'nexus') changesHtml = `<div class="changes">${NEXUS_IMPORT_LINE}</div>`;
        } else if (row.urlKind === 'nexus') {
            action = `<button data-action="open-link"${visitAttr(row)} data-url="${escapeHtml(webUrl(row.externalUrl))}">Open on Nexus</button>`;
            changesHtml = `<div class="changes">Nexus only allows automatic downloads for Premium members. Add your API key in <b>Settings</b>, or download it directly from Nexus.</div>`;
        } else {
            action = webUrl(row.externalUrl) ? `<button data-action="open-link"${visitAttr(row)} data-url="${escapeHtml(webUrl(row.externalUrl))}">${row.releaseAmbiguous ? 'Open download page' : 'View release'}</button>` : '';
        }
    } else if (row.skipping) {
        // "Skip this update": up to date for now, saying which version is being passed on, with the way back.
        action = statHtml('off', `Skipping ${escapeHtml(row.skipping.version)}`);
        changesHtml += `<div class="muted">Skipping ${escapeHtml(row.skipping.version)}.</div>`; // the way back, "Stop skipping", is in the "..." menu
    } else if ((row.status === 'up_to_date' || row.status === 'unknown_version') && row.vortexWaiting) {
        // Vortex was still busy when this was checked: no "Up to date" until Vortex has really answered (checked again by itself).
        action = `<div class="muted" style="font-size:0.75rem;text-align:right">Waiting for Vortex…</div>`;
    } else if (row.installedVersionUnknown && row.status === 'unknown_version') {
        // Vortex answered fully, and its entry for this mod has no version: say what is true (nothing is waiting).
        // A hand-installed mod will never get one by itself, so the player says which it is: the same as the latest (the button tells Vortex that version),
        // or older (Update). Only a live entry, never a remembered one.
        const off = batchRunning ? ' disabled' : '';
        action = `<div class="muted" style="font-size:0.75rem;text-align:right">Installed, but Vortex doesn't know its version</div>`
            + (row.vortexModId && row.latestVersion && !row.vortexInfoFromCache
                ? `<button class="primary" data-action="update-anyway" data-id="${escapeHtml(row.id)}"${off}>Update</button>` : ''); // "It's <version>" is in the "..." menu
    } else if (row.status === 'up_to_date' && row.versionSetByPlayer && row.vortexModId && !row.vortexInfoFromCache) {
        // The version was typed in by "It's <version>": the way back, "Update anyway", is in the "..." menu.
        action = statHtml('ok', 'Up to date');
    } else if (row.status === 'up_to_date' || row.status === 'unknown_version') {
        action = row.status === 'unknown_version' ? statHtml('warn', "Can't check version") : statHtml('ok', 'Up to date');
    } else if (row.status === 'not_on_hub') {
        action = statHtml('off', 'Not on the Hub');
    } else if (row.status === 'left_hub') {
        // It was on the Hub and is not any more (two good reads in a row): a grey dot, no button; nothing about the mod itself is wrong.
        action = statHtml('off', 'No longer on the Plugin Hub', ` title="${escapeHtml(LEFT_HUB_HOVER)}"`);
    }
    if (row.isProgram && !row.isApplication) { // never Download, Update or Install: only the download page (the status and versions above stay true)
        // "I updated it" and "I don't have this" are in the "..." menu; "I updated it" is a button here only when the row has no download page button (then it is the one way forward).
        if (row.status === 'update_available' || row.status === 'needs_you') { const b = programButton(row); action = b + (row.iHaveThis && !b ? `<button data-action="have-updated" data-id="${escapeHtml(row.id)}">I updated it</button>` : ''); }
        changesHtml += row.haveLine ? `<div class="prog-note">${escapeHtml(row.haveLine)}</div>` : programNote(row);
    }
    // "Change file" is in the "..." menu.
    changesHtml += extrasHtml(row);
    const right = `<div class="right">${rowIconsHtml(row)}${action}${githubCurrentHtml(row)}${nexusCurrentHtml(row)}</div>`;

    // A row never shows "Updating..." and a failure sentence together: the old line goes the moment a try starts, and a new one appears only if it ends badly.
    if (row.error && !updateWorkHtml(row)) {
        changesHtml += `<div class="changes" style="color:var(${row.errorWarn ? '--status-warning' : '--status-error'})"${row.errorDetail ? ` title="${escapeHtml(row.errorDetail)}"` : ''}>${boldCheckNow(escapeHtml(row.error))}</div>`;
    }
    // "What's new" stays visible once downloaded too, not just while still pending (director,
    // 2026-09-30: "the release notes he saw earlier are gone") -- it's still the same real
    // changelog either way, and losing it the moment a download finishes is never useful.
    if ((row.status === 'update_available' || row.status === 'queued' || row.status === 'downloading' || row.status === 'downloaded' || row.status === 'needs_you') && row.changelog) {
        changesHtml += whatsNewHtml(row);
    }

    // Installed, but SkyrimNet's registry does not list it yet (its files are in an enabled mod, or a folder named for it): the one warning line.
    if (row.notRegisteredYet) changesHtml += `<div class="req-warn">&#9888;&#65039; ${escapeHtml(row.notRegisteredYet)}</div>`;
    changesHtml += importPathLine(row);
    changesHtml += dummyAskLine(row);
    changesHtml += trackedLine(row);
    return `<div class="row${modCovers.rowClass()}" data-row-id="${escapeHtml(row.id)}">
        <div><div class="name">${escapeHtml(row.title)}${nsfwPill(row)}</div><div class="meta">${metaBits.join(' &middot; ') || '&nbsp;'}</div>${installedAsLine(row)}${countsLine(row)}${modCovers.descSlot(row)}</div>
        <div><div class="ver"${verTitle}>${verHtml}</div>${dateHtml}</div>
        ${right}
        ${changesHtml}
        ${modCovers.thumbHtml(row)}
    </div>`;
}

// The single "no download folder" banner (director, from a live screenshot: one banner at the top,
// not a red line repeated on every row) -- same critical-callout shape Vortex Collection Tools
// uses for a hard blocker (🛑, red). The Settings link just switches tabs -- it's the SAME .tab
// element the tab bar itself already wires up, not a separate code path.
function renderDownloadFolderBanner(missing) {
    $('downloadFolderBanner').innerHTML = missing ? `
        <div class="callout callout--critical">
            <div class="callout__title">🛑 No download folder set yet</div>
            <div class="callout__body">Updates can't download until you pick one in <a href="#" data-action="goto-settings">Settings</a>.</div>
        </div>
    ` : '';
}

// Vortex open but its own Helper extension not answering (queue:
// helper-down-message-and-version-fallback, 2026-10-01) -- a real reported case where Vortex's own
// log showed something else already holding the Helper's port at startup. ⚠️ not 🛑: nothing here
// is actually refused, versions just can't be freshly confirmed right now.
// Words: HELPER_BUSY_TEXT first; after a Retry that still gets no answer, HELPER_STILL_TEXT in the same place.
const HELPER_BUSY_TEXT = "Vortex is open, but the Vortex Bridge isn't answering. Vortex may be busy. Press Retry to try again.";
const OTHER_GAME_TEXT = 'Switch Vortex to Skyrim and click Check now.';
const HELPER_STILL_TEXT = 'Still no answer. Vortex may still be busy. Try again in a moment.';
// It sits on the gathering line under the summary pills (#gatherLine, which keeps its space), never in a banner above the page: it can come and go by itself, and a
// banner pushed the whole page down and back up (UX principle 19, director 2026-12-03). While it shows it takes the line's place ("waiting for Vortex" is hidden).
// The server only reports "not answering" after Vortex has stayed silent for a long stretch (lib/vortex-update.js applyStartingWindow: 90 s of unbroken silence while
// Vortex.exe runs; or the automatic repeats ran out, about 3 minutes): before that a busy Vortex shows only "ModPacer is waiting for Vortex to respond." and the "?" pills.
function renderVortexHelperBanner(helperState) {
    // While an Update all removes old mods or waits for a busy Vortex, its own line says so (the Retry link would offer a second path while the first is still waiting).
    const batchLine = removingOldMods || waitingForVortex;
    const warn = (text, extra = '') => `<span class="req-warn gather-notice-text" title="${escapeHtml(text)}">&#9888;&#65039; ${escapeHtml(text)}</span>${extra}`;
    const plain = (text, attr = '') => `<span class="gather-notice-text plain" title="${escapeHtml(text)}"${attr}>${escapeHtml(text)}</span>`;
    let html = '';
    if (helperState === 'vortex_running_helper_unreachable' && !batchLine) {
        const busy = retryStage === 'busy';
        html = warn(retryStage === 'still' ? HELPER_STILL_TEXT : HELPER_BUSY_TEXT, `<button class="su-link su-inline" data-action="retry-helper"${busy ? ' disabled' : ''}>${busy ? 'Retrying…' : 'Retry'}</button>`);
    } else if (helperState === 'vortex_other_game' && !batchLine) {
        html = warn(OTHER_GAME_TEXT);
    } else if (batchLine) {
        const waiting = waitingForVortex || Object.values(liveProgress).some((p) => p && p.waiting);
        html = plain(waiting ? 'Waiting for Vortex…' : 'Removing old mods', ' data-removing-old-mods');
    } else if (pickingUp > 0) {
        html = plain(`Picking up where it stopped: ${pickingUp} left.`);
    }
    $('vortexHelperBanner').innerHTML = html;
    $('gatherLine').classList.toggle('has-notice', html !== '');
    syncGatherTitle();
}
// The line's hover is the whole text of whatever it shows (the notice wins while it is up).
function syncGatherTitle() {
    const line = $('gatherLine');
    line.title = line.classList.contains('has-notice') ? '' : $('gatherText').textContent; // the notice's own words carry their hover
}

// Retry: one quick status call. Answers -> the banner goes and the page carries on with only what was left (in order).
async function retryHelperClick() {
    if (retryStage === 'busy') return;
    retryStage = 'busy';
    if (lastRenderedState) renderPlugins(lastRenderedState);
    let status = null;
    try { status = await api('GET', '/api/vortex-status'); } catch { status = null; }
    if (!(status && status.connectionState === 'connected')) {
        retryStage = 'still';
        if (lastRenderedState) renderPlugins(lastRenderedState);
        return;
    }
    retryStage = 'idle';
    vortexLostNotice = false;
    const pending = leftover;
    leftover = null;
    if (!pending) {
        // The page gave up waiting on a busy Vortex: it answers now, so check again (the rows fill in) instead of just redrawing.
        if (lastRenderedState && lastRenderedState.vortexGaveUp) { try { renderPlugins(await api('POST', '/api/check', { force: false })); } catch { await refreshState(); } return; }
        await refreshState();
        return;
    }
    let state;
    try { state = await api('GET', '/api/state'); } catch { state = lastRenderedState; }
    const ids = updateFollow.resumeIds(pending, (state && state.rows) || []);
    if (ids.length === 0) { await refreshState(); return; }
    pickingUp = ids.length;
    renderPlugins(state);
    try {
        await runUpdateBatch(ids, { onStep: (left) => { pickingUp = left; renderVortexHelperBanner(null); } });
    } finally {
        pickingUp = 0;
        await refreshState();
    }
}
// Starting anything else drops the leftover list: it is never resumed silently later.
function dropLeftover() { leftover = null; pickingUp = 0; retryStage = 'idle'; confirmedPicks.clear(); }

// The bundled Vortex Bridge: the Mods-page banner and the Settings line share one small box. ModPacer never installs the Bridge (it never writes
// into Vortex's folders): the button only opens Explorer on `vortex-bridge.zip`, and the numbered lines say how to add it in Vortex. Same words as the
// setup pop-up's Bridge step (web/public/setup-flow.js) and release/HELP.md. stage: idle | opened. Not bundled (a dev checkout) -> the old link, unchanged.
const helperBox = { stage: 'idle', busy: false };
const HELPER_SENTENCE = window.setupFlow.BRIDGE_MISSING;
const HELPER_ZIP_OPENED = 'Explorer just opened with the Vortex Bridge in it. Add it to Vortex:';
// -> { title, body } (body is HTML) for the current stage; bundled case only
function bundledHelperParts(outdated, newerText) {
    if (helperBox.stage === 'opened') {
        return { title: HELPER_ZIP_OPENED, body: window.setupFlow.bridgeStepsHtml('page', !!(outdated || newerText)) + '<p class="hint" style="margin:6px 0 0">Can\'t see Explorer? Look for its flashing icon in your taskbar.</p>', actions: '' };
    }
    return { title: newerText || (outdated ? window.setupFlow.BRIDGE_OUTDATED : HELPER_SENTENCE), body: '', actions: '<button class="primary" data-action="open-helper-zip">Get the Vortex Bridge</button>' };
}
function refreshHelperBoxes() {
    renderHelperNotInstalledBanner(lastRenderedState);
    if (lastSettingsCfg) renderHelperSettingsLine(lastSettingsCfg);
}

// Shown once, at the top of the Mods tab, only when Vortex is the chosen mod manager and the
// Vortex Bridge isn't installed. (Never for MO2 -- nothing here concerns Vortex then.)
// It goes away by itself once Vortex has the Bridge (the add-ons folder is read, never written).
function renderHelperNotInstalledBanner(state) {
    const vortex = !!state && state.modManager !== 'mo2';
    const outdated = vortex && state.helperInstalled !== false && !!state.helperOutdated; // installed, but older than ModPacer needs
    const bridge = (state && state.bridge) || null;
    const newer = vortex && !outdated && state.helperBundled && !!(bridge && bridge.answering && bridge.newerBundled); // an update comes with ModPacer
    const show = vortex && (state.helperInstalled === false || outdated || newer);
    if (!show) { $('helperNotInstalledBanner').innerHTML = ''; return; }
    if (state.helperBundled) {
        const parts = bundledHelperParts(outdated, newer ? window.setupFlow.bridgeNewerText(bridge.version, bridge.bundledVersion) : null);
        const needsAttention = !newer; // missing / too old: a warning; a newer one coming with ModPacer is only a notice (the steps, once the folder is open, are part of it)
        $('helperNotInstalledBanner').innerHTML = `
        <div class="callout ${needsAttention ? 'callout--warning' : 'callout--notice'} callout--plain">
            <div class="callout__title">${needsAttention ? '&#9888;&#65039; ' : ''}${escapeHtml(parts.title)}</div>
            ${parts.body ? `<div class="callout__body">${parts.body}</div>` : ''}
            ${parts.actions ? `<div class="callout__actions">${parts.actions}</div>` : ''}
        </div>`;
        return;
    }
    $('helperNotInstalledBanner').innerHTML = outdated ? `
        <div class="callout callout--warning">
            <div class="callout__title">&#9888;&#65039; ${escapeHtml(window.setupFlow.BRIDGE_OUTDATED)}</div>
            <div class="callout__body"><a href="${escapeHtml(state.helperDownloadUrl)}" target="_blank" rel="noopener noreferrer">Get the Vortex Bridge</a></div>
        </div>
    ` : `
        <div class="callout callout--warning">
            <div class="callout__title">&#9888;&#65039; ModPacer works best with the Vortex Bridge&mdash;it can install updates directly into Vortex for you.</div>
            <div class="callout__body"><a href="${escapeHtml(state.helperDownloadUrl)}" target="_blank" rel="noopener noreferrer">Get the Vortex Bridge</a></div>
        </div>
    `;
}

async function openHelperZipClick() {
    try {
        const r = await api('POST', '/api/setup/helper-open-zip');
        if (r.ok) helperBox.stage = 'opened';
    } catch { /* the failed box stays up */ }
    refreshHelperBoxes();
}

// A group header's own legend only ever lists the icons its own rows actually use (queue:
// plugin-rows-revision-3-dates-icons-legend, 2026-10-01) -- Updates typically shows both (some
// rows downloaded, all of them linking out); Up to date only ever shows ↗ (nothing in that group
// was ever downloaded through this tool); Not on the Hub shows neither (no catalog match, no link).
function legendHtml(groupRows) {
    const legendBits = [];
    if (groupRows.some(showsFomodIcon)) legendBits.push(`<span><span class="fomod">${FOMOD_SVG}</span> FOMOD options</span>`);
    if (groupRows.some((r) => !!r.externalUrl)) legendBits.push(`<span><span style="color:var(--accent-text)">&#8599;</span> Mod page</span>`);
    if (groupRows.some((r) => !!r.hubUrl)) legendBits.push(`<span><span class="hub-ico">${HUB_SVG}</span> Plugins page</span>`);
    if (groupRows.some((r) => r.status === 'downloaded' && !isFolderMod(r))) legendBits.push(`<span><span style="color:var(--status-success)">&#11015;</span> Downloaded</span>`);
    return legendBits.length > 0 ? `<span class="legend">${legendBits.join('')}</span>` : '';
}
function groupHeader(label, groupRows, key) {
    return `<div class="group-h"${key ? ` data-group="${key}"` : ''}><span>${label}</span></div>`;
}

// ---- Expandable sections: a chevron, the name, the count in brackets and the section's own action right-justified. A click on the header opens
// or closes it. Exactly ONE section is open when the page starts, chosen from the counts (Updates, else Up to date, else Mods not
// installed) and re-chosen on every state until the check is complete; nothing is remembered between visits (a remembered choice is what used to leave two open). After that, only the person's own clicks
// change what is open: a refresh never does.
const SECTION_DEFAULTS = { new: false, updates: false, uptodate: false, nothub: false, disabled: false, notinstalled: false, excluded: false }; // the keys; the open one is picked by chooseStartupSection
let sectionState = { ...SECTION_DEFAULTS };
let sectionsDecided = false; // true once the start-up choice is final (the check is complete), or the person opened/closed something themselves
// The rows arrive in stages (the update row can come after the others), so until the check is complete the choice is made again on every state: the open section
// follows the first non-empty one. `final` = the check is complete; the person's own click stops it at once (setSectionOpen).
function chooseStartupSection(updatesCount, upToDateCount, notInstalledCount, final, newCount = 0) {
    if (sectionsDecided) return;
    const open = newCount > 0 ? 'new' : updatesCount > 0 ? 'updates' : upToDateCount > 0 ? 'uptodate' : notInstalledCount > 0 ? 'notinstalled' : null;
    if (open) sectionState = { ...SECTION_DEFAULTS, [open]: true };
    if (final && open) sectionsDecided = true;
}
// The check is complete: one has finished (lastCheckedAt), none is running or about to start, and no row is still waiting on Vortex's answer.
function startupCheckComplete(state, rows) {
    return !!state.lastCheckedAt && !state.checking && !autoCheckPending && !rows.some((r) => r.vortexWaiting);
}
// The line under the pills while ModPacer is still gathering (a check is running, the first one has not finished, or a row says "Waiting for Vortex..."): the pills then show "?"
// instead of numbers that could still change (gatheringCounts), and the line is body text, not muted (director, 2026-12-03). '' = nothing to say (the line is empty and hidden): a
// settled page, no Vortex in use (Mod Organizer 2, Vortex closed or without the Bridge), a banner that already explains the wait (Bridge not answering, Vortex on another game), a setup
// or check error. Gone by itself, no "done" message.
const GATHER_LINE_VORTEX = 'ModPacer is waiting for Vortex to respond.';
const GATHER_LINE_PLAIN = 'ModPacer is reading your mods.';
const GATHER_LINE_UPDATES = 'Checking for updates…';
// True while the pills show "?": exactly when the Vortex / plain / updates line is up (never for the background read of the mods added with +, which changes no count).
function gatheringCounts(state, rows, firstCheckPending, listShown = false) { return gatherLineBase(state, rows, firstCheckPending, listShown) !== ''; }
// The list card (search and the mod list) stays hidden for as long as the pills say "?" on the way in (director, 2026-12-03: "the bottom section stays hidden until ModPacer is
// ready to display everything"); it then appears whole. Once it has been shown, a later Check now never hides it again.
// Never hidden while an update is running: its rows carry the progress the person is watching, and a Vortex wait mid-update must not hide them.
function listWaitsForCounts(state, rows, firstCheckPending, updating, listShown = false) { return !updating && !listShown && gatheringCounts(state, rows, firstCheckPending); }
const GATHER_LINE_TRACKED = 'Looking at the places you follow…'; // ModPacer 2.0: the mods added with the + button are being read in the background
function gatherLineText(state, rows, firstCheckPending, listShown = false) {
    const base = gatherLineBase(state, rows, firstCheckPending, listShown);
    return base || (state && !state.error && !state.needsSetup && state.trackedReading ? GATHER_LINE_TRACKED : '');
}
// One line, each stage in turn (director, 2026-12-03): reading your mods, then waiting for Vortex (only when it is slow), then checking for updates.
// `listShown`: the list is already on screen (a later Check now): the line just says "Checking for updates…" unless Vortex is the wait.
function gatherLineBase(state, rows, firstCheckPending, listShown = false) {
    if (!state || state.error || state.needsSetup) return '';
    if (state.modManager !== 'vortex') return '';
    if (state.helperInstalled === false || ['vortex_not_running', 'helper_not_installed', 'vortex_running_helper_unreachable', 'vortex_other_game'].includes(state.vortexHelperState)) return '';
    // Vortex answered in this check and the update lookups are running: that is the news, even over a row still marked from the last check.
    if (state.checking && state.checkStage === 'updates') return GATHER_LINE_UPDATES;
    // The automatic repeat (Vortex was still filling things in) is a Vortex wait too, even before a row says so: one line for it, so it never looks stuck.
    if (state.vortexRetrying || rows.some((r) => r.vortexWaiting)) return GATHER_LINE_VORTEX;
    if (!(state.checking || firstCheckPending)) return '';
    return listShown ? GATHER_LINE_UPDATES : GATHER_LINE_PLAIN;
}
// While a search is on, the sections with a match open by themselves; the person's own clicks then go in searchOpen, so sectionState (what they had
// before the first keystroke) is never touched and comes back exactly when the search is cleared.
let searchTerms = [];
let searchOpen = {};
function sectionIsOpen(key) { return searchTerms.length > 0 ? searchOpen[key] !== false : !!sectionState[key]; }
function setSectionOpen(key, open) {
    if (searchTerms.length > 0) searchOpen[key] = !!open;
    else { sectionsDecided = true; sectionState[key] = !!open; } // the person's own choice stands
    const sec = document.querySelector(`.sec[data-section="${key}"]`);
    if (sec) {
        sec.classList.toggle('open', !!open);
        const head = sec.querySelector('.sec-h');
        if (head) head.setAttribute('aria-expanded', String(!!open));
    }
}
function sectionHtml(key, label, countText, groupRows, actionHtml, bodyHtml) {
    const open = sectionIsOpen(key);
    return `<div class="sec${open ? ' open' : ''}" data-section="${key}"><div class="group-h sec-h" data-action="toggle-section" data-section="${key}" role="button" tabindex="0" aria-expanded="${open}"><span class="sec-t"><span class="chev">&#9654;</span><span>${label}${countText ? ` <span class="cnt">(${countText})</span>` : ''}</span></span><span class="grow"></span><span class="sec-act">${actionHtml || ''}</span></div><div class="sec-body">${bodyHtml}</div></div>`;
}

// The old-download check's own line: running, or how many are still to remove. '' when there is nothing to say.
function cleanupLineText(state) {
    return oldDownloadNote.text({ cleaning: cleaningOldDownloads || !!(state && state.oldDownloadsCleaning), pending: (state && state.oldDownloadsPending) || 0 });
}

// The amber result of a deploy Vortex did not agree to (never the green success): says so, with Retry when it could not be confirmed.
function deployNoticeHtml() {
    if (!deployNotice) return '';
    const notConfirmed = deployNotice === 'not_confirmed';
    return `<div class="callout callout--warning deploy-banner" data-deploy-notice style="margin-top:12px">
        <div class="deploy-banner__text"><div class="callout__title">&#9888;&#65039; ${notConfirmed ? DEPLOY_NOT_CONFIRMED_TEXT : DEPLOY_STILL_NEEDED_TEXT}</div></div>
        ${notConfirmed ? '<div class="callout__actions"><button class="primary" data-action="deploy-retry">Retry</button></div>' : ''}
    </div>`;
}

// One quiet line when the Plugin Hub lists a newer ModPacer (state.selfUpdate); nothing at all otherwise. The link is shown only for a plain https address.
function renderSelfUpdateLine(state) {
    const el = $('selfUpdateLine');
    const s = state && state.selfUpdate;
    if (!s || !s.version) { el.innerHTML = ''; el.title = ''; return; }
    const link = /^https:\/\/fateless\.ai\/plugins\//i.test(String(s.url || '')) ? ` <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">Get it</a>` : '';
    el.innerHTML = `<span class="muted" data-self-update>ModPacer ${escapeHtml(s.version)} is available.${link}</span>`; // on the "Last checked" line, under the buttons: never a row of its own
    el.title = `ModPacer ${s.version} is available.`;
}

function renderDeployLine(state) {
    renderSelfUpdateLine(state);
    renderDeployLineInner(state);
    if (deployNotice && !deployBusy) $('deployLine').insertAdjacentHTML('afterbegin', deployNoticeHtml());
    const older = leftoverLineHtml(state);
    if (older) $('deployLine').insertAdjacentHTML('afterbegin', older);
    const left = oldCopiesNoteText(state);
    if (left) $('deployLine').insertAdjacentHTML('afterbegin', `<div class="req-warn" data-old-copies-note style="margin-top:12px">&#9888;&#65039; ${escapeHtml(left)}</div>`);
}
// Older versions of an add-on still in Vortex that ModPacer has no note about (state.leftoverOlder): the one amber line and the one button. Never removed by themselves.
function leftoverLineHtml(state) {
    const list = (state && state.leftoverOlder) || [];
    if (list.length === 0 || batchRunning || singleUpdating) return '';
    const n = list.length;
    const text = `Vortex still has ${n} older ${n === 1 ? 'copy' : 'copies'} of your add-ons.`;
    return `<div class="inline" style="align-items:center;justify-content:space-between;gap:12px;margin-top:12px"><span class="req-warn" data-leftover-note>&#9888;&#65039; ${escapeHtml(text)}</span><button data-action="remove-old-versions">Remove old versions</button></div>`;
}
const OLDER_TITLE = 'Remove old versions?';
let confirmOlderIds = null; // set while the confirm box is for "Remove old versions"
function openConfirmOlderVersions() {
    const list = (lastRenderedState && lastRenderedState.leftoverOlder) || [];
    if (list.length === 0) return;
    confirmPluginId = null; confirmBatchIds = null; confirmInstallAll = null;
    confirmOlderIds = list.map((x) => x.id);
    $('confirmTitle').textContent = OLDER_TITLE;
    $('confirmUpdateBtn').textContent = 'Remove';
    $('confirmBody').innerHTML = `<div style="grid-column:1/-1"><div class="note">We'll remove these older copies from Vortex. The newer versions stay.</div><ul class="confirm-list"><li>${list.map((x) => escapeHtml(`${x.title} ${x.version}`)).join(', ')}</li></ul></div>`;
    $('confirmOverlay').style.display = 'flex';
}
// The one line after an Update all that installed mods whose old copies are still in Vortex. It goes away by itself once none is left (no row says so any more). Plain: no "Bridge", no steps.
function oldCopiesNoteText(state) {
    if (!batchLeftNote || batchRunning) return '';
    const n = ((state && state.rows) || []).filter((r) => r.oldCopyLeft).length;
    if (n === 0) { batchLeftNote = null; return ''; }
    const own = n === 1 ? 'old copy is' : 'old copies are';
    const them = n === 1 ? 'it' : 'them';
    return batchLeftNote.silent
        ? `${batchLeftNote.installed} installed. ${n} ${own} still in Vortex because Vortex didn't answer. We'll remove ${them} when it does.`
        : `${batchLeftNote.installed} installed. ${n} ${own} still in Vortex. We'll remove ${them} at the next check.`;
}

function renderDeployLineInner(state) {
    const pending = (state && state.pendingDeploy) || [];
    const cleanupText = cleanupLineText(state);
    const cleanupHtml = cleanupText ? `<div class="callout__body" data-cleanup-line>${escapeHtml(cleanupText)}</div>` : '';
    const area = updateFollow.deployArea({
        inFlight: batchRunning || singleUpdating, unfinished: updateFollow.hasUnfinished((state && state.rows) || []), pendingCount: pending.length, outcome: batchOutcome,
        dismissed: deployBannerDismissed, mo2: !!state && state.modManager === 'mo2', deployBusy, rows: (state && state.rows) || [],
    });
    if (area === 'banner-clean' || area === 'banner-partial' || area === 'banner-problem') {
        const clean = area === 'banner-clean';
        const title = clean ? 'All your mods are updated' : (area === 'banner-problem' ? 'Some mods need a look' : 'Some mods are updated');
        // One compact row: dot + title + line on the left, the two buttons on the right of the same row (DESIGN.md, "Buttons sit on the right", exception).
        $('deployLine').innerHTML = `<div class="callout ${clean && !cleanupText ? 'callout--success' : 'callout--warning'} deploy-banner">
            <div class="deploy-banner__text">
                <div class="callout__title"><span class="su-dot ${clean && !cleanupText ? 'ok' : 'warn'}"></span> ${title}</div>
                <div class="callout__body">${clean ? 'Ready to deploy in Vortex?' : 'Deploy what worked, or fix the others first.'}</div>${cleanupHtml}
            </div>
            <div class="callout__actions"><button class="btn-muted" data-action="deploy-not-yet">Not yet</button><button class="primary" data-action="deploy-now">Deploy now</button></div>
        </div>`;
    } else if (area === 'line') {
        $('deployLine').innerHTML = (cleanupText ? `<div class="muted" data-cleanup-line style="margin-top:12px">${escapeHtml(cleanupText)}</div>` : '') + `<div class="inline" style="align-items:center;justify-content:space-between;gap:12px;margin-top:12px"><span class="muted">Updated, not deployed yet.</span><button data-action="deploy-pending">Deploy</button></div>`;
    } else {
        $('deployLine').innerHTML = cleanupText ? `<div class="muted" data-cleanup-line style="margin-top:12px">${escapeHtml(cleanupText)}</div>` : '';
    }
}

// Asks the updater to check that the old downloads of updated mods are really gone, and shows "Cleaning up old downloads..." meanwhile.
// A no-op on the server when the setting is off. Never throws.
async function checkOldDownloads() {
    if (cleaningOldDownloads) return;
    cleaningOldDownloads = true;
    if (lastRenderedState) renderDeployLine(lastRenderedState);
    try { await api('POST', '/api/cleanup-old-downloads'); } catch { /* the next pass tries again */ }
    cleaningOldDownloads = false;
    await refreshState();
}

// Bring the mod being updated into view (centred), unless the player has scrolled away on their own during this batch.
function followUpdating(ids) {
    const id = updateFollow.followTarget({ updatingId, rowIds: ids, following: followBatch });
    if (!id) return;
    const el = document.querySelector(`[data-row-id="${CSS.escape(id)}"]`);
    if (!el || !el.scrollIntoView) return;
    if (updateFollow.inView(el.getBoundingClientRect(), window.innerHeight)) return;
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    el.scrollIntoView(updateFollow.scrollOptions(reduced));
}
// The player's own scrolling (wheel, touch, scroll keys) during a batch ends the following. The page's own scrolling fires none of these.
function playerScrolled() { followBatch = updateFollow.nextFollowing(followBatch, true); }
window.addEventListener('wheel', playerScrolled, { passive: true });
window.addEventListener('touchmove', playerScrolled, { passive: true });
window.addEventListener('keydown', (e) => {
    if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) playerScrolled();
});

// Setup left unfinished: the pop-up's saved progress, with a way back in (replaces the old bare red line).
function renderSetupBanner(state) {
    const el = $('setupBanner');
    const setup = state && state.needsSetup && state.setup;
    if (!setup) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = '';
    el.innerHTML = `<span class="su-dot warn"></span><span>${escapeHtml(setupFlow.unfinishedText(setup.step, setup.total))}</span><button class="primary" data-action="finish-setup">Finish setup</button>`;
}

// ---- "Mods not installed" (queue: mods-not-installed-section): the Hub's external mod listings this PC does not have yet.
let nexusKeySet = false;
let currentManager = null;
let currentPlatform = 'win32'; // the system the server runs on: the page leaves out what that system does not have
let installingIds = new Set(); // Install pressed (or Install all running): shown as Downloading... until the row has its own state
const copyingIds = new Set(); // Update pressed on a folder mod: its build is being copied
let installAllBusy = false;
let installSkipNote = []; // [{ title, why }] the last Install all skipped (a note at the top of the section until the next check)
// Whether the updater can fetch this listing by itself: a GitHub link, or a Nexus link with a Nexus key set.
function hasDownload(row) { return !row.isProgram && (row.urlKind === 'github' || row.urlKind === 'folder' || (row.urlKind === 'nexus' && nexusKeySet)); } // a program is never fetched
// A listed program (lib/program-listings.json): its one button opens the listing's download page; nothing is downloaded or installed.
function programButton(row) {
    const url = /^https:\/\//i.test(webUrl(row.externalUrl)) ? webUrl(row.externalUrl) : ''; // only an https address
    return url ? `<button data-action="open-link"${visitAttr(row)} data-url="${escapeHtml(url)}">Open download page</button>` : '';
}
// "I have this" (queue: programs-like-multiproxy-can-be-marked-i-have-this-so-modpacer-watches-them-for-updates): a program is not in Vortex, so the person says
// they have it and which version; ModPacer then watches it for updates. The question sits inside the row; nothing is saved until Save or The latest.
const haveAsking = new Map(); // program id -> what has been typed so far
function haveQuestion(row) {
    if (!row.isProgram || !haveAsking.has(row.id)) return '';
    const id = escapeHtml(row.id);
    const latest = row.latestVersion ? `<button class="primary" data-action="have-latest" data-id="${id}">The latest (${escapeHtml(row.latestVersion)})</button>` : '';
    return `<div class="ni-same"><span class="ni-same-q">Which version do you have?</span><span class="ni-same-btns">${latest}<input type="text" class="have-input" data-id="${id}" value="${escapeHtml(haveAsking.get(row.id))}" size="10" maxlength="40" spellcheck="false" aria-label="Version"><button class="btn-muted" data-action="have-save" data-id="${id}">Save</button><button class="btn-muted" data-action="have-cancel" data-id="${id}">Cancel</button></span></div>`;
}
async function programHaveCall(id, what, body) {
    let state = null;
    try { state = await api('POST', `/api/plugins/${encodeURIComponent(id)}/${what}`, body || {}); } catch { state = null; }
    if (!state) { try { state = await api('GET', '/api/state'); } catch { state = null; } }
    if (state) renderPlugins(state);
}
function programNote(row) { return row.programLine ? `<div class="prog-note">${escapeHtml(row.programLine)}</div>` : ''; }
function installableRows(rows) {
    return (rows || []).filter((r) => r.notInstalled && !r.unverifiedExcluded && !r.dummyMaster && r.status === 'update_available' && hasDownload(r) && !(currentManager === 'mo2' && isFolderMod(r)) && !r.sameAs && !r.notRegisteredYet); // a mod ModPacer is asking about is never part of a bulk install
}
// A Hub listing whose name is close to a mod already in Vortex (lib/vortex-name-match.js): asked once, under the description.
function sameAsLine(row) {
    if (!row.sameAs) return '';
    const off = batchRunning || installAllBusy || sameAsBusy.has(row.id) ? ' disabled' : '';
    return `<div class="ni-same"><span class="ni-same-q">Is this the same as &ldquo;${escapeHtml(row.sameAs.vortexName)}&rdquo;, which you already have in ${lastRenderedState && lastRenderedState.modManager === 'mo2' ? 'Mod Organizer 2' : 'Vortex'}?</span>`
        + `<span class="ni-same-btns"><button class="btn-muted" data-action="same-no" data-id="${escapeHtml(row.id)}"${off}>No, different</button>`
        + `<button data-action="same-yes" data-id="${escapeHtml(row.id)}"${off}>Yes, same mod</button></span></div>`;
}
const sameAsBusy = new Set();
// "Is this a dummy master (stub)?" (lib/dummy-master.js): a mod that is only an empty placeholder plugin asks once, inside its own row; Yes leaves it out, and the row then
// sits under Mods not installed with one line and a way back. Success is silent.
const dummyBusy = new Set();
function dummyAskLine(row) {
    if (!row.askDummy) return '';
    const off = batchRunning || dummyBusy.has(row.id) ? ' disabled' : '';
    const id = escapeHtml(row.id);
    return `<div class="ni-same" style="grid-column:1 / -1"><span class="ni-same-q">Is this an empty placeholder (dummy master)?</span>`
        + `<span class="ni-same-btns"><button class="btn-muted" data-action="dummy-no" data-id="${id}"${off}>No, it's the real deal</button>`
        + `<button data-action="dummy-yes" data-id="${id}"${off}>Yes, exclude it</button></span></div>`;
}
// An excluded mod's row in the Excluded section: name, author, the icons and the "..." menu (Include again only); no line about being excluded (the group says it); the reason as a muted line only where there is one.
function renderExcludedRow(row) {
    const word = row.excludedWord ? `<div class="ni-more"><div class="muted">${escapeHtml(row.excludedWord)}</div></div>` : '';
    return `<div class="row${modCovers.rowClass()}" data-row-id="${escapeHtml(row.id)}">
        <div><div class="name">${escapeHtml(row.title)}${nsfwPill(row)}</div><div class="meta">${row.author ? escapeHtml(row.author) : '&nbsp;'}</div>${countsLine(row)}</div>
        <div><div class="ver">&nbsp;</div></div>
        <div class="right">${rowIconsHtml(row)}</div>
        ${word}
        ${modCovers.thumbHtml(row)}
    </div>`;
}
async function answerDummy(id, answer) {
    if (dummyBusy.has(id)) return;
    dummyBusy.add(id);
    if (lastRenderedState) renderPlugins(lastRenderedState);
    let state = null;
    try { state = await api('POST', `/api/plugins/${encodeURIComponent(id)}/dummy-master`, { answer }); } catch { state = null; }
    dummyBusy.delete(id);
    if (!state) { try { state = await api('GET', '/api/state'); } catch { state = null; } }
    if (state) renderPlugins(state);
}
// Exclude (the "..." menu) and Include again (the Excluded section): saved at once, no message; the page redraws from the answer.
async function excludeOrInclude(what, id) {
    let state = null;
    try { state = await api('POST', `/api/plugins/${encodeURIComponent(id)}/${what}`); } catch { state = null; }
    if (!state) { try { state = await api('GET', '/api/state'); } catch { state = null; } }
    if (state) renderPlugins(state);
}
async function answerSameAs(id, answer) {
    if (sameAsBusy.has(id)) return;
    sameAsBusy.add(id);
    if (lastRenderedState) renderPlugins(lastRenderedState);
    let state = null;
    try { state = await api('POST', `/api/plugins/${encodeURIComponent(id)}/same-as`, { answer }); } catch { state = null; }
    sameAsBusy.delete(id);
    if (!state) { try { state = await api('GET', '/api/state'); } catch { state = null; } }
    if (state) renderPlugins(state);
}
function requiresLine(row) {
    const names = row.requires || [];
    if (names.length === 0) return '';
    const list = names.map((n) => `<b>${escapeHtml(n)}</b>`).join(', ');
    return `<div class="req-warn">&#9888;&#65039; Requires ${list}. Install ${names.length === 1 ? 'it' : 'them'} before this mod.</div>`;
}
function notInstalledAction(row) {
    if (row.unverifiedExcluded) return ''; // excluded although installed: nothing to download or install
    if (trackedHeld(row)) return trackedHeldAction(row); // needs confirmation / can't read: only the page, never Install
    if (row.isProgram) { const b = programButton(row); return b || `<button class="btn-muted" data-action="have-open" data-id="${escapeHtml(row.id)}">I have this</button>`; } // "I have this" is in the "..." menu; a button only when there is no download page button
    if (row.notRegisteredYet) return ''; // its files are already there; nothing to download, the line under the name says what to do
    const mo2 = currentManager === 'mo2';
    const idAttr = `data-id="${escapeHtml(row.id)}"`;
    const inProgress = rowState.inProgressView(row);
    if (inProgress) return statHtml('info', escapeHtml(inProgress.label)) + (inProgress.bar != null ? `<div class="bar"><i style="width:${inProgress.bar}%"></i></div>` : '');
    if (installingIds.has(row.id) && row.status === 'update_available') return `${statHtml('info', isFolderMod(row) ? 'Copying\u2026' : 'Downloading\u2026')}<div class="bar busy"><i></i></div>`;
    if (row.status === 'downloaded') {
        const work = updateWorkHtml(row);
        if (work) return work;
        if (mo2) return statHtml('ok', isFolderMod(row) ? 'Copied' : 'Downloaded');
        if (row.fomodMismatch || (row.isFomod && row.updatePreview)) return `<button class="primary" data-action="open-wizard" ${idAttr}${batchRunning ? ' disabled' : ''}>Install</button>`;
        if (row.updatePreview) return `<button class="primary" data-action="update" ${idAttr}${batchRunning ? ' disabled' : ''}>Install</button>`;
        return noUpdateLine(row);
    }
    if (!mo2 && row.status === 'needs_you' && row.releaseChoice) return updateWorkHtml(row) || pickRowParts(row).action;
    if (row.status === 'needs_you' || (row.urlKind === 'nexus' && !nexusKeySet)) {
        if (!mo2) return importButton(row);
        return webUrl(row.externalUrl) ? `<button data-action="open-link"${visitAttr(row)} data-url="${escapeHtml(webUrl(row.externalUrl))}">Open on Nexus</button>` : '';
    }
    if (!hasDownload(row)) return ''; // neither GitHub nor Nexus: only the Mod page link
    const off = downloadFolderMissing || batchRunning || installAllBusy;
    const title = downloadFolderMissing ? ' title="Pick a download folder in Settings first"' : '';
    return mo2
        ? `<button class="primary" data-action="download" ${idAttr}${off ? ' disabled' : ''}${title}>${isFolderMod(row) ? 'Get' : 'Download'}</button>`
        : `<button class="primary" data-action="install-new" ${idAttr}${off ? ' disabled' : ''}${title}>Install</button>`;
}
function renderNotInstalledRow(row) {
    const metaBits = [row.author ? escapeHtml(row.author) : null, trackedMeta(row)].filter(Boolean);
    const err = row.error ? `<div class="changes" style="color:var(${row.errorWarn ? '--status-warning' : '--status-error'})">${boldCheckNow(escapeHtml(row.error))}</div>` : '';
    const tag = row.tagline ? `<div class="tagline">${escapeHtml(row.tagline)}</div>` : '';
    const req = requiresLine(row);
    const same = sameAsLine(row);
    const reg = row.notRegisteredYet ? `<div class="req-warn">&#9888;&#65039; ${escapeHtml(row.notRegisteredYet)}</div>` : '';
    const desc = modCovers.descSlot(row);
    const prog = programNote(row);
    const have = haveQuestion(row);
    const trk = trackedLine(row);
    const vortexNeeds = currentManager !== 'mo2' && row.status === 'needs_you' && !row.isProgram;
    const pick = vortexNeeds && row.releaseChoice ? pickRowParts(row).below : '';
    const imp = (vortexNeeds && !row.releaseChoice && row.urlKind === 'nexus' ? `<div class="changes">${NEXUS_IMPORT_LINE}</div>` : '') + pick + importPathLine(row);
    const more = (tag || desc || req || same || reg || prog || have || trk || imp) ? `<div class="ni-more">${tag}${desc}${prog}${reg}${req}${same}${have}${trk}${imp}</div>` : '';
    const action = notInstalledAction(row);
    const newDate = row.isNew ? formatReleaseDate(row.firstPublished) : ''; // a New mod shows the day it was first published on the Hub
    const newStatus = row.isNew && !/class="st"/.test(action) ? statHtml('info', 'New') : ''; // the status word, unless the row is already showing its own (Downloading...)
    return `<div class="row${modCovers.rowClass()}" data-row-id="${escapeHtml(row.id)}">
        <div><div class="name">${escapeHtml(row.title)}${nsfwPill(row)}</div><div class="meta">${metaBits.join(' &middot; ') || '&nbsp;'}</div>${countsLine(row)}</div>
        <div><div class="ver">${verWith(row.latestVersion || '?', row.latestVariant)}</div>${newDate ? `<div class="dt">${escapeHtml(newDate)}</div>` : ''}</div>
        <div class="right">${rowIconsHtml(row)}${newStatus}${action}${githubCurrentHtml(row)}</div>
        ${more}${err}
        ${modCovers.thumbHtml(row)}
    </div>`;
}
// "New" (queue: a-new-section-above-updates-shows-mods-just-added-to-the-hub): Hub mods added since ModPacer last counted them. Same rows as Mods not installed;
// nothing at all (no empty section, no message) when there are none. Newest first, as the server ordered them.
function newSectionHtml(newRows, totalCount) {
    if (newRows.length === 0) return '';
    return sectionHtml('new', 'New', searchTerms.length > 0 ? `${newRows.length} of ${totalCount}` : String(newRows.length), newRows, '', newRows.map(renderNotInstalledRow).join(''));
}
// Tells the server once which New mods the page drew, so the next check or start moves them to Mods not installed. Only a visible page counts, and never
// the quiet reads made while an update runs; an id is reported once (a failed report is tried again on the next paint).
const reportedNew = new Set();
let lastStateQuiet = false;
function reportNewShown(ids) {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (lastStateQuiet) return;
    const fresh = ids.filter((id) => !reportedNew.has(id));
    if (fresh.length === 0) return;
    fresh.forEach((id) => reportedNew.add(id));
    api('POST', '/api/hub-shown', { ids: fresh }).catch(() => { fresh.forEach((id) => reportedNew.delete(id)); });
}
document.addEventListener('visibilitychange', () => { if (lastRenderedState && document.visibilityState !== 'hidden') renderPlugins(lastRenderedState); });
function notInstalledSectionHtml(state, niRows, totalCount) {
    const searching = searchTerms.length > 0;
    if (searching && niRows.length === 0) return ''; // a section with no match is not shown
    if (state.notInstalledState === 'unreadable') {
        return sectionHtml('notinstalled', 'Mods not installed', '', [], '', `<div class="note">The Hub's list couldn't be read right now.</div>`);
    }
    const mo2 = state.modManager === 'mo2';
    const eligible = installableRows(niRows);
    const installAllHtml = eligible.length > 0 && !searching
        ? `<button class="primary" id="installAllBtn" data-action="install-all"${downloadFolderMissing || batchRunning || installAllBusy ? ' disabled' : ''}${downloadFolderMissing ? ' title="Pick a download folder in Settings first"' : ''}>${mo2 ? 'Download all' : 'Install all'} (${eligible.length})</button>`
        : '';
    const skipNote = installSkipNote.length > 0
        ? `<div class="note">Not installed this time: ${installSkipNote.map((s) => `${escapeHtml(s.title)} (${escapeHtml(s.why)})`).join('; ')}.</div>`
        : '';
    let body;
    if (niRows.length === 0) body = `<div class="note">Every mod in the Hub that ModPacer handles is installed.</div>`;
    else body = skipNote + niRows.map(renderNotInstalledRow).join('');
    if (!state.showAdultNotInstalled && niRows.length > 0) body = `<div class="note">Adult (NSFW) listings are hidden. You can turn them on in Settings.</div>` + body;
    return sectionHtml('notinstalled', 'Mods not installed', searching ? `${niRows.length} of ${totalCount}` : String(niRows.length), niRows, installAllHtml, body);
}

// SkyrimNet could not be found: one warning line, what was looked at, what ModPacer needs, and a way to point at it by hand.
function renderSkyrimNetNotFound(search) {
    const box = $('skyrimNetNotFound');
    if (!search) { box.style.display = 'none'; box.innerHTML = ''; return; }
    let pickLine = `<div><button data-action="pick-skyrimnet">Choose the SkyrimNet folder&hellip;</button></div>`;
    const off = search.switchedOff || [];
    const offLine = off.length
        ? `<div class="req-warn">&#9888;&#65039; Turn on <code>${escapeHtml(off[0])}</code> in Mod Organizer 2, or choose the folder below.</div>`
          + (off.length > 1 ? `<div class="muted">Several mods: <code>${escapeHtml(off[0])}</code> and ${off.length - 1} more.</div>` : '')
        : '';
    let snPaths;
    if (currentPlatform === 'win32') snPaths = '<code>overwrite\\SKSE\\Plugins\\SkyrimNet</code> or <code>Stock Game\\Data\\SKSE\\Plugins\\SkyrimNet</code>';
    // The places it looked in are in the log (every one, with what it found there), not on the screen.
    box.innerHTML = `&#9888;&#65039; ModPacer couldn't find <code>SkyrimNet</code>.`
        + (search.chosenProblem ? `<div>&#9888;&#65039; That folder doesn't look like <code>SkyrimNet</code> (${escapeHtml(search.chosenProblem.why)}).</div>` : '')
        + offLine
        + `<div>Choose the folder that has it, often ${snPaths}.</div>`
        + pickLine;
    box.style.display = 'block';
}


// The SkyrimNet folder box is an override and stays empty while ModPacer finds SkyrimNet by itself; its grey placeholder says where it found it.
function paintSkyrimNetFound() {
    const el = $('skyrimNetFolderInput');
    if (!el) return;
    const dir = lastRenderedState && lastRenderedState.skyrimNetDir;
    el.placeholder = !el.value && dir ? `Auto-detected: ${dir}` : '';
}
// ---- The sort choice above the list (queue: the-mod-list-can-be-sorted-by-name): Default order / Name A to Z / Name Z to A, kept in the settings.
let modSort = 'list', sortLoaded = false;
const SORT_CHOICES = [['list', 'Default order'], ['az', 'Name A to Z'], ['za', 'Name Z to A']];
function paintSortRow(show) {
    const el = $('sortRow');
    el.style.display = show ? '' : 'none';
    el.querySelectorAll('[data-sort]').forEach((s) => {
        const on = s.dataset.sort === modSort;
        s.classList.toggle('on', on);
        s.setAttribute('aria-pressed', String(on));
    });
}
function chooseSort(mode) {
    if (mode === modSort || !SORT_CHOICES.some((c) => c[0] === mode)) return;
    modSort = mode;
    sortLoaded = true;
    if (lastRenderedState) renderPlugins(lastRenderedState); // the same rows, in the new order
    api('POST', '/api/settings', { modListSort: mode }).catch(() => { /* the order still holds for this visit */ });
}
document.addEventListener('click', (e) => {
    const s = e.target.closest ? e.target.closest('#sortRow [data-sort]') : null;
    if (s) chooseSort(s.dataset.sort);
});
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const s = e.target && e.target.closest ? e.target.closest('#sortRow [data-sort]') : null;
    if (s && e.target === s) { e.preventDefault(); chooseSort(s.dataset.sort); }
});
// ---- The search box on the Sort by line: a live filter of the lists (queue: a-search-box-on-the-sort-by-line-type-to-find-a-mod).
// Client-side only: the typed text is matched against the page's own data, never saved and never sent anywhere.
let searchTimer = null;
function applySearch() {
    const input = $('modSearch');
    const terms = window.modSearch.words(input.value);
    $('modSearchClear').hidden = input.value === '';
    if (terms.join(' ') === searchTerms.join(' ')) return;
    searchTerms = terms;
    searchOpen = {}; // every section with a match opens by itself; the sections the person had are kept in sectionState
    if (lastRenderedState) renderPlugins(lastRenderedState);
}
function setSearch(text) {
    clearTimeout(searchTimer);
    $('modSearch').value = text;
    applySearch();
}
document.addEventListener('input', (e) => { const el = e.target; if (el && el.classList && el.classList.contains('have-input')) haveAsking.set(el.dataset.id, el.value); });
$('modSearch').addEventListener('input', () => {
    $('modSearchClear').hidden = $('modSearch').value === '';
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applySearch, 120);
});
$('modSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('modSearch').value !== '') { e.preventDefault(); setSearch(''); }
});
$('modSearchClear').addEventListener('click', () => { setSearch(''); $('modSearch').focus(); });
document.addEventListener('keydown', (e) => { // / anywhere on the page (not inside a field) jumps to the box
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if ($('sortRow').style.display === 'none' || $('main').style.display === 'none') return;
    e.preventDefault();
    $('modSearch').focus();
});
function renderPlugins(state) {
    closeRowMenu(false); // a redraw replaces the row the menu belongs to
    appliedSeq = ++stateSeq; // anything asked for before this paint is older than it
    lastRenderedState = state;
    paintSkyrimNetFound();
    liveProgress = state.updateProgress || {};
    renderDeployLine(state);
    downloadFolderMissing = !!state.downloadFolderMissing;
    // Check now waits for setup to finish (queue: first-run-setup-steps, 2026-10-03).
    $('checkNowBtn').disabled = !!state.needsSetup;
    renderSetupBanner(state);
    const notFound = !state.needsSetup && state.error && state.skyrimNetSearch ? state.skyrimNetSearch : null;
    renderSkyrimNetNotFound(notFound);
    if (state.error || state.needsSetup) {
        $('topError').style.display = state.needsSetup || notFound ? 'none' : 'block';
        $('topError').textContent = state.needsSetup || notFound ? '' : state.error;
        $('summary').innerHTML = '';
        $('gatherText').textContent = '';
        $('pluginList').innerHTML = '';
        $('sortRow').style.display = 'none';
        $('subtitle').textContent = '';
        renderDownloadFolderBanner(false);
        renderVortexHelperBanner(null);
        renderHelperNotInstalledBanner(null);
        return;
    }
    $('topError').style.display = 'none';
    renderDownloadFolderBanner(downloadFolderMissing);
    renderVortexHelperBanner(state.modManager !== 'vortex' ? null : (vortexLostNotice ? 'vortex_running_helper_unreachable' : state.vortexHelperState));
    renderHelperNotInstalledBanner(state);

    modCovers.configure({ show: state.showModPictures, adult: state.showAdultNotInstalled });
    const allRows = state.rows || [];
    const rows = allRows.filter((r) => !r.notInstalled && !r.disabledMod); // the mods found in the SkyrimNet install; the not-installed listings have their own section
    const disabledRows = allRows.filter((r) => r.disabledMod); // switched off in the mod manager, with "Ignore disabled mods" on: their own section, never counted or checked
    // Every excluded mod lives in the Excluded section: the listings excluded while not installed (the server sends them apart), an installed mod the person excluded, a dummy master.
    const excludedAll = allRows.filter((r) => r.unverifiedExcluded || r.dummyMaster).concat(state.excludedRows || []).map((r) => ({ ...r, inExcluded: true, excludedWord: r.dummyMaster ? 'Placeholder mod' : (r.excludedReason === 'unverified' ? 'Installed, not verified' : '') }));
    const newRows = allRows.filter((r) => r.notInstalled && r.isNew && !r.unverifiedExcluded && !r.dummyMaster); // already in the server's order: newest first
    const niRows = allRows.filter((r) => r.notInstalled && !r.isNew && !r.unverifiedExcluded && !r.dummyMaster);
    nexusKeySet = !!state.nexusKeySet;
    currentManager = state.modManager;
    currentPlatform = state.platform || 'win32';
    $('subtitle').textContent = state.lastCheckedAt
        ? `Last checked ${new Date(state.lastCheckedAt).toLocaleTimeString()} · ${rows.filter((r) => !r.iHaveThis).length} ${plural(rows.filter((r) => !r.iHaveThis).length, 'mod', 'mods')} found in your SkyrimNet install`
        : 'Not checked yet.';

    // The sort the player chose: the first state read sets it; after that only the player's own press changes it.
    if (!sortLoaded) { sortLoaded = true; modSort = state.modListSort === 'az' || state.modListSort === 'za' ? state.modListSort : 'list'; }
    const sortRows = (list, group) => (modSort === 'list' ? rowState.sortGroup(list, group) : rowState.sortByName(list, modSort));
    const updates = sortRows(rows.filter(window.setupFlow.isWaitingUpdate), 'updates');
    const needsYou = sortRows(rows.filter((r) => r.status === 'needs_you' && !r.releaseChoice), 'needsYou');
    const upToDate = sortRows(rows.filter((r) => r.status === 'up_to_date' || r.status === 'unknown_version' || r.status === 'updated' || r.status === 'deployed'), 'upToDate');
    const notOnHub = sortRows(rows.filter((r) => r.status === 'not_on_hub'), 'notOnHub');
    const leftHub = sortRows(rows.filter((r) => r.status === 'left_hub'), 'notOnHub'); // had a Hub entry that is gone: drawn first inside Not on the Hub (one section, one count), counted in no tile and not in Up to date
    const notOnHubAll = leftHub.concat(notOnHub); // the mods that left first, then the never-listed ones, each in its own order
    const disabledSorted = modSort === 'list' ? rowState.sortGroup(disabledRows, 'disabled') : rowState.sortByName(disabledRows, modSort);
    const niCounted = niRows; // excluded mods are not in niRows: they are counted in the Excluded pill and section only
    const excludedSorted = modSort === 'list' ? excludedAll.slice().sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'en', { sensitivity: 'base' })) : rowState.sortByName(excludedAll, modSort);
    const niSorted = modSort === 'list' ? niRows : rowState.sortByName(niRows, modSort);
    // While ModPacer is still gathering, every pill shows "?" in its own number colour instead of a count that could still shift (director, 2026-12-03),
    // and the list card stays hidden until the real counts are in (then it appears whole; a later Check now keeps it on screen).
    const gathering = gatheringCounts(state, rows, autoCheckPending, listShownOnce);
    const updatingNow = batchRunning || singleUpdating || installingIds.size > 0 || Object.keys(liveProgress).length > 0 || allRows.some((r) => r.status === 'queued' || r.status === 'downloading');
    const listWaits = listWaitsForCounts(state, rows, autoCheckPending, updatingNow, listShownOnce);
    paintSortRow(allRows.length > 0 && !listWaits);

    // Every tile goes to its section (queue: every-summary-tile-goes-to-its-section); one with nothing to go to is plain, with no pointer or hover text.
    const tile = (cls, target, hint, count, label) => {
        const n = gathering ? '?' : count;
        return target
            ? `<div class="stat ${cls} go" data-action="goto-section" data-target="${target}" role="button" tabindex="0" title="${hint}"><div class="n">${n}</div><div class="l">${label}</div></div>`
            : `<div class="stat ${cls}"><div class="n">${n}</div><div class="l">${label}</div></div>`;
    };
    const upToDateCount = upToDate.filter((r) => !r.vortexWaiting && !r.versionUnconfirmed).length + notOnHub.length;
    chooseStartupSection(updates.length, upToDate.length, niCounted.length, startupCheckComplete(state, rows), newRows.length); // the same counts the section headers show
    $('summary').innerHTML = [
        newRows.length > 0 ? tile('new', 'new', 'Show the mods that are new on the Hub', newRows.length, 'New') : '',
        tile('upd', updates.length > 0 ? 'updates' : '', 'Show the mods that have updates', updates.length, `${plural(updates.length, 'Update', 'Updates')} ready`),
        tile('nx', needsYou.length > 0 ? 'nexus' : '', 'Show the mods that need you', needsYou.filter((r) => !r.linkOutOfDate).length, 'Needs you'),
        tile('ok', upToDate.length > 0 ? 'uptodate' : (notOnHubAll.length > 0 ? 'nothub' : ''), 'Show the mods that are up to date', upToDateCount, 'Up to date'),
        disabledRows.length > 0 ? tile('dis', 'disabled', 'Show your disabled mods', disabledRows.length, 'Disabled') : '', // only with Ignore disabled mods on and at least one disabled mod
        state.notInstalledState === 'unreadable' ? '' : tile('ni', 'notinstalled', 'Show the mods that are not installed', niCounted.length, 'Not installed'),
        excludedAll.length > 0 ? tile('exc', 'excluded', 'Show your excluded mods', excludedAll.length, 'Excluded') : '', // never drawn at zero
    ].join('');

    // One legend for the whole page, under the summary tiles, so it is there even when every section is closed.
    $('legendLine').innerHTML = legendHtml(allRows);
    $('gatherText').textContent = gatherLineText(state, rows, autoCheckPending, listShownOnce);
    syncGatherTitle(); // one fixed line that keeps its space (UX principle 19); on a narrow window the full text is the hover
    $('gatherLine').classList.toggle('waiting', gathering); // body text while the pills say "?"; the + read line stays muted

    const pendingDownloadCount = rows.filter((r) => r.status === 'update_available' && !r.isProgram && !r.noDownload && !isFolderMod(r)).length;
    const searching = searchTerms.length > 0 && allRows.length > 0;
    $('downloadAllBtn').style.display = pendingDownloadCount > 0 && !searching ? '' : 'none'; // the bulk buttons act on the whole list, so they step aside while a search is on
    $('downloadAllBtn').textContent = `Download all (${pendingDownloadCount})`;
    $('downloadAllBtn').disabled = downloadFolderMissing;
    $('downloadAllBtn').title = downloadFolderMissing ? 'Pick a download folder in Settings first' : '';
    $('openDownloadFolderBtn').disabled = downloadFolderMissing;
    $('openDownloadFolderBtn').title = downloadFolderMissing ? 'Pick a download folder in Settings first' : '';

    const updateAllCount = updatableRows(rows).length;

    // The search: each list shows only its matches (the tiles above and the engine keep the full counts).
    const terms = searching ? searchTerms : [];
    const shown = (list) => window.modSearch.filter(list, terms);
    const fUpdates = shown(updates), fNeedsYou = shown(needsYou), fUpToDate = shown(upToDate), fNotOnHub = shown(notOnHubAll), fNi = shown(niSorted), fNew = shown(newRows), fDisabled = shown(disabledSorted), fExcluded = shown(excludedSorted);
    const ofText = (f, all) => (searching ? `${f.length} of ${all.length}` : String(all.length));
    let html = newSectionHtml(fNew, newRows.length);
    if (fUpdates.length > 0) {
        let updateAllHtml = '';
        if (updateAllCount > 0 && !searching) {
            const disabledAttr = downloadFolderMissing ? 'disabled title="Pick a download folder in Settings first"' : (batchRunning ? 'disabled' : '');
            updateAllHtml = `<button class="primary" id="updateAllBtn" data-action="update-all" ${disabledAttr}>Update all (${updateAllCount})</button>`;
        }
        html += sectionHtml('updates', 'Updates', ofText(fUpdates, updates), fUpdates, updateAllHtml, fUpdates.map(renderRow).join(''));
    }
    if (fNeedsYou.length > 0) html += groupHeader('Needs you', fNeedsYou, 'nexus') + fNeedsYou.map(renderRow).join('');
    if (fUpToDate.length > 0) html += sectionHtml('uptodate', 'Up to date', ofText(fUpToDate, upToDate), fUpToDate, '', fUpToDate.map(renderRow).join(''));
    if (fNotOnHub.length > 0) html += sectionHtml('nothub', 'Not on the Hub', ofText(fNotOnHub, notOnHubAll), fNotOnHub, '', fNotOnHub.map(renderRow).join('')); // closed until the person opens it; nothing drawn when there are none
    if (fDisabled.length > 0) html += sectionHtml('disabled', 'Disabled', ofText(fDisabled, disabledSorted), fDisabled, '', fDisabled.map(renderRow).join('')); // closed until the person opens it; nothing drawn when there are none
    html += notInstalledSectionHtml(state, fNi, niSorted.length);
    if (fExcluded.length > 0) html += sectionHtml('excluded', 'Excluded', ofText(fExcluded, excludedSorted), fExcluded, '', fExcluded.map(renderExcludedRow).join('')); // the last section, closed until the person opens it; nothing drawn when there are none
    if (searching && html === '') html = `<p class="muted">No mods found.</p>`;
    // Before the very first check, this card would otherwise just be an empty box (director, from
    // a live screenshot, 2026-09-30: "Not checked yet.", three zeros, and nothing underneath) --
    // a quiet nudge toward the one thing that actually fixes it. Never shown once a real check has
    // ever completed (state.lastCheckedAt set), including one that genuinely found zero plugins.
    if (rows.length === 0 && !state.lastCheckedAt) {
        html = (autoCheckPending || state.checking) ? `<p class="muted">Checking for updates&hellip;</p>` : `<p class="muted">Click <b>Check now</b> to look for mod updates.</p>`;
    }
    if (listWaits) html = ''; // the whole card is hidden: "Checking for updates…" is on the status line in the top card
    $('pluginList').innerHTML = html;
    $('listCard').hidden = listWaits;
    if (!listWaits) listShownOnce = true;
    if (fNew.length > 0 && !listWaits) reportNewShown(fNew.map((r) => r.id));
    modCovers.afterPaint($('pluginList')); // fills the descriptions already known and starts watching what is on screen; nothing is asked for until a row is seen

    // Also keep looking while a row is waiting on a Vortex that is still starting, or a downloaded row has no answer yet, so it flips to Update by itself.
    const stillWorking = batchRunning || singleUpdating || installingIds.size > 0 || state.trackedReading || Object.keys(liveProgress).length > 0 || allRows.some((r) => r.status === 'queued' || r.status === 'downloading') || rows.some((r) => r.vortexWaiting) || state.vortexRetrying || state.vortexHelperState === 'vortex_running_helper_unreachable' || state.checking;
    const every = pollEveryMs(stillWorking, allRows);
    if (every !== pollEvery) {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = every ? setInterval(pollTick, every) : null;
        pollEvery = every;
    }
}

let stateSeq = 0, appliedSeq = 0, pollBusy = false;
async function refreshState({ ordered = false } = {}) { // ordered: the timer's poll, which must never paint over something newer
    const busyBefore = batchRunning || singleUpdating;
    const seq = ++stateSeq;
    const state = await api('GET', '/api/state');
    // A reply that was asked for while an update was running and arrives after it ended is out of date: whoever ended it refreshes itself.
    if (busyBefore !== (batchRunning || singleUpdating)) return;
    // Replies can arrive out of order when Vortex is slow: an older one never paints over a newer one that already did.
    if (ordered && seq < appliedSeq) return;
    renderPlugins(state);
}
// The timer's own refresh: never a second one while the last is still waiting.
function pollTick() {
    if (pollBusy) return;
    pollBusy = true;
    refreshState({ ordered: true }).catch(() => {}).finally(() => { pollBusy = false; });
}

$('checkNowBtn').addEventListener('click', async () => {
    $('checkNowBtn').disabled = true;
    vortexLostNotice = false;
    dropLeftover();
    // A fresh check picks the open section again, like the start-up one: updates first, up to date closed (the person's own folding from before does not carry over).
    sectionsDecided = false;
    sectionState = { ...SECTION_DEFAULTS };
    // Vortex chosen, Helper installed, Vortex closed: ask to start it first (re-armed by this click).
    // Cancel just carries on with the normal check, exactly as when Vortex isn't open.
    await startVortexFlow.prompt({ rearm: true, blocked: modManagerPopupOpen() });
    // The "click Check now" hint disappears the moment a check actually starts, not only once
    // results land -- it would be a strange thing to still be telling the player to do right as
    // they're doing it.
    $('pluginList').innerHTML = `<p class="muted">Checking for updates&hellip;</p>`;
    try {
        const state = await api('POST', '/api/check', { force: true });
        renderPlugins(state);
    } catch (e) {
        $('topError').style.display = 'block';
        $('topError').textContent = e.message;
        // The check never actually completed -- show whatever's really true server-side (the
        // "Checking..." message above must not just sit there forever) rather than guessing.
        refreshState();
    } finally {
        $('checkNowBtn').disabled = false;
    }
});

$('downloadAllBtn').addEventListener('click', async () => {
    dropLeftover();
    const state = await api('GET', '/api/state');
    const pending = (state.rows || []).filter((r) => r.status === 'update_available' && !r.notInstalled && !r.isProgram && !r.noDownload && !isFolderMod(r)); // the not-installed listings have their own Install; a folder mod has nothing to download
    await Promise.all(pending.map((r) => api('POST', `/api/plugins/${encodeURIComponent(r.id)}/download`, { how: 'download-all' })));
    refreshState();
});

// One button for the whole folder, replacing the earlier per-row "Show in folder" link (director,
// from a live screenshot: it rendered in the browser's own default blue/underlined style, not the
// theme, and repeated the same thing on every row once several updates shared one folder).
$('openDownloadFolderBtn').addEventListener('click', async () => {
    try {
        await api('POST', '/api/open-download-folder');
    } catch (err) {
        alert(err.message);
    }
});

// Opens the folder that holds the log (update.log) in Explorer, to send us when something goes wrong. Same pattern as the download folder.
$('openLogFolderBtn').addEventListener('click', async () => {
    try {
        await api('POST', '/api/open-log-folder');
    } catch (err) {
        alert(err.message);
    }
});

// Tells the plugins page a mod's own page was opened (the Mod page arrow, Open on Nexus). Fire and forget: never awaited, never shown, never blocks
// the link. The server ignores a second click on the same mod within 10 seconds, and does nothing when the Settings switch is off.
function sendVisit(id) {
    if (!id) return;
    try { modpacerFetch(`/api/plugins/${encodeURIComponent(id)}/visit`, { method: 'POST', keepalive: true }).catch(() => {}); } catch { /* the link still opens */ }
}
document.addEventListener('click', (e) => {
    const a = e.target.closest ? e.target.closest('a[data-visit-id]') : null;
    if (a) sendVisit(a.dataset.visitId); // no preventDefault: the browser opens the page itself
});

document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    if (action !== 'row-menu' && el.closest('.row-menu')) closeRowMenu(false); // choosing any menu item closes the menu
    if (action === 'download') {
        e.preventDefault();
        dropLeftover();
        await api('POST', `/api/plugins/${encodeURIComponent(el.dataset.id)}/download`);
        refreshState();
    } else if (action === 'folder-update') {
        e.preventDefault();
        await folderUpdateClick(el.dataset.id);
    } else if (action === 'import-file') {
        e.preventDefault();
        await importFileClick(el.dataset.id);
    } else if (action === 'import-typed') {
        e.preventDefault();
        await importFileClick(el.dataset.id, { path: importTyping.get(el.dataset.id) || '' });
    } else if (action === 'import-cancel') {
        e.preventDefault();
        importTyping.delete(el.dataset.id);
        if (lastRenderedState) renderPlugins(lastRenderedState);
    } else if (action === 'choose-file') {
        e.preventDefault();
        pickOpen.add(el.dataset.id);
        if (lastRenderedState) renderPlugins(lastRenderedState);
    } else if (action === 'update-chosen') {
        e.preventDefault();
        await updateChosenClick(el.dataset.id);
    } else if (action === 'get-extra') {
        e.preventDefault();
        await getExtraClick(el.dataset.id, el.dataset.name);
    } else if (action === 'forget-file-choice') {
        e.preventDefault();
        try { await api('POST', `/api/plugins/${encodeURIComponent(el.dataset.id)}/forget-file-choice`); } catch { /* the row stays as it was */ }
        refreshState();
    } else if (action === 'open-link') {
        e.preventDefault();
        sendVisit(el.dataset.visitId); // the count goes out in the background; the page opens right now, from this click
        const target = webUrl(el.dataset.url);
        if (target) window.open(target, '_blank', 'noopener,noreferrer');
    } else if (action === 'open-helper-zip') {
        e.preventDefault();
        await openHelperZipClick();
    } else if (action === 'finish-setup') {
        e.preventDefault();
        const setup = lastRenderedState && lastRenderedState.setup;
        await setupUi.open({ step: setup && setup.step ? setup.step : 1 });
    } else if (action === 'pick-skyrimnet') {
        e.preventDefault();
        const { path } = await api('POST', '/api/settings/browse-folder', { title: 'Choose the SkyrimNet folder (the one with a config folder inside)' });
        if (!path) return;
        await api('POST', '/api/settings', { skyrimNetFolder: path });
        loadTheme();
        renderPlugins(await api('POST', '/api/check', { force: false }));
    } else if (action === 'goto-settings') {
        e.preventDefault();
        document.querySelector('.tab[data-tab="settings"]').click();
    } else if (action === 'toggle-changes') {
        e.preventDefault();
        const target = $(el.dataset.target);
        if (!target) return;
        const collapsed = target.classList.toggle('ch-collapsed');
        el.textContent = collapsed ? 'Show more' : 'Show less';
        if (el.dataset.id != null) { if (collapsed) changesOpen.delete(el.dataset.id); else changesOpen.add(el.dataset.id); } // kept open across redraws
    } else if (action === 'toggle-desc' || action === 'zoom-cover') {
        e.preventDefault();
        modCovers.handleAction(action, el);
    } else if (action === 'toggle-section') {
        e.preventDefault();
        setSectionOpen(el.dataset.section, !sectionIsOpen(el.dataset.section));
    } else if (action === 'goto-section') {
        e.preventDefault();
        const key = el.dataset.target;
        if (key in SECTION_DEFAULTS) setSectionOpen(key, true);
        const dest = document.querySelector(`.sec[data-section="${key}"], [data-group="${key}"]`);
        if (dest && dest.scrollIntoView) dest.scrollIntoView({ block: 'start', behavior: (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth' });
    } else if (action === 'same-yes' || action === 'same-no') {
        e.preventDefault();
        await answerSameAs(el.dataset.id, action === 'same-yes' ? 'yes' : 'no');
    } else if (action === 'dummy-yes' || action === 'dummy-no') {
        e.preventDefault();
        await answerDummy(el.dataset.id, action === 'dummy-yes' ? 'yes' : 'no');
    } else if (action === 'have-open' || action === 'have-cancel') {
        e.preventDefault();
        if (action === 'have-open') haveAsking.set(el.dataset.id, ''); else haveAsking.delete(el.dataset.id);
        if (lastRenderedState) renderPlugins(lastRenderedState);
    } else if (action === 'have-latest' || action === 'have-updated') {
        e.preventDefault();
        haveAsking.delete(el.dataset.id);
        await programHaveCall(el.dataset.id, 'program-have', { latest: true });
    } else if (action === 'have-save') {
        e.preventDefault();
        const typed = String(haveAsking.get(el.dataset.id) || '').trim();
        if (!typed) return; // an empty box saves nothing
        haveAsking.delete(el.dataset.id);
        await programHaveCall(el.dataset.id, 'program-have', { version: typed });
    } else if (action === 'have-undo') {
        e.preventDefault();
        await programHaveCall(el.dataset.id, 'program-not-have');
    } else if (action === 'row-menu') {
        e.preventDefault();
        openRowMenu(el);
    } else if (action === 'menu-skip' || action === 'menu-exclude' || action === 'menu-include') {
        e.preventDefault();
        const id = el.dataset.id;
        closeRowMenu(false);
        if (action === 'menu-skip') await skipUpdateClick(id); else await excludeOrInclude(action === 'menu-include' ? 'include' : 'exclude', id);
    } else if (action === 'app-download') {
        e.preventDefault();
        const row = ((lastRenderedState && lastRenderedState.rows) || []).find((r) => r.id === el.dataset.id);
        if (row) window.addModUi.appDownload(row);
    } else if (action === 'app-updated' || action === 'menu-app-updated') {
        e.preventDefault();
        closeRowMenu(false);
        await window.addModUi.appUpdated(el.dataset.id);
    } else if (action === 'tracked-open-saved') {
        e.preventDefault();
        await window.addModUi.openSaved(el.dataset.id);
    } else if (action === 'tracked-open-folder') {
        e.preventDefault();
        await window.addModUi.openFolder(el.dataset.id, el.dataset.source);
    } else if (action === 'tracked-choose-source') {
        e.preventDefault();
        await window.addModUi.chooseSource(el.dataset.id, el.dataset.source);
    } else if (action === 'menu-use-source' || action === 'menu-unpin' || action === 'menu-remove-source' || action === 'menu-add-source') {
        e.preventDefault();
        const id = el.dataset.id, sid = el.dataset.source;
        closeRowMenu(false);
        const row = ((lastRenderedState && lastRenderedState.rows) || []).find((r) => r.id === id);
        if (action === 'menu-use-source') await window.addModUi.pin(id, sid);
        else if (action === 'menu-unpin') await window.addModUi.pin(id, null);
        else if (action === 'menu-remove-source') await window.addModUi.removeSource(id, sid);
        else if (row) window.addModUi.addSource(row);
    } else if (action === 'menu-stop-tracking' || action === 'menu-update-link' || action === 'menu-choose-folder' || action === 'menu-i-checked' || action === 'tracked-checked') {
        e.preventDefault();
        const id = el.dataset.id;
        closeRowMenu(false);
        const row = ((lastRenderedState && lastRenderedState.rows) || []).find((r) => r.id === id);
        if (action === 'menu-stop-tracking') await window.addModUi.stopTracking(id);
        else if (row && action === 'menu-update-link') window.addModUi.updateLink(row);
        else if (row && action === 'menu-choose-folder') await window.addModUi.chooseAnotherFolder(row);
        else if (row) await window.addModUi.iChecked(row);
    } else if (action === 'stop-skipping') {
        e.preventDefault();
        await excludeOrInclude('include', el.dataset.id);
    } else if (action === 'install-new') {
        e.preventDefault();
        await installNewClick(el.dataset.id);
    } else if (action === 'install-all') {
        e.preventDefault();
        await openConfirmInstallAll();
    } else if (action === 'update') {
        e.preventDefault();
        await startUpdate(el.dataset.id);
    } else if (action === 'open-wizard') {
        e.preventDefault();
        const id = el.dataset.id;
        markWorking([id]);
        let gate = 'cancel';
        try { gate = await disabledGate([id]); } finally { workingDone([id], { render: gate === 'cancel' }); }
        if (gate === 'cancel') return;
        await pickOptionsClick(id);
    } else if (action === 'update-all') {
        e.preventDefault();
        await openConfirmAll();
    } else if (action === 'retry-carry-over') {
        e.preventDefault();
        const retryId = el.dataset.id;
        markWorking([retryId]); // the row says it is working while the old copy is removed again
        let reply = null;
        try { reply = await api('POST', `/api/plugins/${encodeURIComponent(retryId)}/retry-carry-over`); }
        finally { workingDone([retryId], { render: false }); }
        if (lostVortex(reply && reply.result)) vortexLostNotice = true;
        await refreshState();
        if (reply && reply.result && reply.result.ok) await checkOldDownloads();
    } else if (action === 'update-anyway') {
        e.preventDefault();
        await updateAnywayClick(el.dataset.id);
    } else if (action === 'set-known-version') {
        e.preventDefault();
        const setId = el.dataset.id;
        markWorking([setId]);
        let reply = null;
        try { reply = await api('POST', `/api/plugins/${encodeURIComponent(setId)}/set-known-version`); }
        finally { workingDone([setId], { render: false }); }
        if (lostVortex(reply && reply.result)) vortexLostNotice = true;
        await refreshState();
    } else if (action === 'retry-helper') {
        e.preventDefault();
        await retryHelperClick();
    } else if (action === 'deploy-now') {
        e.preventDefault();
        const pending = ((lastRenderedState && lastRenderedState.pendingDeploy) || []);
        batchOutcome = null;
        await askDeploy({ ids: pending.map((p) => p.pluginId), titles: pending.map((p) => p.title), allOk: true, skipAsk: true });
    } else if (action === 'deploy-retry') {
        e.preventDefault();
        const pending = ((lastRenderedState && lastRenderedState.pendingDeploy) || []);
        await askDeploy({ ids: pending.map((p) => p.pluginId), titles: pending.map((p) => p.title), allOk: true, skipAsk: true });
    } else if (action === 'remove-old-versions') {
        e.preventDefault();
        openConfirmOlderVersions();
    } else if (action === 'deploy-not-yet') {
        e.preventDefault();
        deployBannerDismissed = true;
        if (lastRenderedState) renderDeployLine(lastRenderedState);
    } else if (action === 'deploy-pending') {
        e.preventDefault();
        const pending = ((lastRenderedState && lastRenderedState.pendingDeploy) || []);
        await askDeploy({ ids: pending.map((p) => p.pluginId), titles: pending.map((p) => p.title), allOk: true });
    }
});

let confirmPluginId = null;
let confirmBatchIds = null; // set while the confirm box is for "Update all"
let confirmInstallAll = null; // set while the confirm box is for "Install all": { ids, skipped }
// What an updating row shows in place of its button: the word ("Updating…" for a mod that replaces an installed one, "Installing…" for one new to
// Vortex, the same fact that decides the button's word) and, under it, a short muted line naming the real step ModPacer is on (STEP_NOTES, from
// state.updateProgress). A step is shown only once it has really begun, nothing is estimated; before the first step the word stands alone. The line's
// height is always reserved so the row never jumps. It appears the instant the button is pressed and stays until "Updated" / "Installed" or a failure.
// "Waiting for Vortex…" and the second pass of Update all use this same line. A row still waiting its turn in Update all says "Waiting…".
// workingIds: rows whose Update was just pressed, while the page reads Vortex (is the mod disabled?) or fetches what the confirm card needs.
const workingIds = new Set();
const STEP_NOTES = {
    extracting: 'Unpacking the download…',
    removing_old: 'Removing the old version…',
    installing: 'Installing in Vortex…',
    waiting_for_vortex: 'Waiting for Vortex…',
    enabling_plugins: 'Enabling plugins…',
    carrying_rules: 'Applying your load order rules…',
    deleting_old_download: 'Deleting the old download…',
};
function workLabel(row) { return (row.updatePreview && row.updatePreview.notInVortex) || row.notInstalled ? 'Installing…' : 'Updating…'; }
function markWorking(ids) { for (const id of ids) workingIds.add(id); if (lastRenderedState) renderPlugins(lastRenderedState); }
function workingDone(ids, { render = true } = {}) { for (const id of ids) workingIds.delete(id); if (render && lastRenderedState) renderPlugins(lastRenderedState); }
function updateWorkHtml(row) {
    const prog = liveProgress[row.id];
    const line = (text, attrs = '') => `<div class="muted step-line"${attrs}>${text ? escapeHtml(text) : '&nbsp;'}</div>`;
    const word = statHtml('info', escapeHtml(workLabel(row)), ' data-update-step');
    if (prog && prog.waiting) return word + line('Waiting for Vortex…');
    if (prog || row.id === updatingId || workingIds.has(row.id)) return word + line(prog && STEP_NOTES[prog.step] || '');
    if (batchDeferred.has(row.id)) { // installed, its old copy waits for the second pass: the same word until the whole mod is done
        return removingOldMods ? statHtml('info', 'Removing…', ' data-removing-old-mods-row') + line('') : statHtml('info', 'Pending removal', ' data-update-step') + line('');
    }
    if (batchWaiting.has(row.id)) return statHtml('off', 'Waiting…');
    return '';
}
// A mod that is not in Vortex yet: the button says Install, and a short note says why.
function updateLabel(row) { return row.updatePreview && row.updatePreview.notInVortex ? 'Install' : 'Update'; }
function notInVortexNote(row) {
    return (row.updatePreview && row.updatePreview.notInVortex) || row.notInVortex ? `<div class="muted" style="font-size:0.75rem;text-align:right">Not in Vortex</div>` : '';
}
// Next to an installed mod: nothing when plugins were turned on (only trouble gets a line): one short amber line when none of them could be.
function pluginsNoteHtml(row) {
    return row.pluginsAllFailed ? `<div class="req-warn" data-plugins-note style="text-align:right">&#9888;&#65039; Check Vortex to make sure these plugins are enabled.</div>` : '';
}
function previousVersionText(cfg) { return cfg.deleteOldDownloadAfterUpdate ? 'Delete' : 'Keep'; }
function collectionLineHtml(row) {
    return row.updatePreview.collectionNames.length > 0 ? `<b>${escapeHtml(row.updatePreview.collectionNames.join(', '))}</b>` : 'None';
}
async function openConfirm(id) {
    const state = await api('GET', '/api/state');
    const row = (state.rows || []).find((r) => r.id === id);
    if (!row || !row.updatePreview) return;
    confirmPluginId = id;
    confirmBatchIds = null; confirmInstallAll = null;
    // Reads the live setting each time, so the Previous version line always matches Settings.
    const cfg = await api('GET', '/api/settings');
    setClamped($('confirmTitle'), row.title);
    $('confirmUpdateBtn').textContent = updateLabel(row);
    const intoText = [row.willInstallVersion || row.latestVersion, row.willInstallVersion ? null : row.latestVariant].filter(Boolean).join(' ');
    const newText = [row.latestVersion, row.latestVariant].filter(Boolean).join(' ');
    $('confirmBody').innerHTML = row.updatePreview.notInVortex ? `
        <div class="label">Install</div><div class="one-line" title="${escapeHtml(newText)}">${escapeHtml(newText)}</div>
        <div class="label">In Vortex</div><div class="clamp2" title="Not there yet, so it's added as a new mod">Not there yet, so it's added as a new mod</div>
    ` : `
        <div class="label">Update to</div><div class="one-line" title="${escapeHtml(intoText)}">${escapeHtml(intoText)}</div>
        <div class="label">Collection</div><div class="clamp2">${collectionLineHtml(row)}</div>
        <div class="label">Previous version</div><div>${previousVersionText(cfg)}</div>
    `;
    $('confirmOverlay').style.display = 'flex';
}

// "Update all": one short confirm for the whole batch -- just the question and the two buttons (director,
// 2026-10-01: listing every mod gets long with 5+ of them; the rows behind it already show what will update).
// "This mod is currently disabled. Do you want to enable it or keep it disabled?" Asked right before an update starts, from what Vortex says
// at that moment. Resolves 'none' (nothing to ask), 'cancel' (nothing starts) or 'chosen' (the answer is saved for every disabled mod in ids).
async function disabledGate(ids, { batch = false } = {}) {
    let disabled = [];
    try { disabled = (await api('POST', '/api/disabled-mods', { ids })).disabled || []; } catch { disabled = []; }
    if (disabled.length === 0) return 'none';
    const text = batch
        ? `These mods are currently disabled: ${disabled.map((d) => d.title).join(', ')}. Do you want to enable them or keep them disabled?`
        : 'This mod is currently disabled. Do you want to enable it or keep it disabled?';
    const choice = await new Promise((resolve) => {
        const overlay = $('disabledOverlay');
        const p = $('disabledText');
        p.textContent = text; p.title = text; // clamped to three lines: the full text is the tooltip
        overlay.style.display = 'flex';
        const done = (v) => {
            overlay.style.display = 'none';
            document.removeEventListener('keydown', onKey, true);
            overlay.onclick = $('disabledCancelBtn').onclick = $('disabledKeepBtn').onclick = $('disabledEnableBtn').onclick = null;
            resolve(v);
        };
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
        document.addEventListener('keydown', onKey, true);
        overlay.onclick = (e) => { if (e.target === overlay) done(null); };
        $('disabledCancelBtn').onclick = () => done(null);
        $('disabledKeepBtn').onclick = () => done('keep');
        $('disabledEnableBtn').onclick = () => done('enable');
        $('disabledEnableBtn').focus();
    });
    if (!choice) return 'cancel';
    try { await api('POST', '/api/disabled-choice', { ids: disabled.map((d) => d.id), choice }); } catch { return 'cancel'; }
    return 'chosen';
}

async function openConfirmAll() {
    if (batchRunning) return;
    // Every row that would update changes at once ("Checking Vortex…"), before the list is fetched or Vortex is read.
    const shownIds = updatableRows((lastRenderedState && lastRenderedState.rows) || []).map((r) => r.id);
    markWorking(shownIds);
    let ids = shownIds, started = false;
    try {
        const state = await api('GET', '/api/state');
        const rows = updatableRows(state.rows);
        ids = rows.map((r) => r.id);
        if (rows.length === 0) { workingDone(shownIds, { render: false }); renderPlugins(state); return; }
        const gate = await disabledGate(ids, { batch: true });
        if (gate === 'cancel') return;
        if (gate === 'chosen') { started = true; workingDone(shownIds.concat(ids), { render: false }); dropLeftover(); await runUpdateBatch(ids); return; } // the question was the confirmation; the batch paints each row itself
        confirmPluginId = null;
        confirmBatchIds = ids;
        $('confirmTitle').textContent = `Ready to update ${rows.length} ${plural(rows.length, 'mod', 'mods')}?`;
        $('confirmUpdateBtn').textContent = 'Update all';
        $('confirmBody').innerHTML = '';
        $('confirmOverlay').style.display = 'flex';
    } finally { workingDone(shownIds.concat(ids), { render: !started }); }
}

// The reasons that mean Vortex stopped answering (as opposed to this one mod failing).
const VORTEX_LOST_REASONS = ['vortex_not_running', 'vortex_running_helper_unreachable', 'vortex_starting', 'helper_unavailable', 'helper_not_installed'];
function lostVortex(result) {
    return !!(result && result.ok === false && VORTEX_LOST_REASONS.includes(result.reason));
}

// Runs the batch one mod at a time, in order. Each row shows "Updating..." in place of its button while it
// runs and ends as updated (or with its own error: one failure never stops the rest). If Vortex stops
// answering, it stops right there, leaves the remaining rows exactly as they were, and shows the
// "Vortex is open, but..." notice.
async function runUpdateBatch(ids, { onStep } = {}) {
    ids = rowState.screenOrder(ids, (lastRenderedState && lastRenderedState.rows) || []); // the order the Updates section shows, fixed for the whole batch
    batchRunning = true;
    vortexLostNotice = false;
    followBatch = true;
    batchOutcome = null;
    deployBannerDismissed = false;
    const summary = { attempted: ids.length, updated: [], skipped: [], titles: [], lost: false };
    batchWaiting = new Set(ids);
    batchDeferred = new Set();
    const deferredTitles = new Map(); // id -> title, for the mods installed in pass 1
    const waitedFor = new Set(); // mods that already waited once for a silent Vortex
    let oldLeftCount = 0, fullyDone = 0; // for the log's one line: old copies still in Vortex, mods finished completely
    batchLeftNote = null;
    const batchStartedAt = Date.now();
    let ran = 0;
    try {
        for (let i = 0; i < ids.length; i++) {
            const id = ids[i];
            ran += 1;
            if (onStep) onStep(ids.length - i);
            updatingId = id;
            batchWaiting.delete(id);
            if (lastRenderedState) renderPlugins(lastRenderedState);
            followUpdating(ids);
            let reply;
            let skippedThisOne = false;
            try {
                // A pick-one row with a file chosen: that exact file is downloaded first (Remember honoured); if it cannot be updated the row is left for the person.
                const pre = ((lastRenderedState && lastRenderedState.rows) || []).find((r) => r.id === id);
                if (pre && hasChosenFile(pre)) {
                    const ready = await downloadChosenFile(id, { needPreview: false });
                    try { renderPlugins(await api('GET', '/api/state')); } catch { /* the next refresh covers it */ }
                    if (!ready) { summary.skipped.push(id); continue; }
                }
                // A folder mod: its build is copied first. A copy that fails leaves its row with why and its button.
                if (pre && folderReady(pre)) {
                    const copied = await api('POST', `/api/plugins/${encodeURIComponent(id)}/download`, { how: 'update-all' });
                    try { renderPlugins(await api('GET', '/api/state')); } catch { /* the next refresh covers it */ }
                    if (!copied || copied.status !== 'downloaded') { summary.skipped.push(id); continue; }
                }
                // A FOMOD mod pauses the batch on its options screen; confirming installs it, Skip leaves it for later.
                const rowNow = ((lastRenderedState && lastRenderedState.rows) || []).find((r) => r.id === id);
                let needsScreen = !!(rowNow && rowNow.isFomod);
                for (;;) {
                    if (needsScreen) {
                        const w = await openWizard(id, { batch: true });
                        if (w.outcome === 'skipped') { skippedThisOne = true; break; }
                        if (w.outcome === 'error') throw new Error(w.error);
                        if (w.outcome === 'finished' || w.outcome === 'lost') { reply = w.reply; break; }
                        needsScreen = false; // it turned out not to be a FOMOD: a plain update
                    }
                    reply = await api('POST', `/api/plugins/${encodeURIComponent(id)}/update?defer=1`);
                    if (reply && reply.result && reply.result.reason === 'fomod_mismatch' && !needsScreen) { needsScreen = true; continue; }
                    break;
                }
            } catch (err) {
                $('topError').style.display = 'block';
                $('topError').textContent = err.message;
                break;
            }
            if (skippedThisOne) {
                summary.skipped.push(id);
                try { renderPlugins(await api('GET', '/api/state')); } catch { /* the final refresh below covers it */ }
                continue;
            }
            if (lostVortex(reply && reply.result) && !waitedFor.has(id) && reply.result.reason !== 'vortex_not_running' && reply.result.reason !== 'helper_not_installed') {
                // Vortex is most likely just busy with the installs before this one: wait for it (up to about five minutes), then give this mod one more go. Nothing was sent for it yet.
                waitedFor.add(id);
                waitingForVortex = true;
                if (lastRenderedState) renderPlugins(lastRenderedState);
                let back = null;
                try { back = await api('POST', '/api/update-batch/wait-for-vortex'); } catch { back = null; }
                waitingForVortex = false;
                if (back && back.connected) { i -= 1; ran -= 1; continue; }
            }
            if (lostVortex(reply && reply.result)) {
                vortexLostNotice = true; summary.lost = true;
                retryStage = 'idle';
                leftover = { ids: [...deferredTitles.keys(), ...ids.slice(i)] }; // the mods already installed (their old copy still waits), then this one (in flight), then the rest, in order
                break;
            }
            if (reply && reply.result && reply.result.ok && reply.result.deferred) {
                // Installed; its old copy is removed with all the others in the second pass.
                batchDeferred.add(id); deferredTitles.set(id, (reply.row && reply.row.title) || id);
                try { renderPlugins(await api('GET', '/api/state')); } catch { /* the final refresh below covers it */ }
                continue;
            }
            if (reply && reply.result && reply.result.ok) { summary.updated.push(id); summary.titles.push((reply.row && reply.row.title) || id); fullyDone += 1; }
            // Fresh rows (this one is now updated, or shows its own error) before the next one starts.
            try { renderPlugins(await api('GET', '/api/state')); } catch { /* the final refresh below covers it */ }
        }
        // PASS 2 AND 3: "Removing old mods" (one removal for every old mod), then the carry-over for all of them. ALWAYS once the installs are done, whatever the last mod did: the mods
        // already installed must not be left with their old copy. The server waits for a busy Vortex (about five minutes) before it gives up; what it could not finish stays listed and
        // is finished by itself the next time Vortex answers (a check, Check now), or by Retry / each row's Try again.
        if (batchDeferred.size > 0) {
            const finishIds = [...batchDeferred];
            updatingId = null;
            removingOldMods = true;
            if (lastRenderedState) renderPlugins(lastRenderedState);
            let fin = null;
            try { fin = await api('POST', '/api/update-batch/finish', { ids: finishIds }); }
            catch (err) { $('topError').style.display = 'block'; $('topError').textContent = err.message; }
            finally { removingOldMods = false; }
            const finished = new Set();
            for (const id of finishIds) {
                const r = fin && fin.results && fin.results[id];
                if (r && r.ok) { summary.updated.push(id); summary.titles.push(deferredTitles.get(id) || id); }
                if (r && r.ok && r.oldCopy && r.oldCopy.complete) { finished.add(id); fullyDone += 1; }
            }
            oldLeftCount = finishIds.length - finished.size;
            const lostIds = fin && Array.isArray(fin.lost) ? fin.lost : [];
            // The Retry list: what Vortex could not be asked about, then the mods never installed. A mod installed but with its old copy still there is not on it: it is finished by itself, or by its row's Try again.
            const notInstalled = ((leftover && leftover.ids) || []).filter((x) => !finishIds.includes(x));
            if (lostIds.length > 0) { vortexLostNotice = true; summary.lost = true; retryStage = 'idle'; leftover = { ids: [...lostIds, ...notInstalled] }; }
            else if (leftover) leftover = notInstalled.length > 0 ? { ids: notInstalled } : null;
            if (oldLeftCount > 0) batchLeftNote = { installed: fullyDone + oldLeftCount, silent: lostIds.length > 0 || !fin };
        }
        if (!summary.lost && summary.updated.length > 0) batchOutcome = { attempted: summary.attempted, updated: summary.updated.length, ids: ids.slice(), skippedIds: summary.skipped.slice() };
    } finally {
        batchRunning = false;
        followBatch = false;
        updatingId = null;
        batchWaiting = new Set();
        batchDeferred = new Set();
        removingOldMods = false;
        // The log gets one line for the whole batch (how many mods, how long). A local note only: it asks Vortex nothing.
        // `updated` = mods finished completely, `installed` = mods whose new version is in Vortex, `oldLeft` = of those, old copies still there (the log says so instead of "(0 updated)").
        api('POST', '/api/update-batch-done', { attempted: ran, updated: fullyDone, installed: fullyDone + oldLeftCount, oldLeft: oldLeftCount, ms: Date.now() - batchStartedAt }).catch(() => {});
        await refreshState();
    }
    if (summary.updated.length > 0) await checkOldDownloads();
    return summary;
}

$('confirmCancelBtn').addEventListener('click', () => { $('confirmOverlay').style.display = 'none'; confirmBatchIds = null; confirmInstallAll = null; confirmOlderIds = null; });
$('confirmUpdateBtn').addEventListener('click', async () => {
    $('confirmOverlay').style.display = 'none';
    const olderIds = confirmOlderIds && $('confirmTitle').textContent === OLDER_TITLE ? confirmOlderIds : null; // (another confirm opened since would have changed the title)
    confirmOlderIds = null;
    if (olderIds) {
        const ids = olderIds;
        try { await api('POST', '/api/leftover/remove', { ids }); } catch (err) { $('topError').style.display = 'block'; $('topError').textContent = err.message; }
        await refreshState();
        return;
    }
    if (confirmInstallAll) {
        const plan = confirmInstallAll;
        confirmInstallAll = null;
        await runInstallAll(plan);
        return;
    }
    if (confirmBatchIds) {
        const ids = confirmBatchIds;
        confirmBatchIds = null;
        // Updates never deploy by themselves: when the whole batch is done the page shows the Deploy banner (renderDeployLine).
        dropLeftover();
        await runUpdateBatch(ids);
        return;
    }
    if (!confirmPluginId) return;
    await runSingleUpdate(confirmPluginId);
});

// One mod's own Update / Install, start to finish (the confirm card's button, and Install on a Mods-not-installed row, both end here).
// The Update button: the same question an update always asks (or the install at once when the "disabled mod" question already settled it).
async function startUpdate(id) {
    markWorking([id]); // the row changes at once, before anything is read from Vortex
    let gate = 'cancel', kept = false;
    try {
        gate = await disabledGate([id]);
        if (gate === 'chosen') { kept = true; workingDone([id], { render: false }); await runSingleUpdate(id); } // the question was the confirmation; it sets the working state itself, no flicker
        else if (gate === 'none') await openConfirm(id); // the confirm card is up when this returns
    } finally { if (!kept) workingDone([id]); }
}
// Update on a folder mod, one press: copy the newest build, then the way every Update goes (the switched-off question, the confirm card or the FOMOD screen).
async function folderUpdateClick(id) {
    if (copyingIds.has(id)) return;
    dropLeftover();
    copyingIds.add(id);
    if (lastRenderedState) renderPlugins(lastRenderedState);
    let row = null;
    try {
        row = await api('POST', `/api/plugins/${encodeURIComponent(id)}/download`);
        for (let i = 0; i < 2 && row && row.status === 'downloaded' && !row.updatePreview; i++) { // "can Update" may need a moment with Vortex
            const st = await api('GET', '/api/state');
            row = ((st && st.rows) || []).find((x) => x.id === id) || row;
        }
    } finally { copyingIds.delete(id); }
    await refreshState();
    if (!row || row.status !== 'downloaded' || !row.updatePreview) return; // the row says why, with its button
    if (!row.isFomod) { await startUpdate(id); return; }
    // a FOMOD: the same as its own button: the switched-off question first, then the options screen
    let gate = 'cancel';
    markWorking([id]);
    try { gate = await disabledGate([id]); } finally { workingDone([id], { render: gate === 'cancel' }); }
    if (gate !== 'cancel') await pickOptionsClick(id);
}
// "Update" on a mod Vortex has no version for, and "Update anyway": the row becomes a normal update, the latest is downloaded, and then it goes
// the way every Update goes (the confirm card, the install, the old copy removed).
async function updateAnywayClick(id) {
    markWorking([id]);
    let ready = false;
    try {
        const reply = await api('POST', `/api/plugins/${encodeURIComponent(id)}/update-anyway`);
        if (lostVortex(reply && reply.result)) vortexLostNotice = true;
        if (reply && reply.result && reply.result.ok) {
            dropLeftover();
            const row = await api('POST', `/api/plugins/${encodeURIComponent(id)}/download`);
            ready = !!(row && row.updatePreview);
        }
    } finally { workingDone([id], { render: false }); }
    await refreshState();
    if (ready) await startUpdate(id);
}
async function runSingleUpdate(id) {
    dropLeftover();
    singleUpdating = true;
    // The button changes at once, before the request goes out.
    updatingId = id;
    if (lastRenderedState) renderPlugins(lastRenderedState);
    let reply;
    try {
        reply = await api('POST', `/api/plugins/${encodeURIComponent(id)}/update`);
    } finally {
        singleUpdating = false;
        updatingId = null;
    }
    if (reply && reply.result && reply.result.reason === 'fomod_mismatch') { await refreshState(); await pickOptionsClick(id); return; }
    if (lostVortex(reply && reply.result)) { vortexLostNotice = true; retryStage = 'idle'; leftover = { ids: [id] }; } else vortexLostNotice = false;
    await refreshState();
    if (reply && reply.result && reply.result.ok) {
        checkOldDownloads(); // in the background: the deploy question does not wait for Vortex
        // A mod that was left disabled has nothing to deploy: no question.
        if (reply.result.wasEnabled !== false) await askDeploy({ ids: [id], titles: [(reply.row && reply.row.title) || id], allOk: true });
    }
}

// The pick-one row's Update: downloads the file the person chose (and remembers the choice when ticked), then goes the way every Update goes.
// Downloads the file chosen on a pick-one row (saving the choice when Remember is ticked) and forgets the page's pick once it is in. -> true when the row is downloaded and can be updated.
// `needPreview`: also wait for the row's "can Update" (the single Update opens its confirm card from it); the batch does not need it, the update itself says if it cannot go.
async function downloadChosenFile(id, { needPreview = true } = {}) {
    const file = pickChosen.get(id);
    if (!file) return false;
    const row = await api('POST', `/api/plugins/${encodeURIComponent(id)}/download`, { file, remember: pickRemember.has(id) });
    if (row && row.status === 'downloaded') { pickOpen.delete(id); pickChosen.delete(id); pickRemember.delete(id); }
    if (!(row && row.status === 'downloaded')) return false;
    if (row.updatePreview || !needPreview) return true;
    for (let i = 0; i < 2; i++) { // the state call works out "can Update" for a downloaded row against Vortex (it may need a moment)
        const st = await api('GET', '/api/state');
        const r = ((st && st.rows) || []).find((x) => x.id === id);
        if (r && r.updatePreview) return true;
    }
    return false;
}
async function updateChosenClick(id) {
    if (!pickChosen.get(id)) return;
    dropLeftover();
    markWorking([id]);
    let ready = false;
    try { ready = await downloadChosenFile(id); } finally { workingDone([id], { render: false }); }
    await refreshState();
    if (ready) await startUpdate(id);
}
// "Get" on a release's extra file: only that file, installed as its own mod.
async function getExtraClick(id, name) {
    const key = id + '|' + name;
    gettingExtra.add(key);
    if (lastRenderedState) renderPlugins(lastRenderedState);
    try { await api('POST', `/api/plugins/${encodeURIComponent(id)}/get-extra`, { name }); } catch { /* the row shows its own error */ }
    gettingExtra.delete(key);
    await refreshState();
}
// The radio buttons and the tick box change only the page's own memory (and which buttons are lit).
document.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || !t.dataset) return;
    if (t.dataset.pickFile) { pickChosen.set(t.dataset.pickFile, t.value); if (lastRenderedState) renderPlugins(lastRenderedState); }
    else if (t.dataset.pickRemember) { if (t.checked) pickRemember.add(t.dataset.pickRemember); else pickRemember.delete(t.dataset.pickRemember); }
});

// Install on one Mods-not-installed row: download the latest release, then the same install an update does (a FOMOD still shows its
// options screen first, the deploy question follows). The row says Downloading... from the first moment.
async function installNewClick(id) {
    dropLeftover();
    installingIds.add(id);
    if (lastRenderedState) renderPlugins(lastRenderedState);
    try { await api('POST', `/api/plugins/${encodeURIComponent(id)}/download`, { how: 'install' }); } catch { /* the row shows its own error */ }
    let state;
    try { state = await api('GET', '/api/state'); } catch { state = null; }
    installingIds.delete(id);
    if (state) renderPlugins(state);
    const row = state && (state.rows || []).find((r) => r.id === id);
    if (!row || row.status !== 'downloaded') return;
    await runSingleUpdate(id);
}

// Install all (Download all under Mod Organizer 2): asks first, then downloads each, then installs them one after another with the same
// machinery as Update all (pauses on each FOMOD screen, live steps, the finished banner and the deploy question at the end).
function installSkipWhy(row) {
    if (row.urlKind === 'nexus') return 'it is only on Nexus (no Premium key)';
    return 'it has no download ModPacer can use';
}
async function openConfirmInstallAll() {
    if (batchRunning || installAllBusy) return;
    const state = await api('GET', '/api/state');
    const ni = (state.rows || []).filter((r) => r.notInstalled && !r.unverifiedExcluded && !r.dummyMaster && !r.isNew && r.status === 'update_available' && !r.isProgram && !r.sameAs && !r.notRegisteredYet);
    const mo2 = state.modManager === 'mo2';
    const eligible = ni.filter((r) => hasDownload(r) && !(mo2 && isFolderMod(r))); // "Download all" leaves folder mods out
    if (eligible.length === 0) { renderPlugins(state); return; }
    const skipped = ni.filter((r) => !hasDownload(r));
    const needs = eligible.filter((r) => (r.requires || []).length > 0);
    const n = eligible.length;
    confirmPluginId = null;
    confirmBatchIds = null; confirmInstallAll = null;
    confirmInstallAll = { ids: eligible.map((r) => r.id), skipped: skipped.map((r) => ({ id: r.id, title: r.title, why: installSkipWhy(r) })) };
    $('confirmTitle').textContent = `${mo2 ? 'Download' : 'Install'} ${n} ${plural(n, 'mod', 'mods')}?`;
    $('confirmUpdateBtn').textContent = `${mo2 ? 'Download' : 'Install'} ${n}`;
    const items = [];
    items.push(`<li>${eligible.map((r) => escapeHtml(r.title)).join(', ')}</li>`);
    for (const r of needs) items.push(`<li>${escapeHtml(r.title)} needs ${r.requires.map(escapeHtml).join(', ')}. Install ${r.requires.length === 1 ? 'it' : 'what they require'} first.</li>`);
    for (const s of confirmInstallAll.skipped) items.push(`<li>${escapeHtml(s.title)} will not be ${mo2 ? 'downloaded' : 'installed'}: ${escapeHtml(s.why)}.</li>`);
    let addingIn = 'Mod Organizer 2';
    $('confirmBody').innerHTML = `<div style="grid-column:1/-1"><div class="note">${mo2 ? `They are downloaded to your downloads folder one after another. Adding them in ${addingIn} is up to you.` : 'They are added to Vortex one after another. Mods with options show their options screen, and any that need a manual step are skipped and listed at the end.'}</div><ul class="confirm-list">${items.join('')}</ul></div>`;
    $('confirmOverlay').style.display = 'flex';
}
async function runInstallAll(plan) {
    dropLeftover();
    installAllBusy = true;
    installSkipNote = plan.skipped.map((s) => ({ title: s.title, why: s.why }));
    plan.ids.forEach((id) => installingIds.add(id));
    if (lastRenderedState) renderPlugins(lastRenderedState);
    try { await Promise.all(plan.ids.map((id) => api('POST', `/api/plugins/${encodeURIComponent(id)}/download`, { how: 'install-all' }).catch(() => null))); } catch { /* each row shows its own error */ }
    let state;
    try { state = await api('GET', '/api/state'); } catch { state = null; }
    plan.ids.forEach((id) => installingIds.delete(id));
    installAllBusy = false;
    if (state) renderPlugins(state);
    const mo2 = !!state && state.modManager === 'mo2';
    if (mo2) return; // Mod Organizer 2: downloaded, nothing more for the updater to do
    const byId = new Map(((state && state.rows) || []).map((r) => [r.id, r]));
    const ready = plan.ids.filter((id) => byId.get(id) && byId.get(id).status === 'downloaded');
    const failedDownloads = plan.ids.filter((id) => !ready.includes(id));
    if (ready.length === 0) return;
    await runUpdateBatch(ready);
    // Anything skipped (a manual step) or not downloaded makes the finished banner amber, never a clean tick.
    if (batchOutcome && (plan.skipped.length > 0 || failedDownloads.length > 0)) {
        batchOutcome.attempted += plan.skipped.length + failedDownloads.length;
        batchOutcome.ids = batchOutcome.ids.concat(plan.skipped.map((s) => s.id), failedDownloads);
        if (lastRenderedState) renderDeployLine(lastRenderedState);
    }
}
// Keyboard: Enter / Space on a section header or a summary tile does what a click does.
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target && e.target.closest && e.target.closest('[data-action="toggle-section"], [data-action="goto-section"]');
    if (el && e.target === el) { e.preventDefault(); el.click(); }
});

// --- Deploy popup (queue: deploy-really-deploys-with-live-progress, 2026-10-04; asking first: update-delete-old-and-deploy-ask) ---
// Updates don't deploy by themselves. After an update (or a whole Update all) the player is asked once; Cancel leaves the mods
// waiting (a small Deploy button stays on the summary line); Deploy runs Vortex's REAL full deploy through the Helper (one at a
// time -- there is no lighter one) and shows what the Helper really reports: its own words, its percentage only when it gives one
// (else the honest moving bar), the time passed, and -- when Vortex is stopped on a dialog -- which one. The rows turn Deployed only
// when Vortex agrees; otherwise an amber line says so (deployNotice) and the mods keep waiting.
function deployQuestion({ titles, allOk }) {
    if (titles.length === 1) return `${titles[0]} has been updated. Would you like to deploy it?`;
    return allOk ? 'All mods have been updated. Would you like to deploy them?' : `${titles.length} ${plural(titles.length, 'mod has', 'mods have')} been updated. Would you like to deploy them?`;
}
function showDeployStage(stage) {
    $('deployAsk').style.display = stage === 'ask' ? '' : 'none';
    $('deployBusy').style.display = stage === 'busy' ? '' : 'none';
    $('deployFailed').style.display = stage === 'failed' ? '' : 'none';
    $('deployDone').style.display = stage === 'done' ? '' : 'none';
    $('deployElapsed').style.display = stage === 'busy' ? '' : 'none';
}
// A long name or status never resizes a pop-up: the text is clamped (one or two lines, an ellipsis) and the full text is the hover and the focus tooltip.
function setClamped(el, text) { el.textContent = text; el.title = text; }
function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
// What the Deploying... box shows: snap = the server's latest report (null before the first), startedAt = when it began (page clock).
function paintDeployBusy(snap, startedAt) {
    $('deployElapsed').textContent = `Elapsed ${formatElapsed(Date.now() - startedAt)}`;
    setClamped($('deployLive'), (snap && snap.text) || '');
    const bar = $('deployBar');
    const percent = snap && typeof snap.percent === 'number' && snap.percent > 0 ? Math.min(100, snap.percent) : null;
    bar.classList.toggle('busy', percent === null);
    bar.firstElementChild.style.width = percent === null ? '' : `${percent}%`;
    const blocked = $('deployBlocked');
    if (snap && snap.blockedBy) {
        // Takes the place of the live text, inside the same two-line area, so the pop-up is the same size either way.
        setClamped(blocked, `Vortex is waiting on you — check its window (${snap.blockedBy}) to continue.`);
        blocked.style.display = '';
        $('deployLive').style.display = 'none';
    } else {
        blocked.style.display = 'none';
        $('deployLive').style.display = '';
    }
}
// Follows the one running deploy until it ends; resolves with the server's final report. A page that cannot reach the updater's own
// server for a long stretch (about a minute) gives up as "not confirmed".
async function followDeploy() {
    let snap = null;
    let startedAt = Date.now();
    let misses = 0;
    const clock = setInterval(() => paintDeployBusy(snap, startedAt), 1000);
    try {
        for (;;) {
            try {
                snap = await api('GET', '/api/deploy/progress');
                misses = 0;
                if (snap.elapsedMs != null) startedAt = Date.now() - snap.elapsedMs;
            } catch { misses++; }
            if (snap && snap.state === 'done') return snap;
            if (misses > 60 || (snap && snap.state === 'idle')) return { state: 'done', outcome: 'not_confirmed' };
            paintDeployBusy(snap, startedAt);
            await new Promise((r) => setTimeout(r, window.DEPLOY_POLL_MS || 1000)); // (window.DEPLOY_POLL_MS: tests only)
        }
    } finally { clearInterval(clock); }
}
// Resolves when the popup closes (deployed, ended with an amber note, or cancelled).
// skipAsk: the player already said "Deploy now" on the banner, so go straight to Deploying.
// follow: a deploy is already running (the page was reloaded), so just follow it.
function askDeploy({ ids, titles, allOk, skipAsk, follow }) {
    if (deployBusy || !ids || ids.length === 0) return Promise.resolve();
    // No Deploy offer while any update is unfinished (a row that says Try again): its own sentence is the only thing to act on.
    if (lastRenderedState && updateFollow.hasUnfinished(lastRenderedState.rows || [])) return Promise.resolve();
    deployBusy = true;
    deployNotice = null;
    if (lastRenderedState) renderDeployLine(lastRenderedState);
    setClamped($('deployText'), deployQuestion({ titles, allOk }));
    showDeployStage('ask');
    $('deployOverlay').style.display = 'flex';
    return new Promise((resolve) => {
        const close = async () => {
            $('deployOverlay').style.display = 'none';
            deployBusy = false;
            await refreshState();
            resolve();
        };
        const failed = (text) => { setClamped($('deployFailedText'), text); showDeployStage('failed'); };
        let following = !!follow;
        const run = async () => {
            deployNotice = null;
            showDeployStage('busy');
            paintDeployBusy(null, Date.now());
            if (!following) {
                let started;
                try { started = await api('POST', '/api/deploy'); } catch (e) { started = /already in progress/i.test(e.message) ? { busy: true } : { ok: false }; }
                if (started && started.ok === false) { failed(DEPLOY_FAILED_TEXT); return; }
            }
            following = false; // a Retry always starts a fresh deploy
            const end = await followDeploy();
            if (end.outcome === 'confirmed') {
                // Finished well: one friendly reminder (Vortex keeps new plugins off until they are enabled; the updater does not enable them).
                // The deploy is over, so the page carries on behind the note (rows turn Deployed, the next deploy can start); OK just closes it.
                $('deployDoneText').textContent = DEPLOY_DONE_TEXT;
                $('deployDoneNote').style.display = end.pluginsAllOn ? 'none' : '';
                showDeployStage('done');
                $('deployDoneBtn').onclick = () => { $('deployOverlay').style.display = 'none'; };
                deployBusy = false;
                await refreshState();
                resolve();
                return;
            }
            if (end.outcome === 'failed') { failed(end.code === 'deploy-blocked-by-cycles' && end.error ? end.error : DEPLOY_FAILED_TEXT); return; }
            if (end.outcome === 'not_answering') {
                // Vortex never answered the start within the patience time: the existing "Vortex isn't answering" banner (with Retry); the Deploy button stays.
                vortexLostNotice = true; retryStage = 'idle'; deployNotice = null;
                await close();
                return;
            }
            deployNotice = end.outcome === 'still_needed' ? 'still_needed' : 'not_confirmed';
            await close();
        };
        $('deployCancelBtn').onclick = close;
        $('deployFailCancelBtn').onclick = close;
        $('deployConfirmBtn').onclick = run;
        $('deployRetryBtn').onclick = run;
        if (skipAsk) run();
    });
}

// --- The FOMOD screen ---
// The picker itself (split view, image, description, step logic) is web/public/fomod-picker.js, ported from Vortex
// Collection Tools. This is only the glue: ask the server for the screen's data, show it, and on Finish send the picks.
let wizardPluginId = null;
let wizardNeed = null;

// The options a player confirmed for a mod whose install did not go through because Vortex was silent. A retry (Update all's own wait,
// or Retry) installs with these and never shows the screen a second time. Dropped as soon as the install gets any other answer.
const confirmedPicks = new Map();

function releaseFomodImages(id, need, outcome) {
    const closedWithout = outcome === 'cancelled' || outcome === 'skipped'; // the log line for a screen closed without installing
    if (!need || (!need.imageCacheToken && !closedWithout)) return;
    modpacerFetch('/api/fomod-image-cleanup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modId: id, imageCacheToken: need.imageCacheToken, outcome }),
    }).catch(() => {});
}

// Sends the confirmed options for one mod's install (Finish, or a retry that reuses them).
async function finishWizardPicks(id, picks, { batch, again }) {
    if (!batch) { singleUpdating = true; if (lastRenderedState) renderDeployLine(lastRenderedState); }
    let outcome;
    try {
        const done = await api('POST', `/api/plugins/${encodeURIComponent(id)}/finish-wizard${batch ? '?defer=1' : ''}`, { picks, again: again || undefined });
        const lost = lostVortex(done && done.result);
        if (lost) confirmedPicks.set(id, picks); else confirmedPicks.delete(id);
        outcome = { outcome: lost ? 'lost' : 'finished', reply: done };
    } catch (err) {
        confirmedPicks.delete(id);
        outcome = { outcome: 'error', error: err.message };
    } finally {
        if (!batch) singleUpdating = false;
    }
    return outcome;
}

// Opens the FOMOD screen for one mod: the new options with the old choices pre-filled, nothing installed yet. Finish
// installs what was confirmed. Resolves when the screen closes:
// { outcome: 'finished' | 'skipped' | 'cancelled' | 'none' | 'lost' | 'error', reply?, error? }.
//   none: the archive turned out not to be a FOMOD; lost: Vortex stopped answering.
async function openWizard(id, { batch = false } = {}) {
    // Already confirmed once and only Vortex's silence stopped the install: install with those options, no second screen.
    if (confirmedPicks.has(id)) return finishWizardPicks(id, confirmedPicks.get(id), { batch, again: true });
    let reply;
    try { reply = await api('POST', `/api/plugins/${encodeURIComponent(id)}/wizard`); } catch (err) { return { outcome: 'error', error: err.message }; }
    if (lostVortex(reply && reply.result)) return { outcome: 'lost', reply };
    const need = reply && reply.result && reply.result.picker;
    if (!need || !need.parsedFomod || need.parsedFomod.installSteps.length === 0) return { outcome: 'none', reply };
    wizardPluginId = id;
    wizardNeed = need;
    return new Promise((resolve) => {
        const settle = (result) => { releaseFomodImages(id, need, result.outcome); wizardPluginId = null; wizardNeed = null; resolve(result); };
        window.showFomodPicker(need, {
            title: `Install options — ${reply.row.title}`,
            batch,
            onCancel: () => settle({ outcome: 'cancelled' }),
            onSkip: () => settle({ outcome: 'skipped' }),
            onDone: async (picks) => {
                // Finish: install what the player confirmed.
                settle(await finishWizardPicks(id, picks, { batch, again: false }));
            },
        });
    });
}

// Pressing a FOMOD row's Update (its own button, with the FOMOD icon): the screen first, the install only on Finish.
async function pickOptionsClick(id) {
    dropLeftover();
    const w = await openWizard(id);
    if (w.outcome === 'none') { await openConfirm(id); return; } // not a FOMOD after all: the normal update
    if (w.outcome === 'error') { $('topError').style.display = 'block'; $('topError').textContent = w.error; await refreshState(); return; }
    if (w.outcome === 'cancelled') { await refreshState(); return; } // untouched
    if (w.outcome === 'lost') { vortexLostNotice = true; retryStage = 'idle'; leftover = { ids: [id] }; } else vortexLostNotice = false;
    await refreshState();
    if (w.outcome === 'finished' && w.reply && w.reply.result && w.reply.result.ok) {
        checkOldDownloads(); // in the background: the deploy question does not wait for Vortex
        if (w.reply.result.wasEnabled === false) return; // left disabled: nothing to deploy
        await askDeploy({ ids: [id], titles: [(w.reply.row && w.reply.row.title) || id], allOk: true });
    }
}

// --- Settings tab ---
// A folder box is refreshed from the server unless the person has typed in it (or is in it right now): what they typed is never overwritten.
// `settingsBoxShown` is the value each box last got from the server.
const settingsBoxShown = {};
function fillSettingsBox(id, value) {
    const el = $(id);
    if (!el) return;
    if (el.value === value) { settingsBoxShown[id] = value; return; }
    if (id in settingsBoxShown && (el.value !== settingsBoxShown[id] || document.activeElement === el)) return;
    el.value = value;
    settingsBoxShown[id] = value;
}
// Everything the Settings tab reads, read again: for Vortex the Bridge first (so its line is current), then the settings. Used when setup ends and every time Settings is opened.
async function refreshSettingsFromServer() {
    try { await api('GET', '/api/setup/helper-status'); } catch { /* not Vortex, or not answering: the settings still load */ }
    try { await loadSettings(); } catch { /* the page keeps what it shows */ }
}
async function loadSettings() {
    const cfg = await api('GET', '/api/settings');
    applyPlatformSettings(cfg);
    applyModManagerSettings(cfg);
    fillSettingsBox('downloadFolderInput', cfg.downloadFolder || '');
    fillSettingsBox('skyrimInstallPathInput', cfg.skyrimInstallPath || '');
    paintMo2Folder(cfg);
    fillSettingsBox('skyrimNetFolderInput', cfg.skyrimNetFolder || '');
    paintSkyrimNetFound();
    fillSettingsBox('vortexStagingFolderInput', cfg.vortexStagingFolder || '');
    $('checkOnVortexStartToggle').classList.toggle('off', !cfg.checkOnVortexStart);
    $('autoDownloadToggle').classList.toggle('off', !cfg.autoDownload);
    $('showAdultToggle').classList.toggle('off', !cfg.showAdultNotInstalled);
    $('tellNewModPacerToggle').classList.toggle('off', cfg.tellNewModPacer === false);
    $('keepLogToggle').classList.toggle('off', cfg.keepLog === false);
    $('showModPicturesToggle').classList.toggle('off', cfg.showModPictures === false);
    $('ignoreDisabledModsToggle').classList.toggle('off', !cfg.ignoreDisabledMods);
    adultConfirmed = !!cfg.adultConfirmed;
    paintMo2Notes(cfg);
    $('deleteOldDownloadToggle').classList.toggle('off', !cfg.deleteOldDownloadAfterUpdate);
    $('skyrimInstallStatus').textContent = cfg.skyrimInstallPath ? '' : '';
    const typingKey = $('nexusApiKeyInput') && ($('nexusApiKeyInput').value !== '' || document.activeElement === $('nexusApiKeyInput'));
    if (!typingKey) renderNexusKeyField(cfg.nexusApiKeyLast4 || null);
    return cfg;
}

// Mod Organizer 2 only: the one folder that finds the rest. A problem with it (no settings in it, another game, several setups) is the one warning line.
function paintMo2Folder(cfg) {
    let isMo2 = cfg.modManager === 'mo2';
    $('mo2FolderField').style.display = isMo2 ? '' : 'none';
    fillSettingsBox('mo2FolderInput', cfg.mo2Folder || '');
    const warn = $('mo2FolderProblem');
    warn.style.display = isMo2 && cfg.mo2Problem ? '' : 'none';
    warn.innerHTML = isMo2 && cfg.mo2Problem ? `&#9888;&#65039; ${escapeHtml(cfg.mo2Problem)}` : '';
}

// "Fill in download details for Mod Organizer 2" (Mod Organizer 2 only). On means the person agreed to notes in the downloads folder shown in that confirm; the
// server turns it off when the downloads folder changes.
let mo2NotesFolder = ''; // the downloads folder the confirm names
function paintMo2Notes(cfg) {
    $('mo2NotesLabel').style.display = cfg.modManager === 'mo2' ? '' : 'none';
    $('mo2NotesToggle').classList.toggle('off', !cfg.mo2DownloadNotes);
    $('mo2NotesLabel').title = cfg.downloadFolder ? '' : 'Pick a downloads folder first.';
    mo2NotesFolder = cfg.downloadFolder || '';
}
function askMo2Notes(folder) {
    return new Promise((resolve) => {
        $('mo2NotesFolder').textContent = folder;
        $('mo2NotesFolder').parentElement.title = folder;
        $('mo2NotesOverlay').style.display = 'flex';
        const done = (v) => { $('mo2NotesOverlay').style.display = 'none'; $('mo2NotesOnBtn').onclick = $('mo2NotesCancelBtn').onclick = null; resolve(v); };
        $('mo2NotesOnBtn').onclick = () => done(true);
        $('mo2NotesCancelBtn').onclick = () => done(false);
    });
}
// -> whether the switch ends up on. Setup's Final options step calls this too, so both places ask the same question the same way (turning it off never asks).
async function setMo2NotesSetting(turnOn) {
    if (turnOn && (!mo2NotesFolder || !(await askMo2Notes(mo2NotesFolder)))) return false; // Cancel: nothing is saved, the switch stays off
    const saved = await api('POST', '/api/settings', { mo2DownloadNotes: turnOn });
    paintMo2Notes(saved);
    return !!saved.mo2DownloadNotes;
}
$('mo2NotesToggle').parentElement.addEventListener('click', async (e) => {
    e.preventDefault();
    await setMo2NotesSetting($('mo2NotesToggle').classList.contains('off'));
});

// The Nexus key block in Settings. A dot and one word (Verified / Failed) from the shared nexus-key-check.js, the same as the setup step. A key already saved is checked once per
// page load (queue: nexus-key-saved-status, 2026-10-01) -- `nexusKeyChecked` is the "cached for the session" flag and `nexusKeyState` holds the result so switching away and back
// shows the same line. The saved key is never sent by the page: a check with no body makes the server check what it holds. Typing in the box clears the status.
let nexusKeyChecked = false;
let nexusKeyState = null;
let nexusKeyEditing = false; // true once "Change" is clicked, until a new key is saved or cancelled
let nexusKeyRemoving = false; // the short "Remove your Nexus key?" confirm step

function paintNexusKeyStatus() {
    const el = $('nexusKeyStatus');
    if (el) el.innerHTML = window.nexusKeyCheck.statusHtml(nexusKeyState, { premium: true });
}
// One check (typed key, or '' for the saved one): the button is disabled and the line says "Checking..." until the answer.
async function runNexusKeyCheck(typedKey) {
    const btn = $('nexusKeyCheckBtn');
    if (btn) btn.disabled = true;
    nexusKeyState = { phase: 'checking' };
    paintNexusKeyStatus();
    nexusKeyState = await window.nexusKeyCheck.run(api, typedKey);
    nexusKeyChecked = true;
    paintNexusKeyStatus();
    const again = $('nexusKeyCheckBtn');
    if (again) again.disabled = false;
}
async function checkSavedNexusKeyOnce() {
    if (nexusKeyChecked) { paintNexusKeyStatus(); return; }
    nexusKeyChecked = true;
    await runNexusKeyCheck('');
}

function renderNexusKeyField(last4) {
    const field = $('nexusKeyField');
    if (last4 && nexusKeyRemoving) {
        field.innerHTML = `
            <div class="inline" style="justify-content:space-between"><span class="muted" style="align-self:center">Remove your Nexus key?</span>
                <button id="nexusKeyRemoveCancelBtn">Cancel</button>
                <button id="nexusKeyRemoveConfirmBtn">Remove</button></div>
        `;
        $('nexusKeyRemoveCancelBtn').addEventListener('click', () => { nexusKeyRemoving = false; renderNexusKeyField(last4); });
        $('nexusKeyRemoveConfirmBtn').addEventListener('click', async () => {
            await api('POST', '/api/settings', { nexusApiKey: null });
            nexusKeyRemoving = false;
            nexusKeyChecked = false;
            nexusKeyState = null;
            refreshState();
            await loadSettings();
        });
        return;
    }
    if (last4 && !nexusKeyEditing) {
        field.innerHTML = `
            <div class="set-row"><div class="set-main"><div id="nexusKeyStatus"></div><div class="muted" id="nexusKeySaved">Key: Saved (ends &hellip;${escapeHtml(last4)})</div></div>
                <div class="set-btns"><button id="nexusKeyCheckBtn">Check</button>
                <button id="nexusKeyChangeBtn">Change</button>
                <button id="nexusKeyRemoveBtn">Remove</button></div></div>
        `;
        $('nexusKeyCheckBtn').addEventListener('click', () => runNexusKeyCheck(''));
        $('nexusKeyChangeBtn').addEventListener('click', () => { nexusKeyEditing = true; nexusKeyState = null; renderNexusKeyField(last4); });
        $('nexusKeyRemoveBtn').addEventListener('click', () => { nexusKeyRemoving = true; renderNexusKeyField(last4); });
        checkSavedNexusKeyOnce();
        return;
    }
    field.innerHTML = `
        <div class="inline"><input type="password" id="nexusApiKeyInput"><button id="nexusKeyCheckBtn" disabled>Check</button><button id="saveNexusKeyBtn">Save</button></div>
        <div id="nexusKeyStatus"></div>
    `;
    paintNexusKeyStatus();
    $('nexusApiKeyInput').addEventListener('input', () => {
        nexusKeyState = null; // the status no longer describes the box
        paintNexusKeyStatus();
        $('nexusKeyCheckBtn').disabled = !$('nexusApiKeyInput').value.trim();
    });
    $('nexusKeyCheckBtn').addEventListener('click', () => { const key = $('nexusApiKeyInput').value.trim(); if (key) runNexusKeyCheck(key); });
    $('saveNexusKeyBtn').addEventListener('click', async () => {
        const key = $('nexusApiKeyInput').value.trim();
        if (!key) return;
        await api('POST', '/api/settings', { nexusApiKey: key });
        nexusKeyEditing = false;
        // A Nexus row's own status can depend on this (queue: plugins-tab-notice-saved-settings,
        // 2026-09-30) -- refresh regardless of whether the key turns out to actually be valid below.
        refreshState();
        await runNexusKeyCheck(key);
        await loadSettings();
    });
}

// Settings: on Windows the folder boxes only show the folder and Browse changes it. Both ways end in saveFolderSetting.
let settingsPlatform = 'win32';
var canBrowseFolders = true; // false only where there is no folder chooser (var: the not-found message above reads it)
const FOLDER_SETTING_KEYS = { downloadFolderInput: 'downloadFolder', skyrimInstallPathInput: 'skyrimInstallPath', skyrimNetFolderInput: 'skyrimNetFolder', mo2FolderInput: 'mo2Folder', vortexStagingFolderInput: 'vortexStagingFolder' };
function applyPlatformSettings(cfg) {
    settingsPlatform = cfg.platform || 'win32';
    for (const id of Object.keys(FOLDER_SETTING_KEYS)) $(id).readOnly = true; // the boxes only show the folder
}
// A folder typed or chosen for one setting. Where it is typed it is checked first (the same words as the setup); a problem shows under the box and nothing is saved.
function folderWarnBox(input) {
    const row = input.parentElement;
    let box = row.parentElement.querySelector('.typed-warn');
    if (!box) { box = document.createElement('div'); box.className = 'req-warn typed-warn'; row.insertAdjacentElement('afterend', box); }
    return box;
}
async function typedFolderProblem(key, folder) {
    if (key === 'skyrimInstallPath') {
        const r = await api('POST', '/api/setup/skyrim-check', { path: folder });
        return r.state === 'found' ? '' : "SkyrimSE.exe or SkyrimVR.exe isn't in that folder. Please pick the main game folder.";
    }
    if (key === 'downloadFolder' || key === 'vortexStagingFolder') {
        const r = await api('POST', '/api/setup/folder-check', { path: folder, kind: key === 'downloadFolder' ? 'downloads' : 'mods' });
        return window.setupFlow.folderProblemText(r.problem);
    }
    return '';
}
async function saveFolderSetting(input, path) {
    const key = FOLDER_SETTING_KEYS[input.id];
    input.value = path;
    const notesWereOn = key === 'downloadFolder' && !$('mo2NotesToggle').classList.contains('off');
    const saved = await api('POST', '/api/settings', { [key]: path });
    if (key === 'downloadFolder' && saved && !saved.error) {
        paintMo2Notes(saved);
        if (notesWereOn && !saved.mo2DownloadNotes) await setMo2NotesSetting(true); // another downloads folder: asked again
    }
    if (key === 'mo2Folder' || key === 'skyrimInstallPath' || key === 'vortexStagingFolder') await loadSettings(); // the server may have filled in the other folders
    else if (saved) paintMo2Folder(saved);
    // Every one of these three folders is something a Plugins-tab row depends on (queue:
    // plugins-tab-notice-saved-settings, 2026-09-30) -- refresh unconditionally, not just for
    // the Skyrim folder as before.
    refreshState();
    if (key === 'skyrimInstallPath' || key === 'skyrimNetFolder' || key === 'mo2Folder') loadTheme();
    if (key === 'skyrimNetFolder' || key === 'mo2Folder') { try { renderPlugins(await api('POST', '/api/check', { force: false })); } catch { /* the next check shows it */ } }
}
document.querySelectorAll('[data-browse]').forEach((btn) => {
    btn.addEventListener('click', async () => {
        const input = $(btn.dataset.browse);
        const { path } = await api('POST', '/api/settings/browse-folder', { title: btn.dataset.title, initialDir: input.value || undefined });
        if (!path) return;
        await saveFolderSetting(input, path);
    });
});
Object.keys(FOLDER_SETTING_KEYS).forEach((id) => {
    $(id).addEventListener('change', async () => {
        if (settingsPlatform === 'win32') return; // on Windows the boxes are read-only; only Browse changes them
        const typed = $(id).value.trim();
        if (!typed) return;
        await saveFolderSetting($(id), typed);
    });
});

function wireToggle(el, settingKey) {
    el.addEventListener('click', async () => {
        const nowOff = !el.classList.contains('off');
        el.classList.toggle('off', nowOff);
        await api('POST', '/api/settings', { [settingKey]: !nowOff });
        // Turning "Download updates automatically" on can itself start real downloads immediately
        // (server-side, see maybeAutoDownloadNow) -- refresh so that shows up right away rather
        // than waiting for the next poll/Check now (queue: plugins-tab-notice-saved-settings,
        // 2026-09-30).
        refreshState();
    });
}
// The adult switch: turning it ON asks "Are you 18 or older?" the first time (the answer Yes is remembered on this PC); No leaves it off
// and asks again next time. Turning it off never asks. Only here: nothing else on the page can turn adult listings on.
let adultConfirmed = false;
// -> whether the switch ends up on. Setup's Final options step calls this too, so both places ask the same question the same way.
async function setAdultSetting(turnOn) {
    const el = $('showAdultToggle');
    if (!turnOn) {
        el.classList.add('off');
        await api('POST', '/api/settings', { showAdultNotInstalled: false });
        refreshState();
        return false;
    }
    if (!adultConfirmed) {
        const yes = await new Promise((resolve) => {
            $('adultOverlay').style.display = 'flex';
            const done = (v) => { $('adultOverlay').style.display = 'none'; $('adultYesBtn').onclick = $('adultNoBtn').onclick = null; resolve(v); };
            $('adultYesBtn').onclick = () => done(true);
            $('adultNoBtn').onclick = () => done(false);
        });
        if (!yes) return false; // the switch stays off
        adultConfirmed = true;
        el.classList.remove('off');
        await api('POST', '/api/settings', { showAdultNotInstalled: true, adultConfirmed: true });
    } else {
        el.classList.remove('off');
        await api('POST', '/api/settings', { showAdultNotInstalled: true });
    }
    refreshState();
    return true;
}
$('showAdultToggle').addEventListener('click', () => setAdultSetting($('showAdultToggle').classList.contains('off')));
wireToggle($('checkOnVortexStartToggle'), 'checkOnVortexStart');
wireToggle($('autoDownloadToggle'), 'autoDownload');
wireToggle($('tellNewModPacerToggle'), 'tellNewModPacer');
wireToggle($('keepLogToggle'), 'keepLog');
wireToggle($('showModPicturesToggle'), 'showModPictures');
wireToggle($('ignoreDisabledModsToggle'), 'ignoreDisabledMods');
wireToggle($('deleteOldDownloadToggle'), 'deleteOldDownloadAfterUpdate');

// --- SkyrimNet theme ---
// Always matches whatever theme the player picked in SkyrimNet's own dashboard -- no theme picker
// here (queue: skyrimnet-themes, 2026-09-30). /api/theme re-reads SkyrimNet's real settings file
// fresh every time this loads, and style.css's own `:root` already has Dragonborn's colors as a
// safe default, so a slow or failed fetch never leaves the page looking broken -- just untouched.
async function loadTheme() {
    try {
        const theme = await api('GET', '/api/theme');
        const root = document.documentElement.style;
        root.setProperty('--accent', theme.accent);
        root.setProperty('--bg', theme.bg);
        root.setProperty('--text', theme.text);
        root.setProperty('--status-success', theme.status.success);
        root.setProperty('--status-warning', theme.status.warning);
        root.setProperty('--status-error', theme.status.error);
        root.setProperty('--status-info', theme.status.info);
    } catch {
        // Stay on style.css's own Dragonborn default -- never a broken/blank page over a cosmetic
        // feature.
    }
}

// --- Startup ---
// ---- Mod manager choice (queue: ask-which-mod-manager, 2026-10-01) ----

// Settings tab: the helper status line (Vortex only), and hiding what only makes sense
// for Vortex when MO2 is chosen. A mod manager not chosen yet shows as Vortex, the old behavior.
function applyModManagerSettings(cfg) {
    const manager = cfg.modManager === 'mo2' ? 'mo2' : 'vortex';
    const vortexOnly = manager === 'vortex';
    $('checkOnVortexStartLabel').style.display = vortexOnly ? '' : 'none';
    $('deleteOldLabel').style.display = vortexOnly ? '' : 'none';
    lastSettingsCfg = vortexOnly ? cfg : null;
    renderHelperSettingsLine(cfg);
}

// The Bridge line at the top of Settings (Vortex only): installed, or not (with the way to get the bundled .zip).
let lastSettingsCfg = null;
function renderHelperSettingsLine(cfg) {
    const el = $('helperStatus'); // the green pill (header, right); a problem or an action takes the whole line under the header instead
    el.className = '';
    const vortexOnly = (cfg.modManager === 'mo2' ? 'mo2' : 'vortex') === 'vortex';
    if (!vortexOnly || cfg.helperInstalled === null || cfg.helperInstalled === undefined) { el.innerHTML = ''; return; }
    if (cfg.helperInstalled && cfg.bridge && cfg.bridge.outdated && cfg.helperBundled) {
        const parts = bundledHelperParts(true, null); // installed, but older than ModPacer needs: the same words as the banner
        el.className = 'set-wide'; el.innerHTML = `<span class="muted">&#9888;&#65039; ${escapeHtml(parts.title)}</span>${parts.body ? `<div style="margin-top:8px">${parts.body}</div>` : ''}${parts.actions ? `<div class="callout__actions">${parts.actions}</div>` : ''}`;
    } else if (cfg.helperInstalled) {
        const b = cfg.bridge || null;
        const ver = b && b.version ? ` ${escapeHtml(b.version)}` : '';
        el.innerHTML = `<span class="set-pill">&#10003; Vortex Bridge${ver} is installed</span>`;
        if (b && b.answering && b.newerBundled && cfg.helperBundled) { el.className = 'set-wide'; el.innerHTML += `<div class="muted">${escapeHtml(window.setupFlow.bridgeNewerText(b.version, b.bundledVersion))}</div><div class="callout__actions"><button class="primary" data-action="open-helper-zip">Get the Vortex Bridge</button></div>`; }
    } else if (cfg.helperBundled) {
        const parts = bundledHelperParts();
        el.className = 'set-wide'; el.innerHTML = `<span class="muted">&#9888;&#65039; ${escapeHtml(parts.title)}</span>${parts.body ? `<div style="margin-top:8px">${parts.body}</div>` : ''}${parts.actions ? `<div class="callout__actions">${parts.actions}</div>` : ''}`;
    } else {
        el.className = 'set-wide'; el.innerHTML = `<span class="muted">&#9888;&#65039; Vortex Bridge isn't installed. ModPacer works best with it: updates install directly into Vortex, stay in your collections, and check for updates when Vortex starts. <a href="${escapeHtml(cfg.helperDownloadUrl)}" target="_blank" rel="noopener noreferrer">Get the Vortex Bridge</a></span>`;
    }
}


// Help bubbles: hover/focus shows one, click or tap pins it open, click-away closes it.
(function wireHelpBubbles() {
    const helps = Array.from(document.querySelectorAll('.help[data-help]'));
    const pop = (h) => $('help-' + h.dataset.help);
    const setOpen = (h, open) => { h.classList.toggle('open', open); pop(h).classList.toggle('open', open); };
    const closeAll = (except) => helps.forEach((h) => { if (h !== except) { h._pinned = false; setOpen(h, false); } });
    helps.forEach((h) => {
        h._pinned = false;
        h.addEventListener('mouseenter', () => { closeAll(h); setOpen(h, true); });
        h.addEventListener('mouseleave', () => { if (!h._pinned) setOpen(h, false); });
        h.addEventListener('focus', () => { closeAll(h); setOpen(h, true); });
        h.addEventListener('blur', () => { if (!h._pinned) setOpen(h, false); });
        h.addEventListener('click', (e) => { e.stopPropagation(); h._pinned = !h._pinned; closeAll(h); setOpen(h, h._pinned); });
        h.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); h.click(); }
            if (e.key === 'Escape') { h._pinned = false; setOpen(h, false); }
        });
    });
    document.addEventListener('click', (e) => {
        if (e.target.closest('.help-pop')) return;
        closeAll(null);
    });
})();

// ---- Start Vortex (queue: ask-to-start-vortex, 2026-10-01) ----
// The frame is this app's own modal (the same .overlay/.card the other popups use); the decisions
// live in start-vortex.js so they can be tested without a page.
function modManagerPopupOpen() {
    return $('modManagerOverlay').style.display !== 'none';
}
const startVortexUi = {
    showAsk({ canOpen }) {
        $('startVortexAsk').style.display = '';
        $('startVortexWait').style.display = 'none';
        $('startVortexSlow').style.display = 'none';
        $('startVortexOpenBtn').style.display = canOpen ? '' : 'none';
        $('startVortexOverlay').style.display = 'flex';
        return new Promise((resolve) => {
            const done = (choice) => {
                $('startVortexCancelBtn').onclick = $('startVortexContinueBtn').onclick = $('startVortexOpenBtn').onclick = null;
                resolve(choice);
            };
            $('startVortexCancelBtn').onclick = () => done('cancel');
            $('startVortexContinueBtn').onclick = () => done('continue');
            $('startVortexOpenBtn').onclick = () => done('open');
        });
    },
    showWaiting() {
        vortexStartingByPlayer = true;
        if (lastRenderedState) renderPlugins(lastRenderedState);
        $('startVortexAsk').style.display = 'none';
        $('startVortexWait').style.display = '';
        return new Promise((resolve) => { $('startVortexWaitCancelBtn').onclick = () => { $('startVortexWaitCancelBtn').onclick = null; resolve('cancel'); }; });
    },
    showSlowNote() { $('startVortexSlow').style.display = ''; },
    close() {
        $('startVortexOverlay').style.display = 'none';
        if (vortexStartingByPlayer) {
            vortexStartingByPlayer = false;
            if (lastRenderedState) renderPlugins(lastRenderedState);
        }
    },
};
const startVortexFlow = createStartVortexFlow({
    getStatus: () => api('GET', '/api/vortex-status'),
    openVortex: () => api('POST', '/api/open-vortex'),
    ui: startVortexUi,
});

// Page load: settings first (it may open the mod manager popup, which goes first), then the state,
// then -- only if Vortex needs starting -- the Start Vortex popup; once Vortex answers, run the check
// so the rows get their Update buttons.
(async function initialLoad() {
    $('moreFromMe').innerHTML = moreFromMe.render();
    loadTheme();
    $('appNameLink').dataset.url = MODPACER_PAGE_URL;
    api('GET', '/api/ping').then((p) => { if (p && p.version) $('appVersion').textContent = 'v' + p.version; }).catch(() => {});
    try { await loadSettings(); } catch { /* the page still works without it */ }
    await refreshState();
    // Setup not finished: the step-by-step pop-up opens by itself (queue: first-run-setup-steps, 2026-10-03) -- unless
    // the player already started it, then the page shows "Finish setup" and they come back when ready.
    const st = lastRenderedState;
    // A deploy that was already running when the page loaded (a reload): follow it instead of showing nothing.
    if (st && st.deploy && st.deploy.state === 'running' && !deployBusy) {
        const waiting = st.pendingDeploy || [];
        askDeploy({ ids: waiting.map((p) => p.pluginId), titles: waiting.map((p) => p.title), allOk: true, skipAsk: true, follow: true });
    }
    if (st && st.needsSetup && st.setup && !st.setup.started) await setupUi.open({ step: st.setup.step || 1 });
    const result = await startVortexFlow.prompt({ blocked: modManagerPopupOpen() || !!(st && st.needsSetup) });
    // Every time the updater is opened it checks by itself, however recently it last checked (Vortex closed: the Start Vortex
    // window came first; Cancel or "Continue" just carries on to the check, exactly as a manual Check now would).
    // Not while setup is unfinished or the mod manager question is still open: those come first and start their own check.
    // (window.__NO_AUTO_CHECK turns it off: a hook for the page tests, which set up their own rows first.)
    if (result !== 'skipped' && !(st && st.needsSetup) && !window.__NO_AUTO_CHECK) await autoCheckOnOpen(st);
    autoCheckPending = false;
    if (lastRenderedState) renderPlugins(lastRenderedState);
})();

// The automatic check when the page opens. If the headless check Vortex started is still running (another process), the page just shows
// "Checking..." until it is done and then does its own (by then Vortex is ready, so it is quick) -- never two at once.
async function autoCheckOnOpen(st) {
    $('checkNowBtn').disabled = true;
    try {
        if (st && st.checkingElsewhere) {
            for (let i = 0; i < 240; i++) {
                await new Promise((r) => setTimeout(r, 1500));
                let s; try { s = await api('GET', '/api/state'); } catch { break; }
                if (!s.checkingElsewhere) break;
            }
        }
        renderPlugins(await api('POST', '/api/check', { force: false }));
    } catch { refreshState(); } finally { $('checkNowBtn').disabled = false; }
}
