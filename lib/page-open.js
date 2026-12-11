'use strict';
// One ModPacer page, not a new tab at every start (the same rule as MultiProxy's dashboard_open.py).
// An open page checks in every few seconds (web/public/page-beat.js). A start gives it a moment to do so and opens nothing when it does; the page
// then reloads itself. The last check-in is also kept on disk, so a restart or an update knows a tab was open lately and waits longer for it: a
// hidden tab's timer fires only about once a minute. Only automatic openings ask here: something the person clicks always opens.
const fs = require('fs');
const { dataPath } = require('./data-dir');

const CHECK_IN_MS = 4000;
const RECENT_MS = 300000;          // a page seen this long ago counts as "a tab is open"
const HIDDEN_CHECK_IN_MS = 70000;  // the longest a start waits for such a tab
const SAVE_EVERY_MS = 10000;

const file = () => dataPath('page-last-seen.json');

function seenRecently(now) {
    try {
        const age = now - JSON.parse(fs.readFileSync(file(), 'utf8')).seenAt;
        return age >= 0 && age <= RECENT_MS;
    } catch { return false; }
}

// One per running server. `instance` names this run: a page that hears another name than the one it started with reloads itself.
function createPageOpen({ now = Date.now, checkInMs = CHECK_IN_MS, hiddenCheckInMs = HIDDEN_CHECK_IN_MS } = {}) {
    const waitMs = seenRecently(now()) ? hiddenCheckInMs : checkInMs; // read before this run's own pages write
    const waiting = new Set();
    let seen = false;
    let savedAt = 0;
    return {
        instance: `${now()}-${process.pid}`,
        pageSeen() {
            seen = true;
            for (const done of waiting) done(true);
            if (now() - savedAt < SAVE_EVERY_MS) return;
            savedAt = now();
            try { fs.writeFileSync(file(), JSON.stringify({ seenAt: savedAt })); } catch { /* only the longer wait is lost */ }
        },
        // -> true when a page has checked in with this run, false when none did in time.
        waitForPage() {
            if (seen) return Promise.resolve(true);
            return new Promise((resolve) => {
                const done = (open) => { clearTimeout(timer); waiting.delete(done); resolve(open); };
                const timer = setTimeout(done, waitMs, false);
                waiting.add(done);
            });
        },
    };
}

module.exports = { createPageOpen, CHECK_IN_MS, RECENT_MS, HIDDEN_CHECK_IN_MS };
