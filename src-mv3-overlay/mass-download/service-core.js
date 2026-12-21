// mass-download/service-core.js
// Mass-download logic functions for service.js.
// Loaded via importScripts() after service-init.js.
//
// Dependencies (must be available as globals):
//   - manifest, cachedPrefs, cachedSieveRes (from upstream service.js)
//   - cfg (from upstream, via app.js)
//   - platform (from upstream)
//   - chrome.* APIs
//
// Variables (from service-init.js):
//   - filterQueue, downloadQueue, activeFilters, activeDownloads, scanInProgress, contentScanDone
//   - downloadProgress, downloadStats, downloadProgressTabId, downloadInitiatorTabId
//   - globalProcessedUrls, globalProcessedMediaHashes, activeControllers

// --- Progress Tab Management ---

let progressTabPromise = null;

// Push to the progress tab. The tab is an extension PAGE (no content/user
// script), so chrome.tabs.sendMessage never reaches it — use a runtime
// broadcast tagged forProgressTab. Content/user scripts receive the same
// message but their onMessage handlers ignore the unknown cmds. The tab's own
// runtime.onMessage listener is always the delivery target while it is open.
// How much work is still UNFINISHED (2026-09-14). Every other number the tab and
// the Saved Log show counts what is already DONE (found / prefiltered / skipped /
// downloaded), so a frozen queue and a finished session look exactly alike:
// live 2026-09-13 21:52 the owner saw a pause, read it as "the downloads are
// over", and the session had 68 items still queued. This is the missing half.
//
// `stalled` is the unambiguous signature and deliberately not a guess from a
// timer: work is waiting (queued > 0) and NOTHING is in flight — no filter and
// no download — so nothing can move it without a new event (the wake-up alarm,
// a message, or a worker restart).
var mdLastProgressAt = 0;
// Monotonic page order assigned when an item is found. The download queue is
// kept sorted by it so filter-completion timing cannot reorder files (F-15).
var mdPageOrder = 0;
// Last failed snapshot write, surfaced in the tab/log instead of lost silently.
var mdSnapshotError = null;

// --- Saved Log event timeline (real wall-clock timestamps) -----------------
// Every operation is appended as [epochMs, source, kind, detail] and flushed
// to chrome.storage.session in small chunks, so a worker death does not wipe
// the log. Save Log merges chunks by timestamp and prints wall clock + offset.
const MD_EVENT_PREFIX = 'mdEvChunk:';
const MD_EVENT_CHUNK_MAX = 250;
const MD_EVENT_DETAIL_MAX = 160;
const MD_EVENT_FLUSH_MS = 150;
const MD_EVENT_MAX_EVENTS = 60000;
var mdEventBuf = [];
var mdEventFlushTimer = null;
var mdEventFlushChain = Promise.resolve();
var mdEventEpoch = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
var mdEventChunkSeq = 0;

function mdEventDetail(v) {
    if (v === null || v === undefined) return '';
    let s;
    if (typeof v === 'string') s = v;
    else { try { s = JSON.stringify(v); } catch (e) { s = String(v); } }
    return s.replace(/\s+/g, ' ').slice(0, MD_EVENT_DETAIL_MAX);
}

function mdLogEvent(kind, detail, src) {
    try {
        mdEventBuf.push([Date.now(), src === 'page' ? 'page' : 'sw', String(kind || 'event').slice(0, 48), mdEventDetail(detail)]);
        if (mdEventBuf.length >= MD_EVENT_CHUNK_MAX) mdEventFlush();
        else if (!mdEventFlushTimer) mdEventFlushTimer = setTimeout(function () { mdEventFlushTimer = null; mdEventFlush(); }, MD_EVENT_FLUSH_MS);
    } catch (e) { /* diagnostics only */ }
}

function mdLogEvents(raw) {
    if (!Array.isArray(raw)) return;
    for (let i = 0; i < raw.length; i++) {
        const e = raw[i];
        if (!Array.isArray(e) || e.length < 3) continue;
        const t = Number(e[0]);
        if (!isFinite(t)) continue;
        mdEventBuf.push([t, e[1] === 'page' ? 'page' : 'sw', String(e[2] || 'event').slice(0, 48), mdEventDetail(e[3])]);
        if (mdEventBuf.length >= MD_EVENT_CHUNK_MAX) mdEventFlush();
    }
    if (mdEventBuf.length && !mdEventFlushTimer) mdEventFlushTimer = setTimeout(function () { mdEventFlushTimer = null; mdEventFlush(); }, MD_EVENT_FLUSH_MS);
}

function mdEventFlush() {
    if (mdEventFlushTimer) { clearTimeout(mdEventFlushTimer); mdEventFlushTimer = null; }
    if (!mdEventBuf.length) return mdEventFlushChain;
    const chunk = mdEventBuf.splice(0, mdEventBuf.length);
    const key = MD_EVENT_PREFIX + mdEventEpoch + ':' + (++mdEventChunkSeq);
    mdEventFlushChain = mdEventFlushChain.then(function () {
        try { return chrome.storage.session.set({ [key]: chunk }).catch(function () {}); }
        catch (e) { return undefined; }
    }).catch(function () {});
    return mdEventFlushChain;
}

function mdEventReset() {
    mdEventBuf = [];
    if (mdEventFlushTimer) { clearTimeout(mdEventFlushTimer); mdEventFlushTimer = null; }
    mdEventEpoch = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    mdEventChunkSeq = 0;
    const keep = MD_EVENT_PREFIX + mdEventEpoch + ':';
    mdEventFlushChain = mdEventFlushChain.then(function () {
        try {
            return chrome.storage.session.get(null).then(function (all) {
                const keys = Object.keys(all || {}).filter(function (k) {
                    return k.indexOf(MD_EVENT_PREFIX) === 0 && k.indexOf(keep) !== 0;
                });
                if (keys.length) return chrome.storage.session.remove(keys);
            });
        } catch (e) { return undefined; }
    }).catch(function () {});
}

function mdEventSnapshot() {
    return mdEventFlush().then(function () {
        return new Promise(function (resolve) {
            const finish = function (events) {
                const flat = Array.isArray(events) ? events.slice() : [];
                flat.sort(function (a, b) { return (Number(a[0]) || 0) - (Number(b[0]) || 0); });
                if (flat.length > MD_EVENT_MAX_EVENTS) {
                    const keepHead = 5000, keepTail = MD_EVENT_MAX_EVENTS - keepHead;
                    const omitted = flat.length - keepHead - keepTail;
                    const at = flat[keepHead] ? flat[keepHead][0] : Date.now();
                    resolve(flat.slice(0, keepHead).concat([[at, 'sw', 'events_omitted', String(omitted) + ' events omitted (cap ' + MD_EVENT_MAX_EVENTS + ')']], flat.slice(flat.length - keepTail)));
                } else resolve(flat);
            };
            try {
                chrome.storage.session.get(null).then(function (all) {
                    const flat = [];
                    for (const k in (all || {})) {
                        if (k.indexOf(MD_EVENT_PREFIX) !== 0 || !Array.isArray(all[k])) continue;
                        for (const e of all[k]) if (Array.isArray(e) && e.length >= 3) flat.push(e);
                    }
                    finish(flat);
                }).catch(function () { finish(mdEventBuf.slice()); });
            } catch (e) { finish(mdEventBuf.slice()); }
        });
    });
}

function mdPendingSnapshot() {
    return {
        filtering: activeFilters,
        downloading: activeDownloads,
        queued: filterQueue.length + downloadQueue.length,
        retries: activeRefererRetries,
        // The download queue alone (#17-C): the progress tab's "D of N"
        // denominator must not count filter-queue candidates that may still
        // be rejected.
        downloadQueued: downloadQueue.length,
        stalled: (filterQueue.length + downloadQueue.length) > 0
            && activeFilters === 0 && activeDownloads === 0 && activeRefererRetries === 0,
        // Seconds since the last row changed anything. Context for the tab; it is
        // NOT the freeze test (a big file with no progress events also sits here).
        idleSec: mdLastProgressAt ? Math.round((Date.now() - mdLastProgressAt) / 1000) : null,
        snapshotError: mdSnapshotError || null
    };
}

// Terminal row states — the only ones the outcome ledger may hold.
var MD_TERMINAL_STATUSES = { completed: 1, failed: 1, skipped: 1, canceled: 1 };

// The single place an outcome is recorded: updateDownloadProgress() calls this
// for every row transition. Moving an item between buckets (instead of
// incrementing per transition) is what keeps the summary honest for retried
// items — see mdSessionOutcomes in service-init.js. A non-terminal write (a
// retry re-opening the row) drops the item from the ledger: it has no outcome
// yet.
function mdNoteOutcome(url, status) {
    if (!url) return;
    const next = MD_TERMINAL_STATUSES[status] ? status : null;
    const prev = mdOutcomeByUrl.get(url) || null;
    if (prev === next) return;
    if (prev) mdSessionOutcomes[prev]--;
    if (next) {
        mdOutcomeByUrl.set(url, next);
        mdSessionOutcomes[next]++;
    } else {
        mdOutcomeByUrl.delete(url);
    }
}

// Session phase as the PAGE reads it. The initiator tab's status panel polls
// this once a second (mdPollSessionStatus in content.js) rather than deriving a
// state machine from counters: the terminal truth lives HERE, in
// checkAllQueuesEmpty, and a page cannot own it.
//   none     — no session
//   scan     — the page is still walking its DOM
//   tail     — the scan is over and work continues with nothing on screen
//              (measured 319.4 s in the live log 2026-09-14 07:35)
//   done     — the scan ended and every queue drained naturally
//   canceled — the user stopped it (never reported as complete)
function mdSessionPhase() {
    if (userCanceled) return 'canceled';
    if (!contentScanDone) return scanInProgress ? 'scan' : 'none';
    const busy = filterQueue.length + downloadQueue.length
        + activeFilters + activeDownloads + activeRefererRetries + (mdHeldPending ? 1 : 0);
    return busy > 0 ? 'tail' : 'done';
}

// What the session actually delivered. Built from the ledger, NOT from the row
// table (capped, evicted) and NOT from transition counters (a failed item that
// was retried to success would be counted twice). Elapsed is wall-clock from
// the session start; null when there is no session to measure.
// Zero the ledger. Called on every new session start — ONE place, so the four
// counters and the per-url map can never get out of step.
function mdResetOutcomes() {
    mdLastWalkStatus = ''; // #18-1: a new session starts with a clean line
    MD_OUTCOME_KEYS.forEach(function (k) { mdSessionOutcomes[k] = 0; });
    mdOutcomeByUrl.clear();
    mdCompletedDownloadIds.clear();
}

// Which URL already owns this Chrome download id, if any. Pure lookup so the
// restore/adopt paths and the smoke harness agree on the duplicate rule.
function mdCompletedIdOwner(id) {
    if (id == null) return null;
    return mdCompletedDownloadIds.has(id) ? mdCompletedDownloadIds.get(id) : null;
}

// The live ledger as plain numbers (one shape, used by the compact payload and
// the summary). A copy: callers must not hold a reference to the live object.
function mdOutcomeCounts() {
    return {
        completed: mdSessionOutcomes.completed,
        failed: mdSessionOutcomes.failed,
        skipped: mdSessionOutcomes.skipped,
        canceled: mdSessionOutcomes.canceled
    };
}

// The file the session is downloading right now, for the status panel.
// Derived from the row table (≤100 rows) — the panel must never pull the list.
// Only a row that is really downloading counts: a queued or filtering item is
// not "now", and claiming it would be a fact we do not have.
function mdCurrentItemText() {
    for (const url in downloadProgress) {
        const e = downloadProgress[url];
        if (!e || e.status !== 'downloading') continue;
        const name = (e.task && e.task.filename)
            || (typeof e.url === 'string' ? e.url.split('/').pop() : '');
        if (name) return String(name).slice(0, 60);
    }
    return null;
}

function mdSessionSummary() {
    // Fields spelled out rather than spread from mdOutcomeCounts(): the smoke
    // harness cuts single functions out of the source and executes them, so a
    // summary that only works with its neighbour in scope would not be testable.
    // Elapsed is the RUN's wall-clock start, not this worker's: mdApplySnapshot
    // re-keys sessionStartTime so the progress tab does not call restored rows
    // "lost", but the banner total must still include time before a restart.
    const start = mdSessionOriginMs();
    return {
        completed: mdSessionOutcomes.completed,
        failed: mdSessionOutcomes.failed,
        skipped: mdSessionOutcomes.skipped,
        canceled: mdSessionOutcomes.canceled,
        elapsedSec: start ? Math.max(0, Math.round((Date.now() - start) / 1000)) : null,
        userCanceled: !!userCanceled
    };
}

// Snapshot fields come from a store that survives a worker restart, so every
// number is re-validated on the way in: a non-number, a negative or a NaN must
// become 0 rather than poison the summary.
function mdOutcomeCount(v) {
    const n = Number(v);
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function sendToProgressTab(msg) {
    if (!downloadProgressTabId) return;
    // Every push carries the unfinished counts with it: the item pushes alone
    // report transitions, and a session that STOPS producing them is precisely
    // the case that must stay visible.
    chrome.runtime.sendMessage({ ...msg, pending: mdPendingSnapshot(), paused: mdPaused, held: mdHeldCounts(), forProgressTab: true }).catch(() => {});
}

async function getOrCreateProgressTab(initiatorTabId) {
    if (progressTabPromise) return progressTabPromise;

    progressTabPromise = (async () => {
        const progressUrl = chrome.runtime.getURL('options/download-progress.html');
        // Close every existing progress tab — the tracked id AND any orphan left
        // behind by a service-worker restart (which loses downloadProgressTabId).
        // Otherwise a second copy lingers forever next to the previous content tab.
        const ids = new Set();
        if (downloadProgressTabId) ids.add(downloadProgressTabId);
        try {
            const existing = await chrome.tabs.query({ url: progressUrl });
            existing.forEach(t => ids.add(t.id));
        } catch (e) {
            console.warn(manifest.name + ': Could not query existing progress tabs', e);
        }
        // Await the removals BEFORE creating the replacement. Fire-and-forget
        // used to race the create, so two progress tabs could end up open — and
        // since the SW only pushes to the LAST registered id, the other one sits
        // there visibly empty (reported live 2026-09-12: "окно прогресса
        // дублируется, обе вкладки пустые").
        const staleIds = [...ids].filter(id => id != null);
        staleIds.forEach(id => console.info(manifest.name + ': Closing progress tab (ID: ' + id + ')'));
        await Promise.all(staleIds.map(id => chrome.tabs.remove(id).catch(() => {})));
        downloadProgressTabId = null;

        let createOptions = { url: progressUrl, active: false };

        if (initiatorTabId) {
            try {
                const initiatorTab = await chrome.tabs.get(initiatorTabId);
                createOptions.index = initiatorTab.index + 1;
                createOptions.openerTabId = initiatorTabId;
            } catch (e) {
                console.warn(manifest.name + ': Could not get initiator tab position');
            }
        }

        const newTab = await chrome.tabs.create(createOptions);
        downloadProgressTabId = newTab.id;
        console.info(manifest.name + ': Created new progress tab (ID: ' + newTab.id + ')');
        return newTab.id;
    })().finally(() => { progressTabPromise = null; });

    return progressTabPromise;
}

// --- Content-Type to Extension Mapping ---
const MIME_TO_EXT = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg',
    'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico',
    'image/vnd.microsoft.icon': '.ico', 'image/webp': '.webp',
    'image/bmp': '.bmp', 'image/tiff': '.tiff', 'image/avif': '.avif',
    'video/mp4': '.mp4', 'video/webm': '.webm', 'video/x-msvideo': '.avi',
    'video/quicktime': '.mov', 'video/x-matroska': '.mkv',
    'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/ogg': '.ogg',
    'audio/flac': '.flac', 'audio/aac': '.aac', 'audio/mp4': '.m4a',
};

const EXT_ALIASES = {
    '.jpeg': '.jpg',
    '.jpe': '.jpg',
    '.tif': '.tiff',
    '.htm': '.html',
    '.mpeg': '.mpg',
};

function normalizeExt(ext) {
    if (!ext) return '';
    ext = String(ext).toLowerCase();
    return EXT_ALIASES[ext] || ext;
}

function getUrlExtension(url) {
    try {
        const pathname = new URL(url, 'https://dummy.invalid').pathname;
        const m = pathname.match(/(\.[a-z0-9]{1,8})$/i);
        return m ? m[1].toLowerCase() : '';
    } catch (_) {
        const base = String(url).split(/[?#]/)[0];
        const m = base.match(/(\.[a-z0-9]{1,8})$/i);
        return m ? m[1].toLowerCase() : '';
    }
}

function isExcludedType(url, contentType, excludedList) {
    const normalizedList = (excludedList || []).map(normalizeExt);
    const urlExtension = normalizeExt(getUrlExtension(url));
    if (urlExtension && normalizedList.includes(urlExtension)) return true;
    if (contentType) {
        const mime = contentType.split(';')[0].trim().toLowerCase();
        const mappedExt = normalizeExt(MIME_TO_EXT[mime]);
        if (mappedExt && normalizedList.includes(mappedExt)) return true;
        if (normalizedList.includes(mime) || (excludedList || []).includes(mime)) return true;
    }
    return false;
}

// Safe normalization of the user's excludedExtensions preference: a
// non-string value (e.g. a corrupted or hand-edited chrome.storage entry)
// must never reach .split() and crash the filter pipeline.
function getExcludedExtensions(da) {
    const raw = da && da.excludedExtensions != null ? da.excludedExtensions : '.svg, .ico, .gif';
    if (typeof raw !== 'string') return [];
    return raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

// P2 (audit 2026-09-08): derive a display filename from the URL — same F5
// algorithm processDownloadQueue uses (garbage-basename detection, path-
// shaped query, MIME-based extension), plus filesystem sanitization. Used
// for rows that die in the FILTER phase ('skipped'/'failed'), which never
// reach processDownloadQueue and previously showed a raw URL basename
// ('index.php' for every XenForo item). Pure function; sanitized; safe for
// both display (progress tab, Save Log) and reuse by the download phase.
function deriveFilename(url, contentType) {
    try {
        const u = new URL(url);
        const pathname = u.pathname;
        let name = pathname.split('/').pop();
        const garbage = /^(?:index\.\w+|full|view|get|image|photo|media|attachment|page|file)$/i;
        if (!name || garbage.test(name) || !/\.[a-z0-9]{1,8}$/i.test(name)) {
            let segs = pathname.split('/').filter(Boolean);
            if (u.search.length > 1) {
                const q = u.search.slice(1).split('&')[0].split('=').pop();
                if (q && q.indexOf('/') > -1) segs = segs.concat(q.split('/').filter(Boolean));
            }
            let best = '';
            for (let si = segs.length - 1; si >= 0; si--) {
                const s = segs[si];
                if (!garbage.test(s) && s.length > 2) { best = s; break; }
            }
            if (best) {
                const mime = (contentType || '').split(';')[0].trim().toLowerCase();
                const ext = MIME_TO_EXT[mime] || '';
                const hasRealExt = /\.[a-z]{2,5}$/i.test(best);
                if (ext && !hasRealExt) best = best + ext;
            }
            if (best) name = best;
        }
        if (!name) return undefined;
        return String(name).replace(/[\\/:*?"<>|\r\n\x00-\x1f]/g, '_');
    } catch (_) {
        return undefined;
    }
}

function getFilterTimeouts() {
    const baseSec = Number(cachedPrefs?.da?.resolutionTimeout);
    const sec = Number.isFinite(baseSec) && baseSec >= 1 ? baseSec : 8;
    return {
        headMs: sec * 1000,
        getMs: Math.max(sec * 2000, 15000)
    };
}

// ---------------------------------------------------------------------------
// GEN-4 (2026-09-14): what the generation that died still had open.
//
// Two runs in a row (23:08 and 23:24 logs) showed the same picture: every
// generation ended 'abrupt' — no onSuspend, no error, no word at all — and the
// last one recorded activity ONE SECOND before its replacement started. A
// worker that dies that fast and that silently is being KILLED, not stopped,
// and Chrome documents exactly two kill conditions of this kind, both about
// requests that never finish: "a single request taking longer than 5 minutes"
// and "a fetch() response taking more than 30 seconds to arrive". Neither
// leaves a trace on our side — a dying worker is not around to be asked — so
// every long-running SW request is registered here, the periodic snapshot
// carries the registry, and the NEXT generation reports the age of the oldest
// request the dead one left open. One-sided by construction: a small number
// EXCLUDES a hung request as the cause; a large one is only consistent with it,
// because the dead time before the next event is included in the measurement.
// ---------------------------------------------------------------------------
const MD_INFLIGHT_MAX = 8;
var mdInflight = new Map();   // id -> { kind, url, startedAt, capMs }
var mdInflightSeq = 0;

// A URL for a human reading the Saved Log: host + a short path, query dropped
// (a log line is not a place for a media URL's parameters).
function mdInflightUrlShort(u) {
    try {
        const x = new URL(String(u));
        const p = x.pathname.length > 48 ? x.pathname.slice(0, 48) + '..' : x.pathname;
        return x.host + p;
    } catch (_) {
        return String(u == null ? '' : u).slice(0, 64);
    }
}

function mdInflightStart(kind, url, capMs) {
    // Keep the OLDEST entries: the oldest request is the one that can explain a
    // kill, while a busy second can have several short ones in flight.
    if (mdInflight.size >= MD_INFLIGHT_MAX) {
        let newestId = null, newestAt = -1;
        for (const [id, r] of mdInflight) {
            if (r.startedAt >= newestAt) { newestAt = r.startedAt; newestId = id; }
        }
        if (newestId) mdInflight.delete(newestId);
    }
    const id = 'r' + (++mdInflightSeq);
    mdInflight.set(id, {
        kind: String(kind || 'request'),
        url: mdInflightUrlShort(url),
        startedAt: Date.now(),
        capMs: Number.isFinite(capMs) && capMs > 0 ? capMs : 0
    });
    // A request starting is a state change worth persisting: without it the
    // snapshot could be a second older than the request that killed us.
    mdSchedulePersist();
    return id;
}

function mdInflightEnd(id) {
    if (id && mdInflight.delete(id)) mdSchedulePersist();
}

function mdInflightList() {
    const out = [];
    for (const r of mdInflight.values()) {
        out.push({ kind: r.kind, url: r.url, startedAt: r.startedAt, capMs: r.capMs });
    }
    out.sort(function (a, b) { return a.startedAt - b.startedAt; });
    return out.slice(0, MD_INFLIGHT_MAX);
}

// Pure: reads a dead generation's snapshot and says what it left open.
// `null` = that snapshot predates this field (older build) — the caller prints
// nothing. An EMPTY list is deliberately not null: "nothing was in flight" is a
// fact that excludes the hung-request explanation, and printing it is the whole
// point of one-sided reporting.
function mdInflightDeathInfo(snap, workerStartMs) {
    if (!snap || !Array.isArray(snap.inflight)) return null;
    if (!Number.isFinite(workerStartMs)) return null;
    let oldest = null;
    for (const r of snap.inflight) {
        if (!r || !Number.isFinite(r.startedAt)) continue;
        if (!oldest || r.startedAt < oldest.startedAt) oldest = r;
    }
    // Entries we cannot read are NOT "nothing in flight": an unreadable list
    // must print nothing instead of a claim the numbers do not support.
    if (!oldest) return snap.inflight.length ? null : { count: 0 };
    return {
        count: snap.inflight.length,
        kind: String(oldest.kind || 'request'),
        url: String(oldest.url || ''),
        oldestMs: Math.max(0, workerStartMs - oldest.startedAt),
        capMs: Number.isFinite(oldest.capMs) ? oldest.capMs : 0
    };
}

const MAX_FALLBACK_SIZE = 10 * 1024 * 1024;

function parseContentLength(headers) {
    const raw = headers.get('Content-Length');
    if (raw == null || raw === '') return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
}

async function readBodyCapped(response, maxBytes) {
    const known = parseContentLength(response.headers);
    if (known != null && known > maxBytes) {
        try { if (response.body) await response.body.cancel(); } catch (_) {}
        return { tooLarge: true, declared: known };
    }
    // Always stream with a cap — never trust Content-Length for the actual
    // body size: a small/absent header with a large (e.g. chunked/gzipped)
    // body would otherwise be fully buffered by response.blob() before the
    // size check, leaking an unbounded amount of memory into the SW.
    const reader = response.body && response.body.getReader ? response.body.getReader() : null;
    if (!reader) {
        try { if (response.body) await response.body.cancel(); } catch (_) {}
        return { error: 'No response body' };
    }
    let received = 0;
    const chunks = [];
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > maxBytes) {
            try { await reader.cancel(); } catch (_) {}
            return { tooLarge: true, declared: null };
        }
        chunks.push(value);
    }
    const type = response.headers.get('Content-Type') || '';
    return { blob: new Blob(chunks, { type }) };
}

// --- Message Handler Functions ---
// These are called from the upstream handleMessage switch.
// Each corresponds to a case in the mass-download switch block.

function handleDownloadAll(msg, sender, sendResponse) {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (!tabs[0]) {
            sendResponse({ status: 'error', message: 'No active tab' });
            return;
        }
        const tabId = tabs[0].id;
        mdSessionPrivate = tabs[0].incognito === true;
        downloadInitiatorTabId = tabId;
        mdSendToContent(tabId, { cmd: 'downloadAll' }, { frameId: 0 })
            .then(function (resp) {
                if (resp && (resp.status === 'error' || resp.status === 'already running')) {
                    sendResponse(resp);
                    return;
                }
                sendResponse({ status: 'initiated' });
            })
            .catch(function (e) {
                downloadInitiatorTabId = null;
                console.warn(manifest.name + ': Failed to send downloadAll to content script');
                sendResponse({ status: 'error', message: String(e && e.message || e) });
            });
    });
    return true;
}

function resetMassDownloadSession() {
    mdEventReset();
    mdPaused = false;
    mdClearHeld();
    globalProcessedUrls.clear();
    // Fix C-2 (2026-09-09 live test): the cross-host hash-key twin set clears
    // with the file-key set — same session lifecycle.
    globalProcessedMediaHashes.clear();
    activeRefererRetries = 0;
    refererRetryUrls.clear();
    // P-1: host modes and attempt seqs are session-scoped learning — drop
    // them with the rest of the retry state (a fresh scan re-probes hosts).
    // BT-08: null-prototype (see service-init.js) so a page-controlled key
    // such as '__proto__' can never silently no-op a write or leak a read.
    refererHostModes = Object.create(null);
    refererAttemptSeqMap = Object.create(null);
    // Preserve completed/skipped entries from previous scans for history.
    // BT-08: null-prototype — downloadProgress is keyed by absolute URLs, and
    // a plain {} here would silently restore the prototype defect on the very
    // first session reset (the declaration in service-init.js would be moot).
    const preserved = Object.create(null);
    for (const url in downloadProgress) {
        const entry = downloadProgress[url];
        const s = entry.status;
        // A 'completed' row whose file was an HTML page is not history, it is a
        // miscount: keeping it would carry 69 completed rows over 65 files into
        // the next scan. (The completion path deletes the .htm; the row that
        // adoption/snapshot restore made of it is what this keeps out.)
        if (s === 'completed' && entry.task
            && mdHtmlEntry({ mime: entry.task.contentType, name: entry.task._recordedName })) continue;
        if (s === 'completed' || s === 'skipped') {
            preserved[url] = entry;
        }
    }
    downloadProgress = preserved;
    downloadStats = { found: 0, prefiltered: 0, skipped: 0, downloaded: 0 };
    // A new session starts its own ledger (the preserved rows above are history
    // and stay visible, but they are not outcomes of THIS run).
    mdResetOutcomes();
    // FIX-DUP-2: and its own "what have we written" index. The next query is bounded
    // by the NEW run's start, so a page the user asks for again is downloaded again
    // — while the adopted files of a recovered session still count as already here.
    // FIX-DUP-3/4: a new scan is a new RUN — its own origin, and no inherited restore
    // marks (a page the user asks for again must still download again).
    mdRunOrigin = 0;
    mdRestoredKeys.clear();
    mdWrittenIndex = null;
    userCanceled = false;
    completionNotified = false;
    // A NEW session must not inherit the previous run's Stop: the record survives a
    // stopped run on purpose (so a restore cannot undo it), so it is cleared here,
    // where a run deliberately begins.
    mdClearStopped();
    // Audit N-12: a tripped circuit breaker must not leak from the previous
    // session into this one. D-7: the state is per host now, so the reset is
    // one call over the whole map.
    mdBreakerReset();
    // F-17: the failure streak and its spent pause budget belong to ONE session —
    // a fresh scan starts with the tempo untouched, and the pending wake-up (if
    // any) is dropped so it cannot reach into the new queue.
    mdDlReset();
    filterQueue = [];
    downloadQueue = [];
    mdPageOrder = 0;
    mdSnapshotError = null;
    contentScanDone = false;
    // Audit N-19 (corrected): orphaned requests from a previous session must
    // not write rows into the new one. handleStopScanning aborts them on
    // cancel; this covers the "new scan without explicit stop" path. We abort
    // and clear the controllers here, but must NOT force-zero
    // activeFilters/activeDownloads: chrome.downloads.download tasks cannot be
    // aborted, and every in-flight fetch/download decrements its counter in its
    // own finally/continuation — zeroing them here would drive the counters
    // negative (Z-Code), bypass the concurrency caps and break the
    // allDownloadsComplete gate. Stale tasks are neutralized by the sessionId
    // guard in processFilterQueue instead.
    sessionId++;
    sessionStartTime = Date.now();
    activeControllers.forEach(ctrl => ctrl.abort());
    activeControllers.clear();
    // Scan diagnostics describe the session that produced them — a new session
    // must not inherit the previous run's counters or phase stamps.
    mdScanDiagnostics = null;
    mdScanPhases = Object.create(null);
}

function handleOpenDownloadProgress(msg, sender) {
    // New scan start: resetMassDownloadSession() drops every non-terminal row
    // (completed/skipped are kept), so a freshly created progress tab — and the
    // mirror it asks for — is legitimately EMPTY until the scan produces rows.
    console.info(mdWorkerLabel() + ': mass-download session opened by worker gen '
        + (workerStarts.length || '?') + ' (non-terminal rows of the previous session dropped)');
    resetMassDownloadSession();
    downloadInitiatorTabId = sender.tab?.id;
    scanInProgress = true;
    contentScanDone = false;
    mdLogEvent('session_open', 'tab=' + (sender.tab?.id != null ? sender.tab.id : '-') + ' url=' + String(sender.tab?.url || ''));
    mdEventFlush();
    ensureSessionKeepalive();
    // FIX-7: the new session immediately supersedes any recoverable snapshot.
    mdFlushSession();
    const showProgressTab = cachedPrefs?.da?.showProgressTab !== false;
    if (showProgressTab) {
        getOrCreateProgressTab(downloadInitiatorTabId).catch(err => {
            console.error(manifest.name + ': Failed to create progress tab:', err);
        });
    } else {
        console.info(manifest.name + ': Progress tab disabled in settings');
    }
}

function handleRegisterProgressTab(msg, sender) {
    const tabId = sender.tab?.id;
    // One live mirror per session: the page registering now takes over from a
    // tab that is still tracked. A stale tab stopped receiving pushes when it
    // was superseded (or when the worker restarted) — it keeps showing frozen
    // rows next to the live one, so close it instead of leaving two windows.
    if (tabId != null && downloadProgressTabId != null && downloadProgressTabId !== tabId) {
        const stale = downloadProgressTabId;
        console.info(manifest.name + ': Progress tab ' + tabId + ' registered — closing stale tab ' + stale);
        chrome.tabs.remove(stale).catch(() => {});
    }
    downloadProgressTabId = tabId;
    console.info(manifest.name + ': Progress tab registered with ID:', downloadProgressTabId);
    sendToProgressTab({
        cmd: 'updateStatus',
        status: scanInProgress ? 'Scanning...' : '',
        items: serializeAllProgress(true),
        stats: downloadStats,
        // Session-loss detection: the tab records this from its very first
        // snapshot (see classifyWorkerState in options/download-progress.js).
        sessionStart: sessionStartTime
    });
}

// Stable page-order insertion: equal orders keep arrival order, so a restored
// legacy task with order 0 never jumps ahead of another order-0 task.
function mdInsertDownload(task) {
    const order = Number(task._order) || 0;
    let lo = 0, hi = downloadQueue.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((Number(downloadQueue[mid]._order) || 0) <= order) lo = mid + 1;
        else hi = mid;
    }
    downloadQueue.splice(lo, 0, task);
}

function handleDownloadMass(msg, sender) {
    // Do NOT revive a stopped session here (Audit N-02): a downloadMass racing
    // with stopScanning would reopen scanInProgress and start downloads after
    // the user canceled. Tasks arriving while !scanInProgress are marked
    // canceled by the filter guards. Only handleOpenDownloadProgress (session
    // start) and handleRetryDownload (explicit user action) may set it.
    ensureSessionKeepalive();
    mdLogEvent('task_received', 'url=' + ensureAbsoluteUrl(msg && msg.url || '') + ' holdAlbum=' + (msg && msg.holdAlbum ? 1 : 0) + ' source=' + (msg && msg.holdAlbum ? 'album' : 'element'));
    // A lazy album page resolves to the rule's variant pair, so the page hands
    // us the preferred rendition AND the other one as a fallback: the normal
    // URL usually works while a '#' original may need a login. The group path
    // validates before queueing; this path relies on the download's own
    // advanceToNextCandidate chain, so the payload is sanitized here (it comes
    // from a page) and capped.
    const candidates = mdNormalizeCandidates(msg.candidates);
    mdSessionPrivate = sender.tab?.incognito === true;
    if (msg.holdAlbum) {
        // Album image: park it. It is not filtered and not downloaded until
        // releaseHeldAlbums; the progress tab/banner shows A/M from these.
        const heldUrl = ensureAbsoluteUrl(msg.url);
        if (!heldUrl) return;
        const heldKey = fileKey(heldUrl);
        if (heldKey && mdHeldKeys.has(heldKey)) return;
        if (heldKey) mdHeldKeys.add(heldKey);
        mdHeldItems.push({
            url: heldUrl,
            referer: msg.referer,
            isPrivate: sender.tab?.incognito === true,
            isHd: !!msg.isHd,
            pageDomain: msg.pageDomain || '',
            linkDomain: msg.linkDomain || '',
            fileDomain: msg.fileDomain || '',
            albumId: String(msg.albumId || ''),
            _candidates: candidates,
            _candidateCount: candidates.length ? candidates.length + 1 : null,
            source: 'album',
            _order: ++mdPageOrder,
            _session: sessionId
        });
        mdHeldPending = true;
        mdSchedulePersist();
        sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
        return;
    }
    filterQueue.push({
        url: ensureAbsoluteUrl(msg.url),
        referer: msg.referer,
        isPrivate: sender.tab?.incognito,
        source: 'element',
        isHd: !!msg.isHd,
        elementInfo: msg.elementInfo || null,
        pageDomain: msg.pageDomain || '',
        linkDomain: msg.linkDomain || '',
        fileDomain: msg.fileDomain || '',
        _order: ++mdPageOrder,
        _session: sessionId,
        _candidates: candidates,
        _candidateCount: candidates.length ? candidates.length + 1 : null
    });
    processFilterQueue();
    mdSchedulePersist();
}

function mdNormalizeCandidates(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < 8; i++) {
        const item = raw[i];
        let url = typeof item === 'string' ? item : (item && typeof item.url === 'string' ? item.url : '');
        if (!url) continue;
        const hashHd = url.charAt(0) === '#';
        if (hashHd) url = url.slice(1);
        if (!/^(?:https?:)?\/\//i.test(url)) continue;
        const isHd = item && typeof item === 'object' ? item.isHd === true : hashHd;
        if (!out.some(function (o) { return o.url === url; })) out.push({ url, isHd });
    }
    return out;
}

function handleResolveGroups(msg, sender) {
    // See handleDownloadMass: no session revive (Audit N-02).
    // An arriving group payload IS the answer to a resume request: the page is
    // alive and working, so stop the bounded wait (mdProbeInitiatorTab).
    mdLogEvent('groups_received', 'groups=' + (msg && Array.isArray(msg.groups) ? msg.groups.length : 0));
    mdResumeAskedAt = 0;
    processUrlGroupsWithValidation(msg.groups, msg.referer, sender);
}

// The page's delivery counters (Port.send / mdClassifySendError in
// common/app.js): how many messages it sent and how many reached nobody.
// Numbers only, known keys only, clamped — the payload comes from a page, and
// diagnostics must never become a way to inject an arbitrary shape into the log.
function mdNormalizeSendStats(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const n = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? Math.floor(v) : null);
    const sent = n(raw.sent), failed = n(raw.failed);
    if (sent == null || failed == null) return null;
    return {
        sent: sent,
        // A page cannot have lost more messages than it sent; clamp instead of
        // printing an impossible number.
        failed: Math.min(failed, sent),
        lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 40) : ''
    };
}

// The page ships these with every status it sends (and once with the scan
// diagnostics), so the newest numbers survive even when the very message that
// would have carried them is the one that got lost.
function mdRecordSendStats(raw) {
    const stats = mdNormalizeSendStats(raw);
    if (!stats) return null;
    mdScanDiagnostics = Object.assign({}, mdScanDiagnostics || {}, { page: stats });
    return stats;
}

function handleUpdateStatus(msg) {
    mdLastWalkStatus = String(msg.status || ''); // #18-1: the poller's line lives on this
    mdRecordSendStats(msg.sendStats);
    sendToProgressTab(msg);
    if (msg.done) {
        // Content finished scanning — do not cancel in-flight filter/download.
        mdResumeAskedAt = 0; // the page answered (it closed the scan itself)
        contentScanDone = true;
        // Diagnostics: from here on the page has nothing on screen, while the
        // queues may still hold hundreds of items (see scanTailMs).
        if (mdScanPhases.scanDone == null) mdScanPhases.scanDone = Date.now();
        mdLogEvent('content_scan_done', 'status=' + mdLastWalkStatus);
        // A worker that took over from a dead one may have missed the page's
        // `heldReady` (it is sent once). The closing `done` is the same fact:
        // the album set is final, decide now.
        if (mdHeldItems.length && !mdHeldReady) handleHeldReady();
        setTimeout(checkAllQueuesEmpty, 100);
    }
}

// The content script's half of the scan diagnostics: counters of the walk and
// its phase spans. Numbers only, known keys only — the payload comes from a
// page, and it is diagnostics, never scheduling input.
function handleScanDiagnostics(msg) {
    if (!msg || !msg.diag || typeof msg.diag !== 'object') return;
    const d = msg.diag;
    const content = { endPhase: typeof d.endPhase === 'string' ? d.endPhase : null };
    ['elements', 'candidates', 'prefiltered', 'covered', 'unresolved', 'timeouts',
        'albums', 'groups', 'albumItems', 'tCollectMs', 'tPrefilterMs', 'tWalkMs', 'tAlbumMs', 'totalMs'].forEach(function (k) {
        const raw = d[k];
        // Explicit null/''/undefined mean "never measured" — NOT zero. Printing 0
        // there would be a fact we do not have (Number(null) is 0!).
        const v = (raw === null || raw === undefined || raw === '') ? NaN : Number(raw);
        content[k] = Number.isFinite(v) ? v : null;
    });
    mdScanDiagnostics = Object.assign({}, mdScanDiagnostics || {}, { content: content });
    // The page's half of the conversation: how many of its messages reached
    // nobody (see mdRecordSendStats). 0 here is the answer "the channel was
    // fine — the loss happened elsewhere".
    mdRecordSendStats(d.sendStats);
    mdLogEvents(msg.events);
    mdLogEvent('scan_diag', 'end=' + (content.endPhase || '-') + ' elements=' + (content.elements != null ? content.elements : '-') + ' prefiltered=' + (content.prefiltered != null ? content.prefiltered : '-') + ' candidates=' + (content.candidates != null ? content.candidates : '-') + ' timeouts=' + (content.timeouts != null ? content.timeouts : '-'));
    mdEventFlush();
    sendToProgressTab({ cmd: 'updateScanDiagnostics', diagnostics: mdScanDiagnostics });
    if (scanInProgress) mdSchedulePersist();
}

function handleUpdateFilterStats(msg) {
    downloadStats.found += (msg.found || 0);
    mdSchedulePersist();
    // Content's DOM pre-filter rejects vs SW's size/type skips are separate
    // counters now (Audit BUG-08); the message shape from content is unchanged.
    downloadStats.prefiltered += (msg.filtered || 0);
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
}

// Gallery Save diagnostics: an item whose link could not be resolved by the
// engine died silently in the content (console-only warn) — nothing reached
// the progress tab or the Save Log. Report it as a skipped entry so the
// failure is visible and analyzable (url + reason in the log).
function handleReportSkippedItem(msg) {
    if (!msg || typeof msg.url !== 'string' || !msg.url) return;
    const reason = typeof msg.reason === 'string' && msg.reason ? msg.reason : 'Could not resolve item';
    updateDownloadProgress(msg.url, 'skipped', 0, reason, null, null);
    downloadStats.skipped++;
}

function handleSetPaused(msg) {
    const paused = !!(msg && msg.paused);
    if (paused === mdPaused) {
        sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
        return;
    }
    mdPaused = paused;
    mdLogEvent(paused ? 'session_pause' : 'session_resume', 'paused=' + paused);
    // Resume the worker queues BEFORE the page message: a transport failure
    // (tab gone, no content port) must not leave the queue parked after the
    // paused flag was cleared. On pause this is a no-op (both functions return).
    if (!paused) {
        processFilterQueue();
        processDownloadQueue();
    }
    if (downloadInitiatorTabId != null) {
        try {
            mdSendToContent(downloadInitiatorTabId, { cmd: 'pauseScanning', paused }).catch(() => {});
        } catch (e) {
            console.warn(manifest.name + ': pause message not delivered', e);
        }
    }
    mdSchedulePersist();
    // sendToProgressTab carries the new paused flag with the counters.
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
}

function handleHeldDeadline(msg) {
    // The page owns the countdown. Cap the accepted value so a page cannot pin
    // the tab's display far in the future; 0 clears it (hidden/paused/released).
    const now = Date.now();
    const d = Number(msg && msg.deadline) || 0;
    mdHeldDeadline = (d > now && d <= now + 15000) ? d : 0;
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
}

function releaseHeldAlbums() {
    mdLogEvent('held_release', 'items=' + mdHeldItems.length);
    if (!mdHeldItems.length) {
        mdClearHeld();
        mdSchedulePersist();
        sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
        return;
    }
    const items = mdHeldItems;
    mdClearHeld();
    for (const task of items) {
        task._session = sessionId;
        filterQueue.push(task);
    }
    processFilterQueue();
    mdSchedulePersist();
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
    setTimeout(checkAllQueuesEmpty, 100);
}

function discardHeldAlbums() {
    mdLogEvent('held_discard', 'items=' + mdHeldItems.length);
    mdClearHeld();
    mdSchedulePersist();
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
    setTimeout(checkAllQueuesEmpty, 100);
}

function handleHeldReady() {
    if (!mdHeldItems.length) {
        mdClearHeld();
        mdHeldReady = true;
        mdSchedulePersist();
        sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
        return;
    }
    mdHeldReady = true;
    const min = Number(cachedPrefs.da?.albumConfirmMin) || 0;
    mdLogEvent('held_ready', 'items=' + mdHeldItems.length + ' min=' + min);
    // 0 = confirmations off: always release. Small volumes release without a
    // question; only a big held volume asks (the UI owns the 5s visible timer).
    if (min === 0 || mdHeldItems.length <= min) {
        releaseHeldAlbums();
        return;
    }
    mdSchedulePersist();
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
}

function handleStopScanning() {
    mdLogEvent('session_stop', 'queued=' + (filterQueue.length + downloadQueue.length) + ' activeFilters=' + activeFilters + ' activeDownloads=' + activeDownloads + ' retries=' + activeRefererRetries);
    mdEventFlush();
    mdPaused = false;
    mdClearHeld();
    // FIRST, before the async snapshot drop below can be cut off: the fact that the
    // user stopped this session is what a later generation must not undo.
    mdMarkStopped();
    scanInProgress = false;
    contentScanDone = true;
    userCanceled = true;
    activeRefererRetries = 0;
    refererRetryUrls.clear();
    // FIX-7: an explicit stop discards the recoverable session.
    mdDropSessionSnapshot();

    filterQueue.forEach(task => updateDownloadProgress(task.url, 'canceled', 0, 'Canceled by user', null, task));
    downloadQueue.forEach(task => updateDownloadProgress(task.url, 'canceled', 0, 'Canceled by user', null, task));
    filterQueue = [];
    downloadQueue = [];

    const canceledIds = new Set();
    for (let url in downloadProgress) {
        if (downloadProgress[url].status === 'downloading' && downloadProgress[url].downloadId) {
            const task = downloadProgress[url].task;
            chrome.downloads.cancel(downloadProgress[url].downloadId, () => {
                // NF-8: the item may have finished between the cancel request and
                // the callback — consume the error so it is not reported as an
                // unchecked runtime.lastError.
                if (chrome.runtime.lastError) { /* nothing to cancel */ }
            });
            updateDownloadProgress(url, 'canceled', 0, 'Download canceled', downloadProgress[url].downloadId, task);
            canceledIds.add(downloadProgress[url].downloadId);
            releaseDownloadSlot(task);
        }
    }
    // Clear All may have removed the live rows while the downloads are still
    // running: Cancel must still reach every task in the id map, not only rows.
    for (const [id, task] of Array.from(downloadIdToTask)) {
        if (canceledIds.has(id)) continue;
        chrome.downloads.cancel(id, () => {
            if (chrome.runtime.lastError) { /* nothing to cancel */ }
        });
        updateDownloadProgress(task.url, 'canceled', 0, 'Download canceled', id, task);
        releaseDownloadSlot(task);
    }

    activeControllers.forEach(ctrl => ctrl.abort());
    activeControllers.clear();

    clearSessionKeepalive();

    if (downloadInitiatorTabId) {
        mdSendToContent(downloadInitiatorTabId, { cmd: 'stopScanning' }).catch(() => { downloadInitiatorTabId = null; });
    }

    setTimeout(checkAllQueuesEmpty, 500);
}

// --- Worker identity / session-ownership marker ------------------------------
// A mass-download session lives ENTIRELY in this worker's memory (queues,
// downloadProgress, stats). A terminated worker therefore loses the session,
// and the progress tab — push-driven, no polling loop — kept displaying the
// stale rows forever while Save Log answered from a freshly respawned worker
// with an empty stub. Live evidence (2026-09-11): log/imagus-mass-download-log-
// 2026-09-11T18-20-54.txt reported "Session start: -" with found=0 and
// "total shown=0" while the tab still displayed 406 found / 100 rows — the
// answering worker had never opened a session, so its state was gone.
//
// The marker makes that situation self-describing for the tab and the log:
//   workerStartMs — in-memory: when THIS worker instance evaluated its script.
//   workerStarts  — chrome.storage.session: worker start times of the current
//                   browser session (survives worker restarts, dies with the
//                   browser). Its length is the worker generation number.
// A worker answering a status/log request whose workerStartMs is NEWER than
// sessionStartTime did not open that session itself, so its queues are gone.
var workerStartMs = Date.now();
var workerStarts = [];
// Why each generation ENDED, parallel to workerStarts (workerStartEnds[i] answers
// for workerStarts[i]). `starts` alone could not do it: the distance between two
// starts is an UPPER BOUND on a lifetime, because a dead worker stays dead until
// an event wakes it — live 2026-09-13 22:40 the log showed 9 generations in 8
// minutes (3s, 4s, 6s, 14s between starts) and no way to tell an idle kill from a
// crash from a hard kill. A generation now leaves a record as it dies.
var workerStartEnds = [];

// The log prefix cannot assume `manifest`: in the Firefox event page this file
// is evaluated BEFORE background/service.js, which is where `var manifest` lives
// (manifest background.scripts order: init -> core -> dnr -> service). A bare
// manifest.name here would throw inside the promise chain and be swallowed by
// the .catch below — silently losing the whole start history. typeof-guard it.
function mdWorkerLabel() {
    try { return (typeof manifest !== 'undefined' && manifest && manifest.name) || 'Imagus'; }
    catch (e) { return 'Imagus'; }
}

// --- Why a generation died (GEN-2, 2026-09-14) ------------------------------
// A terminating generation writes one small record here (storage.session, so it
// survives the worker and is wiped with it only when the whole browser session
// ends). The NEXT generation reads it and attributes the reason to the previous
// start. Only two things can be observed, and both are useful:
//   'suspend'     — Chrome asked the worker to stop (`onSuspend` fired) and it
//                   managed to answer: the idle timer / a normal termination.
//                   If a short-lived generation reports this, the idle timer is
//                   winning DESPITE the keep-alive.
//   'error: …'    — the worker threw (`error` / `unhandledrejection`). A worker
//                   that throws while evaluating registers no listeners at all,
//                   which is exactly the shape of a restart loop.
// Anything else — no record, or one older than the previous start — is reported
// as 'abrupt': it died without a word (hard kill, or a crash whose write never
// completed). Saying "abrupt" is honest; inventing a cause is not.
const MD_GEN_END_KEY = 'mdGenerationEnd';

function mdErrorText(e) {
    if (!e) return 'unknown';
    if (typeof e === 'string') return e;
    try {
        if (e.message) return String(e.message);
    } catch (err) { /* hostile getter */ }
    try { return String(e); } catch (err) { return 'unknown'; }
}

function mdWriteGenerationEnd(reason) {
    mdLogEvent('worker_end', 'reason=' + String(reason || 'abrupt'));
    try {
        const rec = {
            at: Date.now(),
            gen: workerStarts.length || 0,
            reason: String(reason || 'abrupt').slice(0, 120)
        };
        mdSwallow(chrome.storage.session.set({ [MD_GEN_END_KEY]: rec }));
    } catch (e) { /* diagnostics only — never fatal */ }
}

function mdClearGenerationEnd() {
    try { mdSwallow(chrome.storage.session.remove(MD_GEN_END_KEY)); } catch (e) { /* never fatal */ }
}

// Pure (no chrome, no timers) so the harnesses can EXECUTE the attribution rule
// instead of matching it as text. `prevStart` is the start time of the generation
// whose end we are labelling; `rec` is whatever the dead generation managed to
// write (or null). A record older than prevStart belongs to an EARLIER generation
// and must not be attributed to this one — that staleness check is the whole
// difference between a real answer and a made-up one.
function mdGenEndLabel(prevStart, rec) {
    if (!prevStart) return null;                       // first start of the browser session
    if (!rec || typeof rec !== 'object') return 'abrupt';
    const at = Number(rec.at);
    if (!at || !(at >= prevStart)) return 'abrupt';    // stale or missing = no word from it
    const r = String(rec.reason || '');
    if (r.indexOf('error') === 0) return r.slice(0, 80);
    if (r === 'suspend') return 'suspend';
    return 'abrupt';
}

// Pure: build the ends array PARALLEL to the new starts array. One slot per
// start, in order — ends[i] answers for starts[i].
//
// This is a fix for a bug that shipped in GEN-2 and the very next live log
// caught (2026-09-13 22:56): a plain `prevEnds.concat([prevReason, null])` handed
// every start TWO slots, so the arrays drifted apart (10 slots for 5 starts) and
// the ONE recorded reason was printed on gen 3 while it belonged to gen 1, with
// the other reasons made unreachable. Off-by-one in a diagnostic is worse than
// no diagnostic: it puts a fact on the wrong generation.
//
// Building from the STARTS length (not from the stored array) also means a
// missing/garbage stored entry can never shift the rest onto other generations.
function mdNextGenerationEnds(prev, prevEnds, prevReason) {
    const starts = Array.isArray(prev) ? prev : [];
    const known = Array.isArray(prevEnds) ? prevEnds : [];
    const out = [];
    // Every generation except the new one already has a slot (filled with null
    // when it started, since nobody knew its end yet).
    for (let i = 0; i < starts.length - 1; i++) {
        out.push(typeof known[i] === 'string' ? known[i] : null);
    }
    // The previous generation's end is known NOW — that is why this runs at start.
    if (starts.length) out.push(prevReason);
    // ...and the new generation's own end is unknown until it ends.
    out.push(null);
    return out.slice(-24);
}

function mdRecordWorkerStart() {
    try {
        chrome.storage.session.get(['mdWorkerStarts', 'mdGenerationEnds', MD_GEN_END_KEY]).then(function (r) {
            const prev = r && Array.isArray(r.mdWorkerStarts) ? r.mdWorkerStarts : [];
            const prevEnds = r && Array.isArray(r.mdGenerationEnds) ? r.mdGenerationEnds : [];
            const prevStart = prev.length ? prev[prev.length - 1] : 0;
            // What the previous generation left behind as it died (if anything).
            const prevReason = mdGenEndLabel(prevStart, r && r[MD_GEN_END_KEY] ? r[MD_GEN_END_KEY] : null);
            workerStarts = prev.concat([workerStartMs]).slice(-24);
            // Parallel array: prevReason answers for the previous generation, the
            // new generation's own end is unknown until it ends.
            workerStartEnds = mdNextGenerationEnds(prev, prevEnds, prevReason);
            const gen = workerStarts.length;
            mdLogEvent('worker_start', 'gen=' + gen + ' prev=' + (prevStart ? new Date(prevStart).toISOString() : '-') + ' prevEnd=' + (prevReason || '?'));
            mdEventFlush();
            // The distance to the next start is the lifetime ONLY while events keep
            // arriving; a dead worker waits for the next event, so this is an upper
            // bound. `ended:` is what tells the causes apart.
            const lived = prevStart ? ' (lived ' + Math.round((workerStartMs - prevStart) / 1000) + 's)' : '';
            // Persist FIRST, log afterwards: a failure in the log line must never
            // skip the write (the marker is the actual diagnostic payload).
            return chrome.storage.session.set({ mdWorkerStarts: workerStarts, mdGenerationEnds: workerStartEnds }).then(function () {
                console.info(mdWorkerLabel() + ': mass-download worker gen ' + gen
                    + ' started ' + new Date(workerStartMs).toISOString()
                    + (prevStart ? ' — previous gen ' + prev.length + ' ended' + lived
                        + ', ended by: ' + (prevReason || '?') + ', in-memory queues lost'
                        : ' (first start of this browser session)'));
            });
        }).catch(function () { /* diagnostics only — never fatal */ });
    } catch (e) { /* storage.session unavailable: keep the in-memory marker */ }
}
mdRecordWorkerStart();

// A crashed generation is otherwise invisible: it registers no listeners, so no
// message can be answered and nothing reaches the log. Best-effort — the storage
// write may itself be cut off if the worker is torn down instantly, and then the
// next generation reports 'abrupt', which is the truth.
if (typeof self !== 'undefined' && self && self.addEventListener) {
    self.addEventListener('error', function (e) {
        mdWriteGenerationEnd('error: ' + mdErrorText(e && (e.message || e.error)));
    });
    self.addEventListener('unhandledrejection', function (e) {
        mdWriteGenerationEnd('error: ' + mdErrorText(e && e.reason));
    });
}

// Shipped with getDownloadStatus / getDownloadLog (see the header note above).
// `starts` is the whole start history of the browser session (times only, capped
// at 24 by mdRecordWorkerStart): the console line already diagnoses the PREVIOUS
// generation's lifetime, but a Saved Log is the artifact we actually read — and
// without these numbers "the worker restarted" is unattributable (idle timer vs
// per-operation limit vs a crash). `ends` is the parallel list of end reasons
// (GEN-2): only the pair answers WHY, since a start-to-start distance is an upper
// bound on a lifetime.
function workerMarker() {
    return {
        start: workerStartMs,
        gen: workerStarts.length || null,
        starts: workerStarts.slice(),
        ends: workerStartEnds.slice(),
        recovered: mdRecoveredInfo
    };
}

// --- Session snapshot and recovery (FIX-7, 2026-09-12) --------------------
// A mass-download session lives in THIS worker's memory only. When the worker
// is terminated mid-scan, the progress tab keeps the last pushed snapshot and
// froze on 'Pending' rows while the respawned worker had empty queues and could
// never finish them (live logs 2026-09-11T18-20-54, 2026-09-12T16-17-02 and
// 16-36-35: "Session start: -", found=0, banner shown, 98 rows on screen). The
// worker marker above only DESCRIBES that loss; this snapshot makes it
// recoverable: the queues, the row table and the dedup bookkeeping are mirrored
// into chrome.storage.session and picked up again by a worker that starts
// without a session of its own.
//
// Why storage.session and not storage.local: Chrome clears session storage when
// the browser session ends AND when the extension is reloaded/updated — i.e.
// exactly the two cases in which the user's session is deliberately gone
// (documented on developer.chrome.com/docs/extensions/reference/api/storage).
// A snapshot therefore cannot outlive its browser session and can never
// resurrect a session the user restarted on purpose; onInstalled drops it too
// (belt and braces, service.js).
//
// What is deliberately NOT recoverable: a task whose bytes already live in a
// Blob / page-created object URL. Those handles cannot cross a worker restart,
// so such a row is restored as 'failed' with its candidate chain intact — a
// Retry re-runs the normal pipeline for it.
const MD_SNAPSHOT_KEY = 'mdSessionSnapshot';
const MD_SNAPSHOT_VERSION = 1;
// The user's own Stop must survive the window it lands in (2026-10-08).
// The worker dies mid-download; a Stop received in that window is SWALLOWED: the
// next generation restores the session from the last flushed snapshot and runs it
// to `done`, because everything the stop did — `userCanceled` is in-memory, and
// mdDropSessionSnapshot() is an ASYNC remove that a dying worker never completes —
// dies with the worker that received it. Live proof: paired-ending-stop2/3.log
// (restored session came back with userCanceled = false) and the A/B of the same
// day. The stop is the user's most direct control over a long run, so it is
// recorded where it cannot be lost: one small storage.session record, timestamped.
// A restore that finds a stop NEWER than the snapshot it is about to resume applies
// the session and then cancels it exactly as a live stop does — same rows
// ('Canceled by user'), same message to the page, no resumption.
const MD_STOP_KEY = 'mdStoppedAt';

function mdMarkStopped() {
    try { mdSwallow(chrome.storage.session.set({ [MD_STOP_KEY]: { at: Date.now() } })); } catch (e) { /* never fatal */ }
}

function mdClearStopped() {
    try { mdSwallow(chrome.storage.session.remove(MD_STOP_KEY)); } catch (e) { /* never fatal */ }
}

// Pure (no chrome) so the harness can EXECUTE the rule: does the recorded stop
// belong to the session this snapshot describes? A stop OLDER than the snapshot's
// last-alive stamp belongs to an earlier run — a new session clears the record, but
// that clear is async too, so the comparison is what keeps a stale record from
// cancelling a session the user never stopped.
function mdStopWins(stopRec, snap) {
    const at = stopRec ? Number(stopRec.at) : 0;
    if (!at) return false;                       // no stop was ever recorded
    const active = snap ? Number(snap.activeAt) : 0;
    if (!active) return true;                    // a stop with nothing to compare against still ends the session
    return at > active;
}
// Caps keep the snapshot far below the storage.session quota: the row table is
// already capped by maxProgressRecords, the queues are the only unbounded part.
const MD_SNAPSHOT_MAX_TASKS = 1500;
const MD_SNAPSHOT_MAX_KEYS = 4000;
// Headroom under the 10 MiB storage.session quota: a serialized snapshot must
// fit even when rows carry large elementInfo/candidate/attempt payloads.
const MD_SNAPSHOT_MAX_BYTES = 7 * 1024 * 1024;

function mdSnapshotBytes(snap) {
    try { return new Blob([JSON.stringify(snap)]).size; }
    catch (e) { return JSON.stringify(snap).length; }
}

function mdStripSnapshotHeavy(list) {
    (Array.isArray(list) ? list : []).forEach(function (entry) {
        const task = entry && entry.task ? entry.task : entry;
        if (!task || typeof task !== "object") return;
        task.elementInfo = null;
        task.candidates = null;
        task.attempts = null;
    });
}

function mdFitSnapshot(snap, limit) {
    if (mdSnapshotBytes(snap) <= limit) return snap;
    snap.processedUrls = (snap.processedUrls || []).slice(-1000);
    snap.processedHashes = (snap.processedHashes || []).slice(-1000);
    if (mdSnapshotBytes(snap) <= limit) return snap;
    for (const key of ["rows", "filterQueue", "downloadQueue"]) {
        const list = Array.isArray(snap[key]) ? snap[key] : [];
        snap[key] = list;
        while (list.length > 100 && mdSnapshotBytes(snap) > limit) {
            list.splice(0, Math.max(1, list.length >> 1));
        }
    }
    if (mdSnapshotBytes(snap) > limit) {
        snap.scanDiagnostics = null;
        snap.hostModes = Object.create(null);
    }
    if (mdSnapshotBytes(snap) > limit) {
        mdStripSnapshotHeavy(snap.rows);
        mdStripSnapshotHeavy(snap.filterQueue);
        mdStripSnapshotHeavy(snap.downloadQueue);
    }
    if (mdSnapshotBytes(snap) > limit) {
        snap.rows = (snap.rows || []).slice(-100);
        snap.filterQueue = [];
        snap.downloadQueue = [];
        mdStripSnapshotHeavy(snap.rows);
    }
    if (snap.held && Array.isArray(snap.held.items) && mdSnapshotBytes(snap) > limit) {
        const heldBefore = snap.held.items.length;
        while (snap.held.items.length > 100 && mdSnapshotBytes(snap) > limit) {
            snap.held.items.splice(0, Math.max(1, snap.held.items.length >> 1));
        }
        snap.held.truncated = (Number(snap.held.truncated) || 0) + (heldBefore - snap.held.items.length);
    }
    if (snap._full) {
        snap.truncated = {
            rows: Math.max(0, snap._full.rows - (snap.rows || []).length),
            filterQueue: Math.max(0, snap._full.filterQueue - (snap.filterQueue || []).length),
            downloadQueue: Math.max(0, snap._full.downloadQueue - (snap.downloadQueue || []).length),
            held: Number(snap.held && snap.held.truncated) || 0
        };
    }
    return snap;
}
// 1 s, not less: the download phase fires a delta per chunk, and each flush
// serializes the whole row table + both queues. On a death the loss is at most
// one second of row transitions, which the onSuspend flush mostly eliminates.
const MD_SNAPSHOT_DEBOUNCE_MS = 1000;
var mdPersistTimer = null;
var mdPersistBusy = false;
var mdRestoreStarted = false;
// RESTORE-WINDOW (2026-10-23): true from worker boot until mdRestoreSession has
// settled (applied, found nothing, or failed). While it is true this worker has not
// yet read the snapshot, so a flush must NOT delete it: the task-picking path below
// schedules a persist within the first second, and deleting the session the worker
// is about to resume loses the whole run. Measured live: a flush with
// scanInProgress=false removed the snapshot before the 400 ms restore ran
// (.unlazy/restore-window-live.mjs, check B1).
var mdRestorePending = true;
// 2026-09-12 19:58, live: the worker restarted 36 s into a session whose page was
// waiting for `groupAnalysisComplete` — the request that would have produced that
// message died with the previous worker, so the page sat on "Analyzing 82 complex
// items" for many minutes with 8 of 42 files and NOTHING in flight. This
// timestamp is the bounded window in which the restored worker waits for the
// page to answer the resume request (a live content script answers in
// milliseconds; an orphaned one never does).
const MD_RESUME_ANSWER_MS = 20000;
var mdResumeAskedAt = 0;
// What the recovery moved. Shipped with the worker marker so the Save Log and
// the progress tab can tell a recovered run from a fresh one.
var mdRecoveredInfo = null;

// --- Scan diagnostics (2026-09-13) ----------------------------------------
// A live run must be able to answer WHERE the time went and WHERE the items
// died. The owner watched "Scanned 320/674 in a flash, then blocks of 20 with
// long pauses, the banner gone while downloads kept running" and the Saved Log
// could not separate a slow WALK (content side: one element at a time, each
// capped by da.resolutionTimeout) from a slow HOST (fetch/validation stalls).
//
// Two halves, printed as one block by formatLog (download-progress.js):
//   content — the walk's counters and its three phase spans, shipped ONCE by
//             the page (scanDiagnostics message).
//   sw      — the spans this worker can measure: the group-analysis loop, the
//             download tail after the page closed its scan ("scanTailMs" — the
//             time the progress panel was already gone), and the session total.
// The phases are event-driven (no single loop to time), so every span is a
// first-to-last activity measurement, never a guess. Diagnostics only: nothing
// here changes scheduling, queues or concurrency.
var mdScanDiagnostics = null;
var mdScanPhases = Object.create(null);
// #18-1 (2026-11-28): the walk's own "Scanning X/Y…" text, fed by
// handleUpdateStatus and rendered by the session poller — the single banner
// writer — through the compact answer's walkStatus field.
var mdLastWalkStatus = '';

function mdPhaseStamp(name) {
    if (mdScanPhases[name] == null) mdScanPhases[name] = Date.now();
}

function mdPhaseMs(name) {
    const a = mdScanPhases[name], b = mdScanPhases[name + 'End'];
    return a != null && b != null ? b - a : null;
}

// The worker half of the Save Log's "Scan diagnostics" block. `drained` marks a
// session that finished on its own: until then the spans describe the whole
// time elapsed so far, which is what a mid-session Save Log should say.
function mdScanPhaseReport() {
    const end = mdScanPhases.drained || Date.now();
    return {
        gen: workerStarts.length || null,
        // True when THIS generation took a session over from a worker that died
        // mid-run (mdRecoveredInfo is set by the recovery path only). `totalMs`
        // then starts at the takeover, not at the session's first moment — the
        // Recovered line in the log carries that earlier start. Reported as a
        // fact instead of guessed from `gen > 1`, which only says that some
        // worker restarted at some point in the browser session.
        resumed: !!mdRecoveredInfo,
        groupsMs: mdPhaseMs('groups'),
        // The download phase has no "end" marker of its own: it ends when the
        // session drains, and until then its span is the time elapsed (a
        // mid-session Save Log should say "so far", not "finished").
        downloadMs: mdScanPhases.download != null ? end - mdScanPhases.download : null,
        // The invisible tail: the page's scan closed (its panel is gone) at
        // scanDone, the session drained at `drained` — everything between the
        // two is time the user had no on-screen sign of (2026-09-13 report).
        scanTailMs: (mdScanPhases.drained && mdScanPhases.scanDone)
            ? mdScanPhases.drained - mdScanPhases.scanDone : null,
        totalMs: sessionStartTime ? end - sessionStartTime : null,
        drained: !!mdScanPhases.drained,
        snapshotError: mdSnapshotError || null
    };
}

// The phase stamps that must outlive a worker restart. `drained` is NOT here on
// purpose: it marks a session that finished on its own, and a restored "finished"
// stamp would freeze every span in mdScanPhaseReport at a past moment and label
// the resumed session as drained. The whitelist also keeps mdScanPhases (assigned
// into straight from storage) free of arbitrary keys.
var MD_SNAPSHOT_PHASES = ['groups', 'groupsEnd', 'download', 'scanDone'];

function mdSnapshotPhases() {
    const out = Object.create(null);
    MD_SNAPSHOT_PHASES.forEach(function (k) {
        if (typeof mdScanPhases[k] === 'number') out[k] = mdScanPhases[k];
    });
    return out;
}

function mdRestorePhases(raw) {
    if (!raw || typeof raw !== 'object') return;
    const restored = Object.create(null);
    let n = 0;
    MD_SNAPSHOT_PHASES.forEach(function (k) {
        if (typeof raw[k] === 'number') { restored[k] = raw[k]; n++; }
    });
    // Nothing usable in the field: keep the live stamps. Assigning an empty
    // object would silently wipe a generation that had already stamped its own
    // phases (a legacy/partial snapshot is not a reason to lose the span).
    if (n === 0) return;
    mdScanPhases = restored;
}

function mdScanDiagnosticsForLog() {
    if (!mdScanDiagnostics && Object.keys(mdScanPhases).length === 0) return null;
    return Object.assign({}, mdScanDiagnostics || {}, { sw: mdScanPhaseReport() });
}

// Serializable view of a task. Everything the filter/download phases need to
// resume an item is kept (candidate chain, attempt chain, selection telemetry);
// live handles (timers, download ids, blobs, object URLs) are dropped — they are
// either meaningless or invalid in the next worker instance.
function mdSnapshotTask(t) {
    if (!t || typeof t.url !== 'string' || !t.url) return null;
    return {
        url: t.url,
        referer: t.referer || '',
        isPrivate: t.isPrivate === true,
        source: t.source || '',
        isHd: !!t.isHd,
        elementInfo: t.elementInfo || null,
        contentType: t.contentType || '',
        fileSize: t.fileSize || 0,
        filterMethod: t.filterMethod || '',
        httpStatus: t.httpStatus || 0,
        filename: t.filename || null,
        candidates: Array.isArray(t._candidates) ? t._candidates.slice(0, 32) : null,
        attempts: Array.isArray(t._attempts) ? t._attempts.slice(-12) : null,
        candidateCount: t._candidateCount != null ? t._candidateCount : null,
        pickReason: t._pickReason || null,
        order: t._order || 0,
        albumId: t.albumId || null,
        offscreenTried: !!t._offscreenTried,
        // A materialized payload: the NEXT worker can only re-run the fetch.
        volatile: !!(t._objectUrl || t._blob)
    };
}

function mdTaskFromSnapshot(s) {
    if (!s || typeof s.url !== 'string' || !s.url) return null;
    const order = Number(s.order) || 0;
    if (order > mdPageOrder) mdPageOrder = order;
    return {
        url: s.url,
        referer: s.referer || '',
        isPrivate: s.isPrivate === true,
        source: s.source || 'recovered',
        albumId: s.albumId || '',
        isHd: !!s.isHd,
        elementInfo: s.elementInfo || null,
        contentType: s.contentType || '',
        fileSize: s.fileSize || 0,
        filterMethod: s.filterMethod || '',
        httpStatus: s.httpStatus || 0,
        filename: s.filename || null,
        _candidates: Array.isArray(s.candidates) ? s.candidates.slice() : [],
        _attempts: Array.isArray(s.attempts) ? s.attempts.slice() : null,
        _candidateCount: s.candidateCount != null ? s.candidateCount : null,
        _pickReason: s.pickReason || null,
        _offscreenTried: !!s.offscreenTried,
        _order: Number(s.order) || 0,
        _session: sessionId
    };
}

// F-19 (2026-10-23) — identity of one restore-snapshot task.
//
// mdBuildSnapshot serializes the row table and both queues from the SAME live
// objects in one call, so two copies of one unit of work carry the same url,
// source and page order. Page order is part of the key on purpose: two DIFFERENT
// tasks may resolve to the same URL (mirror collisions), and only a copy of the
// same task may be dropped.
function mdRequeueKey(url, source, order) {
    if (typeof url !== 'string' || !url) return '';
    return url + '\n' + (source || 'recovered') + '\n' + (Number(order) || 0);
}

// Every unit of work the two queue snapshots will put back.
function mdQueuedSnapshotKeys(filterSnapshot, downloadSnapshot) {
    const keys = new Set();
    [filterSnapshot, downloadSnapshot].forEach(function (list) {
        (Array.isArray(list) ? list : []).forEach(function (s) {
            if (!s || typeof s.url !== 'string' || !s.url) return;
            const key = mdRequeueKey(s.url, s.source || 'recovered', s.order);
            if (key) keys.add(key);
        });
    });
    return keys;
}

// True when the row's task is ALREADY one of those units: putting the row back as
// well would queue the same work twice. The row itself stays on screen — only its
// extra queue entry is dropped.
function mdRowAlreadyQueued(task, queuedKeys) {
    if (!task || typeof task.url !== 'string' || !task.url || !queuedKeys) return false;
    const key = mdRequeueKey(task.url, task.source || 'recovered', task._order);
    return !!key && queuedKeys.has(key);
}

// F-10c follow-up (2026-12-18): a row whose Chrome record vanished is re-queued
// by mdRequeueRestoredTask. If the same restored unit is already in one of the
// live queues, pushing it again creates two concurrent candidate chains for one
// item (the 2026-12-18 LeafRake log: one file completed under 3 URLs, ledger
// inflated, duplicated filter passes). Keep the existing task; it is the one
// that will update the row.
function mdLiveQueueHasTask(task) {
    if (!task || typeof task.url !== 'string' || !task.url) return false;
    const key = mdRequeueKey(task.url, task.source || 'recovered', task._order);
    if (!key) return false;
    for (const q of [filterQueue, downloadQueue]) {
        for (const t of q) {
            if (!t || typeof t.url !== 'string' || !t.url) continue;
            if (mdRequeueKey(t.url, t.source || 'recovered', t._order) === key) return true;
        }
    }
    return false;
}

// --- Page liveness (D-9, 2026-09-12) --------------------------------------
// A session can also end up silent WITHOUT dying: the page is closed, navigated
// away or frozen, so contentScanDone never arrives while the queues and the
// counters are empty. The worker then keeps being woken (session keep-alive
// alarm) for a session that cannot progress, and the rows just sit at 'pending'
// with no explanation — the last remaining shape of "stuck forever".
//
// The first version of this guard tried to infer it from a timer ("no word for
// N minutes"), which needs a threshold nobody can justify: Chrome throttles
// timers in hidden tabs, so a healthy scan can legitimately go quiet, and acting
// on the guess would cancel real work (tasks arriving after scanInProgress=false
// are marked canceled). Asking Chrome whether the tab still EXISTS needs no
// threshold, no liveness bookkeeping in handleMessage and no log field — and it
// is decisive within one keep-alive tick instead of after a guess: a page that is
// frozen but present is kept (its own user's call — the page warns "Do not leave
// this page until scanning is complete!" and the retry button is the escape),
// while a page that is GONE ends the scan and lets the queues drain.

// "Nothing in flight" — the drain condition of checkAllQueuesEmpty without its
// contentScanDone term (keep the two in sync if that condition ever changes).
function mdNoWorkInFlight() {
    return filterQueue.length === 0 && downloadQueue.length === 0
        && activeFilters === 0 && activeDownloads === 0 && activeRefererRetries === 0;
}

// The page is gone: nothing will ever report the closing `done`, so conclude the
// scan here and let the queues drain on their own (browser downloads need no
// page). Rows that do need it — referer retries — fail visibly with a Retry
// instead of hanging, and no false "all downloads completed" is announced over
// them. activeDownloads is untouched: live downloads still finish and release
// their slots normally.
function mdConcludeAbandonedScan(reasonText) {
    mdLogEvent('scan_abandoned', String(reasonText || 'initiator page gone'));
    console.warn(mdWorkerLabel() + ': ' + (reasonText
        || 'the scanned page is gone (closed or navigated) and nothing is in flight')
        + ' — concluding the scan so the session can end');
    downloadInitiatorTabId = null;
    contentScanDone = true;
    if (mdHeldItems.length) handleHeldReady();
    let stranded = false;
    for (const url in downloadProgress) {
        const st = downloadProgress[url].status;
        if (st === 'pending' || st === 'scanning' || st === 'downloading') { stranded = true; break; }
    }
    if (stranded) completionNotified = true;
    setTimeout(checkAllQueuesEmpty, 100);
}

// Periodic counterpart of mdCheckInitiatorGone, run from the keep-alive alarm:
// only while a session is open with nothing in flight and no `done` yet — the
// one state that would otherwise sit there forever with pending rows.
function mdProbeInitiatorTab() {
    if (!scanInProgress || contentScanDone || !mdNoWorkInFlight()) return;
    // Bounded answer window (2026-09-12 19:58 live): after a restore the worker
    // ASKS the page to resume its group analysis (mdAskInitiatorToResume). A live
    // content script answers at once; no answer inside MD_RESUME_ANSWER_MS means
    // the page cannot answer at all — an orphaned content script (extension
    // reloaded while the tab stayed open) or a detached renderer. Waiting for a
    // `done` that cannot come is exactly the freeze this file keeps re-learning
    // to avoid, so conclude instead: the rows keep their Retry.
    if (mdResumeAskedAt && (Date.now() - mdResumeAskedAt) > MD_RESUME_ANSWER_MS) {
        mdResumeAskedAt = 0;
        mdConcludeAbandonedScan('the page did not answer the resume request sent after a background restart');
        return;
    }
    if (downloadInitiatorTabId == null) { mdConcludeAbandonedScan(); return; }
    let p;
    try { p = chrome.tabs.get(downloadInitiatorTabId); } catch (e) { return; }
    Promise.resolve(p).catch(function () { mdConcludeAbandonedScan(); });
}

// A restored session must re-drive the PAGE, not only its own queues. Two very
// different things died with the previous worker: the queues (recovered from the
// snapshot) and the *in-flight conversation* with the page. The page's half of
// that conversation is a promise to send the closing `done` — and it only does
// that after `groupAnalysisComplete`, which the new worker would never send
// because it never received the `resolveAndDownloadGroups` request. Live case
// 2026-09-12 19:58: restart 36 s in, page frozen on "Analyzing 82 complex items",
// 8 of 42 files, nothing in flight. The page still holds all 82 groups in memory,
// so ask it to re-send them: the snapshot restores the dedup keys (plus the
// terminal rows, see mdApplySnapshot), so a re-sent group can never re-download a
// file we already have.
function mdAskInitiatorToResume() {
    if (downloadInitiatorTabId == null || contentScanDone) return;
    mdLogEvent('resume_ask', 'tab=' + downloadInitiatorTabId);
    mdResumeAskedAt = Date.now();
    try {
        mdSendToContent(downloadInitiatorTabId, { cmd: 'resumeGroupAnalysis' })
            .catch(function () { mdCheckInitiatorGone(); });
    } catch (e) {
        mdCheckInitiatorGone();
    }
}

// The page answered the resume request with "alive, but still walking my DOM"
// (content: the downloadAllQueue guard). That is a full answer for the one
// question the bounded window asks — is anybody home — so the wait ends here.
// Without it the window would expire on a busy-but-healthy page and conclude a
// scan that is about to send its own groups, breaking the very conversation this
// file is trying to restore. Only the timestamp is cleared: the queues, the
// session and the initiator id are untouched.
function mdResumeAck() {
    mdResumeAskedAt = 0;
}

// Is the scanned page still there? Only ever called after a message to the
// initiator tab FAILED, so the answer decides between two very different cases:
//
//   * tab exists  → the failure was transient (a busy/frozen renderer that will
//     answer later). Keep the id: the page still owes the closing `done` status,
//     and nulling here — which is what the code used to do — silently disabled
//     every later retry AND left the session open forever waiting for a page
//     that is perfectly alive (the "pending, nothing in flight, no explanation"
//     shape, with no way for the user to guess why).
//   * tab gone    → closed or navigated away mid-scan, i.e. the user ignored the
//     on-page warning "Do not leave this page until scanning is complete!".
//     Nothing will ever report `done`, so conclude the scan HERE instead of
//     keeping a session that cannot progress: the queues (pure
//     chrome.downloads work, which needs no page) drain normally and the session
//     ends by itself.
//
// The one capability that genuinely dies with the page is the referer-retry
// fetch (Chrome's worker cannot attach the Referer nor create object URLs), so
// rows that need it fail visibly with 'Referer retry unavailable' and stay
// retryable instead of hanging.
function mdCheckInitiatorGone() {
    const tabId = downloadInitiatorTabId;
    if (tabId == null) return;
    let p;
    try { p = chrome.tabs.get(tabId); } catch (e) { return; }
    Promise.resolve(p).then(function () {
        console.info(mdWorkerLabel() + ': initiator tab ' + tabId
            + ' did not answer but still exists — keeping the session and its retries');
    }).catch(function () { mdConcludeAbandonedScan(); });
}

var mdSessionPrivate = false;
// Pause: stop starting new filters/downloads and tell the page walk to stop.
// In-flight downloads keep running (Chrome has no pause API). Persisted in the
// session snapshot so a worker restart cannot silently resume a paused run.
var mdPaused = false;
// Held album images: resolved URLs from an album, parked until the user
// confirms at the end of the album phase (or the volume is below the option).
// They are NOT in filterQueue/downloadQueue; the session snapshot carries them.
var mdHeldItems = [];
var mdHeldKeys = new Set();
var mdHeldPending = false;
var mdHeldReady = false;
// Deadline owned by the page prompt and mirrored to the progress tab. The page
// releases; this is display state only, so the tab can show the same countdown
// without owning a second timer.
var mdHeldDeadline = 0;

function mdHeldCounts() {
    // A = albums that actually still have images parked (an album whose
    // every url was already seen adds nothing to the volume being warned).
    const withImages = new Set();
    for (const item of mdHeldItems) withImages.add(item.albumId || '?');
    return {
        albums: withImages.size,
        images: mdHeldItems.length,
        pending: mdHeldPending,
        ready: mdHeldReady,
        deadline: mdHeldDeadline
    };
}

function mdClearHeld() {
    mdHeldItems = [];
    mdHeldKeys = new Set();
    mdHeldPending = false;
    mdHeldReady = false;
    mdHeldDeadline = 0;
}

function mdBuildSnapshot() {
    const rows = [];
    const full = {
        rows: Object.keys(downloadProgress).length,
        filterQueue: filterQueue.length,
        downloadQueue: downloadQueue.length
    };
    for (const url in downloadProgress) {
        const e = downloadProgress[url];
        if (!e) continue;
        rows.push({
            url: url,
            status: e.status,
            progress: e.progress || 0,
            error: e.error || null,
            downloadId: e.downloadId != null ? e.downloadId : null,
            timestamp: e.timestamp || 0,
            task: mdSnapshotTask(e.task)
        });
        if (rows.length >= MD_SNAPSHOT_MAX_TASKS) break;
    }
    const snap = {
        v: MD_SNAPSHOT_VERSION,
        workerStart: workerStartMs,
        // GEN-3 (2026-09-14): when this snapshot was written = the last moment
        // this generation is KNOWN to have been alive and doing something.
        // Written from OUTSIDE the death path on purpose: the live 23:08 log had
        // FIVE generations in a row end 'abrupt', i.e. none of them managed to
        // leave an end record at all (no onSuspend, no error, or an async write
        // cut off mid-flight). A dying worker cannot be asked; a live one that is
        // already persisting its state can answer for free with one number.
        activeAt: Date.now(),
        // GEN-4: every long-running request this generation still has open. The
        // taking-over worker reads it from here (the dying one cannot report).
        inflight: mdInflightList(),
        sessionId: sessionId,
        pageOrder: mdPageOrder,
        // FIX-DUP-4: the RUN's original start, so the next generation's history query does
        // not narrow to this worker's uptime — that sliding window is what let the run write
        // 43 second copies of its own files.
        runOrigin: mdRunOrigin || sessionStartTime,
        sessionStart: sessionStartTime,
        scanInProgress: scanInProgress,
        paused: mdPaused,
        heldPending: mdHeldPending,
        heldReady: mdHeldReady,
        contentScanDone: contentScanDone,
        // #18-1 (2026-11-29): the walk's last published "Scanning X/Y…" line.
        // It is the only user-visible scan state that would otherwise die with
        // the worker: the page keeps publishing, but on a slow site the next
        // tick is up to 20 elements away and the banner would show counters
        // only until then.
        walkStatus: mdLastWalkStatus,
        stats: { found: downloadStats.found, prefiltered: downloadStats.prefiltered, skipped: downloadStats.skipped, downloaded: downloadStats.downloaded },
        // The ledger, not the rows: a session that spanned a restart must still
        // report the work done BEFORE it — the rows (≤100) cannot.
        outcomes: {
            completed: mdSessionOutcomes.completed,
            failed: mdSessionOutcomes.failed,
            skipped: mdSessionOutcomes.skipped,
            canceled: mdSessionOutcomes.canceled
        },
        initiatorTab: downloadInitiatorTabId != null ? downloadInitiatorTabId : null,
        hostModes: Object.assign(Object.create(null), refererHostModes),
        // The page's half of the scan diagnostics survives a restart: the walk
        // usually happens BEFORE the worker dies (2026-09-13: restart 95 s in,
        // log saved after), and those numbers are the ones worth keeping.
        scanDiagnostics: mdScanDiagnostics || null,
        // The worker's half travels too. Without it the Saved Log of exactly the
        // runs that HAD a restart printed groups=- and after-scan tail=- (live log
        // 2026-09-13 20:33:09: gen 2 restored 309 items, yet both spans came out
        // blank because the stamps died with gen 1). See mdSnapshotPhases —
        // whitelisted, and `drained` is deliberately not in it.
        scanPhases: mdSnapshotPhases(),
        rows: rows,
        held: {
            items: mdHeldItems.map(mdSnapshotTask).filter(Boolean),
            pending: mdHeldPending,
            ready: mdHeldReady,
            truncated: 0
        },
        processedUrls: Array.from(globalProcessedUrls).slice(-MD_SNAPSHOT_MAX_KEYS),
        processedHashes: Array.from(globalProcessedMediaHashes).slice(-MD_SNAPSHOT_MAX_KEYS),
        completedIds: Array.from(mdCompletedDownloadIds.entries()),
        filterQueue: filterQueue.slice(0, MD_SNAPSHOT_MAX_TASKS).map(mdSnapshotTask).filter(Boolean),
        downloadQueue: downloadQueue.slice(0, MD_SNAPSHOT_MAX_TASKS).map(mdSnapshotTask).filter(Boolean),
        truncated: {
            rows: Math.max(0, full.rows - rows.length),
            filterQueue: Math.max(0, full.filterQueue - Math.min(full.filterQueue, MD_SNAPSHOT_MAX_TASKS)),
            downloadQueue: Math.max(0, full.downloadQueue - Math.min(full.downloadQueue, MD_SNAPSHOT_MAX_TASKS)),
            held: 0
        }
    };
    // Non-enumerable: mdFitSnapshot needs the uncapped totals to report what the
    // byte fit dropped, but they must never travel inside the snapshot itself.
    Object.defineProperty(snap, '_full', { value: full, enumerable: false });
    return snap;
}

// Trailing-edge debounce with a hard minimum gap: the download phase fires a
// progress delta per chunk, and the snapshot must never become the hot path.
// The guard is on the TIMER, not on the event, so a stream of deltas produces
// at most two writes per second.
function mdSchedulePersist() {
    if (mdPersistTimer) return;
    mdPersistTimer = setTimeout(function () {
        mdPersistTimer = null;
        mdFlushSession();
    }, MD_SNAPSHOT_DEBOUNCE_MS);
}

function mdDropSessionSnapshot() {
    mdPersistTimer = null;
    try { chrome.storage.session.remove(MD_SNAPSHOT_KEY).catch(function () {}); }
    catch (e) { /* storage unavailable */ }
}

// Immediate write. A session that has already ended has nothing to recover, so
// the snapshot is REMOVED instead of refreshed — the tab keeps the finished
// run's rows on screen either way.
function mdFlushSession() {
    if (mdPersistBusy) { mdSchedulePersist(); return; }
    if (!scanInProgress) {
        // RESTORE-WINDOW: only the worker that has already READ the snapshot may drop
        // it. Before that, "no live session" is just the pre-restore state.
        if (mdRestorePending) return;
        mdDropSessionSnapshot();
        return;
    }
    // Firefox incognito is 'spanning': the same worker serves private and
    // normal windows. Never write a private session's URLs/initiator into the
    // shared storage.session; the session stays in memory (no recovery for
    // private windows, no leak into a normal window's progress tab).
    if (mdSessionPrivate) { mdDropSessionSnapshot(); return; }
    let snap;
    try { snap = mdFitSnapshot(mdBuildSnapshot(), MD_SNAPSHOT_MAX_BYTES); } catch (e) { return; }
    mdPersistBusy = true;
    const done = function () { mdPersistBusy = false; };
    const write = function (payload) {
        return chrome.storage.session.set({ [MD_SNAPSHOT_KEY]: payload });
    };
    try {
        write(snap).then(function () { mdSnapshotError = null; })
            .catch(function () {
                // A transient serializer/quota difference gets a genuinely
                // smaller payload, not the same 7 MiB object again.
                let compact;
                try { compact = mdFitSnapshot(mdBuildSnapshot(), 2 * 1024 * 1024); }
                catch (e) { throw e; }
                return write(compact).then(function () { mdSnapshotError = null; })
                    .catch(function (e2) {
                        mdSnapshotError = (e2 && e2.message) || "snapshot write failed";
                        console.warn(manifest.name + ": session snapshot lost: " + mdSnapshotError);
                    });
            })
            .then(done, done);
    } catch (e) {
        done();
    }
}

// Rebuild the session inside a worker that never opened one. Only an
// interrupted, still-running session is restored; a finished/stopped one has
// nothing to resume.
// F-10c (2026-10-22, live pixiv log 14-28-40 rows [022]/[035]) — a restored
// in-flight row whose Chrome record is GONE is not a lost file. Our own
// interrupt branch ERASES the stub of a server-refused download (Fix A) and
// retries the item through the offscreen tier; a worker that dies inside that
// retry leaves a row pointing at an id that no longer exists. Nothing was
// written (a completed download would still be in history), nothing is running,
// and the URL is still the item's address — so the honest state is "back at the
// start of the pipeline", not "failed". In that run 2 of 50 files were thrown
// away this way while both originals were reachable.
//
// A NEW object is built (snapshot round-trip), for the reason every other
// re-queue documents: releaseDownloadSlot marks the old one _slotReleased, and
// sharing it would leak the retry's slot forever. The dedup keys are released
// exactly like the requeue loop above — they were added when the item was first
// picked up, so processFilterQueue would drop it as a duplicate — and the task
// is marked restored so the history guard can answer it from a file Chrome
// already holds, including an in-progress twin the snapshot was too stale to
// record. That is what keeps a re-queue from ever writing a '(1)' copy.
function mdRequeueRestoredTask(task) {
    if (!task || !scanInProgress || userCanceled) return false;
    if (mdLiveQueueHasTask(task)) {
        mdLogEvent('requeue_lost_dedup', 'url=' + task.url);
        return true;
    }
    mdLogEvent('requeue_lost', 'url=' + task.url);
    const again = mdTaskFromSnapshot(mdSnapshotTask(task));
    if (!again) return false;
    again._restored = true;
    mdMarkTaskRestored(again);
    const key = fileKey(again.url);
    if (key) globalProcessedUrls.delete(key);
    const hash = mediaHashKey(again.url);
    if (hash) globalProcessedMediaHashes.delete(hash);
    filterQueue.push(again);
    if (mdRecoveredInfo) mdRecoveredInfo.requeuedLost = (mdRecoveredInfo.requeuedLost || 0) + 1;
    console.warn(mdWorkerLabel() + ': restored row whose Chrome download record is gone is re-queued: ' + again.url);
    processFilterQueue();
    return true;
}

function mdApplySnapshot(snap) {
    const rows = Array.isArray(snap.rows) ? snap.rows : [];
    const truncated = snap.truncated && typeof snap.truncated === 'object' ? snap.truncated : null;
    const lost = truncated
        ? (Number(truncated.rows) || 0)
            + (Number(truncated.filterQueue) || 0)
            + (Number(truncated.downloadQueue) || 0)
            + (Number(truncated.held) || 0)
        : 0;
    const requeue = [];
    const requeueSeen = new Set();
    const adopt = [];
    const seenIds = new Set();
    let restoredRows = 0;
    let droppedVolatile = 0;
    let dedupedRows = 0;
    const pushRequeue = function (t) {
        if (!t) return false;
        const key = mdRequeueKey(t.url, t.source || 'recovered', t._order);
        if (key && requeueSeen.has(key)) return false;
        if (key) requeueSeen.add(key);
        requeue.push(t);
        return true;
    };
    // F-19 (2026-10-23): the row table and the two queue snapshots describe the
    // SAME work. A task waiting in downloadQueue still has its non-terminal row
    // (status 'scanning' is set at filter pickup and mdInsertDownload does not
    // change it), and a candidate advanced into downloadQueue has a 'pending' row
    // — so restoring both lists verbatim queues every such task twice. The queue
    // copy below is the live one; a row whose identical task is already there adds
    // nothing but a second queue entry (the banner's `queued` is the raw sum of
    // both queue lengths, and the duplicate would be filtered again — with the
    // own-candidate exemption it can even pass the filter dedup).
    const queuedSnapshotKeys = mdQueuedSnapshotKeys(snap.filterQueue, snap.downloadQueue);

    // RESTORE-WINDOW (2026-10-23): the snapshot's sessionId is NOT adopted. sessionId
    // is in-memory state of the worker that wrote it and is only ever compared inside
    // ONE worker, so the dead worker's value means nothing here. Adopting it invalidated
    // every task the page sent in the 400 ms before this restore (they carry the fresh
    // worker's initial 0): processFilterQueue drops them after their HEAD
    // (`task._session !== sessionId`) and their rows freeze at 'scanning' forever —
    // measured live with .unlazy/restore-window-live.mjs (row frozen, activeFilters 0,
    // task in no queue). Restored tasks are re-created with the CURRENT id by
    // mdTaskFromSnapshot, so keeping it is what makes both halves agree.
    mdPageOrder = Number(snap.pageOrder) || 0;
    mdScanDiagnostics = snap.scanDiagnostics && typeof snap.scanDiagnostics === 'object'
        ? snap.scanDiagnostics : null;
    // Phase stamps of the interrupted generation: the groups span and the
    // after-scan tail are first-to-last measurements, so restoring the earlier
    // start is what makes them readable in a run that spanned two workers.
    mdRestorePhases(snap.scanPhases);
    const st = snap.stats || {};
    downloadStats = {
        found: Number(st.found) || 0,
        prefiltered: Number(st.prefiltered) || 0,
        skipped: Number(st.skipped) || 0,
        downloaded: Number(st.downloaded) || 0
    };
    // Outcome ledger of the interrupted generation (2026-09-14). Restored from
    // the snapshot, not replayed from the rows: the table is capped, so a
    // replay would under-report exactly the runs that need it most. The per-url
    // map is NOT persisted — it is reseeded below from the restored rows.
    const oc = snap.outcomes && typeof snap.outcomes === 'object' ? snap.outcomes : {};
    mdSessionOutcomes = {
        completed: mdOutcomeCount(oc.completed),
        failed: mdOutcomeCount(oc.failed),
        skipped: mdOutcomeCount(oc.skipped),
        canceled: mdOutcomeCount(oc.canceled)
    };
    mdOutcomeByUrl.clear();
    mdCompletedDownloadIds.clear();
    (Array.isArray(snap.completedIds) ? snap.completedIds : []).forEach(function (pair) {
        if (Array.isArray(pair) && pair[0] != null && pair[1]) mdCompletedDownloadIds.set(pair[0], pair[1]);
    });
    downloadInitiatorTabId = snap.initiatorTab != null ? snap.initiatorTab : null;
    if (snap.hostModes && typeof snap.hostModes === 'object') {
        refererHostModes = Object.create(null);
        Object.assign(refererHostModes, snap.hostModes);
    }
    globalProcessedUrls.clear();
    (Array.isArray(snap.processedUrls) ? snap.processedUrls : []).forEach(function (k) { if (k) globalProcessedUrls.add(k); });
    globalProcessedMediaHashes.clear();
    (Array.isArray(snap.processedHashes) ? snap.processedHashes : []).forEach(function (k) { if (k) globalProcessedMediaHashes.add(k); });
    // Belt and braces for the re-sent groups (mdAskInitiatorToResume): the key
    // lists above are written by a debounced flush, so a file that finished in
    // the last moments before the restart can be missing from them — while its
    // ROW is a stronger, immediate fact. Terminal rows only: a row that is still
    // running is re-queued below (and its keys are deliberately released just
    // before that).
    rows.forEach(function (row) {
        if (!row || typeof row.url !== 'string' || !row.url) return;
        const st = row.status;
        if (st !== 'completed' && st !== 'skipped' && st !== 'canceled') return;
        const k = fileKey(row.url);
        if (k) globalProcessedUrls.add(k);
        const h = mediaHashKey(row.url);
        if (h) globalProcessedMediaHashes.add(h);
    });

    // The session is (re)OWNED by this worker: the tab's classifier compares the
    // worker start with the session start and would otherwise keep reading the
    // recovered rows as 'lost' (classifyWorkerState in options/download-progress.js).
    sessionStartTime = workerStartMs;
    scanInProgress = true;
    contentScanDone = !!snap.contentScanDone;
    // #18-1 (2026-11-29): resurrect the walk line with the rest of the session.
    // An older snapshot has no field — '' is the same state as before the fix.
    mdLastWalkStatus = typeof snap.walkStatus === 'string' ? snap.walkStatus : '';
    userCanceled = false;
    completionNotified = false;

    // Row table first: the tasks are pushed through the normal pipeline below,
    // which overwrites each row's status as it picks the item up.
    //
    // Can the restored 'completed' total be assumed to count every completed row
    // here? The ledger is uncapped and the rows are not, so normally yes (the total
    // is >= the rows). It is smaller only when some rows were PRESERVED from an
    // earlier scan in the same worker: mdResetOutcomes zeroed the ledger, so those
    // rows were never counted by this generation. That distinction matters below,
    // where an HTML row has to leave the completed bucket.
    const completedRowsInSnap = rows.reduce(function (n, r) {
        return n + (r && r.status === 'completed' ? 1 : 0);
    }, 0);
    const completedCovered = (Number(snap.outcomes && snap.outcomes.completed) || 0) >= completedRowsInSnap;
    rows.forEach(function (row) {
        if (!row || typeof row.url !== 'string' || !row.url) return;
        const src = row.task || null;
        const task = mdTaskFromSnapshot(src);
        let status = row.status || 'pending';
        let error = row.error || null;
        let progress = row.progress || 0;
        // A completed row whose task is an HTML page is not a delivered item. The
        // snapshot-adopt path before 2026-11-30 could restore one as completed (the
        // browser had saved a login/error page); its record and its ledger bucket
        // must not survive the restart as a success. Restore it as failed, drop the
        // page if it is still on disk, and move the ledger's completed count with
        // it — the snapshot's own totals still include this row.
        const htmlRow = status === 'completed' && task
            && mdHtmlEntry({ mime: task.contentType, name: task.filename });
        if (htmlRow) {
            status = 'failed';
            error = 'Server returned HTML page';
            progress = 0;
            if (row.downloadId != null) mdRemoveFileThenErase(row.downloadId);
            if (completedCovered) {
                if (mdSessionOutcomes.completed > 0) mdSessionOutcomes.completed--;
                mdSessionOutcomes.failed++;
                // The transition counter restored from the snapshot counted this
                // write too; it was a page, not a file.
                if (downloadStats.downloaded > 0) downloadStats.downloaded--;
            }
        }
        const nonTerminal = status === 'scanning' || status === 'pending' || status === 'downloading';
        if (nonTerminal) {
            if (status === 'downloading' && row.downloadId != null && task && !seenIds.has(row.downloadId)) {
                // In flight when the worker died. Chrome keeps running a
                // chrome.downloads task after the extension worker is gone, but
                // downloadIdToTask died with the worker — nothing would ever
                // finish that row, and re-downloading the URL would leave a
                // '(1)' duplicate next to the live file.
                seenIds.add(row.downloadId);
                adopt.push({ downloadId: row.downloadId, task: task });
                task._downloadId = row.downloadId;
            } else if (src && src.volatile) {
                status = 'failed';
                error = 'Interrupted by a background restart — Retry';
                droppedVolatile++;
            } else if (task) {
                if (mdRowAlreadyQueued(task, queuedSnapshotKeys)) {
                    dedupedRows++;
                } else if (!pushRequeue(task)) {
                    dedupedRows++;
                }
            }
        }
        if (status === 'completed' && row.downloadId != null) {
            mdCompletedDownloadIds.set(row.downloadId, row.url);
        }
        downloadProgress[row.url] = {
            url: row.url,
            status: status,
            progress: progress,
            error: error,
            downloadId: row.downloadId != null ? row.downloadId : null,
            task: task,
            timestamp: row.timestamp || Date.now()
        };
        // Outcome ledger: seed the per-url map so a retry of a restored row
        // moves its bucket instead of counting the item twice. A row that was
        // ALREADY terminal in the snapshot was counted by the interrupted
        // generation (snap.outcomes) — only the map is seeded. A row this very
        // restore just failed (a volatile task dropped here) was never counted,
        // so it is counted now. An HTML row the snapshot's totals did NOT count
        // (see completedCovered) is left out of the map for the same reason: a
        // bucket for it would move a count it never had.
        if (MD_TERMINAL_STATUSES[status] && !(htmlRow && !completedCovered)) {
            if (MD_TERMINAL_STATUSES[row.status]) mdOutcomeByUrl.set(row.url, status);
            else mdNoteOutcome(row.url, status);
        }
        restoredRows++;
    });

    (Array.isArray(snap.filterQueue) ? snap.filterQueue : []).forEach(function (s) {
        const t = mdTaskFromSnapshot(s);
        if (t) pushRequeue(t);
    });
    (Array.isArray(snap.downloadQueue) ? snap.downloadQueue : []).forEach(function (s) {
        const t = mdTaskFromSnapshot(s);
        if (t) pushRequeue(t);
    });

    // The re-queued tasks go back through the FILTER phase (uniform path: the
    // size/type policy is re-applied and no task skips validation because it was
    // restored). Their URLs are already in the dedup sets — added when this same
    // item was first picked up — so the keys are released first, or
    // processFilterQueue would drop every one of them as a duplicate.
    requeue.forEach(function (t) {
        // 2026-09-21: mark the work that came back from a snapshot. Only such a task
        // may be replaced by a file Chrome already has (see mdAdoptIfAlreadyDownloaded):
        // the restore is the same session continuing, while a fresh scan is the user
        // asking for the page again, and refusing THAT would be a feature we rejected.
        t._restored = true;
        mdMarkTaskRestored(t);
        globalProcessedUrls.delete(fileKey(t.url));
        const h = mediaHashKey(t.url);
        if (h) globalProcessedMediaHashes.delete(h);
    });

    // Slots for in-flight downloads are claimed BEFORE the re-queued work starts
    // so the concurrency cap is never exceeded; each adoption call releases its
    // slot unless the download really is still running.
    if (adopt.length > 0) activeDownloads += adopt.length;
    adopt.forEach(function (item) {
        chrome.downloads.search({ id: item.downloadId }, function (results) {
            const found = results && results[0];
            if (chrome.runtime.lastError || !found) {
                // F-10c: the id is gone, the item is not (see mdRequeueRestoredTask).
                // A row the user canceled stays canceled; nothing else may rewrite it.
                const row = downloadProgress[item.task.url];
                const recovered = (!row || row.status !== 'canceled') && mdRequeueRestoredTask(item.task);
                releaseDownloadSlot(item.task);
                if (!recovered && row && row.status !== 'canceled') {
                    updateDownloadProgress(item.task.url, 'failed', 0,
                        'Download lost when the background restarted', item.downloadId, item.task);
                }
                return;
            }
            if (found.state === 'complete') {
                const owner = mdCompletedIdOwner(item.downloadId);
                if (owner !== null) {
                    mdLogEvent('history_dedup', 'url=' + item.task.url + ' id=' + item.downloadId + ' by=' + owner);
                    if (owner !== item.task.url) mdSupersedeAttempt(item.task.url, 'same download already recorded', item.task);
                    releaseDownloadSlot(item.task);
                    return;
                }
                // Chrome finished this download while the previous worker was dead.
                // If the server answered with an HTML page (login / Cloudflare /
                // error), the .htm on disk is not the item: clean it up and let the
                // chain continue, exactly as the live completion path does. Without
                // this, the restore itself invented a 'completed' row for a file
                // that never was the picture (2026-11-30: 69 completed rows vs 65
                // files on disk, the extra ones all text/html).
                if (mdHtmlEntry({ mime: found.mime, name: mdBasename(found.filename) })) {
                    mdRemoveFileThenErase(item.downloadId);
                    if (!advanceToNextCandidate(item.task, 'HTML page')) {
                        updateDownloadProgress(item.task.url, 'failed', 0,
                            mdItemFailedText(item.task, 'Server returned HTML page'), item.downloadId, item.task);
                    }
                    releaseDownloadSlot(item.task);
                    return;
                }
                if (found.mime) item.task.contentType = found.mime;
                if (found.fileSize) item.task.fileSize = found.fileSize;
                updateDownloadProgress(item.task.url, 'completed', 100, null, item.downloadId, item.task);
                downloadStats.downloaded++;
                releaseDownloadSlot(item.task);
                return;
            }
            if (found.state === 'in_progress') {
                downloadIdToTask.set(item.downloadId, item.task);
                // Re-armed from here: an orphaned download that never reports
                // again would otherwise hold its slot for the rest of the session.
                armStallWatchdog(item.task, item.downloadId);
                if (mdRecoveredInfo) mdRecoveredInfo.adopted++;
                return;
            }
            // interrupted while this worker was dead: continue the candidate
            // chain exactly like the live interrupt path does, else fail the row.
            if (!advanceToNextCandidate(item.task, 'interrupted: ' + (found.error || 'unknown') + ' (background restart)')) {
                updateDownloadProgress(item.task.url, 'failed', 0, mdItemFailedText(item.task, mapDownloadInterruptReason(found.error)), item.downloadId, item.task);
            }
            releaseDownloadSlot(item.task);
        });
    });

    requeue.forEach(function (t) { filterQueue.push(t); });

    // FIX-DUP-4: the run's ORIGINAL start travels across restarts (mdNextRunOrigin).
    mdRunOrigin = mdNextRunOrigin(mdRunOrigin, snap);
    mdRecoveredInfo = {
        sessionStart: snap.sessionStart || null,
        workerStart: snap.workerStart || null,
        // GEN-3: how long before THIS worker started was the previous generation
        // last seen alive. It is an UPPER bound on "time from last activity to
        // death": the dead time between the death and the event that woke this
        // worker is included. Small values are decisive (it was working right up
        // to the end, so not an idle kill); large ones are NOT proof of an idle
        // kill, because a killed worker waits for an event — the log says so
        // instead of over-claiming.
        activeGapMs: snap.activeAt ? Math.max(0, workerStartMs - snap.activeAt) : null,
        // GEN-4: and what the dead generation had open when it went silent.
        inflight: mdInflightDeathInfo(snap, workerStartMs),
        rows: restoredRows,
        requeued: requeue.length,
        // F-19: rows that were already carried by one of the snapshot queues and
        // must not be put back a second time.
        dedupedRows: dedupedRows,
        adopted: 0,
        // F-10c: restored in-flight rows whose Chrome record was our own erased
        // stub — re-queued instead of being reported as lost files.
        requeuedLost: 0,
        droppedVolatile: droppedVolatile,
        truncated: truncated
    };

    mdLogEvent('session_recovered', 'rows=' + restoredRows + ' requeued=' + requeue.length + ' deduped=' + dedupedRows + ' adopted=' + adopt.length + ' droppedVolatile=' + droppedVolatile + ' sessionStart=' + (snap.sessionStart || '-') + ' activeGapMs=' + (mdRecoveredInfo && mdRecoveredInfo.activeGapMs != null ? mdRecoveredInfo.activeGapMs : '-'));
    mdEventFlush();
    ensureSessionKeepalive();
    mdSnapshotError = null;
    mdPaused = snap.paused === true;
    mdClearHeld();
    if (snap.held && Array.isArray(snap.held.items)) {
        for (const item of snap.held.items) {
            const task = mdTaskFromSnapshot(item);
            if (!task) continue;
            const key = fileKey(task.url);
            if (key && mdHeldKeys.has(key)) continue;
            if (key) mdHeldKeys.add(key);
            task._session = sessionId;
            mdHeldItems.push(task);
        }
        mdHeldPending = mdHeldItems.length > 0;
        mdHeldReady = snap.held.ready === true;
        // The scan had already ended when the worker died, so the parked set is
        // final; the page's one-shot `heldReady` may have been what the death
        // swallowed. Decide now (prompt, or release when below the threshold).
        if (mdHeldPending && !mdHeldReady && contentScanDone) handleHeldReady();
    }
    // A full mirror: whatever the tab was showing was stale by definition. Its
    // registration died with the previous worker, so the page re-registers on
    // its own once its liveness probe sees the new session start (the progress
    // tab cannot be pushed to while nothing is registered).
    processFilterQueue();
    processDownloadQueue();
    sendToProgressTab({
        cmd: 'updateStatus',
        status: scanInProgress
            ? (lost
                ? 'Scanning... (recovered; ' + lost + ' unfinished task(s) were not restored)'
                : 'Scanning... (recovered after a background restart)')
            : '',
        items: serializeAllProgress(true),
        stats: downloadStats,
        sessionStart: sessionStartTime
    });
    console.info(mdWorkerLabel() + ': mass-download session RECOVERED after a background restart — '
        + restoredRows + ' rows, ' + requeue.length + ' re-queued, ' + dedupedRows + ' duplicate row(s) already queued, '
        + adopt.length + ' in-flight download(s) checked, '
        + droppedVolatile + ' row(s) needing a manual Retry, '
        + ((mdRecoveredInfo && mdRecoveredInfo.requeuedLost) || 0) + ' lost-record row(s) re-queued'
        + (lost ? '; ' + lost + ' task(s) NOT restored (snapshot cap)' : '')
        + '; previous session start '
        + (snap.sessionStart ? new Date(snap.sessionStart).toISOString() : '-'));
    // The queues are ours again; the page's half of the conversation is not —
    // ask it to re-send the groups it is still waiting on (see the function).
    mdAskInitiatorToResume();
    mdSchedulePersist();
}

// A recovery that throws half-way is WORSE than no recovery: rows would be on
// screen as 'pending' with no queue behind them — exactly the freeze FIX-7
// exists to remove — and the keep-alive would keep this worker waking forever
// for a session that can never make progress. So any failure of the apply step
// ends in a DEFINED state instead: non-terminal rows become visible failures
// with a Retry hint, the snapshot is dropped (there is nothing left to resume)
// and the session is closed. activeDownloads is deliberately NOT zeroed — the
// adoption callbacks already issued may still run and release their slots;
// zeroing here would drive the counter negative and break the concurrency cap
// (the N-19 correction).
function mdAbortRecovery(err) {
    mdLogEvent('recover_abort', String(err && err.message || err || 'unknown'));
    mdEventFlush();
    console.warn(mdWorkerLabel() + ': session recovery failed — rows left as visible failures', err);
    scanInProgress = false;
    contentScanDone = true;
    mdClearHeld();
    userCanceled = false;
    completionNotified = true; // never announce "all downloads completed" for this
    clearSessionKeepalive();
    mdDropSessionSnapshot();
    for (const url in downloadProgress) {
        const e = downloadProgress[url];
        if (e && (e.status === 'pending' || e.status === 'scanning' || e.status === 'downloading')) {
            updateDownloadProgress(url, 'failed', 0,
                'Session recovery failed — start the scan again', null, e.task);
        }
    }
}

function mdRestoreSession() {
    if (mdRestoreStarted) return;
    mdRestoreStarted = true;
    let p;
    try { p = chrome.storage.session.get([MD_SNAPSHOT_KEY, MD_STOP_KEY]); } catch (e) { mdRestorePending = false; return; }
    p.then(function (r) {
        const snap = r && r[MD_SNAPSHOT_KEY];
        if (!snap || snap.v !== MD_SNAPSHOT_VERSION) return;
        mdLogEvent('restore_snapshot', 'workerStart=' + snap.workerStart + ' sessionStart=' + snap.sessionStart + ' scan=' + (snap.scanInProgress ? 1 : 0) + ' paused=' + (snap.paused ? 1 : 0));
        // Only an interrupted, still-running session is worth resuming; a
        // finished or canceled one has nothing left to do. Dropping it is safe
        // only while no other session owns the key.
        if (!snap.scanInProgress && !snap.heldPending) {
            if (!scanInProgress) mdDropSessionSnapshot();
            return;
        }
        // Our own (or a newer) snapshot: a first start of this browser session
        // has nothing to restore, and two racing restores must not interleave.
        if (!(Number(snap.workerStart) < workerStartMs)) return;
        // The storage read is async: a scan started by THIS worker while it was
        // in flight already owns the state (and may have written its own
        // snapshot) — restoring on top of it would inject the old session's
        // rows/queues into a live scan. Never stomp it, and never drop the key:
        // that fresh snapshot is the live one now.
        if (scanInProgress) return;
        // The Stop the user pressed outlived the worker that received it: apply the
        // session (so the rows are on screen and marked as the stop would mark them)
        // and then cancel it through the ONE cancel path — never a second,
        // subtly-different one. The stop record is left in place until a new session
        // starts: if this generation dies too, the next one must still honour it.
        if (mdStopWins(r && r[MD_STOP_KEY], snap)) {
            console.info(mdWorkerLabel() + ': the user stopped this session while its worker was gone'
                + ' — restoring it only to cancel it, as a live stop does');
            try {
                mdApplySnapshot(snap);
            } catch (e) {
                mdAbortRecovery(e);
                return;
            }
            handleStopScanning();
            return;
        }
        try {
            mdApplySnapshot(snap);
        } catch (e) {
            mdAbortRecovery(e);
        }
    }).catch(function (e) { console.warn(mdWorkerLabel() + ': session restore lookup failed', e); })
        .then(mdRestoreSettled, mdRestoreSettled);
}

// The restore attempt is over (applied, nothing to resume, or failed): from now on the
// snapshot has an owner and the normal drain path may drop it again.
function mdRestoreSettled() { mdRestorePending = false; }

// Delayed on purpose: runtime.onInstalled (extension reload/update) fires during
// the first event dispatch after this script evaluates, and its handler drops the
// snapshot. Waiting past that dispatch keeps a deliberate reload from being
// mistaken for a crash (storage.session is cleared on reload anyway — see the
// block comment above).
setTimeout(mdRestoreSession, 400);

// The one place Chrome tells us a termination was proactive: this fires for the
// idle timer and for the per-operation limit, never for a reload or a crash.
// Logging it turns "the worker died again" into "the worker was suspended with
// N seconds of work left", and the snapshot is flushed while the callback still
// runs.
if (chrome.runtime.onSuspend) {
    chrome.runtime.onSuspend.addListener(function () {
        // GEN-2: this is the one chance to say WHY this generation is ending, and
        // the moment to say it — a saved log cannot read a worker console.
        mdWriteGenerationEnd('suspend');
        mdEventFlush();
        mdFlushSession();
        console.info(mdWorkerLabel() + ': worker suspending now (lived '
            + Math.round((Date.now() - workerStartMs) / 1000) + 's) — session snapshot written for recovery');
    });
    if (chrome.runtime.onSuspendCanceled) {
        chrome.runtime.onSuspendCanceled.addListener(function () {
            // Suspension was called off: the record would describe an end that did
            // not happen, and the next generation would blame the wrong cause.
            mdClearGenerationEnd();
            console.info(mdWorkerLabel() + ': suspension canceled — worker stays alive');
        });
    }
}

function handleGetDownloadStatus(msg, sendResponse) {
    // Audit N-24: explicit null-check (same pattern as N-01); 0 is not
    // reachable through the UI (min 10) but the `||` form silently replaced
    // any falsy value with 100.
    const maxRecords = cachedPrefs.da?.maxProgressRecords != null ? cachedPrefs.da.maxProgressRecords : 100;
    const phase = mdSessionPhase();
    const payload = {
        stats: downloadStats,
        maxRecords: maxRecords,
        sessionStart: sessionStartTime,
        // #18-1: the walk's position text, so the session poller can render
        // "Scanning X/Y elements…" every second instead of the walk's own
        // once-per-20-items banner writes.
        walkStatus: mdLastWalkStatus,
        worker: workerMarker(),
        // The half of the picture every other number omits: what is NOT done yet
        // (see mdPendingSnapshot). A frozen queue and a finished session used to
        // render identically — live 2026-09-13 21:52 the owner read a pause as
        // "the downloads are over" while 68 items were still queued.
        pending: mdPendingSnapshot(),
        // The phase the PAGE renders (mdSessionPhase): one field instead of
        // letting the page re-derive the state machine from counters.
        phase: phase,
        paused: mdPaused,
        held: mdHeldCounts()
    };
    // The initiator page's status panel polls this once a second. It needs
    // counters, not the row list: serializeAllProgress() walks every row, so an
    // unconditioned poll would make the panel the session's largest recurring
    // allocation (~50 KB/s instead of ~200 B/s). Compact mode is the difference.
    if (!msg.compact) payload.items = serializeAllProgress(true);
    // Compact answers additionally carry the live outcome ledger and the file
    // being worked on right now: the panel shows counters every second, and
    // "which item is running" is the question the owner asked in those words.
    // Four integers and one basename — still never the row list.
    if (msg.compact) {
        payload.outcomes = mdOutcomeCounts();
        payload.current = mdCurrentItemText();
    }
    // Terminal phases carry the summary — the panel and the progress tab render
    // real numbers instead of guessing them from a capped list.
    if (phase === 'done' || phase === 'canceled') payload.summary = mdSessionSummary();
    sendResponse(payload);
}

// --- Download Slot Management ---
// Idempotent helper: releases one download slot, clears watchdog, removes from map.
function releaseDownloadSlot(task) {
    if (!task || task._slotReleased) return;
    task._slotReleased = true;
    if (task._revokeUrl) {
        // Firefox event page path — revoking our own object URL.
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(task._revokeUrl);
        task._revokeUrl = null;
    }
    if (task._objectUrl) {
        if (task._objectUrlScope === 'offscreen') {
            // The offscreen tier creates the object URL in the offscreen
            // document, which is the only context that can revoke it (the
            // content-script route below would revoke nothing there).
            mdOffscreenRevokeObjectUrl(task._objectUrl);
        } else if (downloadInitiatorTabId) {
            // Chrome path: the object URL lives in the PAGE's URL registry — ask
            // the content script to revoke it (fire-and-forget; if the initiator
            // tab is gone the blob dies with the page anyway).
            mdSendToContent(downloadInitiatorTabId, { cmd: 'revokeObjectUrl', url: task._objectUrl }).catch(() => {});
        }
        task._objectUrl = null;
    }
    if (task._watchdog) {
        clearTimeout(task._watchdog);
        task._watchdog = null;
    }
    if (task._stallTimer) {
        clearTimeout(task._stallTimer);
        task._stallTimer = null;
    }
    if (task._downloadId != null) {
        downloadIdToTask.delete(task._downloadId);
        task._downloadId = null;
    }
    activeDownloads--;
    processDownloadQueue();
    setTimeout(checkAllQueuesEmpty, 100);
}

// Clear Completed / Clear All touch ONLY result data (rows, outcome ledger,
// stats) and the persisted snapshot; the running session, queues, pause flag,
// held albums and active downloads belong to Pause/Resume and Cancel.
function handleClearCompleted() {
    const clearedCompleted = new Set();
    for (let url in downloadProgress) {
        if (downloadProgress[url].status === 'completed') {
            clearedCompleted.add(url);
            delete downloadProgress[url];
        }
    }
    mdOutcomeByUrl.forEach(function (status, url) {
        if (status === 'completed') {
            clearedCompleted.add(url);
            mdOutcomeByUrl.delete(url);
        }
    });
    mdCompletedDownloadIds.forEach(function (url, id) {
        if (clearedCompleted.has(url)) mdCompletedDownloadIds.delete(id);
    });
    mdSessionOutcomes.completed = 0;
    downloadStats.downloaded = 0;
    mdFlushSession();
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
}

function handleClearAll() {
    downloadProgress = Object.create(null);
    downloadStats = { found: 0, prefiltered: 0, skipped: 0, downloaded: 0 };
    MD_OUTCOME_KEYS.forEach(function (k) { mdSessionOutcomes[k] = 0; });
    mdOutcomeByUrl.clear();
    mdCompletedDownloadIds.clear();
    mdFlushSession();
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
}

function handleRetryDownload(msg, sender) {
    if (msg.url) {
        mdLogEvent('retry_download', 'url=' + ensureAbsoluteUrl(msg.url));
        if (!scanInProgress) scanInProgress = true;
        // Explicit retry starts fresh work after a stop: clear the persisted
        // stop marker and re-arm the alarm, or a quiet retry dies with the SW.
        mdClearStopped();
        ensureSessionKeepalive();
        // Audit N-21: a retry is explicit user activity — clear the cancel
        // flags so a natural "all downloads completed" can still be announced
        // when the retried work finishes.
        userCanceled = false;
        completionNotified = false;
        filterQueue.push({
            url: ensureAbsoluteUrl(msg.url),
            referer: msg.referer,
            isPrivate: sender.tab?.incognito,
            source: 'retry',
            _order: ++mdPageOrder,
            _session: sessionId
        });
        processFilterQueue();
    }
}

function handleRefererDownloadReady(msg, sender) {
    mdLogEvent('referer_ready', 'url=' + ensureAbsoluteUrl(msg && msg.url || '') + ' size=' + (msg && msg.size || 0) + ' type=' + (msg && msg.contentType || ''));
    // BT-07: normalize ONCE and use that everywhere. The retry Set is keyed by
    // the absolute task.url (triggerRefererDownload stores task.url), and every
    // progress row must land under the same key the download phase / onChanged
    // will look up — a raw msg.url key would leave a phantom 'pending' row and
    // (when protocol-relative) a retry slot that never returns.
    const url = ensureAbsoluteUrl(msg && msg.url ? msg.url : '');
    // Review fix #1/#4: the in-flight slot is returned exactly once — either
    // here or by the 30s watchdog (refererRetryUrls), never both; a blanket
    // decrement ate a PARALLEL retry's slot and made the session look drained.
    // A stale session's answer must not touch the new session's counter or
    // rows — reset already cleared both.
    if (!msg || !url) return;
    if (msg.session !== sessionId) return;
    if (url && refererRetryUrls.has(url)) {
        refererRetryUrls.delete(url);
        activeRefererRetries = Math.max(0, activeRefererRetries - 1);
    }
    if (!scanInProgress || userCanceled) {
        updateDownloadProgress(url, 'canceled', 0, 'Canceled by user', null, null);
        return;
    }
    const da = cachedPrefs.da || {};
    const excludedExtensions = getExcludedExtensions(da);
    const minImageSize = (da.minImageSize != null ? da.minImageSize : 45) * 1024;
    const minVideoSize = (da.minVideoSize != null ? da.minVideoSize : 2) * 1024 * 1024;
    const downloadOnUnknown = da.downloadOnUnknown !== false;

    const size = Number(msg.size) || 0;
    const type = msg.contentType || '';

    if (isExcludedType(url, type, excludedExtensions)) {
        updateDownloadProgress(url, 'skipped', 0, 'Excluded type', null, null);
        downloadStats.skipped++;
        return;
    }
    let passed = true;
    if (type.startsWith('image/')) {
        if (minImageSize > 0 && size < minImageSize) passed = false;
    } else if (type.startsWith('video/')) {
        if (minVideoSize > 0 && size < minVideoSize) passed = false;
    } else if (!downloadOnUnknown) {
        passed = false;
    }
    if (!passed) {
        updateDownloadProgress(url, 'skipped', 0, 'Too small', null, null);
        downloadStats.skipped++;
        return;
    }

    const base = downloadProgress[url]?.task || null;
    const task = {
        url: url,
        referer: msg.referer || '',
        isPrivate: sender?.tab?.incognito === true,
        source: msg.source || 'referer',
        isHd: !!msg.isHd,
        elementInfo: msg.elementInfo || null,
        contentType: type,
        fileSize: size,
        filterMethod: 'REFERRER',
        httpStatus: 200,
        _order: base?._order ?? ++mdPageOrder
    };
    task._session = sessionId;
    // Platform split (RESTORED — with a runtime capability check):
    // - Firefox's background is an EVENT PAGE — URL.createObjectURL EXISTS
    //   there, so ship the Blob and materialize + revoke the object URL in
    //   the SW (_revokeUrl).
    // - Chrome's MV3 SERVICE WORKER has NO URL.createObjectURL — the content
    //   script creates the object URL (_objectUrl) and the SW asks it to
    //   revoke it on release (revokeObjectUrl message). This is the §14.3
    //   constraint; the 2026-08-22 "unify on SW-side materialization" change
    //   violated it and froze the whole download queue (each throw leaked an
    //   activeDownloads slot until the concurrency cap blocked everything).
    if (msg.blob && typeof URL.createObjectURL === 'function') {
        task._blob = msg.blob;
    } else if (msg.objectUrl) {
        task._objectUrl = msg.objectUrl;
    }
    mdInsertDownload(task);
    processDownloadQueue();
}

// Stage 5 (BROWSER): the content script could not fetch the URL (CORS /
// HTTP error). Fall back to a browser-context download of the raw URL:
// chrome.downloads.download sends the browser cookie jar (unlike SW fetch),
// stays tracked in downloadIdToTask/onChanged, and can never navigate the
// scanning tab (unlike an anchor click).
async function handleRefererDownloadFailed(msg) {
    mdLogEvent('referer_failed', 'url=' + ensureAbsoluteUrl(msg && msg.url || '') + ' mode=' + (msg && msg.mode || 'include') + ' err=' + (msg && msg.error || ''));
    // BT-07: normalize once, up front — see handleRefererDownloadReady. The
    // retry Set and the progress rows must use the same absolute key.
    const url = ensureAbsoluteUrl(msg && msg.url ? msg.url : '');
    // See handleRefererDownloadReady: return the slot exactly once, and a
    // stale session's answer must not reach the new session's rows.
    if (!msg || !url) return;
    if (msg.session !== sessionId) return;
    if (url && refererRetryUrls.has(url)) {
        refererRetryUrls.delete(url);
        activeRefererRetries = Math.max(0, activeRefererRetries - 1);
    }
    if (!scanInProgress || userCanceled) {
        const existing = downloadProgress[url];
        updateDownloadProgress(url, 'canceled', 0, 'Canceled by user', null, existing ? existing.task : null);
        return;
    }
    const da = cachedPrefs.da || {};
    const excludedExtensions = getExcludedExtensions(da);
    if (isExcludedType(url, '', excludedExtensions)) {
        const existing = downloadProgress[url];
        updateDownloadProgress(url, 'skipped', 0, 'Excluded type', null, existing ? existing.task : null);
        downloadStats.skipped++;
        return;
    }
    const existing = downloadProgress[url];
    const base = existing ? existing.task : null;
    // P-1: classify the failure. TRANSPORT deaths ('Failed to fetch' /
    // 'NetworkError' — the CORS pre-reject or a dead network) are host-level
    // signals, not URL-level: a cross-domain host whose credentialed fetch
    // cannot even leave the page gets one cookieless probe, and if that dies
    // too the whole host is pinned to browser-context downloads for the
    // session. HTTP 4xx/5xx and 'Too large' are URL-level verdicts — handled
    // below unchanged.
    const pErr = String(msg.error || '');
    const isTransport = pErr === 'Failed to fetch' || pErr === 'NetworkError when attempting to fetch resource.' ||
        /^Load failed\b/.test(pErr);
    const mode = String(msg.mode || 'include');
    if (isTransport && mode === 'include' && scanInProgress && !userCanceled) {
        let failHost = '';
        try { failHost = new URL(url).host; } catch (e) { failHost = ''; }
        if (failHost && refererHostModes[failHost] !== 'browser') {
            // First transport death on the host pins 'omit'; PARALLEL deaths
            // (their include fetches were already in flight) join the same
            // cookieless probe instead of falling back to browser context —
            // they get the REFERRER path too if the host allows it.
            refererHostModes[failHost] = 'omit';
            // Probe the SAME url cookieless. Re-trigger arms a second
            // watchdog; the seq guard in triggerRefererDownload makes the
            // first one a no-op for this url. The slot was already returned
            // above (refererRetryUrls.delete), so this re-add is balanced.
            const probeTask = {
                url: url,
                referer: msg.referer || (base ? base.referer : ''),
                isPrivate: base ? base.isPrivate === true : false,
                source: msg.source || (base ? base.source : 'referer'),
                isHd: base ? !!base.isHd : !!msg.isHd,
                elementInfo: base ? base.elementInfo : (msg.elementInfo || null),
                contentType: '',
                fileSize: 0,
                filterMethod: 'REFERER-PROBE',
                // Fix B: carry the base's filter verdict through the probe —
                // if the probe then dies transport-wise and the host gets
                // pinned 'browser', the fallback below must still see the 404.
                httpStatus: (base && base.httpStatus) || 0,
                _candidates: (base && Array.isArray(base._candidates)) ? base._candidates : [],
                _attempts: recordCandidateAttempt(
                    base || { url: url, filterMethod: 'REFERER-PROBE', httpStatus: 0 },
                    'referer transport fail: ' + pErr + ' → retry without cookies'),
                _candidateCount: base && base._candidateCount != null ? base._candidateCount : null,
                _pickReason: base ? (base._pickReason || null) : null,
                _order: base?._order ?? ++mdPageOrder
            };
            probeTask._session = sessionId;
            updateDownloadProgress(url, 'pending', 0, 'Retrying page fetch without cookies', null, probeTask);
            await triggerRefererDownload(probeTask);
            return;
        }
    }
    if (isTransport && mode === 'omit') {
        // Both probe modes died transport-wise — pin the host for the
        // session and let the browser download this url (the existing
        // browser fallback below enqueues exactly that).
        let failHost = '';
        try { failHost = new URL(url).host; } catch (e) { failHost = ''; }
        if (failHost && refererHostModes[failHost] !== 'browser') refererHostModes[failHost] = 'browser';
    }
    // Stage 5b: the content-script fetch returned an explicit 4xx/5xx — skip
    // straight to the next candidate. 404/410 are definitive: without one, do
    // not build a doomed browser download for the same dead URL. A 403 still
    // falls through (cookies may satisfy it in the browser context), and 5xx/429
    // may recover there too.
    const httpStatus = base ? Number((/^HTTP (\d{3})$/.exec(msg.error || "") || [])[1]) : 0;
    if (httpStatus >= 400 && httpStatus < 600) {
        if (advanceToNextCandidate(base, 'referer ' + (msg.error || 'HTTP error'))) return;
        if (httpStatus === 404 || httpStatus === 410) {
            updateDownloadProgress(url, "failed", 0,
                mdItemFailedText(base, "HTTP " + httpStatus), null, base);
            return;
        }
    }
    // FIX-2: record the dead referer attempt BEFORE building the task (the
    // base task may be missing — a synthetic stub keeps the chain going).
    const attempts = recordCandidateAttempt(
        base || { url: url, filterMethod: 'BROWSER', httpStatus: 0 },
        'referer retry failed: ' + (msg.error || 'unknown'));
    const task = {
        url: url,
        referer: msg.referer || (base ? base.referer : ''),
        isPrivate: base ? base.isPrivate === true : false,
        source: msg.source || (base ? base.source : 'referer'),
        isHd: base ? !!base.isHd : !!msg.isHd,
        elementInfo: base ? base.elementInfo : (msg.elementInfo || null),
        contentType: '',
        fileSize: 0,
        filterMethod: 'BROWSER',
        // Fix B: keep the 403 verdict (real cookie gate — the browser
        // attempt is legitimate) and carry the base's filter 404 so the
        // skip check below can act on it.
        httpStatus: msg.error === 'HTTP 403' ? 403 : ((base && base.httpStatus) || 0),
        _candidates: (base && Array.isArray(base._candidates)) ? base._candidates : [],
        // FIX-2/FIX-3: the attempt chain and selection telemetry carry over
        // from the base task into the browser-context download task.
        _attempts: attempts,
        _candidateCount: base && base._candidateCount != null ? base._candidateCount : null,
        _pickReason: base ? (base._pickReason || null) : null,
        _order: base?._order ?? ++mdPageOrder
    };
    task._session = sessionId;
    // Fix B: same rule as triggerRefererDownload's pinned branch — a
    // filter-verdict 404 on a host pinned 'browser' (this fallback is where
    // an omit-death lands right after pinning) must not get a doomed
    // chrome.downloads attempt. Advance to the next candidate, else fail.
    let fbHost = '';
    try { fbHost = new URL(url).host; } catch (e) { fbHost = ''; }
    if (task.httpStatus === 404 && fbHost && refererHostModes[fbHost] === 'browser') {
        if (!advanceToNextCandidate(task, 'dead link (404, pinned host)')) {
            updateDownloadProgress(url, 'failed', 0, mdItemFailedText(task, 'Dead link (404, pinned host)'), null, task);
        }
        return;
    }
    mdInsertDownload(task);
    processDownloadQueue();
}

// --- Progress Tab Lifecycle ---

chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === downloadProgressTabId) {
        console.info(manifest.name + ': Progress tab closed');
        downloadProgressTabId = null;
    }
});

// --- Session Keepalive ---
// MV3 idle-terminates the service worker after ~30s without events. During the
// download phase there are long quiet windows (chrome.downloads fires only
// sparse onChanged events), so a long scan dies mid-flight and loses whatever
// is still in the filter queue. A period alarm is the UI-independent, reliable
// MV3 way to keep the worker alive: it wakes the worker even from suspension,
// and handling the event resets the idle timer. Armed for the duration of a
// mass-download session, cleared on natural drain or cancel. Alarms survive a
// worker restart, so a dead session self-clears on the next wake.
const KEEPALIVE_ALARM = 'md-session-keepalive';

function sessionHasWork() {
    return scanInProgress || mdHeldPending || filterQueue.length > 0 || downloadQueue.length > 0
        || activeFilters > 0 || activeDownloads > 0 || activeRefererRetries > 0;
}

function ensureSessionKeepalive() {
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 }).catch(() => {});
}

function clearSessionKeepalive() {
    chrome.alarms.clear(KEEPALIVE_ALARM).catch(() => {});
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm || alarm.name !== KEEPALIVE_ALARM) return;
    if (!sessionHasWork()) clearSessionKeepalive();
    // The alarm is the only periodic tick that exists while a session is open:
    // check whether the page that owes us the closing `done` still exists.
    mdProbeInitiatorTab();
});

// --- Queue Processing ---

function checkAllQueuesEmpty() {
    if (filterQueue.length === 0 && downloadQueue.length === 0 && activeFilters === 0 && activeDownloads === 0 && activeRefererRetries === 0 && !mdHeldPending) {
        if (contentScanDone) {
            // Diagnostics: the session is really finished (not merely between
            // chunks) — this is the only point where the spans may be closed.
            if (mdScanPhases.drained == null) mdScanPhases.drained = Date.now();
            mdLogEvent('session_drained', 'completed=' + mdSessionOutcomes.completed + ' failed=' + mdSessionOutcomes.failed + ' skipped=' + mdSessionOutcomes.skipped + ' canceled=' + mdSessionOutcomes.canceled);
            mdEventFlush();
            scanInProgress = false;
            clearSessionKeepalive();
            // FIX-7: a drained session has nothing to resume — drop the snapshot.
            mdFlushSession();
        }
        // Notify only on natural completion, once per session (Audit N-06):
        // after a user cancel (userCanceled) or repeated drain timers we must
        // not claim "all downloads completed".
        if (downloadProgressTabId && contentScanDone && !userCanceled && !completionNotified) {
            completionNotified = true;
            // The summary travels with the announcement: "All downloads completed"
            // on its own was a 5-second line with no numbers, so the page could not
            // answer "how many, and what failed" even at the one moment where it
            // knows everything (see mdSessionSummary).
            sendToProgressTab({ cmd: 'allDownloadsComplete', summary: mdSessionSummary() });
        }
    }
}

// Serializable view of a progress entry for the progress tab (Audit N-11):
// the live `task` object carries SW internals (the watchdog timer id, the
// _slotReleased/_id bookkeeping, live Blobs and object URLs) that must not cross
// the message boundary. `_downloadId` is the deliberate exception — it is a plain
// number, and shipping it as `browserId` is what lets Save Log be compared against
// chrome://downloads instead of against an inference (LOGFMT-1, 2026-09-21).
function serializeProgressEntry(entry, compact) {
    const t = entry.task || null;
    const row = {
        url: entry.url,
        status: entry.status,
        progress: entry.progress,
        error: entry.error,
        downloadId: entry.downloadId,
        timestamp: entry.timestamp,
        referer: t ? t.referer : null,
        source: t ? t.source : null,
        isHd: t ? t.isHd : null,
        contentType: t ? t.contentType : null,
        fileSize: t ? t.fileSize : null,
        filterTimeMs: t ? t.filterTimeMs : null,
        httpStatus: t ? t.httpStatus : null,
        filterMethod: t ? t.filterMethod : null,
        filename: t ? t.filename : null,
        quality: t ? classifyUrlQuality(t.url) : null,
        // 2026-09-12: an attempt row that a later candidate replaced (see
        // mdSupersedeAttempt). The tab keeps its Retry button alive.
        superseded: !!(t && t._superseded),
        // 2026-09-21 — the duplicate-hunt fields.
        //
        // The 10:34 run is the proof of why they are needed: 297 files on disk,
        // 36 byte-identical ' (1)' pairs, 29 pictures stored twice (sample AND
        // original), while the log showed ONE row per URL and nothing else.
        // "One row, two files" is invisible without the name Chrome ACTUALLY
        // wrote: `requestedName` is ours, `recordedName` is Chrome's — it appends
        // ' (1)' when the target name already exists in the folder — and the two
        // differing IS the fingerprint of a duplicate file. `browserId` ties the
        // row to Chrome's own history entry so Save Log can be compared against
        // chrome://downloads instead of against my inference.
        requestedName: t ? (t._requestedName || null) : null,
        recordedName: t ? (t._recordedName || null) : null,
        uniqName: !!(t && t._uniqName),
        browserId: t && t._downloadId != null ? t._downloadId : null,
        // Which rows came back from a snapshot (DUP-1 scope) and which were
        // answered by Chrome's history instead of a download.
        // FIX-DUP-3: asked by ITEM, so a row whose task was re-routed downstream still
        // says it came from a snapshot instead of reporting itself as a fresh download.
        restored: mdIsRestoredTask(t),
        historyAdopted: !!(t && t._historyAdopted)
    };
    if (!compact) {
        // Telemetry for the Saved Log only. The progress tab renders URL /
        // status / filename; shipping elementInfo + attempts in every full
        // snapshot was pure weight (and elementInfo can be large).
        row.elementInfo = t ? t.elementInfo : null;
        row.candidateCount = t && t._candidateCount != null ? t._candidateCount : null;
        row.pickReason = t ? (t._pickReason || null) : null;
        row.attempts = t && Array.isArray(t._attempts) ? t._attempts.slice() : null;
    }
    return row;
}

// Basename of a filesystem path ('C:\\dir\\a (1).png' -> 'a (1).png').
// Used only for the duplicate telemetry above; a null/empty path yields null so
// the log prints nothing rather than "undefined".
function mdBasename(p) {
    if (typeof p !== 'string' || !p) return null;
    const parts = p.split(/[\\/]/);
    return parts[parts.length - 1] || null;
}

// The UNCAPPED terminal ledger, for Save Log.
//
// `serializeAllProgress()` walks the row table, which is capped by
// da.maxProgressRecords (100): the 10:34 run counted 296 completed rows and
// shipped 100, so the rows that carried the evidence (the duplicate pairs) were
// exactly the ones dropped. mdOutcomeByUrl is the outcome ledger — one entry per
// URL for the whole session, never evicted — so the log can list every terminal
// item as "status url" regardless of the row cap.
function mdOutcomesForLog() {
    const out = [];
    try {
        mdOutcomeByUrl.forEach(function (status, url) { out.push({ url: url, status: status }); });
    } catch (e) { /* ledger missing: an older worker, or a very early save */ }
    return out;
}

function serializeAllProgress(compact) {
    const items = {};
    for (const url in downloadProgress) {
        items[url] = serializeProgressEntry(downloadProgress[url], compact);
    }
    return items;
}

// Row-table cap (`da.maxProgressRecords`).
//
// 2026-09-12 — the eviction ORDER was a data-correctness bug, not a memory
// detail. It sorted `completed: 0` FIRST, so the oldest COMPLETED rows were
// deleted before any failed one; the table turned into a biased sample of
// failures and contradicted the scan counters. The log archive proves it: while
// a run stayed under the cap the two agreed exactly (34/34, 45/45, 33/33,
// 29/29), and every time it hit the cap they diverged (117 downloaded vs 90
// completed rows, 77 vs 44, 30 vs 17). That divergence is the "17 completed
// although 37 files are on disk" report — the rows that PROVE a download had
// happened were the first ones thrown away.
//
// New rule: a finished row is dropped before a live one (a live row's updates
// must keep landing on an existing row), and the OLDEST is dropped first inside
// each group — a plain rolling window, so no status is systematically deleted.
// The progress tab mirrors this rule (its own local cap) — keep them in sync.
// The status sets must stay textually identical in both files: the smoke test
// compares the two spellings.
function mdEvictOldestRows(table, maxRecords) {
    const keys = Object.keys(table);
    if (keys.length <= maxRecords) return;
    const finished = { completed: 1, skipped: 1, failed: 1, canceled: 1 };
    // 2026-09-21: a SUPERSEDED candidate is the least valuable row there is. The
    // item did not fail — another candidate replaced it, and the same story is
    // kept in the terminal row's `attempts` (Save Log). The live 2026-09-20 run
    // put 44 attempt rows in the window while 18 completed rows were evicted, so
    // the page read as "nothing was downloaded at all".
    // Rank: 0 = superseded attempt (dropped first), 1 = finished outcome,
    // 2 = live row (dropped last — its updates must keep landing somewhere).
    const rank = (r) => ((r && r.superseded) ? 0 : (finished[r && r.status] ? 1 : 2));
    const sorted = keys.sort((a, b) => {
        const sa = table[a], sb = table[b];
        return rank(sa) - rank(sb) || (sa.timestamp || 0) - (sb.timestamp || 0);
    });
    sorted.slice(0, keys.length - maxRecords).forEach(k => delete table[k]);
}

function updateDownloadProgress(url, status, progress, error, downloadId, task) {
    // The single place a row changes anything: the only honest "progress
    // happened" signal there is (see mdPendingSnapshot).
    mdLastProgressAt = Date.now();
    // Outcome ledger: one call per transition, before the row is replaced.
    mdNoteOutcome(url, status);
    if (status === 'completed' && downloadId != null) {
        mdCompletedDownloadIds.set(downloadId, url);
    }
    // P2: rows that die in the filter phase never reach
    // processDownloadQueue, so task.filename was never derived and the
    // progress tab / Save Log showed a raw URL basename ('index.php' for
    // every XenForo item). Derive + memoize once, on any terminal status,
    // BEFORE the live push and the downloadProgress record so both see it.
    // The download phase keeps its own derivation (processDownloadQueue)
    // — this only fills the gap for rows that never get there.
    if (task && !task.filename &&
        (status === 'skipped' || status === 'failed' || status === 'canceled' || status === 'completed')) {
        const derived = deriveFilename(url, task.contentType);
        if (derived) task.filename = derived;
    }
    const _prevRow = downloadProgress[url];
    const _prevStatus = _prevRow ? _prevRow.status : null;
    const _prevPct = _prevRow ? (Number(_prevRow.progress) || 0) : -1;
    if (status !== _prevStatus || (status === 'downloading' && progress >= _prevPct + 25)) {
        mdLogEvent('row_' + status, 'url=' + url + (progress ? ' p=' + progress : '') + (error ? ' err=' + error : '') + (downloadId != null ? ' id=' + downloadId : ''));
    }
    sendToProgressTab({
        cmd: 'updateDownloadStatus',
        url: url, status: status, progress: progress,
        error: error, downloadId: downloadId,
        referer: task ? task.referer : null,
        filename: task ? task.filename : null,
        fileSize: task ? task.fileSize : null,
        // FIX-3: live rows carry the telemetry too (renderTable ignores it,
        // formatLog shows it in the Save Log).
        candidateCount: task && task._candidateCount != null ? task._candidateCount : null,
        pickReason: task ? (task._pickReason || null) : null,
        superseded: !!(task && task._superseded)
    });
    downloadProgress[url] = { url, status, progress, error, downloadId, task, timestamp: Date.now(), superseded: !!(task && task._superseded) };

    // Audit N-24: same explicit null-check as handleGetDownloadStatus.
    const maxRecords = cachedPrefs.da?.maxProgressRecords != null ? cachedPrefs.da.maxProgressRecords : 100;
    mdEvictOldestRows(downloadProgress, maxRecords);
    // FIX-7: every row transition is a persisted state change (debounced).
    mdSchedulePersist();
}

// --- Offscreen fetch tier (Chrome only, 2026-09-11) ---
// A Referer-gated CDN (i.pximg.net) cannot be downloaded by the browser in
// Chrome: the DNR session rule that lifts the gate matches the extension's
// fetch (HEAD/200 in every filter request of the live logs) but NOT
// chrome.downloads.download (42 SERVER_FORBIDDEN, unchanged across
// v2026.8.20.7/.8/.9 — STATUS note in md-dnr.js), and the downloads API cannot
// be handed a Referer header here (`headers` is restricted to the XHR-allowed
// set, where Referer is forbidden; MDN documents the Firefox-70+-only
// exception the FF tree uses). The page-context fetch cannot substitute
// either: the credentialed CORS request to such a CDN dies with "Failed to
// fetch" (live log 2026-09-10T16-46-13, credentialed and cookieless).
// What is left is an EXTENSION-ORIGIN document (offscreen/*): not
// CORS-restricted, matched by the same DNR rule as the SW fetch, and able to
// URL.createObjectURL — which the MV3 SW cannot. It fetches the bytes and
// returns just the blob URL string (extension messaging is JSON, so bytes
// could never cross it); the SW downloads that URL, and the second step
// touches no network at all.
const MD_OFFSCREEN_DOC = 'offscreen/offscreen.html';
var mdOffscreenSetup = null;

function mdOffscreenSupported() {
    return platform !== 'firefox'
        && typeof chrome !== 'undefined'
        && !!(chrome.offscreen && chrome.offscreen.createDocument);
}

// Idempotent document creation. The cached promise is dropped on failure so a
// transient error cannot disable the tier for the rest of the session.
function mdOffscreenEnsure() {
    if (mdOffscreenSetup) return mdOffscreenSetup;
    mdOffscreenSetup = (async function () {
        try {
            // Chrome 116+ can answer "is it already open?" exactly; older
            // versions fall through to createDocument, whose duplicate-document
            // error is handled below.
            if (chrome.runtime.getContexts) {
                const ctxs = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
                if (ctxs && ctxs.length > 0) return true;
            }
        } catch (_) { /* older Chrome */ }
        try {
            await chrome.offscreen.createDocument({
                url: MD_OFFSCREEN_DOC,
                reasons: ['BLOBS'],
                justification: 'Fetch Referer-gated media in an extension-origin document - '
                    + 'Chrome cannot attach the Referer that chrome.downloads needs.'
            });
            return true;
        } catch (e) {
            const msg = (e && e.message) ? e.message : '';
            // "Only a single offscreen document may be created" = already open.
            if (/single offscreen|already exists/i.test(msg)) return true;
            console.warn(manifest.name + ': offscreen document unavailable', e);
            return false;
        }
    })().then(function (ok) {
        if (!ok) mdOffscreenSetup = null;
        return ok;
    });
    return mdOffscreenSetup;
}

// The offscreen listener registers while the document loads, so the first
// delivery can race createDocument's resolution — retry it a couple of times.
//
// 2026-09-21 — the intermittent "single save works, then fails with 'Failed to
// fetch' on the same page and the same picture". Two failure shapes, and the old
// code only handled one of them:
//   1) NO receiver  -> sendMessage REJECTS ("Could not establish connection").
//      Happens while the document is still loading, and — the frequent case —
//      after it CLOSED ITSELF: offscreen/offscreen.js self-closes after 30 s of
//      idle, and this worker's cached mdOffscreenSetup stays resolved across
//      that (a worker easily outlives 30 s). The throw dropped the cache, so the
//      NEXT save recreated the document and worked: successes and failures
//      alternated by construction.
//   2) a receiver that does NOT answer -> sendMessage RESOLVES WITH undefined.
//      That is what an OPEN PROGRESS TAB causes: it registers
//      chrome.runtime.onMessage (download-progress.js) and ignores commands it
//      does not know, so with the tab open (the default setting!) a message the
//      closed offscreen document never received came back as a silent
//      `undefined`. The old code read that as "the tier refused" and fell back
//      to the page-context fetch, which a Referer-gated CDN can never satisfy
//      — the alert the user saw. No exception was thrown, so nothing was even
//      retried.
// A delivery now counts only when an ANSWER arrived; otherwise the cached setup
// is dropped, the document is (re)created, and the message is retried on a
// small growing ladder (150/300/600 ms — bounded, and only ever paid when the
// document really is gone).
//
// `revive === false` is for fire-and-forget messages (the object-URL revoke):
// recreating a document just to tell it about a URL that died with it would be
// pure waste.
var MD_OFFSCREEN_SEND_MS = [150, 300, 600];

function mdOffscreenSend(msg, step, revive) {
    return chrome.runtime.sendMessage(msg).then(function (res) {
        if (res === undefined || res === null) {
            throw new Error('no answer from the offscreen document');
        }
        return res;
    }).catch(function (e) {
        if (revive === false || step >= MD_OFFSCREEN_SEND_MS.length) throw e;
        // The cached promise says nothing about whether the document is still
        // alive (see 1 above): throw it away and build one, then try again.
        mdOffscreenSetup = null;
        return mdOffscreenEnsure().then(function (ok) {
            if (!ok) throw e;
            return new Promise(function (resolve) { setTimeout(resolve, MD_OFFSCREEN_SEND_MS[step]); });
        }).then(function () { return mdOffscreenSend(msg, step + 1); });
    });
}

// FIX-9 (2026-09-12): the tier must never be able to hold a download slot
// hostage. chrome.runtime.sendMessage settles only when the offscreen document
// ANSWERS — a document torn down mid-fetch, or one whose reply is lost, leaves
// the promise pending forever, and the caller (mdTryOffscreenDownload) holds one
// of the maxConcurrentDownloads slots across that call. Three such hangs pin
// activeDownloads at the cap and every remaining row sits at 'pending' with no
// error anywhere (the shape of the 2026-09-12 rule34 run: 3 rows 'Downloading'
// on 0%, 47 rows pending forever). The ceiling is deliberately generous: the
// document's own stall watchdog re-arms on every chunk, so a slow-but-alive read
// of a 32 MiB file must not be cut short — only a document that never answers is.
const MD_OFFSCREEN_ANSWER_MS = 180 * 1000;

function mdOffscreenFetchBounded(msg) {
    const send = mdOffscreenSend(msg, 0);
    return new Promise(function (resolve, reject) {
        let settled = false;
        const timer = setTimeout(function () {
            if (settled) return;
            settled = true;
            // The document may still answer later with a fresh object URL; that
            // URL would live until the document closes, so revoke it when it does.
            send.then(function (late) {
                if (late && late.objectUrl) mdOffscreenRevokeObjectUrl(late.objectUrl);
            }).catch(function () {});
            reject(new Error('offscreen timeout after ' + MD_OFFSCREEN_ANSWER_MS + 'ms'));
        }, MD_OFFSCREEN_ANSWER_MS);
        send.then(function (res) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(res);
        }).catch(function (e) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(e);
        });
    });
}

// Fire-and-forget: the document may already have self-closed, and a leaked
// blob URL dies with the document anyway.
function mdOffscreenRevokeObjectUrl(objectUrl) {
    if (!objectUrl) return;
    mdOffscreenSend({ cmd: 'mdOffscreenRevoke', objectUrl: objectUrl }, 0, false)
        .catch(function () { /* document gone */ });
}

// Hand one task to the tier. Resolves true when the item now lives in
// downloadQueue as an object-URL download (the caller must NOT advance its
// candidate chain), false when the caller should run its normal fallback.
// Never rejects: the caller holds a download slot across this call.
async function mdTryOffscreenDownload(task) {
    try {
        if (!task || !mdOffscreenSupported()) return false;
        if (task._offscreenTried) return false;
        if (task._blob || task._objectUrl) return false; // already materialized
        if (!scanInProgress || userCanceled) return false;
        if (task._session !== sessionId) return false;
        if (downloadProgress[task.url]?.status === 'canceled') return true;
        // Fail fast unless the host is registry-covered AND its rule is live:
        // without the Referer substitution the fetch would 403 like everything
        // else (the 2026-09-11 FF log proves the gate is absolute otherwise).
        if (!mdDnrRuleActiveFor(task.url, task.referer)) return false;
        task._offscreenTried = true; // set BEFORE the attempt: no retry loops
        const offscreenStart = Date.now();
        mdLogEvent('offscreen_start', 'url=' + task.url + ' order=' + task._order);
        updateDownloadProgress(task.url, 'pending', 0, 'Retrying via offscreen fetch', null, task);

        // Every failed tier attempt must leave a trace in _attempts: the
        // caller's advanceToNextCandidate immediately overwrites this row with
        // the interrupt reason, so without the entry the real cause is invisible
        // in the Save Log. Live example (2026-09-11T19-59-41): a 12.10 MB pixiv
        // original tripped the tier's size cap, fell back to the 675 KB
        // master1200, and the row only said "interrupted: SERVER_FORBIDDEN".
        const miss = function (text, status) {
            task._attempts = recordCandidateAttempt(
                Object.assign({}, task, {
                    filterMethod: 'OFFSCREEN',
                    httpStatus: Number(status) || task.httpStatus || 0
                }), text);
            mdLogEvent('offscreen_fail', 'url=' + task.url + ' ms=' + (Date.now() - offscreenStart) + ' err=' + text);
            updateDownloadProgress(task.url, 'failed', 0, text, null, task);
            return false;
        };

        const ok = await mdOffscreenEnsure();
        if (!ok) return miss('Offscreen document unavailable');
        let res;
        try {
            res = await mdOffscreenFetchBounded({ cmd: 'mdOffscreenFetch', url: task.url, referer: task.referer || '' });
        } catch (e) {
            mdOffscreenSetup = null; // it may have self-closed — recreate next time
            return miss('Offscreen fetch failed: ' + ((e && e.message) || e));
        }
        if (!res || !res.ok || !res.objectUrl) {
            // tooLarge is a policy refusal (the document's buffer cap), not a
            // network error — name it so the fallback to a smaller derivative
            // is explainable rather than mysterious.
            const text = (res && res.tooLarge)
                ? 'Offscreen fetch skipped: ' + (res.error || 'over the tier size cap')
                : 'Offscreen fetch failed: ' + ((res && res.error) || 'no object URL');
            return miss(text, res && res.status);
        }
        if (!scanInProgress || userCanceled || task._session !== sessionId
            || downloadProgress[task.url]?.status === 'canceled') {
            mdOffscreenRevokeObjectUrl(res.objectUrl);
            return true;
        }

        // Same size/type policy as the page-fetch path (handleRefererDownloadReady)
        // — the offscreen tier must not be a way around the user's settings.
        const da = cachedPrefs.da || {};
        const excludedExtensions = getExcludedExtensions(da);
        const size = Number(res.size) || 0;
        const type = res.contentType || '';
        const dropIt = function (reason) {
            mdOffscreenRevokeObjectUrl(res.objectUrl);
            updateDownloadProgress(task.url, 'skipped', 0, reason, null, task);
            downloadStats.skipped++;
            return true;
        };
        if (isExcludedType(task.url, type, excludedExtensions)) return dropIt('Excluded type');
        const minImageSize = (da.minImageSize != null ? da.minImageSize : 45) * 1024;
        const minVideoSize = (da.minVideoSize != null ? da.minVideoSize : 2) * 1024 * 1024;
        if (type.startsWith('image/') && minImageSize > 0 && size < minImageSize) return dropIt('Too small');
        if (type.startsWith('video/') && minVideoSize > 0 && size < minVideoSize) return dropIt('Too small');

        // A NEW task object: the caller still releases the failed download's
        // slot on the OLD object, and sharing it would set _slotReleased here —
        // this download's slot would then never be returned (same contract as
        // advanceToNextCandidate). The URL stays the ORIGINAL CDN url so the
        // filename derivation in processDownloadQueue keeps working; only the
        // download target is swapped for the object URL.
        mdLogEvent('offscreen_ok', 'url=' + task.url + ' ms=' + (Date.now() - offscreenStart) + ' type=' + type + ' size=' + size);
        const newTask = {
            url: task.url,
            referer: task.referer || '',
            isPrivate: task.isPrivate === true,
            source: task.source || 'group',
            isHd: !!task.isHd,
            elementInfo: task.elementInfo || null,
            contentType: type,
            fileSize: size,
            httpStatus: 200,
            filterMethod: 'OFFSCREEN',
            _objectUrl: res.objectUrl,
            _objectUrlScope: 'offscreen',
            _order: task._order,
            _session: task._session,
            _candidates: Array.isArray(task._candidates) ? task._candidates : [],
            _attempts: recordCandidateAttempt(task, 'browser download refused -> offscreen fetch'),
            _candidateCount: task._candidateCount != null ? task._candidateCount : null,
            _pickReason: task._pickReason || null,
            _offscreenTried: true
        };
        mdInsertDownload(newTask);
        processDownloadQueue();
        return true;
    } catch (e) {
        console.warn(manifest.name + ': offscreen tier error', e);
        return false;
    }
}

// SAVE-1 (2026-09-21, plan §D2 of Docs/PLAN_96_FOLLOWUP_2026-09-13.md) — the
// SINGLE save (hover toolbar / hotkey) on a Referer-gated CDN, which the mass
// path never had to solve twice: its candidate chain already owns an offscreen
// tier, while the single save fell through to the page-context fetch that a
// cross-origin i.pximg.net response can never satisfy (no CORS headers), so the
// user got an alert reading "Download failed: Failed to fetch" and no file.
//
// Same mechanism, deliberately OUTSIDE the mass-download session: no progress
// row, no downloadStats, no size/type policy (the user asked for THIS file —
// exactly what upstream's save does), no session/slot bookkeeping. The bytes are
// fetched by the extension-origin offscreen document (no CORS, and the same DNR
// rule sets the Referer) and handed to chrome.downloads as its object URL.
//
// Called by background/service.js from the downloads.onChanged interrupt, i.e.
// only for a download that Chrome itself refused — and only after the first
// failure, so a host where the plain download works never enters here.
// Resolves true when the item was handed to a new download (the caller then just
// cleans up the interrupted entry), false when the caller must run its existing
// page-context fallback. Never rejects.
//
// Trade-off accepted: the fetch shares MD_OFFSCREEN_ANSWER_MS, so a STALLED
// transfer lets the old path's alert arrive minutes later instead of instantly.
// A shorter ceiling for the save path would cut real 30 MiB originals on a slow
// line — and those are exactly the files a user saves by hand.
async function mdSaveViaOffscreen(msg) {
    try {
        if (!msg || typeof msg.url !== 'string' || !msg.url) return false;
        if (!mdOffscreenSupported()) return false;               // Chrome only
        if (msg._offscreenDone) return false;                    // one shot per item
        if (!mdDnrRequestFor(msg.url, msg.referer)) return false; // registry hosts only
        // The ensure inside case "download" is fire-and-forget; by the time Chrome
        // reports the interrupt the rule is normally live, and a still-missing one
        // is installed here before the verdict (idempotent, overwrites its slot).
        try { await mdDnrEnsureForTask(msg); } catch (_) { /* best-effort, as there */ }
        if (!mdDnrRuleActiveFor(msg.url, msg.referer)) return false;
        if (!(await mdOffscreenEnsure())) return false;
        msg._offscreenDone = true; // set BEFORE the attempt: no retry loops
        let res;
        try {
            res = await mdOffscreenFetchBounded({ cmd: 'mdOffscreenFetch', url: msg.url, referer: msg.referer || '' });
        } catch (e) {
            mdOffscreenSetup = null; // it may have self-closed — recreate next time
            console.warn(manifest.name + ': single-save offscreen fetch failed', e);
            return false;
        }
        if (!res || !res.ok || !res.objectUrl) {
            console.warn(manifest.name + ': single-save offscreen fetch refused: '
                + ((res && res.error) || 'no object URL'));
            return false;
        }
        // The name must come from the ORIGINAL CDN url: download() can derive
        // nothing from a blob: URL, and the page-fetch path (which sets urlName
        // in the content script) is exactly what we are replacing.
        if (!msg.urlName) {
            try {
                const pathname = new URL(msg.url).pathname;
                msg.urlName = pathname.substring(pathname.lastIndexOf('/') + 1) || undefined;
            } catch (_) { /* no name: Chrome names the file from the blob */ }
        }
        // The payload goes in its own field, NOT in _objectUrl: download() stores
        // _objectUrl itself for the revoke routing, and a later page-fetch fallback
        // re-enters download() with the SAME msg object — a payload left behind
        // there would be downloaded again instead of the page's fresh blob.
        msg._offscreenObjectUrl = res.objectUrl;
        msg._objectUrlScope = 'offscreen';
        // A real download again: download() must register it, so an interrupt of
        // THIS one resumes the ordinary handler (which then sees _offscreenDone
        // and falls back to the page instead of fetching twice).
        msg.alterDownload = false;
        download(msg, { id: msg.tabId }, msg.sendResponse);
        return true;
    } catch (e) {
        console.warn(manifest.name + ': single-save offscreen tier error', e);
        return false;
    }
}

// Stage 5: the filter phase hit a hard 403/404 (host wants a real
// browser context) — retry through the page: the content script fetches with
// auto cookies/Referer and returns a blob, which we download from an object
// URL (Chrome: objectUrl created in content; Firefox: Blob materialized here).
function triggerRefererDownload(task) {
    if (!task || task._session !== sessionId || !scanInProgress || userCanceled) return Promise.resolve();
    mdLogEvent('referer_start', 'url=' + task.url + ' order=' + task._order + ' status=' + (task.httpStatus || 0));
    if (!downloadInitiatorTabId) {
        updateDownloadProgress(task.url, 'failed', 0, 'Referer retry unavailable (no initiator tab)', null, task);
        return Promise.resolve();
    }
    // Offscreen tier (Chrome): the page-context fetch below is guaranteed to
    // die with CORS on a Referer-gated CDN (live log 2026-09-10T16-46-13:
    // "Failed to fetch" for i.pximg.net, credentialed and cookieless), so the
    // extension-origin document is tried first whenever the host's DNR rule is
    // live. Checked BEFORE the pinned-'browser' branch on purpose: a pinned
    // host would otherwise be pushed straight into the download path that
    // cannot carry the Referer.
    if (mdOffscreenSupported() && mdDnrRuleActiveFor(task.url, task.referer)) {
        return mdTryOffscreenDownload(task).then(function (handled) {
            if (handled) return;
            // We are in the FILTER phase here, so the failure fallback is the
            // filter contract (Stage 5d/5f): the next candidate goes back
            // through HEAD/GET validation instead of straight to the browser
            // download path — with the rule live it validates clean and only
            // the download phase can 403.
            if (!requeueNextCandidateForFilter(task)) {
                // Do not overwrite the specific reason the tier recorded
                // (HTTP status, "too large", document unavailable).
                const entry = downloadProgress[task.url];
                updateDownloadProgress(task.url, 'failed', 0,
                    (entry && entry.error) ? entry.error : 'Offscreen fetch failed', null, task);
            }
        });
    }
    // P-1: a host pinned 'browser' this session (both probe modes died
    // transport-wise) skips the doomed content fetch entirely and goes
    // straight to chrome.downloads — no CORS applies there. Task shape
    // mirrors the failed-handler's browser fallback (attempt chain and
    // selection telemetry carry over).
    let host = '';
    try { host = new URL(task.url).host; } catch (e) { host = ''; }
    if (host && refererHostModes[host] === 'browser') {
        mdLogEvent('referer_pinned', 'url=' + task.url + ' host=' + host);
        // Fix B (2026-09-09 live test): a 404 that reached this branch is a
        // filter-phase verdict — the cookieless SW fetch actually REACHED the
        // server (404 is its answer, not a CORS guess), so the browser
        // download is guaranteed garbage: it dies as SERVER_FAILED and
        // leaves an .htm stub in Chrome's history (19 of them in the live
        // test, rows [007]/[017]/[020]). Skip chrome.downloads entirely —
        // advance to the next candidate, or fail the row. 403 still gets
        // the browser attempt: the cookie gate is real and the browser
        // carries the cookies.
        if (task.httpStatus === 404) {
            if (!advanceToNextCandidate(task, 'dead link (404, pinned host)')) {
                updateDownloadProgress(task.url, 'failed', 0, mdItemFailedText(task, 'Dead link (404, pinned host)'), null, task);
            }
            return Promise.resolve();
        }
        const pinnedTask = {
            url: task.url,
            referer: task.referer || '',
            isPrivate: task.isPrivate === true,
            source: task.source || 'element',
            isHd: !!task.isHd,
            elementInfo: task.elementInfo || null,
            contentType: '',
            fileSize: 0,
            filterMethod: 'BROWSER',
            httpStatus: task.httpStatus || 0,
            _order: task._order,
            _candidates: Array.isArray(task._candidates) ? task._candidates : [],
            _attempts: recordCandidateAttempt(task, 'referer skipped: host pinned to browser download'),
            _candidateCount: task._candidateCount != null ? task._candidateCount : null,
            _pickReason: task._pickReason || null
        };
        pinnedTask._session = sessionId;
        updateDownloadProgress(task.url, 'pending', 0, 'Host pinned to browser download', null, pinnedTask);
        mdInsertDownload(pinnedTask);
        processDownloadQueue();
        return Promise.resolve();
    }
    // P-1: 'omit' learned this session → cookieless probe (ACAO:'*' hosts
    // reject credentialed fetches before the request even leaves the page).
    const mode = host && refererHostModes[host] === 'omit' ? 'omit' : 'include';
    mdLogEvent('referer_page', 'url=' + task.url + ' mode=' + mode);
    updateDownloadProgress(task.url, 'pending', 0,
        mode === 'omit' ? 'Retrying via page context (no cookies)' : 'Retrying via page context', null, task);
    const retryUrl = task.url;
    const startedSession = sessionId;
    // Guard against two concurrent referer-retries of the same URL: the Set
    // does not grow on a second add(), but the unbounded counter would tick
    // up, causing a permanent slot leak (the second ready/ready lookup finds
    // the set empty and skips the decrement).
    if (!refererRetryUrls.has(retryUrl)) {
        activeRefererRetries++;
        refererRetryUrls.add(retryUrl);
    }
    // P-1: sequence-stamp this attempt. A re-trigger (include → omit) re-adds
    // the url to the Set and arms a SECOND watchdog; without the seq check
    // the FIRST timeout would steal the newer attempt's slot (the Set still
    // holds the url) and mark the live row 'timed out'. Settling handlers
    // deliberately never touch this map — the next trigger overwrites the seq.
    const seq = (refererAttemptSeqMap[retryUrl] || 0) + 1;
    refererAttemptSeqMap[retryUrl] = seq;
    setTimeout(() => {
        // Review fix #1: decrement ONLY if this retry is still unsettled — a
        // landed ready/failed already returned its slot through
        // refererRetryUrls. The old blanket decrement ate a PARALLEL retry's
        // slot and made checkAllQueuesEmpty fire early.
        if (!refererRetryUrls.has(retryUrl)) return;
        if (refererAttemptSeqMap[retryUrl] !== seq) return; // superseded by a re-trigger
        refererRetryUrls.delete(retryUrl);
        delete refererAttemptSeqMap[retryUrl];
        if (startedSession !== sessionId) return; // reset already zeroed the counter
        activeRefererRetries = Math.max(0, activeRefererRetries - 1);
        const entry = downloadProgress[retryUrl];
        if (entry && entry.status === 'pending') {
            mdLogEvent('referer_timeout', 'url=' + retryUrl + ' ms=30000');
            updateDownloadProgress(retryUrl, 'failed', 0, 'Referer retry timed out', null, entry.task);
        }
    }, 30000);
    mdSendToContent(downloadInitiatorTabId, {
        cmd: 'downloadWithReferer',
        url: task.url,
        referer: task.referer || '',
        isHd: !!task.isHd,
        source: task.source || 'element',
        elementInfo: task.elementInfo || null,
        session: startedSession,
        // P-1: probe mode for the content fetch ('include' = cookies, the
        // pre-P-1 behavior; 'omit' = cookieless — valid with ACAO:'*').
        mode: mode
    }).catch(() => {
        if (!refererRetryUrls.has(retryUrl)) return;
        refererRetryUrls.delete(retryUrl);
        if (startedSession !== sessionId) return;
        activeRefererRetries = Math.max(0, activeRefererRetries - 1);
        mdLogEvent('referer_unavailable', 'url=' + task.url);
        updateDownloadProgress(task.url, 'failed', 0, 'Referer retry unavailable', null, task);
    });
    return Promise.resolve();
}

async function processFilterQueue() {
    if (mdPaused) return;
    let maxConcurrentFilters = Number(cachedPrefs.da?.maxConcurrentFilters) || 5;
    if (!Number.isFinite(maxConcurrentFilters) || maxConcurrentFilters < 1) maxConcurrentFilters = 5;

    while (!mdPaused && activeFilters < maxConcurrentFilters && filterQueue.length > 0) {
        const task = filterQueue.shift();
        if (!task || task._session !== sessionId) continue;
        // Stage 5c: a bare '//host/...' URL breaks fetch() and
        // chrome.downloads.download with "Invalid URL" — normalize first so
        // every progress key / dedup / fetch below sees the absolute form.
        task.url = ensureAbsoluteUrl(task.url);
        if (!task.url) continue;
        // Stage 4a: SW-side dedup by file identity key (cross-path: element and
        // group resolutions can collide). Explicit retries bypass the set — they
        // re-download a previously processed URL on purpose.
        if (task.source !== 'retry') {
            const dupKey = fileKey(task.url);
            // Fix C-2 (2026-09-09 live test): cross-host dedup by content
            // hash — rule34 mirrors the same md5-named file across CDN hosts
            // (live rows [001]+[021] downloaded the same 4.45 MB mp4 twice).
            // mediaHashKey '' (not hash-shaped) never blocks anything.
            const hashKey = mediaHashKey(task.url);
            // MAIN-02/MAIN-06 (2026-10-08): this is the CROSS-ITEM dedup, so it
            // must not fire for a candidate that CONTINUES the same item. The
            // identity key maps .jpeg onto .jpg, so an item that tried
            // '…/<md5>.jpg', lost it, and re-queued its own '…/<md5>.jpeg' twin
            // arrived here and was written off as 'Duplicate (same file)' — the
            // real original dropped because of one wrong guess. Measured live
            // 2026-10-08: 22 such rows and 12 posts left with no file, while a
            // page-side load test proved every one of those originals reachable.
            // Only a task carrying the item's OWN attempt history is exempt; a
            // first-time task has none, so cross-item dedup is unchanged (an
            // exemption based on task.url would have disabled it altogether).
            const ownKeys = new Set();
            const ownHashes = new Set();
            if (Array.isArray(task._attempts)) {
                for (let ai = 0; ai < task._attempts.length; ai++) {
                    const au = task._attempts[ai] && task._attempts[ai].url;
                    if (!au) continue;
                    try {
                        const ak = fileKey(au);
                        if (ak) ownKeys.add(ak);
                        const ah = mediaHashKey(au);
                        if (ah) ownHashes.add(ah);
                    } catch (e) { /* identity is best-effort — never block a candidate on it */ }
                }
            }
            const ownCandidate = ownKeys.has(dupKey) || (!!hashKey && ownHashes.has(hashKey));
            if (!ownCandidate && (globalProcessedUrls.has(dupKey)
                || (hashKey && globalProcessedMediaHashes.has(hashKey)))) {
                downloadStats.skipped++;
                updateDownloadProgress(task.url, 'skipped', 0,
                    globalProcessedUrls.has(dupKey)
                        ? 'Duplicate (same file)'
                        : 'Duplicate (same file on another host)', null, task);
                continue;
            }
            globalProcessedUrls.add(dupKey);
            if (hashKey) globalProcessedMediaHashes.add(hashKey);
        }
        // F-18 (2026-10-22) — ask the written index BEFORE the filter. A restored
        // item whose file this run already wrote would be answered by
        // mdHistoryGuard at the DOWNLOAD stage: the same verdict, but only after a
        // HEAD/GET round-trip that cannot change it. Live run 2026-10-22T19-07-46:
        // 192 tasks re-queued after the third restart, 152 of them answered from
        // Chrome's history — every one re-validated first.
        if (mdIsRestoredTask(task) && await mdAdoptRestoredBeforeFilter(task)) {
            setTimeout(checkAllQueuesEmpty, 100);
            continue;
        }
        // A session reset can land while the index is being asked (the only await
        // before the session tag): the task belongs to the old run — drop it like
        // any other stale continuation instead of retagging it into the new one.
        if (task._session !== sessionId) continue;
        task._session = sessionId;
        activeFilters++;
        updateDownloadProgress(task.url, 'scanning', 0, null, null, task);
        const filterStart = Date.now();
        mdLogEvent('filter_start', 'url=' + task.url + ' order=' + task._order + ' source=' + (task.source || ''));

        // Audit N-01: explicit null-checks instead of `||` so that VALID
        // falsy user settings survive — minImageSize=0 / minVideoSize=0 mean
        // "no size limit" (guards below test > 0) and excludedExtensions=""
        // means "exclude nothing". `||` silently replaced all of these with
        // defaults.
        const da = cachedPrefs.da || {};
        const excludedExtensions = getExcludedExtensions(da);
        const minImageSize = (da.minImageSize != null ? da.minImageSize : 45) * 1024;
        const minVideoSize = (da.minVideoSize != null ? da.minVideoSize : 2) * 1024 * 1024;
        const downloadOnUnknown = da.downloadOnUnknown !== false;

        task._id = task._id || (typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : String(Date.now()) + ':' + Math.random());

        // Fix E (pixiv 403, 2026-09-10): hotlink CDNs (i.pximg.net) gate on
        // Referer; SW fetch cannot set it (forbidden header). Ensure the
        // DNR session rule BEFORE the first validation request so the HEAD
        // below passes the gate on the first try instead of burning a 403
        // round-trip. Registry-scoped; a no-op for every other host.
        //
        // BT-04: nothing may throw between the activeFilters++ above and the
        // try/finally below, or the slot leaks forever and the session never
        // drains. DNR is best-effort (md-dnr.js) — but keep `await` on the raw
        // promise: mdSwallow() returns undefined, so `await mdSwallow(x)`
        // would NOT wait and the first HEAD would race the rule install.
        try { await mdDnrEnsureForTask(task); } catch (_) { /* best-effort */ }

        const { headMs, getMs } = getFilterTimeouts();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), headMs);
        activeControllers.set(task._id, controller);
        // GEN-4: registered so the next generation can say what was open if
        // this worker is killed rather than stopped (see mdInflightStart).
        const inflightId = mdInflightStart('HEAD', task.url, headMs);

        try {
            // BT-03: Referer is NOT set here — it is a forbidden header name
            // (Fetch spec) and the browser silently drops it. The hotlink gate
            // is lifted by the DNR session rule in md-dnr.js (mdDnrEnsureForTask
            // above); do not remove md-dnr.js as "redundant".
            // D-6 (2026-09-12): without `credentials`, a request from the
            // extension origin to another host is `same-origin` by the Fetch
            // default — cookies are NOT attached, so every host that serves
            // media only to a logged-in session answered 403 to EVERY
            // validation and the whole class of sites (fetlife) could not be
            // filtered at all. The extension already holds host permissions for
            // these URLs and fetches them anyway; this only lets the request
            // carry the cookies that host would see on an ordinary page load.
            let response = await fetch(task.url, {
                method: 'HEAD',
                credentials: 'include',
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            activeControllers.delete(task._id);
            mdInflightEnd(inflightId);
            if (task._session !== sessionId) continue;

            const contentType = response.headers.get('Content-Type') || '';
            const contentLength = parseContentLength(response.headers);
            mdLogEvent('filter_head', 'url=' + task.url + ' status=' + response.status + ' type=' + contentType + ' size=' + (contentLength == null ? '-' : contentLength) + ' ms=' + (Date.now() - filterStart));

            if (!response.ok || contentLength == null || contentType.startsWith('text/html')) {
                task.httpStatus = response.status;
                task.filterMethod = 'HEAD';
                throw new Error('Fallback to GET');
            }

            const size = contentLength;
            task.contentType = contentType;
            task.fileSize = size;
            task.httpStatus = response.status;
            task.filterMethod = 'HEAD';

            if (isExcludedType(task.url, contentType, excludedExtensions)) {
                task.filterTimeMs = Date.now() - filterStart;
                updateDownloadProgress(task.url, 'skipped', 0, 'Excluded type', null, task);
                downloadStats.skipped++;
            } else {
                let passed = true;
                if (contentType.startsWith('image/')) {
                    if (minImageSize > 0 && size < minImageSize) passed = false;
                } else if (contentType.startsWith('video/')) {
                    if (minVideoSize > 0 && size < minVideoSize) passed = false;
                } else if (!downloadOnUnknown) {
                    passed = false;
                }

                if (passed) {
                    task.filterTimeMs = Date.now() - filterStart;
                    if (task._session !== sessionId) continue;
                    if (!scanInProgress) {
                        // Audit N-22: a user cancel is not a size/type skip —
                        // the task is already marked 'canceled'.
                        updateDownloadProgress(task.url, 'canceled', 0, 'Canceled', null, task);
                        continue;
                    }
                    mdLogEvent('filter_pass', 'url=' + task.url + ' via=HEAD type=' + contentType + ' size=' + size + ' ms=' + (Date.now() - filterStart));
                    mdInsertDownload(task);
                    processDownloadQueue();
                } else {
                    task.filterTimeMs = Date.now() - filterStart;
                    updateDownloadProgress(task.url, 'skipped', 0, 'Too small', null, task);
                    downloadStats.skipped++;
                }
            }
        } catch (error) {
            clearTimeout(timeoutId);
            activeControllers.delete(task._id);
            mdInflightEnd(inflightId);
            mdLogEvent('filter_head_fail', 'url=' + task.url + ' ms=' + (Date.now() - filterStart) + ' err=' + (error && error.message || error));
            if (task._session !== sessionId) continue;
            if (!scanInProgress) continue;

            try {
                const innerController = new AbortController();
                const innerTimeoutId = setTimeout(() => innerController.abort(), getMs);
                activeControllers.set(task._id, innerController);
                const innerInflightId = mdInflightStart('GET', task.url, getMs);
                let response;
                try {
                    // Fix E: rule ensured at task pickup (HEAD path above);
                    // re-ensure cheaply in case it was swept mid-session.
                    // Fix E-3: wrapped for the same reason as the HEAD call —
                    // mdDnrEnsureRule swallows its own failures, but DNR is
                    // best-effort and must never turn into a task-killing
                    // "Filter error" for the item (the 2026-09-11 FF pixiv
                    // log: 42 items died exactly here).
                    try { await mdDnrEnsureForTask(task); } catch (_) { /* best-effort */ }
                    // BT-03: see the HEAD fetch above — no Referer header here
                    // (silently dropped); the DNR rule does the work.
                    // D-6: same credentialed request as the HEAD above.
                    response = await fetch(task.url, {
                        credentials: 'include',
                        signal: innerController.signal
                    });
                } finally {
                    clearTimeout(innerTimeoutId);
                    activeControllers.delete(task._id);
                    mdInflightEnd(innerInflightId);
                }
                if (!scanInProgress) continue;
                if (task._session !== sessionId) continue;
                mdLogEvent('filter_get', 'url=' + task.url + ' status=' + response.status + ' type=' + (response.headers.get('Content-Type') || '') + ' ms=' + (Date.now() - filterStart));
                if (!response.ok) {
                    // PERF-2: an error page is never read — release its body.
                    try { if (response.body) response.body.cancel().catch(() => {}); } catch (_) { /* best-effort */ }
                    task.httpStatus = response.status;
                    task.filterMethod = 'GET';
                    // Stage 5: 403/404 usually means the host wants cookies /
                    // a real browser Referer — retry via the page context.
                    if (response.status === 403 || response.status === 404) {
                        await triggerRefererDownload(task);
                        return;
                    }
                    throw new Error(`HTTP error! status: ${response.status}`);
                }

                const contentType = response.headers.get('Content-Type') || '';
                if (contentType.startsWith('text/html')) {
                    // PERF-2: the HTML page is only identified, never read.
                    try { if (response.body) response.body.cancel().catch(() => {}); } catch (_) { /* best-effort */ }
                    task.filterTimeMs = Date.now() - filterStart;
                    task.httpStatus = response.status;
                    task.filterMethod = 'GET';
                    task.contentType = contentType;
                    // Stage 5f: the URL answered with an HTML page (login wall,
                    // e.g. e-hentai '/fullimg/...' originals) — try the group's
                    // next candidate through the filter before failing.
                    // 2026-09-12: requeueNextCandidateForFilter marks the rejected
                    // candidate itself as superseded; the row is written ONCE, and
                    // only when no candidate is left (the item's verdict).
                    if (!requeueNextCandidateForFilter(task)) {
                        updateDownloadProgress(task.url, 'failed', 0, mdItemFailedText(task, 'Server returned HTML page'), null, task);
                    }
                } else {
                    const capped = await readBodyCapped(response, MAX_FALLBACK_SIZE);
                    if (task._session !== sessionId) continue;
                    if (capped.error) {
                        task.filterTimeMs = Date.now() - filterStart;
                        task.httpStatus = response.status;
                        task.filterMethod = 'GET';
                        task.contentType = contentType;
                        if (!requeueNextCandidateForFilter(task)) {
                            updateDownloadProgress(task.url, 'failed', 0, mdItemFailedText(task, capped.error), null, task);
                        }
                    } else {
                        // capped.tooLarge: the GET-fallback body hit the 10 MiB cap.
                        // The body was only buffered to MEASURE the file — the
                        // response headers already proved the media type, so a big
                        // file is NOT a failure (it used to be dropped as 'Too large
                        // for fallback' here while the same URL downloaded fine in the
                        // browser, e.g. ArtUntamed '.../full' jpegs > 10 MiB). The real
                        // transfer (chrome.downloads) streams, so enqueue it: no
                        // unbounded SW memory, and size = declared Content-Length
                        // when the server sent one, else unknown ('-' in log/size).
                        const blob = capped.blob || null;
                        const type = blob ? (blob.type || contentType) : contentType;
                        const size = blob ? blob.size : (capped.declared != null ? capped.declared : 0);
                        task.contentType = type;
                        task.fileSize = blob ? blob.size : (capped.declared != null ? capped.declared : null);
                        task.httpStatus = response.status;
                        task.filterMethod = 'GET';

                        if (isExcludedType(task.url, type, excludedExtensions)) {
                            task.filterTimeMs = Date.now() - filterStart;
                            updateDownloadProgress(task.url, 'skipped', 0, 'Excluded type', null, task);
                            downloadStats.skipped++;
                        } else {
                            let passed = true;
                            if (type.startsWith('image/')) {
                                if (size > 0 && minImageSize > 0 && size < minImageSize) passed = false;
                            } else if (type.startsWith('video/')) {
                                if (size > 0 && minVideoSize > 0 && size < minVideoSize) passed = false;
                            } else if (!downloadOnUnknown) {
                                passed = false;
                            }

                            if (passed) {
                                task.filterTimeMs = Date.now() - filterStart;
                                if (task._session !== sessionId) continue;
                                if (!scanInProgress) {
                                    // Audit N-22: see HEAD path — canceled is
                                    // not a skip.
                                    updateDownloadProgress(task.url, 'canceled', 0, 'Canceled', null, task);
                                } else {
                                    mdLogEvent('filter_pass', 'url=' + task.url + ' via=GET type=' + type + ' size=' + size + ' ms=' + (Date.now() - filterStart));
                                    mdInsertDownload(task);
                                    processDownloadQueue();
                                }
                            } else {
                                task.filterTimeMs = Date.now() - filterStart;
                                updateDownloadProgress(task.url, 'skipped', 0, 'Too small', null, task);
                                downloadStats.skipped++;
                            }
                        }
                    }
                }
            } catch (getError) {
                if (task._session !== sessionId) continue;
                mdLogEvent('filter_fail', 'url=' + task.url + ' ms=' + (Date.now() - filterStart) + ' err=' + (getError && getError.message || getError));
                if (!scanInProgress) {
                    updateDownloadProgress(task.url, 'canceled', 0, 'Canceled by user', null, task);
                    return;
                }
                if (getError.name === 'AbortError') {
                    mdLogEvent('filter_timeout', 'url=' + task.url + ' ms=' + (Date.now() - filterStart));
                    task.filterTimeMs = Date.now() - filterStart;
                    task.filterMethod = 'GET';
                    if (!requeueNextCandidateForFilter(task)) {
                        updateDownloadProgress(task.url, 'failed', 0, mdItemFailedText(task, 'Filter timeout'), null, task);
                    }
                    return;
                }
                task.filterTimeMs = Date.now() - filterStart;
                task.filterMethod = 'GET';
                if (!requeueNextCandidateForFilter(task)) {
                    updateDownloadProgress(task.url, 'failed', 0, mdItemFailedText(task, 'Filter error: ' + getError.message), null, task);
                }
            }
        } finally {
            activeFilters--;
            processFilterQueue();
            setTimeout(checkAllQueuesEmpty, 100);
        }
    }
}

// --- Gradient download watchdog ---------------------------------------------
// The hard WATCHDOG_MS timeout inside processDownloadQueue (5 min) is a
// last-resort net. A download that receives NOTHING (hotlink-blocked CDN
// holding the connection open, rate limiter stalling the stream) used to keep
// one of only `maxConcurrentDownloads` slots busy for the full 5 minutes, so
// the queue stalled in five-minute waves — the 2026-09-12 rule34 dump showed
// rows frozen at "Downloading 0%" with the whole rest of the queue pending.
// STALL_MS fires only when chrome.downloads.onChanged never reported anything
// for that download; every delta re-arms it (see the onChanged head), so a
// slow-but-alive transfer — including streams without Content-Length, which
// only ever report bytesReceived deltas — is never cut short.
const STALL_MS = 60 * 1000;

function armStallWatchdog(task, downloadId) {
    if (task._stallTimer) clearTimeout(task._stallTimer);
    task._stallTimer = setTimeout(function () {
        task._stallTimer = null;
        mdLogEvent('download_stalled', 'url=' + task.url + ' id=' + downloadId + ' ms=' + (Date.now() - (task._logStart || Date.now())));
        updateDownloadProgress(task.url, 'failed', 0, 'No data from server (stalled)', downloadId, task);
        chrome.downloads.cancel(downloadId, function () {
            if (chrome.runtime.lastError) { /* already finished */ }
        });
        mdSwallow(chrome.downloads.erase({ id: downloadId }));
        // Slot released LAST: releaseDownloadSlot drops the downloadIdToTask
        // entry first, so the USER_CANCELED interrupt produced by this cancel
        // finds no task and cannot run a second verdict (advance / offscreen)
        // on a row that is already terminal.
        releaseDownloadSlot(task);
    }, STALL_MS);
    return task._stallTimer;
}

// A transfer that keeps reporting bytes but at a trickle rate never trips the
// stall timer and would hold one of the few download slots forever. This hard
// net is re-armed on every delta (so a large but live file survives) up to a
// total ceiling per attempt; the 60 s stall still handles silence.
const HARD_MS = 5 * 60 * 1000;
const HARD_TOTAL_MS = 30 * 60 * 1000;
function mdHardTimeout(task, downloadId) {
    if (task._hardFailed) return;
    task._hardFailed = true;
    chrome.downloads.search({ id: downloadId }, function (results) {
        if (chrome.runtime.lastError) { /* fall through: treat as in-flight */ }
        if (results && results[0] && results[0].state === 'complete') {
            releaseDownloadSlot(task);
            return;
        }
        chrome.downloads.cancel(downloadId, function () {
            if (chrome.runtime.lastError) { /* already finished/erased */ }
        });
        mdLogEvent('download_timeout', 'url=' + task.url + ' id=' + downloadId + ' ms=' + (Date.now() - (task._logStart || Date.now())));
        updateDownloadProgress(task.url, 'failed', 0, 'Download timed out', downloadId, task);
        releaseDownloadSlot(task);
    });
}
function armHardWatchdog(task, downloadId) {
    if (!task._hardStartedAt) task._hardStartedAt = Date.now();
    const left = HARD_TOTAL_MS - (Date.now() - task._hardStartedAt);
    if (left <= 0) { mdHardTimeout(task, downloadId); return; }
    if (task._watchdog) clearTimeout(task._watchdog);
    task._watchdog = setTimeout(function () {
        task._watchdog = null;
        mdHardTimeout(task, downloadId);
    }, Math.min(HARD_MS, left));
}

// 2026-09-21 — the ' (1)' duplicate, measured live.
//
// A run left b8e371b4130c1c24212b8ddd2f274af3.png (1061104 bytes, 20:16:03) and
// b8e371b4130c1c24212b8ddd2f274af3 (1).png (same 1061104 bytes, 20:17:10) beside it:
// one URL, two generations, and Chrome's own uniquifier naming the second copy. The
// dying generation HAD saved the file — but its completion was never written down
// (the snapshot is debounced, and the worker was killed inside that window, so the
// row came back non-terminal and was re-queued), and the dedup keys are released for
// re-queued work on purpose (otherwise processFilterQueue would drop every one of
// them as a duplicate). So the only witness left is Chrome's own history.
//
// The question asked here is about the DISK, not about our bookkeeping: is there a
// COMPLETE download item for this exact URL, with the file still present? If yes, the
// item is done — adopt it as the result instead of downloading a second copy.
// Availability is still respected: a file the user deleted comes back with
// exists === false and IS downloaded again.
//
// Scope: restored tasks only. A fresh scan must stay able to re-download a page the
// user asks for again — that decision was made explicitly and is not revisited here.
//
// FIX-DUP-2 (2026-09-21) — WHY THE QUESTION IS NOW SESSION-WIDE INSTEAD OF PER-URL.
//
// Two live runs a few minutes apart bracket the answer: the 10:34 run had FIVE worker
// generations (four abrupt deaths) and left 36 byte-identical ' (1)' pairs plus 29
// pictures stored twice — the full-size file written by an older generation and the
// sample by the restored one; the 11:10 run had ONE generation, no restart, and left
// 191 files with ZERO duplicates. The duplicates are therefore a RECOVERY phenomenon,
// and the original per-URL query was structurally unable to see them:
//   * the bytes may have been handed to Chrome as a blob: URL (the offscreen tier and
//     the page/referer fetch both do that), and Chrome records the blob: URL — the
//     http URL is nowhere in its history, so search({url}) could never match;
//   * a restored task re-runs its candidate chain from the top, so it can land on a
//     DIFFERENT candidate of the SAME item (the 29 sample/original pairs), whose URL
//     the older generation never wrote either.
// One session-scoped index answers all of it: ask Chrome once for everything started
// in this run, key it by URL AND by the file name Chrome wrote, and match a restored
// task against its own URL, every candidate of its group, and the name it is about to
// write. A fresh scan is untouched: its own idle time is included in the query the
// same way it was in the per-URL one, while a DELETED file (`exists === false`) is
// still downloaded again — availability stays the authority.
var mdWrittenIndex = null;              // { origin, at, byUrl: Map, byName: Map }
var MD_WRITTEN_INDEX_MS = 2000;         // never re-ask Chrome more often than this
var MD_HISTORY_WAIT_MS = 2000;          // wait this long while a same-item download runs
var MD_HISTORY_WAIT_TRIES = 3;          // bounded: a stuck download must not pin the queue

// FIX-DUP-4 (2026-09-21, live 11:38 run): the start of the RUN, and it must never move.
// mdApplySnapshot re-keys sessionStartTime to the recovering worker, and every snapshot
// then stored THAT value, so the bound slid forward by one generation per restart: gen 2
// reported gen 1's start, gen 3 reported gen 2's … and by the sixth generation the history
// window was 30 s wide. Measured on that run: 28 of the 43 byte-identical ' (1)' pairs had
// been written two to four generations BEFORE the window opened, so the index could not
// contain the very files the run was about to write a second time. The origin is carried
// in the snapshot as `runOrigin` and combined as an earliest-start value (mdNextRunOrigin).
var mdRunOrigin = 0;

// FIX-DUP-3 (2026-09-21, same run): "this item came back from a snapshot" has to survive
// the DOWNLOAD-side clones. The filter phase rebuilds the task object whenever the item is
// re-routed — host pinned to browser download (triggerRefererDownload), the offscreen tier
// (mdTryOffscreenDownload), the next candidate (advanceToNextCandidate) — and none of those
// copies carried `_restored`, so the guard below read them as fresh-scan work and started a
// SECOND download for a file the run already had. That is the whole shape of the 11:38
// duplicates: every group was cross-generation, and every one of those rows was
// `pick: breaker-open … host pinned to browser download`, i.e. the cloned path (the rows
// even lost `restored: yes`). Keying the mark by the item's URLs instead of by one object's
// field makes it indestructible.
var mdRestoredKeys = new Set();

// The start of the RUN, not of this worker: mdApplySnapshot re-keys sessionStartTime
// to the recovering worker (the progress tab would otherwise read the recovered rows
// as 'lost' forever), and each snapshot then stored the RE-KEYED value, so the bound slid
// FORWARD one generation per restart — so the earliest start of the run is the only correct
// lower bound for "what has this run already written" (FIX-DUP-4).
function mdSessionOriginMs() {
    if (mdRunOrigin) return mdRunOrigin;
    return (mdRecoveredInfo && mdRecoveredInfo.sessionStart) ? mdRecoveredInfo.sessionStart : sessionStartTime;
}

// Pure (executed by tools/md-unit-smoke.mjs): the run's origin after a recovery, as an
// EARLIEST value. `snap.runOrigin` is what the dead generation carried; `snap.sessionStart`
// is what a snapshot written before that field existed has instead. Neither may move the
// origin forward — a restart must not narrow the window (FIX-DUP-4).
function mdNextRunOrigin(current, snap) {
    const carried = (snap && (Number(snap.runOrigin) || Number(snap.sessionStart))) || 0;
    if (current && carried) return Math.min(current, carried);
    return current || carried || 0;
}

// The item-identity mark (FIX-DUP-3). mdIsRestoredTask is what mdHistoryGuard asks, so a
// task rebuilt downstream (pinned host, offscreen tier, next candidate) is still restored
// work even though the surviving object never carried the field.
function mdRestoredKey(url) {
    try { return fileKey(url) || ''; } catch (e) { return ''; }
}

function mdMarkTaskRestored(task) {
    if (!task) return;
    const urls = [task.url];
    if (Array.isArray(task._candidates)) {
        task._candidates.forEach(function (c) {
            urls.push((c && typeof c === 'object') ? c.url : c);
        });
    }
    urls.forEach(function (u) {
        const k = mdRestoredKey(u);
        if (k) mdRestoredKeys.add(k);
    });
}

function mdIsRestoredTask(task) {
    if (!task) return false;
    if (task._restored === true) return true;
    if (mdRestoredKeys.size === 0) return false;
    if (mdRestoredKeys.has(mdRestoredKey(task.url))) return true;
    // A clone can carry the group's candidates (advanceToNextCandidate does): an item whose
    // restored sibling walked another candidate is still the same item.
    if (Array.isArray(task._candidates)) {
        for (let i = 0; i < task._candidates.length; i++) {
            const c = task._candidates[i];
            const u = (c && typeof c === 'object') ? c.url : c;
            if (u && mdRestoredKeys.has(mdRestoredKey(u))) return true;
        }
    }
    return false;
}

// Lookup key for a media URL: HD '#' prefix stripped, protocol-relative resolved,
// fragment dropped. Scheme/host are normalized by URL; path case is preserved
// (Photo.JPG and photo.jpg are distinct files on most servers).
function mdWrittenUrlKey(url) {
    if (typeof url !== 'string' || !url) return '';
    let u = url.trim().replace(/^#/, '');
    if (u.indexOf('//') === 0) u = 'https:' + u;
    try {
        const parsed = new URL(u);
        parsed.hash = '';
        return parsed.href;
    } catch (e) { return ''; }
}

// The name this task is about to write — and ONLY when that name identifies a file.
// 'full', 'index.php', 'view', 'media'… are shared by every item on such a site (the
// same list processDownloadQueue uses to decide it must derive a distinctive name),
// so they must never be treated as file identity.
function mdTargetName(task) {
    if (!task) return '';
    let name = task.filename;
    if (!name) {
        try { name = deriveFilename(task.url, task.contentType); } catch (e) { name = ''; }
    }
    if (!name) return '';
    name = String(name).toLowerCase();
    if (!/\.[a-z0-9]{1,8}$/i.test(name)) return '';
    // Compare the BASE, not the whole name: 'index.php' and 'full.jpg' are the
    // shapes such a site hands every item ('view.png', 'media.jpg' …), so the stem
    // decides — a regex over the full name would have to guess the extension too
    // (the smoke lock caught exactly that mistake in the first version).
    const stem = name.slice(0, name.lastIndexOf('.'));
    if (/^(?:index|full|view|get|image|photo|media|attachment|page|file)$/.test(stem)) return '';
    return name;
}

function mdWrittenIndexAdd(byUrl, byName, item) {
    if (!item) return;
    const entry = {
        id: item.id,
        state: item.state,
        exists: item.exists !== false,
        name: mdBasename(item.filename),
        url: item.url,
        fileSize: item.fileSize || 0,
        mime: item.mime || ''
    };
    const key = mdWrittenUrlKey(item.url);
    if (key) byUrl.set(key, entry);
    const name = entry.name ? String(entry.name).toLowerCase() : '';
    if (name) byName.set(name, entry);
}

// Which download, if any, already satisfies this item? PURE (no chrome API), so
// tools/md-unit-smoke.mjs executes it against a synthetic index:
//   (a) the task's own URL;
//   (b) ANY candidate of the same group — the chain may have been re-run and picked
//       another resolution of the same media (the 29 sample/original pairs);
//   (c) the file name about to be written — a blob: download carries no http URL at
//       all, and byName is what makes it visible.
function mdFindAlreadyWritten(task, index) {
    if (!task || !index) return null;
    const urls = [task.url];
    if (Array.isArray(task._candidates)) {
        task._candidates.forEach(function (c) {
            const u = (c && typeof c === 'object') ? c.url : c;
            if (typeof u === 'string' && u) urls.push(u);
        });
    }
    for (let i = 0; i < urls.length; i++) {
        const key = mdWrittenUrlKey(urls[i]);
        const byUrl = key ? index.byUrl.get(key) : null;
        // An HTML record is a saved login/error page, not the item: keep looking at
        // the other candidates instead of letting it satisfy the task.
        if (byUrl && !mdHtmlEntry(byUrl)) return byUrl;
    }
    const name = mdTargetName(task);
    if (name && index.byName.has(name)) {
        const byName = index.byName.get(name);
        if (mdHtmlEntry(byName)) return null;
        // Name identity is WEAKER than URL identity: two hosts can serve different
        // files under one human name ('banner.png'), and adopting the wrong one
        // would be worse than the duplicate this check prevents. So the name is
        // accepted only where the URL cannot speak for itself:
        //   * the write came from a blob: URL (the offscreen tier / page fetch) —
        //     Chrome records the blob URL, the http URL is unknowable;
        //   * or the basename is hash-shaped, which IS content identity on the
        //     sites that name files after their digest (rule34 and friends).
        if (mdBlobEntry(byName) || mdHashShapedName(name)) return byName;
    }
    return null;
}

// A download Chrome recorded under a blob: URL — i.e. bytes the mod itself
// materialized (offscreen document or page-context fetch) before handing them over.
function mdBlobEntry(entry) {
    return !!(entry && typeof entry.url === 'string' && entry.url.indexOf('blob:') === 0);
}

// 'abc123…def.png' — a 16+ char hex stem with a real media extension. Same notion
// as mediaHashKey(), which the dedup sets already trust as file identity.
function mdHashShapedName(name) {
    return /^[0-9a-f]{16,}\.[a-z0-9]{1,8}$/.test(String(name || '').toLowerCase());
}

// A download record that is an HTML page, not media: the browser saved a login /
// Cloudflare / error page (Chrome renames it to .htm) and the completion path
// removed the file — but its history record can still be adopted later. It must
// never satisfy an image task (2026-11-30: 69 completed rows vs 65 files on disk,
// the difference being exactly such text/html rows).
function mdHtmlEntry(entry) {
    if (!entry) return false;
    const mime = String(entry.mime || '').toLowerCase();
    const name = String(entry.name || entry.filename || '').toLowerCase();
    return mime.indexOf('text/html') === 0 || mime.indexOf('application/xhtml+xml') === 0
        || /\.html?$/.test(name);
}

// One query per run, cached, and never more often than MD_WRITTEN_INDEX_MS. The
// query is bounded by the RUN's start, so a fresh scan never sees the previous run's
// files — which is what keeps "download this page again" working.
function mdWrittenIndexRefresh(force) {
    if (!force && mdWrittenIndex && (Date.now() - mdWrittenIndex.at) < MD_WRITTEN_INDEX_MS) {
        return Promise.resolve(mdWrittenIndex);
    }
    const origin = mdSessionOriginMs();
    const query = {};
    if (origin) {
        try { query.startedAfter = new Date(origin).toISOString(); } catch (e) { /* no bound */ }
    }
    return new Promise(function (resolve) {
        try {
            chrome.downloads.search(query, function (items) {
                // NF-8: a callback that never reads runtime.lastError makes Chrome log
                // "Unchecked runtime.lastError" every time the query fails.
                if (chrome.runtime.lastError) { /* the empty path below handles it */ }
                const byUrl = new Map(), byName = new Map();
                (Array.isArray(items) ? items : []).forEach(function (i) {
                    mdWrittenIndexAdd(byUrl, byName, i);
                });
                mdWrittenIndex = { origin: origin, at: Date.now(), byUrl: byUrl, byName: byName };
                resolve(mdWrittenIndex);
            });
        } catch (e) {
            resolve(mdWrittenIndex);
        }
    });
}

// Called from every terminal 'complete', so a file written by THIS worker is in the
// index at once — a later restored task must not need another query to see it.
function mdWrittenIndexNote(url, id, filename, fileSize, mime) {
    if (!mdWrittenIndex) return;
    mdWrittenIndexAdd(mdWrittenIndex.byUrl, mdWrittenIndex.byName, {
        id: id, state: 'complete', exists: true, filename: filename, url: url,
        fileSize: fileSize, mime: mime
    });
}

function mdAdoptIfAlreadyDownloaded(task) {
    mdLogEvent('history_check', 'url=' + task.url);
    let retry = false;
    const finish = () => {
        delete task._historyPending;
        processDownloadQueue();
    };
    mdWrittenIndexRefresh(false).then(function (index) {
        // The await can outlive the run it belongs to (stop, or a new scan): never
        // write a row of a session this task is no longer part of. The reset that
        // changed the session already cleared the queue, so there is nothing to resume.
        if (task._session !== sessionId || !scanInProgress || userCanceled) return;
        // Every exit from below resumes the queue. The explicit `retry` flag is
        // deliberate: the adopt path touches the row table, the ledger and the
        // progress tab, and a throw anywhere in it would otherwise leave the task
        // parked with _historyPending=true — invisible to the drain loop, forever —
        // while the retry branch below must stay parked until its timer fires.
        try {
            const found = index ? mdFindAlreadyWritten(task, index) : null;
            if (!found) return;
            if (found.state === 'in_progress') {
                // Chrome is writing exactly this file right now: starting our own
                // download here is the race that produced the 10:34 result — one item,
                // one log row, two files, the second named ' (1)'. Stay parked and look
                // again in a moment. The tries are bounded, so a download that never
                // finishes cannot pin the queue: on the last try the task simply falls
                // through to the normal download path.
                const waits = task._historyWaits || 0;
                if (waits < MD_HISTORY_WAIT_TRIES) {
                    mdLogEvent('history_wait', 'url=' + task.url + ' try=' + (waits + 1));
                    task._historyWaits = waits + 1;
                    task._historyChecked = true;    // 'park': the drain loop stops here
                    task._historyPending = true;
                    retry = true;
                    setTimeout(function () {
                        task._historyChecked = false;   // ask again
                        delete task._historyPending;
                        processDownloadQueue();
                    }, MD_HISTORY_WAIT_MS);
                    return;
                }
            } else if (found.exists) {
                const owner = mdCompletedIdOwner(found.id);
                if (owner !== null) {
                    mdLogEvent('history_dedup', 'url=' + task.url + ' id=' + found.id + ' by=' + owner);
                    const queuedDup = downloadQueue.indexOf(task);
                    if (queuedDup >= 0) downloadQueue.splice(queuedDup, 1);
                    if (owner !== task.url) mdSupersedeAttempt(task.url, 'same download already recorded', task);
                    return;
                }
                if (found.mime) task.contentType = found.mime;
                if (found.fileSize) task.fileSize = found.fileSize;
                // Telemetry: this row was answered by Chrome's history, not by a
                // download — and the name Chrome holds is the one on disk.
                task._historyAdopted = true;
                task._recordedName = found.name || mdBasename(found.filename);
                mdLogEvent('history_adopt', 'url=' + task.url + ' id=' + (found.id != null ? found.id : '-'));
                const queued = downloadQueue.indexOf(task);
                if (queued >= 0) downloadQueue.splice(queued, 1);
                // updateDownloadProgress is the single funnel: it moves the row AND
                // feeds the outcome ledger, so the run's totals count this file once.
                updateDownloadProgress(task.url, 'completed', 100, null, found.id != null ? found.id : null, task);
                downloadStats.downloaded++;
                sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
                if (mdRecoveredInfo) mdRecoveredInfo.rescued = (mdRecoveredInfo.rescued || 0) + 1;
                console.info(mdWorkerLabel() + ': adopted a file this run already wrote for a restored item (no second copy): ' + task.url);
            }
        } catch (e) {
            console.warn(mdWorkerLabel() + ': restore history check failed — downloading instead', e);
        } finally {
            if (!retry) finish();
        }
    });
}

// F-18 (2026-10-22) — the pre-filter half of the "already written" question.
//
// The download-stage guard (mdHistoryGuard -> mdAdoptIfAlreadyDownloaded) answers
// it correctly, but that answer is read AFTER the filter phase: a restored item
// spends a HEAD/GET round-trip on a file that is already on disk. The live run
// 2026-10-22T19-07-46 is the measurement: 192 tasks re-queued after the third
// restart, 152 answered from Chrome's history, each one validated first.
//
// This is the SAME decision (mdFindAlreadyWritten against the SAME run-scoped
// index), applied one stage earlier, and only the DEFINITIVE answer short-circuits:
//   * state 'complete' AND exists — the bytes are here; the filter cannot change
//     that, and the file passed the same size/type policy when this run wrote it;
//   * 'in_progress' — left to the download-stage guard, which owns the bounded
//     wait (parking a FILTER task would need a second timer and a second resume
//     path, and the existing park/resume sequence is documented as terminating);
//   * exists === false (deleted) or no match — fall through unchanged.
// A URL that has died since the write is the one shape where the old order would
// have advanced to another candidate before asking: the item's file is already
// here, so completion — not a second representation of the same item — is the
// honest outcome (and the download-stage guard reaches the same verdict once a
// candidate does pass).
// _historyChecked/_historyPending are deliberately NOT touched: every task this
// function does not answer must still reach the download-stage guard with the
// flags exactly as before, so its park/resume contract is unchanged.
//
// Reusing mdFindAlreadyWritten is what keeps the two paths from disagreeing: it
// matches the task's own URL, every candidate of the group, and the written name;
// the early check can only adopt a file the download-stage check would adopt too.
// It can answer LESS (no content type yet, so deriveFilename may not produce a
// name), never something different.
async function mdAdoptRestoredBeforeFilter(task) {
    // An explicit retry is the user asking this URL to be tried again: it keeps the
    // old order (filter first), even though its URL still carries the item's restore
    // mark and the download-stage guard may adopt it afterwards on the passing path.
    if (!task || task.source === 'retry' || !mdIsRestoredTask(task)) return false;
    let index = null;
    try {
        index = await mdWrittenIndexRefresh(false);
    } catch (e) {
        return false;
    }
    // The await can outlive the run it belongs to (stop, or a new scan): never
    // write a row of a session this task is no longer part of.
    if (!index || task._session !== sessionId || !scanInProgress || userCanceled) return false;
    const found = mdFindAlreadyWritten(task, index);
    if (!found || found.state !== 'complete' || !found.exists) return false;
    const owner = mdCompletedIdOwner(found.id);
    if (owner !== null) {
        mdLogEvent('history_dedup_prefilter', 'url=' + task.url + ' id=' + found.id + ' by=' + owner);
        if (owner !== task.url) mdSupersedeAttempt(task.url, 'same download already recorded', task);
        return true;
    }
    if (found.mime) task.contentType = found.mime;
    if (found.fileSize) task.fileSize = found.fileSize;
    // Same telemetry as the download-stage adoption (they are the same answer; a
    // Save Log must not distinguish them by accident).
    task._historyAdopted = true;
    task._recordedName = found.name || mdBasename(found.filename);
    mdLogEvent('history_adopt_prefilter', 'url=' + task.url + ' id=' + (found.id != null ? found.id : '-'));
    // updateDownloadProgress is the single funnel: the row AND the outcome ledger.
    updateDownloadProgress(task.url, 'completed', 100, null, found.id != null ? found.id : null, task);
    downloadStats.downloaded++;
    sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
    if (mdRecoveredInfo) mdRecoveredInfo.rescued = (mdRecoveredInfo.rescued || 0) + 1;
    console.info(mdWorkerLabel() + ': restored item already on disk — filter skipped (no second copy): ' + task.url);
    return true;
}

// The whole restore-dedup decision as DATA, so the drain loop cannot mis-order it
// and the sequence can be executed by tools/md-unit-smoke.mjs:
//   'check'   — a restored task whose history has not been asked about yet: park it
//               and ask exactly once (the caller sets _historyChecked + _historyPending).
//   'park'    — asked, answer still on its way: the synchronous loop must not re-pick
//               it (it would re-ask) and must stop instead of spinning.
//   'proceed' — everything else, including every task of a fresh scan: download it.
function mdHistoryGuard(task) {
    // FIX-DUP-3: by ITEM, not by object — a task the filter phase rebuilt downstream
    // (pinned host / offscreen tier / next candidate) is still restored work.
    if (!task || !mdIsRestoredTask(task)) return 'proceed';
    if (task._historyChecked !== true) return 'check';
    return task._historyPending === true ? 'park' : 'proceed';
}

// --- F-17 (2026-10-22): the download-stage breather ---------------------------
// MAIN-07's fingerprint, measured over 6 dying sessions: three downloads in flight
// AND a cascade of instantly failing chrome.downloads calls. The mechanism is a
// feedback loop of our own — releaseDownloadSlot() decrements the counter and calls
// processDownloadQueue() in the same tick, so a host that refuses everything turns
// into 5-10 starts per second (start 3 -> 3 instant refusals -> start 3 ...). The
// same shape at maxConcurrentDownloads = 1 produced 0 deaths in 6 runs.
//
// The breather changes TEMPO ONLY. While a failure streak lasts:
//   * one download in flight instead of the user's number, and
//   * a short pause before the next start.
// What it deliberately does NOT do:
//   * never exceeds the user's own limit (cap = min(user, 1) — with the options
//     value at 1, the "save in page order" setting (DA_MAX_DOWNLOADS_HINT, the
//     answer to the album/comic request), the cap stays 1: page order is untouched);
//   * never re-orders anything: the queue is ordered by _order and only shift()ed
//     here, and a delay postpones the next start, it does not swap two items;
//   * never retries, never re-validates, never adds a request;
//   * never delays a STOP: the timer re-checks scanInProgress and the session.
// The pause budget is bounded per session (MD_DL_FAIL_BUDGET_MS), so the worst
// case is a bounded number of seconds, after which the loop behaves exactly as
// it does today. The policy itself is a pure function so the contract is
// executable — scripts/verify-f17.mjs.
var MD_DL_FAIL_STREAK = 3;
var MD_DL_FAIL_PAUSE_MS = 300;
var MD_DL_FAIL_BUDGET_MS = 15000;
var mdDlStreak = 0;
var mdDlSpentMs = 0;
var mdDlNotBefore = 0;
var mdDlRetryTimer = null;

function mdDlPlanStart(streak, userMax, spentMs, queueLen) {
    const inStreak = streak >= MD_DL_FAIL_STREAK;
    const left = MD_DL_FAIL_BUDGET_MS - spentMs;
    return {
        cap: inStreak ? Math.min(userMax, 1) : userMax,
        wait: (inStreak && left > 0 && queueLen > 0) ? Math.min(MD_DL_FAIL_PAUSE_MS, left) : 0
    };
}

function mdDlNoteSuccess() {
    mdDlStreak = 0;
}

function mdDlNoteFailure() {
    mdDlStreak++;
    if (mdDlStreak < MD_DL_FAIL_STREAK) return;
    const left = MD_DL_FAIL_BUDGET_MS - mdDlSpentMs;
    if (left <= 0) return;
    // Charge only the wall-clock extension of the pause, not the requested 300 ms:
    // concurrent failures share one window, and charging each would exhaust the
    // budget ~3-5x faster than the queue is actually paused.
    const now = Date.now();
    const addedWait = Math.max(0, now + MD_DL_FAIL_PAUSE_MS - Math.max(now, mdDlNotBefore));
    const actualWait = Math.min(addedWait, left);
    mdDlSpentMs += actualWait;
    mdDlNotBefore = Math.max(now, mdDlNotBefore) + actualWait;
}

function mdDlReset() {
    mdDlStreak = 0;
    mdDlSpentMs = 0;
    mdDlNotBefore = 0;
    if (mdDlRetryTimer) { clearTimeout(mdDlRetryTimer); mdDlRetryTimer = null; }
}

// Top-domain fallback for mass tasks that do not carry pageDomain/linkDomain/
// fileDomain (group/retry paths, old snapshots). Matches the content's
// single-save derivation, so {page_domain}/{link_domain} land in the same
// folder for both paths.
function mdHostDomain(u) {
    try {
        const host = new URL(u).hostname;
        const topDomain = /^.*?((?:[^./]*\.)?(?:[^./]{2,3}\.)?[^./?#]+)($|\?|\/|#).*/;
        const urlPrefix = /^(https?:\/\/)?(www\.)?/;
        return host.replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();
    } catch (_) { return ''; }
}

function processDownloadQueue() {
    if (mdPaused) return;
    let maxConcurrentDownloads = Number(cachedPrefs.da?.maxConcurrentDownloads) || 3;
    if (!Number.isFinite(maxConcurrentDownloads) || maxConcurrentDownloads < 1) maxConcurrentDownloads = 3;

    const plan = mdDlPlanStart(mdDlStreak, maxConcurrentDownloads, mdDlSpentMs, downloadQueue.length);
    // A written file can end the streak while a wake-up is still pending: drop it
    // here, or it would fire into an already-draining queue long after the pause
    // stopped being needed.
    if (plan.wait === 0 && mdDlRetryTimer) { clearTimeout(mdDlRetryTimer); mdDlRetryTimer = null; }
    if (plan.wait > 0) {
        const remaining = mdDlNotBefore - Date.now();
        if (remaining > 0) {
            // One pending wake-up at most: every release during the pause would
            // otherwise schedule its own timer and multiply the starts.
            if (!mdDlRetryTimer) {
                const gen = sessionId;
                mdDlRetryTimer = setTimeout(() => {
                    mdDlRetryTimer = null;
                    // A stop and a new session both end this pause: the session owns
                    // the queue, and a stopped scan must never be revived by a timer.
                    if (gen !== sessionId || !scanInProgress || userCanceled) return;
                    processDownloadQueue();
                }, remaining);
            }
            return;
        }
        if (mdDlRetryTimer) { clearTimeout(mdDlRetryTimer); mdDlRetryTimer = null; }
    }
    const effortCap = plan.cap;

    while (activeDownloads < effortCap && downloadQueue.length > 0) {
        const task = downloadQueue.shift();
        if (!task || task._session !== sessionId) continue;
        // A restored task waits for one answer before it is allowed to create a file.
        // It is put back exactly once, and the loop stops rather than spinning: the
        // callback resumes this function the moment Chrome answers.
        // Stage-restore contract (DUP-1), as one pure call so the sequence is
        // provable and, above all, TERMINATING: 'check' is the only way into a
        // history question, and asking sets _historyChecked — the answer always
        // resumes the loop through mdAdoptIfAlreadyDownloaded's callback.
        // 2026-09-21: the flag was READ here and never written anywhere, so a
        // restored item was parked by its own answer, re-picked, parked again…
        // forever: nothing downloaded, the panel stayed on 'Scanning', and the
        // Save Log showed queued=4 with NOTHING in flight (the live log of
        // 2026-09-21T09-27-34, worker gen 3 recovering a 4-row session).
        const history = mdHistoryGuard(task);
        if (history === 'park') { downloadQueue.unshift(task); break; }
        if (history === 'check') {
            task._historyChecked = true;
            task._historyPending = true;
            mdInsertDownload(task);
            mdAdoptIfAlreadyDownloaded(task);
            continue;
        }
        // Diagnostics: the download span starts at the FIRST real download, not
        // at the first drain attempt (the queue is polled empty between phases).
        mdPhaseStamp('download');
        activeDownloads++;
        updateDownloadProgress(task.url, 'downloading', 0, null, null, task);

        const rawFilename = task.filename || (() => {
            try {
                const u = new URL(task.url);
                const pathname = u.pathname;
                const name = pathname.split('/').pop();
                const garbage = /^(?:index\.\w+|full|view|get|image|photo|media|attachment|page|file)$/i;
                if (!name || garbage.test(name) || !/\.[a-z0-9]{1,8}$/i.test(name)) {
                    // Extension-less or front-controller media URL (e.g. XenForo
                    // '.../media/slug.123/full' or 'index.php?media/slug.123/full'):
                    // the basename would be 'full'/'index.php' — identical for
                    // every item, so conflictAction uniquifies 'full (1)',
                    // 'full (2)'… Build a distinctive name instead: the last
                    // MEANINGFUL segment of the path (or of a path-shaped query),
                    // plus the real extension from the MIME type the filter
                    // phase already recorded on the task.
                    let segs = pathname.split('/').filter(Boolean);
                    // path-shaped query: 'media/slug.123/full' (XenForo route in
                    // the query string, not the path)
                    if (u.search.length > 1) {
                        const q = u.search.slice(1).split('&')[0].split('=').pop();
                        if (q && q.indexOf('/') > -1) segs = segs.concat(q.split('/').filter(Boolean));
                    }
                    let best = '';
                    for (let si = segs.length - 1; si >= 0; si--) {
                        const s = segs[si];
                        if (!garbage.test(s) && s.length > 2) { best = s; break; }
                    }
                    if (best) {
                        const mime = (task.contentType || '').split(';')[0].trim().toLowerCase();
                        const ext = MIME_TO_EXT[mime] || '';
                        // Append the real extension unless the segment already
                        // ends with a letter-only file extension ('slug.117336'
                        // ends in digits — an id, not an ext).
                        const hasRealExt = /\.[a-z]{2,5}$/i.test(best);
                        return ext && !hasRealExt ? best + ext : best;
                    }
                }
                return name || undefined;
            } catch (_) {
                return undefined;
            }
        })();
        let filename = typeof rawFilename === 'string'
            ? sanitizeFilename(rawFilename)
            : rawFilename;
        task.filename = filename;

        // saveDir now applies to mass downloads too (it used to be single-save
        // only). Keep task.filename as the BASE name: a retry re-enters this
        // block, and storing the full path here would sanitize its slashes and
        // prefix the directory a second time.
        const baseName = filename ? String(filename).split('/').pop() : getFilenameFromUrl(task.url);
        const dir = getDownloadDirectory({
            pageDomain: task.pageDomain || mdHostDomain(task.referer),
            linkDomain: task.linkDomain || mdHostDomain(task.elementInfo && (task.elementInfo.src || task.elementInfo.href) || ''),
            fileDomain: task.fileDomain || mdHostDomain(task.url)
        });
        const safeBaseName = baseName ? sanitizeFilename(baseName) : baseName;
        const dlFilename = dir && safeBaseName ? dir + '/' + safeBaseName : safeBaseName;

        // Referer-retried payloads: a Blob on Firefox (event page can
        // materialize it — guarded), or a content-created object URL on
        // Chrome (whose SW has no URL.createObjectURL). The try/catch is
        // load-bearing: an exception between activeDownloads++ and
        // chrome.downloads.download leaks the slot permanently and the
        // concurrency gate then stalls every later download.
        let dlUrl;
        if (task._blob && typeof URL.createObjectURL === 'function') {
            try {
                dlUrl = task._revokeUrl = URL.createObjectURL(task._blob);
            } catch (e) {
                updateDownloadProgress(task.url, 'failed', 0, 'Page-fetch blob failed: ' + (e && e.message), null, task);
                releaseDownloadSlot(task);
                continue;
            }
        } else {
            dlUrl = task._objectUrl || ensureAbsoluteUrl(task.url);
        }

        // Fix E (pixiv 403): the rule was ensured at filter time, but tasks
        // can also arrive here via advanceToNextCandidate/requeue paths
        // without passing the HEAD ensure above (BROWSER-marked tasks skip
        // the filter phase) — and chrome.downloads.download needs the rule
        // even more than fetch: its 403 leaves no file, only a history
        // stub. Cheap idempotent re-ensure right before the call.
        if (!(task._blob || task._objectUrl)) mdSwallow(mdDnrEnsureForTask(task));

        task._logStart = Date.now();
        mdLogEvent('download_start', 'url=' + task.url + ' order=' + task._order + ' file=' + (dlFilename || '') + ' via=' + (task.filterMethod || '-'));
        chrome.downloads.download({
            url: dlUrl,
            filename: dlFilename || undefined,
            conflictAction: "uniquify"
        }, function (downloadId) {
            if (chrome.runtime.lastError) {
                // F-17: the browser refused to start it (the instant-refusal shape).
                mdDlNoteFailure();
                mdLogEvent('download_refused', 'url=' + task.url + ' ms=' + (Date.now() - (task._logStart || Date.now())) + ' err=' + chrome.runtime.lastError.message);
                updateDownloadProgress(task.url, 'failed', 0, chrome.runtime.lastError.message, null, task);
                releaseDownloadSlot(task);
            } else {
                task._downloadId = downloadId;
                mdLogEvent('download_begin', 'url=' + task.url + ' id=' + downloadId + ' ms=' + (Date.now() - (task._logStart || Date.now())));
                // A new attempt starts a new hard-net budget; a retry after
                // cancel must not inherit the previous attempt's spent time.
                task._hardStartedAt = Date.now();
                task._hardFailed = false;
                // The requested target name, kept for the duplicate telemetry
                // (see serializeProgressEntry): what we ASKED Chrome to write.
                task._requestedName = mdBasename(dlFilename || filename);
                downloadIdToTask.set(downloadId, task);
                updateDownloadProgress(task.url, 'downloading', 0, null, downloadId, task);
                // Gradient watchdog (see armStallWatchdog): 60 s of complete
                // silence frees the slot long before the hard net. The hard net
                // is re-armed on every delta (onChanged) up to HARD_TOTAL_MS.
                armStallWatchdog(task, downloadId);
                armHardWatchdog(task, downloadId);
            }
        });
    }
}

// --- Download Tracking ---

// Stage 5b/5c: a group task carries ordered fallback candidates (sieve
// ext-fallback chains) as [{ url, isHd }, ...]. pickNextCandidate pops the next
// usable one (dedup by candidateKey within the chain, by fileKey against OTHER
// items — never against this item's own consumed identities — and by excluded
// extensions), returning { url, isHd } or null.
function pickNextCandidate(task) {
    if (!task || !Array.isArray(task._candidates) || task._candidates.length === 0) return null;
    if (!scanInProgress || userCanceled) return null;
    const da = cachedPrefs.da || {};
    const excludedExtensions = getExcludedExtensions(da);
    const currentKey = candidateKey(task.url);
    // The item's OWN already-consumed identities. globalProcessedUrls is the
    // CROSS-ITEM dedup set, and processFilterQueue registers the group's first
    // pick in it BEFORE that pick is known to work (that function is the single
    // add point). So a candidate that merely shares that pick's fileKey is not
    // "another item's file" — it is this item's own alternative representation
    // of a URL that just died. Without this exemption the '.jpeg' twin of a
    // failed '.jpg' guess is dropped as a duplicate OF ITSELF (fileKey maps
    // .jpeg -> .jpg by the stage-4a contract), which is how rule34 originals were
    // replaced by downscaled samples, or lost outright once no sample existed
    // (MAIN-02, measured 2026-10-08: in the real state the '.jpeg' candidate
    // verdicts fileKey-dup and the pick is '.png'; with nothing registered the
    // pick is '.jpeg'; the simulated walk then matched the live attempt chains
    // exactly).
    //
    // Both global sets need the exemption, because processFilterQueue seeds
    // BOTH for the first pick and the two keys normalize a '.jpeg' the same
    // way: fileKey maps .jpeg -> .jpg and mediaHashKey does too. Exempting only
    // the fileKey would leave the hash guard (Fix C-2) still blocking the twin
    // — the first version of this fix did exactly that and was caught by
    // re-reading the add point.
    const ownKeys = new Set();
    const ownHashes = new Set();
    const addOwnKey = function (u) {
        try {
            const k = fileKey(u);
            if (k) ownKeys.add(k);
            const h = mediaHashKey(u);
            if (h) ownHashes.add(h);
        } catch (e) { /* identity is best-effort — never block a candidate on it */ }
    };
    addOwnKey(task.url);
    if (Array.isArray(task._attempts)) {
        for (let i = 0; i < task._attempts.length; i++) {
            addOwnKey(task._attempts[i] && task._attempts[i].url);
        }
    }
    let next = null;
    while (task._candidates.length > 0) {
        const cand = task._candidates.shift();
        const candUrl = (cand && typeof cand === 'object') ? cand.url : cand;
        const candIsHd = (cand && typeof cand === 'object') ? !!cand.isHd : false;
        if (typeof candUrl !== 'string' || !candUrl) continue;
        // candidateKey keeps the extension/query distinct, so a real '.jpeg'
        // alternative is NOT skipped just because fileKey() treats it as the
        // same file as the failed '.jpg'. The global dedup below uses fileKey
        // so a '?TS' cache-bust variant never double-downloads across items —
        // but only against OTHER items: this item's own consumed identities
        // (ownKeys above) must never block its own fallback chain.
        if (candidateKey(candUrl) === currentKey) continue;
        const candFileKey = fileKey(candUrl);
        if (!ownKeys.has(candFileKey) && globalProcessedUrls.has(candFileKey)) continue;
        // Fix C-2 (2026-09-09 live test): a cross-host twin of a hash-named
        // file already attempted this session is not a real alternative —
        // the hash key ignores the host by design. '' (not hash-shaped,
        // e.g. sample_/thumbnail_ names) never blocks a candidate.
        const candHash = mediaHashKey(candUrl);
        if (candHash && !ownHashes.has(candHash) && globalProcessedMediaHashes.has(candHash)) continue;
        if (isExcludedType(candUrl, '', excludedExtensions)) continue;
        next = { url: ensureAbsoluteUrl(candUrl), isHd: candIsHd };
        break;
    }
    return next;
}

// FIX-2 (rule34 .htm garbage, 2026-09-09): append the candidate's failed
// attempt to the item's chain. Pure data, no side effects — used by
// advanceToNextCandidate and requeueNextCandidateForFilter so every candidate
// death (browser interrupt, HTML garbage, filter rejection) leaves a trace in
// the progress row and the Save Log.
function recordCandidateAttempt(task, reason) {
    const attempts = Array.isArray(task._attempts) ? task._attempts.slice() : [];
    attempts.push({
        url: task.url,
        method: task.filterMethod || '-',
        http: task.httpStatus || 0,
        reason: reason || 'failed'
    });
    return attempts;
}

// 2026-09-12 (log 2026-09-12T19-07-38): a candidate URL that dies while the
// item still has another candidate is NOT the item's failure. Advanced rows
// used to stay 'failed' forever, so a scan that lost 2 items out of 42 previews
// reported 46 failures — every fallback (the .jpg guess that 404s while the
// .png twin exists, the mirror host that refuses the file) left a dead row
// behind and buried the real verdict. The row is NOT deleted and NOT rewritten
// away: it keeps its URL, its own last reason and a Retry button that re-queues
// exactly that URL. Only the status changes to 'skipped' (+ the `superseded`
// flag, which is what keeps Retry on it in the tab), and the whole chain stays
// in the terminal row's `attempts` (Save Log). Numbers to re-check against:
// 42 previews / 42 files / 42 completed rows must stay 42, and the failure
// count must equal the items that got no file at all — not the attempts.
function mdSupersedeAttempt(url, reason, task) {
    const prog = downloadProgress[url];
    // A user cancel is the user's verdict, not a superseded attempt.
    if (prog && prog.status === 'canceled') return;
    if (task) task._superseded = true;
    updateDownloadProgress(url, 'skipped', 0,
        (reason || 'failed') + ' — superseded: the item continued with another candidate URL',
        null, task);
}

// The terminal row is the ITEM's verdict. Two things the old text got wrong:
// (a) "- trying alternate URL" on a row that is the end of the chain (nothing is
// being retried); (b) no hint that the alternates are gone. Only items that
// really had alternatives (group rows, _candidateCount > 1) get the suffix.
function mdItemFailedText(task, base) {
    const n = (task && task._candidateCount != null) ? task._candidateCount : 0;
    // "one failed item, not N": the banner and the tab count ITEMS, and a reader
    // who sees "all 9 candidate URLs failed" reads it as nine losses for one
    // picture (owner report 2026-09-20). The count is one, and now it says so.
    return n > 1 ? base + ' — all ' + n + ' candidate URLs failed (1 item, not ' + n + ')' : base;
}

// Stage 5b/5c: when the current URL fails the browser-context download (dead
// 404 link), advance to the next candidate instead of failing the item. Returns
// true if advanced (task re-queued as a BROWSER download), false otherwise.
function advanceToNextCandidate(task, reason) {
    if (!task || task._session !== sessionId || !scanInProgress || userCanceled) return false;
    const next = pickNextCandidate(task);
    if (!next) {
        // 2026-09-12: the item's verdict is decided HERE, so the last
        // candidate's own attempt must enter the chain — the rows of the
        // earlier attempts no longer carry that story (they are superseded).
        if (task) task._attempts = recordCandidateAttempt(task, reason);
        return false;
    }
    const oldUrl = task.url;
    const prog = downloadProgress[oldUrl];
    const attempts = recordCandidateAttempt(task, reason);
    // A NEW task object — the caller (onChanged interrupted) still releases
    // the failed download's slot on the OLD task; sharing the object would
    // set _slotReleased on the re-queued task and leak its slot forever.
    const newTask = {
        url: next.url,
        referer: task.referer || '',
        isPrivate: task.isPrivate === true,
        source: task.source || 'group',
        isHd: next.isHd,
        elementInfo: task.elementInfo || null,
        // Do NOT copy the old filename: it was derived from the FIRST
        // candidate's URL and would save e.g. PNG content with a stale .jpg
        // extension. processDownloadQueue re-derives it from the winning URL.
        contentType: '',
        fileSize: 0,
        httpStatus: 0,
        filterMethod: 'BROWSER',
        _order: task._order,
        _session: task._session,
        _candidates: task._candidates,
        // FIX-2/FIX-3: the attempt chain and the selection telemetry follow
        // the item across advances (serializeProgressEntry ships both).
        _attempts: attempts,
        _candidateCount: task._candidateCount != null ? task._candidateCount : null,
        _pickReason: task._pickReason || null
    };
    // FIX-2 (2026-09-09): the old candidate's row is KEPT instead of being
    // deleted and re-keyed — the trace of every dead candidate stays in the tab
    // and in the Save Log (previously removeProgressEntry erased it). The old
    // row dies with its own key; the new candidate gets a fresh row via
    // updateDownloadProgress below.
    // 2026-09-12: kept as SUPERSEDED, not as a failure — the item did not fail,
    // it continued with `next` (see mdSupersedeAttempt).
    if (prog && prog.status !== 'canceled') {
        mdSupersedeAttempt(oldUrl, reason, prog.task);
    }
    globalProcessedUrls.add(fileKey(next.url));
    // Fix C-2 (2026-09-09 live test): claim the hash key too — the advance
    // path bypasses processFilterQueue's add point, so a mirror-host twin
    // must be caught by later filter entries (same rule as fileKey above).
    const advHash = mediaHashKey(next.url);
    if (advHash) globalProcessedMediaHashes.add(advHash);
    mdLogEvent('candidate_advance', 'from=' + oldUrl + ' to=' + next.url + ' reason=' + (reason || ''));
    updateDownloadProgress(next.url, 'pending', 0, 'Trying alternate URL...', null, newTask);
    mdInsertDownload(newTask);
    processDownloadQueue();
    return true;
}

// Stage 5d/5f: the FILTER phase rejected the chosen URL (e.g. an e-hentai
// '/fullimg/...' original that answers with the login HTML page). Instead of
// failing the item, re-queue the next candidate through the filter so it gets
// its own HEAD/GET validation round. Returns true if a candidate was re-queued.
function requeueNextCandidateForFilter(task) {
    if (!task || task._session !== sessionId) return false;
    const next = pickNextCandidate(task);
    if (!next) return false;
    const newTask = {
        url: next.url,
        referer: task.referer || '',
        isPrivate: task.isPrivate === true,
        source: task.source || 'group',
        isHd: next.isHd,
        elementInfo: task.elementInfo || null,
        _candidates: task._candidates,
        _session: task._session,
        _order: task._order,
        // FIX-2/FIX-3: the attempt chain and the selection telemetry follow
        // the item across filter re-queues too.
        _attempts: recordCandidateAttempt(task, 'filter-reject'),
        _candidateCount: task._candidateCount != null ? task._candidateCount : null,
        _pickReason: task._pickReason || null
    };
    // 2026-09-12: the rejected candidate is not the item's failure either — the
    // item continues with `next`, so mark its row superseded right here, in the
    // one place that knows the item is still alive (the callers used to write
    // 'failed … trying alternate URL' themselves).
    mdLogEvent('candidate_filter_retry', 'from=' + task.url + ' to=' + next.url + ' reason=filter-reject');
    mdSupersedeAttempt(task.url, 'filter-reject', task);
    filterQueue.push(newTask);
    return true;
}

// Map chrome.downloads DownloadItem.error reasons to readable failure text.
//
// 2026-09-12: the old mapping claimed "Chrome reports both HTTP 403 and 404 as
// SERVER_FORBIDDEN" and printed the raw enum for anything else — so a genuine
// 404 surfaced as "Server error: SERVER_BAD_CONTENT" and read like a server
// fault, while the URL was simply dead (the live 2026-09-12 log has 46 such
// rows, every one a 404 on wimg.rule34.xxx — checked in the browser).
// Chromium's own mapping (HandleSuccessfulServerResponse,
// components/download/internal/common/download_utils.cc) is:
//   HTTP 404 (and 204/205, which carry no entity) -> SERVER_BAD_CONTENT
//   HTTP 403                                       -> SERVER_FORBIDDEN
//   HTTP 401/407                                   -> SERVER_UNAUTHORIZED
//   every other 4xx/5xx                            -> SERVER_FAILED
// 2026-09-13: the SAME mapping was then read out of Firefox's own source
// (toolkit/components/extensions/parent/ext-downloads.js, allowHttpStatus) — it
// is identical, so this text is right for both engines. The consequence matters
// for the live 2026-09-13 Firefox log: 284 rows said "HTTP 5xx" while
// SERVER_FORBIDDEN never appeared in it at all, i.e. those downloads were
// truncated by a status that is NOT 403/404 — a 429 (rate limit) lands in this
// bucket exactly like a 5xx does. Claiming "5xx" invented a code we never saw.
// The raw enum stays in the attempt chain of the Save Log, so nothing is lost —
// only the human-readable line changes.
function mapDownloadInterruptReason(reason) {
    if (!reason) return 'Download interrupted';
    const s = String(reason);
    if (s === 'SERVER_BAD_CONTENT') return 'Server says there is no such file (HTTP 404 — dead link)';
    if (s === 'SERVER_FORBIDDEN') return 'Server refused access to the URL (HTTP 403 — hotlink/login block)';
    if (s === 'SERVER_UNAUTHORIZED') return 'Authorization required (HTTP 401)';
    if (s === 'SERVER_FAILED') return 'Server refused the download (HTTP error other than 403/404 — often 429 rate limiting, or a 5xx)';
    if (s === 'USER_CANCELED') return 'Canceled by user';
    if (s === 'SERVER_CERT_PROBLEM' || s === 'NETWORK_FAILED' || s === 'NETWORK_TIMEOUT'
        || s === 'NETWORK_DISCONNECTED' || s === 'NETWORK_SERVER_DOWN'
        || s === 'NETWORK_INVALID_REQUEST' || s === 'SERVER_UNREACHABLE') return 'Network error: ' + s;
    if (s.indexOf('SERVER_') === 0) return 'Server error: ' + s;
    if (s.indexOf('FILE_') === 0) return 'File error: ' + s;
    return 'Download interrupted: ' + s;
}

// Tolerate promise-rejections and callback-style APIs across both trees
// (Chrome returns a Promise, older callback forms return undefined).
function mdSwallow(promiseLike) {
    if (promiseLike && typeof promiseLike.catch === 'function') promiseLike.catch(function () {});
}

// Fix D (2026-09-09 live test, v2026.8.20.6): SERVER_FAILED stubs survived
// Fix A in Chrome's history. Root cause: the promise chain
// (removeFile).then(erase) SKIPS erase when removeFile rejects, and
// mdSwallow silently ate the skip. The callback form below runs the erase
// exactly once in BOTH outcomes: errors arrive as chrome.runtime.lastError
// INSIDE the callback, never as a skipped callback. Erase still runs
// strictly AFTER removeFile (erase drops the history record removeFile needs).
//
// NF-8 (2026-09-12 review of Errors.txt): the OLD comment claimed the failure
// was "no partial file on disk". Chromium's own API contract says otherwise
// (chrome/common/extensions/api/downloads.webidl): removeFile = "Remove the
// downloaded file if it exists and the DownloadItem is complete; otherwise
// return an error through runtime.lastError", erase = "Erase matching
// DownloadItem from history WITHOUT deleting the downloaded file". An
// interrupted (SERVER_FAILED) item is therefore NEVER removable — the call
// could only ever produce an "Unchecked runtime.lastError: Download must be
// complete" warning in the browser console. The caller now asks for the file
// only when the item really is complete; the callback still consumes
// lastError so a failed removal is never reported as an unchecked error.
// Consequence to know about: a partially downloaded .crdownload of an
// interrupted item CANNOT be deleted through this API (erase keeps the file) —
// platform limitation, not something this code can fix.
function mdRemoveFileThenErase(id) {
    chrome.downloads.removeFile(id, function () {
        if (chrome.runtime.lastError) {
            // Item gone / not complete / file already removed: expected, and the
            // erase below is what the user-visible cleanup actually needs.
            console.debug(manifest.name + ': removeFile skipped: ' + chrome.runtime.lastError.message);
        }
        mdSwallow(chrome.downloads.erase({ id: id }));
    });
}

// MAIN-06 (2026-10-08) — a TRANSIENT interrupt is not a dead candidate.
//
// Measured before this was written: the same URL that interrupted inside a
// mass run completed on its own (chrome.downloads -> state 'complete', 975,613
// bytes) and six originals at once completed 5 of 6 twice with ZERO
// SERVER_FAILED — the single failure was a genuine SERVER_BAD_CONTENT (404)
// for the post stored under the other extension. So a 5xx / transport
// interrupt is a passing server or rate event, not a verdict on the URL.
//
// The interrupt branch used to treat it like a dead link: erase the stub, give
// it one extension-origin fetch, then advanceToNextCandidate. On rule34 that
// walks .jpeg -> .png (real 404) -> the DOWNSCALED /samples/ file, so one
// transient event silently downgraded the item (9 of 39 completed rows in the
// 2026-10-08 after-run #2, with every original proven reachable from the page).
// These reasons now get a bounded same-URL retry first; every other reason
// (a real 404, an auth refusal, a user cancel, a file error) keeps the old
// behaviour, because retrying those can only waste requests.
var MD_RETRYABLE_INTERRUPTS = [
    'SERVER_FAILED',            // 5xx, or a truncated transfer
    'NETWORK_FAILED',
    'NETWORK_TIMEOUT',
    'NETWORK_DISCONNECTED',
    'NETWORK_SERVER_DOWN',
    'SERVER_NO_RANGE'
];
// Two extra attempts: enough to ride out a rate-limit blip, small enough that a
// host which is really down cannot turn one item into an unbounded request loop.
var MD_MAX_SAME_URL_RETRIES = 2;
// Backoff before the retry: also lets the stub's chrome.downloads.erase() land,
// so the history guard cannot see the interrupted record we just removed.
var MD_RETRY_BACKOFF_MS = 1200;

// PURE (executed by tools/md-unit-smoke.mjs): does this interrupt reason mean
// "try the same url again", or "move on"? Only the transport/5xx class is
// retryable; SERVER_BAD_CONTENT is a hard 404 and must keep advancing, and a
// user cancel is the user's verdict, not a failure to work around.
function mdIsRetryableInterrupt(reason) {
    if (typeof reason !== 'string' || !reason) return false;
    return MD_RETRYABLE_INTERRUPTS.indexOf(reason) !== -1;
}

// Re-queue the SAME url as a fresh browser download. Returns false when the
// reason is not retryable or the budget is spent, so the caller falls through
// to the existing advance path.
//
// A NEW task object is built on purpose. The caller releases the failed
// attempt's slot, and releaseDownloadSlot marks the OLD object _slotReleased —
// re-using it would leak the retry's slot forever, which is the exact trap
// advanceToNextCandidate documents. The old object's timers and its
// downloadIdToTask entry are dropped by that release before this runs.
function mdRetryInterruptedDownload(task, reason) {
    if (!task || !mdIsRetryableInterrupt(reason)) return false;
    const tries = task._retries || 0;
    if (tries >= MD_MAX_SAME_URL_RETRIES) return false;
    if (!scanInProgress || userCanceled) return false;
    const newTask = {
        url: task.url,
        referer: task.referer || '',
        isPrivate: task.isPrivate === true,
        source: task.source || 'group',
        isHd: !!task.isHd,
        elementInfo: task.elementInfo || null,
        contentType: task.contentType || '',
        fileSize: task.fileSize || 0,
        httpStatus: task.httpStatus || 0,
        filterMethod: 'BROWSER',
        _order: task._order,
        _session: task._session,
        _candidates: Array.isArray(task._candidates) ? task._candidates : [],
        _attempts: recordCandidateAttempt(task, 'retry after ' + reason),
        _candidateCount: task._candidateCount != null ? task._candidateCount : null,
        _pickReason: task._pickReason || null,
        // The offscreen tier already had its chance on the first attempt.
        _offscreenTried: task._offscreenTried === true,
        _retries: tries + 1
    };
    mdLogEvent('download_retry', 'url=' + task.url + ' reason=' + reason + ' attempt=' + (tries + 2));
    // The row is deliberately NOT superseded: this is the same url being tried
    // again, so it goes back to 'pending' with the reason and the attempt number
    // visible instead of leaving a dead 'failed' row for a file that may arrive.
    updateDownloadProgress(task.url, 'pending', 0,
        'Retrying after ' + reason + ' (attempt ' + (tries + 2) + ' of ' + (MD_MAX_SAME_URL_RETRIES + 1) + ')...',
        null, newTask);
    setTimeout(function () {
        // The session may have ended, or the user may have canceled, during the
        // backoff — then the retry must not resurrect the item.
        if (!scanInProgress || userCanceled) return;
        if (newTask._session !== sessionId) return;
        mdInsertDownload(newTask);
        processDownloadQueue();
    }, MD_RETRY_BACKOFF_MS);
    return true;
}

chrome.downloads.onChanged.addListener(function (delta) {
    const existingTask = downloadIdToTask.get(delta.id);
    if (!existingTask) return;
    if (existingTask._session !== sessionId) {
        if (delta.state?.current === "complete"
            || delta.state?.current === "interrupted"
            || delta.error?.current) {
            releaseDownloadSlot(existingTask);
        }
        return;
    }

    // A user cancel can arrive as an `error`-only delta after `interrupted`
    // already passed through the generic branch. Handle it before the stall
    // watchdog and before `if (delta.state)`, idempotently.
    // F-10b (2026-10-22 live, pixiv: 54/54 rows "Canceled by user"): Chrome also
    // emits a USER_CANCELED `error`-only delta for a download whose interrupted
    // entry this worker just ERASED — every server verdict below (SERVER_FORBIDDEN
    // / SERVER_FAILED / SERVER_BAD_CONTENT) erases its history entry, and the erase
    // of an interrupted item comes back as a user cancel a moment later. That
    // trailing delta is the echo of our own cleanup, never the user's decision: the
    // item's verdict is already taken and its offscreen retry / candidate advance is
    // still in flight. Reading it as a cancel overwrote the row and aborted the tier
    // that had just been marked 'pending'. Only the FIRST verdict may be a user cancel.
    const userErr = delta.error?.current || "";
    if (userErr.startsWith("USER_")) {
        // F-10b: a verdict already exists for this download (see above) — leave the
        // row and the slot to the interrupted branch that owns them.
        if (existingTask._interruptHandled) return;
        const alreadyCanceled = downloadProgress[existingTask.url]
            && downloadProgress[existingTask.url].status === "canceled";
        existingTask._interruptHandled = true;
        if (!alreadyCanceled) {
            updateDownloadProgress(existingTask.url, "canceled", 0,
                mapDownloadInterruptReason(userErr), delta.id, existingTask);
        }
        releaseDownloadSlot(existingTask);
        return;
    }

    // Gradient watchdog: any delta for this download proves it is alive —
    // re-arm its stall timer (releaseDownloadSlot cleared it once terminal).
    if (existingTask._stallTimer) armStallWatchdog(existingTask, delta.id);
    if (existingTask._watchdog) armHardWatchdog(existingTask, delta.id);

    chrome.downloads.search({ id: delta.id }, function (results) {
        // NF-8: consume runtime.lastError (Chrome logs "Unchecked
        // runtime.lastError" for a callback that never reads it). A failed
        // search yields no results, so the existing no-results path stays.
        if (chrome.runtime.lastError) { /* handled by the no-results path */ }
        if (!results || !results[0]) return;
        if (existingTask._session !== sessionId) {
            if (delta.state?.current === "complete"
                || delta.state?.current === "interrupted"
                || delta.error?.current) {
                releaseDownloadSlot(existingTask);
            }
            return;
        }
        const url = existingTask.url;

        if (delta.state) {
            if (delta.state.current === 'complete') {
                const mime = results[0].mime || '';
                const isHtml = mime.indexOf('text/html') === 0
                    || mime.indexOf('application/xhtml+xml') === 0;
                const alreadyCanceled = downloadProgress[url]
                    && downloadProgress[url].status === 'canceled';
                if (isHtml) {
                    // FIX-1 (rule34 .htm garbage, 2026-09-09): the server
                    // answered the download request with a 200 HTML page;
                    // Chrome saved it renamed to .htm (anti-spoof). Delete the
                    // garbage file from disk, erase it from the download
                    // history, and only then advance to the next candidate —
                    // a completed-but-HTML item is a failed candidate, never a
                    // real download. Missing mime (Firefox) never trips this:
                    // HTML detection requires an explicit HTML value.
                    // Order matters: erase() removes the HISTORY entry; if it
                    // ran first, removeFile() could no longer find the file.
                    // NOTE: DownloadQuery.id is a single number — an array is
                    // an invalid argument and erase would silently reject.
                    // Fix D: shared helper guarantees the erase even when no
                    // file exists to remove (promise chains skip on reject).
                    mdLogEvent('download_html', 'url=' + url + ' id=' + delta.id + ' ms=' + (Date.now() - (existingTask._logStart || Date.now())));
                    mdRemoveFileThenErase(delta.id);
                    if (!alreadyCanceled) {
                        if (!advanceToNextCandidate(existingTask, 'HTML page')) {
                            updateDownloadProgress(url, 'failed', 0, mdItemFailedText(existingTask, 'Server returned HTML page'), delta.id, existingTask);
                        }
                    }
                    releaseDownloadSlot(existingTask);
                    return;
                }
                // FIX-1 (record-on-success): capture the real MIME and size
                // BEFORE the terminal progress update so BROWSER-path rows
                // (filterMethod '-') carry type/size in the progress tab and
                // the Save Log like HEAD/GET-validated ones do.
                if (mime) existingTask.contentType = mime;
                if (results[0].fileSize) existingTask.fileSize = results[0].fileSize;
                // 2026-09-21 (duplicate hunt): record what Chrome WROTE, not what
                // we asked for. Chrome appends ' (1)' to a target name that
                // already exists in the folder, so recorded !== requested is the
                // fingerprint of a second copy appearing beside the first — the
                // 36 pairs of the 10:34 run.
                existingTask._recordedName = mdBasename(results[0].filename);
                existingTask._uniqName = !!existingTask._recordedName
                    && !!existingTask._requestedName
                    && existingTask._recordedName.toLowerCase() !== existingTask._requestedName.toLowerCase();
                // FIX-DUP-2: this file is now part of what the RUN has written, so a
                // later restored task can be answered from the index without a query.
                mdWrittenIndexNote(url, delta.id, results[0].filename, results[0].fileSize, mime);
                // F-17: a real file landed — the host is not refusing, so the streak ends.
                mdDlNoteSuccess();
                mdLogEvent('download_complete', 'url=' + url + ' id=' + delta.id + ' ms=' + (Date.now() - (existingTask._logStart || Date.now())) + ' bytes=' + (results[0].fileSize || 0) + ' mime=' + mime);
                updateDownloadProgress(url, 'completed', 100, null, delta.id, existingTask);
                downloadStats.downloaded++;
                sendToProgressTab({ cmd: 'updateStats', stats: downloadStats });
                releaseDownloadSlot(existingTask);
            } else if (delta.state.current === 'interrupted') {
                const alreadyCanceled = existingTask && downloadProgress[url]
                    && downloadProgress[url].status === 'canceled';
                // Fix A + FIX-1b (2026-09-09 live test): interrupted
                // server-verdict downloads leave dead entries in Chrome's
                // download history — erase them so stub rows don't pile up
                // (the live test left 19 SERVER_FAILED .htm stubs).
                // SERVER_BAD_CONTENT is a hard 404 — no file on disk, erase
                // only. SERVER_FORBIDDEN / SERVER_UNAUTHORIZED leave nothing
                // worth keeping either. SERVER_FAILED (5xx) can leave a
                // PARTIAL file — removeFile first, then erase (order
                // matters: erase() drops the history record removeFile()
                // needs). The attempt chain lives in the progress tab / log.
                const dlErr = results[0].error || '';
                if (dlErr === 'SERVER_FAILED') {
                    // Fix D: the erase must run even when removeFile cannot. The
                    // 2026-09-09 live test left 11 SERVER_FAILED stubs exactly
                    // because the old promise chain skipped the erase.
                    // NF-8: only a COMPLETE item has a removable file; an
                    // interrupted 5xx item is never complete, so asking for the
                    // file there produced a guaranteed (and noisy)
                    // "Download must be complete" error without ever deleting
                    // anything. Same erase either way.
                    if (results[0].state === 'complete') mdRemoveFileThenErase(delta.id);
                    else mdSwallow(chrome.downloads.erase({ id: delta.id }));
                } else if (dlErr === 'SERVER_BAD_CONTENT' || dlErr === 'SERVER_FORBIDDEN'
                    || dlErr === 'SERVER_UNAUTHORIZED') {
                    mdSwallow(chrome.downloads.erase({ id: delta.id }));
                }
                // One verdict per download: `state` and `error` may arrive in
                // separate deltas, and a second pass through this branch would
                // advance the item twice (or start a second offscreen fetch).
                const firstVerdict = !existingTask._interruptHandled;
                existingTask._interruptHandled = true;
                // F-17: one transport refusal per attempt — counted once, even when
                // `state` and `error` arrive in separate deltas.
                if (firstVerdict) mdDlNoteFailure();
                if (firstVerdict) mdLogEvent('download_interrupted', 'url=' + url + ' id=' + delta.id + ' ms=' + (Date.now() - (existingTask._logStart || Date.now())) + ' err=' + (results[0].error || 'unknown'));
                const interruptReason = 'interrupted: ' + (results[0].error || 'unknown');
                if (alreadyCanceled || !firstVerdict) {
                    releaseDownloadSlot(existingTask);
                } else {
                    // Stage 5b + offscreen tier: a Referer-gated host gets ONE
                    // extension-origin fetch first (chrome.downloads cannot
                    // carry the Referer its DNR rule needs — see the STATUS
                    // note in md-dnr.js), then a dead link advances to the next
                    // fallback candidate. The old row is kept as a 'failed'
                    // attempt with an advance marker (FIX-2); the item is only
                    // marked failed outright when no candidate remains.
                    // mdTryOffscreenDownload never rejects — the slot, released
                    // in the continuation below, is what would leak if it did.
                    mdTryOffscreenDownload(existingTask).then(function (handled) {
                        if (!scanInProgress || userCanceled
                            || existingTask._session !== sessionId
                            || downloadProgress[url]?.status === 'canceled') {
                            releaseDownloadSlot(existingTask);
                            return;
                        }
                        // MAIN-06: a TRANSIENT failure is not a dead candidate —
                        // retry the SAME url (bounded) before the chain walks on,
                        // so one 5xx/rate event cannot silently swap a reachable
                        // original for the downscaled sample. The offscreen tier
                        // keeps its chance first: if it materialized the bytes,
                        // there is nothing left to retry.
                        if (handled || mdRetryInterruptedDownload(existingTask, results[0].error)) {
                            releaseDownloadSlot(existingTask);
                            return;
                        }
                        if (!advanceToNextCandidate(existingTask, interruptReason)) {
                            updateDownloadProgress(url, 'failed', 0, mdItemFailedText(existingTask, mapDownloadInterruptReason(results[0].error)), delta.id, existingTask);
                        }
                        releaseDownloadSlot(existingTask);
                    }).catch(function (e) {
                        console.warn(manifest.name + ': interrupt continuation failed', e);
                        releaseDownloadSlot(existingTask);
                    });
                }
            }
        } else if (results[0].totalBytes > 0) {
            const progress = Math.round((results[0].bytesReceived / results[0].totalBytes) * 100);
            updateDownloadProgress(url, 'downloading', progress, null, delta.id, existingTask);
        }
    });
});

// --- URL Heuristic Scoring and Validation ---

// Resolve protocol-relative URLs ('//host/...') to an absolute form. The
// content script knows the page scheme and uses location.protocol; the SW
// defaults to https (sieves overwhelmingly target https hosts, and wimg etc.
// reject http). chrome.downloads.download and fetch() both reject bare
// '//...' URLs, which is what made the res-rule ?TS candidates fail.
function ensureAbsoluteUrl(url) {
    if (typeof url !== 'string') return url;
    const t = url.trim();
    if (t.indexOf('//') === 0) return 'https:' + t;
    return t;
}

// Fix C-2 (2026-09-09 live test): cross-host content-hash key. rule34 spreads
// the same file across several CDN hosts (wimg/ahrimp4/…): the SAME md5-hash
// basename + extension is the same media file regardless of host, so fileKey
// (which preserves the host) never collapses them — live log rows [001]
// and [021] downloaded the same 4.45 MB mp4 twice. The key exists only for
// basenames that are a pure hex string of >= 16 chars (rule34 md5 names);
// 'sample_'/'thumbnail_' prefixes are NOT pure hex and must never match their
// original (different files). Returns '' when the URL is not hash-shaped.
function mediaHashKey(url) {
    if (typeof url !== 'string') return '';
    url = url.trim().replace(/^#/, '');
    const noQuery = url.split(/[?#]/)[0];
    if (!noQuery) return '';
    const slash = noQuery.lastIndexOf('/');
    const dot = noQuery.lastIndexOf('.');
    if (dot <= slash) return ''; // no extension (or a dotfile — not hash-shaped)
    const base = noQuery.slice(slash + 1, dot);
    if (!/^[0-9a-f]{16,}$/i.test(base)) return '';
    const ext = noQuery.slice(dot).toLowerCase();
    // The extension must be a real media type — mirrors the BG-4 real-media
    // list from fileKey so a hex-named non-media URL is never a dedup key.
    if (!/^\.(?:a?png|avif|bmp|gif|ico|jpe?g|m4a|m4v|mkv|mov|mp3|mp4|mpeg|mpg|oga|ogg|ogv|opus|svg|tiff?|wav|weba|webm|webp|wmv)$/i.test(ext)) return '';
    // .jpeg aliases .jpg (fileKey precedent) so ext-fallback pairs don't
    // re-open a closed item.
    return base.toLowerCase() + ext.replace(/^\.jpe?g$/, '.jpg');
}

// File identity key: what IS the file, regardless of representation. Strips the
// HD '#' marker, resolves protocol-relative to https (so '//host/x' and
// 'https://host/x' are the same file), drops the query only on real media-file
// paths (cache-busters ?TS=...), collapses '//' in the path (sieve typos like
// wimg//images), and treats .jpeg
// as .jpg. This is the GLOBAL dedup key (globalProcessedUrls and content's
// downloadAllUniqueUrls share this contract).
function fileKey(url) {
    if (typeof url !== 'string') return '';
    url = url.trim().replace(/^#/, '');
    if (!url) return '';
    if (url.indexOf('//') === 0) url = 'https:' + url;
    try {
        const schemeEnd = url.indexOf('://');
        const scheme = (schemeEnd > -1) ? url.slice(0, schemeEnd + 3) : '';
        const rest0 = (schemeEnd > -1) ? url.slice(schemeEnd + 3) : url;
        const slash = rest0.indexOf('/');
        const host = (slash > -1) ? rest0.slice(0, slash) : rest0;
        let path = (slash > -1) ? rest0.slice(slash) : '';
        const q = path.indexOf('?');
        if (q > -1) {
            // BG-4: drop the query ONLY when the path ends in a real media
            // extension - cache-busters (?TS=...) attach to media files.
            // On front-controller URLs (index.php?media/slug.123/full,
            // view.php?id=...) the query IS the file identity; dropping it
            // collapses distinct files into one key (ArtUntamed gallery:
            // 11 items all keyed to index.php -> 1 download). Keeping it
            // costs only a rare duplicate when a buster rides a front-
            // controller URL; silently losing files is the worse failure.
            const head = path.slice(0, q);
            if (/\.(?:a?png|avif|bmp|gif|ico|jpe?g|m4a|m4v|mkv|mov|mp3|mp4|mpeg|mpg|oga|ogg|ogv|opus|svg|tiff?|wav|weba|webm|webp|wmv)$/i.test(head)) {
                path = head.replace(/\/{2,}/g, '/');
            } else {
                // keep the identity query; collapse '//' only in the path
                // part so a query value (e.g. a nested url) is untouched
                path = head.replace(/\/{2,}/g, '/') + path.slice(q);
            }
        } else {
            path = path.replace(/\/{2,}/g, '/');
        }
        return scheme + (host ? host : '') + path.replace(/\.jpeg$/i, '.jpg');
    } catch (_) {
        return url;
    }
}

// Candidate identity key: distinguishes ALTERNATIVE URLs for the same item
// (ext-fallback chains, HD/SD pairs). Preserves the extension (.jpeg != .jpg —
// only one of the chain's extensions actually exists on the server) and the
// query string (a signed/cache-busted URL may be the only one that works).
// Only pure noise is collapsed: leading '#', whitespace, '&amp;', protocol-
// relative/absolute equivalence, repeated '//' in the path. Used to dedup the
// candidate list INSIDE a group so real alternatives are never dropped.
function candidateKey(url) {
    if (typeof url !== 'string') return '';
    url = url.trim().replace(/^#/, '').replace(/&amp;/g, '&');
    if (!url) return '';
    if (url.indexOf('//') === 0) url = 'https:' + url;
    try {
        const schemeEnd = url.indexOf('://');
        const scheme = (schemeEnd > -1) ? url.slice(0, schemeEnd + 3) : '';
        const rest0 = (schemeEnd > -1) ? url.slice(schemeEnd + 3) : url;
        const slash = rest0.indexOf('/');
        const host = (slash > -1) ? rest0.slice(0, slash) : rest0;
        const path = (slash > -1) ? rest0.slice(slash) : '';
        return scheme + (host ? host : '') + path.replace(/\/{2,}/g, '/');
    } catch (_) {
        return url;
    }
}

// Quality bucket for the log: tells the user whether the item that actually
// downloaded was the original, a downscaled sample, or a thumbnail.
function classifyUrlQuality(url) {
    if (typeof url !== 'string') return '';
    const u = url.replace(/^#/, '');
    if (/\/thumbnails?\/|[/._-]thumbs?[/._-]|thumbnail_/i.test(u)) return 'thumbnail';
    if (/\/samples?\/|[/._-]samples?[/._-]|sample_/i.test(u)) return 'sample';
    if (/\/(?:images?|img|full|original)\//i.test(u)) return 'original';
    return 'other';
}

function calculateUrlHeuristicScore(url) {
    let score = 0;
    // Query/hash cache-busters (?TS, #frag) must not hide the real extension:
    // wimg.rule34.xxx serves originals as "...jpg?TS" and that URL used to be
    // scored below the downscaled sample (no +50 media bonus).
    const noQuery = url.split(/[?#]/)[0];
    if (/\.(jpg|jpeg|png|gif|webp|mp4|webm|avi|mov)$/i.test(noQuery)) score += 50;
    const dimensionMatch = url.match(/(\d{3,4})[x×](\d{3,4})/);
    if (dimensionMatch) {
        const width = parseInt(dimensionMatch[1]);
        const height = parseInt(dimensionMatch[2]);
        score += Math.min(width * height / 10000, 30);
    }
    if (/(?:original|full|large|master|raw|hd|high)/i.test(url)) score += 20;
    // 'sample'/'preview' must rank below originals: rule34 marks the DOWNSCALED
    // sample with '#' (low_quality_first=true), so a pure '# first' tiebreak
    // would prefer it over the full image. The pattern penalty keeps originals
    // (images/...) above samples (samples/...) regardless of the sieve's flag.
    if (/(?:thumb|small|sample|preview|mini|tiny)/i.test(url)) score -= 20;
    if (url.startsWith('https://')) score += 5;
    if (!url.includes('?')) score += 10;
    if (/\.(php|asp|jsp|cgi|do)/.test(url)) score -= 15;
    return score;
}

// D-7 (2026-09-12): the validation circuit breaker used to be GLOBAL — a
// 403/404 storm against ONE host tripped it for the entire session, so for the
// next 30 s every OTHER host's candidates were also accepted unvalidated (live
// rule34 storm: 91 of 95 attempts answered 403). Breaker state is keyed by host
// now, so a host's failures can only ever silence that same host. Timestamps
// instead of timers: an entry nobody touches again expires on its next lookup,
// and the map is pruned on write so page-controlled host names cannot grow it
// without bound.
const MD_BREAKER_FAILURES = 8;
const MD_BREAKER_COOLDOWN_MS = 30000;
const MD_BREAKER_MAX_HOSTS = 64;
var breakerByHost = new Map();

function mdBreakerHost(url) {
    try {
        return new URL(ensureAbsoluteUrl(url)).host;
    } catch (e) {
        return '';
    }
}

// Pure read: it must NOT touch a streak that is still accumulating. The probe
// runs once per candidate group and failures are recorded AFTER it, so clearing
// the streak on every probe would cap the host at one failure forever and the
// breaker would never trip. The slate is wiped only when a cooldown is served.
function mdBreakerIsOpen(host) {
    if (!host) return false;
    const st = breakerByHost.get(host);
    if (!st || !st.openUntil) return false;
    if (Date.now() < st.openUntil) return true;
    st.openUntil = 0;
    st.failures = [];
    return false;
}

function mdBreakerRecordFailure(host) {
    if (!host) return;
    let st = breakerByHost.get(host);
    if (!st) {
        st = { failures: [], openUntil: 0 };
        breakerByHost.set(host, st);
        if (breakerByHost.size > MD_BREAKER_MAX_HOSTS) mdBreakerPrune();
    }
    st.failures.push(Date.now());
    if (st.failures.length >= MD_BREAKER_FAILURES) {
        st.failures = [];
        st.openUntil = Date.now() + MD_BREAKER_COOLDOWN_MS;
        console.warn(manifest.name + ': validation circuit breaker open for ' + host
            + ' (unvalidated picks for ' + Math.round(MD_BREAKER_COOLDOWN_MS / 1000)
            + 's); other hosts keep validating normally');
    }
}

// A host that just validated successfully is not storming (the old code decayed
// its global failure list on success; this keeps that intent, per host).
function mdBreakerRecordSuccess(host) {
    if (!host) return;
    const st = breakerByHost.get(host);
    if (st) st.failures = [];
}

function mdBreakerPrune() {
    const now = Date.now();
    for (const [h, st] of breakerByHost) {
        if (!st.openUntil || now >= st.openUntil) breakerByHost.delete(h);
    }
    while (breakerByHost.size > MD_BREAKER_MAX_HOSTS) {
        breakerByHost.delete(breakerByHost.keys().next().value);
    }
}

function mdBreakerReset() {
    breakerByHost.clear();
}

async function validateSingleUrlContent(url, referer, timeout = 3000) {
    const absUrl = ensureAbsoluteUrl(url);
    const controller = new AbortController();
    const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : String(Date.now()) + ':' + Math.random();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    activeControllers.set(id, controller);
    const inflightId = mdInflightStart('validate', absUrl, timeout);
    try {
        // BT-03: no Referer header (forbidden name, silently dropped) — the
        // DNR session rule in md-dnr.js is the mechanism. `referer` stays in
        // this function's signature for its callers, but is not sent.
        // D-6: group-candidate validation goes through the same credentialed
        // path as the single-URL filter, or a session-gated host would 403
        // here while passing there (and vice versa).
        const response = await fetch(absUrl, {
            credentials: 'include',
            signal: controller.signal
        });
        // PERF-2 (2026-10-28): only the HEADERS are read below. This is a GET
        // (HEAD is unreliable on the hosts that need validation), so without
        // an explicit cancel the body of every candidate — up to 5 per group,
        // originals and videos included — stays attached to a live connection
        // until GC. Release it on every exit; the verdict never uses the body.
        try {
            if (!response.ok) return { url: absUrl, isValid: false, reason: `HTTP ${response.status}` };
            const contentType = response.headers.get('Content-Type') || '';
            const contentLength = parseContentLength(response.headers) || 0;
            if (contentType.startsWith('text/html')) return { url: absUrl, isValid: false, reason: 'HTML page' };
            const isValidMedia = contentType.startsWith('image/') || contentType.startsWith('video/') || contentType.startsWith('audio/');
            if (!isValidMedia && contentLength < 1024) return { url: absUrl, isValid: false, reason: 'too small' };
            return { url: absUrl, isValid: isValidMedia || contentLength > 1024, contentType, contentLength, reason: 'valid' };
        } finally {
            try { if (response.body) response.body.cancel().catch(() => {}); } catch (_) { /* best-effort */ }
        }
    } catch (error) {
        return { url: absUrl, isValid: false, reason: error.name === 'AbortError' ? 'timeout' : 'network-error' };
    } finally {
        clearTimeout(timeoutId);
        activeControllers.delete(id);
        mdInflightEnd(inflightId);
    }
}

// Stage 5b/5c: returns { best, ordered } — best is { url, isHd } for the single
// pick, ordered is the full deduped candidate list as [{ url, isHd }, ...]
// (validated-working first, then quality/heuristic order) so the caller can
// attach fallback candidates and try them in sequence when the chosen URL turns
// out to be a dead link. The HD '#' marker is preserved per candidate and used
// as a tiebreak that mirrors Imagus hover (_preload): hiRes ON prefers '#'-marked
// URLs, hiRes OFF prefers unmarked ones — always within the same quality class
// (originals rank above samples/thumbs, which keeps rule34's inverted
// low_quality_first sieve from forcing the downscaled sample).
async function findBestUrlWithValidation(urlArray, referer) {
    const seen = new Set();
    const candidates = [];
    const isHdByKey = new Map();
    for (const u of (urlArray || [])) {
        if (typeof u !== 'string' || !u) continue;
        const isHd = u[0] === '#';
        const clean = isHd ? u.slice(1) : u;
        if (!clean) continue;
        const key = candidateKey(clean);
        if (seen.has(key)) continue;
        seen.add(key);
        isHdByKey.set(key, isHd);
        candidates.push({ url: clean, isHd });
    }
    if (candidates.length === 0) return { best: null, ordered: [], pickReason: 'no-candidates' };
    const hiRes = !!(cachedPrefs?.hz?.hiRes);
    const scored = candidates.map(c => ({ c, score: calculateUrlHeuristicScore(c.url) }))
        .sort((a, b) => {
            if (b.score !== a.score) return b.score - a.score;
            const aHd = a.c.isHd ? 1 : 0, bHd = b.c.isHd ? 1 : 0;
            return hiRes ? (bHd - aHd) : (aHd - bHd);
        });
    // D-7: per host, not global — only the host that actually stormed skips
    // validation; a candidate group is one element's URL chain, so its members
    // share the host in practice.
    const breakerHost = mdBreakerHost((candidates[0] || {}).url);
    if (mdBreakerIsOpen(breakerHost)) {
        const ordered = scored.map(s => s.c);
        // FIX-3: breaker short-circuit — the winner is heuristic-only and
        // UNVALIDATED (this is how rule34 .htm garbage got picked).
        return { best: ordered[0] || null, ordered, pickReason: 'breaker-open (unvalidated, ' + breakerHost + ')' };
    }
    const candidatesToValidate = scored.slice(0, Math.min(5, scored.length));
    // Audit N-03: Promise.allSettled never rejects and validateSingleUrlContent
    // catches its own errors, so a try/catch here was DEAD code — the only
    // place that set circuitBreakerOpen could never run. Failure accounting
    // now lives on the main path.
    const results = await Promise.allSettled(candidatesToValidate.map(({ c }) => validateSingleUrlContent(c.url, referer, 1500)));
    const validUrls = results.filter(r => r.status === 'fulfilled' && r.value.isValid).map(r => r.value).sort((a, b) => (b.contentLength || 0) - (a.contentLength || 0));
    if (validUrls.length > 0) {
        mdBreakerRecordSuccess(breakerHost);
        const validKeys = new Set(validUrls.map(v => candidateKey(v.url)));
        const ordered = [
            ...validUrls.map(v => ({ url: v.url, isHd: !!isHdByKey.get(candidateKey(v.url)) })),
            ...scored.filter(s => !validKeys.has(candidateKey(s.c.url))).map(s => s.c)
        ];
        const best = ordered[0] || null;
        return { best, ordered, pickReason: 'validated ' + validUrls.length + ' of ' + candidatesToValidate.length };
    }
    // D-7: accounted against the host whose candidates failed.
    mdBreakerRecordFailure(breakerHost);
    const ordered = scored.map(s => s.c);
    return { best: ordered[0] || null, ordered, pickReason: 'heuristic (validation failed)' };
}

// Fix C-1 (2026-09-09 live test): one rule34 post often arrives as TWO
// ambiguous groups — its anchor resolves the original, its thumbnail the
// sample; validated independently both "best" URLs pass and BOTH files
// download (live rows [024]+[025]: the same post as a 179.3 KB original
// and a 73.4 KB sample). Groups whose candidate URL sets share a fileKey
// belong to the same post: union them into one basket so validation picks
// a single best and the rest become fallback candidates. Pure function —
// returns a NEW array of { urls } baskets, input untouched; baskets keep
// first-appearance order.
function mergeIntersectingGroups(groups) {
    if (!Array.isArray(groups) || groups.length < 2) {
        return Array.isArray(groups) ? groups : [];
    }
    // Union-find over group indices; intersecting groups collapse to the
    // smallest root index. O(total urls × α) — group counts are small.
    const rootOf = new Array(groups.length);
    for (let i = 0; i < rootOf.length; i++) rootOf[i] = i;
    const resolve = function (i) {
        while (rootOf[i] !== i) {
            rootOf[i] = rootOf[rootOf[i]]; // path halving
            i = rootOf[i];
        }
        return i;
    };
    const keyOwner = new Map(); // fileKey -> group index that first claimed it
    for (let i = 0; i < groups.length; i++) {
        const urls = (groups[i] && Array.isArray(groups[i].urls)) ? groups[i].urls : [];
        for (const u of urls) {
            if (typeof u !== 'string' || !u) continue;
            const k = fileKey(u); // strips '#', normalizes .jpeg→.jpg etc.
            if (!k) continue;
            const owner = keyOwner.get(k);
            if (owner === undefined) {
                keyOwner.set(k, i);
            } else {
                const a = resolve(i), b = resolve(owner);
                if (a !== b) rootOf[Math.max(a, b)] = Math.min(a, b);
            }
        }
    }
    // Materialize baskets in first-appearance order, exact-string deduped;
    // '#url' vs 'url' variants stay (candidateKey collapses them later in
    // findBestUrlWithValidation — keeping both preserves the HD marker).
    const baskets = new Map();
    const order = [];
    for (let i = 0; i < groups.length; i++) {
        const root = resolve(i);
        if (!baskets.has(root)) {
            baskets.set(root, []);
            order.push(root);
        }
        const merged = baskets.get(root);
        const urls = (groups[i] && Array.isArray(groups[i].urls)) ? groups[i].urls : [];
        for (const u of urls) {
            if (typeof u === 'string' && u && merged.indexOf(u) === -1) merged.push(u);
        }
    }
    return order.map(function (root) { return { urls: baskets.get(root) }; });
}

async function processUrlGroupsWithValidation(groups, referer, sender) {
    mdPhaseStamp('groups');
    const groupsLogStart = Date.now();
    mdLogEvent('groups_start', 'groups=' + (Array.isArray(groups) ? groups.length : 0));
    if (!groups || groups.length === 0) {
        mdScanPhases.groupsEnd = Date.now();
        mdLogEvent('groups_done', 'groups=0 found=0 ms=' + (Date.now() - groupsLogStart));
        setTimeout(checkAllQueuesEmpty, 500);
        return;
    }
    // Fix C-1 (2026-09-09 live test): merge intersecting groups into post
    // baskets BEFORE validation — see mergeIntersectingGroups above.
    const baskets = mergeIntersectingGroups(groups);
    let processedGroups = 0;
    let foundUrls = 0;
    for (const group of baskets) {
        if (!scanInProgress) break;
        const groupStart = Date.now();
        mdLogEvent('group_start', 'group=' + (processedGroups + 1) + '/' + baskets.length + ' urls=' + (group.urls ? group.urls.length : 0));
        try {
            const pick = await findBestUrlWithValidation(group.urls, referer);
            const bestUrl = pick.best ? pick.best.url : null;
            const bestIsHd = !!(pick.best && pick.best.isHd);
            const key = fileKey(bestUrl || '');
            // Stage 4a: normalized key so '.jpeg?query' vs '.jpg' group
            // resolutions collapse to one item. The add happens in
            // processFilterQueue (single owner of globalProcessedUrls).
            if (bestUrl && !globalProcessedUrls.has(key) && !downloadProgress[bestUrl]) {
                foundUrls++;
                // Audit N-09: ext/priorityExt/isFromArray/originalArraySize were
                // carried on the task but never read anywhere — dropped.
                // isPrivate matters for Firefox private-window downloads
                // (see processDownloadQueue platform branch).
                const task = {
                    url: bestUrl,
                    referer: referer,
                    isPrivate: sender?.tab?.incognito === true,
                    source: 'group',
                    isHd: bestIsHd,
                    // Stage 5b/5c: ordered fallback candidates (e.g. rule34
                    // sieve ext-fallback chains + samples) as [{url,isHd}, ...].
                    // Tried in order when the chosen URL fails with a dead
                    // 404 link, mirroring Imagus hover which loads candidates
                    // until one succeeds.
                    _candidates: Array.isArray(pick.ordered)
                        ? pick.ordered.filter(c => c.url !== bestUrl)
                        : [],
                    // FIX-3: selection telemetry for the progress row / Save Log.
                    _candidateCount: Array.isArray(pick.ordered) ? pick.ordered.length : 0,
                    _pickReason: pick.pickReason || null,
                    _order: ++mdPageOrder,
                    _session: sessionId
                };
                filterQueue.push(task);
                processFilterQueue();
            }
        } catch (error) {
            console.warn(manifest.name + ': group resolution failed', error);
        }
        mdLogEvent('group_result', 'group=' + (processedGroups + 1) + '/' + baskets.length + ' ms=' + (Date.now() - groupStart));
        processedGroups++;
        sendToProgressTab({
            cmd: 'updateStatus',
            status: `Analyzing complex items: ${processedGroups}/${baskets.length}...`,
            done: false
        });
    }
    if (mdScanPhases.groupsEnd == null) mdScanPhases.groupsEnd = Date.now();
    mdLogEvent('groups_done', 'groups=' + processedGroups + ' found=' + foundUrls + ' ms=' + (Date.now() - groupsLogStart));
    if (downloadInitiatorTabId) {
        mdSendToContent(downloadInitiatorTabId, { cmd: 'groupAnalysisComplete', processedCount: foundUrls })
            .catch(() => { mdCheckInitiatorGone(); });
    }
    setTimeout(checkAllQueuesEmpty, 1000);
}
