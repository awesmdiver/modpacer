'use strict';
// This page tells ModPacer it is open, every few seconds (a hidden tab too, when the browser lets its timer run), so a start opens no second tab
// (lib/page-open.js). When another run of ModPacer answers (a restart or an update), the page reloads itself, on the tab it was showing. No words.
(function () {
    const TAB_KEY = 'mpReloadTab';
    let startedWith = null;
    let busy = false;

    function reload() {
        try {
            const tab = document.querySelector('.tab.active');
            if (tab) window.sessionStorage.setItem(TAB_KEY, tab.dataset.tab);
        } catch { /* it comes back on Mods */ }
        (window.__reloadPage || (() => window.location.reload()))(); // __reloadPage: a hook for the page test
    }

    async function beat() {
        if (busy) return;
        busy = true;
        try {
            const res = await fetch('/api/alive', { method: 'POST', headers: { 'X-ModPacer': '1' }, cache: 'no-store' });
            const served = res.ok ? (await res.json()).served : null;
            if (served && !startedWith) startedWith = served;
            else if (served && served !== startedWith) { startedWith = served; reload(); }
        } catch { /* ModPacer is not running just now */ }
        finally { busy = false; }
    }

    window.addEventListener('load', () => {
        try {
            const was = window.sessionStorage.getItem(TAB_KEY);
            window.sessionStorage.removeItem(TAB_KEY);
            const tab = was && was !== 'main' && document.querySelector(`.tab[data-tab="${was}"]`);
            if (tab) tab.click();
        } catch { /* it stays on Mods */ }
    });
    window.pageBeat = beat;
    beat();
    setInterval(beat, 3000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });
})();
