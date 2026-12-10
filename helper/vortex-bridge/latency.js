// Slow calls, dropped calls and busy spells (0.37.0): so the Bridge's own timeouts can be counted.
//
// WHY: the Bridge runs on Vortex's own busy thread. While Vortex is flat out (updating a collection kept it
// busy for about 3 minutes), a caller's request waits in line, and the caller may give up first. Nothing
// reached Vortex's log about that. This writes short lines through the Bridge's normal log (so they land in
// vortex.log) and nothing anywhere else.
//
// PRIVACY: a line holds a time, a route with every changing part replaced by a name (never a mod or plugin
// name), and a number of seconds. No query, no body, no header.
//
// COST: nothing runs per request except two listeners and a clock read; one timer ticks twice a second
// and does a subtraction. Quiet times write nothing.

const SLOW_MS = 2000;       // a call answered later than this is "slow"
const LATE_MS = 2000;       // a timer firing later than this means Vortex was not responding
const TICK_MS = 500;
const SUMMARY_MS = 10 * 60 * 1000;
const MAX_LINES = 50;       // detail lines per summary window; after that only the summary counts them

// Every fixed route the Bridge answers. Anything else is written as a placeholder, so a path a caller made
// up (or one that carries a name) can never reach the log.
const STATIC_ROUTES = new Set([
    '/health', '/mods', '/categories', '/downloads', '/paths', '/profiles', '/health-check/settings',
    '/rules/apply', '/rules/apply-batch', '/mods/set-attributes', '/mods/set-archive-id', '/mods/deploy',
    '/mods/deploy-all', '/mods/deploy-all/progress', '/notifications', '/history', '/history/info',
    '/history/picture', '/mods/set-enabled', '/mods/set-enabled-batch', '/mods/remove',
    '/mods/remove-record-only', '/mods/create', '/mods/create-batch', '/downloads/register-local',
    '/downloads/set-installed', '/downloads/remove-record-only', '/downloads/remove', '/notify',
    '/plugin-updater/notify', '/profiles/mods/set-enabled', '/profiles/plugins/set-enabled',
    '/profiles/plugins/set-order', '/profiles/switch', '/mods/install-archive', '/mods/put-files',
]);

function routeLabel(url) {
    const path = String(url || '').split('?')[0];
    if (STATIC_ROUTES.has(path)) return path;
    if (/^\/rules\/[^/]+$/.test(path)) return '/rules/:modId';
    if (/^\/plugins\/[^/]+$/.test(path)) return '/plugins/:pluginName';
    if (/^\/plugins\/[^/]+\/set-enabled$/.test(path)) return '/plugins/:pluginName/set-enabled';
    if (/^\/mods\/[^/]+$/.test(path)) return '/mods/:modId';
    return '(unknown route)';
}

const secs = (ms) => (ms / 1000).toFixed(1);
const stamp = (ms) => new Date(ms).toISOString();

function createLatencyWatch(options = {}) {
    const log = options.log || (() => {});
    const now = options.now || Date.now;
    const slowMs = options.slowMs || SLOW_MS;
    const lateMs = options.lateMs || LATE_MS;
    const tickMs = options.tickMs || TICK_MS;
    const summaryMs = options.summaryMs || SUMMARY_MS;
    const maxLines = options.maxLines || MAX_LINES;

    let slow = 0, dropped = 0, spells = 0, longest = 0, written = 0, held = 0;
    let windowStart = now();
    let timer = null;
    let lastTick = now();
    let spell = null; // { from, lateMs } while a busy spell is still going

    function note(line) {
        if (written >= maxLines) { held++; return; }
        written++;
        log('warn', line);
    }

    function watchRequest(req, res) {
        const start = now();
        const route = `${req.method} ${routeLabel(req.url)}`;
        let done = false;
        const check = () => {
            if (done) return;
            done = true;
            const took = now() - start;
            if (!res.writableFinished) {
                dropped++;
                longest = Math.max(longest, took);
                note(`[vortex-bridge] dropped call at ${stamp(now())}: ${route} was hung up on after waiting ${secs(took)} s`);
            } else if (took > slowMs) {
                slow++;
                longest = Math.max(longest, took);
                note(`[vortex-bridge] slow call at ${stamp(now())}: ${route} took ${secs(took)} s to answer`);
            }
        };
        // 'close' comes after 'finish' on a normal answer, and alone when the caller hangs up first.
        res.on('close', check);
    }

    function endSpell() {
        if (!spell) return;
        spells++;
        longest = Math.max(longest, spell.lateMs);
        note(`[vortex-bridge] Vortex was busy: it did not respond from ${stamp(spell.from)} for ${secs(spell.lateMs)} s`);
        spell = null;
    }

    function summarise() {
        endSpell();
        if (slow || dropped || spells) {
            const more = held ? ` (${held} more lines left out)` : '';
            log('warn', `[vortex-bridge] last ${Math.round(summaryMs / 60000)} min: ${slow} slow, ${dropped} dropped, longest ${secs(longest)} s${more}`);
        }
        slow = dropped = spells = longest = written = held = 0;
        windowStart = now();
    }

    function tick() {
        const t = now();
        const late = t - lastTick - tickMs;
        if (late > lateMs) {
            // Late ticks that follow each other are one spell; it is written once, when a tick is on time.
            if (spell) spell.lateMs += t - lastTick;
            else spell = { from: lastTick, lateMs: t - lastTick };
        } else {
            endSpell();
        }
        lastTick = t;
        if (t - windowStart >= summaryMs) summarise();
    }

    function start() {
        if (timer) return;
        lastTick = windowStart = now();
        timer = setInterval(tick, tickMs);
        if (timer.unref) timer.unref();
    }

    function stop() {
        if (timer) clearInterval(timer);
        timer = null;
        endSpell();
    }

    return { watchRequest, start, stop, tick, summarise };
}

module.exports = { createLatencyWatch, routeLabel, SLOW_MS, LATE_MS, TICK_MS, SUMMARY_MS, MAX_LINES };
