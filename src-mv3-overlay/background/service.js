"use strict";

var manifest = chrome.runtime.getManifest();
var cachedSieveRes = [],
    cachedPrefs = {};

// Persisted sieve identity: incremented whenever cacheSieve() replaces the
// rule array, so a content script that still holds an older array can be told
// to refresh instead of resolving a shifted rule id. Stored in storage.local
// so a worker restart does not reset it to 0.
var sieveRev = 0;

const platform = navigator.userAgent.includes('Firefox') ? "firefox" : "chrome";

var asyncRequest = "";
var asyncRequestReady = fetch(chrome.runtime.getURL("content/async_request.js"))
    .then(r => r.text())
    .then(text => { asyncRequest = text; return text; })
    .catch(error => { console.error("Failed to load async_request.js", error); return ""; });

// Background -> USER_SCRIPT transport. Chrome normally uses runtime.onMessage;
// the private port is the fallback when the user-script world has no
// runtime.onMessage (and the only transport for Firefox user scripts).
const mdContentPorts = new Map();

function mdRegisterContentPort(port) {
    const tabId = port && port.sender && port.sender.tab && port.sender.tab.id;
    if (tabId == null) return;
    const entry = { port: port, frameId: port.sender.frameId || 0 };
    let entries = mdContentPorts.get(tabId);
    if (!entries) {
        entries = new Set();
        mdContentPorts.set(tabId, entries);
    }
    entries.add(entry);
    port.onDisconnect.addListener(function () {
        entries.delete(entry);
        if (!entries.size && mdContentPorts.get(tabId) === entries) mdContentPorts.delete(tabId);
    });
}

function mdHasContentPort(tabId, frameId) {
    const entries = mdContentPorts.get(tabId);
    if (!entries || !entries.size) return false;
    if (frameId == null) return true;
    for (const entry of entries) if (entry.frameId === frameId) return true;
    return false;
}

function mdWaitForContentPort(tabId, frameId, timeoutMs) {
    return new Promise(function (resolve, reject) {
        const started = Date.now();
        (function poll() {
            if (mdHasContentPort(tabId, frameId)) return resolve();
            if (Date.now() - started >= timeoutMs) {
                return reject(new Error("No user-script port for tab " + tabId + (frameId != null ? " frame " + frameId : "")));
            }
            setTimeout(poll, 50);
        })();
    });
}

function mdPostToContentPorts(tabId, message, frameId) {
    const entries = mdContentPorts.get(tabId);
    if (!entries || !entries.size) return 0;
    let sent = 0;
    for (const entry of Array.from(entries)) {
        if (frameId != null && entry.frameId !== frameId) continue;
        try {
            entry.port.postMessage(message);
            sent++;
        } catch (e) {
            entries.delete(entry);
        }
    }
    return sent;
}

function mdSendToContent(tabId, message, opts) {
    const frameId = opts && opts.frameId;
    const entries = mdContentPorts.get(tabId);
    if (entries && entries.size) {
        if (mdPostToContentPorts(tabId, message, frameId) > 0) return Promise.resolve();
        if (platform === "firefox") {
            return Promise.reject(new Error("No user-script port for tab " + tabId + " frame " + frameId));
        }
        return mdWaitForContentPort(tabId, frameId, 1500).then(function () {
            if (mdPostToContentPorts(tabId, message, frameId) > 0) return;
            throw new Error("No user-script port for tab " + tabId + " frame " + frameId);
        });
    }
    if (platform === "firefox") {
        return mdWaitForContentPort(tabId, null, 1500).then(function () {
            return mdSendToContent(tabId, message, opts);
        });
    }
    const options = frameId != null ? { frameId: frameId } : undefined;
    try {
        const pending = options
            ? chrome.tabs.sendMessage(tabId, message, options)
            : chrome.tabs.sendMessage(tabId, message);
        return Promise.resolve(pending);
    } catch (e) {
        return Promise.reject(e);
    }
}


function sendTabMessage(tabId, message, options) {
    return mdSendToContent(tabId, message, options || {}).catch(() => {});
}
const _ = function (msg) {
    try {
        return chrome.i18n.getMessage(msg) || msg;
    } catch (err) {
        return msg;
    }
};

const scriptMessages = {
    "INVALID_URL": "", "DOWNLOAD_FAILED": "", "HIDE_TOOLBAR": "", "SAVE": "", "OPEN_IN_NEW_TAB": "", "GALLERY": "", "GOTO_SEARCH": "", "ROTATE_RIGHT": "",
    "PREFERENCES": "", "CANNOT_FIND_URL": "", "ADD_TO_IGNORE_LIST": "", "COPY_URL": "", "COPY_CAPTION": "", "DOWNLOAD_START": "", "DOWNLOAD_DONE": "",
    "COPY_IMG": "", "COPY_IMG_START": "", "COPY_IMG_DONE": "", "COPY_IMG_FAIL": "", "COPY_URL_DONE": "", "COPY_URLS_DONE": "", "COPY_CAPTION_DONE": "",
    "FULLSCREEN": "", "SC_FULLSCREEN": "",
};
for (let key in scriptMessages) {
    scriptMessages[key] = _(key) || key;
}

var cfg = {
    sessionGet: (keys, callback) => {
        return callback ? chrome.storage.session.get(keys, callback) : chrome.storage.session.get(keys);
    },
    sessionSet: (items) => {
        return chrome.storage.session.set(items);
    },
    sessionRemove: (keys) => {
        return chrome.storage.session.remove(keys);
    },
    async get(keys, callback) {
        const items = await chrome.storage.local.get(keys);
        for (var key in items) {
            try {
                if (!items[key]) throw new Error();
                items[key] = JSON.parse(items[key]);
            } catch (error) {
                delete items[key];
            }
        }
        callback?.(items);
        return items;
    },
    async set(items, callback) {
        for (var key in items) {
            items[key] = JSON.stringify(items[key]);
        }
        await chrome.storage.local.set(items);
        callback?.();
    },
    async remove(keys) {
        return chrome.storage.local.remove(keys);
    },
};

function withBaseURI(base, relative, secure) {
    if (relative[0] === '/' && relative[1] === '/') {
        return secure ? base.slice(0, base.indexOf(":") + 1) + relative : relative;
    } else if (/^[\w-]{2,20}:/i.test(relative)) {
        return relative;
    } else {
        const regex = relative[0] === '/' ? /(\/\/[^/]+)\/.*/ : /(\/)[^/]*(?:[?#].*)?$/;
        return base.replace(regex, "$1") + relative;
    }
}

function jsDelivrMirror(repoUrl) {
    // Convert raw.githubusercontent.com/user/repo/branch/path into the jsDelivr
    // CDN equivalent (no GitHub rate limit):
    //   cdn.jsdelivr.net/gh/user/repo@branch/path
    const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i.exec(repoUrl);
    if (!m) return null;
    return `https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`;
}

// Which URL a sieve attempt reads. Pure, so the contract can be executed by the
// smoke test instead of described in a comment.
//
// Why it exists (2026-09-21, live console after a full Chrome restart): the mirror
// URL used to be computed only while `useMirror` was false, but the fallback
// re-enters updateSieve WITH useMirror=true - so the retry reached `url = null` and
// threw "No sieve repository configured" instead of fetching, one line into the
// catch that was supposed to save the update. The throw sits before the try, so it
// escaped as an unhandled rejection, and the jsDelivr mirror had therefore never
// actually fetched anything.
const MD_SIEVE_MAX_BYTES = 8 * 1024 * 1024;

function sieveUrlFor(local, useMirror, sieveRepoUrl) {
    if (local) return "/data/sieve.json";
    if (useMirror) return jsDelivrMirror(sieveRepoUrl) || sieveRepoUrl || null;
    return sieveRepoUrl || null;
}

async function updateSieve(local, retryCount = 0, useMirror = false, force = false) {
    const MAX_RETRIES = 3;
    const { sieve: curSieve, sieveRepository: sieveRepoUrl } = await cfg.get(["sieveRepository", "sieve"]);
    local = local || !sieveRepoUrl;

    // TRIAGE C3 (2026-11-05): never swap the sieve cache under a running scan
    // - cachedSieve/cachedSieveRes are positional and a swap reindexes rule
    // ids out from under the pages mid-walk (U-01 then fail-fasts every
    // resolve to m: null). Returning an error keeps the weekly deadline in
    // place, so the hourly alarm retries (autoUpdateSieve bails on res.error),
    // and SieveUI.update shows the wording to a manual click.
    if (scanInProgress) return { error: 'Sieve update deferred: a scan is running', deferred: true };

    // A remote repository is executable code. Refuse a plaintext transport
    // before the fetch: a policy rejection must not fall through to the mirror
    // or the bundled local sieve.
    if (!local) {
        let parsedRepo;
        try {
            parsedRepo = new URL(sieveRepoUrl);
        } catch (e) {
            return { error: "Invalid sieve repository URL" };
        }
        if (parsedRepo.protocol !== "https:") {
            return { error: "Sieve repository must use HTTPS" };
        }
    }

    // A local sieve with zero usable rules must never be treated as "up to
    // date": if the user deleted all rules and wants to re-download them,
    // If-Modified-Since/304 would silently hand the (now empty) local sieve
    // back instead of fetching a full copy.
    const hasLocalRules = !!curSieve && Object.keys(curSieve).some(k => curSieve[k] && (curSieve[k].link || curSieve[k].img));

    // The mirror URL must be known on BOTH attempts: it is the retry's whole point.
    const mirrorUrl = local ? null : jsDelivrMirror(sieveRepoUrl);
    const url = sieveUrlFor(local, useMirror, sieveRepoUrl);
    if (!url) throw new Error("No sieve repository configured");

    let timeoutId = null;
    try {
        const controller = new AbortController();
        timeoutId = setTimeout(() => controller.abort(), 10000);

        const headers = {};
        if (!local && !useMirror && !force && hasLocalRules) {
            const { sieveUpdateLast } = await cfg.get("sieveUpdateLast");
            if (sieveUpdateLast) {
                headers['If-Modified-Since'] = new Date(Number(sieveUpdateLast)).toUTCString();
            }
        }

        const response = await fetch(url, { signal: controller.signal, headers });

        if (response.status === 304) {
            if (force) {
                // A manual forced update must deliver the full remote content
                // (e.g. the user deleted rules and wants them back) — never
                // accept "not modified" on a forced update.
                throw new Error("HTTP 304 on forced update");
            }
            if (!hasLocalRules) {
                // Empty local sieve + 304 means the conditional request is
                // misleading — go fetch the full content from the mirror.
                throw new Error("HTTP 304 with empty local sieve");
            }
            console.info(manifest.name + ": Sieve is up to date (HTTP 304).");
            return { updated_sieve: curSieve, upToDate: true };
        }
        if (!response.ok) {
            throw new Error("HTTP " + response.status);
        }

        if (!local) {
            let finalRepo;
            try { finalRepo = new URL(response.url); } catch (e) { finalRepo = null; }
            if (!finalRepo || finalRepo.protocol !== "https:") {
                return { error: "Sieve repository must use HTTPS" };
            }
        }
        const declared = Number(response.headers.get("Content-Length")) || 0;
        if (declared > MD_SIEVE_MAX_BYTES) return { error: "Sieve is larger than 8 MiB" };
        const buf = await response.arrayBuffer();
        if (buf.byteLength > MD_SIEVE_MAX_BYTES) return { error: "Sieve is larger than 8 MiB" };
        let newSieve = JSON.parse(new TextDecoder().decode(buf));

        if (typeof newSieve !== 'object' || newSieve === null) {
            throw new Error('Invalid sieve format: must be an object');
        }

        let validRuleCount = 0;
        for (let key in newSieve) {
            if (newSieve[key] && (newSieve[key].link || newSieve[key].img)) {
                validRuleCount++;
            }
        }

        if (validRuleCount === 0) {
            throw new Error('Sieve contains no valid rules');
        }

        if (curSieve) {
            let merged = {};
            for (let key in curSieve) {
                if (key.startsWith("_")) {
                    merged[key] = curSieve[key];
                }
            }
            for (let key in newSieve) {
                merged[key] ||= newSieve[key];
            }
            // copy disabled state for existing rules; remove all other rules
            // (upstream 2026.10.31 c5a1f70: rules dropped from the repository
            // are deleted instead of lingering disabled at the end)
            for (let key in curSieve) {
                if (merged[key]) {
                    merged[key].off = curSieve[key].off;
                }
            }
            newSieve = merged;
        }
        const saveErr = await updatePrefs({ sieve: newSieve });
        if (saveErr) return { error: "Sieve could not be saved: " + (saveErr.message || saveErr) };
        await cfg.set({ sieveUpdateLast: Date.now() });
        deinitTabs();
        console.info(manifest.name + ": Sieve updated from " + (useMirror ? "jsDelivr mirror" : (local ? "local" : "remote")) + " repository.");
        return { updated_sieve: newSieve };

    } catch (error) {
        const source = useMirror ? "jsDelivr mirror" : (local ? "local" : "remote");
        const isRateLimit = /429|rate ?limit/i.test(error.message || "");
        console.warn(manifest.name + ": Sieve failed to update from " + source + " repository"
            + (isRateLimit ? " (HTTP 429 - GitHub rate limit)" : "") + "! | ", error.message);

        if (!local && !useMirror && mirrorUrl) {
            console.info(manifest.name + ": Trying jsDelivr mirror instead.");
            return updateSieve(local, retryCount, true, force);
        }

        if (!local && retryCount < MAX_RETRIES) {
            const delay = Math.pow(2, retryCount) * 1000;
            console.info(manifest.name + ": Retrying sieve update in " + delay + "ms (attempt " + (retryCount + 1) + "/" + MAX_RETRIES + ")");
            await new Promise(resolve => setTimeout(resolve, delay));
            return updateSieve(local, retryCount + 1, useMirror, force);
        }

        if (!local) {
            const data = await cfg.get("sieve");
            if (!data.sieve || !hasLocalRules) {
                return updateSieve(true);
            }
        }

        return { error: "Error. " + error.message + (isRateLimit ? " (HTTP 429 - GitHub rate limit; try again later or use the jsDelivr mirror)" : "") };
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }
}

function isSafeRegex(pattern) {
    if (typeof pattern !== 'string') return true;
    const dangerousPatterns = [
        /(\.\*){2,}/,
        /(\.\+){2,}/,
        /(\w\*){2,}/,
        /(\\[.*\\]\*){2,}/
    ];
    return !dangerousPatterns.some(p => p.test(pattern));
}

// ---------------------------------------------------------------------------
// D-1 (2026-09-12) — E-Hentai|Exhentai gallery pagination hardening.
//
// The bundled rule for e-hentai /g/ walks up to 50 gallery pages with a
// SYNCHRONOUS XHR (xhr.open('GET', link, false)). One failing page throws out of
// res() and the exception aborts that element's whole resolve chain. A timeout
// is NOT an option: assigning xhr.timeout on a sync request throws
// InvalidAccessError by specification, so the request would fail harder, not
// softer.
//
// The guard is applied HERE — at the single point where the rule text becomes
// executable (the body is handed to the page as req_res and compiled there) —
// instead of as a duplicate `_`-prefixed rule with the upstream one switched
// off. Three consequences, all wanted: the rule list the user sees is unchanged;
// a weekly sieve update cannot undo the guard; there is exactly one E-Hentai
// rule to keep working. The patch is anchored on exact upstream text, so if
// upstream ever reformats the rule the anchors stop matching, nothing is
// patched, and a warning names the rule instead of shipping broken JS.
// ---------------------------------------------------------------------------
const MD_SIEVE_RES_MARK = '/* D-1 hardened */';
const MD_SIEVE_RES_PATCHES = {
    'E-Hentai|Exhentai-x-q-p': [
        [
            "function processLink(link) {\n  const xhr = new XMLHttpRequest();\n  xhr.open('GET', link, false);\n  xhr.send();",
            "function processLink(link) {\n  " + MD_SIEVE_RES_MARK + "\n  try {\n  const xhr = new XMLHttpRequest();\n  xhr.open('GET', link, false);\n  xhr.send();"
        ],
        [
            "  if (matches) {\n  res.push([matches[1]]);\n  }\n}",
            "  if (matches) {\n  res.push([matches[1]]);\n  }\n  } catch (e) { return; }\n}"
        ]
    ]
};

// 2026-11-29 (e-hentai, second root): the live rule accumulates the album in
// `this._eh_images` — ANOTHER page-global, like `this.res`, but our chain-owner
// reset only knows `this.res`. A hover that moves to the next gallery before the
// first chain ends therefore starts from the previous gallery's pages, and the
// album opens as that gallery. Key the accumulator by the chain's element
// (`res_trg`) instead: a new hover starts empty, its own rounds keep adding.
function hardenEhentaiChainState(res) {
    if (!res.includes('this._eh_images')) return res;
    const read = 'var pages = this._eh_images || [];';
    const drop = 'delete this._eh_images;';
    const store = 'this._eh_images = pages;';
    if (!res.includes(read) || !res.includes(drop) || !res.includes(store)) return res;
    const key = 'var __ehKey = this.res_chain_trg || this.res_trg || this.TRG; this.__eh_chains = this.__eh_chains || new WeakMap(); var pages = __ehKey ? (this.__eh_chains.get(__ehKey) || []) : [];';
    return res
        .replace(read, key)
        .replace(drop, '')
        .replace(store, 'if (__ehKey) this.__eh_chains.set(__ehKey, pages);');
}

function hardenEhentaiNextpage(res) {
    const anchor = /var nextpage = \$\._\.match\((\/[^\n]*?\/)\);/;
    if (!anchor.test(res)) return res;
    const block = [
        '/* EH-NEXTPAGE */',
        'var __ehCur = Number($[7] || 0), nextpage = null;',
        'for (var __ehM of $._.matchAll(/<a href="([^"]*[?&]p=(\\d+)[^"]*)"[^>]*>/g)) {',
        '  var __ehN = Number(__ehM[2]);',
        '  if (__ehN > __ehCur && (!nextpage || __ehN < Number(nextpage[2]))) nextpage = __ehM;',
        '}',
        '/* /EH-NEXTPAGE */'
    ].join('\n');
    return res.replace(anchor, block);
}

// 2026-12-08 (ArtUntamed): the album branch parses only the current page (50
// data-src) and has no {loop}; the live sieve's own note says so. Patch the
// cached rule text after every sieve update, exactly like the D-1 e-hentai
// guard: the weekly update overwrites data/sieve.json, but this code survives.
// Two shapes: the live "ArtUntamed" rule and the older packaged seed.
// The loop stops at the pageNav's own last page and requires forward progress:
// a server that keeps serving page 1 cannot spin the chain - no invented cap.
const MD_ART_PAG_MARK = '/* AU-1 paginated */';
function hardenArtUntamedPagination(res) {
    if (typeof res !== 'string' || res.indexOf(MD_ART_PAG_MARK) !== -1) return res;
    const albumBranch = /if\(\$\[1\]\s*===\s*'albums'\)\s*return \[\.\.\.\$\._\.matchAll\(\/data-src="\(\[\^"\]\+\)\/g\)\]\.map\(i\s*=>\s*\[i\[1\]\.endsWith\('\/full'\)\s*\?\s*i\[1\]\s*:\s*getVid\(i\[1\]\)\]\)/;
    const loop = [
        'let next = $._.match(/<a[^>]+href="([^"]+)"[^>]*class="[^"]*pageNav-jump--next/i);',
        'let cur = $._.match(/<li class="[^"]*pageNav-page--current[^"]*"><a[^>]*>(\\d+)<\\/a>/i);',
        'let max = [...$._.matchAll(/<li class="pageNav-page[^"]*"><a[^>]*>(\\d+)<\\/a>/gi)].map(m=>+m[1]);',
        'let curN = cur ? +cur[1] : 0, maxN = max.length ? Math.max(...max) : 0;',
        'if (next && maxN && curN > (this.__auPage || 0) && curN < maxN) { this.__auPage = curN; this.res = res; return {loop: next[1]}; }',
        'delete this.__auPage; delete this.res;',
        'return res;'
    ];
    if (albumBranch.test(res)) {
        return res.replace(albumBranch, [
            "if($[1]==='albums'){",
            ' ' + MD_ART_PAG_MARK,
            ' let res = this.res || [];',
            " [...$._.matchAll(/data-src=\"([^\"]+)/g)].forEach(i=>res.push([i[1].endsWith('/full') ? i[1] : getVid(i[1])]));",
            ...loop.map((l) => ' ' + l),
            '}'
        ].join('\n'));
    }
    const tail = '\nreturn res;';
    if (res.indexOf('let res = [];') === -1 || res.slice(-tail.length) !== tail) {
        console.warn(manifest.name + ': sieve rule "ArtUntamed" changed shape; pagination patch skipped');
        return res;
    }
    return res.slice(0, -tail.length).replace('let res = [];', 'let res = this.res || [];') + [
        '',
        MD_ART_PAG_MARK,
        ...loop
    ].join('\n');
}

function hardenSieveRes(ruleName, res) {
    if (typeof res !== 'string') return res;
    if (/^ArtUntamed\b/.test(ruleName)) {
        const patched = hardenArtUntamedPagination(res);
        if (patched !== res) console.info(manifest.name + ': sieve rule "' + ruleName + '" patched to follow album pagination');
        res = patched;
    }
    // 2026-11-29 (e-hentai: "the popup opens another gallery"): the rule's
    // pagination arrow was the first `&gt;` link on the page, and on current
    // e-hentai that arrow points at the CURRENT page (?p=1 on page 1) or at
    // gallery navigation (?nw=session) — the album then repeated page 1 or
    // appended the next gallery's images. Only a page-number link of the same
    // gallery, ABOVE the current page, may continue the chain.
    // The live sieve names this rule "E-Hentai|Exhentai" (the packaged seed
    // still says "-x-q-p"), so match the family prefix.
    if (/^E-Hentai\|Exhentai/.test(ruleName)) {
        res = hardenEhentaiChainState(res);
        res = hardenEhentaiNextpage(res);
    }
    const patches = MD_SIEVE_RES_PATCHES[ruleName];
    if (!patches || typeof res !== 'string') return res;
    if (res.indexOf(MD_SIEVE_RES_MARK) !== -1) return res; // already hardened
    let patched = res;
    for (const p of patches) {
        if (patched.indexOf(p[0]) === -1) {
            console.warn(manifest.name + ': sieve hardening (D-1) NOT applied to ' + ruleName
                + ' — the rule text changed upstream; re-check the sync-XHR guard in data/sieve.json');
            return res;
        }
        patched = patched.replace(p[0], p[1]);
    }
    console.info(manifest.name + ': sieve rule "' + ruleName + '" hardened (D-1): a failed gallery page no longer aborts the album');
    return patched;
}

function cacheSieve(newSieve) {
    if (typeof newSieve === "string") newSieve = JSON.parse(newSieve);
    else newSieve = JSON.parse(JSON.stringify(newSieve));
    const cachedSieve = [];
    cachedSieveRes = [];

    for (var ruleName in newSieve) {
        var rule = newSieve[ruleName];
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
            console.warn(`Skipping sieve rule ${ruleName}: not an object`);
            continue;
        }
        if (rule.link != null && typeof rule.link !== 'string') {
            console.warn(`Skipping sieve rule ${ruleName}: link is not a string`);
            continue;
        }
        if (rule.img != null && typeof rule.img !== 'string') {
            console.warn(`Skipping sieve rule ${ruleName}: img is not a string`);
            continue;
        }
        if ((!rule.link && !rule.img) || (rule.img && !rule.to && !rule.res)) continue;
        try {
            if (rule.off) throw ruleName + " is off";

            if (rule.link && typeof rule.link === 'string' && !isSafeRegex(rule.link)) {
                console.warn(`Skipping potentially dangerous regex in rule ${ruleName} (link)`);
                continue;
            }
            if (rule.img && typeof rule.img === 'string' && !isSafeRegex(rule.img)) {
                console.warn(`Skipping potentially dangerous regex in rule ${ruleName} (img)`);
                continue;
            }
            try {
                if (rule.link) new RegExp(rule.link, rule.ci && rule.ci & 1 ? 'i' : '');
                if (rule.img) new RegExp(rule.img, rule.ci && rule.ci & 2 ? 'i' : '');
            } catch (e) {
                console.warn(`Skipping sieve rule ${ruleName}: invalid regex`);
                continue;
            }

            if (rule.res)
                if (/^:\n/.test(rule.res)) {
                    rule.res = hardenSieveRes(ruleName, rule.res); // D-1
                    cachedSieveRes[cachedSieve.length] = rule.res.slice(2);
                    rule.res = 1;
                } else {
                    if (rule.res.indexOf("\n") > -1) {
                        var lines = rule.res.split(/\n+/);
                        rule.res = RegExp(lines[0], "i");
                        if (lines[1]) rule.res = [rule.res, RegExp(lines[1], "i")];
                    } else rule.res = RegExp(rule.res, "i");
                    cachedSieveRes[cachedSieve.length] = rule.res;
                    rule.res = true;
                }
        } catch (ex) {
            if (typeof ex === "object") console.error(ruleName, rule, ex);
            else console.info(ex);
            continue;
        }
        if (rule.to && rule.to.indexOf("\n") > 0 && rule.to.indexOf(":\n") !== 0) rule.to = rule.to.split("\n");
        delete rule.note;
        cachedSieve.push(rule);
    }
    cachedPrefs.sieve = cachedSieve;
}

function mdBumpSieveRev() {
    sieveRev++;
    cfg.set({ sieveRev: sieveRev }).catch(function () { });
}

// onInstalled (an extension (re)load) and the boot-time updatePrefs() both
// reconcile this menu. Two interleaved remove->create transactions end as
// "Cannot create item with duplicate id ignore-element" (live 2026-10-22: two
// such errors on every reload) because the second create runs after the first
// item has landed. Serialize the whole transaction and consume the create
// callback's lastError — a duplicate id then simply means the item is right.
let ignoreMenuSync = Promise.resolve();

function toggleIgnoreElementMenu(enabled) {
    ignoreMenuSync = ignoreMenuSync.then(() => syncIgnoreElementMenu(enabled)).catch(() => {});
    return ignoreMenuSync;
}

function syncIgnoreElementMenu(enabled) {
    if (!chrome.contextMenus) return Promise.resolve();

    enabled ??= cachedPrefs?.hz?.grantUrlsEnabled !== false;

    return new Promise((resolve) => {
        let settled = false;
        const done = () => { if (!settled) { settled = true; resolve(); } };
        const create = () => {
            try {
                chrome.contextMenus.create({
                    id: "ignore-element",
                    title: _("IGNORE_ELEMENT"),
                    contexts: ["page", "link", "image", "video", "audio", "editable"]
                }, function () {
                    // "duplicate id" = another reconcile already created it.
                    void chrome.runtime.lastError;
                    done();
                });
            } catch (e) { done(); }
        };
        try {
            chrome.contextMenus.remove("ignore-element", function () {
                // "Cannot find menu item" is the normal first run.
                void chrome.runtime.lastError;
                if (enabled) create(); else done();
            });
        } catch (e) { done(); }
    });
}

let prefsMutex = Promise.resolve();
let mdDefaultsCache = null;
let mdDefaultsLoading = null;
async function mdGetDefaults() {
    if (!mdDefaultsCache) {
        if (!mdDefaultsLoading) {
            mdDefaultsLoading = fetch("/data/defaults.json")
                .then(function (r) {
                    if (!r || !r.ok) throw new Error("defaults.json HTTP " + (r && r.status));
                    return r.json();
                })
                .then(function (data) {
                    if (!data || typeof data !== "object" || Array.isArray(data)) {
                        throw new Error("Invalid defaults.json");
                    }
                    mdDefaultsCache = data;
                    return data;
                })
                .catch(function (e) {
                    mdDefaultsLoading = null;
                    throw e;
                });
        }
        await mdDefaultsLoading;
    }
    // Callers merge and write these values: never hand out the shared cache.
    return JSON.parse(JSON.stringify(mdDefaultsCache));
}
// Resolves when the boot-time updatePrefs() has cached the sieve. initTab and
// the first resolve wait on it instead of answering with empty prefs (F-19) or
// dereferencing an absent sieve (F-02).
let prefsReady = null;
function mdPrefOwn(prefs, key) {
    return Object.prototype.hasOwnProperty.call(prefs, key);
}

function mdPrefScalar(prefs, storedPrefs, defaults, key) {
    let value = mdPrefOwn(prefs, key)
        ? prefs[key]
        : (storedPrefs[key] !== undefined ? storedPrefs[key] : defaults[key]);
    if (typeof value !== typeof defaults[key]) {
        value = defaults[key];
    }
    return value;
}

function mdPrefArray(prefs, storedPrefs, defaults, key) {
    const value = mdPrefOwn(prefs, key)
        ? prefs[key]
        : (storedPrefs[key] !== undefined ? storedPrefs[key] : defaults[key]);
    return Array.isArray(value) ? value : defaults[key];
}

// --- YouTube player fetch (background) + tab-scoped CORS DNR ---
const MD_YT_PLAYER_RULE_ID = 9501;
const MD_YT_MSE_RULE_BASE = 9510;
const MD_YT_MSE_RULE_SLOTS = 32;
const MD_YT_PLAYER_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const MD_YT_PLAYER_CLIENT = {
    clientName: "VISIONOS", clientVersion: "1.02", deviceMake: "Apple",
    deviceModel: "RealityDevice17,1",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    osName: "visionOS", osVersion: "26.5.23O471"
};
var mdYtPlayerCache = new Map();
var mdYtVisitorData = "";
var mdYtPlayerQueue = Promise.resolve();
var mdYtMseRules = new Map();
var mdYtMseSlots = new Set();
var mdYtDnrBootPromise = null;

function mdYtDnrRemove(ids) {
    if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) return Promise.resolve();
    try {
        return chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids }).catch(function () { });
    } catch (_) { return Promise.resolve(); }
}
function mdYtDnrReady() {
    if (!mdYtDnrBootPromise) {
        mdYtDnrBootPromise = (async function () {
            // The player request header rule is ephemeral: remove a leftover
            // from a worker that died mid-fetch.
            await mdYtDnrRemove([MD_YT_PLAYER_RULE_ID]);
            // Tab-scoped MSE rules must survive SW suspension (an open popup
            // keeps fetching segments without waking the worker): re-adopt live
            // rules from the session store and drop only dead-tab leftovers.
            if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.getSessionRules) return;
            let rules = [], tabs = [];
            try { rules = await chrome.declarativeNetRequest.getSessionRules(); } catch (_) { return; }
            try { tabs = await chrome.tabs.query({}); } catch (_) { tabs = null; }
            const liveTabs = tabs ? new Set(tabs.map((t) => t.id)) : null;
            const stale = [];
            for (const rule of rules || []) {
                if (!rule || rule.id < MD_YT_MSE_RULE_BASE || rule.id >= MD_YT_MSE_RULE_BASE + MD_YT_MSE_RULE_SLOTS) continue;
                const c = rule.condition || {};
                const tabId = Array.isArray(c.tabIds) && c.tabIds.length === 1 ? c.tabIds[0] : null;
                const origin = rule.action?.responseHeaders?.find?.((h) => String(h.header || "").toLowerCase() === "access-control-allow-origin")?.value || "";
                if (tabId == null || origin !== "*" || (liveTabs && !liveTabs.has(tabId)) || mdYtMseSlots.has(rule.id - MD_YT_MSE_RULE_BASE)) {
                    stale.push(rule.id);
                    continue;
                }
                mdYtMseSlots.add(rule.id - MD_YT_MSE_RULE_BASE);
                mdYtMseRules.set(tabId, { slot: rule.id - MD_YT_MSE_RULE_BASE, ruleId: rule.id });
            }
            if (stale.length) await mdYtDnrRemove(stale);
        })().catch(function () { });
    }
    return mdYtDnrBootPromise;
}
function mdYtDnrResetAll() {
    mdYtMseRules.clear();
    mdYtMseSlots.clear();
    mdYtPlayerCache.clear();
    mdYtVisitorData = "";
    const ids = [MD_YT_PLAYER_RULE_ID];
    for (let i = 0; i < MD_YT_MSE_RULE_SLOTS; i++) ids.push(MD_YT_MSE_RULE_BASE + i);
    return mdYtDnrRemove(ids);
}
function mdYtPlayerFetchOnce(videoId, visitor) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 9000);
    const headers = { "Content-Type": "application/json" };
    if (visitor) headers["X-Goog-Visitor-Id"] = visitor;
    const body = JSON.stringify({
        context: { client: MD_YT_PLAYER_CLIENT },
        videoId: videoId,
        contentCheckOk: true,
        racyCheckOk: true
    });
    return fetch("https://www.youtube.com/youtubei/v1/player?imagus&key=" + MD_YT_PLAYER_KEY, {
        method: "POST", headers: headers, body: body, signal: ctrl.signal
    }).then(function (resp) {
        return resp.text().then(function (text) {
            let json = null;
            try { json = JSON.parse(text); } catch (_) { }
            return { status: resp.status, json: json };
        });
    }).finally(function () { clearTimeout(timer); });
}
async function mdYtPlayerRequest(videoId) {
    if (typeof videoId !== "string" || !/^[0-9A-Za-z_-]{11}$/.test(videoId)) {
        return { ok: false, error: "Invalid video id" };
    }
    const cached = mdYtPlayerCache.get(videoId);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return { ok: true, player: cached.player };
    await mdYtDnrReady();
    if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) {
        return { ok: false, error: "declarativeNetRequest unavailable" };
    }
    const rule = {
        id: MD_YT_PLAYER_RULE_ID, priority: 1,
        action: {
            type: "modifyHeaders",
            requestHeaders: [
                { header: "Origin", operation: "set", value: "https://www.youtube.com" },
                { header: "Referer", operation: "set", value: "https://www.youtube.com/" }
            ]
        },
        condition: {
            urlFilter: "||www.youtube.com/youtubei/v1/player",
            resourceTypes: ["xmlhttprequest"],
            tabIds: [-1] // SW/non-tab requests only; page requests are not modified
        }
    };
    let installed = false;
    try {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [MD_YT_PLAYER_RULE_ID], addRules: [rule] });
        installed = true;
        const usedVisitor = mdYtVisitorData;
        const first = await mdYtPlayerFetchOnce(videoId, usedVisitor);
        let json = first.json;
        if (!json || (json.playabilityStatus && json.playabilityStatus.status !== "OK")) {
            const freshVisitor = json && json.responseContext && json.responseContext.visitorData;
            if (freshVisitor) mdYtVisitorData = freshVisitor;
            if (mdYtVisitorData && (!usedVisitor || mdYtVisitorData !== usedVisitor)) {
                const second = await mdYtPlayerFetchOnce(videoId, mdYtVisitorData);
                if (second.json) json = second.json;
            }
        }
        if (!json || typeof json !== "object") {
            return { ok: false, error: "YouTube player returned non-JSON (HTTP " + first.status + ")" };
        }
        if (json.responseContext && json.responseContext.visitorData && !mdYtVisitorData) {
            mdYtVisitorData = json.responseContext.visitorData;
        }
        if (json.playabilityStatus && json.playabilityStatus.status === "OK") {
            mdYtPlayerCache.set(videoId, { at: Date.now(), player: json });
            if (mdYtPlayerCache.size > 24) mdYtPlayerCache.delete(mdYtPlayerCache.keys().next().value);
        }
        return { ok: true, player: json };
    } catch (e) {
        return { ok: false, error: (e && e.message) || String(e) };
    } finally {
        if (installed) { try { await mdYtDnrRemove([MD_YT_PLAYER_RULE_ID]); } catch (_) { } }
    }
}
function mdYtPlayerMessage(msg, sendResponse) {
    const reply = function (r) { try { if (typeof sendResponse === "function") sendResponse(r); } catch (_) { } };
    const run = mdYtPlayerQueue.catch(function () { }).then(function () {
        return mdYtPlayerRequest(msg && msg.videoId);
    });
    mdYtPlayerQueue = run.catch(function () { });
    run.then(reply, function (e) { reply({ ok: false, error: (e && e.message) || String(e) }); });
}
function mdYtMseCleanupTab(tabId) {
    const entry = mdYtMseRules.get(tabId);
    if (!entry) return;
    mdYtMseRules.delete(tabId);
    mdYtMseSlots.delete(entry.slot);
    mdYtDnrRemove([entry.ruleId]);
}
async function mdYtMseDnrMessage(msg, sender, sendResponse) {
    const reply = function (r) { try { if (typeof sendResponse === "function") sendResponse(r); } catch (_) { } };
    const tabId = sender && sender.tab && sender.tab.id;
    if (tabId == null) return reply({ ok: false, error: "No tab for YouTube DNR rule" });
    await mdYtDnrReady();
    if (!msg || !msg.enabled) {
        mdYtMseCleanupTab(tabId);
        return reply({ ok: true });
    }
    let origin = String(msg.origin || (sender && sender.origin) || "");
    if (!/^https?:\/\/[^\s/]+$/i.test(origin)) return reply({ ok: false, error: "Invalid page origin" });
    if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) {
        return reply({ ok: false, error: "declarativeNetRequest unavailable" });
    }
    let entry = mdYtMseRules.get(tabId);
    let slot, ruleId;
    if (entry) {
        return reply({ ok: true });
    } else {
        for (let i = 0; i < MD_YT_MSE_RULE_SLOTS; i++) {
            if (!mdYtMseSlots.has(i)) { slot = i; break; }
        }
        if (slot == null) return reply({ ok: false, error: "No free YouTube DNR slot" });
        ruleId = MD_YT_MSE_RULE_BASE + slot;
    }
    const rule = {
        id: ruleId, priority: 1,
        action: {
            type: "modifyHeaders",
            responseHeaders: [
                // Wildcard covers the Origin: null sent on cross-origin googlevideo
                // redirects (cms_redirect); requests are uncredentialed.
                { header: "Access-Control-Allow-Origin", operation: "set", value: "*" }
            ]
        },
        condition: {
            requestDomains: ["googlevideo.com"],
            resourceTypes: ["xmlhttprequest"],
            tabIds: [tabId]
        }
    };
    try {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId], addRules: [rule] });
        mdYtMseSlots.add(slot);
        mdYtMseRules.set(tabId, { slot: slot, ruleId: ruleId });
        reply({ ok: true });
    } catch (e) {
        reply({ ok: false, error: (e && e.message) || String(e) });
    }
}

function mdNormalizeSieveInput(value) {
    if (!value) return { present: false, value: null };
    try {
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Sieve format must be an object");
        }
        return { present: true, value: parsed };
    } catch (e) {
        return { error: new Error("Invalid sieve format"), detail: e };
    }
}

async function openEditSiteRule(tabUrl) {
    let domain = "";
    try {
        const hostname = new URL(tabUrl).hostname.toLowerCase().replace(/\.+$/, "");
        domain = hostname.replace(/^www\./, "").split(".")[0];
    } catch {}

    let url = `${chrome.runtime.getURL("options/options.html")}#sieve`;
    if (domain) {
        url += `?filter=${encodeURIComponent(domain)}&expand=1`;
    }
    const { screen } = await chrome.storage.local.get("screen");
    const pos = screen ? {
        left: screen.availLeft + Math.round(screen.availWidth / 2),
        top: screen.availTop,
        width: Math.round(screen.availWidth / 2),
        height: screen.availHeight
    } : {};
    chrome.windows.create({ type: "popup", url, ...pos });
}

async function updatePrefs(prefs, callback) {
    prefs = prefs || {};
    let saveError = null;
    const sieveInput = mdNormalizeSieveInput(prefs.sieve);
    if (sieveInput.error) {
        console.warn(manifest.name + ": invalid sieve save rejected:", (sieveInput.detail && sieveInput.detail.message) || sieveInput.error);
        if (typeof callback === "function") callback(sieveInput.error);
        return sieveInput.error;
    }
    const hasIncomingSieve = sieveInput.present;
    const parsedSieve = sieveInput.value;
    if (!sieveRev) {
        try { sieveRev = Number((await cfg.get("sieveRev")).sieveRev) || 0; } catch (_) { }
    }

    // The read-merge-write is one transaction: two concurrent savePrefs used to
    // read the same old storage and the later write silently reverted the other
    // change (A-01). updateSieve() stays OUTSIDE this queue — it calls
    // updatePrefs({sieve}) and would otherwise wait on itself.
    await (prefsMutex = prefsMutex.then(async () => {
        let defaults = await mdGetDefaults();
        let storedPrefs = await cfg.get(Object.keys(defaults));
        let newPrefs = {};
        let changes = {};
        // The compiled sieve is not a defaults key, so `cachedPrefs = newPrefs`
        // below drops it. Keep the previous array and put it back in the same
        // synchronous step - a resolve that arrives before the post-mutex
        // storage read must still see a sieve (F-02).
        const prevSieve = cachedPrefs && cachedPrefs.sieve;

        // LEGACY-KEYS: migrate old single-key `keys` to keybindings overrides.
        if (prefs.keys && typeof prefs.keys === "object") {
            changes.keys = prefs.keys;
            if (prefs.keybindings === undefined) prefs.keybindings = LegacyKeys.toOverrides(prefs.keys);
        } else if (prefs.keybindings === undefined && storedPrefs.keybindings === undefined) {
            const { keys: storedKeys } = await cfg.get("keys");
            if (storedKeys) prefs.keybindings = LegacyKeys.toOverrides(storedKeys);
        }

        for (let key in defaults) {
            let isChanged = false;
            if (key === "keybindings") {
                newPrefs[key] = Keybindings.sanitizeOverrides(prefs[key] ?? storedPrefs[key] ?? defaults[key]);
                isChanged = true;
            } else if (typeof defaults[key] === "object") {
                isChanged = true;
                if (Array.isArray(defaults[key])) {
                    newPrefs[key] = mdPrefArray(prefs, storedPrefs, defaults, key);
                } else {
                    newPrefs[key] = Object.assign({}, defaults[key], storedPrefs[key], prefs[key]);
                    for (let subKey in defaults[key]) {
                        if (newPrefs[key][subKey] === undefined ||
                            typeof newPrefs[key][subKey] !== typeof defaults[key][subKey])
                        {
                            newPrefs[key][subKey] =
                                cachedPrefs?.[key]?.[subKey] !== undefined
                                ? cachedPrefs[key][subKey]
                                : defaults[key][subKey];
                        }
                    }
                }
            } else {
                let value = mdPrefScalar(prefs, storedPrefs, defaults, key);
                if (!cachedPrefs || cachedPrefs[key] !== value) {
                    isChanged = true;
                }
                newPrefs[key] = value;
            }
            if (isChanged || storedPrefs[key] === undefined) {
                changes[key] = newPrefs[key];
            }
        }

        const grants = Array.isArray(newPrefs.grants) ? newPrefs.grants : [];
        const processedGrants = [];
        for (let i = 0; i < grants.length; ++i) {
            const grant = grants[i];
            if (!grant || typeof grant.op !== "string" || typeof grant.url !== "string") continue;
            if (grant.op === ";" || grant.op.length < 1 || grant.op.length > 2 || !grant.url) continue;
            if (grant.op.length === 2) {
                try {
                    new RegExp(grant.url, "i");
                } catch (e) {
                    console.warn(manifest.name + ": invalid grant regex skipped: " + grant.url);
                    continue;
                }
            }
            processedGrants.push({ op: grant.op, url: grant.url });
        }
        newPrefs.grants = processedGrants;

        cachedPrefs = newPrefs;
        // Install the sieve before the first await of this transaction: a
        // resolve arriving here must never see the new prefs without a sieve.
        // cacheSieve writes the compiled array onto cachedPrefs, so it has to
        // run after the swap; it used to run after an await, which is the F-02
        // window.
        if (hasIncomingSieve) {
            changes.sieve = parsedSieve;
            cacheSieve(changes.sieve);
            mdBumpSieveRev();
        } else if (prevSieve) {
            cachedPrefs.sieve = prevSieve;
        }
        await toggleIgnoreElementMenu(newPrefs?.hz?.grantUrlsEnabled);
        await cfg.set(changes);
    }).catch(err => {
        saveError = err;
        console.error('updatePrefs storage error:', err);
    }));

    if (!hasIncomingSieve && !cachedPrefs.sieve) {
        const data = await cfg.get("sieve");
        if (!data?.sieve) {
            await updateSieve(false);
        } else {
            cacheSieve(data.sieve);
            mdBumpSieveRev();
        }
    }
    if (typeof callback === "function") {
        callback(saveError);
    }
    return saveError;
}

function onMessage(message, sender, sendResponse) {
    return handleMessage(message, sender, sendResponse);
}

// --- Resolve-time WAF fallback (2026-11-30) ---------------------------------
// A cross-origin fetch from the worker carries no page cookies and cannot run
// the challenge script; rule34 answers 403 to it while the page itself loads
// (measured on the fixed pool 59638: worker 403 / page fetch 200 + og:image).
// The fallback asks the initiating tab for the same URL and returns its body
// to the SAME rule. Same-origin only: the tab must never become a proxy.
// Diagnostics: a counter in the Saved Log's scan block.
var mdResolveFallbacks = 0;
function mdRecordResolveFallback(url) {
    mdResolveFallbacks++;
    // Throttled: one line at the first fallback, then every 25th, so a scan
    // that falls back on every post does not flood the console/log.
    if (mdResolveFallbacks === 1 || mdResolveFallbacks % 25 === 0) {
        console.info(chrome.runtime.getManifest().name + ": resolve fetch fell back to the page (#" + mdResolveFallbacks + "): " + String(url).slice(0, 120));
    }
}

// Per-URL page-body memo (2026-11-30, rule34 429 CAPTCHA): the walk resolves
// the same post page from several elements (anchor + thumbnail) and the retry
// repeats a failed page. Measured on a pixiv listing: 107 page fetches for 48
// artworks; every repeat also burns a rate-limit slot. The body is kept briefly
// (2 min, 200 entries) — a page's markup for a rule does not change that fast.
var MD_RESOLVE_BODY_TTL_MS = 120000;
var MD_RESOLVE_BODY_MAX = 200;
// Memory guards, not content limits: an oversized body is simply not cached
// (the resolve still uses it), and the oldest entries are evicted when the
// cache budget is reached. body.length is UTF-16 code units, so *2 is the
// conservative byte estimate for a JS string.
var MD_RESOLVE_BODY_MAX_BYTES = 2 * 1024 * 1024;
var MD_RESOLVE_CACHE_BYTES = 32 * 1024 * 1024;
var mdResolveBodyBytes = 0;
var mdResolveBodyCache = new Map();
function mdResolveBodyGet(url) {
    const hit = mdResolveBodyCache.get(url);
    if (!hit) return null;
    if (Date.now() - hit.ts > MD_RESOLVE_BODY_TTL_MS) {
        mdResolveBodyBytes -= hit.bytes || 0;
        mdResolveBodyCache.delete(url);
        return null;
    }
    return hit.body;
}
function mdResolveBodySet(url, body) {
    if (typeof body !== "string" || !body) return;
    const bytes = body.length * 2;
    if (bytes > MD_RESOLVE_BODY_MAX_BYTES) return;
    const old = mdResolveBodyCache.get(url);
    if (old) {
        mdResolveBodyBytes -= old.bytes || 0;
        mdResolveBodyCache.delete(url);
    }
    while (mdResolveBodyCache.size >= MD_RESOLVE_BODY_MAX
        || (mdResolveBodyBytes + bytes > MD_RESOLVE_CACHE_BYTES && mdResolveBodyCache.size)) {
        const oldest = mdResolveBodyCache.keys().next().value;
        if (oldest === undefined) break;
        const prev = mdResolveBodyCache.get(oldest);
        mdResolveBodyBytes -= prev ? (prev.bytes || 0) : 0;
        mdResolveBodyCache.delete(oldest);
    }
    if (mdResolveBodyBytes < 0) mdResolveBodyBytes = 0;
    mdResolveBodyCache.set(url, { ts: Date.now(), body, bytes });
    mdResolveBodyBytes += bytes;
}
function mdResPatternFor(pattern, params) {
    if (pattern instanceof RegExp) {
        const source = pattern.source;
        if (!source.includes("$")) return pattern;
        const count = params && typeof params.length === "number" ? params.length : 0;
        if (!count) return pattern;
        const group = RegExp("([^\\\\]?)\\$(" + Array.from({ length: count }, (_, i) => i).join("|") + ")", "g");
        if (!group.test(source)) return pattern;
        group.lastIndex = 0;
        const replaced = source.replace(group, (match, pre, idx) => {
            const index = Number(idx);
            if (index < count && pre !== "\\") {
                const val = params[index];
                return pre + (val ? String(val).replace(/[/\\^$-.+*?|(){}[\]]/g, "\\$&") : "");
            }
            return match;
        });
        if (replaced === source) return pattern;
        try { return new RegExp(replaced, pattern.flags); } catch (_) { return pattern; }
    }
    if (typeof pattern === "string" && pattern.includes("$") && params && params.length) {
        const count = params.length;
        const group = RegExp("([^\\\\]?)\\$(" + Array.from({ length: count }, (_, i) => i).join("|") + ")", "g");
        if (!group.test(pattern)) return pattern;
        group.lastIndex = 0;
        return pattern.replace(group, (match, pre, idx) => {
            const index = Number(idx);
            if (index < count && pre !== "\\") {
                const val = params[index];
                return pre + (val ? String(val).replace(/[/\\^$-.+*?|(){}[\]]/g, "\\$&") : "");
            }
            return match;
        });
    }
    return pattern;
}

var mdFetchPagePending = new Map();
var mdFetchPageSeq = 0;
var MD_FETCH_PAGE_ANSWER_MS = 16000;

function mdFetchViaTab(sender, url, postData) {
    let target, page;
    try {
        target = new URL(url);
        page = new URL((sender && sender.tab && sender.tab.url) || "");
    } catch (_) {
        return Promise.resolve(null);
    }
    if (!sender || !sender.tab || sender.tab.id == null) return Promise.resolve(null);
    if (target.origin !== page.origin) return Promise.resolve(null);
    if (!/^https?:$/.test(target.protocol)) return Promise.resolve(null);
    const tabId = sender.tab.id;
    const frameId = sender.frameId || 0;
    const reqId = "fp:" + (++mdFetchPageSeq) + ":" + Date.now() + ":" + Math.random().toString(36).slice(2);
    return new Promise(function (resolve) {
        let settled = false;
        let timer = null;
        const finish = function (value) {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            const pending = mdFetchPagePending.get(reqId);
            if (pending && pending.finish === finish) mdFetchPagePending.delete(reqId);
            resolve(value && value.ok && typeof value.body === "string" ? value.body : null);
        };
        timer = setTimeout(function () { finish(null); }, MD_FETCH_PAGE_ANSWER_MS);
        mdFetchPagePending.set(reqId, { tabId: tabId, frameId: frameId, finish: finish });
        let sending;
        try {
            sending = mdSendToContent(tabId, {
                cmd: "mdFetchPage",
                reqId: reqId,
                url: target.href,
                method: postData ? "POST" : "GET",
                postData: postData || null,
            }, { frameId: frameId });
        } catch (_) {
            finish(null);
            return;
        }
        Promise.resolve(sending).then(function (r) {
            // Chrome runtime.sendMessage answers directly; the user-script port
            // path returns undefined here and resolves in handleMessage below.
            if (r && typeof r === "object" && "ok" in r) finish(r);
        }).catch(function () { finish(null); });
    });
}

// --- Generic gallery cross-domain page fetch (opt-in, exp/generic-albums) ----
// The content resolver reads a page behind a thumbnail with the page's own
// fetch when it is same-origin. A thumbnail may link to another site, where
// the content script is CORS-bound but the worker is not (host permissions).
// Deliberately cookieless: this reads public pages, it is not a proxy for the
// user's sessions. A login-gated cross-domain gallery simply yields no album.
// shortcut: any http(s) host is allowed, including LAN/localhost - home
// galleries are legitimate and the body never reaches the page. Add an
// IP-range guard if this ever accepts URLs from outside our content script.
var MD_GENERIC_FETCH_MS = 8000;
var MD_GENERIC_FETCH_MAX = 8 * 1024 * 1024;
function mdIsPrivateHost(host) {
    const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return false;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (v4) {
        const a = +v4[1], b = +v4[2];
        return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
            || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    }
    return h === '::1' || /^f[cd][0-9a-f]{2}:/i.test(h) || /^fe80:/i.test(h);
}

function mdGenericFetch(url, pageUrl) {
    return new Promise((resolve) => {
        let u;
        try { u = new URL(url); } catch (_) { resolve({ ok: false, reason: "bad-url" }); return; }
        if (!/^https?:$/.test(u.protocol)) { resolve({ ok: false, reason: "bad-scheme" }); return; }
        if (mdIsPrivateHost(u.hostname)) {
            // A public page must not make the worker probe the user's LAN
            // (blind SSRF). A page that is itself private (home gallery) may
            // still link to another private host. DNS/redirect rebinding is
            // still open; this is the cheap, feature-preserving guard.
            let pageHost = '';
            try { pageHost = new URL(String(pageUrl || '')).hostname; } catch (_) { }
            if (!mdIsPrivateHost(pageHost)) { resolve({ ok: false, reason: "private-host" }); return; }
        }
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), MD_GENERIC_FETCH_MS);
        fetch(u.href, { credentials: "omit", signal: ctl.signal })
            .then((r) => {
                if (!r.ok) return { ok: false, status: r.status, reason: "http-" + r.status };
                const len = Number(r.headers.get("Content-Length") || 0);
                if (len > MD_GENERIC_FETCH_MAX) { return { ok: false, status: r.status, reason: "too-big" }; }
                return readBodyCapped(r, MD_GENERIC_FETCH_MAX).then((capped) => {
                    if (capped.tooLarge) return { ok: false, status: r.status, reason: "too-big" };
                    if (!capped.blob) return { ok: false, status: r.status, reason: capped.error || "no-body" };
                    return capped.blob.text().then((body) => ({ ok: true, status: r.status, body }));
                });
            })
            .then((r) => { clearTimeout(timer); resolve(r); })
            .catch((e) => { clearTimeout(timer); resolve({ ok: false, reason: String((e && e.name) || e) }); });
    });
}

function handleMessage(message, sender, sendResponse) {
    let msg, context;
    if (sender === null) {
        msg = message;
    } else {
        context = { msg: message, origin: sender.url, postMessage: sendResponse };
        msg = context.msg;
    }
    if (!msg.cmd) return;

    if (msg.cmd === "mdFetchPageResult") {
        const pending = msg.reqId != null ? mdFetchPagePending.get(msg.reqId) : null;
        if (pending && sender && sender.tab && sender.tab.id === pending.tabId
            && (sender.frameId || 0) === pending.frameId) {
            pending.finish(msg.result);
        }
        if (typeof sendResponse === "function") sendResponse({});
        return;
    }

    switch (msg.cmd) {
        case "hello": {
            initTab(sender, sendResponse);
            return true; // initTab is async on a cold worker
        }
        case "toggle":
            toggleTab(sender.tab);
            break;

        case "ignore_url":
            grantUrlAdd(msg.grantString);
            break;

        case "deinit_tabs":
            deinitTabs();
            break;

        case "from_frame":
            if (!sender || !sender.tab || sender.tab.id == null) break;
            msg.frameId = sender.frameId || 0;
            mdSendToContent(sender.tab.id, msg, { frameId: 0 }).catch(() => {});
            break;

        case "to_frame":
            if (!sender || !sender.tab || sender.tab.id == null) break;
            mdSendToContent(sender.tab.id, msg, { frameId: msg.frameId }).catch(() => {});
            break;

        case "cfg_get":
            if (!Array.isArray(msg.keys)) {
                msg.keys = [msg.keys];
            }
            cfg.get(msg.keys, function (data) {
                context.postMessage({ cfg: data });
            });
            return true;
        case "cfg_del":
            if (!Array.isArray(msg.keys)) {
                msg.keys = [msg.keys];
            }
            cfg.remove(msg.keys);
            break;
        case "getLocaleList":
            fetch("/data/locales.json")
                .then((resp) => resp.text())
                .then(function (resp) {
                    context.postMessage(resp);
                });
            return true;
        case "savePrefs":
            updatePrefs(msg.prefs, function (err) {
                context.postMessage(err ? { error: err.message || String(err) } : {});
                // Every da pref is read by the content at scan start (album mode,
                // generic detection and its cap, sizes...). Broadcast the whole
                // block, not just albumMode: a cap changed in the popup used to
                // reach no open tab until the page was reloaded.
                if (!err && msg.prefs && msg.prefs.da && typeof msg.prefs.da === "object") {
                    const da = msg.prefs.da;
                    chrome.tabs.query({ url: "<all_urls>" }).then(function (tabs) {
                        tabs.forEach(function (tab) {
                            mdSendToContent(tab.id, { cmd: "prefsChanged", da: da }).catch(function () { });
                        });
                    }).catch(function () { });
                }
            }).catch(function (e) {
                context.postMessage({ error: (e && e.message) || "Save failed" });
            });
            return true;
        case "update_sieve":
            updateSieve(msg.local, 0, false, true).then(context.postMessage);
            return true;
        case "loadScripts":
            registerContentScripts();
            break;
        case "download":
            // Fix E: hotlink CDNs (i.pximg.net) 403 SW-initiated downloads
            // — declarativeNetRequest session rules substitute the Referer
            // the gate wants. Best-effort, registry-scoped (md-dnr.js).
            // handleMessage is sync (returns true to hold the channel);
            // fire-and-forget ensure here, and the authoritative gate is
            // in the alterDownload interrupt hook (onChanged below) which
            // re-ensures + retries once before giving up.
            mdDnrEnsureForTask(msg);
            download(msg, sender.tab, sendResponse);
            return true;
        case "history": {
            if (!(chrome.extension?.inIncognitoContext || sender?.tab?.incognito)
                && typeof msg.url === "string" && msg.url) {
                if (msg.manual) {
                    chrome.history.getVisits({ url: msg.url }, function (hv) {
                        chrome.history[(hv.length ? "delete" : "add") + "Url"]({ url: msg.url });
                    });
                } else {
                    chrome.history.addUrl({ url: msg.url });
                }
            }
            if (typeof sendResponse === "function") sendResponse({});
            return;
        }
        case "options":
            chrome.runtime.openOptionsPage();
            break;
        case "edit_site_rule":
            openEditSiteRule(sender.tab?.url);
            break;

        case "get_file":
            fetch(`${chrome.runtime.getURL(message.file)}`)
                .then(r => r.text())
                .then(text => sendResponse(text))
                .catch(() => {});   // Audit N-23: no unhandled rejection on 404/network error
            return true;

        case "transform_to_async":
            Promise.resolve(asyncRequest || asyncRequestReady).then(function (requestCode) {
                if (!requestCode) throw new Error("Async request code not loaded");
                const code = transformToAsync(msg.code);
                sendResponse({ code: requestCode + code });
            }).catch(function (error) {
                sendResponse({ error: error.message });
            });
            return true;

        case "transform_to_async":
            try {
                if (!asyncRequest) throw new Error("Async request code not loaded");
                let code = transformToAsync(msg.code);
                sendResponse({ code: asyncRequest + code });
            } catch (error) {
                sendResponse({ error: error.message });
            }
            break;

        case "from_frame":
            // send to parent document (top-level frame)
            msg.frameId = sender.frameId;
            sendTabMessage(sender.tab.id, msg, { frameId: 0 });
            break;

        case "to_frame":
            sendTabMessage(sender.tab.id, msg, { frameId: msg.frameId });
            break;

        case "open":
            openUrl(msg, sender);
            break;
        case "ytPlayer":
            mdYtPlayerMessage(msg, sendResponse);
            return true;
        case "ytMseDnr":
            mdYtMseDnrMessage(msg, sender, sendResponse).catch(function (e) {
                try { if (typeof sendResponse === "function") sendResponse({ ok: false, error: (e && e.message) || String(e) }); } catch (_) { }
            });
            return true;
        case "resolve": {
            if (!cachedPrefs.sieve) {
                // Cold worker: wait for the boot updatePrefs instead of
                // dereferencing an absent sieve (F-02). One re-dispatch after
                // the promise; the flag prevents a loop if the cache stayed
                // empty (blocked/read error).
                if (!message._prefsWaited && prefsReady) {
                    message._prefsWaited = true;
                    prefsReady.then(
                        function () { handleMessage(message, sender, sendResponse); },
                        function () { handleMessage(message, sender, sendResponse); }
                    );
                    return true;
                }
                if (context) context.postMessage({ cmd: "resolved", id: msg.id, m: null, params: msg.params });
                return true;
            }
            if (typeof msg.sieveRev === 'number' && (msg.sieveRev | 0) !== sieveRev) {
                // The page holds an older rule array; a shifted id would run
                // the wrong rule (F-18). Send the current array once; the
                // content refreshes and retries on the next hover.
                if (context) context.postMessage({
                    cmd: "resolved", id: msg.id, m: null, params: msg.params,
                    sieveStale: true, sieveRev: sieveRev, sieve: cachedPrefs.sieve
                });
                return true;
            }
            const data = {
                cmd: "resolved",
                id: msg.id,
                m: null,
                params: msg.params,
            };
            const rule = cachedPrefs.sieve[data.params.rule.id];

            // Audit U-01: rule.id indexes the sieve cached at scan start; a
            // re-cache (weekly update / options save) can shift or drop the
            // index. Without this guard `rule.res` throws, the response is
            // never sent, and the content side waits out its timeout.
            if (!rule) {
                console.warn(chrome.runtime.getManifest().name + ": stale resolve request (rule " + data.params.rule.id + " gone — sieve re-cached?)");
                if (context) context.postMessage(data);
                return;
            }

            if (data.params.rule.req_res) {
                data.params.rule.req_res = cachedSieveRes[data.params.rule.id];
            }
            if (data.params.rule.skip_resolve) {
                data.params.url = [""];
                context.postMessage(data);
                return;
            }

            const urlParts = /([^\s]+)(?: +:(.+)?)?/.exec(msg.url);
            msg.url = urlParts[1];
            let postData = urlParts[2] || null;

            if (rule.res === 1) {
                data.m = true;
                data.params._ = "";
                data.params.url = [urlParts[1], postData];
            }

            // GEN-4: bounded (see MD_RESOLVE_FETCH_MS). The chain below already
            // answers 'no match' on failure, so an abort is a normal outcome.
            const resolveController = new AbortController();
            const resolveTimeoutId = setTimeout(() => resolveController.abort(), MD_RESOLVE_FETCH_MS);
            const resolveInflightId = mdInflightStart('resolve fetch', msg.url, MD_RESOLVE_FETCH_MS);
            const mdResolveSettled = function () {
                clearTimeout(resolveTimeoutId);
                mdInflightEnd(resolveInflightId);
            };

            const _cachedBody = postData ? null : mdResolveBodyGet(msg.url);
            const _bodyPromise = _cachedBody != null
                ? Promise.resolve(_cachedBody)
                : Promise.resolve()
                    .then(() => fetch(msg.url, {
                        method: postData ? "POST" : "GET",
                        body: postData,
                        headers: postData ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
                        signal: resolveController.signal,
                    }))
                    .then((fetchResp) => {
                        const contentType = fetchResp.headers.get("Content-Type");
                        if (/^(image|video|audio)\//i.test(contentType)) {
                            data.m = msg.url;
                            data.noloop = true;
                            console.warn(chrome.runtime.getManifest().name + ": rule " + data.params.rule.id + " matched against an image file");
                            mdResolveSettled();
                            context.postMessage(data);
                            return null;
                        }
                        if (!fetchResp.ok) {
                            if (fetchResp.status === 403) {
                                // WAF fallback (2026-11-30): a bare worker fetch
                                // is challenged by some hosts (rule34: 403 while
                                // the page itself loads). Retry the SAME url
                                // through the initiating tab, whose fetch carries
                                // the page cookies and headers, and feed its body
                                // to the same rule. Same-origin only.
                                return mdFetchViaTab(sender, msg.url, postData).then((body) => {
                                    if (body != null) {
                                        mdRecordResolveFallback(msg.url);
                                        return body;
                                    }
                                    return fetchResp.text();
                                });
                            }
                            // 429/503 is the host rate-limiting us (rule34 answers
                            // a CAPTCHA page). The body carries no result; flag it
                            // so the page does not retry the same request and turn
                            // one refusal into a cascade.
                            if (fetchResp.status === 429 || fetchResp.status === 503) {
                                data.rateLimited = true;
                            }
                        }
                        return fetchResp.text().then((body) => {
                            if (fetchResp.ok && !postData) mdResolveBodySet(msg.url, body);
                            return body;
                        });
                    });
            _bodyPromise
                .then((body) => {
                    mdResolveSettled();
                    // A challenge/rate-limit page can arrive with 200 (measured
                    // on rule34: "Rule34.xxx CAPTCHA" body, sometimes 429,
                    // sometimes 200). Flag it before the rule parses it, so the
                    // mass walk does not retry the same page and turn one
                    // refusal into a burst.
                    if (!data.rateLimited && typeof body === "string") {
                        const head = body.slice(0, 20000);
                        if (/_cf_chl_opt|cf-chl-|Just a moment|CAPTCHA|Rate limit|rate limit/i.test(head)) {
                            data.rateLimited = true;
                        }
                    }
                    // TRIAGE C1 (2026-11-05): the media branch already posted
                    // answer #1 and returned null here - falling through used
                    // to throw on body.slice(0, 4096), and the catch posted a
                    // SECOND 'resolved' for the same id, repainting the popup
                    // with the red loader (TRIAGE_CIVITAI_PERF2_HOVER §4).
                    if (body === null) return;
                    let base = body.slice(0, 4096);
                    const baseHrefMatch = /<base\s+href\s*=\s*("[^"]+"|'[^']+')/.exec(base);
                    base = baseHrefMatch
                        ? withBaseURI(msg.url, baseHrefMatch[1].slice(1, -1).replace(/&amp;/g, "&"), true)
                        : msg.url;

                    if (rule.res === 1) {
                        data.params._ = body;
                        data.params.base = base.replace(/(\/)[^\/]*(?:[?#].*)*$/, "$1");
                        context.postMessage(data);
                        return;
                    }

                    let patterns = cachedSieveRes[data.params.rule.id];
                    patterns = Array.isArray(patterns) ? patterns : [patterns];
                    patterns = patterns.map((pattern) => mdResPatternFor(pattern, data.params));

                    let match = patterns[0].exec(body);
                    if (match) {
                        const loopParam = data.params.rule.loop_param;
                        if (rule.dc && (("link" === loopParam && rule.dc !== 2) || ("img" === loopParam && rule.dc > 1))) {
                            match[1] = decodeURIComponent(decodeURIComponent(match[1]));
                        }
                        data.m = withBaseURI(base, match[1].replace(/&amp;/g, "&"));
                        if ((match[2] && (match = match.slice(1))) || (patterns[1] && (match = patterns[1].exec(body)))) {
                            data.m = [data.m, match.filter((val, idx) => idx && val).join(" - ")];
                        }
                    } else {
                        console.info(chrome.runtime.getManifest().name + ": no match for " + data.params.rule.id);
                    }
                    context.postMessage(data);
                })
                .catch((error) => {
                    // Audit N-17: a network failure must not leave the sender
                    // hanging for its resolutionTimeout — fail fast as "no match".
                    mdResolveSettled();
                    console.warn(manifest.name + ": resolve fetch failed: " + (error && error.message));
                    context?.postMessage({ cmd: "resolved", id: msg.id, m: null, params: msg.params });
                });
            return true;
        }

        // === MASS DOWNLOAD CASES ===
        case 'genericFetch': {
            // Cross-domain page body for the generic gallery resolver. The
            // answer is the reply to this message (see mdGenericPageText).
            if (!context) break;
            const pageUrlForFetch = (sender && sender.tab && sender.tab.url) || (context && context.origin) || '';
            mdGenericFetch(msg.url, pageUrlForFetch).then((r) => {
                context.postMessage(Object.assign({ cmd: "genericFetchResult" }, r));
            });
            return true;
        }
        case 'downloadAll':
            return handleDownloadAll(msg, sender, sendResponse);
        case 'openDownloadProgress':
            handleOpenDownloadProgress(msg, sender);
            break;
        case 'registerProgressTab':
            handleRegisterProgressTab(msg, sender);
            break;
        case 'downloadMass':
            handleDownloadMass(msg, sender);
            break;
        case 'resolveAndDownloadGroups':
            handleResolveGroups(msg, sender);
            break;
        // The page says it is alive but still walking its own DOM queue (see
        // mdAskInitiatorToResume / mdProbeInitiatorTab): answers the bounded
        // resume window without ending it as "no one home".
        case 'resumeGroupAnalysisAck':
            mdResumeAck();
            break;
        case 'updateStatus':
            handleUpdateStatus(msg);
            break;
        case 'updateFilterStats':
            handleUpdateFilterStats(msg);
            break;
        // Scan diagnostics (2026-09-13): the page's walk counters/spans, printed
        // by the Saved Log next to the worker's own phase spans.
        case 'scanDiagnostics':
            handleScanDiagnostics(msg);
            break;
        case 'reportSkippedItem':
            handleReportSkippedItem(msg);
            break;
        case 'stopScanning':
            handleStopScanning();
            break;
        case 'setPaused':
            handleSetPaused(msg);
            break;
        case 'heldReady':
            handleHeldReady();
            break;
        case 'heldDeadline':
            handleHeldDeadline(msg);
            break;
        case 'releaseHeldAlbums':
            releaseHeldAlbums();
            break;
        case 'discardHeldAlbums':
            discardHeldAlbums();
            break;
        case 'getDownloadStatus':
            handleGetDownloadStatus(msg, sendResponse);
            break;
        case 'getDownloadLog':
            {
                const items = serializeAllProgress();
                const da = cachedPrefs?.da || {};
                const payload = {
                    log: Object.values(items),
                    stats: downloadStats,
                    // Unfinished work at save time: every other number here counts
                    // what is DONE, so a stalled queue and a finished session look
                    // alike (see mdPendingSnapshot in mass-download/service-core.js).
                    pending: mdPendingSnapshot(),
                    // Where the time went (phases) and where the items died
                    // (counters) — null when the session produced no diagnostics.
                    scanDiagnostics: mdScanDiagnosticsForLog(),
                    // 2026-09-21 (duplicate hunt): the UNCAPPED terminal ledger.
                    // The item table below is capped at da.maxProgressRecords, and
                    // the dropped rows are exactly the ones that carried the
                    // evidence for the ' (1)' duplicates.
                    outcomes: mdOutcomesForLog(),
                    version: chrome.runtime.getManifest().version,
                    sessionStart: sessionStartTime,
                    // Worker identity: lets Save Log prove "the worker answering
                    // never opened this session" (state lost on restart). See
                    // mdRecordWorkerStart/workerMarker in service-core.js.
                    worker: workerMarker(),
                    settings: {
                        hiRes: !!(cachedPrefs?.hz?.hiRes),
                        maxConcurrentFilters: Number(da.maxConcurrentFilters) || 5,
                        maxConcurrentDownloads: Number(da.maxConcurrentDownloads) || 3,
                        minImageSizeKB: da.minImageSize != null ? da.minImageSize : 45,
                        minVideoSizeMB: da.minVideoSize != null ? da.minVideoSize : 2,
                        downloadOnUnknown: da.downloadOnUnknown !== false,
                        excludedExtensions: da.excludedExtensions != null ? da.excludedExtensions : '.svg, .ico, .gif',
                        resolutionTimeout: da.resolutionTimeout != null ? da.resolutionTimeout : 8,
                        showProgressTab: da.showProgressTab !== false
                    }
                };
                mdEventSnapshot().then(function (events) {
                    payload.events = events;
                    sendResponse(payload);
                }).catch(function () {
                    payload.events = [];
                    sendResponse(payload);
                });
            }
            return true;
        case 'clearCompletedDownloads':
            handleClearCompleted();
            break;
        case 'clearAllDownloads':
            handleClearAll();
            break;
        case 'retryDownload':
            handleRetryDownload(msg, sender);
            break;
        case 'refererDownloadReady':
            handleRefererDownloadReady(msg, sender);
            break;
        case 'refererDownloadFailed':
            handleRefererDownloadFailed(msg);
            break;
    }
}

async function deinitTabs() {
    // TRIAGE C3 (2026-11-05): 'reinit' -> resetExtension() restores
    // PVI.set/PVI.show from their *_original copies, i.e. it strips the
    // mass-download monkey-patch - the rest of a running scan would capture
    // nothing. Deferred callers (sieve update alarm, ignore-list add) retry
    // on their own; nothing here is worth breaking a live scan for.
    if (scanInProgress) return;
    const tabs = await chrome.tabs.query({ url: "<all_urls>" });
    for (const tab of tabs) {
        mdSendToContent(tab.id, { cmd: "reinit" }).catch(() => {});
    }
}

// Produces a filename that passes both browsers' downloads API validation, which rejects
// (rather than fixes) names that their own sanitizers would change.
function sanitizeFilename(filename) {
    // Remove invisible format chars, replace invalid chars and control/line
    // separators, and normalize non-ASCII spaces (browser download validation
    // rejects names their own sanitizers would change).
    let s = filename
        .replace(/\p{Cf}/gu, "")
        .replace(/[\\/:*?"<>|\p{Cc}\p{Zl}\p{Zp}]/gu, "_")
        .replace(/\p{Zs}/gu, " ");
    // Leading whitespace/dots/tildes are rejected; trailing dots/spaces are
    // silently stripped by Windows and trailing tilde is rejected by Firefox.
    // Replace the trailing run explicitly instead of letting it vanish.
    s = s.replace(/^[\s.~]+/gu, "").replace(/[. ~]+$/gu, "_");
    // Windows reserved names (CON, PRN, AUX, NUL, COM1-9, LPT1-9) — any
    // extension after the reserved name is ignored by the OS, and a bare
    // reserved name without extension causes a download error. Rename by
    // prefixing with an underscore so the file is still visible.
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(s)) {
        s = '_' + s;
    }
    // NTFS max component length: 255 code points. Trim before that.
    if (s.length > 255) s = s.slice(0, 255);
    return s;
}

// Port of upstream 8.20 saveDir templates ({page_domain}/{link_domain}/{Y}{M}{D}).
// Hardening vs upstream issues #134/#69: every path segment is sanitized and
// stripped of trailing dots/spaces (Windows), unreplaced placeholders become
// "unknown", empty segments are dropped.
function getDownloadDirectory(msg) {
    let dir = (cachedPrefs?.hz?.saveDir ?? "").trim();
    if (!dir) return "";

    // upstream 9.6: domains are computed in the content script (lowercase) and
    // arrive as three fields — page/link/file. The SW no longer derives
    // link_domain from msg.url (that was the link's target, not the link).
    if (msg.pageDomain) {
        dir = dir.replace(/\{page_domain\}/gi, msg.pageDomain);
    }
    if (msg.linkDomain) {
        dir = dir.replace(/\{link_domain\}/gi, msg.linkDomain);
    }
    if (msg.fileDomain) {
        dir = dir.replace(/\{file_domain\}/gi, msg.fileDomain);
    }

    const now = new Date();
    dir = dir.replace(/\{Y\}/gi, now.getFullYear());
    dir = dir.replace(/\{M\}/gi, String(now.getMonth() + 1).padStart(2, "0"));
    dir = dir.replace(/\{D\}/gi, String(now.getDate()).padStart(2, "0"));

    dir = dir.replace(/^[/.]+/, "").replace(/\/+$/, "");
    dir = dir.replace(/\{[^}]+\}/g, "unknown");

    dir = dir.split("/")
        .map(seg => sanitizeFilename(seg).replace(/[. ]+$/, ""))
        .filter(Boolean)
        .join("/");
    return dir;
}

function getFilenameFromUrl(url) {
    try {
        const pathname = new URL(url).pathname;
        const raw = pathname.substring(pathname.lastIndexOf("/") + 1);
        if (!raw) return undefined;
        // Chrome decodes the path segment when it derives a name; `%20` in a
        // filename would otherwise be written literally by the fallback below.
        try { return decodeURIComponent(raw); } catch (_) { return raw; }
    } catch (_) {
        return undefined;
    }
}

// GEN-4 (2026-09-14): an UNBOUNDED request in the worker is a documented hard
// kill — Chrome terminates a service worker whose fetch() response takes more
// than 30 seconds to arrive — and the dying worker leaves no record of it (all
// of the live 2026-09-13 generations ended 'abrupt': no onSuspend, no error).
// This HEAD runs in the DOWNLOAD path (handleDownloadMass -> filename), i.e.
// after the scan, on the very hosts that are already rate-limiting us: exactly
// where a hang lands. The cap only ever costs a filename — getFilenameFromUrl
// is the caller's next attempt.
const MD_FILENAME_HEAD_MS = 5000;
// The sieve resolver (case 'resolve', res:1 rules) fetched page bodies with no
// cap at all. The content side gives up after da.resolutionTimeout (8 s by
// default) and nobody is waiting for the answer any more, while the worker kept
// the request open — the 30 s kill path above, with no symptom at all until the
// whole session restarted. 20 s stays under Chrome's limit and far above a page
// that is actually alive.
const MD_RESOLVE_FETCH_MS = 20000;

async function getFilenameFromHeaders(url) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), MD_FILENAME_HEAD_MS);
    const inflightId = mdInflightStart('HEAD (filename)', url, MD_FILENAME_HEAD_MS);
    try {
        const resp = await fetch(url, { method: "HEAD", signal: controller.signal });
        const match = /filename[^;=\n]*=["']?([^"';\n]*)/.exec(resp.headers.get("Content-Disposition") || "");
        return match?.[1];
    } catch (_) {
        return undefined;
    } finally {
        clearTimeout(timeoutId);
        mdInflightEnd(inflightId);
    }
}


// Media extensions that a sieve-supplied filename may already end with.  Any other trailing
// ".something" (e.g., "Mr. Bean") is treated as part of the name.
const mediaFileExtension = /\.(?:jpe?g|jfif|png|apng|gif|webp|avif|heic|heif|bmp|svg|tiff?|ico|mp4|m4v|webm|mov|mkv|ogv|avi|mp3|m4a|aac|ogg|oga|opus|flac|wav)$/i;

const downloadItems = {};

// A resolved URL can be extension-less (Civitai's .../original=true/<uuid>,
// HLS segments, sieve '#ext' hints) while the media type is already known. The
// browser then derives the name from that URL and writes it bare, so the file
// arrives without an extension. Append the type hint — but never touch a name
// that already ends in an extension (Photo.JPG, clip.mp4).
function mdWithExtension(name, ext) {
    if (!name || !ext) return name;
    const e = String(ext).trim().replace(/^\./, '').toLowerCase();
    if (!/^[a-z0-9]{1,5}$/.test(e)) return name;
    // A real extension has 2-5 alphanumeric chars and is not a pure number (mp4,
    // m4v, jpeg, 3gp, 7z), so 'v1.2' and 'photo.2024' are not mistaken for one.
    return /\.(?!\d+$)[a-z0-9]{2,5}$/i.test(name) ? name : name + '.' + e;
}

async function download(msg, tab, sendResponse) {
    if (!msg.url) return;
    const tabId = tab && typeof tab === "object" ? tab.id : null;
    const incognito = tab && typeof tab === "object" ? tab.incognito === true : false;

    const ext = msg.priorityExt ?? msg.ext;
    const filenameHasExtension = mediaFileExtension.test(msg.filename?.trim() ?? "");

    // mdWithExtension also stops a supplied name from gaining a second
    // extension ('clip.mp4' + 'jpg' used to become 'clip.mp4.jpg').
    let filename = mdWithExtension(msg.filename, ext) || msg.urlName;

    // Port of upstream 8.20 saveDir (plan WP-2 / decision Р1): the directory
    // is prefixed into params.filename directly on BOTH platforms — no
    // chrome.downloads.onDeterminingFilename, which upstream used on Chrome
    // and which intercepted all browser downloads (#132), broke domain
    // directories (#134) and renames (#69).
    // Upstream 9.6: the directory takes three domain fields
    // (pageDomain/linkDomain/fileDomain) — all computed in the content script.
    const dir = getDownloadDirectory(msg);
    if (dir && !filename) {
        filename = await getFilenameFromHeaders(msg.url) || getFilenameFromUrl(msg.url);
    }
    // Nothing named it yet, or the name came out bare (a cuid-style CDN id):
    // keep the bytes from landing as an unopenable file. Only take over when an
    // extension was ACTUALLY added — otherwise Chrome's own derivation
    // (Content-Disposition, then the URL) is at least as good. A generic
    // front-controller basename ('download', 'file', ...) is exactly where a
    // server supplies its own Content-Disposition name, so leave those alone.
    if (ext) {
        const base = filename || getFilenameFromUrl(msg.url);
        const generic = /^(?:index|full|view|get|image|photo|media|attachment|page|file|download|watch)$/i;
        const stem = base ? base.replace(/\.[^.]*$/, '') : '';
        const named = mdWithExtension(base, ext);
        if (named && named !== base && !(!filename && generic.test(stem))) filename = named;
    }
    if (filename) {
        filename = sanitizeFilename(filename);
        if (filename && dir) filename = `${dir}/${filename}`;
    }

    // Audit U-02: keep the object URL so it can be revoked once the download
    // reaches a terminal state (see onChanged below). SAVE-1: msg._offscreenObjectUrl
    // is the single-save offscreen retry's payload — a blob: URL created in the
    // offscreen document (mdSaveViaOffscreen, mass-download/service-core.js),
    // already materialized, so nothing is created for it here. It is CONSUMED here
    // on purpose: if this download is refused too, the page-fetch fallback re-enters
    // this function with the same msg object, and it must then download msg.url (the
    // page's fresh blob), not a stale — by then revoked — offscreen URL.
    const objectUrl = msg.blob ? URL.createObjectURL(msg.blob)
        : (msg._offscreenObjectUrl || msg.objectUrl || null);
    if (msg.objectUrl && !msg._offscreenObjectUrl) msg._objectUrlScope = 'content';
    delete msg._offscreenObjectUrl;
    const params = {
        url: objectUrl || msg.url,
        filename: filename || undefined,
        conflictAction: "uniquify"
    };

    if (platform === "firefox") {
        params.incognito = incognito;
    }

    let id;
    try {
        id = await chrome.downloads.download(params);
    } catch (error) {
        // Audit N-18: a rejected download must not leave the sender waiting
        // for a response that never comes.
        if (typeof sendResponse === "function") sendResponse({ error: (error && error.message) || "Download failed" });
        return;
    }

    // save info in case we need to use alternative downloading method.
    // Retries (alterDownload) must register too: otherwise their object URL
    // is never revoked and the content never learns the retry's outcome (F-04).
    msg.tabId = tabId;
    msg.sendResponse = sendResponse;
    msg._objectUrl = objectUrl;
    downloadItems[id] = msg;
}
// NOTE: upstream 8.20 routes saveDir renaming through
// chrome.downloads.onDeterminingFilename — deliberately NOT ported: the
// listener fires for every browser download and broke download managers /
// domain directories / renames (upstream issues #132/#134/#69). We prefix
// the directory into params.filename instead (see download() above).

chrome.downloads.onChanged.addListener(function (delta) {
    const msg = downloadItems[delta.id];
    if (!msg) return;

    // Audit U-02/U-03: clean up entries and object URLs on terminal states;
    // cancel/erase get callbacks so chrome.runtime.lastError stays checked.
    const cleanup = () => {
        if (msg._objectUrlScope === 'offscreen') {
            // The offscreen document is the only context that can revoke a URL it
            // created — same routing as the mass path (releaseDownloadSlot).
            mdOffscreenRevokeObjectUrl(msg._objectUrl);
        } else if (msg._objectUrlScope === 'content' && msg.tabId != null) {
            // The page created this URL; only the page can revoke it. A closed
            // tab is fine: the blob dies with the page.
            mdSendToContent(msg.tabId, { cmd: 'revokeObjectUrl', url: msg._objectUrl }).catch(function () { });
        } else if (msg._objectUrl) {
            URL.revokeObjectURL(msg._objectUrl);
        }
        delete downloadItems[delta.id];
    };

    if (delta.state?.current === "complete") {
        cleanup();
        // upstream 11.14: the single-save sender learns the outcome (the page
        // shows the popup message); MD rows never reach this branch.
        if (typeof msg.sendResponse === "function") msg.sendResponse({ cmd: "download_done" });
        return;
    }

    if (delta.error?.current?.startsWith("USER_")) {
        cleanup();
        if (typeof msg.sendResponse === "function") msg.sendResponse({ error: delta.error.current });
        return;
    }

    // USER_* errors are user-initiated (cancel via the downloads UI) — do not
    // fall back to the page-context retry for them (upstream 8.20 behavior).
    if ((delta.error && !delta.error.current?.startsWith("USER_")) || /\.html?$/.exec(delta.filename?.current)) {
        // calceling download of HTML files, most probably an error page
        // NF-8 (2026-09-12): consume runtime.lastError in both callbacks — a
        // completed/cancelled item (or an already-erased one) makes these fail
        // routinely, and an unread lastError is logged by Chrome as
        // "Unchecked runtime.lastError".
        chrome.downloads.cancel(delta.id, () => {
            if (chrome.runtime.lastError) { /* already finished */ }
        });
        chrome.downloads.erase({ id: delta.id }, () => {
            if (chrome.runtime.lastError) { /* already erased */ }
        });

        // request alternative download method
        // One verdict per downloadId: `state` and `error` arrive as separate
        // deltas, and the offscreen attempt below is asynchronous — the entry has
        // to leave downloadItems NOW, or a second delta would start a SECOND
        // attempt (and a second page-fetch fallback beside it).
        cleanup();

        const fallBackToPageFetch = () => {
            msg.alterDownload = true;
            // Fix E (pixiv 403, 2026-09-10): a SERVER_FORBIDDEN interrupt on a
            // registry host means the rule was not yet installed when the
            // download started (popup-save before any scan) — ensure it now so
            // the alterDownload fetch below passes the gate. Registry-scoped,
            // idempotent; non-registry hosts are untouched.
            mdDnrEnsureForTask(msg);
            if (typeof msg.sendResponse === "function") msg.sendResponse(msg);
        };

        // SAVE-1 (2026-09-21, plan §D2): the fallback above asks the PAGE for the
        // bytes, which a Referer-gated CDN can never satisfy — i.pximg.net sends no
        // CORS headers, so the page-context fetch dies with "Failed to fetch" and
        // the user gets an alert and no file (measured; log/
        // `Pixiv imagus-mass-download-log-2026-09-11T18-28-25.txt`). For those
        // hosts only — registry-scoped, and only after Chrome itself refused the
        // download — the extension-origin offscreen document fetches instead (no
        // CORS, and the DNR rule supplies the Referer). Every other case, and any
        // failure or refusal inside the attempt, lands in the old path unchanged.
        mdSaveViaOffscreen(msg).then(function (handled) {
            if (!handled) fallBackToPageFetch();
        });
        // chrome.tabs.sendMessage(msg.tabId, msg);
    }
});


let optionsOpened = false;

// The badge title, restored the moment user scripts are registered again.
const MD_ACTION_TITLE = manifest.name + " v" + manifest.version + "\nClick to toggle on this site";
// Retry gate for the self-heal below: 0 = nothing to heal.
let mdUsRetryAt = 0;

// 2026-09-21 — "why did it stop working?" after a browser restart.
//
// On Chrome 138+ the "Allow User scripts" toggle lives on the extension's OWN
// details page, and when it is off chrome.userScripts is simply undefined: the
// content scripts this extension is made of never register, and NOTHING says so.
// A live probe (ext-dev-loop, Edge 153, fresh profile) showed exactly that state:
// "chrome.userScripts API not available - user scripts will not be registered".
//
// The console warning alone is not enough: the owner had to open the extension's
// settings by hand to discover the cause, which means a first-time user meets a
// dead extension and no reason to keep it. So the missing API now does what a
// first install already does - opens the options page, whose banner deep-links to
// the toggle - once per BROWSER SESSION (chrome.storage.session, cleared exactly
// at the restart that re-evaluates the grant), plus a title the user can read by
// hovering the toolbar icon without opening anything.
async function mdWarnUserScriptsMissing(why) {
    console.warn(manifest.name + ": " + why);
    mdUsRetryAt = Date.now() + 30_000;
    try {
        // 2026-09-21: the wording is per-platform, because this branch is reachable on
        // Firefox too (measured live, 155.0.1: with userScripts declared optional and
        // not granted, this notice opened the options page). Firefox has no Details
        // page and no "Allow user scripts" toggle — the grant is requested on our own
        // options page, whose banner already branches on `platform` — so telling a
        // Firefox user to find a Chrome toggle is worse than saying nothing.
        const usHint = platform === "firefox"
            ? "open the extension's settings and enable the User Scripts permission"
            : "open Details and enable \"Allow user scripts\"";
        chrome.action.setTitle({ title: manifest.name + ": user scripts are OFF - " + usHint });
    } catch {}
    let already = optionsOpened;
    try {
        const got = await cfg.sessionGet("mdUsOptionsOpened");
        already = already || !!got?.mdUsOptionsOpened;
        if (!got?.mdUsOptionsOpened) await cfg.sessionSet({ mdUsOptionsOpened: true });
    } catch {}
    if (!already) {
        optionsOpened = true;
        console.info(manifest.name + ": opening the options page - the user has to allow user scripts for this extension to work at all");
        chrome.runtime.openOptionsPage().catch(() => {});
    }
}

let mdRegistrationPromise = null;

function mdRegistrationAlreadyDone(error) {
    const text = String(error && error.message || error || '');
    return text.includes('is already registered') || text.includes('Duplicate script ID');
}

const MD_USER_SCRIPTS = [
    {
        id: "main_world.js",
        allFrames: true,
        matches: ["<all_urls>"],
        runAt: "document_start",
        world: "MAIN",
        js: [{ file: "content/main_world.js" }],
    },
    {
        id: "app.js",
        allFrames: true,
        matches: ["<all_urls>"],
        world: "USER_SCRIPT",
        runAt: "document_start",
        js: [{ file: "common/app.js" }],
    },
    {
        id: "content.js",
        allFrames: true,
        matches: ["<all_urls>"],
        world: "USER_SCRIPT",
        runAt: "document_idle",
        js: [
            { file: "content/content.js" },
            { file: "common/keybindings.js" },
            { file: "common/keybindings-legacy.js" },
            { file: "common/grants.js" },
        ],
    },
];

function mdSameUserScript(have, want) {
    if (!have || have.id !== want.id) return false;
    if ((have.world || "USER_SCRIPT") !== want.world) return false;
    if (!!have.allFrames !== !!want.allFrames) return false;
    if (have.runAt !== want.runAt) return false;
    const matches = Array.isArray(have.matches) ? have.matches : [];
    if (matches.length !== want.matches.length) return false;
    for (let i = 0; i < matches.length; i++) if (matches[i] !== want.matches[i]) return false;
    const haveJs = Array.isArray(have.js) ? have.js : [];
    if (haveJs.length !== want.js.length) return false;
    for (let i = 0; i < haveJs.length; i++) {
        if (!haveJs[i] || haveJs[i].file !== want.js[i].file) return false;
    }
    return true;
}

function registerContentScripts() {
    if (mdRegistrationPromise) return mdRegistrationPromise;
    mdRegistrationPromise = mdDoRegisterContentScripts()
        .finally(() => { mdRegistrationPromise = null; });
    return mdRegistrationPromise;
}

async function mdDoRegisterContentScripts() {
    if (!chrome.userScripts) {
        mdWarnUserScriptsMissing("chrome.userScripts API not available - user scripts will not be registered");
        return;
    }
    try {
        await chrome.userScripts.configureWorld({ csp: "script-src 'self' 'unsafe-eval'", messaging: true });
        const have = await chrome.userScripts.getScripts();
        const byId = new Map(have.map((s) => [s.id, s]));
        const missing = MD_USER_SCRIPTS.filter((s) => !byId.has(s.id));
        const changed = MD_USER_SCRIPTS.filter((s) => byId.has(s.id) && !mdSameUserScript(byId.get(s.id), s));
        const wanted = new Set(MD_USER_SCRIPTS.map((s) => s.id));
        const extra = have.filter((s) => !wanted.has(s.id)).map((s) => s.id);
        // Never unregister the desired scripts first: main_world.js, app.js
        // (document_start) and content.js (document_idle) must stay registered
        // while a page loads. An unregister/register window can skip app.js and
        // then run content.js, which throws "Port is not defined" on the
        // page's first mousemove.
        if (changed.length) await chrome.userScripts.update(changed);
        if (missing.length) await chrome.userScripts.register(missing);
        if (extra.length) await chrome.userScripts.unregister({ ids: extra });
        mdUsRetryAt = 0;
        try { chrome.action.setTitle({ title: MD_ACTION_TITLE }); } catch {}
    } catch(error) {
        if (mdRegistrationAlreadyDone(error)) {
            return;
        }
        console.error("Failed to register user scripts:", error);
        if (!optionsOpened) {
            chrome.runtime.openOptionsPage();
            optionsOpened = true;
        }
    }
}

// Sieve auto update once a week
chrome.alarms.onAlarm.addListener(autoUpdateSieve);
setTimeout(autoUpdateSieve, 20_000);
async function autoUpdateSieve(alarm) {
    const ALARM_ID = 'alarm-sieve-update';
    if (alarm?.name && alarm.name !== ALARM_ID) return;

    alarm = await chrome.alarms.get(ALARM_ID);
    if (!alarm) {
        await chrome.alarms.create(ALARM_ID, { periodInMinutes: 60 });
    }

    let { sieveUpdateNext } = await cfg.get("sieveUpdateNext") || {};
    const now = Date.now();

    if (sieveUpdateNext && sieveUpdateNext <= now) {
        if (cachedPrefs.tls?.autoUpdateSieve) {
            let res = await updateSieve(false);
            if (res?.error) return;
        }
        sieveUpdateNext = 0;
    }

    if (!sieveUpdateNext) {
        cfg.set({ sieveUpdateNext: now + 7*24*60*60*1000 });
    }
}

async function initTab(sender, sendResponse) {
    // On a cold worker the content may say hello before the boot updatePrefs
    // has read/compiled the sieve. Answering with `sieve: undefined` made the
    // content deinit itself (F-19), so wait for the boot promise first.
    if (!cachedPrefs.sieve && prefsReady) {
        try { await prefsReady; } catch (_) { }
    }
    const resp = {
        cmd: "hello",
        isIframe: !!sender.frameId,
        prefs: {
            hz: cachedPrefs.hz,
            sieve: grantsIsBlocked(sender.tab.url) ? null : cachedPrefs.sieve,
            tls: cachedPrefs.tls,
            keybindings: cachedPrefs.keybindings,
            keys: cachedPrefs.keys,
            da: cachedPrefs.da,
            grantUrls: cachedPrefs.grantUrls,
            sieveRev: sieveRev,
            app: { name: manifest.name, version: manifest.version },
            messages: scriptMessages,
        }
    };

    if (typeof sendResponse === "function") {
        sendResponse(resp);
    } else {
        mdSendToContent(sender.tab.id, resp, { frameId: sender.frameId || 0 }).catch(() => {});
    }
    if (sender.frameId) {
        mdSendToContent(
            sender.tab.id,
            { cmd: "new_frame", frameId: sender.frameId },
            { frameId: 0 }
        ).catch(() => {});
    }
}

async function toggleTab(tab) {
    if (!tab.url) return;
    if (grantsIsBlocked(tab.url)) {
        await grantsRemove(tab.url);
        if (grantsIsBlocked(tab.url)) {
            // still blocked, most probably RegEx is used - should be handled manually
            chrome.tabs.create({ url: "options/options.html#grants" });
            return;
        }
    } else {
        await grantsAdd(tab.url);
    }

    updateBadge(tab.id, tab.url);

    // init/deinit tabs with the same origin
    let tabs = await chrome.tabs.query({ url: new URL(tab.url).origin + "/*" }) || [];
    tabs.forEach(t =>
        sendTabMessage(t.id,
            {
                cmd: toAllow ? "enable" : "disable",
                isIframe: !!t.frameId
            }
        )
    );
}

function openUrl(msg, sender) {
    const urls = Array.isArray(msg.url) ? msg.url : [msg.url];
    const active = msg.active !== undefined ? msg.active : !msg.nf;
    for (const url of urls) {
        if (!url || typeof url !== "string") continue;
        if (msg.inWindow) {
            chrome.windows.create({
                type: "popup",
                url: url,
                top: msg.top,
                left: msg.left,
                width: msg.width,
                height: msg.height,
            })
            .catch(error => {
                chrome.windows.create({
                    type: "popup",
                    url: url,
                }).catch(() => {});
            });

        } else {
            let tabOptions = { url, active };
            if (sender?.tab?.id) {
                tabOptions.openerTabId = sender.tab.id;
                tabOptions.index = sender.tab.index + 1;
            }
            chrome.tabs.create(tabOptions)
            .catch(error => {
                delete tabOptions.openerTabId;
                chrome.tabs.create(tabOptions).catch(() => {});
            });
        }
    }
}

// Stored grants are plain {op,url}; compile once per preference load so the
// per-navigation check never builds a RegExp from stored text.
let mdGrantCache = [];
let mdGrantCacheReady = false;

function mdCompileGrants(grants) {
    if (!Array.isArray(grants)) return;
    mdGrantCache = [];
    mdGrantCacheReady = true;
    for (const grant of grants) {
        if (!grant || typeof grant.op !== "string" || typeof grant.url !== "string") continue;
        if (grant.op === ";" || grant.op.length < 1 || grant.op.length > 2 || !grant.url) continue;
        let re = null;
        if (grant.op.length === 2) {
            try {
                re = new RegExp(grant.url, "i");
            } catch (e) {
                continue;
            }
        }
        mdGrantCache.push({ op: grant.op, url: grant.url, re });
    }
}

// GRANTS-1 (2026-11-05, upstream #164): a single-char op ("!:" / "+:") is
// host-anchored — "x.com/" must match x.com and its subdomains, not
// yandex.com (whose name ends in "x.com/"). Double-char ops stay
// user-authored regexes, unanchored by design.
function mdGrantHostRule(grant) {
    if (grant._host !== undefined) return grant;
    // A rule is "[scheme://]host[:port][/path]". Toggles store the ORIGIN
    // (upstream 11.14 a62847b), so the scheme has to go before the authority is
    // read: "https://x.com/" used to parse as host "https" and never matched.
    // URL does the authority work — it also covers IPv6 ("[::1]:8080") and
    // default ports, which the old first-slash/indexOf(":") split mangled.
    const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/?#]*)(.*)$/i.exec(grant.url) || [];
    let u = null;
    try { u = new URL("http://" + (m[1] || "")); } catch (e) { /* not a URL — legacy path below */ }
    grant._host = u ? u.hostname.toLowerCase() : (m[1] || "").toLowerCase();
    grant._port = u ? u.port : "";
    grant._path = (m[2] || "").toLowerCase();
    return grant;
}

function mdGrantMatches(grant, url) {
    if (!grant || typeof grant.url !== "string" || typeof grant.op !== "string" || !grant.op) return false;
    if (grant.url === "*") return true;
    if (grant.re) return grant.re.test(url);
    if (grant.op.length === 2) {
        try { return new RegExp(grant.url, "i").test(url); } catch (e) { return false; }
    }
    const g = mdGrantHostRule(grant);
    if (!g._host) return url.indexOf(grant.url) > -1; // degenerate rule ("/path") — legacy behaviour
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    const host = u.hostname.toLowerCase();
    if (!(host === g._host || host.endsWith("." + g._host))) return false;
    // upstream 11.14: a port rule matches only that port (a no-port rule
    // matches any port, as before).
    if (g._port && u.port !== g._port) return false;
    return !g._path || url.toLowerCase().includes(g._path);
}

// check if Imagus is disabled on the given URL
function grantsIsBlocked(url) {
    return Grants.isBlocked(url, cachedPrefs.grants);
}

// disable Imagus on an elements with the given URL
async function grantUrlAdd(str) {
    if (!str) return;
    let { grantUrls } = await cfg.get("grantUrls");
    grantUrls ||= [];

    str = /(!{1,2}):(.+)/.exec(str);
    if (!str) return;
    grantUrls.push({ op: str[1], url: str[2] });
    await updatePrefs({ grantUrls: grantUrls });
    deinitTabs();
}

// disable Imagus on the given URL
async function grantsAdd(url) {
    if (!url) return;
    const origin = new URL(url).origin;
    if (!origin) return;
    let { grants } = await cfg.get("grants");
    grants ||= [];

    grants.push({ op: "!", url: origin + "/" });
    await updatePrefs({ grants: grants });
}

// enable Imagus on the given URL
async function grantsRemove(url) {
    if (!url) return;
    url = new URL(url);
    if (!url.host) return;
    let { grants } = await cfg.get("grants");
    grants ||= [];

    grants = grants.filter(grant =>
        !grant || typeof grant.op !== "string" || typeof grant.url !== "string" ||
        grant.url !== url.host + "/" && grant.url !== url.origin + "/" ||
        grant.op.length > 1 ||
        grant.op[0] !== "!"
    );
    await updatePrefs({ grants: grants });
}

function updateBadge(tabId, tabUrl) {
    if (!tabUrl) return;
    // Guard (upstream hardening): a tab closed between the tabs.get/update
    // event and the badge call rejects the promise — unhandled
    // "No tab with id" noise in the SW console.
    if (grantsIsBlocked(tabUrl)) {
        chrome.action.setBadgeText({ text: "X", tabId: tabId }).catch(() => {});
        chrome.action.setBadgeBackgroundColor({color: "#ff8080ff", tabId: tabId }).catch(() => {});
        chrome.action.setBadgeTextColor({ color: "#FFF", tabId: tabId }).catch(() => {});
    } else {
        chrome.action.setBadgeText({ text: "", tabId: tabId }).catch(() => {});
    }
}

// disable/enable Imagus on icon click
chrome.action.onClicked.addListener(toggleTab);

// update badge on tab update
chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
    if (changeInfo.url) {
        mdSendToContent(tabId, { cmd: grantsIsBlocked(changeInfo.url) ? "disable" : "enable" }).catch(() => {});
    }
    // Self-heal for a toggle that was off when this worker booted: the user flips
    // "Allow user scripts", and their next page load re-registers the scripts -
    // no extension reload required. Throttled to one attempt per 30 s, and armed
    // only while the API was missing the last time we looked.
    if (mdUsRetryAt && Date.now() >= mdUsRetryAt) {
        mdUsRetryAt = 0;
        registerContentScripts();
    }
    if (!tab.active) return;
    updateBadge(tabId, tab.url);
});

// update badge on tab activation
chrome.tabs.onActivated.addListener(async function(info) {
    try {
        updateBadge(info.tabId, (await chrome.tabs.get(info.tabId)).url);
    } catch (e) {}
});


chrome.action.setTitle({ title: MD_ACTION_TITLE });
prefsReady = updatePrefs(null);
registerContentScripts();
chrome.runtime.onStartup.addListener(updatePrefs);
// Diagnostic companion to the worker marker (mdRecordWorkerStart in
// service-core.js): a browser start is the one event that clears
// chrome.storage.session, i.e. the only legitimate reason for the worker start
// counter to fall back to 1. Without this line a reset counter and a fresh
// death look identical in the log.
chrome.runtime.onStartup.addListener(function () {
    console.info(manifest.name + ': browser session started — worker start history reset (storage.session cleared)');
});
// Fix E (pixiv 403): DNR session rules live across SW restarts — re-mark
// the in-memory registry state from the live session rules so a resumed
// SW does not re-install them blindly (idempotent either way).
mdDnrRearm();
mdYtDnrReady();
chrome.tabs.onRemoved.addListener(function (tabId) { mdYtMseCleanupTab(tabId); });
chrome.tabs.onUpdated.addListener(function (tabId, changeInfo) {
    if (changeInfo && changeInfo.status === "loading") mdYtMseCleanupTab(tabId);
});
chrome.runtime.onInstalled.addListener(function () { mdYtDnrResetAll(); });
chrome.runtime.onInstalled.addListener(function (e) {
    // An unpacked reload reports 'update' too, so this line also marks the
    // deliberate reloads that discard the in-memory session — otherwise a
    // reload-induced empty state reads as a crash in the logs.
    console.info(manifest.name + ': extension (re)loaded — onInstalled reason: ' + e.reason);
    // FIX-7: a deliberate reload/update discards the recoverable mass-download
    // session instead of resurrecting it — a reload is the user's decision, not
    // a crash. (Chrome also clears storage.session on reload/update; this covers
    // Firefox, where session storage is only cleared when the browser stops.)
    mdDropSessionSnapshot();
    if (e.reason === "update") {
        registerContentScripts();
        // IMAGUS-MD: migrate our historical toolbar defaults on every update.
        cfg.get("hz", ({ hz }) => {
            if (hz?.toolbarButtons === "XSOCGIRP" || hz?.toolbarButtons === "XSOCTGIRP" || hz?.toolbarButtons === "XSOCTIG#RP") {
                hz.toolbarButtons = "XSOCFTIG#RP";
                updatePrefs({ hz });
            }
        });
        if (e.previousVersion === "2026.11.29") {
            cfg.get("keys", ({ keys }) => {
                if (keys) {
                    keys.hz_fullSpace = "";
                    updatePrefs({ keys });
                }
            });
        }
        if (e.previousVersion?.startsWith("2026.8.20")) {
            cfg.get("hz", ({ hz }) => {
                if (hz?.toolbarButtons && !hz.toolbarButtons.includes("C")) {
                    const b = ['O', 'S', 'G'].find(c => hz.toolbarButtons.includes(c));
                    if (b) {
                        hz.toolbarButtons = hz.toolbarButtons.replace(b, b + "C");
                    } else {
                        hz.toolbarButtons += "C";
                    }
                    updatePrefs({ hz });
                }
            });
        }
    } else if (e.reason === "install") {
        chrome.runtime.openOptionsPage();
    }
});
chrome.runtime.onMessage?.addListener(onMessage);
// A user script's message is delivered to onUserScriptMessage ONLY (the
// dedicated handler — see the userScripts docs), so this listener must be
// registered SYNCHRONOUSLY at the top level, exactly like onMessage above.
// Live 2026-09-13 21:09: the page found ~180 items while the worker took over 8
// — the old registration lived at the end of the async registerContentScripts(),
// i.e. beyond an awaited chrome.storage.local.get, and everything the page sent
// during that boot window was dropped silently (the sender cannot tell, see
// Port.send in common/app.js).
chrome.runtime.onUserScriptMessage?.addListener(onMessage);
chrome.runtime.onUserScriptConnect?.addListener(mdRegisterContentPort);

if (chrome.contextMenus) {
    let toolbarMenuSetup = Promise.resolve();

    async function setupToolbarMenus() {
        toolbarMenuSetup = toolbarMenuSetup.then(async () => {
            for (const id of ["open-options", "edit-site-rule"]) {
                try {
                    await chrome.contextMenus.remove(id);
                } catch (err) {
                    // It's fine if the menu item doesn't exist yet.
                }
            }

            chrome.contextMenus.create({
                id: "open-options",
                title: _("OPTIONS"),
                contexts: ["action"]
            }, function () {
                // A repeat install must not leave an unchecked lastError.
                void chrome.runtime.lastError;
            });
            chrome.contextMenus.create({
                id: "edit-site-rule",
                title: _("EDIT_SITE_RULE"),
                contexts: ["action"]
            });
        });
        return toolbarMenuSetup;
    }

    chrome.runtime.onInstalled.addListener(() => {
        setupToolbarMenus();

        // Add on-page context menu to ignore elements (if enabled in settings)
        toggleIgnoreElementMenu();
    });
    setupToolbarMenus();

    chrome.contextMenus.onClicked.addListener((info, tab) => {
        if (info.menuItemId === "open-options") {
            chrome.runtime.openOptionsPage();
        } else if (info.menuItemId === "edit-site-rule") {
            openEditSiteRule(tab?.url);
        } else if (info.menuItemId === "ignore-element" && tab?.id) {
            sendTabMessage(tab.id, { cmd: "ignore_element" }, { frameId: info.frameId });
        }
    });
}

cfg.get("open_settings", ({ open_settings }) => {
    if (open_settings) {
        cfg.remove("open_settings");
        chrome.runtime.openOptionsPage();
    }
});

// this will be used as substitution for XMLHttpRequest
fetch(`${chrome.runtime.getURL("/content/async_request.js")}`)
    .then(r => r.text())
    .then(text => asyncRequest = text);
