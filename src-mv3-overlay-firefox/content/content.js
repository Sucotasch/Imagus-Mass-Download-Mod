"use strict";
(function (win, doc) {
    if (!doc || doc instanceof win.HTMLDocument === false) return;
    // Generic albums: find a gallery page behind a thumbnail when no sieve rule
    // produces an album. Off by default; rules first; no recursion; another
    // site is only fetched by the worker in the 'all' mode (cookieless).
    // Hover has no page limit (one deliberate hover = one page), the mass scan
    // opens at most da.genericScanCap pages (0 = no limit, the default).
    var MD_GENERIC_SCAN_CAP_DEFAULT = 0;
    // Held-album confirmation: how long the prompt counts down before it
    // releases the parked albums (the page is the only timer owner).
    var MD_HELD_CONFIRM_MS = 10000;
    function mdGenericAlbumsOn() {
        return !!(cfg && cfg.da && cfg.da.genericAlbums === true);
    }
    function mdGenericScanCap() {
        var n = Number(cfg && cfg.da ? cfg.da.genericScanCap : NaN);
        return isFinite(n) && n >= 0 ? n : MD_GENERIC_SCAN_CAP_DEFAULT;
    }
    // The page fetch is the user's own resolution timeout: a hardcoded 8 s was
    // as arbitrary as the default and ignored da.resolutionTimeout.
    function mdGenericPageTimeout() {
        var n = Number(cfg && cfg.da ? cfg.da.resolutionTimeout : NaN);
        return (isFinite(n) && n > 0 ? n : 8) * 1000;
    }
    function mdGenericStatusSuffix() {
        return mdGenericAlbumsOn() && PVI._genericScanUsed
            ? ' · generic ' + PVI._genericScanUsed + '/' + (mdGenericScanCap() || '∞')
            : '';
    }
    var imgDoc = doc.images && doc.images.length === 1 && doc.images[0];
    if (imgDoc && imgDoc.parentNode === doc.body && imgDoc.src === win.location.href) return;

    // handle direct video links
    if (doc.body?.children?.length < 5 && doc.body?.children[0]?.localName === 'video' && doc.body.children[0].currentSrc === win.location.href) {
        // get time position from hash in case the video is opened from Imagus
        const time = /imagus_time=(\d+)/.exec(win.location.hash);
        if (time) {
            const video = doc.body.children[0];
            video.currentTime = parseInt(time[1], 10);
        }
        return;
    }

    function serializeEvent(e) {
        return {
            type: e.type,
            isTrusted: e.isTrusted,
            timeStamp: e.timeStamp,
            key: e.key,
            keyCode: e.keyCode,
            code: e.code,
            charCode: e.charCode,
            which: e.which,
            ctrlKey: e.ctrlKey,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            metaKey: e.metaKey,
            repeat: e.repeat,
            clientX: e.clientX,
            clientY: e.clientY,
            pageX: e.pageX,
            pageY: e.pageY,
            screenX: e.screenX,
            screenY: e.screenY,
            offsetX: e.offsetX,
            offsetY: e.offsetY,
            button: e.button,
            buttons: e.buttons,
            x: e.x,
            y: e.y
        };
    }

    async function transformToAsync(code) {
        const m = /\bXMLHttpRequest\b[\s\S]+\.open\(.+,.+,/.exec(code);
        if (!cfg.hz.asyncRules || !m) return code;

        const result = await chrome.runtime.sendMessage({ cmd: "transform_to_async", code });
        if (result?.error) {
            throw new Error(result.error);
        }

        return result.code;
    }

    const _ = function (msg) {
        return cfg?.messages?.[msg] || msg;
    };

    const isDisabled = function () {
        return !!cfg && cfg.hz.deactivate === 1;
    };

    const enableUntilPageReload = function () {
        if (!cfg || cfg.hz.deactivate !== 2 || !PVI.TRG)
            return false;
        cfg.hz.deactivate = 1;
        PVI.freeze = false;
        return true;
    };

    function sendRuntimeMessage(message) {
        try {
            const pending = chrome.runtime.sendMessage(message);
            if (pending && typeof pending.catch === "function") pending.catch(() => {});
            return pending;
        } catch (_) {
            return undefined;
        }
    }

    // Small request/response helper over the same content->background transport
    // used by Port.send (works in Chrome and Firefox user-script worlds).
    function mdPortRequest(message) {
        return new Promise(function (resolve) {
            try {
                Port.send(message, function (response) { resolve(response); });
            } catch (e) {
                resolve({ error: (e && e.message) || String(e) });
            }
        });
    }
    const RESIZE_MODE = {
        FIT:      "fit",
        ORIG:     "orig",
        FITW:     "fitw",
        FITH:     "fith",
        FITBOTH:  "fitboth",
        ZOOMLOCK: "zoomlock",
    };

    function savePointerPos(e) {
        PVI.x = e.clientX;
        PVI.y = e.clientY;

        if (e.screenX !== undefined && e.screenY !== undefined) {
            PVI.x0 = e.screenX - e.clientX;
            PVI.y0 = e.screenY - e.clientY;
        }
    }

    // the pending frame that moves the hover mark along with a scroll, and where the pointer was
    // when the page began moving under it
    let hoverMarkFrame = null;
    let hoverMarkScrollPointer = null;

    // Smooth scroll support (trackpad / smooth-scroll mouse)
    let wheelRAF = null;
    let wheelDeltaAccum = 0;
    let albumDeltaAccum = 0;
    let wheelLastXY;
    let albumDeltaTimer;
    let lastZoomScrollTime = 0;
    function applyAccumulatedZoom() {
        wheelRAF = null;
        const delta = wheelDeltaAccum;
        wheelDeltaAccum = 0;
        if (delta === 0 || !PVI.fullZm) return;
        PVI.resize(delta, wheelLastXY);
    }

    async function injectCss(file, text, inHead) {
        let css = "";
        if (file) {
            css = await chrome.runtime.sendMessage({ cmd: "get_file", file });
        }
        if (text) {
            css += text;
        }

        let style = doc.createElement('style');
        style.textContent = css;
        if (inHead) {
            doc.head.appendChild(style);
        } else {
            PVI.ROOT_SHADOW?.appendChild(style);
        }
    }

    async function injectJs(file) {
        const code = await chrome.runtime.sendMessage({ cmd: "get_file", file });
        Function(code)();
    }

    // Lazy local helpers for YouTube MSE preview / mp4box remux. Both are
    // extension-owned files loaded in this isolated world, never remote code.
    var mdYtMseHelperLoad = null;
    var mdMp4BoxLoad = null;
    function mdLoadYoutubeMse() {
        if (globalThis.__ImagusYtMse) return Promise.resolve(globalThis.__ImagusYtMse);
        if (!mdYtMseHelperLoad) {
            mdYtMseHelperLoad = injectJs("content/youtube-mse.js").then(function () {
                if (!globalThis.__ImagusYtMse) throw new Error("YouTube MSE helper did not load");
                return globalThis.__ImagusYtMse;
            }).catch(function (e) {
                mdYtMseHelperLoad = null;
                throw e;
            });
        }
        return mdYtMseHelperLoad;
    }
    function mdLoadMp4Box() {
        if (globalThis.MP4Box && typeof globalThis.MP4Box.createFile === "function") return Promise.resolve(globalThis.MP4Box);
        if (!mdMp4BoxLoad) {
            mdMp4BoxLoad = injectJs("vendor/mp4box.all.js").then(function () {
                if (!globalThis.MP4Box || typeof globalThis.MP4Box.createFile !== "function") throw new Error("mp4box did not load");
                return globalThis.MP4Box;
            }).catch(function (e) {
                mdMp4BoxLoad = null;
                throw e;
            });
        }
        return mdMp4BoxLoad;
    }

    function transitionOnce() {
        if (!PVI.DIV) return;
        clearTimeout(PVI.timers.transitionOnce);
        PVI.DIV.classList.add("transition-all");
        PVI.timers.transitionOnce = setTimeout(() => PVI.DIV.classList.remove("transition-all"), 100);
    }

// >>> MASS-DOWNLOAD-HELPERS
    var _isElementVisible = function (el) {
        if (!el) return false;
        if (!el.isConnected) return false;
        if (el.hidden) return false;
        if (el.closest('details:not([open])')) return false;
        if (el.offsetWidth === 0 || el.offsetHeight === 0) {
            var rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return false;
        }
        var style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
        return true;
    };

    var _hasStopWords = function (el, keywords) {
        if (!keywords) return false;
        const text = (el.textContent || el.alt || el.title || '').toLowerCase();
        const href = (el.href || '').toLowerCase();
        return keywords.some(word => {
            const escaped = word.replace(/[^A-Za-z0-9]+/g, '\\$&');
            try {
                const wordBoundary = new RegExp('\\b' + escaped + '\\b', 'i');
                const hrefSegment = new RegExp('(?:^|[/?&=.#_-])' + escaped + '(?:[/?&=.#_-]|$)', 'i');
                return wordBoundary.test(text) || hrefSegment.test(href);
            } catch (_) {
                return false;
            }
        });
    };
    // Stage 4a: FILE identity key shared with the service worker's fileKey —
    // strip HD '#', resolve protocol-relative to https (so '//host/x' and
    // 'https://host/x' are the same file), drop the query only on real
    // media-file paths (cache-busters ?TS=...), collapse '//' in the path,
    // treat .jpeg as .jpg. This is the global dedup
    // contract (downloadAllUniqueUrls here, globalProcessedUrls in the SW).
    var _normalizeUrlKey = function (url) {
        if (typeof url !== 'string') return '';
        url = url.trim().replace(/^#/, '');
        if (!url) return '';
        if (url.indexOf('//') === 0) url = 'https:' + url;
        try {
            var schemeEnd = url.indexOf('://');
            var scheme = (schemeEnd > -1) ? url.slice(0, schemeEnd + 3) : '';
            var rest0 = (schemeEnd > -1) ? url.slice(schemeEnd + 3) : url;
            var slash = rest0.indexOf('/');
            var host = (slash > -1) ? rest0.slice(0, slash) : rest0;
            var path = (slash > -1) ? rest0.slice(slash) : '';
            var q = path.indexOf('?');
            if (q > -1) {
                // BG-4: drop the query ONLY when the path ends in a real media
                // extension - cache-busters (?TS=...) attach to media files.
                // On front-controller URLs (index.php?media/slug.123/full,
                // view.php?id=...) the query IS the file identity; dropping it
                // collapses distinct files into one key (ArtUntamed gallery:
                // 11 items all keyed to index.php -> 1 download). Keeping it
                // costs only a rare duplicate when a buster rides a front-
                // controller URL; silently losing files is the worse failure.
                var head = path.slice(0, q);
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
    };
    // Resolve protocol-relative URLs against the page scheme. The SW cannot
    // know it and defaults to https; resolving here keeps '//host/x' valid for
    // fetch()/chrome.downloads.download while preserving the HD '#' marker.
    var _resolveUrl = function (url) {
        if (typeof url !== 'string') return url;
        var isHd = url[0] === '#';
        var rest = isHd ? url.slice(1) : url;
        if (rest.indexOf('//') === 0) rest = location.protocol + rest;
        // BG-1: root-relative ('/index.php?media/...') URLs exist only in page
        // context - the SW has no document to resolve them against, so a bare
        // relative url would die in fetch(). Absolutize against the page
        // origin, exactly as the browser resolves an <img src="/...">.
        else if (rest[0] === '/') rest = location.origin + rest;
        return isHd ? '#' + rest : rest;
    };

    // Resolve-time WAF fallback (2026-11-30): the worker's cross-origin fetch
    // carries no page cookies and cannot solve a challenge — rule34 answers 403
    // while the page itself loads (measured). The worker asks THIS page for the
    // body; same-origin only, so the page is never used as an open proxy. The
    // worker re-checks the origin before asking (defense in depth).
    async function mdReadTextCapped(response, maxBytes) {
        const declared = Number(response.headers.get('Content-Length') || 0);
        if (declared > maxBytes) {
            try { if (response.body) await response.body.cancel(); } catch (e) { /* already gone */ }
            return null;
        }
        if (!response.body || !response.body.getReader) {
            const text = await response.text();
            return text.length > maxBytes ? null : text;
        }
        const reader = response.body.getReader();
        const chunks = [];
        let bytes = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maxBytes) {
                try { await reader.cancel(); } catch (e) { /* already gone */ }
                return null;
            }
            chunks.push(value);
        }
        const buf = new Uint8Array(bytes);
        let off = 0;
        for (const chunk of chunks) {
            buf.set(chunk, off);
            off += chunk.byteLength;
        }
        return new TextDecoder().decode(buf);
    }

    function mdFetchPageFromPage(d) {
        return new Promise(function (resolve) {
            var url = d && typeof d.url === 'string' ? d.url : '';
            var ok = false;
            try { ok = /^https?:/.test(url) && new URL(url).origin === location.origin; } catch (e) { ok = false; }
            if (!ok) { resolve({ ok: false }); return; }
            var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 15000);
            fetch(url, {
                method: d.method === 'POST' ? 'POST' : 'GET',
                body: d.method === 'POST' ? (d.postData || undefined) : undefined,
                credentials: 'include',
                signal: ctrl ? ctrl.signal : undefined
            }).then(function (r) {
                return mdReadTextCapped(r, 8 * 1024 * 1024).then(function (body) {
                    if (body === null) {
                        resolve({ ok: false, reason: 'too-big' });
                        return;
                    }
                    resolve({ ok: r.ok, status: r.status, body: body });
                });
            }).catch(function () { resolve({ ok: false }); }).then(function () { clearTimeout(timer); });
        });
    }

    // Generic gallery page text (exp/generic-albums): a same-origin page is
    // read with the page's own fetch, cookies included - login-gated galleries
    // need them. A cross-domain page is fetched by the worker, which is not
    // CORS-bound (host permissions) and is cookieless on purpose. Both paths
    // give up after 8 s and answer '' so the caller's album parse just fails.
    function mdGenericPageText(href) {
        var same = false;
        try { same = new URL(href).origin === location.origin; } catch (e) { return Promise.resolve(''); }
        if (same) {
            var ctl = new AbortController();
            var timer = setTimeout(function () { try { ctl.abort(); } catch (e) { } }, mdGenericPageTimeout());
            return fetch(href, { credentials: 'include', signal: ctl.signal })
                .then(function (r) { return mdReadTextCapped(r, 8 * 1024 * 1024); })
                .then(function (t) { clearTimeout(timer); return t === null ? '' : t; })
                .catch(function () { clearTimeout(timer); return ''; });
        }
        return new Promise(function (resolve) {
            var settled = false;
            var timer = null;
            var finish = function (body) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(typeof body === 'string' ? body : '');
            };
            timer = setTimeout(function () { finish(''); }, mdGenericPageTimeout());
            try {
                var p = Port.send({ cmd: 'genericFetch', url: href }, function (r) {
                    finish(r && r.ok && typeof r.body === 'string' ? r.body : '');
                });
                if (p && typeof p.then === 'function') p.catch(function () { finish(''); });
            } catch (e) { finish(''); }
        });
    }

    // Cross-domain albums are only followed in the "all" mode: "current" is by
    // definition the gallery of this page, so it never leaves the site.
    function mdGenericLinkAllowed(href, mode) {
        try {
            if (new URL(href).origin === location.origin) return true;
        } catch (e) { return false; }
        return (mode || PVI.mdAlbumMode) === 'all';
    }

    // NOTE: _getMediaExt removed (Audit N-09) — its result fed only the
    // `ext`/`priorityExt` task fields that the service worker never read.

    // 'current' = the page's own gallery only. Same pathname alone is NOT the
    // same gallery: rule34's /index.php?page=post&s=view&id=... and its
    // /index.php?page=post&s=list&tags=... share it, so comparing paths let
    // "current" expand every linked post. Only a pagination-only query
    // difference still means "this gallery" (e-hentai's ?p= is why the
    // pathname compare existed at all).
    // >>> ALBUM-MODE-SAME-GALLERY (tools/verify-album-mode.mjs extracts this)
    var _mdPageParam = /^(?:p|pg|page|pagenum|page_num|pageindex|page_index|pid|offset|start|startindex|skip)$/i;
    var _mdQueryMap = function (u) {
        var m = {};
        u.searchParams.forEach(function (v, k) {
            k = k.toLowerCase();
            (m[k] = m[k] || []).push(v);
        });
        for (var k in m) m[k].sort();
        return m;
    };
    var _mdSameGallery = function (a, p) {
        if (a.origin !== p.origin) return false;
        var norm = function (x) { return x.replace(/\/+$/, '') || '/'; };
        if (norm(a.pathname) !== norm(p.pathname)) return false;
        var ma = _mdQueryMap(a), mp = _mdQueryMap(p);
        var keys = Object.keys(ma).concat(Object.keys(mp));
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (_mdPageParam.test(k)) continue;
            var va = ma[k] || [], vp = mp[k] || [];
            if (va.length !== vp.length) return false;
            for (var j = 0; j < va.length; j++) if (va[j] !== vp[j]) return false;
        }
        return true;
    };
    // <<< ALBUM-MODE-SAME-GALLERY
    var _mdAlbumModeAllows = function (mode, albumUrl, pageUrl, albumHref) {
        if (mode === 'all') return true;
        if (mode !== 'current') return false;
        try {
            var page = new URL(String(pageUrl));
            // A rule may rewrite the fetched URL to an API endpoint (pixiv:
            // /artworks/<id> -> /ajax/illust/<id>). The link that started the
            // chain still identifies the page's own gallery.
            if (albumHref) {
                try {
                    if (_mdSameGallery(new URL(String(albumHref), String(pageUrl)), page)) return true;
                } catch (_) { /* fall back to the album key */ }
            }
            return _mdSameGallery(
                new URL(String(albumUrl), String(pageUrl)),
                page
            );
        } catch (_) {
            return false;
        }
    };
    // "Do not expand" never means "drop the visible item": a rejected album
    // still contributes its first item, only an allowed one contributes all.
    var _mdAlbumModePlan = function (mode, albumUrl, pageUrl, albumHref, itemCount) {
        var n = Math.max(1, Number(itemCount) || 1);
        if (_mdAlbumModeAllows(mode, albumUrl, pageUrl, albumHref)) {
            return { expand: true, count: n };
        }
        return { expand: false, count: 1 };
    };

    // A lazy album lists PAGE links, not files: e-hentai's live sieve returns
    // '/s/<key>/<gid>-<n>' items and resolves each one only when it is VIEWED
    // (its res patches PVI.set). Shipping such a link to the downloader saves
    // the HTML page — measured on 2026-11-29: "Server returned HTML page" for
    // 48/48 album items. The walk can resolve it itself, exactly as it
    // resolves the same link when it sits on the page, so it must know which
    // items are pages and which are already files. Media paths are never
    // re-resolved (a rule whose link regex also matches files stays a plain
    // download).
    var _mdAlbumItemNeedsResolve = function (url) {
        var s = String(url == null ? '' : url);
        if (!s || /^(?:data|blob):/i.test(s)) return false;
        if (/\.(?:a?png|avif|bmp|gif|ico|jpe?g|m4a|m4v|mkv|mov|mp3|mp4|mpeg|mpg|oga|ogg|ogv|opus|svg|tiff?|wav|weba|webm|webp|wmv)(?:[?#]|$)/i.test(s)) return false;
        var schemeless = s.replace(/^https?:\/\//, '');
        var sieve = (cfg && cfg.sieve) || [];
        for (var i = 0; i < sieve.length; i++) {
            var r = sieve[i];
            if (r && r.link && r.link.test(schemeless) && r.res !== undefined) return true;
        }
        return false;
    };

    // A lazy album PAGE resolves to the rule's own variant pair
    // ['#<hd>', '<normal>'] — the same picture in two renditions, not two
    // different candidates. Picking it here (like PVI.set does) keeps the
    // item out of the worker's group validation: the old non-lazy sieve
    // returned the normal url directly and paid no validation at all.
    var _mdPickVariant = function (urls, hiRes) {
        if (!Array.isArray(urls) || !urls.length) return null;
        var hd = null, first = null;
        for (var i = 0; i < urls.length; i++) {
            var u = urls[i];
            if (typeof u !== 'string' || !u) continue;
            if (u.charAt(0) === '#') { if (!hd) hd = u; }
            else if (!first) first = u;
        }
        return (hiRes && hd) || first || hd || null;
    };

    // === Gallery Save: select items in gallery mode + Select all / Save ===
    // Runs via setTimeout(0): PVI does not exist yet while this section
    // executes. Design notes (all consequences verified):
    // - Zero SW changes: Save feeds the existing downloadMass pipeline
    //   (validation/referer-retries/progress/dedup all reused).
    // - Zero upstream edits: a thin signature-agnostic wrapper around
    //   PVI.gallery decorates the grid when it opens and cleans up when it
    //   closes; checkboxes are plain divs, so upstream galleryClick (capture,
    //   img/video targets only) ignores them — no click interference.
    // - The grid cell shows `preview || src`, but Save always uses the album
    //   ITEM url (albumRef[i][0]) — never the preview the <img> displays.
    // - If a scan is running, items join the LIVE session (no
    //   openDownloadProgress reset); otherwise a standalone session is opened
    //   and closed with updateStatus{done:true} AFTER the last chunk (the SW's
    //   100ms checkAllQueuesEmpty delay covers message reordering).
    // - Sends are chunked (25 per 10ms) so a 500-item Select All cannot
    //   saturate the message port.
    var _mdGalleryInstall = function () {
        if (!PVI || PVI._mdGalleryInstalled) return;
        PVI._mdGalleryInstalled = true;

        var selected = new Set();   // album item indices
        var albumRef = null;        // captured PVI.stack list of the open gallery
        var panel = null;
        var gridIo = null;          // pacing IntersectionObserver, disconnected on close
        var CHUNK = 25;

        // --- Lazy item resolver (mass-download parity) ----------------------
        // Stack items can be direct media urls, ['#'-original, rendition]
        // pairs, or PAGE links (e-hentai '/s/<imgkey>/<gid>-<n>' viewer urls)
        // that the engine resolves only when the item is actually VIEWED.
        // Shipping such links straight to the service worker yields
        // "Server returned HTML page" (they are pages, not files) and broken
        // grid previews. This helper runs one item through the SAME pipeline
        // a thumbnail link takes during mass download: a synthetic find()
        // trigger. Upstream itself uses this exact pattern for {loop}
        // continuations in its resolved handler. For a target that is not
        // PVI.TRG that handler is silent-by-design: the result lands on the
        // fake element (IMGS_c_resolved) or registers as a mini-album in
        // PVI.stack keyed by the link itself — the UI is never touched.
        var _mdResolveCache = new Map(); // normalized url -> { ts, cands|null }

        // The engine keeps ONE shared resolver timer (PVI.timers.resolver):
        // every resolve() clears the pending one. Concurrent resolutions
        // therefore cancel each other silently — only the last dispatched
        // request ever completes. All resolver callers MUST go through this
        // chain so items are scraped strictly one at a time, like the engine
        // itself does when a user views items one by one.
        var _mdChain = Promise.resolve();
        var _mdSerialized = function (fn) {
            var run = _mdChain.then(fn, fn);
            _mdChain = run.catch(function () {});
            return run;
        };

        // Direct media files must NOT go through the resolver: find() would
        // either return them unchanged or match an unrelated rule. Only
        // page-links / extension-less urls need engine resolution.
        var _mdIsDirectMedia = function (u) {
            if (typeof u !== 'string') return true;
            if (u.slice(0, 5) === 'data:' || u.slice(0, 5) === 'blob:') return true;
            return /\.(?:jpe?g|png|gif|webp|bmp|avif|jfif|svg)(?:[?#]|$)/i.test(u)
                || /\.(?:mp4|webm|m4v|mov|ogv|mkv|mp3|wav|flac|ogg|m4a)(?:[?#]|$)/i.test(u);
        };

        var _mdFlattenCandidates = function (into, val) {
            if (Array.isArray(val)) {
                // caption-shaped item [[variants], title]: unwrap once
                if (Array.isArray(val[0])) val = val[0];
                for (var i = 0; i < val.length; i++) _mdFlattenCandidates(into, val[i]);
                return;
            }
            if (typeof val === 'string' && val && into.indexOf(val) === -1) into.push(val);
        };

        var _mdExtractFromFake = function (fake) {
            // A registered mini-album carries the FULL variant lists —
            // prefer it over a possibly single-variant IMGS_c_resolved.
            if (fake.IMGS_album && Array.isArray(PVI.stack[fake.IMGS_album])) {
                var list = PVI.stack[fake.IMGS_album], out = [];
                for (var i = 1; i < list.length; i++) _mdFlattenCandidates(out, list[i]);
                if (out.length) return out;
            }
            if (fake.IMGS_c_resolved !== undefined) {
                var out2 = [];
                _mdFlattenCandidates(out2, fake.IMGS_c_resolved);
                if (out2.length) return out2;
            }
            return null;
        };

        var _mdResolveCandidates = function (url) {
            return new Promise(function (resolve) {
                var started = Date.now();
                var key = _normalizeUrlKey(url);
                var hit = key ? _mdResolveCache.get(key) : null;
                if (hit && hit.cands) return resolve(hit.cands);
                // negative results are cached briefly so a failing item cannot
                // hammer the resolver from both the grid and Save
                if (hit && !hit.cands && Date.now() - hit.ts < 30000) return resolve(null);
                var fake = { href: url };
                var done = false;
                var poll = null, timer = null, attempts = 0;
                var finish = function (cands) {
                    if (done) return;
                    done = true;
                    clearInterval(poll);
                    clearTimeout(timer);
                    if (key) _mdResolveCache.set(key, { ts: Date.now(), cands: cands });
                    if (cfg.hz.debugRules) {
                        console.log('[gallery-resolve]', cands ? 'ok' : 'no-cands',
                            (cands && cands.length) || 0, (Date.now() - started) + 'ms',
                            'try' + attempts, url);
                    }
                    resolve(cands);
                };
                // Match the rule EXACTLY like find()'s loop does (scheme-less
                // url against rule.link, first match wins), then drive
                // PVI.resolve() directly. Going through find() proved
                // unreliable for synthetic targets.
                var schemeless = String(url).replace(/^https?:\/\//, '');
                var hitRule = null, hitId = -1, hitGroups = null;
                var sieve = cfg.sieve || [];
                for (var ri = 0; ri < sieve.length; ri++) {
                    var r = sieve[ri];
                    if (!r || !r.link || !r.link.test(schemeless)) continue;
                    hitRule = r; hitId = ri;
                    hitGroups = (schemeless.match(r.link) || []).slice(1);
                    break;
                }
                if (!hitRule || hitRule.res === undefined) { finish(null); return; }

                var arm = function () {
                    attempts++;
                    var sync;
                    try {
                        // sendNow: the engine's resolver timer is SHARED with
                        // hover/scan; a walk element resolving in between used
                        // to clear it and silently cancel this request, so the
                        // grid waited out its whole timeout. Only this caller
                        // is serialized (see _mdSerialized), so sending at
                        // once cannot flood the worker.
                        sync = PVI.resolve(url, {
                            id: hitId,
                            $: [url].concat(hitGroups),
                            loop_param: 'link',
                            skip_resolve: false
                        }, fake, true, true);
                    } catch (ex) {
                        console.warn(cfg.app?.name + ': [gallery-resolve] failed: ' + url);
                        finish(null);
                        return;
                    }
                    if (sync) {
                        // answered synchronously: either a stack replay
                        // (resolve() set fake.IMGS_album and returned the
                        // current media url) or a direct src — prefer the album
                        // form, which carries every variant.
                        finish(_mdExtractFromFake(fake) || _mdFlattenOne(sync));
                        return;
                    }
                    clearInterval(poll);
                    clearTimeout(timer);
                    var timeoutMs = Math.max(3, (cfg && cfg.da && cfg.da.resolutionTimeout) || 8) * 1000;
                    poll = setInterval(function () {
                        // null = the engine ANSWERED with no result (dead page,
                        // rule found nothing): waiting out the timeout for that
                        // is pure stall.
                        if (fake.IMGS_c_resolved === null) { finish(null); return; }
                        var cands = _mdExtractFromFake(fake);
                        if (cands) finish(cands);
                    }, 150);
                    timer = setTimeout(function () {
                        if (attempts < 2) {
                            if (cfg.hz.debugRules) console.log('[gallery-resolve] retry', attempts + 1, url);
                            arm();
                            return;
                        }
                        console.warn(cfg.app?.name + ': [gallery-resolve] failed: ' + url);
                        if (cfg.hz.debugRules) {
                            // Why did it time out? pending = the engine still
                            // holds the "{URL, params}" marker (no answer ever
                            // landed); album = a mini-album was registered;
                            // queued = the request was sent and never resolved.
                            console.log('[gallery-resolve] timeout', {
                                pending: !!(fake.IMGS_c_resolved && typeof fake.IMGS_c_resolved === 'object'),
                                album: !!fake.IMGS_album,
                                queued: PVI.resolving.indexOf(fake) !== -1,
                                resolvedT: fake.IMGS_c_resolved === null ? 'null' : typeof fake.IMGS_c_resolved,
                                elapsed: Date.now() - started,
                            });
                        }
                        finish(_mdExtractFromFake(fake));
                    }, timeoutMs);
                };
                arm();
            });
        };

        var _mdFlattenOne = function (res) {
            var out = [];
            _mdFlattenCandidates(out, res);
            return out.length ? out : null;
        };

        var ensureCss = function () {
            var sr = PVI.ROOT_SHADOW;
            if (!sr || sr.getElementById('md-gallery-style')) return;
            var st = doc.createElement('style');
            st.id = 'md-gallery-style';
            // The button bar is a STICKY row pinned to the top INSIDE the
            // gallery window (#imagus-gallery = the scrollable grid itself).
            // CRITICAL #1: upstream styles EVERY direct GLR child as a grid
            // cell (#imagus-gallery > * { width: grid-size; height:
            // grid-size }) — the bar MUST be sized through the same-strength
            // selector below or it renders as a 150x150 slot and shifts the
            // grid.
            // CRITICAL #2 (the "empty column" regression): the engine sizes
            // the window with only 8px width slack. ANY extra content height
            // produces a vertical scrollbar, which steals ~15px of CONTENT
            // WIDTH and drops the last cell of every row (a column-wide gap
            // on the right). The bar therefore contributes NET ZERO flow
            // height: fixed 40px height, margin-bottom −40px cancels it, and
            // margin-top −8px + the 8px flex gap cancel each other — the
            // first row lands exactly where upstream puts it (top: 8px) and
            // the scroll behavior is byte-identical to a bar-less grid.
            // The bar overlays the top 40px of the first row TRANSPARENTLY:
            // pointer-events:none on the strip lets clicks pass to the images
            // underneath; only the (opaque) buttons at the LEFT edge receive
            // events — the engine's toolbar lives on the right side of the
            // popup and must not be covered. Checkboxes stay in the cells'
            // BOTTOM-left corner, clear of the strip.
            st.textContent = ''
                + '#imagus-gallery > .md-gbar{position:sticky;top:0;width:auto;height:40px;box-sizing:border-box;flex-basis:100%;display:flex;gap:8px;justify-content:flex-start;align-items:center;padding:5px 10px;margin:-8px -8px -40px;background:transparent;pointer-events:none;z-index:10;font:13px/1.2 sans-serif;}'
                + '.md-gbar button{padding:6px 14px;border:0;border-radius:6px;background:#3a4150;color:#fff;font-weight:600;cursor:pointer;pointer-events:auto;box-shadow:0 1px 4px rgba(0,0,0,.45);}'
                + '.md-gbar button:hover{background:#4a5364;}'
                // All bar buttons share the neutral style; the disabled
                // state is the only visual variation (a disabled hover
                // cannot override it: this rule follows button:hover).
                + '.md-gbar button:disabled{background:#2a2f38;color:#8a919c;cursor:default;}'
                + '.md-gcheck{position:absolute;bottom:6px;left:6px;width:20px;height:20px;border:2px solid #fff;border-radius:5px;background:rgba(0,0,0,.45);cursor:pointer;z-index:3;}'
                + '.md-gcell.md-gsel > .md-gcheck{background:#2f7df6;border-color:#fff;}'
                + '.md-gcell.md-gsel > img,.md-gcell.md-gsel > video{outline:3px solid #2f7df6;outline-offset:-3px;}';
            sr.appendChild(st);
        };

        var cellCount = 0;

        // P1 (audit 2026-09-08): true while a gallery save is in flight. A
        // checkbox click during the resolve phase called updatePanel(), which
        // unconditionally re-enabled the Save buttons mid-save; a second Save
        // then re-entered doSave -> openDownloadProgress -> an unconditional
        // resetMassDownloadSession() that aborted in-flight fetches and
        // re-downloaded completed files as uniquified duplicates. The flag
        // guards updatePanel's button writes and doSave re-entry. It is
        // cleared ONLY in afterReports: hidePanel does not reset it (hiding
        // the gallery does not cancel the in-flight save) — if the chain ever
        // wedges permanently the buttons stay locked until page reload
        // (fail-closed by design; previously the accidental unlock caused
        // duplicate disk files).
        var saving = false;

        var updatePanel = function () {
            if (!panel) return;
            panel.querySelector('[data-a="all"]').textContent = cellCount > 0 && selected.size === cellCount ? 'Deselect all' : 'Select all';
            // During a save the buttons are locked by doSave — do not let a
            // checkbox click rewrite their labels/disabled state.
            if (saving) return;
            var save = panel.querySelector('[data-a="save"]');
            save.textContent = 'Save Selected (' + selected.size + ')';
            save.disabled = selected.size === 0;
            var saveAll = panel.querySelector('[data-a="saveall"]');
            if (saveAll) saveAll.disabled = cellCount === 0;
        };

        var buildPanel = function () {
            ensureCss();
            if (panel) return panel;
            panel = doc.createElement('div');
            panel.className = 'md-gbar';
            var bAll = doc.createElement('button');
            bAll.dataset.a = 'all';
            var bSave = doc.createElement('button');
            bSave.dataset.a = 'save';
            var bSaveAll = doc.createElement('button');
            bSaveAll.dataset.a = 'saveall';
            // BG-UI: created label-less (data-a only; updatePanel just toggles
            // disabled) -> an unlabeled button. Label both once here: P1 —
            // a bar rebuilt while a save is running would otherwise show an
            // EMPTY Save button (updatePanel is guarded during a save).
            bSave.textContent = 'Save Selected';
            bSaveAll.textContent = 'Save All';
            panel.appendChild(bAll);
            panel.appendChild(bSave);
            panel.appendChild(bSaveAll);
            panel.addEventListener('click', function (ev) {
                var b = ev.target.closest ? ev.target.closest('button') : null;
                if (!b) return;
                if (b.dataset.a === 'all') toggleAll();
                else if (b.dataset.a === 'save') doSave(false);
                else if (b.dataset.a === 'saveall') doSave(true);
            });
            // First child of the grid so the sticky bar leads the scroll flow.
            PVI.GLR.insertBefore(panel, PVI.GLR.firstChild);
            updatePanel();
            return panel;
        };

        var clearSelectionUi = function () {
            selected.clear();
            if (PVI.GLR) Array.prototype.forEach.call(PVI.GLR.querySelectorAll('.md-gsel'), function (cell) {
                cell.classList.remove('md-gsel');
            });
            updatePanel();
        };

        var hidePanel = function (clearSelection) {
            // The bar lives INSIDE GLR: state 0 wipes it with innerHTML="".
            // Only drop the stale reference; state 1 hides it via GLR display.
            panel = null;
            if (clearSelection) {
                // The gallery closed: release the pacing observer so it can
                // no longer pin detached grid cells in memory (Audit BUG-12).
                if (gridIo) { gridIo.disconnect(); gridIo = null; }
                selected.clear();
                albumRef = null;
                cellCount = 0;
            }
        };

        var toggleAll = function () {
            if (!PVI.GLR || !albumRef) return;
            var boxes = PVI.GLR.querySelectorAll('.md-gcheck');
            var select = selected.size !== boxes.length;
            selected.clear();
            Array.prototype.forEach.call(boxes, function (box) {
                var cell = box.parentElement;
                var i = parseInt(box.dataset.idx, 10);
                if (select) {
                    selected.add(i);
                    if (cell) cell.classList.add('md-gsel');
                } else if (cell) cell.classList.remove('md-gsel');
            });
            updatePanel();
        };

        // "Gentle" grid loader with a page-context fallback. Fresh full-size
        // loads of preview-less cells fail on hosts like e-hentai
        // (hath.network hotlink/token semantics) while the same URL loads
        // fine once cached by the album viewer — the user had to "warm"
        // items by wheeling through the album before the grid (and the SW
        // save validation) would show them. The scheduler paces cells
        // (max 3 concurrent, viewport-aware), applies PVI.set()'s
        // &amp;->& decode that gallery() omits, and on failure escalates:
        // one delayed retry (transient 429), then a page-context fetch
        // (credentials:'include' — the mechanism our referer-retry chain
        // proved works for these hosts) materialized as a blob object URL.
        var paceGrid = function (list) {
            var queue = [];
            var active = 0;
            var MAX_ACTIVE = 3;

            var settle = function (m, ok, url) {
                active--;
                if (ok === 2) {
                    // page-fetch fallback materialized the image
                    m.dataset.mdSrc = url;
                }
                if (ok) m.dataset.mdOk = '1'; // network-proven (load or blob fetch)
                startNext();
            };

            // Route one media element through the fallback chain.
            // Stage 2 (resolver): the url may be a PAGE link (e-hentai
            // '/s/<imgkey>/<gid>-<n>' items) rather than a file. Resolve it
            // through the engine exactly like a mass-download thumbnail, then
            // load the best rendition (the same pick as mass download).
            var loadViaResolve = function (m) {
                if (_mdIsDirectMedia(m.dataset.mdSrc)) { settle(m, false); return; }
                _mdSerialized(function () { return _mdResolveCandidates(m.dataset.mdSrc); })
                    .then(function (cands) {
                        if (!m.isConnected || !cands) { settle(m, false); return; }
                        var pick = _mdPickVariant(cands, true);
                        if (!pick) { settle(m, false); return; }
                        pick = pick.replace(/^#/, '');
                        if (pick.indexOf('&amp;') !== -1) pick = pick.replace(/&amp;/g, '&');
                        m.dataset.mdSrc = pick;
                        armLoad(m);
                        m.setAttribute('src', pick);
                    })
                    .catch(function () { settle(m, false); });
            };

            var loadViaPageFetch = function (m) {
                var url = m.dataset.mdSrc;
                var controller = new AbortController();
                var timeoutId = setTimeout(function () { controller.abort(); }, 30000);
                fetch(url, { credentials: 'include', signal: controller.signal })
                    .then(function (r) {
                        if (!r.ok) throw new Error('HTTP ' + r.status);
                        return r.blob();
                    })
                    .then(function (b) {
                        clearTimeout(timeoutId);
                        if (!m.isConnected) { settle(m, false); return; }
                        var objUrl = URL.createObjectURL(b);
                        m.onload = function () { m.onload = m.onerror = null; settle(m, 2, objUrl); };
                        m.onerror = function () { m.onload = m.onerror = null; URL.revokeObjectURL(objUrl); settle(m, false); };
                        m.setAttribute('src', objUrl);
                    })
                    .catch(function () {
                        clearTimeout(timeoutId);
                        // CORS/network blocked the fetch too — leave the
                        // error state; the URL itself is likely dead.
                        settle(m, false);
                    });
            };

            var armLoad = function (m) {
                // Named closure vars — NOT named function expressions: a
                // function expression's name is visible only inside itself,
                // so sibling references (`removeEventListener('error',
                // onFail)` inside onOk) threw ReferenceError and the settle()
                // slot release never ran, deadlocking the queue after
                // MAX_ACTIVE loads ("onFail is not defined").
                var onOk = function () {
                    m.removeEventListener('load', onOk);
                    m.removeEventListener('error', onFail);
                    settle(m, true);
                };
                var onFail = function () {
                    m.removeEventListener('load', onOk);
                    m.removeEventListener('error', onFail);
                    if (!m.dataset.mdStage) {
                        // stage 1: one delayed retry for transient failures
                        m.dataset.mdStage = '1';
                        setTimeout(function () {
                            // no slot is held during the wait — nothing to release
                            if (!m.isConnected) return;
                            active++;
                            armLoad(m);
                            m.setAttribute('src', m.dataset.mdSrc);
                        }, 1500);
                        settle(m, false); // release the slot during the wait
                    } else if (!m.dataset.mdStage2) {
                        // stage 2: resolve page-links into real media urls.
                        // Release the load slot FIRST, then reserve one for
                        // the resolver chain — every terminal path of the
                        // chain settles exactly once, so the count balances.
                        m.dataset.mdStage2 = '1';
                        settle(m, false);
                        active++;
                        loadViaResolve(m);
                    } else if (!m.dataset.mdStage3) {
                        // stage 3: last resort — page-context blob fetch
                        // (same slot contract as stage 2)
                        m.dataset.mdStage3 = '1';
                        settle(m, false);
                        active++;
                        loadViaPageFetch(m);
                    } else {
                        // unreachable today (stage 3 settles via onload/
                        // onerror, never re-arms the load listeners) —
                        // safety: never leak the current slot
                        settle(m, false);
                    }
                };
                m.addEventListener('load', onOk);
                m.addEventListener('error', onFail);
            };

            var startNext = function () {
                while (active < MAX_ACTIVE && queue.length) {
                    var m = queue.shift();
                    if (!m.isConnected) continue;
                    active++;
                    armLoad(m);
                    m.setAttribute('src', m.dataset.mdSrc);
                }
            };

            // A previous decorate() may still hold an observer (gallery was
            // hidden via state 1, not fully closed): release it before wiring
            // the new one so detached cells from the old grid are not pinned.
            if (gridIo) { gridIo.disconnect(); gridIo = null; }
            try {
                gridIo = new IntersectionObserver(function (entries) {
                    entries.forEach(function (en) {
                        if (!en.isIntersecting) return;
                        var m = en.target;
                        if (gridIo) gridIo.unobserve(m);
                        queue.push(m);
                    });
                    startNext();
                }, { root: PVI.GLR, rootMargin: '200px' });
            } catch (_) {
                gridIo = null;
            }

            Array.prototype.forEach.call(PVI.GLR.querySelectorAll('img[data-idx], video[data-idx]'), function (m) {
                var i = parseInt(m.dataset.idx, 10);
                var item = list[i];
                var hasPreview = Array.isArray(item) && !!item[2];
                var s = m.getAttribute('src');
                if (hasPreview || !s) {
                    if (gridIo) gridIo.unobserve(m);
                    return; // small previews are not the limited resource
                }
                if (s.indexOf('&amp;') !== -1) s = s.replace(/&amp;/g, '&');
                m.removeAttribute('src');
                m.dataset.mdSrc = s;
                if (gridIo) gridIo.observe(m);
                else queue.push(m); // very old engines: pace without laziness
            });
            startNext();
        };

        var decorate = function () {
            var sr = PVI.ROOT_SHADOW;
            if (!sr || !PVI.GLR) return;
            ensureCss();
            // Re-open of an already-built grid (gallery() skips the rebuild):
            // boxes exist — ensure the bar is present and keep the selection.
            if (PVI.GLR.querySelector('.md-gcheck')) {
                buildPanel();
                return;
            }
            var albumId = PVI.TRG && PVI.TRG.IMGS_album;
            var list = albumId ? PVI.stack[albumId] : null;
            if (!Array.isArray(list)) return;
            albumRef = list;
            selected.clear();
            cellCount = 0;
            Array.prototype.forEach.call(PVI.GLR.children, function (cell) {
                if (cell.classList && cell.classList.contains('md-gbar')) return;
                var media = cell.firstElementChild;
                if (!media) return;
                var idx = media.dataset ? media.dataset.idx : null;
                if (idx == null) return;
                cellCount++;
                cell.classList.add('md-gcell');
                var box = doc.createElement('div');
                box.className = 'md-gcheck';
                box.dataset.idx = idx;
                box.addEventListener('click', function (ev) {
                    ev.stopPropagation();
                    var i = parseInt(this.dataset.idx, 10);
                    var on = selected.has(i);
                    if (on) { selected.delete(i); this.parentElement.classList.remove('md-gsel'); }
                    else { selected.add(i); this.parentElement.classList.add('md-gsel'); }
                    updatePanel();
                });
                cell.appendChild(box);
            });
            buildPanel();
            try { paceGrid(list); } catch (_) { /* pacing is an optimization */ }
        };

        var _mdSaveAlbumItems = function (albumList, targets, mdByCell, opts) {
            opts = opts || {};
            if (!Array.isArray(albumList) || !targets) return false;
            if (saving) return false;
            var tag = opts.tag || 'gallery';
            var statusPrefix = opts.statusPrefix || 'Gallery save';
            var logTag = opts.logTag || 'gallery-save';
            var gridOpen = opts.gridOpen === true && PVI.galleryState === 2 && PVI.GLR && albumRef === albumList;
            mdByCell = gridOpen && mdByCell ? mdByCell : {};
            var itemIndexes = [];
            if (typeof targets.forEach === 'function') targets.forEach(function (i) { itemIndexes.push(i); });
            var seen = new Set();
            var batch = [];
            var links = [];
            var queuedCount = 0;
            var unresolved = 0;
            var unresolvedUrls = [];
            var skippedReports = [];
            var isYtMseItem = function (item) {
                if (!Array.isArray(item)) return false;
                if (item._ytm) return true;
                return typeof item[1] === 'string' && item[1].includes('<imagus-extension type="videojs-ytmse"');
            };
            var eachItem = function (i) {
                var item = albumList[i];
                if (!item) return;
                if (isYtMseItem(item)) {
                    var rawU = Array.isArray(item[0]) ? item[0][0] : item[0];
                    if (typeof PVI._mdLogEvent === 'function')
                        PVI._mdLogEvent("youtube_mse_skip", "album=" + (opts.albumId || "") + " url=" + String(rawU || "").slice(0, 120));
                    skippedReports.push({ url: String(rawU || "youtube"), reason: "YouTube: use Save (720p+ with sound)" });
                    return;
                }
                // WHAT YOU SEE IS WHAT YOU SAVE: a proven grid cell url wins only
                // while the Gallery grid is open for this same album.
                var cellUrl = gridOpen ? mdByCell[String(i)] : null;
                var cands = null;
                if (!cellUrl) {
                    cands = [];
                    _mdFlattenCandidates(cands, Array.isArray(item) ? item[0] : item);
                    if (!cands.length) {
                        // videojs marker fallback carried in the caption
                        var cap = Array.isArray(item) && typeof item[1] === 'string' ? item[1] : '';
                        var m2 = /<imagus-extension type="videojs" url="([^"]+)"/i.exec(cap);
                        if (m2) cands.push(m2[1]);
                    }
                }
                // Pick like mass download's album branch: the best rendition
                // always wins (hiRes is a display pref), the other rendition(s)
                // travel as fallback candidates so a failing '#original' can
                // still fall back to the normal URL.
                var pick = cellUrl || null;
                if (!pick && cands) pick = _mdPickVariant(cands, true);
                if (!pick) {
                    // BG-2: no working preview and no resolvable candidate - a
                    // genuine death (was a silent return, invisible in the
                    // progress tab / Save Log). Count + record the album url
                    // so finish() emits a skipped row for it.
                    unresolved++;
                    var diedUrl = item;
                    if (Array.isArray(diedUrl)) diedUrl = Array.isArray(diedUrl[0]) ? diedUrl[0][0] : diedUrl[0];
                    if (typeof diedUrl === 'string' && diedUrl) unresolvedUrls.push(diedUrl.replace(/^#/, ''));
                    return;
                }
                var isHd = pick.charAt(0) === '#';
                var url = _resolveUrl(pick.replace(/^#/, ''));
                var key = _normalizeUrlKey(url);
                if (key && seen.has(key)) return;
                if (key) seen.add(key);
                var fallbacks = null;
                if (!cellUrl && cands && cands.length > 1) {
                    fallbacks = cands
                        .filter(function (u) { return typeof u === 'string' && u && u !== pick; })
                        .map(function (u) { return { url: _resolveUrl(u.replace(/^#/, '')), isHd: u.charAt(0) === '#' }; })
                        .filter(function (c) { return /^(?:https?:)?\/\//i.test(c.url); });
                    if (!fallbacks.length) fallbacks = null;
                }
                if (_mdIsDirectMedia(url) || (gridOpen && cellUrl && mdByCell[String(i)])) batch.push({ url: url, isHd: isHd, candidates: fallbacks });
                else links.push(url);   // page-link without a working preview:
                                        // needs one engine resolution pass
            };
            itemIndexes.forEach(eachItem);
            if (batch.length === 0 && links.length === 0 && unresolved === 0 && skippedReports.length === 0) return false;
            // P1: from here to afterReports the save owns the panel/session -
            // re-entry would restart the download session mid-flight.
            saving = true;
            // A previous failed attempt must not poison this one: drop the
            // negative cache entries so every item gets a fresh try.
            _mdResolveCache.forEach(function (v, k) { if (!v.cands) _mdResolveCache.delete(k); });
            var scanWasActive = !!PVI.downloadAllActive;
            if (!scanWasActive) Port.send({ cmd: 'openDownloadProgress' });
            if (typeof opts.onStart === 'function')
                opts.onStart({ scanWasActive: scanWasActive, hasLinks: links.length > 0 });
            var pendingParts = (batch.length > 0 ? 1 : 0) + (links.length > 0 ? 1 : 0);
            // NOTE: declared BEFORE finish - finish can fire synchronously
            // from the chunker when every direct item fits the first chunk.
            var finish = function () {
                pendingParts--;
                if (pendingParts > 0) return;
                // Unresolved items and YouTube MSE items must be VISIBLE: report
                // each one to the SW as a skipped progress entry (progress tab +
                // Save Log) instead of a console-only warn. Sent BEFORE the
                // done:true status (the SW drains the session 100ms after done -
                // N-02) and CHUNKED like downloadMass (25 per 10ms).
                var reports = unresolvedUrls.map(function (u) {
                    return { url: u, reason: 'Could not resolve gallery item' };
                }).concat(skippedReports);
                var reportSkipped = function (onDone) {
                    var ri = 0;
                    (function nextSkip() {
                        var rend = Math.min(ri + CHUNK, reports.length);
                        for (; ri < rend; ri++)
                            Port.send({ cmd: 'reportSkippedItem', url: reports[ri].url, reason: reports[ri].reason });
                        if (ri < reports.length) setTimeout(nextSkip, 10);
                        else onDone();
                    })();
                };
                var afterReports = function () {
                    // P1: release the lock FIRST - caller UI cleanup below
                    // calls updatePanel, which must see the buttons unlocked.
                    saving = false;
                    if (!scanWasActive) {
                        // Every item is queued before this done:true lands. N-02:
                        // an early done lets the SW's checkAllQueuesEmpty kill
                        // the session 100ms later, and late downloadMass items
                        // arrive as canceled.
                        var msg = statusPrefix + ': ' + queuedCount + ' item(s) queued.';
                        if (unresolved > 0) msg += ' ' + unresolved + ' could not be resolved.';
                        Port.send({ cmd: 'updateStatus', status: msg, done: true, sendStats: Port.snapshot() });
                    }
                    if (unresolved > 0)
                        console.warn(cfg.app?.name + ': [' + logTag + '] ' + unresolved + ' item(s) could not be resolved and were skipped');
                    if (typeof opts.onReportsDone === 'function')
                        opts.onReportsDone({ queuedCount: queuedCount, unresolved: unresolved, scanWasActive: scanWasActive });
                };
                if (reports.length > 0) reportSkipped(afterReports);
                else afterReports();
            };
            var sendMass = function (url, isHd, candidates) {
                queuedCount++;
                Port.send({
                    cmd: 'downloadMass',
                    url: url,
                    referer: window.location.href,
                    isHd: !!isHd,
                    candidates: candidates || undefined,
                    elementInfo: { tag: tag, src: '' },
                    pageDomain: mdTopDomain(window.location.href),
                    linkDomain: '',
                    fileDomain: mdTopDomain(url)
                });
            };

            // Part 1 - ready urls, chunked exactly like d337b12.
            (function sendChunk(from) {
                var end = Math.min(from + CHUNK, batch.length);
                for (var i = from; i < end; i++) sendMass(batch[i].url, batch[i].isHd, batch[i].candidates);
                if (end < batch.length) setTimeout(function () { sendChunk(end); }, 10);
                else if (batch.length > 0) finish(); // empty batch owns no part
            })(0);

            // Part 2 - page-links without a preview yet: one serialized
            // engine resolution each (single shared resolver timer), then the
            // preferred rendition goes out as a plain downloadMass task.
            var nextIdx = 0;
            var launchLinks = function () {
                while (nextIdx < links.length) {
                    (function (probe) {
                        nextIdx++;
                        _mdSerialized(function () { return _mdResolveCandidates(probe); })
                            .then(function (cands) {
                                var pick = _mdPickVariant(cands, true);
                                if (pick) {
                                    var fallbacks = null;
                                    if (cands.length > 1) {
                                        fallbacks = cands
                                            .filter(function (u) { return typeof u === 'string' && u && u !== pick; })
                                            .map(function (u) { return { url: _resolveUrl(u.replace(/^#/, '')), isHd: u.charAt(0) === '#' }; })
                                            .filter(function (c) { return /^(?:https?:)?\/\//i.test(c.url); });
                                        if (!fallbacks.length) fallbacks = null;
                                    }
                                    sendMass(_resolveUrl(pick.replace(/^#/, '')), pick.charAt(0) === '#', fallbacks);
                                } else { unresolved++; unresolvedUrls.push(probe); }
                            })
                            .catch(function () { unresolved++; unresolvedUrls.push(probe); });
                    })(links[nextIdx]);
                }
                // The pristine chain (links === 0) resolves on a microtask -
                // attaching finish() there would double-fire it next to Part
                // 1's own finish. Only the links part owns a finish().
                if (links.length > 0) _mdChain.then(finish, finish);
            };
            launchLinks();
            // BG-2: an all-dead or MSE-only save owns no part, so no finish()
            // would fire - invoke it so skipped reports/status still land.
            if (batch.length === 0 && links.length === 0) finish();
            return true;
        };

        // Direct save of the active hover/full-zoom album (no Gallery Mode).
        PVI.saveAlbum = function () {
            if (!(PVI.state > 2 || PVI.LDR_msg)) return false;
            var trg = PVI.TRG;
            var albumId = trg && trg.IMGS_album;
            if (!albumId) return false;
            var list = PVI.stack[albumId];
            if (!Array.isArray(list) || list.length < 2) return false;
            if (saving) return false;
            var targets = [];
            for (var i = 1; i < list.length; i++) {
                var item = list[i];
                if (!Array.isArray(item) || !item[0]) continue;
                var src = item[0];
                if (Array.isArray(src)) src = src[0];
                if (src) targets.push(i);
            }
            if (!targets.length) return false;
            PVI.showMsg(_("ALBUM_SAVE_START"));
            return _mdSaveAlbumItems(list, targets, {}, {
                tag: 'album',
                statusPrefix: 'Album save',
                logTag: 'album-save',
                albumId: albumId
            });
        };

        var doSave = function (all) {
            if (!albumRef) return;
            if (!all && selected.size === 0) return;
            // P1: a save is already in flight - re-entry would restart the
            // download session mid-flight (duplicate disk files).
            if (saving) return;
            // Save All: every grid cell index, not the manual selection.
            // .md-gcheck = one checkbox per cell (media nodes also carry
            // data-idx - selecting them would duplicate every index).
            var targets = all
                ? Array.prototype.map.call(PVI.GLR.querySelectorAll('.md-gcheck'), function (b) { return parseInt(b.dataset.idx, 10); })
                : Array.from(selected);
            var gridOpen = PVI.galleryState === 2 && !!PVI.GLR;
            var mdByCell = {};
            if (gridOpen) Array.prototype.forEach.call(PVI.GLR.querySelectorAll('[data-md-src]'), function (m) {
                var u = m.dataset.mdSrc;
                // blob: object urls are content-script scoped - the service
                // worker cannot fetch them; those items fall through to the
                // resolver phase instead.
                // mdOk = the loader network-proved this url for THIS session
                // (img/video load event or page-fetch blob) - trust it as a
                // download target even when it has no file extension
                // (extension-less media pages, e.g. XenForo '.../full').
                var proven = m.dataset.mdOk === '1';
                if (u && u.slice(0, 5) !== 'blob:' && (proven || _mdIsDirectMedia(u))) {
                    var k = String(m.dataset.idx);
                    if (!(k in mdByCell)) mdByCell[k] = u;
                }
            });
            var saveBtn = panel ? panel.querySelector('[data-a="save"]') : null;
            var saveAllBtn = panel ? panel.querySelector('[data-a="saveall"]') : null;
            _mdSaveAlbumItems(albumRef, targets, mdByCell, {
                tag: 'gallery',
                statusPrefix: 'Gallery save',
                logTag: 'gallery-save',
                gridOpen: gridOpen,
                onStart: function (info) {
                    // Both save buttons lock for the whole save - a second click
                    // while the chunker/resolver is running would double-send.
                    if (saveBtn) saveBtn.disabled = true;
                    if (saveAllBtn) saveAllBtn.disabled = true;
                    if (info.hasLinks && saveBtn) {
                        saveBtn.textContent = 'Resolving\u2026';
                        saveBtn.disabled = true;
                    }
                },
                onReportsDone: function (info) {
                    // clearSelectionUi calls updatePanel synchronously, which
                    // rewrites the button label - set the "Queued \u2713" feedback
                    // AFTER it, then restore the live label on the delayed
                    // updatePanel timer (1.5s).
                    clearSelectionUi();
                    if (saveBtn) {
                        saveBtn.textContent = info.queuedCount > 0 ? 'Queued \u2713' : 'Save Selected';
                        saveBtn.disabled = false;
                        setTimeout(updatePanel, 1500);
                    }
                    if (saveAllBtn) saveAllBtn.disabled = false;
                }
            });
        };

        var origGallery = PVI.gallery;
        PVI.gallery = function () {
            var r = origGallery.apply(this, arguments);
            try {
                if (PVI.galleryState === 2) decorate();
                else if (PVI.galleryState === 0) hidePanel(true);
            } catch (_) { /* feature UI must never break the engine */ }
            return r;
        };
    };
    setTimeout(_mdGalleryInstall, 0);

    // --- After-scan session status (2026-09-14) ----------------------------
    // Pure text builders for the status panel's tail phase. They read counters
    // the worker already computed (mdPendingSnapshot / the outcome ledger /
    // mdSessionSummary) and never estimate anything: the rule is counters only,
    // and a guessed ETA would be a fact we do not have.
    var MD_STATUS_POLL_MS = 1000;
    var MD_STATUS_POLL_SLOW_MS = 3000;
    var MD_STATUS_BACKOFF_AFTER_MS = 30000;   // identical answers for 30 s -> 3 s
    var MD_STATUS_GIVE_UP_MS = 300000;        // identical answers for 5 min -> stop

    var _mdCount = function (v) {
        var n = Number(v);
        return isFinite(n) && n > 0 ? Math.floor(n) : 0;
    };

    // Colours for the tail counters (user request through the issue tracker,
    // 2026-09-21): white = still running, green = downloaded, red = failed.
    // White is the panel's own colour, so an unknown kind gets '' and inherits
    // it — the map is closed on purpose rather than "any name paints something".
    var _mdStatusColor = function (kind) {
        if (kind === 'done') return '#a5d6a7';   // the same green as the finish line
        if (kind === 'fail') return '#ef9a9a';   // the red partner of the #ffcc80 note
        return '';
    };

    // "Downloaded 34 file(s) · 2 item(s) failed · 3 active · 12 queued" — every
    // part is a counter the worker owns. No denominator: skipped/failed/queued
    // cannot be turned into "N of TOTAL" without inventing the total.
    //
    // 2026-09-21 (owner report: "что считается за failed, почему такое большое
    // число"): the two units are NOT the same and the bare numbers hid it.
    // `downloaded` counts FILES saved; `failed` counts ITEMS whose every
    // candidate URL 404'd — one preview is one item even when its chain tried
    // nine URLs, and the walk can produce items the grid has no preview for. The
    // number was right and read as inflated; now the label says which unit it is.
    //
    // The parts carry a `kind` for the panel to colour (see _mdStatusColor);
    // _mdTailCounters is the plain-text view of the SAME parts, so the numbers
    // have exactly one source and the pre-2026-09-21 callers are unaffected.
    // `title` is the same rule as a tooltip on the one counter that gets
    // misread, so the explanation is available where the doubt happens.
    var _mdTailCounterParts = function (outcomes, pending) {
        var parts = [];
        if (outcomes) {
            parts.push({ text: 'Downloaded ' + _mdCount(outcomes.completed) + ' file(s)', kind: 'done' });
            if (_mdCount(outcomes.failed) > 0) {
                parts.push({
                    text: _mdCount(outcomes.failed) + ' item(s) failed',
                    kind: 'fail',
                    title: 'Items whose every candidate URL failed. One preview is one item, '
                        + 'even when its chain tried nine URLs — this is not a count of URLs.'
                });
            }
        }
        if (pending) {
            var active = _mdCount(pending.filtering) + _mdCount(pending.downloading) + _mdCount(pending.retries);
            if (active > 0) parts.push({ text: active + ' active', kind: '' });
            if (_mdCount(pending.queued) > 0) parts.push({ text: _mdCount(pending.queued) + ' queued', kind: '' });
        }
        return parts;
    };
    var _mdTailCounters = function (outcomes, pending) {
        return _mdTailCounterParts(outcomes, pending).map(function (p) {
            return p.text;
        }).join(' · ');
    };

    // "Can I close this tab?" - during the SCAN the walk itself runs in this
    // page (PVI.find over the DOM), so zero queued items do NOT mean the page is
    // free: closing it drops the walk, and the worker never gets its
    // contentScanDone. In the tail, only queued/filtering work and an active
    // referer retry still need this page (the retry fetches from this page's
    // context). An active chrome.download does not: the browser completes it.
    var _mdTabSafeToClose = function (pending, phase) {
        if (phase === 'scan') return false;
        if (!pending) return false;
        return _mdCount(pending.queued) === 0 && _mdCount(pending.filtering) === 0
            && _mdCount(pending.retries) === 0;
    };

    // The background-restart line. Counters only, and only what the recovery
    // data actually says (how many rows went back into the queue) — nothing is
    // invented about WHY the generation died; that is a separate investigation
    // (Docs/PLAN_HANDOFF_DURABILITY_2026-09-14.md).
    var _mdRestartNoteText = function (rec) {
        var requeued = _mdCount(rec && rec.requeued);
        return requeued > 0
            ? 'Background restarted — session recovered, ' + requeued + ' item(s) back in the queue, nothing lost.'
            : 'Background restarted — session recovered, nothing lost.';
    };

    var _mdDurationText = function (sec) {
        var s = Math.max(0, Math.round(Number(sec) || 0));
        var m = Math.floor(s / 60);
        return m > 0 ? m + 'm ' + (s % 60) + 's' : s + 's';
    };

    // The final line: real numbers from the outcome ledger (mdSessionSummary in
    // service-core.js), which — unlike the capped row table — still knows about
    // the files that scrolled off the bottom of the list (185 downloaded, 8 rows
    // on screen in the live log 2026-09-14).
    var _mdSummaryText = function (summary) {
        if (!summary) return '';
        // Same units as the live tail (see _mdTailCounterParts): files saved vs
        // items that ended without a file.
        var parts = ['Downloaded ' + _mdCount(summary.completed) + ' file(s)'];
        if (_mdCount(summary.failed) > 0) parts.push(_mdCount(summary.failed) + ' item(s) failed');
        if (_mdCount(summary.skipped) > 0) parts.push(_mdCount(summary.skipped) + ' item(s) skipped');
        if (_mdCount(summary.canceled) > 0) parts.push(_mdCount(summary.canceled) + ' item(s) canceled');
        if (summary.elapsedSec != null) parts.push(_mdDurationText(summary.elapsedSec));
        return parts.join(' · ');
    };

    // One identity for "the answer changed". `moving` (a row changed within the
    // last few seconds) counts as change even while every counter stands still —
    // one large file reports progress without moving a counter, and its download
    // must not be mistaken for a frozen session (that would slow the poll down
    // mid-download and, after five minutes, stop watching a live run).
    var _mdStatusKey = function (phase, outcomes, pending, walk) {
        var moving = pending && pending.idleSec != null && pending.idleSec <= 5 ? 1 : 0;
        return [phase, _mdCount(outcomes && outcomes.completed), _mdCount(outcomes && outcomes.failed),
            _mdCount(outcomes && outcomes.skipped), _mdCount(outcomes && outcomes.canceled),
            _mdCount(pending && pending.filtering), _mdCount(pending && pending.downloading),
            _mdCount(pending && pending.queued), _mdCount(pending && pending.retries),
            moving,
            // #18-1 (2026-11-29): the walk's position text is part of what the
            // user can see. Without it a slow scan whose counters stand still
            // read as "unchanged" for five minutes and the poller stopped
            // watching mid-scan — the very "banner is frozen" complaint.
            String(walk || '')].join('|');
    };
    var _mdSkipYoutubeMseAlbumItem = function (aItem, heldAlbumId, el) {
        if (!Array.isArray(aItem) || typeof aItem[1] !== "string" ||
            !aItem[1].includes('<imagus-extension type="videojs-ytmse"')) return false;
        // Mass scan must not save the raw video-only adaptive URL. The YouTube
        // MSE item is saved explicitly (720p+ with sound) via the single Save /
        // remux path; report it skipped here.
        const rawU = Array.isArray(aItem[0]) ? aItem[0][0] : aItem[0];
        PVI._mdLogEvent("youtube_mse_skip", "album=" + heldAlbumId + " url=" + String(rawU || "").slice(0, 120));
        Port.send({ cmd: "reportSkippedItem", url: String(rawU || el.href || "youtube"), reason: "YouTube: use Save (720p+ with sound)" });
        return true;
    };
    // <<< MASS-DOWNLOAD-HELPERS

    function computeStyles() {
        PVI.DBOX = {};
        PVI.DIV.style.border = "";
        PVI.DIV.style.boxShadow = "";

        const x = win.getComputedStyle(PVI.DIV);

        // temporarely until EXT rule is updated
        PVI.DIV.style.border = x.border;
        PVI.DIV.style.boxShadow = x.boxShadow;

        let y = {
            mt: "marginTop",
            mr: "marginRight",
            mb: "marginBottom",
            ml: "marginLeft",
            bt: "borderTopWidth",
            br: "borderRightWidth",
            bb: "borderBottomWidth",
            bl: "borderLeftWidth",
            pt: "paddingTop",
            pr: "paddingRight",
            pb: "paddingBottom",
            pl: "paddingLeft",
        };
        let p;
        for (const z in y) {
            if (z[0] === "m") PVI.DBOX[z] = parseInt(x[y[z]], 10);
            if (z[1] === "t" || z[1] === "b") {
                p = z[1] + (z[0] === "p" ? "p" : "bm");
                PVI.DBOX[p] = (PVI.DBOX[p] || 0) + parseInt(x[y[z]], 10);
            }
            p = (z[1] === "l" || z[1] === "r" ? "w" : "h") + (z[0] === "m" ? "m" : "pb");
            PVI.DBOX[p] = (PVI.DBOX[p] || 0) + parseInt(x[y[z]], 10);
        }
        PVI.anim = {
            maxDelay: 0,
        };
        y = "transition";
        if (x[y + "Property"]) {
            p = /,\s*/;
            p = [x[y + "Property"].split(p), x[y + "Duration"].replace(/initial/g, "0s").split(p)];
            PVI.anim.css = x[y] || PVI.DIV.style[y];
            ["opacity", "left", "top", "width", "height"].forEach(function (el) {
                var idx = p[0].indexOf(el),
                    val = parseFloat(p[1][idx]) * 1e3;
                if (val > 0 && idx > -1) {
                    PVI.anim[el] = val;
                    if (val > PVI.anim.maxDelay) PVI.anim.maxDelay = val;
                    if (el === "opacity" && x.opacity) PVI.DIV.opacity = "" + Math.max(0.01, x.opacity);
                }
            });
        }

        let s = win.getComputedStyle(PVI.CUR);
        PVI.wh.curW = parseInt(s.width, 10) || PVI.wh.curW;
        PVI.wh.curH = parseInt(s.height, 10) || PVI.wh.curH;
        s = win.getComputedStyle(PVI.LDR);
        PVI.wh.ldrW = parseInt(s.width, 10) || PVI.wh.ldrW;
        PVI.wh.ldrH = parseInt(s.height, 10) || PVI.wh.ldrH;
    }

    // Mirrors the picture; a video mirrors inside its player, so the controls stay readable.
    // IMAGUS-MD: old profiles stored a key name in hz.resizeMode; map it
    // through the legacy cfg.keys view so it still resolves to a mode.
    function keyToResizeMode(key) {
        if (!key) return RESIZE_MODE.ORIG;
        switch (key) {
            case cfg.keys.mOrig: return RESIZE_MODE.ORIG;
            case cfg.keys.mFit: return RESIZE_MODE.FIT;
            case cfg.keys.mFitW: return RESIZE_MODE.FITW;
            case cfg.keys.mFitH: return RESIZE_MODE.FITH;
            case cfg.keys.mFitBoth: return RESIZE_MODE.FITBOTH;
            case cfg.keys.mZoomLock: return RESIZE_MODE.ZOOMLOCK;
        }
    }

    var flip = function (ori) {
        const el = PVI.CNT === PVI.VIDEOJS ? PVI.VID : PVI.CNT;
        if (!el.scale) el.scale = { h: 1, v: 1 };
        el.scale[ori ? "h" : "v"] *= -1;
        ori = el.scale.h !== 1 || el.scale.v !== 1 ? "scale(" + el.scale.h + "," + el.scale.v + ")" : "";
        el.style.transform = ori;
    };

    var rotate = function (deg) {
        if (!PVI.DIV) return;
        deg = typeof deg === 'number' ? deg : (deg ? 90 : -90);
        PVI.DIV.curdeg = ((PVI.DIV.curdeg + deg) % 360 + 360) % 360;
        // a video turns inside its player instead, so the player's controls stay upright
        const popupDegrees = PVI.popupRotation();
        if (PVI.CAP && PVI.CAP.textContent && PVI.CAP.state !== 0) {
            PVI.CAP.style.display = popupDegrees ? "none" : "block";
        }
        PVI.DIV.style.transform = popupDegrees ? "rotate(" + popupDegrees + "deg)" : "";
        PVI.DIV.dataset.rotate = popupDegrees;
        if (PVI.VIDEOJS) PVI.VIDEOJS.dataset.rotate = PVI.CNT === PVI.VIDEOJS ? PVI.DIV.curdeg : 0;
        if (deg === 0) return;
        const isVideo = PVI.CNT === PVI.VIDEOJS;
        if (isVideo) PVI.setPlayerNaturalSize();
        if (!PVI.fullZm) {
            PVI.show();
        } else if (isVideo && deg % 180) {
            // a quarter turn reshapes a video's player, which keeps its zoom by swapping its size
            PVI.m_move([true, null, parseInt(PVI.DIV.style.height, 10), parseInt(PVI.DIV.style.width, 10)]);
        } else {
            PVI.m_move();
        }
    }

    async function canvasToPng(el) {
        const canvas = doc.createElement('canvas');
        canvas.width = el.videoWidth || el.naturalWidth || el.clientWidth;
        canvas.height = el.videoHeight || el.naturalHeight || el.clientHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        return new Promise((resolve, reject) => {
            try {
                canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Image export failed")), 'image/png');
            } catch (error) {
                reject(error);
            }
        });
    }

    async function imgToPngBlob() {
        try {
            return await canvasToPng(PVI.IMG);
        } catch (error) { }

        // try workaround with CORS
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => canvasToPng(img).then(resolve).catch(reject);
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = PVI.IMG.src;
        });
    }

    async function vidToPngBlob(vid) {
        try {
            return await canvasToPng(vid);
        } catch (error) { }

        // try workaround with CORS
        const offscreenVid = doc.createElement("video");
        offscreenVid.crossOrigin = "anonymous";
        offscreenVid.src = vid.currentSrc || vid.src;
        offscreenVid.currentTime = vid.currentTime;
        await new Promise((resolve, reject) => {
            offscreenVid.onseeked = resolve;
            offscreenVid.onerror = () => reject(new Error("CORS or load failure"));
        });
        setTimeout(() => {
            offscreenVid.removeAttribute("src");
            offscreenVid.load();
        }, 100);

        return await canvasToPng(offscreenVid);
    }

    var copyImg = async function () {
        try {
            PVI.showMsg(_("COPY_IMG_START"));
            let blob;
            if (PVI.isVideo()) {
                blob = await vidToPngBlob(PVI.VID);
            } else {
                blob = await imgToPngBlob();
            }

            await navigator.clipboard.write([
                new ClipboardItem({ [blob.type]: blob })
            ]);
            PVI.showMsg(_("COPY_IMG_DONE"));
        } catch (err) {
            console.error("Failed to copy image: ", err);
            PVI.showMsg(_("COPY_IMG_FAIL") + `: ${err.message}`);
        }
    }

    var copyToClipboard = function (text, msg) {
        PVI.timers.copy = undefined;
        if (!text) return;
        // execCommand's return value is NOT the success signal here: this
        // handler cancels the copy event on purpose (preventDefault below), and
        // a cancelled event makes execCommand report false even though the data
        // landed. The event firing is the honest signal.
        var copied = false;
        var oncopy = function (ev) {
            this.removeEventListener(ev.type, oncopy);
            ev.clipboardData.setData("text/plain", text);
            ev.preventDefault();
            copied = true;
        };
        doc.addEventListener("copy", oncopy);
        doc.execCommand("copy");
        if (copied) PVI.showMsg(_(msg));
    }

    var copyUrls = function (e, caption) {
        if (PVI.timers.copy) clearTimeout(PVI.timers.copy);
        let isDouble = !!PVI.timers.copy;
        let text = "";
        let msg = "COPY_URL_DONE";

        if (isDouble && e.type === "keydown" || caption) {
            text = PVI.TRG.IMGS_caption || "";
            msg = "COPY_CAPTION_DONE";
        } else if (PVI.TRG?.IMGS_album && (PVI.galleryState === 2 || isDouble)) {
            text = getAlbumClean().join("\n");
            msg = "COPY_URLS_DONE";
        }

        if (!text) {
            text = getSrc() || "";
        }

        PVI.timers.copy = setTimeout(copyToClipboard, isDouble || caption ? 0 : 500, text, msg);
    }

    var getSrc = function () {
        if (PVI.TRG?.IMGS_YT_MSE?.previewVideo && PVI.CNT === PVI.VIDEOJS) {
            return PVI.TRG.IMGS_YT_MSE.previewVideo.url;
        }
        let src = PVI.EXTENSION?.IFRAME?.src || (PVI.isVideo() ? PVI.PLAYER?.src() : PVI.CNT.src);
        return src;
    }

    var getAlbumClean = function () {
        const album = PVI.stack[PVI.TRG.IMGS_album] || [];
        if (album.length === 0) return [];

        const urls = [];
        for (let i = 1; i < album.length; i++) {
            let item = album[i];
            if (item[1]?.startsWith?.("<imagus-extension")) {
                const match = item[1].match(/url="([^"]+)"/);
                if (match) item = match[1];
            }
            let url = Array.isArray(item) ? item[0] : item;
            url = Array.isArray(url) ? url[0] : url;
            url = url?.replace?.(/^#/, "");
            if (url && !url.startsWith("data:image")) {
                urls.push(url);
            }
        }
        return urls;
    }

    // `how` is "tab", "bg" (background tab), or "popup" (popup window).  Without it, the
    // toolbar click's button and modifiers decide.
    var openTab = async function (e, how) {
        let src = getSrc();
        if (PVI.galleryState === 2 && PVI.TRG?.href) {
            src = PVI.TRG.href
        }
        if (src) {
            src = src.replace(rgxHash, "");
            if (PVI.isVideo()) {
                src += "#imagus_time=" + Math.floor(PVI.PLAYER.currentTime());
            }
            how ??=
                e.shiftKey && e.button === undefined || e.ctrlKey && e.button === 0 || e.button === 1 ? "bg" :
                e.shiftKey && e.button === 0 || e.ctrlKey ? "popup" :
                "tab";

            if (how === "bg") {
                Port.send({ cmd: "open", url: src, active: false });

            } else if (how === "popup") {
                const w = PVI.PLAYER?.videoWidth() || PVI.CNT.naturalWidth || PVI.CNT.clientWidth || 0;
                const h = PVI.PLAYER?.videoHeight() || PVI.CNT.naturalHeight || PVI.CNT.clientHeight || 0;
                Port.send({
                    cmd: "open",
                    url: src,
                    active: true,
                    inWindow: true,
                    width: Math.min(w, window.screen.width),
                    height: Math.min(h, window.screen.height),
                    top: Math.max(0, Math.floor((window.screen.height - h) / 2)),
                    left: Math.max(0, Math.floor((window.screen.width - w) / 2)),
                });

            } else {
                Port.send({ cmd: "open", url: src, active: true });
            }

            if (how !== "bg") PVI.reset();
        }
    }

    var isUrlIgnored = function(url) {
        if (!cfg.hz.grantUrlsEnabled || !cfg.grantUrls?.length || !url) return false;

        if (Array.isArray(url)) {
            return url.some(checkUrl);
        } else if (typeof url === "string") {
            return checkUrl(url);
        }

        function checkUrl(url) {
            for (const g of cfg.grantUrls) {
                try {
                    if (g.op[1] && typeof g.url === "string") {
                        g.url = new RegExp(g.url, "i");
                    }
                    if (g.op[0] === "!" && Grants.matches(url, g)) {
                        console.log(`Imagus ignore element with url: ${url}`);
                        return true;
                    }
                } catch (error) {
                    console.error("Error processing grants:", error);
                }
            }
        }
    }

    var pdsp = function (e, d, p) {
        if (!e || !e.preventDefault || !e.stopPropagation) return;
        if (d === undefined || d === true) e.preventDefault();
        if (p !== false) e.stopImmediatePropagation();
    };

    var imageSendTo = function (sf) {
        if ((!sf.url && !sf.name && !sf.url) || (sf.url && !/^http/.test(sf.url))) {
            alert(_("INVALID_URL") + ": " + sf.url.slice(0, sf.url.indexOf(":") + 1));
            return;
        }
        var i = 0;
        var urls = [];
        var hosts = cfg.tls.sendToHosts;
        for (; i < hosts.length; ++i)
            if (sf.host === i || (sf.host === undefined && hosts[i][0][0] === "+"))
                urls.push(hosts[i][1].replace("%url", encodeURIComponent(sf.url)).replace("%raw_url", sf.url));
        Port.send({ cmd: "open", url: urls, active: sf.active });
    };

    var checkBG = function (imgs) {
        if (imgs)
            if (Array.isArray((imgs = imgs.match(/\burl\(([^'")][^)]*|"[^"\\]+(?:\\.[^"\\]*)*|'[^'\\]+(?:\\.[^'\\]*)*)(?=['"]?\))/g)))) {
                var i = imgs.length;
                while (i--) imgs[i] = imgs[i].slice(/'|"/.test(imgs[i][4]) ? 5 : 4);
                return imgs;
            }
        return null;
    };

    var checkIMG = function (node) {
        var nname = node.nodeName.toUpperCase();
        if (nname === "IMG" || node.type === "image" || nname === "EMBED") return node.src;
        else if (nname === "CANVAS") return node.toDataURL();
        else if (nname === "OBJECT" && node.data) return node.data;
        else if (nname === "AREA") {
            var img = doc.querySelector('img[usemap="#' + node.parentNode.name + '"]');
            return img.src;
        } else if (nname === "VIDEO") {
            nname = doc.createElement("canvas");
            nname.width = node.clientWidth;
            nname.height = node.clientHeight;
            nname.getContext("2d").drawImage(node, 0, 0, nname.width, nname.height);
            return nname.toDataURL("image/jpeg");
        } else if (nname === "SVG") {
            const svg = new XMLSerializer().serializeToString(node);
            return `data:image/svg+xml;base64,${btoa(svg)}`;
        } else if (node.poster) {
            return node.poster;
        }
        return null;
    };

    var mdownstart, winW, winH, topWinW, topWinH;
    var rgxHash = /#(?![?!].).*/;
    var rgxIsSVG = /\.svgz?$/i;
    // var rgxIsSVG = /\.svgz?$|^data:image\/svg/i;
    var viewportDimensions = function (targetDoc) {
        var d = targetDoc || doc;
        d = (d.compatMode === "BackCompat" && d.body) || d.documentElement;
        var w = d.clientWidth;
        var h = d.clientHeight;
        if (targetDoc) return { width: w, height: h };
        if (w === winW && h === winH) return;
        winW = w;
        winH = h;
        topWinW = w;
        topWinH = h;
    };

    var releaseFreeze = function (e) {
        if (typeof PVI.freeze === "number") {
            PVI.freeze = !isDisabled();
            return;
        }
        if (e.type === "mouseup") {
            const target = eventTarget(e);
            if ([1, 3, 4].includes(e.button)) {
                if (e.button === 1 && PVI.TBAR?.contains(target)) {
                    // middle click on the toolbar
                    PVI.tbarClick(e);
                } else {
                    PVI.key_action(e);
                }
                return;
            }
            if (target !== PVI.ROOT || PVI.fullZm || e.button !== 0) return;
            if (e.ctrlKey || e.shiftKey || e.altKey) return;
            if (PVI.md_x !== e.clientX || PVI.md_y !== e.clientY) return;
            PVI.reset(true);
            return;
        }
        if (PVI.keyup_freeze_on) PVI.keyup_freeze();
    };

    var onMouseDown = function (e) {
        if (!cfg || !e.isTrusted || PVI.state < 0) return;
        const root = doc.compatMode && doc.compatMode[0] === "B" ? doc.body : doc.documentElement;
        if (e.clientX >= root.clientWidth || e.clientY >= root.clientHeight) return;
        const target = eventTarget(e);

        const isRightButton = e.button === 2;
        let shouldFreeze = isRightButton && PVI.freeze && PVI.SRC !== undefined && !isDisabled();

        if (PVI.fireHide && PVI.state < 3 && !shouldFreeze) {
            PVI.m_over({ relatedTarget: PVI.TRG });
            if (!PVI.freeze || PVI.lastScrollTRG) PVI.freeze = 1;
            return;
        }
        if (e.button === 0) {
            if (PVI.isVideo() && target?.closest?.(".vjs-control-bar")) return;

            if (PVI.fullZm) {
                if (e.fromIframe) return;
                if (e.ctrlKey || PVI.CAP?.contains(target) || PVI.fullZm === 2) {
                    mdownstart = true;
                    pdsp(e);
                    PVI.fullZm = 3;
                    PVI.setCursor("grabbing");
                    PVI.DIV.classList.add("dragging");
                    if (PVI.CUR) PVI.CUR.classList.remove("show");
                    win.addEventListener("mouseup", PVI.fzDragEnd, true);
                }
                return;
            }
            if (target === PVI.CNT) {
                PVI.md_x = e.clientX;
                PVI.md_y = e.clientY;
                return;
            }
            if (PVI.fireHide) PVI.m_over({ relatedTarget: PVI.TRG, clientX: e.clientX, clientY: e.clientY });
            if (!PVI.freeze || PVI.lastScrollTRG) PVI.freeze = 1;

            if (PVI.iFrame) {
                sendRuntimeMessage({ cmd: "from_frame", event: serializeEvent(e) });
            }
            return;
        }

        // middle button pressed
        if (e.button === 1 && (
                PVI.TBAR?.contains(target) || // on the toolbar
                PVI.state === 4 && PVI.keymap?.usesKey("M1") // visible and the middle button is bound
            )
        ) {
            e.preventDefault();
            return;
        }

        if (!isRightButton) return;
        if (cfg.hz.actTrigger === "m2") {
            if (enableUntilPageReload()) shouldFreeze = isDisabled();
            if (PVI.fireHide && shouldFreeze) {
                PVI.SRC = { m2: PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC.m2 || PVI.SRC };
            }
        } else if (PVI.keyup_freeze_on) {
            PVI.keyup_freeze();
            PVI.freeze = PVI.freeze ? 1 : 0;
        }
        mdownstart = e.timeStamp;
        PVI.md_x = e.clientX;
        PVI.md_y = e.clientY;

        if (target?.href || target?.parentNode?.href) {
            e.preventDefault();
        }

        if (PVI.iFrame) {
            sendRuntimeMessage({ cmd: "from_frame", event: serializeEvent(e) });
            return;
        }
        if (PVI.state > 2 && (cfg.hz.fzOnPress === 1 || cfg.hz.fzOnPress === 2) && !PVI.fullZm) {
            clearTimeout(PVI.timers.cursor_hide);
            clearTimeout(PVI.timers.cursor_wait);
            if (target) {
                const oldCursor = target.style.cursor;
                const oldTarget = target;
                oldTarget.style.cursor = "progress";
                PVI.timers.cursor_wait = setTimeout(() => oldTarget.style.cursor = oldCursor, 300);
            }
        }
    };

    var onContextMenu = function (e) {
        if (e.button === 2) {
            PVI.contextEvent = e;
        }

        const isCursorMoved = Math.abs(PVI.md_x - e.clientX) > 5 || Math.abs(PVI.md_y - e.clientY) > 5;
        if (!mdownstart || e.button !== 2 || isCursorMoved) {
            if (mdownstart) mdownstart = null;

            if (
                e.button === 2 &&
                (!PVI.fireHide || PVI.state > 2) &&
                isCursorMoved &&
                cfg.hz.actTrigger === "m2" &&
                !isDisabled()
            ) {
                pdsp(e);
            }
            return;
        }

        const elapsed = e.timeStamp - mdownstart >= 300;
        mdownstart = null;

        const shouldFullZoom = PVI.state > 2 && ((elapsed && cfg.hz.fzOnPress === 2) || (!elapsed && !PVI.fullZm && cfg.hz.fzOnPress === 1));

        if (shouldFullZoom) {
            PVI.runShortcutAction(PVI.fullZm || e.shiftKey ? "view.fullZoomOtherMode" : "view.fullZoom");
            pdsp(e);
            return;
        }

        var hasAltSrc = PVI.state < 3 && PVI.SRC && PVI.SRC.m2 !== undefined;

        if (hasAltSrc) {
            if (elapsed) return;
            PVI.load(PVI.SRC.m2);
            PVI.SRC = undefined;
            pdsp(e);
            return;
        }

        if (elapsed && PVI.state > 2 && !PVI.fullZm && cfg.hz.fzOnPress === 1) {
            return;
        }

        if (PVI.DIV.contains(eventTarget(e)) || e.target === PVI.ROOT) {
            pdsp(e, false);
        } else if (e.ctrlKey && !elapsed && !e.shiftKey && !e.altKey && cfg.tls.opzoom && PVI.state < 2) {
            const tags = ['IMG', 'VIDEO', 'SVG', 'CANVAS', 'EMBED', 'OBJECT', 'AREA'];
            const elements = getElementsFromPoint(e.clientX, e.clientY) || [];
            const target = elements.find(e => tags.includes(e?.nodeName?.toUpperCase())) || elements[0];
            if (!target) return;
            const imgSrc = checkIMG(target) || checkBG(win.getComputedStyle(target).backgroundImage);

            if (imgSrc) {
                PVI.TRG = PVI.nodeToReset = target;
                PVI.fireHide = true;
                savePointerPos(e);
                PVI.set(Array.isArray(imgSrc) ? imgSrc[0] : imgSrc);
                pdsp(e);
            }
        }
    };

    // Closed shadow roots hide their inner nodes from composedPath() outside the root;
    // resolve mouse events that targeted the host through PVI.ROOT_SHADOW instead.
    function eventTarget(e) {
        if (!e) return undefined;
        const first = e.composedPath?.()[0];
        if (first && first !== PVI.ROOT) return first;
        if (e.target === PVI.ROOT && typeof e.clientX === "number" && typeof e.clientY === "number" && PVI.ROOT_SHADOW?.elementFromPoint) {
            return PVI.ROOT_SHADOW.elementFromPoint(e.clientX, e.clientY) || e.target;
        }
        return first || e.target;
    }

    function getElementFromPoint(x, y) {
        return PVI.ROOT_SHADOW?.elementFromPoint(x, y) || doc.elementFromPoint(x, y);
    }

    function getElementsFromPoint(x, y, importantFirst = true) {
        let limit = 20;
        let elements = doc.elementsFromPoint(x, y);
        while (elements?.[0]?.shadowRoot && limit-- > 0) {
            let newElems = elements[0].shadowRoot.elementsFromPoint(x, y);
            newElems = newElems.filter(e => elements[0].shadowRoot.contains(e));
            if (!newElems.length) break;
            elements.unshift(...newElems);
        }

        if (importantFirst) {
            const importantTags = ['VIDEO', 'IMG', 'A'];
            elements.sort((a, b) => {
                const A = a?.nodeName?.toUpperCase() || '';
                const B = b?.nodeName?.toUpperCase() || '';
                const aImportant = importantTags.includes(A) || A.includes('PLAYER');
                const bImportant = importantTags.includes(B) || B.includes('PLAYER');
                return bImportant - aImportant;
            });
        }

        // TODO: perhaps we should also get elements with "pointer-events: none"
        return elements;
    }

    // A save can be asked for an element whose "link" is the death marker
    // (IMGS_c === true) or empty. `new URL` (upstream 11.14) throws on that
    // input, and the throw happens inside an async function — the whole save
    // would die silently. "" is the correct domain for the saveDir template.
    function urlHost(url) {
        try { return new URL(url).hostname; } catch (_) { return ""; }
    }

    // Same top-domain derivation as single-save, so `{page_domain}` and
    // `{link_domain}` put mass and single downloads into the same folder.
    function mdTopDomain(url) {
        const host = urlHost(url);
        const topDomain = /^.*?((?:[^./]*\.)?(?:[^./]{2,3}\.)?[^./?#]+)($|\?|\/|#).*/;
        const urlPrefix = /^(https?:\/\/)?(www\.)?/;
        return host.replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();
    }

    async function download(msg) {
        if (!msg) PVI.showMsg(_("DOWNLOAD_START"));
        if (!msg?.url && !msg?.alterDownload && PVI.TRG?.IMGS_YT_MSE && PVI.CNT === PVI.VIDEOJS) {
            PVI.saveYoutubeMse();
            return;
        }
        let src = msg?.url || getSrc();

        if (PVI.galleryState === 2) {
            let album = PVI.stack[PVI.TRG?.IMGS_album] || [];
            if (album.length) {
                src = album[album[0]]?.[0] || src;
                if (Array.isArray(src)) src = src[0];
            }
        }

        if (!src) return;

        if (msg?.alterDownload) {
            try {
                let resp = await fetch(src);
                if (!resp.ok) {
                    resp = await fetch(src, { credentials: "include" });
                }
                if (!resp.ok) {
                    throw new Error(`${resp.status} ${resp.statusText}`);
                }
                resp = await resp.blob();
                msg.urlName = src.substr(src.lastIndexOf('/') + 1).split('#')[0].split('?')[0];
                if (platform === "firefox") {
                    msg.blob = resp;
                } else {
                    // Chrome's SW cannot create object URLs; the page creates
                    // it and the SW asks this tab to revoke it on terminal
                    // state (F-04). msg.url stays the original URL so the
                    // fallback path still knows what it fetched.
                    msg.objectUrl = URL.createObjectURL(resp);
                }

                Port.send(msg);
            } catch(e) {
                PVI.showMsg(_("DOWNLOAD_FAILED") + ": " + (e.message || e));
            }

        } else {
            const album = PVI.stack[PVI.TRG?.IMGS_album] || [];
            const filename = album[album[0]]?.[3] || PVI.TRG?.IMGS_filename ||
                PVI.CNT.filename || PVI.VID.filename || PVI.IMG.filename;

            const topDomain = /^.*?((?:[^./]*\.)?(?:[^./]{2,3}\.)?[^./?#]+)($|\?|\/|#).*/;
            const urlPrefix = /^(https?:\/\/)?(www\.)?/;
            const link = PVI.TRG?.href || PVI.TRG?.IMGS_c || PVI.TRG?.IMGS_c_resolved?.URL || "";

            const pageDomain = win.location.hostname.replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();
            const linkDomain = urlHost(link).replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();
            const fileDomain = urlHost(src).replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();

            const type = PVI.isVideo() ? "video" : PVI.CNT.audio ? "audio" : "img";
            Port.send({
                cmd: "download",
                url: src,
                priorityExt: src.match(/#([\da-z]{3,4})$/)?.[1],
                ext: { img: "jpg", video: "mp4", audio: "mp3" }[type],
                filename,
                pageDomain,
                linkDomain,
                fileDomain,
            });
        }
    }

    function isVideoUrl(src) {
        return (
            /^[^?#]+\.(?:m(?:4[abprv]|p[34])|og[agv]|flac|webm|mov|mk[av]|f4v|mpd|m3u8)(?:$|[?#])/i.test(src) ||
            /#(mp[34]|og[gv]|webm|video)$/i.test(src)
        )
    }

    // A rule may be an async function (transformed sync-XHR rule). While it
    // awaits, the user can leave the element and the live PVI.TRG becomes null;
    // the rule's own `this.TRG` must still be the element it is resolving.
    function mdRuleContext(base, trg) {
        if (!trg || typeof Proxy !== "function") return base;
        return new Proxy(base, {
            get: function (obj, key) {
                if (key === "TRG" || key === "node") return trg;
                return obj[key];
            },
            set: function (obj, key, value) {
                obj[key] = value;
                return true;
            }
        });
    }

    function isTextInput(target) {
        const nodeName = target?.nodeName?.toUpperCase();
        return !!target && (!!target.isContentEditable || nodeName === "INPUT" || nodeName === "TEXTAREA");
    }

    function seekMediaBy(seconds, e) {
        const time = PVI.PLAYER.currentTime() + seconds;
        PVI.PLAYER.currentTime(Math.max(0, time));
        PVI.PLAYER.userActive(true);
        e.preventDefault?.();
    }

    function changeMediaVolume(delta) {
        PVI.PLAYER.volume(Math.max(0, Math.min(1, PVI.PLAYER.volume() + delta)));
        PVI.PLAYER.userActive(true);
        if (delta > 0) {
            PVI.PLAYER.muted(false);
        }
    }

    function changeMediaSpeed(delta) {
        const rate = Math.round((PVI.PLAYER.playbackRate() + delta) * 100) / 100;
        PVI.PLAYER.playbackRate(rate);
    }

    function stepMediaFrame(direction) {
        if (PVI.isAudio) {
            PVI.PLAYER.currentTime(PVI.PLAYER.currentTime() + direction * 4);
        } else {
            PVI.PLAYER.pause();
            PVI.PLAYER.currentTime(PVI.PLAYER.currentTime() + direction / 30);
        }
    }

    function setResizeMode(mode, e) {
        PVI.resizeMode = cfg.hz.resizeMode = mode;
        if (cfg.hz.resizeModeType === "memory") {
            Port.send({ cmd: "savePrefs", prefs: { hz: { resizeMode: PVI.resizeMode } } });
        }

        if (PVI.fullZm) {
            transitionOnce();
            PVI.resize(PVI.resizeMode);
        } else {
            PVI.fzEnable(e, PVI.resizeMode);
        }
    }

    // What each action in common/keybindings.js does when its shortcut is pressed.  A handler
    // that returns false leaves the event to the page; otherwise the event stops here.
    var shortcutActions = {
        "popup.reset": function () {
            if (PVI.state < 3 && PVI.fireHide) {
                PVI.m_over({ relatedTarget: PVI.TRG });
                return;
            }
            // leave the key to the browser, so it can exit fullscreen
            if (PVI.isFullscreenVideo()) return false;
            PVI.reset(true);
        },
        "media.playPause": function (e) {
            if (e.repeat) {
                // held down: play at double speed until it's released (see keyup_pause)
                if (PVI.pauseIsDown === 1) {
                    PVI.pauseIsDown = 2;
                    PVI.playerIsPaused = PVI.PLAYER.paused();
                    PVI.PLAYER.play();
                    PVI.PLAYER.playbackRate(2);
                    PVI.PLAYER.options({ inactivityTimeout: 0 });
                    PVI.PLAYER.controls(true);
                    PVI.PLAYER.userActive(true);
                }
            } else {
                PVI.pauseIsDown = 1;
                PVI.pauseKey = shortcut.key(e)[0];
                win.addEventListener("keyup", PVI.keyup_pause, true);
            }
        },
        "general.preload": function () {
            PVI.preload();
        },
        "general.toggleSite": function () {
            chrome.runtime.sendMessage({ cmd: "toggle" });
        },
        "save.save": function (e) {
            if (!e.repeat) {
                download(null, e);
            }
        },
        "save.copyImage": function () {
            copyImg();
        },
        "save.copyUrl": function (e) {
            copyUrls(e);
        },
        "view.zoomIn": function () {
            PVI.resize("+");
        },
        "view.zoomOut": function () {
            PVI.resize("-");
        },
        "album.grid": function () {
            PVI.gallery();
        },
        "view.hiRes": function () {
            PVI.hiResToggle({ shiftKey: false });
        },
        "view.hiResDefault": function () {
            PVI.hiResToggle({ shiftKey: true });
        },
        "view.fullZoom": function () {
            if (PVI.fullZm) PVI.fzDisable();
            else PVI.fzEnable({ shiftKey: false });
        },
        "view.fullZoomOtherMode": function () {
            PVI.fzEnable({ shiftKey: true });
        },
        "media.controls": function () {
            PVI.PLAYER.controls(!PVI.PLAYER.controls());
        },
        "media.forward": function (e) {
            seekMediaBy(5, e);
        },
        "media.back": function (e) {
            seekMediaBy(-5, e);
        },
        "media.forwardLong": function (e) {
            seekMediaBy(15, e);
        },
        "media.backLong": function (e) {
            seekMediaBy(-15, e);
        },
        "media.volumeUp": function () {
            changeMediaVolume(0.05);
        },
        "media.volumeDown": function () {
            changeMediaVolume(-0.05);
        },
        "media.faster": function () {
            changeMediaSpeed(0.05);
        },
        "media.slower": function () {
            changeMediaSpeed(-0.05);
        },
        "album.next": function () {
            PVI.album(1, true);
        },
        "album.previous": function () {
            PVI.album(-1, true);
        },
        "album.forward5": function () {
            PVI.album(5, true);
        },
        "album.back5": function () {
            PVI.album(-5, true);
        },
        "album.first": function () {
            PVI.album(true, true);
        },
        "album.last": function () {
            PVI.album(false, true);
        },
        "album.jump": function () {
            const album = PVI.stack[PVI.TRG.IMGS_album];
            const search = prompt("#", album.search || "") || null;
            if (search) {
                album.search = search;
                PVI.album(search, true);
            } else {
                // cancelling the prompt goes to the last item
                PVI.album(false, true);
            }
        },
        "media.nextFrame": function () {
            stepMediaFrame(1);
        },
        "media.previousFrame": function () {
            stepMediaFrame(-1);
        },
        ...Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(tenths => ["media.jumpTo" + tenths * 10, function () {
            PVI.PLAYER.currentTime(PVI.PLAYER.duration() * (tenths / 10));
            PVI.PLAYER.userActive(true);
        }])),
        "view.sizeNatural": function (e) {
            setResizeMode(RESIZE_MODE.ORIG, e);
        },
        "view.sizeFit": function (e) {
            setResizeMode(RESIZE_MODE.FIT, e);
        },
        "view.sizeFitWidth": function (e) {
            setResizeMode(RESIZE_MODE.FITW, e);
        },
        "view.sizeFitHeight": function (e) {
            setResizeMode(RESIZE_MODE.FITH, e);
        },
        "view.sizeFitBoth": function (e) {
            setResizeMode(RESIZE_MODE.FITBOTH, e);
        },
        "view.sizeZoomLock": function (e) {
            setResizeMode(RESIZE_MODE.ZOOMLOCK, e);
        },
        "view.scaleUp": function () {
            if (!PVI.fullZm && PVI.state > 2) {
                cfg.hz.scaleUp = !cfg.hz.scaleUp;
                Port.send({ cmd: "savePrefs", prefs: { hz: { scaleUp: cfg.hz.scaleUp } } });
                PVI.show();
            }
        },
        "view.fullSpace": function () {
            cfg.hz.fullspace = !cfg.hz.fullspace;
            Port.send({ cmd: "savePrefs", prefs: { hz: { fullspace: cfg.hz.fullspace } } });
            PVI.show();
        },
        "view.fullscreen": function () {
            PVI.toggleFullscreen();
        },
        "view.flipVertical": function () {
            flip(0);
        },
        "view.flipHorizontal": function () {
            flip(1);
        },
        "view.rotateLeft": function () {
            rotate(false);
        },
        "view.rotateRight": function () {
            rotate(true);
        },
        "caption.wrap": function () {
            if (PVI.CAP) PVI.CAP.style.whiteSpace = PVI.CAP.style.whiteSpace === "nowrap" ? "normal" : "nowrap";
            cfg.hz.capWrapByDef = !cfg.hz.capWrapByDef;
            Port.send({ cmd: "savePrefs", prefs: { hz: { capWrapByDef: cfg.hz.capWrapByDef } } });
        },
        "caption.cycle": function () {
            let captionState;
            switch (PVI.CAP.state) {
                case 0:
                    captionState = cfg.hz.capWH || cfg.hz.capText ? 1 : 2;
                    break;
                case 2:
                    captionState = 0;
                    break;
                default:
                    captionState = cfg.hz.capWH && cfg.hz.capText ? 0 : 2;
            }
            PVI.CAP.state = captionState;
            PVI.CAP.style.display = "none";
            PVI.updateCaption();
            PVI.show();
        },
        "general.history": function () {
            PVI.history(false);
        },
        "general.autoHistory": function () {
            PVI.history(true);
        },
        "open.sendTo": function () {
            if (PVI.CNT === PVI.IMG) imageSendTo({ url: PVI.CNT.src, active: true });
        },
        "open.sendToBackground": function () {
            if (PVI.CNT === PVI.IMG) imageSendTo({ url: PVI.CNT.src, active: false });
        },
        "open.tab": function (e) {
            openTab(e, "tab");
        },
        "open.backgroundTab": function (e) {
            openTab(e, "bg");
        },
        "open.window": function (e) {
            openTab(e, "popup");
        },
        "general.preferences": function () {
            Port.send({ cmd: "options" });
            if (!PVI.fullZm) PVI.reset();
        },
        "general.editSiteRule": function () {
            Port.send({ cmd: "edit_site_rule" });
            if (!PVI.fullZm) PVI.reset();
        },
        "media.mute": function () {
            if (PVI.CNT !== PVI.VIDEOJS) return false;
            PVI.PLAYER.muted(!PVI.PLAYER.muted());
        },
        // >>> MASS-DOWNLOAD-HOTKEY
        "save.saveAlbum": function (e) {
            if (!PVI.saveAlbum) return false;
            return PVI.saveAlbum() === false ? false : undefined;
        },
        "mass.downloadAll": function (e) {
            if (e && e.isTrusted === false) return false;
            PVI.mdStartDownloadAll(doc);
        },
        // <<< MASS-DOWNLOAD-HOTKEY
    };


    var PVI = {
        TRG: null,
        DIV: null,
        IMG: null,
        CAP: null,
        LDR: null,
        CUR: null,
        PREVIEW: null,
        POSTVIEW: null,
        HLP: doc.createElement("a"),
        anim: {},
        stack: {},
        timers: {},
        resolving: [],
        lastTRGStyle: { cursor: null, outline: null },
        lastEvent: null,
        wh: {
            ldrW: 38, ldrH: 38,
            curW: 38, curH: 38,
        },
        iFrame: undefined,
        x0: 0,
        y0: 0,
        /* state
            0 - uninitialized - PVI.DIV not created
            1 - hidden - PVI.DIV and PVI.LDR are in the DOM, but not displayed
            2 - hiding - PVI.DIV or PVI.LDR is hiding
            3 - loading - PVI.LDR is visible, but PVI.IMG is hidden
            4 - visible - PVI.IMG is visible
        */
        state: null,
        /* gallery state
            0 - not initialized
            1 - ready, hidden
            2 - visible
        */
        galleryState: 0,
        galleryGridSize: 150,
        rgxHTTPs: /^https?:\/\/(?:www\.)?/,
        pageProtocol: win.location.protocol.replace(/^(?!https?:).+/, "http:"),
        palette: {
            load: "rgb(255, 255, 255)",
            R_load: "rgb(255, 204, 204)",
            res: "rgb(222, 255, 205)",
            R_res: "rgb(255, 234, 128)",
            R_js: "rgb(200, 200, 200)",
            pile_fg: "#000",
            pile_bg: "rgb(255, 255, 0)",
        },

// >>> YOUTUBE-MSE-PROPERTIES
        _ytMse: null,
        _ytMseMeta: null,
        _ytSaving: false,
        _ytDnrHolds: new Set(),
        _ytDnrChain: Promise.resolve(),

        // Ask the background to fetch VISIONOS /player JSON (the background
        // owns the SW-only DNR Origin/Referer rule; content-script XHR is
        // blocked by CORS on non-YouTube pages).
        mdYtPlayer: function (videoId) {
            if (typeof videoId !== "string" || !/^[0-9A-Za-z_-]{11}$/.test(videoId)) {
                return Promise.resolve({ ok: false, error: "Invalid video id" });
            }
            return mdPortRequest({ cmd: "ytPlayer", videoId: videoId }).then(function (resp) {
                return resp || { ok: false, error: "No response from background" };
            });
        },

        // Ref-counted tab-scoped DNR holds for googlevideo range fetches.
        ytDnrUpdate: function (holdKey, enabled) {
            if (enabled) this._ytDnrHolds.add(holdKey);
            else this._ytDnrHolds.delete(holdKey);
            const want = this._ytDnrHolds.size > 0;
            const origin = (typeof location !== "undefined" && location.origin) || "";
            const p = this._ytDnrChain.catch(function () { }).then(function () {
                return mdPortRequest({ cmd: "ytMseDnr", enabled: want, origin: origin });
            }).then(function (resp) {
                const ok = resp && !resp.error && resp.ok !== false;
                if (want && !ok) throw new Error((resp && (resp.error || resp.message)) || "YouTube DNR rule unavailable");
                return resp || { ok: true };
            });
            this._ytDnrChain = p.catch(function () { });
            return p;
        },
        ytDnrArm: function (holdKey) {
            const self = this;
            return this.ytDnrUpdate(holdKey, true).catch(function (e) {
                self._ytDnrHolds.delete(holdKey);
                try { self.ytDnrUpdate(holdKey, false).catch(function () { }); } catch (_) { }
                throw e;
            });
        },
        ytDnrRelease: function (holdKey) {
            return this.ytDnrUpdate(holdKey, false).catch(function () { });
        },

        openYoutubeMse: function (meta) {
            if (!meta || !meta.previewVideo || !meta.audio) return;
            PVI.stopYoutubeMse();
            if (PVI.TRG) delete PVI.TRG._ytMsePreviewFailed;
            PVI.show("load");
            PVI.openVideojs(meta.previewVideo.url + "#mp4", meta);
        },
        startYoutubeMse: async function (meta) {
            let helper;
            try {
                helper = await mdLoadYoutubeMse();
            } catch (e) { PVI.ytMseFallback(meta, e); return; }
            if (!PVI.PLAYER || !PVI.VID) { PVI.ytMseFallback(meta, new Error("Video player unavailable")); return; }
            let controller;
            controller = helper.createMseController({
                video: PVI.VID,
                player: PVI.PLAYER,
                meta: meta,
                armDnr: function () { return PVI.ytDnrArm("preview"); },
                releaseDnr: function () { PVI.ytDnrRelease("preview"); },
                autoplay: cfg.hz.autoplay !== false,
                onSoundBlocked: function () {
                    if (PVI._ytMse === controller) PVI.showMsg("Autoplay muted by browser - click the mute button or press M to enable sound");
                },
                onSoundUnblocked: function () {
                    if (PVI._ytMse === controller) PVI.showMsg("Sound on");
                },
                onError: function (err) {
                    if (PVI._ytMse === controller) PVI.ytMseFallback(meta, err);
                }
            });
            PVI._ytMse = controller;
            PVI._ytMseMeta = meta;
            await controller.start();
        },
        stopYoutubeMse: function () {
            const c = PVI._ytMse;
            PVI._ytMse = null;
            PVI._ytMseMeta = null;
            if (c) { try { c.dispose(); } catch (_) { } }
        },
        ytMseFallback: function (meta, err) {
            const trg = PVI.TRG;
            if (!trg || trg.IMGS_YT_MSE !== meta || trg._ytMsePreviewFailed) return;
            trg._ytMsePreviewFailed = true;
            const c = PVI._ytMse;
            PVI._ytMse = null;
            PVI._ytMseMeta = null;
            if (c) { try { c.dispose(); } catch (_) { } }
            console.warn((cfg.app?.name || "Imagus") + ": YouTube MSE fallback: " + ((err && err.message) || err));
            PVI.showMsg("YouTube MSE unavailable - using direct video fallback");
            // Explicit direct fallback inside the YouTube path only; Save still
            // sees the descriptor on the target and can remux.
            PVI.openVideojs(meta.previewVideo.url + "#mp4");
        },
        saveYoutubeMse: async function () {
            if (PVI._ytSaving) { PVI.showMsg("YouTube save already in progress"); return; }
            const meta = PVI.TRG?.IMGS_YT_MSE;
            if (!meta) return;
            if (!meta.canSave) {
                PVI.showMsg("Save unavailable: " + (meta.saveReason || "720p+ video with sound is unavailable"));
                return;
            }
            PVI._ytSaving = true;
            let hold = false;
            let lastProgressAt = 0;
            try {
                PVI.showMsg("YouTube save: preparing 720p+ with sound...");
                const helper = await mdLoadYoutubeMse();
                const MP4Box = await mdLoadMp4Box();
                await PVI.ytDnrArm("save");
                hold = true;
                const blob = await helper.remuxYoutube(meta, MP4Box, {
                    onProgress: function (p) {
                        if (!p) return;
                        if (p.phase === "video" || p.phase === "audio") {
                            const now = Date.now();
                            if (now - lastProgressAt < 500) return;
                            lastProgressAt = now;
                            const pct = p.total ? Math.min(99, Math.round(p.received / p.total * 100)) : "";
                            PVI.showMsg("YouTube save: fetching " + p.phase + (pct !== "" ? " " + pct + "%" : "") + "...");
                        } else if (p.phase === "extract-video" || p.phase === "extract-audio") {
                            PVI.showMsg("YouTube save: preparing " + p.phase.replace("extract-", "") + "...");
                        } else if (p.phase === "mux") {
                            PVI.showMsg("YouTube save: muxing video + audio...");
                        } else if (p.phase === "done") {
                            PVI.showMsg("YouTube save: starting browser download...");
                        }
                    }
                });
                const title = String(meta.title || PVI.TRG?.IMGS_caption || "YouTube video")
                    .replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "YouTube video";
                const msg = {
                    cmd: "download",
                    url: meta.previewVideo.url,
                    filename: title + ".mp4",
                    ext: "mp4",
                    pageDomain: mdTopDomain(location.href),
                    linkDomain: mdTopDomain(location.href),
                    fileDomain: "googlevideo.com"
                };
                let contentObjectUrl = null;
                if (platform === "firefox") {
                    msg.blob = blob;
                } else {
                    contentObjectUrl = URL.createObjectURL(blob);
                    msg.objectUrl = contentObjectUrl;
                }
                const height = Number(meta.downloadVideo?.height || meta.previewVideo?.height) || 720;
                PVI.showMsg("YouTube " + height + "p with sound: saving " + (blob.size / 1048576).toFixed(1) + " MB...");
                try {
                    Port.send(msg, function (resp) {
                        if (!resp) {
                            PVI.showMsg(_("DOWNLOAD_FAILED"));
                            if (contentObjectUrl) { try { URL.revokeObjectURL(contentObjectUrl); } catch (_) { } }
                        } else if (resp.error) {
                            PVI.showMsg(_("DOWNLOAD_FAILED") + ": " + resp.error);
                            if (contentObjectUrl) { try { URL.revokeObjectURL(contentObjectUrl); } catch (_) { } }
                        } else if (resp.cmd === "download_done") {
                            PVI.showMsg(_("DOWNLOAD_DONE"));
                        }
                    });
                } catch (e) {
                    if (contentObjectUrl) { try { URL.revokeObjectURL(contentObjectUrl); } catch (_) { } }
                    throw e;
                }
            } catch (e) {
                console.warn((cfg.app?.name || "Imagus") + ": YouTube save failed: " + ((e && e.message) || e));
                PVI.showMsg("YouTube save failed: " + ((e && e.message) || e));
            } finally {
                if (hold) { try { await PVI.ytDnrRelease("save"); } catch (_) { } }
                PVI._ytSaving = false;
            }
        },

// >>> MASS-DOWNLOAD-PROPERTIES
        downloadAllActive: false,
        mdPaused: false,
        mdHeldAlbums: null,
        mdHeldReadySent: false,
        mdHeldTimer: null,
        mdHeldPromptKey: null,
        mdHeldDeadline: 0,
        mdHeldAutoCanceled: false,
        mdHeldDeadlineSent: 0,
        mdHeldReleased: false,
        mdHeldTick: null,
        downloadAllQueue: [],
        // Lazy-album page links already turned into walk steps (see
        // _mdAlbumItemNeedsResolve) — a Set so two album answers on one page
        // cannot queue the same page twice.
        mdAlbumQueued: null,
        // Album expansion is its own phase after the visible walk (see
        // processNextInQueue): the queue, its total and the phase flag.
        mdAlbumQueue: null,
        mdAlbumTotal: 0,
        mdAlbumPhase: false,
        // The page urls already waiting in the walk (visible anchors): an
        // album that lists them again must not resolve them a second time.
        mdQueuedHrefs: null,
        // The element the walk is currently waiting for (see resolve(): only it
        // skips the shared hover debounce during a scan).
        mdScanResolveFor: null,
        downloadAllTotal: 0,
        downloadAllFound: 0,
        downloadAllFiltered: 0,
        downloadAllCoveredCount: 0,
        downloadAllUnresolved: 0,
        // Phase counters/timings of the walk, shipped to the worker once (see
        // _sendScanDiagnostics) and printed in the Saved Log. Without them a
        // live run cannot answer WHERE the time went: 2026-09-13 the owner saw
        // "Scanned 320/674 in a flash, then blocks of 20 with long pauses" and
        // nothing in the log could separate a slow walk from a slow host.
        downloadAllDiag: null,
        mdEventLog: [],
        downloadAllUniqueUrls: new Set(),
        downloadAllCoveredElements: new Set(),
        downloadAllSendResponse: null,
        downloadAllStatusEl: null,
        downloadAllAudioEl: null,
        ambiguousUrlGroups: [],
        // After-scan status panel (2026-09-14). The walk ends long before the
        // WORK does: the worker keeps filtering and downloading for minutes with
        // nothing on screen (319.4 s in the live log 2026-09-14 07:35), and the
        // owner could not tell "still running" from "finished", could not see a
        // background restart, and could not know whether closing the tab was
        // safe. mdPollSessionStatus below keeps this panel alive through that
        // tail; mdStartDownloadAll asks before a second scan throws the queue
        // away (handleOpenDownloadProgress -> resetMassDownloadSession).
        mdSessionPolling: false,
        mdSessionPollTimer: null,
        mdSessionPollKey: null,        // phase+counters identity of the last answer
        mdSessionPollSameSince: 0,     // when that identity last changed (backoff)
        mdSessionPollGen: null,        // worker generation of the last answer
        mdSessionPollNote: '',         // restart banner, kept for the rest of the run
        mdSessionVisibilityHooked: false,
        mdSessionConfirmBusy: false,
        // A displayed "start over?" question owns the panel: without this the
        // next poll tick would overwrite the question (and its button) one
        // second later, leaving a dialog the user cannot answer.
        mdSessionConfirmShown: false,
        // <<< MASS-DOWNLOAD-PROPERTIES

        setState: function (state, force) {
            if (PVI.state !== -1 || force) {
                PVI.state = state;
                if (!PVI.iFrame) {
                    try {
                        chrome.runtime.sendMessage({ cmd: "to_frame", state: PVI.state, fullZm: PVI.fullZm }).catch?.(() => {});
                    } catch (_) { }
                }
            }
        },

        convertSieveRegexes: function () {
            let s = cfg.sieve,
                i;
            if (!Array.isArray(s) || !(i = s.length) || typeof (s[0].link || s[0].img) !== "string") return;
            while (i--) {
                if (s[i].link) s[i].link = RegExp(s[i].link, "i");
                if (s[i].img) s[i].img = RegExp(s[i].img, "i");
            }
        },

        create: function () {
            if (PVI.DIV || PVI.state < 0) return;

            PVI.ROOT = doc.createElement("div");
            PVI.ROOT.classList.add("imagus");
            PVI.ROOT_SHADOW = PVI.ROOT.attachShadow({ mode: "closed" });
            PVI.ROOT.style.display = "none";
            doc.documentElement.appendChild(PVI.ROOT);

            PVI.HLP = doc.createElement("a");
            PVI.DIV = doc.createElement("div");
            PVI.VID = doc.createElement("video");
            PVI.IMG = doc.createElement("img");
            PVI.CNT = PVI.IMG;
            PVI.LDR = PVI.IMG.cloneNode(false);
            PVI.CUR = doc.createElement("div");
            PVI.HVR = doc.createElement("div");
            PVI.GLR = doc.createElement("div");
            PVI.MSG = doc.createElement("div");
            PVI.PREVIEW = doc.createElement("div");
            PVI.POSTVIEW = doc.createElement("div");
            PVI.DIV.IMGS_ = PVI.DIV.IMGS_c = PVI.VID.IMGS_ = PVI.VID.IMGS_c = PVI.IMG.IMGS_ = PVI.IMG.IMGS_c = true;

            PVI.DIV.id = "imagus-popup";
            if (!cfg.hz.displayMessages) PVI.DIV.classList.add("no-messages");
            if (!cfg.hz.useAnimations) PVI.DIV.classList.add("no-animations");
            PVI.DIV.curdeg = 0;

            PVI.LDR.alt = "";
            PVI.LDR.id = "imagus-loader";
            PVI.LDR.draggable = false;
            PVI.LDR.src =
                "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHhtbG5zOng9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkveGxpbmsiIHZpZXdCb3g9IjAgMCAxMDAgMTAwIiBwcmVzZXJ2ZUFzcGVjdFJhdGlvPSJ4TWluWU1pbiBub25lIj48Zz48cGF0aCBpZD0icCIgZD0iTTMzIDQyYTEgMSAwIDAgMSA1NS0yMCAzNiAzNiAwIDAgMC01NSAyMCIvPjx1c2UgeDpocmVmPSIjcCIgdHJhbnNmb3JtPSJyb3RhdGUoNzIgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgxNDQgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgyMTYgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgyODggNTAgNTApIi8+PGFuaW1hdGVUcmFuc2Zvcm0gYXR0cmlidXRlTmFtZT0idHJhbnNmb3JtIiB0eXBlPSJyb3RhdGUiIHZhbHVlcz0iMzYwIDUwIDUwOzAgNTAgNTAiIGR1cj0iMS44cyIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiLz48L2c+PC9zdmc+";

            PVI.CUR.id = "imagus-cursor";
            PVI.CUR.style.setProperty("--imagus-hover-duration", `${cfg.hz.delay}ms`);

            PVI.IMG.alt = "";
            PVI.IMG.id = "imagus-img";
            PVI.IMG.addEventListener("error", PVI.content_onerror);
            PVI.IMG.addEventListener("load", PVI.content_onload);
            PVI.PREVIEW.id = "imagus-preview";
            PVI.POSTVIEW.id = "imagus-postview";
            PVI.DIV.appendChild(PVI.POSTVIEW);
            PVI.DIV.appendChild(PVI.PREVIEW);
            PVI.DIV.appendChild(PVI.IMG);

            PVI.VID.style.display = "none";
            PVI.VID.id = "imagus-videojs";
            PVI.VID.classList.add("video-js");
            PVI.DIV.appendChild(PVI.VID);

            if (cfg.hz.hideIdleCursor >= 50) {
                PVI.DIV.cursor_hide = function () {
                    PVI.CNT.style.cursor = "none";
                    PVI.setCursorHint(false);
                    PVI.timers.cursor_hide = null;
                };
                PVI.DIV.addEventListener("mousemove", function (e) {
                    if (!PVI.CNT.contains(e.target) || (PVI.isVideo() && PVI.VIDEOJS.clientHeight - 35 < (e.offsetY || e.layerY || 0))) {
                        clearTimeout(PVI.timers.cursor_hide);
                        return;
                    }
                    if (PVI.timers.cursor_hide) clearTimeout(PVI.timers.cursor_hide);
                    PVI.CNT.style.cursor = "";
                    PVI.timers.cursor_hide = setTimeout(PVI.DIV.cursor_hide, cfg.hz.hideIdleCursor);
                });
                PVI.DIV.addEventListener(
                    "mouseout",
                    function (e) {
                        if (e.target !== PVI.CNT) return;
                        clearTimeout(PVI.timers.cursor_hide);
                        PVI.CNT.style.cursor = "";
                    },
                    false
                );
            } else if (cfg.hz.hideIdleCursor >= 0) PVI.IMG.style.cursor = "none";

            PVI.DIV.addEventListener("dragstart", e => pdsp(e, false), true);
            PVI.ROOT.addEventListener("fullscreenchange", e => {
                PVI.DIV.classList.toggle("fs", doc.fullscreenElement === PVI.ROOT);
                computeStyles();
                PVI.resize(PVI.resizeMode || false);
            });

            let docEl = PVI.ROOT_SHADOW;
            docEl.appendChild(PVI.LDR);
            docEl.appendChild(PVI.DIV);
            docEl.appendChild(PVI.CUR);

            injectCss("content/styles.css")
            .then(() => {
                injectCss("", cfg.hz.customCss);
                computeStyles();
                PVI.createCAP();
                PVI.ROOT.style.display = "";
            })
            .catch(e => console.error(e));

            if (doc.querySelector("embed, object")) {
                try {
                    const iframe = doc.createElement("iframe");
                    iframe.setAttribute("sandbox", "");
                    PVI.DIV.insertBefore(iframe, PVI.DIV.firstElementChild);
                    PVI.DIV.firstChild.style.cssText = "z-index: -1; width: 100%; height: 100%; position: absolute; left: 0; top: 0; border: 0";
                } catch (e) { /* CSP or other error — skip iframe backdrop */ }
            }

            // mark over the hovered object
            PVI.HVR.id = "imagus-hover";
            PVI.HVR.style.cssText = `display: none;`;
            docEl.appendChild(PVI.HVR);

            // gallery container
            PVI.GLR.id = 'imagus-gallery';
            PVI.GLR.style.display = 'none';
            PVI.DIV.appendChild(PVI.GLR);
            PVI.GLR.addEventListener('mousedown', pdsp, true);
            PVI.GLR.addEventListener('click', PVI.galleryClick, true);

            // create popup toolbar
            const BUTTONS = {
                "X": { tag: "button", attrs: { "data-action": "hide", title: _("HIDE_TOOLBAR") }, nodes: [
                    { tag: "span", attrs: { class: "icon-menu" } },
                    { tag: "span", attrs: { class: "icon-close" } },
                ]},
                "S": { tag: "button", attrs: { class: "icon-download", "data-action": "download", title: _("SAVE") } },
                "D": { tag: "button", attrs: { class: "icon-download-album", "data-action": "savealbum", title: _("SAVE_ALBUM") } },
                "O": { tag: "button", attrs: { class: "icon-open", "data-action": "open", title: _("OPEN_IN_NEW_TAB") } },
                "C": { tag: "button", attrs: { class: "icon-copy", "data-action": "copy", title: _("COPY_URL") } },
                "T": { tag: "button", attrs: { class: "icon-copy-caption", "data-action": "copy_caption", title: _("COPY_CAPTION") } },
                "I": { tag: "button", attrs: { class: "icon-copy-image", "data-action": "copy_image", title: _("COPY_IMG") } },
                "G": { tag: "button", attrs: { class: "icon-gallery", "data-action": "gallery", title: _("GALLERY") } },
                "#": { tag: "button", attrs: { class: "icon-goto", "data-action": "goto", title: _("GOTO_SEARCH") } },
                "R": { tag: "button", attrs: { class: "icon-rotate", "data-action": "rotate", title: _("ROTATE_RIGHT") } },
                "F": { tag: "button", attrs: { class: "icon-fullscreen", "data-action": "fullscreen", title: _("FULLSCREEN") } },
                "P": { tag: "button", attrs: { class: "icon-preferences", "data-action": "preferences", title: _("PREFERENCES") } },
            };
            const btns = cfg.hz.toolbarButtons.toUpperCase().split("").map(b => BUTTONS[b] || null).filter(Boolean);
            buildNodes(PVI.DIV, [{
                tag: "div",
                attrs: { id: "imagus-toolbar", "data-mode": cfg.hz.toolbar },
                nodes: btns,
            }]);
            PVI.TBAR = PVI.DIV.querySelector("#imagus-toolbar");
            PVI.TBAR.addEventListener("click", PVI.tbarClick);
            PVI.TBAR.addEventListener("mousedown", PVI.tbarClick);

            // append message container
            PVI.MSG.id = "imagus-message-area";
            docEl.appendChild(PVI.MSG);

            if (!PVI.iFrame) PVI.reset();
        },

        showMsg: function(text) {
            if (PVI.iFrame) {
                chrome.runtime.sendMessage({ cmd: "from_frame", message: text });
                return;
            }
            if (!PVI.MSG) return;
            const msg = doc.createElement("p");
            msg.classList.add("imagus-message");
            msg.textContent = text;
            PVI.MSG.appendChild(msg);
            setTimeout(() => msg.remove(), 10_000);
        },

        openVideojs: async function(src, ytMseMeta) {
            // if called multiple times while Videojs still loading then only the newest `src` will be opened
            PVI.onVideojsReady = () => {
                PVI.onVideojsReady = null;
                PVI.CNT = PVI.VIDEOJS;
                PVI.VIDEOJS.IMGS_src = src;
                if (ytMseMeta) {
                    PVI.startYoutubeMse(ytMseMeta);
                    return;
                }
                PVI.PLAYER.src({
                    src: src.split('#')[0],
                    type: /(#mp4|\.(f4v|mka|mp4)($|\?))/i.test(src) ? 'video/mp4' :
                        /(#mp3|\.(wav))$/i.test(src) ? 'audio/mp3' :
                        undefined
                });
            };

            if (PVI.VIDEOJS) {
                PVI.onVideojsReady?.();
                return;
            }

            if (PVI.videojsLoading) {
                return;
            }
            PVI.videojsLoading = true;

            PVI.VID.style.display = "";
            injectCss("lib/videojs_mod.css");
            await injectJs("lib/videojs_mod.js");
            const playerOptions = {
                autoplay: cfg.hz.autoplay ? "any" : false,
                muted: false,
                controls: cfg.hz.hideControlsDelay >= 0,
                experimentalSvgIcons: true,
                liveui: true,
                playbackRates: [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2],
                loop: cfg.hz.mediaLoop === "always" || cfg.hz.mediaLoop === "default",
                preload: "auto",
                inactivityTimeout: cfg.hz.hideControlsDelay,
                plugins: {},
                // volume slider orientation, set by the "Volume control orientation" option
                controlBar: {
                    volumePanel: {
                        inline: cfg.hz.mediaVolOrient === "horizontal"
                    }
                },
                html5: {
                    vhs: {
                        // VideoJs will select an optimal quality for the given dimensions
                        bandwidth: 100 * 1024 * 1024, // 100 Mbps
                        useDevicePixelRatio: true,
                        overrideNative: true,
                        enableLowInitialPlaylist: false,
                        useNetworkInformationApi: false,
                    },
                    nativeAudioTracks: false,
                    nativeVideoTracks: false,
                },
            };

            // videojs.log.level('all');
            videojs.log.history.disable();
            videojs(PVI.VID, playerOptions, () => {
                PVI.VIDEOJS = PVI.VID.parentElement;
                PVI.PLAYER = videojs.getPlayer(PVI.VID) || PVI.VIDEOJS.player;
                PVI.setPlayerSize(400, 300);
                const qLevels = PVI.PLAYER.qualityLevels();
                const mqSelector = PVI.PLAYER.maxQualitySelector({
                    autoLabel: "Auto ",
                    disableAuto: true,
                    displayMode: 1,
                    defaultQuality: 0,
                    filterDuplicateHeights: false,
                    filterDuplicates: false,
                    showBitrates: true
                });

                const setSize = (width, height) => {
                    if (!PVI.PLAYER.isFullscreen() && width && height) {
                        PVI.setPlayerSize(width, height);
                    }
                }

                PVI.PLAYER.on("loadstart", () => {
                    PVI.show(true);
                    PVI.PLAYER.muted(false);
                });

                PVI.PLAYER.on("loadedmetadata", e => {
                    // select original audio
                    for (let aud of PVI.PLAYER.audioTracks()?.tracks_ || []) {
                        if (aud?.id?.toLowerCase().includes("original")) {
                            aud.enabled = true;
                            break;
                        }
                    }

                    if (cfg.hz.mediaLoop === "default") {
                        PVI.PLAYER.loop(PVI.PLAYER.duration() < 60);
                    }

                    const vid =
                        PVI.TRG?.IMGS_MEDIA?.nodeName === "VIDEO" ? PVI.TRG.IMGS_MEDIA :
                        PVI.TRG?.nodeName === "VIDEO" ? PVI.TRG : null;
                    if (vid) {
                        // pause the hovered video if it is not muted
                        if (!(vid.attributes?.muted || vid.muted || vid.volume === 0)) {
                            vid.pause();
                        }
                        const totalTime = vid.duration || 0;
                        let curTime = vid.currentTime || 0;
                        curTime = curTime < totalTime * 0.9 ? curTime : 0;
                        PVI.PLAYER.currentTime(curTime);
                    }

                    PVI.content_onready(e);
                    PVI.updateCaption(e);

                    PVI.PLAYER._isAudio = PVI.PLAYER.videoHeight() === 0;
                    PVI.PLAYER.audioPosterMode(PVI.PLAYER._isAudio);
                    PVI.PLAYER.poster(!PVI.PLAYER._isAudio ? "" :
                        `data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMTAwIDc1IiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMDAiIGhlaWdodD0iNzUiIGZpbGw9IiNmZmYiLz48cGF0aCBkPSJtMjkuNzYgMThoMi41MTg2djAuODE1MDNjNi4zMDI1IDEuMzkzOCA3LjAyMjcgNC4zMzExIDMuMzY4OSA4LjkzNzggMC4zODY1My00LjU3OTEtMC4wODk1MS01LjU1OTUtMy4zNjg5LTUuNzcyMnYxMS41NzZhMS40NzI5IDEuNDI1MyAwIDAgMSAwIDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY0MTYgMy4zMzQ5cy0zLjYzNzUtMC42MTAyOS0zLjYzNzUtMi4xMTgzYzAtMi4wNTE0IDIuOTEzMi0zLjgzNSA0Ljc2MDUtMy4yMDV6bTM3LjE0OCAwaDIuNTE4NnYwLjgxNTAzYzYuMjk4NSAxLjM5MzggNy4wMTg2IDQuMzMxMSAzLjM2NDkgOC45Mzc4IDAuNDA2ODgtNC41NzkxLTAuMDg5NTEtNS41NTk1LTMuMzY0OS01Ljc3MjJ2MTEuNTc2IDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY2MTkgMy4zMzQ5LTIuMDM0NCAwLjMzODYxLTMuNjYxOS0wLjYxMDI5LTMuNjYxOS0yLjExODMgMC0yLjA1MTQgMi45MTMyLTMuODM1IDQuNzYwNS0zLjIwNXYtMTMuNzUzem0tMTMuMjE5IDI3LjAyNmE0LjU4MTQgNC40MzM1IDAgMCAxIDEuODMwOSAwLjAzMTV2LTEyLjQzOGwtMTMuNjAyIDMuNzc1OXEwIDcuMzQ3MSAwIDE0LjY4NmMwIDIuMjkxNS0yLjYxMjIgMy45NjEtNC43MDc2IDQuMzMxMS0yLjU5OTkgMC40MzMxMS00LjcxMTYtMC43ODc0Ny00LjcxMTYtMi43NTYyczIuMTIzOS0zLjg3NDQgNC43MDc2LTQuMzA3NWE1LjI4OTQgNS4xMTg2IDAgMCAxIDIuNjQwNiAwLjE2NTM3di0xNy43ODFsMTcuNzE1LTMuOTAxOXYyMC4wMzNjMC4xOTUzIDIuMTI2Mi0yLjAzNDQgMy43MzY2LTMuODg5NyA0LjA0NzYtMi4xNzI3IDAuMzYyMjQtMy45MzA0LTAuNjYxNDgtMy45MzA0LTIuMjg3NiAwLTEuNjI2MSAxLjc1NzctMy4yMzY1IDMuOTMwNC0zLjU5ODd6Ii8+PC9zdmc+`,
                    );
                    const controlsTimeout = PVI.PLAYER._isAudio ? 0 : cfg.hz.hideControlsDelay;
                    PVI.PLAYER.controls(PVI.PLAYER._isAudio || cfg.hz.hideControlsDelay >= 0);
                    PVI.PLAYER.options({
                        inactivityTimeout: controlsTimeout,
                    });
                    PVI.PLAYER.cache_.inactivityTimeout = controlsTimeout;
                    PVI.PLAYER.userActive(false);
                });

                PVI.PLAYER.on("error", PVI.content_onerror);

                qLevels.on("change", () => {
                    const level = qLevels[qLevels.selectedIndex];
                    setSize(level.width, level.height);
                });

                PVI.PLAYER.on("playing", () => {
                    PVI.PLAYER.controls(PVI.PLAYER._isAudio || cfg.hz.hideControlsDelay >= 0);
                    PVI.PLAYER.options({
                        inactivityTimeout: PVI.PLAYER._isAudio ? 0 : cfg.hz.hideControlsDelay,
                    });
                    PVI.PLAYER.userActive(true);
                });

                PVI.PLAYER.on("pause", () => {
                    PVI.PLAYER.controls(true);
                });

                PVI.PLAYER.on("resize", () => {
                    const vWidth = PVI.PLAYER.videoWidth();
                    const vHeight = PVI.PLAYER.videoHeight();
                    PVI.PLAYER.width(vWidth);
                    PVI.PLAYER.height(vHeight);
                    setSize(vWidth, vHeight);
                });
                PVI.PLAYER.on("fullscreenchange", () => {
                    if (!mqSelector.selectedIndexPrevious) {
                        mqSelector.selectedIndexPrevious = mqSelector.selectedIndex;
                        mqSelector.options.disableAuto = false;
                        mqSelector.changeLevel(-1); // auto
                    } else {
                        mqSelector.changeLevel(mqSelector.selectedIndexPrevious);
                        delete mqSelector.selectedIndexPrevious;
                    }
                });
                PVI.PLAYER.on("timeupdate", PVI.updateCaption);

                PVI.PLAYER.volume(cfg.hz.mediaVolume / 100);

                PVI.videojsLoading = false;
                PVI.onVideojsReady?.();
            });
        },

        setPlayerSize: function(width, height) {
            PVI.setPlayerNaturalSize(width || PVI.PLAYER.videoWidth(), height || PVI.PLAYER.videoHeight());
            PVI.onWinResize();
        },

        // Gives the player the video's size for layout, turned with the video, so the pop-up takes
        // the shape of the picture as shown.  Without a size, it reuses the last one.
        setPlayerNaturalSize: function (width, height) {
            if (width && height) PVI.VIDEOJS.videoSize = [width, height];
            const [videoWidth, videoHeight] = PVI.VIDEOJS.videoSize ?? [PVI.VIDEOJS.naturalWidth, PVI.VIDEOJS.naturalHeight];
            const isQuarterTurn = PVI.DIV.curdeg % 180 !== 0;
            PVI.VIDEOJS.naturalWidth = isQuarterTurn ? videoHeight : videoWidth;
            PVI.VIDEOJS.naturalHeight = isQuarterTurn ? videoWidth : videoHeight;
        },

        // How far the pop-up itself is turned: a video turns inside its player instead.
        popupRotation: function () {
            return PVI.VIDEOJS && PVI.CNT === PVI.VIDEOJS ? 0 : PVI.DIV.curdeg;
        },

        createCAP: function () {
            if (PVI.CAP) return;
            PVI.CAP = doc.createElement("div");
            PVI.CAP.id = "imagus-caption";
            buildNodes(PVI.CAP, [
                { tag: "b", attrs: { style: "display: none;" } },
                { tag: "b", attrs: { style: `display: ${cfg.hz.capWH ? "inline-block" : "none"}` } },
                { tag: "b", attrs: { class: "time", style: "display: none;" } },
                { tag: "b", attrs: { class: "side" } },
                { tag: "span", attrs: { style: "color: inherit; display: " + (cfg.hz.capText ? "inline-block" : "none") } },
            ]);
            PVI.CAP_TIME = PVI.CAP.children[2];
            var e = PVI.CAP.firstElementChild;
            do {
                e.IMGS_ = e.IMGS_c = true;
            } while ((e = e.nextElementSibling));
            PVI.CAP.IMGS_ = PVI.CAP.IMGS_c = true;
            PVI.create();
            e = cfg.hz.capStyle;
            PVI.palette.wh_fg = e ? "rgb(100, 0, 0)" : "rgb(204, 238, 255)";
            PVI.palette.wh_fg_hd = e ? "rgb(255, 0, 0)" : "rgb(120, 210, 255)";
            PVI.CAP.style.cssText = `white-space: ${cfg.hz.capWrapByDef ? "pre-line" : "nowrap"};`;
            e = cfg.hz.capPos ? "bottom" : "top";
            const capShift = cfg.hz.capOver ? 0 : -18;
            PVI.CAP.overhead = Math.max(capShift, Math.min(0, PVI.DBOX[e[0] + "p"] + capShift));
            PVI.CAP.style[e] = PVI.CAP.overhead + "px";
            PVI.CAP.overhead = Math.max(0, -PVI.CAP.overhead - PVI.DBOX[e[0] + "bm"]);

            PVI.CAP.classList.toggle("bottom", cfg.hz.capPos === 1);
            PVI.CAP.classList.toggle("outside", !cfg.hz.capOver);
            PVI.CAP.classList.toggle("light", cfg.hz.capStyle === 1);
            PVI.DIV.appendChild(PVI.CAP);
        },

        prepareCaption: function (trg, caption) {
            if (caption && typeof caption === "string") {
                if (caption.includes("<")) {
                    caption = caption.replace(/<[^>]+>/g, "");
                }
                if (caption.includes("&")) {
                    PVI.domParser = PVI.domParser || new win.DOMParser();
                    caption = PVI.domParser.parseFromString(caption, "text/html").body.textContent || "";
                }
                trg.IMGS_caption = caption.trim().replace(/[\n\r]+/g, " ");
            } else trg.IMGS_caption = "";
        },

        getCapHeight() {
            return PVI.CAP?.overhead &&
                   !PVI.popupRotation() &&
                   PVI.CAP.state !== 0 &&
                   (PVI.CAP.state === 2 || (PVI.TRG?.IMGS_caption && cfg.hz.capText) || PVI.TRG?.IMGS_album || cfg.hz.capWH)
                       ? PVI.CAP.overhead
                       : 0;
        },

        flash_caption: function () {
            PVI.timers.pileflicker = 0;
            PVI.timers.pile_flash = setInterval(PVI.flick_caption, 150);
        },

        flick_caption: function () {
            if (PVI.timers.pileflicker++ >= cfg.hz.capFlashCount * 2) {
                PVI.timers.pileflicker = null;
                clearInterval(PVI.timers.pile_flash);
                return;
            }
            var s = PVI.CAP.firstChild.style;
            s.backgroundColor = s.backgroundColor === PVI.palette.pile_bg ? "red" : PVI.palette.pile_bg;
        },

        updateCaption: function (e, width, height) {
            var c = PVI.CAP,
                h;
            if (!c || c.state === 0 || !PVI.TRG) return;

            if (e?.type === "timeupdate" || e?.type === "loadedmetadata") {
                // display video remaining time
                if (PVI.PLAYER.duration()) {
                    let remain = Math.floor(PVI.PLAYER.duration() - PVI.PLAYER.currentTime());
                    if (Number.isFinite(remain) && (PVI.PLAYER._remain !== remain || e.type === "loadedmetadata")) {
                        PVI.PLAYER._remain = remain;
                        const text = `[-${Math.floor(remain / 60)}:${('0' + (remain % 60)).slice(-2)}]`;
                        PVI.CAP_TIME.textContent = text;
                        PVI.CAP_TIME.style.display = "inline-block";
                    }
                }
                return;
            }

            if (PVI.TRG?.IMGS_album)
                if (c.firstChild.style.display === "none" && (h = PVI.stack[PVI.TRG.IMGS_album]) && h[2]) {
                    h = c.firstChild.style;
                    h.color = PVI.palette.pile_fg;
                    h.backgroundColor = PVI.palette.pile_bg;
                    h.display = "inline-block";
                    if (cfg.hz.capFlashCount) {
                        if (cfg.hz.capFlashCount > 5) cfg.hz.capFlashCount = 5;
                        clearTimeout(PVI.timers.pile_flash);
                        PVI.timers.pile_flash = setTimeout(PVI.flash_caption, PVI.anim.maxDelay);
                    }
                }
            if (PVI.CNT !== PVI.IFR) {
                h = c.children[1];
                if (cfg.hz.capWH || c.state === 2) {
                    h.style.display = "inline-block";
                    h.style.color = PVI.palette[PVI.TRG.IMGS_HD === false ? "wh_fg_hd" : "wh_fg"];
                    // a turned video's player takes the turned shape, but the caption gives the video's own size
                    const size = PVI.TRG.IMGS_SVG ? PVI.stack[PVI.IMG.src] : PVI.CNT === PVI.VIDEOJS && PVI.VIDEOJS.videoSize || [PVI.CNT.naturalWidth, PVI.CNT.naturalHeight];
                    h.textContent = size.join("×");
                    const scale = Math.round((height || PVI.CNT.offsetHeight) / PVI.CNT.naturalHeight * 100);
                    if (scale !== 100 && Number.isFinite(scale) && PVI.galleryState < 2) {
                        h.textContent += ` (${scale}%)`;
                    }
                } else h.style.display = "none";
            }

            h = c.lastChild;
            if (cfg.hz.capText || c.state === 2) {
                h.textContent = PVI.TRG.IMGS_caption || "";
                h.style.display = "inline";
            } else h.style.display = "none";
            c.style.display = PVI.popupRotation() ? "none" : "block";
        },

        attrObserver: function (target, isStyle, oldValue) {
            if (isStyle) {
                var bgImage = target.style.backgroundImage;
                if (
                    oldValue &&
                    (!bgImage || oldValue.indexOf(bgImage.slice(5, -2)) !== -1) &&
                    oldValue.indexOf("opacity") === -1 &&
                    target.style.cssText.indexOf("opacity") === -1
                )
                    return;
            }
            PVI.resetNode(target);
        },

        onAttrChange: function (e) {
            if (e.attrChange !== 1) return;
            var target = e.target;
            switch (e.attrName) {
                case "style":
                    var bgImg = target.style.backgroundImage;
                    if (
                        e.prevValue &&
                        (!bgImg || e.prevValue.indexOf(bgImg.slice(5, -2)) !== -1) &&
                        e.prevValue.indexOf("opacity") === -1 &&
                        target.style.cssText.indexOf("opacity") === -1
                    )
                        return;
                // eslint-disable-next-line no-fallthrough
                case "href":
                case "src":
                case "title":
                case "alt":
                    if (target === PVI.TRG) PVI.nodeToReset = target;
                    else PVI.resetNode(target);
            }
            e.stopPropagation();
        },

        listen_attr_changes: function (node) {
            if (!PVI.mutObserver) return;
            PVI.observedNodes = PVI.observedNodes || new Set();
            if (PVI.observedNodes.has(node)) return;
            PVI.observedNodes.add(node);
            PVI.mutObserver.observe(node, PVI.mutObserverConf);
        },

        // MutationObserver has no unobserve(); rebuild the observed set after
        // a node is reset so long pages do not retain every element they ever
        // watched (F-21). Batched: one disconnect/re-observe per reset burst.
        scheduleMutRebuild: function () {
            if (PVI._mutRebuild || !PVI.mutObserver) return;
            PVI._mutRebuild = setTimeout(function () {
                PVI._mutRebuild = null;
                const obs = PVI.mutObserver;
                if (!obs || !PVI.observedNodes) return;
                obs.disconnect();
                PVI.observedNodes.forEach(function (n) {
                    if (n.isConnected) obs.observe(n, PVI.mutObserverConf);
                    else PVI.observedNodes.delete(n);
                });
            }, 0);
        },

        resetAllNodes: function () {
            const nodes = doc.querySelectorAll('a, img[src], :not(img)[style*="background-image"], a, b, i, u, strong, em, span, div, button');
            nodes.forEach(function (el) {
                if (el.IMGS_c !== undefined || el.IMGS_c_resolved !== undefined) {
                    PVI.resetNode(el);
                }
            });
        },

        resetNode: function (node, keepAlbum) {
            if (PVI.observedNodes && PVI.observedNodes.delete(node)) PVI.scheduleMutRebuild();
            delete node.IMGS_c;
            delete node.IMGS_c_resolved;
            delete node.IMGS_thumb;
            delete node.IMGS_thumb_ok;
            delete node.IMGS_SVG;
            delete node.IMGS_HD;
            delete node.IMGS_HD_stack;
            delete node.IMGS_fallback_zoom;
            delete node.IMGS_ext;
            delete node.IMGS_YT_MSE;
            delete node._ytMsePreviewFailed;
            if (!keepAlbum) {
                delete node.IMGS_album;
                delete node.IMGS_album_src;
                delete node.IMGS_album_href;
            }
            if (node.localName !== "a") return;
            var childNodes = node.querySelectorAll('img[src], :not(img)[style*="background-image"], b, i, u, strong, em, span, div, button');
            if (childNodes.length)
                [].forEach.call(childNodes, function (el) {
                    if (el.IMGS_c) PVI.resetNode(el);
                });
        },

        getImages: function (el) {
            var imgs, p;
            var isHTMLElement = el && el instanceof win.HTMLElement;
            if (isHTMLElement)
                if (el.childElementCount > 0 && el.childElementCount < 3) {
                    imgs = el.firstElementChild;
                    if (imgs.childElementCount && imgs.childElementCount < 4)
                        if (imgs.firstElementChild.localName === "img") imgs = imgs.firstElementChild;
                        else if (imgs.lastElementChild.localName === "img") imgs = imgs.lastElementChild;
                    if (imgs.src && !/\S/.test(el.textContent) && el.offsetWidth - imgs.offsetWidth < 25 && el.offsetHeight - imgs.offsetHeight < 25) el = imgs;
                } else if (
                    !el.childElementCount &&
                    el.parentNode.childElementCount <= 5 &&
                    (el.localName === "img"
                        ? el.src.lastIndexOf("data:", 0) === 0 || el.naturalWidth < 3 || el.naturalHeight < 3 || el.style.opacity === "0"
                        : !/\S/.test(el.textContent)) &&
                    !PVI.getBgUrl(el.style.backgroundImage)
                ) {
                    p = el.previousElementSibling;
                    [p && p.previousElementSibling, p, el.nextElementSibling].some(function (sib) {
                        if (
                            sib &&
                            sib.localName === "img" &&
                            sib.offsetParent === el.offsetParent &&
                            Math.abs(sib.offsetLeft - el.offsetLeft) <= 10 &&
                            Math.abs(sib.offsetTop - el.offsetTop) <= 10 &&
                            Math.abs(sib.clientWidth - el.clientWidth) <= 30 &&
                            Math.abs(sib.clientHeight - el.clientHeight) <= 30
                        ) {
                            el = sib;
                            return true;
                        }
                    });
                }
            if (el.clientWidth > topWinW * 0.8 && el.clientHeight > topWinH * 0.8 && !el.shadowRoot) return null;
            imgs = { imgSRC_o: el.currentSrc || el.src || el.data || null };
            if (!imgs.imgSRC_o && el.localName === "image") {
                imgs.imgSRC_o = el.getAttributeNS("http://www.w3.org/1999/xlink", "href");
                if (imgs.imgSRC_o) imgs.imgSRC_o = PVI.normalizeURL(imgs.imgSRC_o);
                else delete imgs.imgSRC_o;
            }
            if (imgs.imgSRC_o) {
                if (!isHTMLElement) imgs.imgSRC_o = PVI.normalizeURL(imgs.imgSRC_o);
                else if ((el.naturalWidth > 0 && el.naturalWidth < 3) || (el.naturalHeight > 0 && el.naturalHeight < 3)) imgs.imgSRC_o = null;
                if (imgs.imgSRC_o) imgs.imgSRC = imgs.imgSRC_o.replace(PVI.rgxHTTPs, "");
            }
            if (!isHTMLElement) return imgs.imgSRC ? imgs : null;
            imgs.imgBG_o = PVI.getBgUrl(el.style.backgroundImage);
            if (!imgs.imgBG_o && el.parentNode) {
                p = el.parentNode;
                const bgUrl = PVI.getBgUrl(p.style?.backgroundImage);
                if (p.offsetParent === el.offsetParent && bgUrl &&
                    Math.abs(p.offsetLeft - el.offsetLeft) <= 10 &&
                    Math.abs(p.offsetTop - el.offsetTop) <= 10 &&
                    Math.abs(p.clientWidth - el.clientWidth) <= 30 &&
                    Math.abs(p.clientHeight - el.clientHeight) <= 30
                ) {
                    imgs.imgBG_o = bgUrl;
                }
            }
            if (!imgs.imgBG_o) return imgs.imgSRC ? imgs : null;
            imgs.imgBG_o = imgs.imgBG_o.match(/\burl\(([^'")][^)]*|"[^"\\]+(?:\\.[^"\\]*)*|'[^'\\]+(?:\\.[^'\\]*)*)(?=['"]?\))/g);
            if (!imgs.imgBG_o || imgs.imgBG_o.length !== 1) return imgs.imgSRC ? imgs : null;
            el = imgs.imgBG_o[0];
            imgs.imgBG_o = PVI.normalizeURL(el.slice(/'|"/.test(el[4]) ? 5 : 4));
            imgs.imgBG = imgs.imgBG_o.replace(PVI.rgxHTTPs, "");
            return imgs;
        },

        _replace: function (rule, addr, http, param, to, trg) {
            var ret, i;
            if (typeof to === "function") PVI.node = trg;
            var r = to ? addr.replace(rule[param], to) : addr;
            if (typeof to === "function") {
                if (r === "") return 2;
                else if (r === "null") return null;
                if (r.indexOf("\n", 7) > -1) {
                    var prefixSuffix = addr.replace(rule[param], "\r").split("\r");
                    r = r.trim().split(/[\n\r]+/g);
                    ret = [];
                    for (i = 0; i < r.length; ++i) {
                        if (i > 0) r[i] = prefixSuffix[0] + r[i];
                        if (i !== r.length - 1) r[i] += prefixSuffix[1];
                        r[i] = PVI._replace(rule, r[i], http, param, "", trg);
                        if (Array.isArray(r[i])) ret = ret.concat(r[i]);
                        else ret.push(r[i]);
                    }
                    return ret.length > 1 ? ret : ret[0];
                }
            }
            if (rule.dc && ((param === "link" && rule.dc !== 2) || (param === "img" && rule.dc > 1))) r = decodeURIComponent(decodeURIComponent(r));
            if (to[0] === "#" && r[0] !== "#") r = "#" + r.replace("#", "");
            r = PVI.httpPrepend(r, http);
            ret = r.indexOf("#", 1);
            if (ret > 1 && (ret = [ret, r.indexOf("#", ret + 1)])[1] > 1) {
                ret = r.slice(ret[0], ret[1] + 1);
                r = r.split(ret).join("#");
                ret = ret.slice(1, -1).split(/ |%20/);
            } else ret = false;
            if (ret) {
                if (r[0] === "#") {
                    r = r.slice(1);
                    addr = "#";
                } else addr = "";
                for (i = 0; i < ret.length; ++i) ret[i] = addr + r.replace("#", ret[i]);
                r = ret.length > 1 ? ret : ret[0];
            }
            return r;
        },
        replace: function (rule, addr, http, param, trg) {
            var ret, i, j;
            if (PVI.toFunction(rule, "to") === false) return 1;
            if (trg.IMGS_TRG) trg = trg.IMGS_TRG;
            // UPSTREAM-HARDENING (keep on re-base, 2026-09-21): upstream assumes both
            // are strings and does `http.length - addr.length`. A live x.com hover
            // (video post, then an image in the next post) threw
            // "Cannot read properties of undefined (reading 'slice')" HERE, which
            // aborts the whole find() mid-flight and leaves the previous media on
            // screen - the user saw the video from the previous post play again.
            // "No match" is the honest answer for a caller that handed us nothing,
            // and the warning names the rule and the caller so the next occurrence
            // is diagnosable instead of mysterious: param 'link' comes from the
            // find() n.href call, param 'img' from the getImages one.
            if (typeof http !== "string" || typeof addr !== "string") {
                console.warn((cfg.app?.name || "Imagus") + ": replace() got no usable " +
                    (typeof http !== "string" ? "http prefix" : "address") +
                    " (rule " + rule?.id + ", param " + param + ", url " + (addr || "") + ") - rule skipped");
                return 1;
            }
            http = http.slice(0, http.length - addr.length);
            if (Array.isArray(rule.to)) {
                ret = [];
                for (i = 0; i < rule.to.length; ++i) {
                    j = PVI._replace(rule, addr, http, param, rule.to[i], trg);
                    if (Array.isArray(j)) ret = ret.concat(j);
                    else ret.push(j);
                }
            } else if (rule.to) ret = PVI._replace(rule, addr, http, param, rule.to, trg);
            else ret = PVI.httpPrepend(addr, http);
            return ret;
        },

        toFunction: function (rule, param, inline) {
            if (typeof rule[param] !== "function" && (inline ? /^:\s*\S/ : /^:\n\s*\S/).test(rule[param])) {
                try {
                    rule[param] = Function(
                        (cfg.hz.debugRules ? "debugger;\n" : "") +
                        "var $ = arguments; " +
                        (inline ? "return " : "") +
                        rule[param].slice(1)
                    ).bind(PVI);
                } catch (ex) {
                    console.error(cfg.app?.name + ": " + param + " - " + ex.message);
                    if (cfg.hz.debugRules) PVI.showMsg("❌ " + ex.message);
                    return false;
                }
            }
        },

        httpPrepend: function (url, preDomain) {
            if (preDomain) url = url.replace(/^(?!#?(?:https?:|\/\/|data:)|$)(#?)/, "$1" + preDomain);
            if (url[1] === "/")
                if (url[0] === "/") url = PVI.pageProtocol + url;
                else if (url[0] === "#" && url[2] === "/") url = "#" + PVI.pageProtocol + url.slice(1);
            return url;
        },

        normalizeURL: function (url) {
            if (url[1] === "/" && url[0] === "/") url = PVI.pageProtocol + url;
            PVI.HLP.href = url;
            return PVI.HLP.href;
        },

        getBgUrl: function(str) {
            return /.*(url\(['"]?([^)]*?)['"]?\))/.exec(str)?.[1];
        },

        resolve: function (URL, rule, trg, nowait, sendNow) {
            if (!trg || trg.IMGS_c) return false;
            if (trg.IMGS_c_resolved && typeof trg.IMGS_c_resolved.URL !== "string") return false;
            URL = URL.replace(rgxHash, "");
            // 2026-11-29 (e-hentai: the wrong gallery opens): a `this.res`
            // album chain carries its accumulator in PVI.res between {loop}
            // rounds. The hover debounce kills the previous chain's next
            // round, but nothing reset the accumulator, so the next gallery's
            // rule started from `this.res || []` and its album opened with the
            // PREVIOUS gallery's items. The accumulator belongs to the element
            // that started the chain: another element starts fresh, the same
            // element (a {loop} continuation) keeps it.
            // The chain's START URL is also the album's identity: the album
            // handler keys PVI.stack by it, so the stack and this replay path
            // agree and two galleries cannot share a slot through a fetched
            // URL they happen to have in common.
            // shortcut: re-hovering the SAME element while its chain is in
            // flight keeps the partial accumulator (duplicates inside its own
            // album, never another gallery's); the rendered album is replayed
            // from PVI.stack anyway.
            // Rule-internal source lookups (e.g. RuTracker's this.find({src: thumbnail}))
            // pass a synthetic target without nodeType; they must not take ownership of
            // the active {loop} chain. Gallery Save's synthetic target passes sendNow.
            if ((sendNow || trg.nodeType === 1) && PVI.res_trg !== trg) {
                PVI.res = undefined;
                PVI.res_owner = undefined;
                PVI.res_trg = trg;
                trg.IMGS_album_src = URL;
                trg.IMGS_album_href = (rule && rule.$ && typeof rule.$[0] === 'string') ? rule.$[0] : '';
            }
            if (PVI.stack[URL]) {
                trg.IMGS_album = URL;
                if (cfg.hz.debugRules) {
                    console.log("[Imagus album replay]", URL, (PVI.stack[URL].length || 0) - 1, "items");
                }
                URL = PVI.stack[URL];
                return URL[URL[0]][0];
            }
            var params, i;
            if (rule.rule) {
                params = rule;
                rule = params.rule;
            } else {
                params = {};
                i = 0;
                while (i < rule.$.length) params[i] = rule.$[i++];
                params.length = rule.$.length;
                delete rule.$;
                params.rule = rule;
            }
            if (cfg.sieve[rule.id].res === 1) rule.req_res = true;
            else if (rule.skip_resolve)
                if (typeof cfg.sieve[rule.id].res === "function") {
                    params.url = [URL];
                    return PVI.onMessage({ cmd: "resolved", id: -1, m: false, return_url: true, params: params });
                } else delete rule.skip_resolve;
            if (!cfg.hz.waitHide && ((PVI.fireHide && PVI.state > 2) || PVI.state === 2 || (PVI.hideTime && Date.now() - PVI.hideTime < 200))) nowait = true;
            trg.IMGS_c_resolved = { URL: URL, params: params };
            // sendNow: programmatic callers (Gallery Save grid) must not ride
            // the shared debounce. The SCAN is the same case: its walk resolves
            // one element at a time and waits for the answer, so a hover (or
            // any other resolve) clearing the ONE timer silently canceled the
            // element's request and the walk waited out its whole
            // da.resolutionTimeout. PVI.mdScanResolveFor names the element the
            // walk is waiting for; only THAT target skips the debounce, so a
            // user's hover during a scan still coalesces normally.
            if (sendNow || (PVI.mdScanResolveFor && PVI.mdScanResolveFor === trg)) {
                Port.send({ cmd: "resolve", url: URL, params: params, id: PVI.resolving.push(trg) - 1, scan: PVI.downloadAllActive === true, sieveRev: cfg.sieveRev || 0 });
                return null;
            }
            if (!PVI.resolve_delay) clearTimeout(PVI.timers.resolver);
            PVI.timers.resolver = setTimeout(function () {
                PVI.timers.resolver = null;
                Port.send({ cmd: "resolve", url: URL, params: params, id: PVI.resolving.push(trg) - 1, scan: PVI.downloadAllActive === true, sieveRev: cfg.sieveRev || 0 });
            }, PVI.resolve_delay || (nowait ? 50 : Math.max(50, cfg.hz.delay)));
            return null;
        },

        // 2026-11-29: a {loop} round belongs to the element that started the
        // album chain. Used by onMessage to drop a round whose user has moved
        // on — continuing it would resolve for the OLD target and reset the
        // NEW chain's accumulator.
        chainOwns: function (trg) {
            return PVI.res_trg === trg;
        },

        find: function (trg, x, y, srcOnly) {
            var i = 0,
                n = trg,
                ret = false,
                URL,
                rule,
                imgs,
                use_img,
                tmp_el,
                attrModNode;
            do {
                if (n.nodeType !== undefined) {
                    if (n.nodeType !== 1 || n === doc.body) break;
                    else if (n.localName !== "a") {
                        if (i < 4) continue;
                        else n = trg;
                    }
                }
                if (!n.href && n.localName === "a") {
                    if (n.href === "") PVI.listen_attr_changes(n);
                    break;
                }
                n.href ||= "";
                if (n instanceof win.HTMLElement) {
                    if (typeof x === "number" && typeof y === "number") {
                        tmp_el = getElementsFromPoint(x, y);
                        for (i = 0; i < tmp_el.length && i < 5; ++i) {
                            if (!tmp_el[i] || tmp_el[i] === doc.body || /^(iframe|object|embed)$/i.test(tmp_el[i].localName)) break;

                            const src =
                                tmp_el[i].href ||
                                tmp_el[i].currentSrc ||
                                tmp_el[i].src ||
                                tmp_el[i].attributes?.src?.value ||
                                tmp_el[i].style.backgroundImage.startsWith("url(") &&
                                    tmp_el[i].style.backgroundImage.slice(4, -1).replace(/["']/g, "");
                            if (!src) continue;
                            n.href ||= src;
                            var elRect = tmp_el[i].getBoundingClientRect();
                            if (x >= elRect.left && x < elRect.right && y >= elRect.top && y < elRect.bottom) {
                                var trgRect = trg.getBoundingClientRect();
                                if (
                                    trgRect.left - 10 <= elRect.left &&
                                    trgRect.right + 10 >= elRect.right &&
                                    trgRect.top - 10 <= elRect.top &&
                                    trgRect.bottom + 10 >= elRect.bottom
                                )
                                    imgs = PVI.getImages(tmp_el[i], true);
                            }
                            if (PVI.TRG) PVI.TRG.IMGS_MEDIA = tmp_el[i];
                            break;
                        }
                    }
                    if (tmp_el) tmp_el = null;
                    attrModNode = n;
                } else {
                    if (n.getAttributeNS) {
                        tmp_el = n.getAttributeNS("http://www.w3.org/1999/xlink", "href");
                        if (!tmp_el) continue;
                        n = { href: tmp_el };
                    }
                    n.href = PVI.normalizeURL(n.href);
                }
                URL = n.href.replace(PVI.rgxHTTPs, "");
                if (imgs && (URL === imgs.imgSRC || URL === imgs.imgBG)) break;
                for (i = 0; (rule = cfg.sieve[i]); ++i) {
                    if (!(rule.link && rule.link.test(URL))) {
                        if (!rule.img) continue;
                        tmp_el = rule.img.test(URL);
                        if (tmp_el) use_img = true;
                        else continue;
                    }
                    if (rule.useimg && rule.img) {
                        if (!imgs) imgs = PVI.getImages(trg);
                        if (imgs) {
                            if (imgs.imgSRC && rule.img.test(imgs.imgSRC)) {
                                use_img = [i, false];
                                break;
                            }
                            if (imgs.imgBG) {
                                use_img = rule.img.test(imgs.imgBG);
                                if (use_img) {
                                    use_img = [i, use_img];
                                    break;
                                }
                            }
                        }
                    }

                    if (cfg.hz.debugRules) {
                        console.log(`Rule ${i} matched:`, { url: URL, element: trg, image: imgs?.imgSRC || imgs?.imgBG });
                    }

                    const urlToIgnore = URL || imgs?.imgSRC || imgs?.imgBG;
                    if (srcOnly) return urlToIgnore;
                    if (isUrlIgnored(urlToIgnore)) return false;

                    if (rule.res && (!tmp_el || (!rule.to && rule.url))) {
                        // Hover must not resolve the page's own link; the mass
                        // walk may, because a page whose URL matches an album
                        // rule (pixiv artwork) exposes its own pages only there.
                        if (!(PVI.downloadAllActive && rule.res)
                            && win.location.href.replace(rgxHash, "") === n.href.replace(rgxHash, "")) break;
                        if (PVI.toFunction(rule, "url", true) === false) return 1;
                        if (typeof rule.url === "function") PVI.node = trg;
                        ret = rule.url ? URL.replace(rule[tmp_el ? "img" : "link"], rule.url) : URL;
                        ret = PVI.resolve(
                            PVI.httpPrepend(ret || URL, n.href.slice(0, n.href.length - URL.length)),
                            {
                                id: i,
                                $: [n.href].concat((URL.match(rule[tmp_el ? "img" : "link"]) || []).slice(1)),
                                loop_param: tmp_el ? "img" : "link",
                                skip_resolve: ret === "",
                            },
                            trg.IMGS_TRG || trg
                        );
                    } else ret = PVI.replace(rule, URL, n.href, tmp_el ? "img" : "link", trg);
                    if (ret === 1) return 1;
                    else if (ret === 2) ret = false;
                    if (
                        typeof ret === "string" &&
                        n !== trg &&
                        /* access the attribute directly because src property could be missed in custom media elements (new reddit for example)
                        trg.hasAttribute("src") &&
                        trg.src.replace(/^https?:\/\//, "") === ret.replace(/^#?(https?:)?\/\//, "") */
                        trg.attributes.src?.value?.replace(/^https?:\/\//, "") === ret.replace(/^#?(https?:)?\/\//, "")
                    )
                        ret = false;
                    break;
                }
                break;
            } while (++i < 5 && (n = n.parentNode));
            if (!ret && ret !== null) {
                imgs = PVI.getImages(trg) || imgs;
                if (imgs && (imgs.imgSRC || imgs.imgBG)) {
                    if (typeof use_img === "object") {
                        i = use_img[0];
                        use_img[0] = true;
                    } else {
                        i = 0;
                        use_img = [];
                    }
                    for (; (rule = cfg.sieve[i]); ++i) {
                        let mImg = "";
                        if (
                            use_img[0] ||
                            (rule.img && (
                                (imgs.imgSRC && rule.img.test(imgs.imgSRC) && (mImg = imgs.imgSRC)) ||
                                (imgs.imgBG && (use_img[1] = rule.img.test(imgs.imgBG)) && (mImg = imgs.imgBG))
                            ))
                        ) {
                            if (cfg.hz.debugRules) {
                                console.log(`Rule ${i} matched:`, { image: mImg, element: trg });
                            }
                            if (!use_img[1] && imgs.imgSRC) {
                                use_img = 1;
                                URL = imgs.imgSRC;
                                imgs = imgs.imgSRC_o;
                            } else {
                                use_img = 2;
                                URL = imgs.imgBG;
                                imgs = imgs.imgBG_o;
                            }
                            if (!rule.to && rule.res && rule.url) {
                                if (PVI.toFunction(rule, "url", true) === false) return 1;
                                if (typeof rule.url === "function") PVI.node = trg;
                                ret = URL.replace(rule.img, rule.url);
                                ret = PVI.resolve(
                                    PVI.httpPrepend(ret, imgs.slice(0, imgs.length - URL.length)),
                                    { id: i, $: [imgs].concat((URL.match(rule.img) || []).slice(1)), loop_param: "img", skip_resolve: ret === "" },
                                    trg.IMGS_TRG || trg
                                );
                            } else ret = PVI.replace(rule, URL, imgs, "img", trg);
                            if (ret === 1) return 1;
                            else if (ret === 2) return false;
                            if (trg.nodeType === 1) {
                                attrModNode = trg;
                                if (cfg.hz.history) trg.IMGS_nohistory = true;
                            }
                            break;
                        }
                    }
                }
            }

            const urlToIgnore = URL || ret;
            if (srcOnly) return urlToIgnore;
            if (isUrlIgnored(urlToIgnore)) return false;

            if (rule && rule.loop && typeof ret === "string" && rule.loop & (use_img ? 2 : 1)) {
                if ((trg.nodeType !== 1 && ret === trg.href) || trg.IMGS_loop_count > 5) return false;
                rule = ret;
                ret = PVI.find({ href: ret, IMGS_TRG: trg.IMGS_TRG || trg, IMGS_loop_count: 1 + (trg.IMGS_loop_count || 0) });
                if (ret) ret = Array.isArray(ret) ? ret.concat(rule) : [ret, rule];
                else if (ret !== null) ret = rule;
            }
            if (tmp_el === true && n) trg.IMGS_fallback_zoom = n.href;
            if (ret && (typeof ret === "string" || Array.isArray(ret))) {
                URL = /^https?:\/\//;
                URL = [
                    n && n.href && n.href.replace(URL, ""),
                    trg.nodeType === 1 && trg.src && trg.hasAttribute("src") && (trg.currentSrc || trg.src).replace(URL, ""),
                ];
                if (typeof ret === "string") ret = [ret];
                for (i = 0; i < ret.length; ++i) {
                    var url = ret[i].replace(/^#?(https?:)?\/\//, "");
                    if (URL[1] === url) {
                        if (ret[i][0] === "#") {
                            use_img = ret = false;
                            break;
                        }
                    } else if (URL[0] === url) continue;
                    if (tmp_el === true) tmp_el = 1;
                    else if (tmp_el === 1) ret.splice(i--, 1);
                }
                if (!ret.length)
                    if (trg.IMGS_fallback_zoom) {
                        ret = trg.IMGS_fallback_zoom;
                        delete trg.IMGS_fallback_zoom;
                    } else ret = false;
                else if (ret.length === 1) ret = ret[0][0] === "#" ? ret[0].slice(1) : ret[0];
            }
            if (trg.nodeType !== 1) return ret;
            imgFallbackCheck: if (trg.localName === "img" && trg.hasAttribute("src")) {
                if (ret)
                    if (ret === (trg.currentSrc || trg.src) && (!n || !n.href || n !== trg)) use_img = ret = false;
                    else if (typeof use_img === "number") use_img = 3;
                if (rgxIsSVG.test(trg.currentSrc || trg.src)) break imgFallbackCheck;
                if (trg.parentNode.localName === "picture") tmp_el = trg.parentNode.querySelectorAll("[srcset]");
                else if (trg.hasAttribute("srcset")) tmp_el = [trg];
                else tmp_el = [];
                rule = { naturalWidth: trg.naturalWidth, naturalHeight: trg.naturalHeight, src: null };
                for (i = 0; i < tmp_el.length; ++i) {
                    URL = tmp_el[i]
                        .getAttribute("srcset")
                        .trim()
                        // split with ", ", to avoid issues with URIs containing commas
                        // .split(/\s*,\s*/);
                        .split(/,\s+/);
                    var j = URL.length;
                    while (j--) {
                        var srcItem = URL[j].trim().split(/\s+/);
                        if (srcItem.length !== 2) continue;
                        var descriptor = srcItem[1].slice(-1);
                        if (descriptor === "x") srcItem[1] = trg.naturalWidth * srcItem[1].slice(0, -1);
                        else if (descriptor === "w") srcItem[1] = parseInt(srcItem[1], 10);
                        else continue;
                        if (srcItem[1] > rule.naturalWidth) {
                            rule.naturalWidth = srcItem[1];
                            PVI.HLP.href = srcItem[0];
                            rule.src = PVI.HLP.href;
                        }
                    }
                }
                if (rule.src) rule.naturalHeight *= rule.naturalWidth / trg.naturalWidth;
                if (rule.src && PVI.isEnlargeable(trg, rule)) rule = rule.src;
                else if (PVI.isEnlargeable(trg)) rule = trg.currentSrc || trg.src;
                else rule = null;
                var oParent = trg;
                i = 0;
                do {
                    if (oParent === doc.body || oParent.nodeType !== 1) break;
                    tmp_el = win.getComputedStyle(oParent);
                    if (tmp_el.position === "fixed") break;
                    if (i === 0) continue;
                    if (tmp_el.overflowY === "visible" && tmp_el.overflowX === "visible") continue;
                    switch (tmp_el.display) {
                        case "block":
                        case "inline-block":
                        case "flex":
                        case "inline-flex":
                        case "list-item":
                        case "table-caption":
                            break;
                        default:
                            continue;
                    }
                    if (rule) {
                        if (typeof rule !== "string") rule = null;
                        trg.IMGS_overflowParent = oParent;
                        break;
                    }
                    if (oParent.offsetWidth <= 32 || oParent.offsetHeight <= 32) continue;
                    if (!PVI.isEnlargeable(oParent, trg, true)) continue;
                    rule = trg.currentSrc || trg.src;
                    trg.IMGS_fallback_zoom = trg.IMGS_fallback_zoom ? [trg.IMGS_fallback_zoom, rule] : rule;
                    break;
                } while (++i < 5 && (oParent = oParent.parentNode));
                if (!rule) break imgFallbackCheck;
                attrModNode = trg;
                if (typeof ret === "object") {
                    if (trg.IMGS_fallback_zoom !== rule) trg.IMGS_fallback_zoom = trg.IMGS_fallback_zoom ? [trg.IMGS_fallback_zoom, rule] : rule;
                } else if (ret) {
                    if (ret !== rule) ret = [ret, rule];
                } else {
                    ret = rule;
                    if (cfg.hz.history) trg.IMGS_nohistory = true;
                }
            }
            if (!ret && ret !== null) {
                if (attrModNode) PVI.listen_attr_changes(attrModNode);
                return ret;
            }
            if (use_img && imgs) {
                if (use_img === 2) trg.IMGS_thumb_ok = true;
                trg.IMGS_thumb = imgs;
            } else if (use_img === 3) trg.IMGS_thumb = true;
            tmp_el = n && n.href && n.localName === 'a' ? (n.textContent || "").trim() : null;
            // Guard (upstream hardening): same detached-element case as the
            // IMGS_fallback_zoom line вЂ” the parent walk can exit with n === null.
            if (n && tmp_el === n.href) tmp_el = null;
            i = 0;
            n = trg;
            do {
                if (n.IMGS_caption || (n.title && (!trg.hasAttribute("src") || trg.src !== n.title))) trg.IMGS_caption = n.IMGS_caption || n.title;
                if (i === 0 && (isDisabled() || cfg.hz.actTrigger === "0")) trg.title = "";
                if (trg.IMGS_caption) break;
            } while (++i <= 5 && (n = n.parentNode) && n.nodeType === 1);
            if (!trg.IMGS_caption)
                if (trg.alt && trg.alt !== trg.src && trg.alt !== imgs) trg.IMGS_caption = trg.alt;
                else if (tmp_el /* && cfg.hz.capLinkText */) trg.IMGS_caption = tmp_el;
            if (trg.IMGS_caption)
                if (/* (!cfg.hz.capLinkText && trg.IMGS_caption === tmp_el) || */ trg.IMGS_caption === trg.href) delete trg.IMGS_caption;
                else PVI.prepareCaption(trg, trg.IMGS_caption);
            if (attrModNode) PVI.listen_attr_changes(attrModNode);
            return ret;
        },

        show: function (msg) {
            if (PVI.iFrame) {
                sendRuntimeMessage({
                    cmd: "from_frame",
                    msg: msg,
                    x: PVI.x,
                    y: PVI.y,
                    x0: PVI.x0,
                    y0: PVI.y0,
                });
                return;
            }
            if (typeof msg === "string") {
                PVI.HD_cursor(true);
                PVI.BOX = PVI.LDR;
                PVI.LDR.style.backgroundColor = PVI.palette[msg];
                if (msg[0] !== "R" && PVI.state !== 3 && !PVI.fullZm) {
                    PVI.setState(3);
                    PVI.LDR_msg = msg;
                }
            }
            var box;
            if (msg) {
                if (PVI.state === 2 && cfg.hz.waitHide) return;
                viewportDimensions();
                if (PVI.state < 3 || PVI.LDR_msg) {
                    PVI.LDR_msg = null;
                    win.addEventListener("wheel", PVI.onWheel, { capture: true, passive: false });
                }
                if (msg === true) {
                    PVI.BOX = PVI.DIV;
                    PVI.LDR.classList.remove("show");
                    PVI.CNT.style.display = "block";
                    const el = (PVI.CNT === PVI.IMG ? PVI.VIDEOJS : PVI.IMG);
                    if (el) el.style.display = "none";
                    if (typeof PVI.DIV.cursor_hide === "function") PVI.DIV.cursor_hide();
                } else if (PVI.state < 4) {
                    if (PVI.anim.left || PVI.anim.top) {
                        PVI.DIV.style.left = PVI.x + "px";
                        PVI.DIV.style.top = PVI.y + "px";
                    }
                    if (PVI.anim.width || PVI.anim.height) PVI.DIV.style.width = PVI.DIV.style.height = "0";
                }
                box = PVI.BOX.style;
                if (
                    (PVI.state < 3 || PVI.BOX === PVI.LDR) &&
                    !PVI.BOX.classList.contains("show") &&
                    (((PVI.anim.left || PVI.anim.top) && PVI.BOX === PVI.DIV) || PVI.BOX === PVI.LDR)
                )
                    PVI.show(null);
                PVI.BOX.classList.add("show");
                PVI.setState(PVI.BOX === PVI.LDR ? 3 : 4);

                if (cfg.hz.fzDefault && !PVI.fzDefaultSuspended && PVI.state === 4) {
                    win.requestAnimationFrame(PVI.fzEnable);
                }
                PVI.DIV.classList.toggle("album", !!PVI.TRG?.IMGS_album);
                if (PVI.TRG?.title) {
                    PVI.TRG.IMGS_title = PVI.TRG.title;
                    PVI.TRG.title = "";
                }
            }
            var x = PVI.x;
            var y = PVI.y;
            var rSide = winW - x;
            var bSide = winH - y;
            var left, top, rot, w, h, ratio;

            if ((msg === undefined && PVI.state === 4) || msg === true) {
                msg = false;
                if (PVI.TRG?.IMGS_SVG) {
                    h = PVI.stack[PVI.IMG.src];
                    w = h[0];
                    h = h[1];
                } else {
                    w = PVI.CNT.naturalWidth;
                    h = PVI.CNT.naturalHeight;
                    if (!w) {
                        msg = true;
                    }
                }
            }

            if (PVI.fullZm) {
                if (!PVI.BOX) PVI.BOX = PVI.LDR;
                if (msg === false) {
                    box = PVI.DIV.style;
                    PVI.resize(PVI.resizeMode || false);
                    PVI.updateCaption();
                } else PVI.m_move();
                return;
            }

            if (msg === false) {
                rot = PVI.popupRotation() % 180 !== 0;
                if (rot) {
                    ratio = w;
                    w = h;
                    h = ratio;
                }
                if (cfg.hz.placement === 3) {
                    box = PVI.TBOX;
                    x = box.left;
                    y = box.top;
                    rSide = winW - box.right;
                    bSide = winH - box.bottom;
                }
                box = PVI.DBOX;
                ratio = w / h;
                let lrMax = Math.max(rSide, x);
                let tbMax = Math.max(bSide, y);
                let fs = cfg.hz.fullspace || cfg.hz.placement === 2,
                    cap_size = PVI.getCapHeight(),
                    wBor = box["wm"] + (rot ? box["hpb"] : box["wpb"]),
                    hBor = box["hm"] + (rot ? box["wpb"] : box["hpb"]) + cap_size,
                    wImageAreaMin = Math.min(w, (fs ? winW : lrMax) - wBor),
                    wImageWinMin = Math.min(w, winW - wBor),
                    hImageWinMin = Math.min(h, winH - hBor),
                    hImageAreaMin = Math.min(h, (fs ? winH : tbMax) - hBor);

                if (cfg.hz.scaleUp) {
                    wImageAreaMin = wImageWinMin = winW - wBor;
                    hImageAreaMin = hImageWinMin = winH - hBor;
                }

                if ((fs = wImageAreaMin / ratio) > hImageWinMin) wImageAreaMin = hImageWinMin * ratio;
                else hImageWinMin = fs;
                if ((fs = hImageAreaMin * ratio) > wImageWinMin) hImageAreaMin = wImageWinMin / ratio;
                else wImageWinMin = fs;
                if (wImageWinMin > wImageAreaMin) {
                    w = Math.floor(wImageWinMin);
                    h = Math.ceil(hImageAreaMin);
                } else {
                    w = Math.floor(wImageAreaMin);
                    h = Math.ceil(hImageWinMin);
                }

                wImageAreaMin = w + wBor;
                hImageWinMin = h + hBor;
                wImageWinMin = PVI.TRG !== PVI.HLP && cfg.hz.minPopupDistance;
                switch (cfg.hz.placement) {
                    case 1: // cursor at pop-up side
                        hImageAreaMin = lrMax < wImageAreaMin;
                        if (hImageAreaMin && cfg.hz.fullspace && (winH - hImageWinMin <= winW - wImageAreaMin || wImageAreaMin <= lrMax)) hImageAreaMin = false;
                        left = x - (hImageAreaMin ? wImageAreaMin / 2 : x < rSide ? 0 : wImageAreaMin);
                        top = y - (hImageAreaMin ? (y < bSide ? 0 : hImageWinMin) : hImageWinMin / 2);
                        break;
                    case 2: // pop-up at the center of the screen
                        left = (winW - wImageAreaMin) / 2;
                        top = (winH - hImageWinMin) / 2;
                        wImageWinMin = false;
                        break;
                    case 3: // no cover
                        left = x < rSide || (wImageAreaMin >= PVI.x && winW - PVI.x >= wImageAreaMin) ? PVI.TBOX.right : x - wImageAreaMin;
                        top = y < bSide || (hImageWinMin >= PVI.y && winH - PVI.y >= hImageWinMin) ? PVI.TBOX.bottom : y - hImageWinMin;
                        hImageAreaMin =
                            lrMax < wImageAreaMin ||
                            ((tbMax) >= hImageWinMin && winW >= wImageAreaMin && (PVI.TBOX.width >= winW / 2 || Math.abs(PVI.x - left) >= winW / 3.5));
                        if (!cfg.hz.fullspace || (hImageAreaMin ? hImageWinMin <= (tbMax) : wImageAreaMin <= lrMax)) {
                            fs = PVI.TBOX.width / PVI.TBOX.height;
                            if (hImageAreaMin) {
                                left = (PVI.TBOX.left + PVI.TBOX.right - wImageAreaMin) / 2;
                                if (fs > 10) left = x < rSide ? Math.max(left, PVI.TBOX.left) : Math.min(left, PVI.TBOX.right - wImageAreaMin);
                            } else {
                                top = (PVI.TBOX.top + PVI.TBOX.bottom - hImageWinMin) / 2;
                                if (fs < 0.1) top = y < bSide ? Math.min(top, PVI.TBOX.top) : Math.min(top, PVI.TBOX.bottom - hImageWinMin);
                            }
                        }
                        break;
                    case 4: // cursor at pop-up center
                        left = x - wImageAreaMin / 2;
                        top = y - hImageWinMin / 2;
                        wImageWinMin = false;
                        break;
                    default: // cursor at pop-up corner
                        hImageAreaMin = null;
                        left = x - (x < rSide ? Math.max(0, wImageAreaMin - rSide) : wImageAreaMin);
                        top = y - (y < bSide ? Math.max(0, hImageWinMin - bSide) : hImageWinMin);
                }
                if (wImageWinMin)
                    if (hImageAreaMin || lrMax < wImageAreaMin || winH < hImageWinMin) {
                        hImageAreaMin = 0;
                        if (wImageWinMin > hImageAreaMin) {
                            wImageWinMin -= hImageAreaMin;
                            top += y < bSide ? wImageWinMin : -wImageWinMin;
                        }
                    } else {
                        hImageAreaMin = 0;
                        if (wImageWinMin > hImageAreaMin) {
                            wImageWinMin -= hImageAreaMin;
                            left += x < rSide ? wImageWinMin : -wImageWinMin;
                        }
                    }
                left = left < 0 ? 0 : left > winW - wImageAreaMin ? winW - wImageAreaMin : left;
                top = top < 0 ? 0 : top > winH - hImageWinMin ? winH - hImageWinMin : top;
                if (cap_size && !cfg.hz.capPos) top += cap_size;
                if (rot) {
                    rot = w;
                    w = h;
                    h = rot;
                    rot = (wImageAreaMin - hImageWinMin) / 2;
                    left += rot;
                    top -= rot;
                }
                PVI.DIV.style.width = Math.floor(w) + "px";
                PVI.DIV.style.height = Math.ceil(h) + "px";
                PVI.updateCaption();
            } else {
                if (cfg.hz.placement === 1) {
                    left = cfg.hz.minPopupDistance;
                    top = PVI.wh.ldrH / 2;
                } else {
                    left = 13;
                    top = y < bSide ? -13 : PVI.wh.ldrH + 13;
                }
                left = x - (x < rSide ? -left : PVI.wh.ldrW + left);
                top = y - top;
            }
            if (left !== undefined) {
                PVI.BOX.style.left = Math.floor(left) + "px";
                PVI.BOX.style.top = Math.floor(top) + "px";
            }
            PVI.showHVR();
            PVI.setCursorHint();
        },
        album: function (idx, manual) {
            var s, i;
            if (!PVI.TRG || !PVI.TRG.IMGS_album) return;
            var album = PVI.stack[PVI.TRG.IMGS_album];
            if (!album || album.length < 2) return;
            if (!PVI.CAP) PVI.createCAP(); // album counter needs CAP even with both caption options off (#179)
            if (!PVI.fullZm && PVI.timers.no_anim_in_album) {
                clearInterval(PVI.timers.no_anim_in_album);
                PVI.timers.no_anim_in_album = null;
                PVI.DIV.style.transition = "all 0s";
            }
            switch (typeof idx) {
                case "boolean":
                    idx = idx ? 1 : album.length - 1;
                    break;
                case "number":
                    idx = album[0] + (idx || 0);
                    break;
                default:
                    if (/^[+-]?\d+$/.test(idx)) {
                        i = parseInt(idx, 10);
                        idx = idx[0] === "+" || idx[0] === "-" ? album[0] + i : i || 1;
                    } else {
                        idx = idx.trim();
                        if (!idx) return;
                        idx = RegExp(idx, "i");
                        s = album[0];
                        i = s + 1;
                        for (i = i < album.length ? i : 1; i !== s; ++i < album.length ? 0 : (i = 1))
                            if (album[i][1] && idx.test(album[i][1])) {
                                idx = i;
                                break;
                            }
                        if (typeof idx !== "number") return;
                    }
            }
            if (cfg.hz.pileCycle) {
                s = album.length - 1;
                idx = idx % s || s;
                idx = idx < 0 ? s + idx : idx;
            } else idx = Math.max(1, Math.min(idx, album.length - 1));
            s = album[0];
            if (s === idx && manual && PVI.state > 3) return;
            album[0] = idx;
            album[idx] = PVI.parseExtensionItem(album[idx]) || album[idx];

            PVI.gallery(1);
            PVI.resetNode(PVI.TRG, true);
            if (album[idx]?._ytm) {
                PVI.TRG.IMGS_YT_MSE = album[idx]._ytm;
                delete PVI.TRG._ytMsePreviewFailed;
            } else {
                delete PVI.TRG.IMGS_YT_MSE;
                delete PVI.TRG._ytMsePreviewFailed;
            }
            PVI.CAP.style.display = "none";
            PVI.CAP_TIME.style.display = "none";
            PVI.CAP.firstChild.textContent = idx + " / " + (album.length - 1);
            PVI.prepareCaption(PVI.TRG, album[idx][1]);
            PVI.set(album[idx][0]);

            s = (s <= idx && !(s === 1 && idx === album.length - 1)) || (s === album.length - 1 && idx === 1) ? 1 : -1;
            i = 0;
            var until = cfg.hz.preload < 3 ? 1 : 3;
            while (i++ <= until) {
                if (!album[idx + i * s] || idx + i * s < 1) return;
                PVI._preload(album[idx + i * s][0]);
            }
        },

        parseExtensionItem(item) {
            if (!Array.isArray(item) || typeof item?.[1] !== "string") return;
            if (item._ytm) return item;
            // YouTube MSE marker: metadata rides in the caption of the media
            // album item; the visible caption is the text after the marker.
            const ym = /<imagus-extension type="videojs-ytmse" data="([^"]+)"><\/imagus-extension>/i.exec(item[1]);
            if (ym) {
                let meta = null;
                try { meta = JSON.parse(decodeURIComponent(escape(atob(ym[1])))); }
                catch (_) { try { meta = JSON.parse(atob(ym[1])); } catch (_) { } }
                if (meta && meta.kind === "youtube-mse-v1" && meta.previewVideo && meta.audio) {
                    const out = [item[0], item[1].replace(ym[0], ""), item[2]];
                    if (item[3] !== undefined) out[3] = item[3];
                    out._ytm = meta;
                    return out;
                }
            }
            const m = /<imagus-extension type="videojs" url="(.+)">.*<\/imagus-extension>(.*)/i.exec(item[1]);
            if (m) return [m[1], m[2], item[2]];
        },

        set: function (src) {
            var i, src_left, src_HD;
            if (!src) return;
            // Guard (upstream hardening): the iframe path assigns TRG = PVI.HLP,
            // which is null when create() could not build the overlay — without
            // this, delete PVI.TRG.IMGS_SVG throws (seen on facebook.com).
            if (!PVI.TRG) return;
            if (PVI.iFrame) {
                i = PVI.TRG;
                sendRuntimeMessage({
                    cmd: "from_frame",
                    src: src,
                    thumb: i.IMGS_thumb ? [i.IMGS_thumb, i.IMGS_thumb_ok] : null,
                    album: i.IMGS_album ? { id: i.IMGS_album, list: PVI.stack[i.IMGS_album] } : null,
                    caption: i.IMGS_caption,
                    x: PVI.x,
                    y: PVI.y,
                    x0: PVI.x0,
                    y0: PVI.y0,
                    tbox: PVI.TBOX,
                });
                return;
            }
            clearInterval(PVI.timers.onReady);
            PVI.create();
            PVI.DIV.classList.remove("video1", "video2");
            if (Array.isArray(src)) {
                if (!src.length) {
                    PVI.show("R_load");
                    return;
                }
                src_left = [];
                src_HD = [];
                for (i = 0; i < src.length; ++i) {
                    if (!src[i]) continue;
                    if (src[i][0] === "#") src_HD.push(PVI.httpPrepend(src[i].slice(1)));
                    else src_left.push(PVI.httpPrepend(src[i]));
                }
                if (!src_left.length) src_left = src_HD;
                else if (src_HD.length) {
                    PVI.TRG.IMGS_HD = cfg.hz.hiRes;
                    i = cfg.hz.hiRes ? src_left : src_HD;
                    PVI.TRG.IMGS_HD_stack = i.length > 1 ? i : i[0];
                    src_left = cfg.hz.hiRes ? src_HD : src_left;
                }
                PVI.TRG.IMGS_c_resolved = src_left;
                src = src_left[0];
            } else if (src[0] === "#") src = src.slice(1);
            if (src[1] === "/") src = PVI.httpPrepend(src);
            if (typeof src === "string" && src.includes("&amp;")) src = src.replace(/&amp;/g, "&");
            if (rgxIsSVG.test(src)) PVI.TRG.IMGS_SVG = true;
            else delete PVI.TRG.IMGS_SVG;
            if (src === PVI.CNT.src) {
                PVI.checkContentRediness(src);
                return;
            }
            if (PVI.TRG.IMGS_YT_MSE && !PVI.TRG._ytMsePreviewFailed) {
                PVI.openYoutubeMse(PVI.TRG.IMGS_YT_MSE);
                return;
            }
            if (isVideoUrl(src)) {
                if (!PVI.VIDEOJS) PVI.show("load");
                PVI.openVideojs(src);
                return;
            }
            if (PVI._ytMse) PVI.stopYoutubeMse();
            PVI.PLAYER?.pause();
            PVI.onVideojsReady = null;
            if (PVI.CNT !== PVI.IMG) {
                PVI.CNT = PVI.IMG;
            }
            PVI.PREVIEW.classList.remove("show");
            PVI.CNT.loaded = PVI.TRG.IMGS_SVG || PVI.stack[src] === 1;
            if (!PVI.TRG.IMGS_SVG && !PVI.stack[src] && cfg.hz.preload === 1) new Image().src = src;
            if (PVI.CNT.src) {
                PVI.POSTVIEW.style.backgroundImage = `url("${encodeURI(PVI.CNT.src)}")`;
                PVI.POSTVIEW.classList.add("show");
            }
            PVI.CNT.removeAttribute("src");
            if (PVI.TRG.IMGS_SVG && !PVI.stack[src]) {
                var svg = doc.createElement("img");
                svg.style.cssText = ["position: fixed", "visibility: hidden", "max-width: 500px", ""].join(" !important;");
                svg.onerror = PVI.content_onerror;
                svg.src = src;
                svg.counter = 0;
                PVI.timers.onReady = setInterval(function () {
                    if (svg.width || svg.counter++ > 300) {
                        var ratio = svg.width / svg.height;
                        clearInterval(PVI.timers.onReady);
                        doc.body.removeChild(svg);
                        if (ratio) {
                            // PVI.stack[src] = [win.screen.width, Math.round(win.screen.width / ratio)];
                            PVI.stack[src] = [svg.naturalWidth, svg.naturalHeight];
                            PVI.IMG.src = src;
                            PVI.assign_src();
                        } else PVI.show("R_load");
                        svg = null;
                    }
                }, 100);
                doc.body.appendChild(svg);
                PVI.show("load");
                return;
            }
            PVI.CNT.src = src;
            PVI.checkContentRediness(src, !src.startsWith("data:image/"));
        },
        checkContentRediness: function (src, showLoader) {
            if (PVI.CNT.naturalWidth || (PVI.TRG.IMGS_SVG && PVI.stack[src])) {
                PVI.assign_src();
                return;
            }
            if (showLoader) PVI.show("load");
            PVI.timers.onReady = setInterval(PVI.content_onready, PVI.CNT === PVI.IMG ? 100 : 300);
        },

        content_onready: function () {
            if (!PVI.CNT || !PVI.fireHide) {
                clearInterval(PVI.timers.onReady);
                if (!PVI.fireHide) PVI.reset();
                return;
            }
            if (PVI.CNT === PVI.VIDEOJS) {
                PVI.setPlayerNaturalSize(PVI.PLAYER.videoWidth() || 640, PVI.PLAYER.videoHeight() || 480);
                PVI.DIV.classList.add(PVI.PLAYER.tech_?.src().startsWith("blob:") ? "video2" : "video1");

            } else if (!PVI.IMG.naturalWidth) return;
            clearInterval(PVI.timers.onReady);
            PVI.POSTVIEW.classList.remove("show");
            // an album step can switch between an image and a video, which turn differently
            rotate(0);
            PVI.assign_src();
        },

        content_onerror: function (e) {
            clearInterval(PVI.timers.onReady);
            if (!PVI.TRG || (this !== PVI.CNT && this !== PVI.PLAYER)) return;
            PVI.POSTVIEW.classList.remove("show");
            var src_left;
            var t = PVI.TRG;
            var src_res_arr = t.IMGS_c_resolved;
            var src = typeof this.src === "function" ? this.src() : this.src;
            if (!src) return;
            // Do not PLAYER.src(""): Video.js schedules its own code-4 error for
            // an empty source without clearing cache_.src, so this handler
            // would re-enter forever. The fallback below replaces the source.
            if (this !== PVI.PLAYER) this.removeAttribute("src");
            do src_left = Array.isArray(src_res_arr) ? src_res_arr.shift() : null;
            while (src_left === src);
            if (!src_res_arr || !src_res_arr.length)
                if (src_left) t.IMGS_c_resolved = src_left;
                else delete t.IMGS_c_resolved;
            if (src_left && !src_left.URL) PVI.set(src_left);
            else if (t.IMGS_HD_stack) {
                src_left = t.IMGS_HD_stack;
                delete t.IMGS_HD_stack;
                delete t.IMGS_HD;
                PVI.set(src_left);
            } else if (t.IMGS_fallback_zoom) {
                PVI.set(t.IMGS_fallback_zoom);
                delete t.IMGS_fallback_zoom;
            } else {
                if (PVI.CAP) PVI.CAP.style.display = "none";
                delete t.IMGS_c_resolved;
                if (this !== PVI.PLAYER) {
                    PVI.show("R_load");
                }
            }
            console.info(`${cfg.app?.name}: Load error > ${src}`, e);
        },

        content_onload: function (e) {
            this.loaded = true;
            if (PVI.TRG) delete PVI.TRG.IMGS_c_resolved;
            if (PVI.stack[this.src] && !(PVI.TRG || e).IMGS_SVG) PVI.stack[this.src] = 1;
            PVI.PREVIEW.classList.remove("show");
            PVI.POSTVIEW.classList.remove("show");
        },

        history: function (manual) {
            var url, i, n;
            if (!PVI.CNT || !PVI.TRG || chrome?.extension?.inIncognitoContext) return;
            if (manual) {
                cfg.hz.history = !cfg.hz.history;
                return;
            }
            manual = manual !== undefined;
            if (!manual && PVI.TRG.IMGS_nohistory) return;
            if (PVI.TRG.IMGS_album) {
                url = PVI.stack[PVI.TRG.IMGS_album];
                if (!Array.isArray(url)) return;
                if (!manual && (url.in_history || (url.length > 4 && url[0] === 1))) return;
                url.in_history = !url.in_history;
            }
            n = PVI.TRG;
            i = 0;
            do {
                if (n.localName !== "a") continue;
                url = n.href;
                if (url && url.baseVal) url = url.baseVal;
                break;
            } while (++i < 5 && (n = n.parentNode) && n.nodeType === 1);
            if (url) Port.send({ cmd: "history", url: url, manual: manual });
        },

        HD_cursor: function (reset) {
            if (!PVI.TRG || (!reset && (cfg.hz.capWH || PVI.TRG.IMGS_HD === undefined))) return;
            if (reset) {
                if (PVI.DIV) PVI.DIV.style.cursor = "";
                if (PVI.lastTRGStyle.cursor !== null) {
                    PVI.TRG.style.cursor = PVI.lastTRGStyle.cursor;
                    PVI.lastTRGStyle.cursor = null;
                }
            } else {
                if (PVI.lastTRGStyle.cursor === null) PVI.lastTRGStyle.cursor = PVI.TRG.style.cursor;
                PVI.DIV.style.cursor = PVI.TRG.style.cursor = "crosshair";
            }
        },

        isEnlargeable: function (img, oImg, isOverflow) {
            if (!img) return true;
            if (PVI.CNT && PVI.CNT !== PVI.IMG) return true;
            if (!oImg) oImg = img;
            var w = img.clientWidth;
            var h = img.clientHeight;
            var ow = oImg.naturalWidth;
            var oh = oImg.naturalHeight;
            if ((ow <= 64 && oh <= 64 && !isOverflow) || ow <= 1 || oh <= 1) return false;
            if (isOverflow) {
                w = img.getBoundingClientRect();
                ow = oImg.getBoundingClientRect();
                if (ow.right - 10 > w.right || ow.bottom - 10 > w.bottom || ow.left + 10 < w.left || ow.top + 10 < w.top) return true;
                return false;
            }
            if (img === oImg) {
                if (ow < 600 && oh < 600 && Math.abs(ow / 2 - (img.width || w)) < 8 && Math.abs(oh / 2 - (img.height || h)) < 8) return false;
            } else if (/^[^?#]+\.(?:gif|apng)(?:$|[?#])/.test(oImg.src)) return true;
            if ((w >= ow || h >= oh) && Math.abs(ow / oh - w / h) <= 0.2) return false;
            return (w < topWinW * 0.9 && 100 - (w * 100) / ow >= cfg.hz.zoomresized) || (h < topWinH * 0.9 && 100 - (h * 100) / oh >= cfg.hz.zoomresized);
        },

        not_enlargeable: function () {
            PVI.resetNode(PVI.TRG);
            PVI.TRG.IMGS_c = true;
            PVI.reset();
            if (!cfg.hz.markOnHovered) return;
            if (cfg.hz.markOnHovered === "cr" || cfg.hz.markOnHovered === "both") {
                PVI.lastTRGStyle.cursor = PVI.TRG.style.cursor;
                PVI.TRG.style.cursor = "not-allowed";
                return;
            }
            if (PVI.lastTRGStyle.outline === null) PVI.lastTRGStyle.outline = PVI.TRG.style.outline;
            PVI.lastScrollTRG = PVI.TRG;
            PVI.TRG.style.outline = "1px solid purple";
        },

        assign_src: function () {
            if (!PVI.TRG || PVI.switchToHiResInFZ()) return;
            if (!PVI.TRG.IMGS_SVG) {
                if (PVI.TRG !== PVI.HLP && PVI.TRG.IMGS_thumb && !PVI.isEnlargeable(PVI.TRG, PVI.IMG)) {
                    if (PVI.TRG.IMGS_HD_stack && !PVI.TRG.IMGS_HD) {
                        PVI.show("load");
                        PVI.hiResToggle();
                        return;
                    }
                    if (!PVI.TRG.IMGS_fallback_zoom) {
                        PVI.not_enlargeable();
                        return;
                    }
                    PVI.TRG.IMGS_thumb = false;
                }
                if (PVI.CNT === PVI.IMG && !PVI.IMG.loaded && PVI.TRG.IMGS_thumb !== false) {
                    var inner_thumb, w, h;
                    if (PVI.TRG.IMGS_album) {
                        const album = PVI.stack[PVI.TRG.IMGS_album] || [];
                        const thumb = album[album[0]]?.[2];
                        if (thumb && thumb !== PVI.IMG.src) {
                            PVI.TRG.IMGS_thumb = thumb;
                            PVI.TRG.IMGS_thumb_ok = true;
                        } else {
                            delete PVI.TRG.IMGS_thumb;
                            delete PVI.TRG.IMGS_thumb_ok;
                            PVI.PREVIEW.classList.remove("show");
                        }
                    } else if (typeof PVI.TRG.IMGS_thumb !== "string") {
                        PVI.TRG.IMGS_thumb = PVI.TRG?.src || PVI.TRG?.IMGS_MEDIA?.src || null;
                        if (!PVI.TRG.IMGS_thumb && PVI.TRG.childElementCount) {
                            inner_thumb = PVI.TRG.querySelector("img[src]");
                            if (inner_thumb) PVI.TRG.IMGS_thumb = inner_thumb.src;
                        }
                    }
                    if (PVI.TRG.IMGS_thumb === PVI.IMG.src) {
                        delete PVI.TRG.IMGS_thumb;
                        delete PVI.TRG.IMGS_thumb_ok;
                    } else if (PVI.TRG.IMGS_thumb) {
                        w = true;
                        if (!PVI.TRG.IMGS_thumb_ok) {
                            const thumb = inner_thumb || PVI.TRG;
                            w = thumb.naturalWidth || thumb.clientWidth;
                            h = thumb.naturalHeight || thumb.clientHeight;
                            PVI.TRG.IMGS_thumb_ok = Math.abs(PVI.IMG.naturalWidth / PVI.IMG.naturalHeight - w / h) <= 0.2;
                            w = (w < 1024 || h < 1024) && w < PVI.IMG.naturalWidth && h < PVI.IMG.naturalHeight;
                        }
                        if (w && PVI.TRG.IMGS_thumb_ok) {
                            PVI.PREVIEW.style.backgroundImage = `url("${encodeURI(PVI.TRG.IMGS_thumb)}")`;
                            PVI.PREVIEW.classList.add("show");
                        }
                        delete PVI.TRG.IMGS_thumb;
                        delete PVI.TRG.IMGS_thumb_ok;
                    }
                }
            }
            delete PVI.TRG.IMGS_c_resolved;
            PVI.TRG.IMGS_c = PVI.CNT === PVI.VIDEOJS ? PVI.VIDEOJS.IMGS_src : PVI.CNT.src;
            if (!PVI.TRG.IMGS_SVG) PVI.stack[PVI.IMG.src] = true;
            PVI.show(true);
            PVI.HD_cursor(PVI.TRG.IMGS_HD !== false);
            if (cfg.hz.history) PVI.history();
            if (!PVI.fullZm && PVI.anim.maxDelay && PVI.TRG.IMGS_album)
                PVI.timers.no_anim_in_album = setTimeout(function () {
                    PVI.DIV.style.transition = PVI.anim.css;
                }, 100);
        },

        hide: function (e) {
            PVI.HD_cursor(true);
            PVI.fireHide = false;
            if (PVI._genericHoverTimer) {
                clearTimeout(PVI._genericHoverTimer);
                PVI._genericHoverTimer = null;
            }
            PVI._genericHoverHref = null;
            PVI._genericHoverRestart = null;
            if (PVI.iFrame) {
                sendRuntimeMessage({ cmd: "from_frame", hide: true });
                return;
            } else win.removeEventListener("mousemove", PVI.m_move, true);
            if (PVI.state < 3 || PVI.LDR_msg || PVI.state === null) {
                if (PVI.state >= 2) PVI.reset();
                return;
            }
            if (PVI.fullZm) {
                if (!cfg.hz.waitHide) PVI.hideTime = Date.now();
                PVI.reset();
                return;
            }
            PVI.setState(2);
            PVI.LDR.classList.remove("show");
            PVI.CUR.classList.remove("show");
            PVI.DIV.classList.remove("show");
            PVI.timers.anim_end = setTimeout(PVI.reset, PVI.anim.maxDelay, null, e.relatedTarget);
        },

        reset: function (preventImmediateHover, target, buble = true) {
            if (!PVI.DIV) return;
            if (PVI._genericHoverTimer) {
                clearTimeout(PVI._genericHoverTimer);
                PVI._genericHoverTimer = null;
            }
            PVI._genericHoverHref = null;
            PVI._genericHoverRestart = null;
            if (PVI.iFrame && buble) sendRuntimeMessage({ cmd: "from_frame", reset: true });
            if (PVI.state > 0) win.removeEventListener("mousemove", PVI.m_move, true);
            PVI.node = null;
            PVI.LDR_msg = null;
            win.removeEventListener("wheel", PVI.onWheel, true);
            if (doc.fullscreenElement) doc.exitFullscreen();

            if (wheelRAF) {
                cancelAnimationFrame(wheelRAF);
                wheelRAF = null;
            }
            wheelDeltaAccum = 0;
            albumDeltaAccum = 0;
            clearTimeout(albumDeltaTimer);

            PVI.LDR.classList.remove("show");
            PVI.CUR.classList.remove("show");
            PVI.DIV.classList.remove("show");
            PVI.DIV.classList.remove("video1", "video2", "album");
            if (PVI.CNT === PVI.IMG) PVI.CNT.removeAttribute("src");
            PVI.TBAR.style.display = "";
            PVI.stopYoutubeMse();
            PVI.PLAYER?.pause();
            PVI.PLAYER?.poster("");
            if (PVI.VIDEOJS) PVI.VIDEOJS.IMGS_src = undefined;
            if (PVI.anim.left || PVI.anim.top) PVI.DIV.style.left = PVI.DIV.style.top = "auto";
            if (PVI.CAP) {
                PVI.CAP.style.display = "none";
                PVI.CAP.children[0].style.display = "none";
                PVI.CAP_TIME.style.display = "none";
            }
            for (const picture of [PVI.IMG, PVI.VID]) {
                if (!picture.scale) continue;
                delete picture.scale;
                picture.style.transform = "";
            }
            if (PVI.VIDEOJS) PVI.VIDEOJS.dataset.rotate = "";
            PVI.CNT.filename = PVI.VID.filename = PVI.IMG.filename = undefined;

            PVI.DIV.curdeg = 0;
            PVI.DIV.style.transform = "";
            PVI.DIV.dataset.rotate = "";
            PVI.DIV.classList.remove("fz", "fz1", "fz2");
            doc.documentElement.classList.remove("imagus-fz");
            PVI.fzDefaultSuspended = false;
            PVI.HD_cursor(true);
            if (PVI.fullZm) {
                PVI.fullZm = false;
                PVI.hideTime = null;
                win.removeEventListener("click", PVI.fzClickAct, true);
                doc.addEventListener("wheel", PVI.onPageScroll, { capture: true, passive: true });
                doc.documentElement.addEventListener("mouseleave", PVI.m_leave);
            }
            if (preventImmediateHover) {
                PVI.lastScrollTRG = PVI.TRG;
                PVI.onPageScroll();
            }
            PVI.showHVR(false, target);
            PVI.setCursor();
            PVI.gallery(0);
            PVI.setState(1);

            if (!PVI.iFrame) {
                sendRuntimeMessage({ cmd: "to_frame", reset: true });
            }
        },

        onVisibilityChange: function (e) {
            if (doc.hidden) {
                PVI.setCursorHint(false);
                if (!PVI.fullZm && PVI.fireHide) PVI.m_over({ relatedTarget: PVI.TRG });
            } else if (!PVI.fullZm) {
                releaseFreeze(e);
            }
        },
        // A lone modifier bound as a shortcut (the chord "shift", say) runs when it's tapped:
        // pressed and released with no other key, click, or wheel input in between.  That keeps it
        // working as a modifier for every other shortcut, click, and wheel action.  The activation
        // trigger can't be tapped this way, since holding it already means something.  In an
        // iframe, the tap is tracked in the frame (where its clicks and wheel input happen), and
        // only a completed tap's release is forwarded to the top frame, which runs the action.
        trackModifierTap: function (e) {
            if (e.repeat) return;
            // a new modifier press ends any earlier tap, so a second modifier makes it a chord
            PVI.cancelModifierTap();

            const [modifier, combination] = shortcut.key(e);
            if (combination !== modifier || e.metaKey) return;
            if (modifier === cfg.hz.actTrigger || !PVI.keymap?.entriesFor(modifier).length) return;

            PVI.tappedModifier = modifier;
            win.addEventListener("keyup", PVI.keyup_modifierTap, true);
            win.addEventListener("mousedown", PVI.cancelModifierTap, true);
            win.addEventListener("wheel", PVI.cancelModifierTap, { capture: true, passive: true });
        },
        cancelModifierTap: function () {
            if (!PVI.tappedModifier) return;
            PVI.tappedModifier = null;
            win.removeEventListener("keyup", PVI.keyup_modifierTap, true);
            win.removeEventListener("mousedown", PVI.cancelModifierTap, true);
            win.removeEventListener("wheel", PVI.cancelModifierTap, true);
        },
        keyup_modifierTap: function (e) {
            const chord = PVI.tappedModifier;
            if (!chord || shortcut.key(e)[0] !== chord) return;
            PVI.cancelModifierTap();
            if (PVI.iFrame) {
                chrome.runtime.sendMessage({ cmd: "from_frame", event: serializeEvent(e) });
                return;
            }
            const match = PVI.resolveShortcut(chord, e);
            if (match) shortcutActions[match.action.id](e);
        },
        onBlur: function () {
            PVI.setCursorHint(false);
        },
        keyup_freeze: function (e) {
            if (!e || shortcut.key(e)[0] === cfg.hz.actTrigger) {
                PVI.freeze = !isDisabled();
                PVI.keyup_freeze_on = false;
                win.removeEventListener("keyup", PVI.keyup_freeze, true);
            }
        },

        tbarClick: function (e) {
            if (!e.isTrusted) return;
            const action = (e.composedPath?.()[0] || e.target).closest("[data-action]")?.dataset?.action;
            if (e.type === "mousedown") {
                if (e.button === 1 && action === "open") {
                    openTab(e);
                }
                return pdsp(e);
            }

            switch (action) {
                case "hide":
                    PVI.TBAR.style.display = "none";
                    break;
                case "savealbum":
                    PVI.runShortcutAction("save.saveAlbum");
                    break;
                case "gallery":
                    PVI.gallery();
                    break;
                case "download":
                    download();
                    break;
                case "goto":
                    PVI.runShortcutAction("album.jump");
                    break;
                case "preferences":
                    Port.send({ cmd: "options" });
                    break;
                case "rotate":
                    rotate(true);
                    break;
                case "fullscreen":
                    PVI.toggleFullscreen();
                    break;
                case "open":
                    openTab(e);
                    break;
                case "copy":
                    copyUrls(e);
                    break;
                case "copy_caption":
                    copyUrls(e, true);
                    break;
                case "copy_image":
                    copyImg();
                    break;
                default:
                    break;
            }
            pdsp(e);
        },

        keyup_pause: function (e) {
            if (!PVI.pauseIsDown) return;
            if (shortcut.key(e)[0] !== PVI.pauseKey) return;

            PVI.PLAYER.options({ inactivityTimeout: PVI.PLAYER._isAudio ? 0 : cfg.hz.hideControlsDelay });
            PVI.PLAYER.controls(cfg.hz.hideControlsDelay >= 0 || PVI.PLAYER._isAudio);
            PVI.PLAYER.userActive(PVI.PLAYER._isAudio || cfg.hz.hideControlsDelay === 0);
            if (PVI.pauseIsDown === 1) {
                PVI.playerIsPaused = !PVI.PLAYER.paused();
            } else if (PVI.pauseIsDown === 2) {
                PVI.PLAYER.playbackRate(1);
            }
            if (PVI.playerIsPaused) {
                PVI.PLAYER.pause();
            } else {
                PVI.PLAYER.play();
            }
            PVI.pauseIsDown = 0;
            win.removeEventListener("keyup", PVI.keyup_pause, true);
        },

        keyup_hint: function (e) {
            if (e?.type) PVI.lastEvent = e;
            PVI.setCursorHint(e);
        },

        key_action: function (e) {
            if (!cfg) return;
            if (!e.isTrusted) return;
            if (e?.type) PVI.lastEvent = e;

            if (PVI.iFrame) {
                if (PVI.state >= 0 && !e.defaultPrevented) {
                    sendRuntimeMessage({
                        cmd: "from_frame",
                        action: "key_action",
                        event: serializeEvent(e),
                    });
                    // a release ends a tap in its own listener (keyup_modifierTap)
                    if (e.type !== "keyup") {
                        if (shortcut.isModifier(e)) PVI.trackModifierTap(e);
                        else PVI.cancelModifierTap();
                    }
                }
                return;
            }

            if (e.type === "keyup") {
                PVI.setCursorHint(e);
                return;
            }

            if (shortcut.isModifier(e)) {
                PVI.trackModifierTap(e);
                if (PVI.keyup_freeze_on || typeof PVI.freeze === "number") return;
                if (!e.repeat && PVI.fullZm && (e.shiftKey || e.altKey || e.ctrlKey)) PVI.m_move(e);
                if (e.repeat || shortcut.key(e)[0] !== cfg.hz.actTrigger) return;
                if (PVI.fireHide && PVI.state < 3)
                    if (isDisabled()) PVI.m_over({ relatedTarget: PVI.TRG });
                    else PVI.load(PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC);
                enableUntilPageReload();
                PVI.keyup_freeze_on = true;
                win.addEventListener("keyup", PVI.keyup_freeze, true);
                return;
            }

            PVI.cancelModifierTap();

            if (!e.repeat) {
                if (PVI.keyup_freeze_on) PVI.keyup_freeze();
            } else if (PVI.freeze === false && !PVI.fullZm && PVI.lastScrollTRG) {
                PVI.mover({ target: PVI.lastScrollTRG });
            }

            const chord = shortcut.chord(e);
            if (!chord || !PVI.keymap) return;
            const match = PVI.resolveShortcut(chord, e);
            if (!match) return;
            if (shortcutActions[match.action.id](e) !== false) pdsp(e);
        },

        gallery: function (state) {
            let album = PVI.stack[PVI.TRG?.IMGS_album] || [];
            if (album.length < 2) return;

            PVI.galleryState = state ?? (PVI.galleryState === 2 ? 1 : 2);

            PVI.GLR.style.display = PVI.galleryState === 2 ? "" : "none";

            if (PVI.galleryState === 0) {
                PVI.GLR.scrollTop = 0;
                PVI.GLR.textContent = "";

            } else if (PVI.galleryState === 1) {
                if (state === undefined) {
                    PVI.album(0);
                }

            } else {
                PVI.fzEnable();
                PVI.PLAYER?.pause();
                PVI.resetNode(PVI.TRG, true);

                if (!PVI.GLR.childElementCount) {
                    let nodes = [];
                    for (let i = 0; i < album.length; i++) {
                        if (!album[i][0]) continue;
                        let src = album[i][0];
                        let preview = album[i][2];
                        if (Array.isArray(src)) src = src[0];
                        if (!src) continue;
                        if (src[0] === "#") src = PVI.httpPrepend(src.slice(1));
                        let video = isVideoUrl(src) || album[i][1]?.includes(` type="videojs"`);

                        nodes.push({
                            tag: "div",
                            attrs: { class: video ? 'vid' : '' },
                            nodes: [{
                                tag: video && !preview ? "video" : "img",
                                attrs: {
                                    loading: "lazy",
                                    preload: "metadata",
                                    "data-idx": i,
                                    src: preview || src
                                }
                            }]
                        });
                    }
                    buildNodes(PVI.GLR, nodes);
                    setTimeout(() => PVI.GLR.scrollTop = 0, 100);

                } else if (state === undefined) {
                    setTimeout(() => PVI.GLR.querySelector(`[data-idx="${album[0]}"]`)?.scrollIntoView({ block: "center" }), 100);
                }

                // calculate gallery dimensions
                const GRID_SIZE = cfg.hz.galleryGridSize + 8;
                const ratio = window.innerWidth / window.innerHeight;
                const w = Math.floor(Math.ceil(Math.sqrt(album.length)) * Math.sqrt(ratio));
                const h = Math.max(2, Math.ceil(album.length / w));
                PVI.DIV.style.setProperty('--gallery-grid-size', `${cfg.hz.galleryGridSize}px`);
                PVI.GLR._height = Math.floor(Math.min(h * GRID_SIZE, window.innerHeight / 1.2)) + 16;
                PVI.GLR._width  = Math.floor(Math.min(w * GRID_SIZE, window.innerWidth  / 1.2)) + 16;
                // PVI.GLR._width = Math.floor(PVI.GLR._width / GRID_SIZE) * GRID_SIZE + 30;
                PVI.set(`data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${PVI.GLR._width}" height="${PVI.GLR._height}"></svg>`);
            }
        },

        galleryClick: function (ev) {
            ev.preventDefault();
            if (ev.target.localName !== "img" && ev.target.localName !== "video") {
                // PVI.reset();
                return;
            }
            let idx = ev.target.dataset.idx;
            PVI.album("" + idx);
        },

        hiResToggle: function(e) {
            if (PVI.TRG.IMGS_HD_stack) {
                if (PVI.CAP) PVI.CAP.style.display = "none";
                PVI.TRG.IMGS_HD = !PVI.TRG.IMGS_HD;
                const stack = PVI.TRG.IMGS_c || PVI.TRG.IMGS_c_resolved;
                delete PVI.TRG.IMGS_c;
                PVI.set(PVI.TRG.IMGS_HD_stack);
                PVI.TRG.IMGS_HD_stack = stack;
            }
            if (e?.shiftKey) {
                cfg.hz.hiRes = !cfg.hz.hiRes;
            }
        },

        switchToHiResInFZ: function () {
            if (!PVI.fullZm || !PVI.TRG || cfg.hz.hiResOnFZ < 1) return false;
            if (PVI.TRG.IMGS_HD !== false) return false;
            if (PVI.IMG.naturalWidth < 800 && PVI.IMG.naturalHeight < 800) return false;
            var ratio = PVI.IMG.naturalWidth / PVI.IMG.naturalHeight;
            if ((ratio < 1 ? 1 / ratio : ratio) < cfg.hz.hiResOnFZ) return false;
            PVI.show("load");
            PVI.hiResToggle();
            return true;
        },

        toggleFullscreen: function () {
            if (doc.fullscreenElement) {
                doc.exitFullscreen();
            } else {
                PVI.fzEnable(null, null, true);
                PVI.ROOT.requestFullscreen({ navigationUI: "hide" });
            }
        },

        fzEnable: function (e, mode, noAnimation) {
            if (!e && PVI.fullZm) return;
            doc.removeEventListener("wheel", PVI.onPageScroll, true);
            // entering full-zoom animates, except when "Always view in full-zoom" does it automatically
            if (!PVI.fullZm && (!cfg.hz.fzDefault || PVI.fzDefaultSuspended) && (e || !PVI.galleryState) && !noAnimation) transitionOnce();
            PVI.fullZm = PVI.fullZm || cfg.hz.fzMode;
            if (e?.shiftKey) PVI.fullZm = PVI.fullZm === 1 ? 2 : 1;
            if (PVI.iFrame) return;
            PVI.switchToHiResInFZ();
            PVI.DIV.style.transition = "";
            PVI.DIV.style.animation = "";
            if (PVI.anim.maxDelay) {
                setTimeout(function () {
                    if (!PVI.fullZm) return;
                    PVI.DIV.style.transition = "all 0s";
                    PVI.DIV.style.animation = "none";
                }, PVI.anim.maxDelay * 2);
            }
            if (PVI.state > 2) {
                if (!mode && cfg.hz.resizeModeType === "memory") {
                    // shortcut: a stored value whose key binding was later
                    // reassigned cannot be mapped and falls back to the old
                    // no-op; replace with a static legacy map if it shows up.
                    // The stored format changed from a KEY to a MODE NAME in
                    // upstream 11.14 — a 2026.11.05.1 profile still holds "f".
                    mode = keyToResizeMode(cfg.hz.resizeMode) || cfg.hz.resizeMode;
                }
                PVI.resizeMode = mode || cfg.hz.resizeModeType || RESIZE_MODE.ORIG;
                if (PVI.state === 3) {
                    PVI.m_move();
                } else if (PVI.fullZm !== 2) {
                    PVI.resize(PVI.resizeMode || false);
                } else {
                    PVI.resize(PVI.resizeMode || false, [0, 0]);
                }
            }
            if (!PVI.iFrame) win.addEventListener("mousemove", PVI.m_move, true);
            win.addEventListener("click", PVI.fzClickAct, true);
            PVI.DIV.classList.remove(`fz${PVI.fullZm === 1 ? 2 : 1}`);
            PVI.DIV.classList.add("fz", `fz${PVI.fullZm}`);
            doc.documentElement.classList.add("imagus-fz");
            PVI.setCursorHint();
            if (!PVI.iFrame) {
                sendRuntimeMessage({ cmd: "to_frame", fullZm: PVI.fullZm });
            }
        },

        // Leaves full-zoom, returning to the pop-up beside the pointer.
        fzDisable: function () {
            if (!PVI.fullZm) return;
            PVI.fullZm = false;
            // "Always view in full-zoom" stays off until the pop-up closes, even when the page
            // replaces the element under the pointer and the pop-up reloads for the new one
            PVI.fzDefaultSuspended = true;
            doc.addEventListener("wheel", PVI.onPageScroll, { capture: true, passive: true });
            if (PVI.iFrame) return;
            if (doc.fullscreenElement === PVI.ROOT) doc.exitFullscreen();
            win.removeEventListener("click", PVI.fzClickAct, true);
            win.removeEventListener("mouseup", PVI.fzDragEnd, true);
            PVI.DIV.classList.remove("fz", "fz1", "fz2", "dragging");
            doc.documentElement.classList.remove("imagus-fz");
            PVI.DIV.style.transition = "";
            PVI.DIV.style.animation = "";
            transitionOnce();
            PVI.setCursor();
            PVI.show();
            sendRuntimeMessage({ cmd: "to_frame", fullZm: false });
        },

        fzDragEnd: function () {
            PVI.fullZm = PVI.fullZm > 1 ? 2 : 1;
            win.removeEventListener("mouseup", PVI.fzDragEnd, true);
            PVI.setCursor();
            PVI.DIV.classList.remove("dragging");
            PVI.setCursorHint();
        },

        fzClickAct: function (e) {
            if (e.button !== 0) return;
            if (e?.type) PVI.lastEvent = e;

            // get the real target element if clicked inside shadow DOM
            const target = eventTarget(e);

            if (mdownstart === false) {
                mdownstart = null;
                pdsp(e);
                return;
            }

            if (PVI.GLR.contains(target) || PVI.TBAR?.contains(target)) {
                // clicking inside the gallery or toolbar - ignore
                return;
            }

            if (PVI.isVideo() && target?.closest?.(".vjs-control-bar")) {
                // leave Video.js controls to their own click handlers
                return;
            }

            if (PVI.VIDEOJS?.contains(target)) {
                if (target.matches("video, .vjs-poster, .vjs-poster *") && target instanceof Element) {
                    const rect = target.getBoundingClientRect();
                    const y = e.clientY - rect.top - target.clientTop;
                    if (y < Math.min(PVI.CNT.clientHeight - 40, (2 * PVI.CNT.clientHeight) / 3)) {
                        PVI.DIV.click();

                    } else if (
                        y < PVI.CNT.clientHeight - 40 &&
                        y > (2 * PVI.CNT.clientHeight) / 3
                    ) {
                        if (PVI.PLAYER.paused()) {
                            PVI.PLAYER.play();
                        } else {
                            PVI.PLAYER.pause();
                        }
                    }
                    pdsp(e);
                }

            } else if (PVI.DIV.contains(target) && PVI.GLR.childElementCount > 0) {
                PVI.gallery();

            } else {
                PVI.reset(true);
            }

            if (target.IMGS_ || PVI.ROOT_SHADOW?.contains(target) || PVI.ROOT === target) pdsp(e);
        },

        onPageScroll: function (e) {
            if (e) {
                if (PVI.fullZm) return;
                if (!e.target.IMGS_ && e.target !== PVI.ROOT) {
                    if (PVI.lastScrollTRG && PVI.lastScrollTRG !== e.target) {
                        PVI.lastScrollTRG = false;
                    } else if (PVI.lastScrollTRG !== false) {
                        PVI.lastScrollTRG = e.target;
                    }
                }
            }
            if (PVI.freeze || PVI.keyup_freeze_on) return;
            if (e) {
                if (PVI.fireHide) PVI.m_over({ relatedTarget: PVI.TRG });
                savePointerPos(e);
            }
            PVI.freeze = true;
            win.addEventListener("mousemove", PVI.mover, true);
        },

        mover: function (e) {
            if (PVI.x === e.clientX && PVI.y === e.clientY) return;
            win.removeEventListener("mousemove", PVI.mover, true);
            if (PVI.keyup_freeze_on) {
                PVI.lastScrollTRG = null;
                return;
            }
            if (PVI.freeze === true) PVI.freeze = !isDisabled();
            if (PVI.lastScrollTRG !== e.target) {
                PVI.hideTime -= 1e3;
                PVI.m_over(e);
            }
            PVI.lastScrollTRG = null;
        },

        /**
         * returns:
         *   0 - should not scroll
         *   1 - should scroll album
         *   2 - should scroll video
         */
        shouldScroll: function (e, target) {
            const gap = 100;
            let x = e?.clientX ?? PVI.x;
            let y = e?.clientY ?? PVI.y;
            target ||= e?.target;
            const isScroll =
                PVI.TRG &&
                cfg.hz.pileWheel &&
                !e?.altKey &&
                (
                    !PVI.fullZm ||
                    e?.shiftKey ||
                    x < gap ||
                    y < gap ||
                    win.innerWidth - x < gap ||
                    win.innerHeight - y < gap ||
                    target && !PVI.DIV.contains(target)
                );
            if (PVI.isVideo() && (
                e?.ctrlKey ||
                !PVI.TRG?.IMGS_album && !cfg.hz.scrollVideoWithCtrl && isScroll ||
                target?.closest?.(".vjs-progress-control, .vjs-volume-panel") && !e?.shiftKey && !e?.altKey
            )) {
                return 2;
            }

            if (PVI.TRG?.IMGS_album && isScroll) return 1;

            return 0;
        },

        isVideo: function() {
            return PVI.CNT === PVI.VID || PVI.CNT === PVI.VIDEOJS;
        },

        isFullscreenVideo: function () {
            return PVI.isVideo() && !!(win.fullScreen || doc.fullscreenElement || (topWinW === win.screen.width && topWinH === win.screen.height));
        },

        // The flags that `when` expressions in common/keybindings.js test.
        shortcutContext: function () {
            return {
                pending: PVI.state < 3 && !!PVI.fireHide,
                popup: PVI.state > 2 || !!PVI.LDR_msg,
                visible: PVI.state === 4,
                fullZm: !!PVI.fullZm,
                album: !!PVI.TRG?.IMGS_album,
                video: PVI.isVideo(),
                image: PVI.CNT === PVI.IMG,
                singleArrowSeek: !!cfg.hz.singleArrowTimeJumpInAlbum,
            };
        },

        // Finds the binding a chord runs right now, if any, for the key event `e`.
        resolveShortcut: function (chord, e) {
            const inTextInput = !!cfg.hz.scOffInInput && isTextInput(e.target);
            return PVI.keymap.resolve(chord, PVI.shortcutContext(), { inTextInput });
        },

        // Runs an action directly, for the toolbar, the mouse wheel, and right-click full-zoom,
        // so they keep working however the action's keys are bound.  Like a key press, it's
        // forwarded from an iframe to the top frame, and it does nothing outside the action's
        // context.
        runShortcutAction: function (actionId, e = {}) {
            if (PVI.iFrame) {
                chrome.runtime.sendMessage({ cmd: "from_frame", shortcutAction: actionId, event: serializeEvent(e) });
                return;
            }
            if (!e.repeat && PVI.keyup_freeze_on) PVI.keyup_freeze();
            const isActive = Keybindings.compileWhen(Keybindings.getAction(actionId).when);
            if (!isActive(PVI.shortcutContext())) return;
            return shortcutActions[actionId](e);
        },

        loadKeymap: function () {
            PVI.keymap = Keybindings.createKeymap(cfg.keybindings);
            // LEGACY-KEYS: sieve rules may read the old single-key settings
            cfg.keys = LegacyKeys.view(PVI.keymap);
        },

        // for backward compatibility with Extension rule
        wheeler: function () {},

        onWheel: function (e) {
            PVI.lastEvent = e;
            if (e.clientX >= winW || e.clientY >= winH || PVI.state < 0) return;
            const target =
                PVI.ROOT_SHADOW?.elementsFromPoint?.(e.clientX, e.clientY)?.[0] ||
                doc.elementsFromPoint(e.clientX, e.clientY)?.[0];
            // const target = getElementsFromPoint(e.clientX, e.clientY)?.[0];
            if (!target) return;

            if (PVI.DIV.contains(target) &&
                target.closest(".imagus-sidebar, .vjs-control-bar") &&
                !target.closest(".vjs-progress-control, .vjs-volume-panel")
            ) {
                return;
            }

            var d = cfg.hz.scrollDelay;
            if (PVI.state > 2 && d >= 20)
                if (e.timeStamp - (PVI.lastScrollTime || 0) < d) d = null;
                else PVI.lastScrollTime = e.timeStamp;

            const scroll = PVI.shouldScroll(e, target);
            if (scroll === 2) {
                pdsp(e);
                let wheelDown = cfg.hz.invertWheel ? e.deltaY < 0 : e.deltaY > 0;
                if (target.closest(".vjs-volume-panel")) {
                    if (cfg.hz.mediaVolOrient === "vertical" && !cfg.hz.invertWheel) wheelDown = !wheelDown;
                    PVI.runShortcutAction(wheelDown ? "media.volumeUp" : "media.volumeDown");
                } else if (PVI.state === 4) {
                    PVI.runShortcutAction(wheelDown ? "media.forward" : "media.back");
                }
                return;

            } else if (PVI.galleryState === 2 && PVI.GLR.contains(target) && e.ctrlKey) {
                pdsp(e);
                cfg.hz.galleryGridSize = Math.round(cfg.hz.galleryGridSize * (e.deltaY < 0 ? 1.25 : (1 / 1.25)));
                Port.send({ cmd: "savePrefs", prefs: { hz: { galleryGridSize: cfg.hz.galleryGridSize } } });
                PVI.gallery(2);
                return;

            } else if (PVI.galleryState === 2 && PVI.GLR.contains(target) && !e.altKey) {
                // scroll over gallery
                return;

            } else if (PVI.galleryState === 2) {
                // 2026-11-29 (owner report): with the album GRID open (A), a
                // wheel OUTSIDE it fell through to the hover-album branch
                // below ? PVI.album() flips the picture and calls gallery(1),
                // which hides the grid the user just opened. Outside the grid
                // the wheel belongs to the page, not to the album.
                return;

            } else if (scroll === 1) {
                if (d !== null) {
                    if (e.timeStamp - lastZoomScrollTime < 500) {
                        pdsp(e);
                        return;
                    }
                    if (cfg.hz.smoothScroll) {
                        let rawDelta;
                        if (cfg.hz.pileWheel === 2) {
                            if (!e.deltaX && !e.wheelDeltaX) return;
                            rawDelta = e.deltaX || -e.wheelDeltaX || 0;
                        } else {
                            rawDelta = e.deltaY || -e.wheelDelta || 0;
                        }
                        albumDeltaAccum += rawDelta;
                        clearTimeout(albumDeltaTimer);
                        albumDeltaTimer = setTimeout(() => albumDeltaAccum = 0, 200);
                        if (Math.abs(albumDeltaAccum) >= 80) {
                            PVI.album(albumDeltaAccum > 0 ? 1 : -1, true);
                            albumDeltaAccum = 0;
                        }
                    } else {
                        if (cfg.hz.pileWheel === 2) {
                            if (!e.deltaX && !e.wheelDeltaX) return;
                            d = (e.deltaX || -e.wheelDeltaX) > 0;
                        } else d = (e.deltaY || -e.wheelDelta) > 0;
                        PVI.album(d ? 1 : -1, true);
                    }
                }
                pdsp(e);
                return;

            } else if (PVI.fullZm) {
                if (d !== null) {
                    lastZoomScrollTime = e.timeStamp;
                    const xy_img = PVI.DIV.contains(target) ? [e.clientX, e.clientY] : [];
                    wheelLastXY = PVI.fullZm > 1 ? xy_img : null;

                    if (cfg.hz.smoothScroll) {
                        wheelDeltaAccum += (e.deltaY || -e.wheelDelta || 0);
                        if (!wheelRAF) {
                            wheelRAF = requestAnimationFrame(applyAccumulatedZoom);
                        }
                    } else {
                        PVI.resize((e.deltaY || -e.wheelDelta) > 0 ? "-" : "+", xy_img);
                    }
                }
                pdsp(e);
                return;
            }
            PVI.lastScrollTRG = PVI.TRG;
            PVI.reset();
        },

        setCursor: function (cursor) {
            doc.documentElement.style.setProperty("cursor", cursor || "", "important");
            PVI.DIV.style.setProperty("cursor", cursor || "");
        },

        setCursorHint: function (e, target, state) {
            const cursorHintsEnabled = cfg?.hz?.cursorHintsOnHovered || cfg?.hz?.cursorHints;
            if (!cursorHintsEnabled || e === false || target?.nodeName === 'IFRAME') {
                PVI.CUR?.classList.remove("show");
                return;
            }
            PVI.create();
            if (!PVI.CUR) return;

            const x = e?.clientX !== undefined ? e.clientX : PVI.x;
            const y = e?.clientY !== undefined ? e.clientY : PVI.y;
            if (x === undefined || y === undefined || x < 0 || x >= winW || y < 0 || y >= winH) {
                PVI.CUR.classList.remove("show");
                return;
            }

            e = e?.type ? e : PVI.lastEvent;
            target ||= getElementFromPoint(x, y) || e?.target;
            const isTrgHover = state === "hover" || (!PVI.fullZm && PVI.lastTRGStyle.cursor !== null);
            if (!isTrgHover && PVI.state < 4 || target && win.getComputedStyle(target)?.cursor === "none") {
                PVI.CUR.classList.remove("show");
                return;
            }

            if (isTrgHover && PVI.state < 4) {
                if (!cfg?.hz?.cursorHintsOnHovered) return;
                PVI.CUR.classList.remove("show", "scroll", "scroll-h", "zoom", "hover", "key", "mouse");
                if (cfg.hz.actTrigger === "m2" && !isDisabled()) {
                    PVI.CUR.classList.add("mouse", "show");
                } else if (["shift", "ctrl", "alt"].includes(cfg.hz.actTrigger) && !isDisabled()) {
                    PVI.CUR.dataset.content = cfg.hz.actTrigger;
                    PVI.CUR.classList.add("key", "show");
                } else if (!PVI.CUR.classList.contains("hover") && cfg.hz.delay >= 300) {
                    PVI.CUR.classList.add("hover", "show");
                } else {
                    PVI.CUR.classList.remove("show");
                    return;
                }
            } else {
                if (!cfg?.hz?.cursorHints) return;
                const scroll = PVI.shouldScroll(e, target);
                if (scroll === 0 && !PVI.fullZm) return;
                const isControlBar = target?.closest?.(".imagus-sidebar, .vjs-control-bar") && !target?.closest?.(".vjs-progress-control, .vjs-volume-panel");
                const isGallery = PVI.galleryState === 2 && PVI.GLR.contains(target) && !e.altKey;
                const isDragging = PVI.DIV.classList.contains("dragging");

                if (!isGallery && !isDragging && !isControlBar) {
                    PVI.CUR.classList.remove("hover", "mouse", "key");
                    PVI.CUR.classList.toggle("scroll", scroll === 1);
                    PVI.CUR.classList.toggle("scroll-h", scroll === 2);
                    PVI.CUR.classList.toggle("zoom", scroll === 0 && !!PVI.fullZm);
                    PVI.CUR.classList.toggle("show", scroll > 0 || !!PVI.fullZm);
                } else {
                    PVI.CUR.classList.remove("show");
                    return;
                }
            }

            const hoverHint = PVI.CUR.classList.contains("mouse") || PVI.CUR.classList.contains("hover") || PVI.CUR.classList.contains("key");
            const rSide = winW - x;
            const bSide = winH - y;
            if (hoverHint) {
                // we to align centers of the hint and the loader
                let left, top;
                if (cfg.hz.placement === 1) {
                    left = cfg.hz.minPopupDistance;
                    top = PVI.wh.ldrH / 2;
                } else {
                    left = 13;
                    top = y < bSide ? -13 : PVI.wh.ldrH + 13;
                }
                left = x - (x < rSide ? -left : PVI.wh.ldrW + left);
                top = y - top;
                PVI.CUR.style.left = left + (PVI.wh.ldrW - PVI.wh.curW) / 2 + "px";
                PVI.CUR.style.top = top + (PVI.wh.ldrH - PVI.wh.curH) / 2 + "px";
            } else {
                PVI.CUR.style.left = (x + PVI.wh.curW + 10 <= winW ? x + 10 : x - PVI.wh.curW - 0) + "px";
                PVI.CUR.style.top = Math.max(0, Math.min(y, winH - PVI.wh.curH)) + "px";
            }
        },

        resize: function (x, xy_img) {
            if (PVI.state !== 4 || !PVI.fullZm) return;
            var s = PVI.TRG?.IMGS_SVG ? PVI.stack[PVI.IMG.src].slice() : [PVI.CNT.naturalWidth, PVI.CNT.naturalHeight];
            var rot = PVI.popupRotation() % 180;
            viewportDimensions();
            if (rot) s.reverse();
            let winWI = winW - PVI.DBOX["wpb"] - PVI.DBOX["wm"];
            let winHI = winH - PVI.DBOX["hpb"] - PVI.DBOX["hm"] - PVI.getCapHeight();
            if (x === RESIZE_MODE.ZOOMLOCK) {
                s[0] *= cfg.hz.lockedZoom || 1;
                s[1] *= cfg.hz.lockedZoom || 1;
            } else if (x === RESIZE_MODE.FIT || x === false) {
                if (winWI / winHI < s[0] / s[1]) {
                    x = winWI > s[0] ? false : RESIZE_MODE.FITW;
                } else {
                    x = winHI > s[1] ? false : RESIZE_MODE.FITH;
                }
            } else if (x === RESIZE_MODE.FITBOTH) {
                if (winWI / winHI < s[0] / s[1]) {
                    x = RESIZE_MODE.FITW;
                } else {
                    x = RESIZE_MODE.FITH;
                }
            }
            let incrementalZoom;
            switch (typeof x === "number" ? "num" : x) {
                case RESIZE_MODE.FITW:
                    s[1] *= winWI / s[0];
                    s[0] = winWI;
                    break;
                case RESIZE_MODE.FITH:
                    s[0] *= winHI / s[1];
                    s[1] = winHI;
                    break;
                case "+":
                case "-":
                case "num": {
                    incrementalZoom = true;
                    let k = [parseInt(PVI.DIV.style.width, 10), 0];
                    k[1] = (k[0] * s[rot ? 0 : 1]) / s[rot ? 1 : 0];
                    if (xy_img) {
                        if (PVI.fullZm > 1 && xy_img.length) {
                            xy_img[0] -= parseFloat(PVI.BOX.style.left) || 0;
                            xy_img[1] -= parseFloat(PVI.BOX.style.top) || 0;
                        }
                        if (xy_img[1] === undefined) {
                            xy_img[0] = k[0] / 2;
                            xy_img[1] = k[1] / 2;
                        }
                        xy_img[0] /= k[rot ? 1 : 0];
                        xy_img[1] /= k[rot ? 0 : 1];
                    }
                    x = typeof x === "number" ?
                        Math.max(0.25, Math.min(4, Math.exp(-x * 0.002877))) :
                        x === "+" ? 1.25 : 1/1.25;
                    s[0] = x * Math.max(16, k[rot ? 1 : 0]);
                    s[1] = x * Math.max(16, k[rot ? 0 : 1]);
                    if (xy_img) {
                        xy_img[0] *= k[rot ? 1 : 0] - s[0];
                        xy_img[1] *= k[rot ? 0 : 1] - s[1];
                    }
                    transitionOnce();
                    break;
                }
            }

            if (PVI.resizeMode === RESIZE_MODE.ZOOMLOCK) {
                const natW = PVI.TRG.IMGS_SVG ? PVI.stack[PVI.IMG.src][0] : PVI.CNT.naturalWidth;
                const zoom = natW > 0 ? s[rot ? 1 : 0] / natW : 1;
                if (zoom !== cfg.hz.lockedZoom) {
                    cfg.hz.lockedZoom = zoom;
                    Port.send({ cmd: "savePrefs", prefs: { hz: { lockedZoom: cfg.hz.lockedZoom } } });
                }
            }
            if (!xy_img) xy_img = [true, null];
            xy_img.push(Math.floor(s[rot ? 1 : 0]), Math.ceil(s[rot ? 0 : 1]));
            PVI.m_move(xy_img, incrementalZoom);
        },

        m_leave: function (e) {
            PVI.setCursorHint(false);
            if (PVI.fullZm || !PVI.fireHide || e?.relatedTarget || PVI.iFrame) return;
            if (PVI.x === e.clientX && PVI.y === e.clientY) return;
            PVI.m_over({ relatedTarget: PVI.TRG, clientX: e.clientX, clientY: e.clientY });
        },

        m_over: function (e) {
            if (e?.type) PVI.lastEvent = e;
            if (isDisabled() && (PVI.freeze || e[cfg._freezeTriggerEventKey]) || PVI.state < 0 ||
                PVI.fullZm || doc.fullscreenElement && doc.fullscreenElement !== PVI.ROOT
            ) {
                return;
            }
            // While the mass scan walks the page, the page belongs to the walk:
            // a hover resolve steals PVI.TRG and the single chain slot (PVI.res)
            // from it ? the walk's answer then lands as "background" and its
            // album chain is dropped ? and the extra fetches compete with the
            // walk's own. Previews resume the moment the walk ends.
            if (PVI.downloadAllActive) return;

            var src, trg, cache, prevTrg = PVI.fireHide ? PVI.TRG : null;
            var isFrozen = PVI.freeze && !isDisabled() && !e[cfg._freezeTriggerEventKey];

            if (e.target === PVI.ROOT) return;

            if (PVI.fireHide) {
                // Coming off the pop-up back onto its element changes nothing, but coming off it onto
                // another element is a move like any other.
                const isFromPopup = e.relatedTarget === PVI.ROOT || (e.relatedTarget || e).IMGS_;
                if (e.target && (e.target.IMGS_ || (isFromPopup && e.target === PVI.TRG))) return;
                // A change under a still pointer (the page replacing the element there or sliding another one
                // under it, or the pop-up resizing off it) leaves a pop-up alone, so it stays on what the user
                // pointed at until the pointer moves.  Without a pop-up, the same change (e.g., the page
                // scrolling) moves the hover mark to the element now under the pointer.
                if (PVI.state > 2 && e.type === "mouseover" && e.clientX === PVI.x && e.clientY === PVI.y) return;
                if (PVI.CAP) {
                    PVI.CAP.style.display = "none";
                    PVI.CAP.children[0].style.display = "none";
                    PVI.CAP_TIME.style.display = "none";
                }
                clearTimeout(PVI.timers.preview);
                clearInterval(PVI.timers.onReady);
                if (PVI._genericHoverTimer) {
                    clearTimeout(PVI._genericHoverTimer);
                    PVI._genericHoverTimer = null;
                }
                PVI._genericHoverHref = null;
                PVI._genericHoverRestart = null;
                if (PVI.timers.resolver) {
                    clearTimeout(PVI.timers.resolver);
                    PVI.timers.resolver = null;
                }
                if (e.relatedTarget) {
                    PVI.showHVR(false, e.relatedTarget);
                    PVI.setCursorHint(false);
                    // the hover marks are on the pop-up's element, which the pointer may have left by
                    // way of the pop-up
                    const markedElement = PVI.TRG ?? e.relatedTarget;
                    const ls = PVI.lastTRGStyle;
                    if (ls.outline !== null) {
                        markedElement.style.outline = ls.outline;
                        ls.outline = null;
                    }
                    if (ls.cursor !== null) {
                        markedElement.style.cursor = ls.cursor;
                        ls.cursor = null;
                    }
                }
                if (PVI.nodeToReset) {
                    PVI.resetNode(PVI.nodeToReset);
                    PVI.nodeToReset = null;
                }
                if (PVI.TRG) {
                    if (PVI.DIV)
                        if (PVI.timers.no_anim_in_album) {
                            PVI.timers.no_anim_in_album = null;
                            PVI.DIV.style.transition = PVI.anim.css;
                        }
                    if (PVI.TRG?.IMGS_title) {
                        PVI.TRG.title = PVI.TRG.IMGS_title;
                        PVI.TRG.IMGS_title = null;
                    }
                    PVI.TRG = null;
                }
                if (PVI.hideTime === 0 && PVI.state < 3) PVI.hideTime = Date.now();
                if (!e.target) {
                    PVI.hide(e);
                    return;
                }
            }

            trg = e.target;
            if (trg.IMGS_c === true || trg.IMGS_m_over) {
                if (PVI.fireHide) PVI.hide(e);
                PVI.showHVR(false);
                return;
            }

            if (e.target?.clientWidth > topWinW * 0.8 && e.target?.clientHeight > topWinH * 0.8 && !e.target.shadowRoot) return;
            if (trg.IMGS_c && trg.IMGS_c !== true) {
                cache = trg.IMGS_c;
            }
            if (!cache && PVI.genericHoverAlbum) {
                var genericPending = PVI.genericHoverAlbum(trg, e.clientX, e.clientY) === 'pending';
                if (genericPending) {
                    // The generic page fetch owns this hover; running the
                    // normal preview now would race it and discard the album
                    // when the fetch returns (F-16). The fallback inside
                    // genericHoverAlbum still runs find/load on failure.
                    // Leaving a shown preview for a delayed generic target
                    // must close the old popup now, not after hz.delay+fetch;
                    // a move inside the same card (same anchor) keeps it.
                    var prevAnchor = prevTrg && prevTrg.closest ? prevTrg.closest('a[href]') : null;
                    var nextAnchor = trg && trg.closest ? trg.closest('a[href]') : null;
                    if (prevTrg && PVI.state >= 2 && prevAnchor !== nextAnchor) {
                        PVI.reset();
                        // reset() cancelled the pending timer just armed; re-arm it.
                        PVI.genericHoverAlbum(trg, e.clientX, e.clientY);
                    }
                    savePointerPos(e);
                    PVI.TRG = trg;
                    PVI.fireHide = true;
                    if (cfg.hz.capNoSBar) e.preventDefault();
                    return;
                }
            }
            if (!cache)
                if (trg.IMGS_c_resolved) src = trg.IMGS_c_resolved;
                else PVI.TRG = trg;
            if (cache || src || (src = PVI.find(trg, e.clientX, e.clientY)) || src === null) {
                if (src === 1) src = false;
                clearTimeout(PVI.timers.preview);
                if (!cfg.hz.waitHide) clearTimeout(PVI.timers.anim_end);
                if (!PVI.iFrame) win.addEventListener("mousemove", PVI.m_move, true);
                if (!cache && src && !trg.IMGS_c_resolved) {
                    if (cfg.hz.preload === 2 && !PVI.stack[src]) PVI._preload(src);
                    trg.IMGS_c_resolved = src;
                }
                PVI.TRG = trg;
                PVI.SRC = cache || src;
                savePointerPos(e);
                if (
                    !isFrozen &&
                    (!cfg.hz.waitHide || cfg.hz.delay < 15) &&
                    ((PVI.fireHide && PVI.state > 2) || PVI.state === 2 || (PVI.hideTime && Date.now() - PVI.hideTime < 200))
                ) {
                    if (PVI.hideTime) PVI.hideTime = 0;
                    PVI.fireHide = 1;
                    PVI.load(PVI.SRC);
                    return;
                }
                if (PVI.fireHide && PVI.state > 2 && (cfg.hz.waitHide || !isDisabled())) {
                    PVI.hide(e);
                    if (!PVI.anim.maxDelay && !PVI.iFrame) win.addEventListener("mousemove", PVI.m_move, true);
                    if (PVI.hideTime) PVI.hideTime = 0;
                }
                PVI.fireHide = true;
                if (cfg.hz.markOnHovered && (isFrozen || cfg.hz.delay >= 25))
                    if (cfg.hz.markOnHovered === "cr" || cfg.hz.markOnHovered === "both") {
                        PVI.lastTRGStyle.cursor = trg.style.cursor;
                        if (cfg.hz.cursorHintsOnHovered) {
                            PVI.setCursorHint(e, null, "hover");
                        } else {
                            trg.style.cursor = "zoom-in";
                        }
                    }
                    if (cfg.hz.markOnHovered === "styled" || cfg.hz.markOnHovered === "both") {
                        PVI.showHVR(true);
                    }
                if (isFrozen) {
                    clearTimeout(PVI.timers.resolver);
                    return;
                }
                enableUntilPageReload();
                var delay = (PVI.state === 2 || PVI.hideTime) && cfg.hz.waitHide ? Math.max(PVI.anim.maxDelay, cfg.hz.delay) : cfg.hz.delay;
                if (delay) PVI.timers.preview = setTimeout(PVI.load, delay);
                else PVI.load(PVI.SRC);

            } else if (trg.shadowRoot) {
                if (!trg.IMGS_m_over) {
                    trg.shadowRoot.addEventListener("mouseover", PVI.m_over, true);
                    trg.IMGS_m_over = true;
                }

            } else {
                trg.IMGS_c = true;
                PVI.TRG = null;
                if (PVI.fireHide) PVI.hide(e);
                PVI.showHVR(false);
            }
        },

        showHVR: function (visible = true, target) {
            if (!PVI.HVR) return;
            clearTimeout(PVI.timers.hvr_hide);
            if (!visible) {
                if (PVI.HVR?.style.opacity !== "0" && (!target || !PVI.TRG || target === PVI.TRG || PVI.ROOT.contains(target))) {
                    PVI.timers.hvr_hide = setTimeout(() => PVI.HVR.style.opacity = "0", 0);
                }
                return;
            }
            if (!PVI.TRG || !PVI.TRG.isConnected || cfg.hz.markOnHovered !== "styled" && cfg.hz.markOnHovered !== "both") return;
            PVI.HVR.TRG = PVI.TRG;
            PVI.placeHVR();
            const style = win.getComputedStyle(PVI.TRG);
            PVI.HVR.style.borderTopLeftRadius     = (parseInt(style.borderTopLeftRadius, 10) || 2) + "px";
            PVI.HVR.style.borderTopRightRadius    = (parseInt(style.borderTopRightRadius, 10) || 2) + "px";
            PVI.HVR.style.borderBottomLeftRadius  = (parseInt(style.borderBottomLeftRadius, 10) || 2) + "px";
            PVI.HVR.style.borderBottomRightRadius = (parseInt(style.borderBottomRightRadius, 10) || 2) + "px";
            PVI.HVR.style.display = "block";
            PVI.HVR.style.opacity = "1";
            // scroll events don't bubble, so capturing them catches scrolling containers, too
            win.addEventListener("scroll", PVI.followHVR, { capture: true, passive: true });
        },

        // Sizes and places the hover mark over its element, unless the page has removed it.
        placeHVR: function () {
            if (!PVI.HVR.TRG?.isConnected) return;
            const rect = PVI.HVR.TRG.getBoundingClientRect();
            PVI.HVR.style.width = rect.width + "px";
            PVI.HVR.style.height = rect.height + "px";
            PVI.HVR.style.left = rect.x + "px";
            PVI.HVR.style.top = rect.y + "px";
        },

        // Keeps the hover mark on its element while the page, or a container in it, scrolls.  Until
        // the pointer moves again, the mark jumps instead of gliding, so it neither trails its element
        // nor slides in from far away when the scroll brings another element under the pointer.
        followHVR: function () {
            // a hidden mark that has finished fading out has nothing left to follow
            if (!PVI.HVR || PVI.HVR.style.opacity === "0" && win.getComputedStyle(PVI.HVR).opacity === "0") {
                win.removeEventListener("scroll", PVI.followHVR, true);
                return;
            }
            if (!hoverMarkScrollPointer) {
                hoverMarkScrollPointer = { x: PVI.x, y: PVI.y };
                PVI.HVR.classList.add("scrolled");
                win.addEventListener("mousemove", PVI.releaseHVR, { capture: true, passive: true });
            }
            if (hoverMarkFrame) return;
            hoverMarkFrame = win.requestAnimationFrame(function () {
                hoverMarkFrame = null;
                PVI.placeHVR();
            });
        },

        // Lets the hover mark glide between elements again once the pointer moves.
        releaseHVR: function (e) {
            if (e.clientX === hoverMarkScrollPointer.x && e.clientY === hoverMarkScrollPointer.y) return;
            hoverMarkScrollPointer = null;
            PVI.HVR?.classList.remove("scrolled");
            win.removeEventListener("mousemove", PVI.releaseHVR, true);
        },

        load: function (src) {
            if ((cfg.hz.waitHide || !isDisabled()) && PVI.anim.maxDelay && !PVI.iFrame) win.addEventListener("mousemove", PVI.m_move, true);
            if (!PVI.TRG) return;
            if (src === undefined) src = (cfg.hz.delayOnIdle && PVI.TRG.IMGS_c_resolved) || PVI.SRC;
            if (PVI.SRC !== undefined) PVI.SRC = undefined;
            PVI.TBOX = (PVI.TRG.IMGS_overflowParent || PVI.TRG).getBoundingClientRect();
            PVI.TBOX.Left = PVI.TBOX.left + win.pageXOffset;
            PVI.TBOX.Right = PVI.TBOX.Left + PVI.TBOX.width;
            PVI.TBOX.Top = PVI.TBOX.top + win.pageYOffset;
            PVI.TBOX.Bottom = PVI.TBOX.Top + PVI.TBOX.height;

            if ((cfg.hz.markOnHovered === "cr" || cfg.hz.markOnHovered === "both") && PVI.lastTRGStyle.cursor !== null) {
                if (PVI.DIV) PVI.DIV.style.cursor = "";
                PVI.TRG.style.cursor = PVI.lastTRGStyle.cursor;
                PVI.lastTRGStyle.cursor = null;
                PVI.setCursorHint();
            }
            if (src === null || (src && src.params) || src === false) {
                if (src === false || (src && (src = PVI.resolve(src.URL, src.params, PVI.TRG)) === 1)) {
                    PVI.create();
                    PVI.show("R_js");
                    return;
                }
                if (src === false) {
                    PVI.reset();
                    return;
                }
                if (src === null) {
                    if (PVI.state < 4 || !PVI.TRG.IMGS_c) {
                        if (PVI.state > 3) PVI.IMG.removeAttribute("src");
                        PVI.create();
                        PVI.show("res");
                    }
                    return;
                }
            }
            if (PVI.TRG.IMGS_album) {
                const idx = PVI.TRG.IMGS_album_idx ?? PVI.stack[PVI.TRG.IMGS_album][0];
                PVI.album(String(idx));
                return;
            }
            PVI.set(src);
        },

        m_move: function (e, incrementalZoom) {
            if (e && PVI.x === e.clientX && PVI.y === e.clientY || PVI.state < 0 ||
                doc.fullscreenElement && doc.fullscreenElement !== PVI.ROOT
            ) {
                return;
            }
            if (e?.type) PVI.lastEvent = e;
            rotate(0);
            let trg = e?.target;
            while (trg?.shadowRoot && trg !== PVI.TRG && e.clientX && e.clientY) {
                const newTrg = trg.shadowRoot.elementsFromPoint(e.clientX, e.clientY)?.[0];
                if (!newTrg || newTrg === trg) break;
                trg = newTrg;
            }

            if (PVI.fullZm) {
                const target = PVI.ROOT_SHADOW?.elementsFromPoint(e?.clientX ?? PVI.x, e?.clientY ?? PVI.y)?.[0] || trg;
                if (cfg.hz.cursorHints) {
                    PVI.setCursorHint(e, target);
                } else {
                    if (PVI.shouldScroll(e, target)) {
                        PVI.setCursor();
                    } else if (trg) {
                        if (PVI.fullZm !== 3) {
                            PVI.setCursor("zoom-in");
                        }
                    }
                }
                // that's keydown event
                if (trg && !e.clientX) {
                    e.preventDefault();
                    return;
                }

                var x = PVI.x,
                    y = PVI.y,
                    w,
                    h;
                if (!e) e = {};
                const rot = PVI.state === 4 && PVI.popupRotation() % 180;
                if (mdownstart === true) mdownstart = false;
                if (trg) {
                    savePointerPos(e);
                }
                if (PVI.fullZm > 1 && e[0] !== true) {
                    w = PVI.BOX.style;
                    if (PVI.fullZm === 3 && trg) {
                        x = parseFloat(w.left) - x + e.clientX;
                        y = parseFloat(w.top) - y + e.clientY;
                    } else if (e[1] !== undefined) {
                        x = parseFloat(w.left) + e[0];
                        y = parseFloat(w.top) + e[1];
                    } else x = null;
                } else {
                    if (PVI.BOX === PVI.DIV) {
                        if (PVI.TRG.IMGS_SVG) {
                            h = PVI.stack[PVI.IMG.src];
                            h = h[1] / h[0];
                        }
                        w = e[2] || parseInt(PVI.DIV.style.width, 10);
                        h = parseInt(w * (h || PVI.CNT.naturalHeight / PVI.CNT.naturalWidth), 10);
                        w += PVI.DBOX["hpb"];
                        h += PVI.DBOX["wpb"];
                    } else {
                        w = PVI.wh.ldrW;
                        h = PVI.wh.ldrH;
                    }
                    let shift = 0;
                    if (rot) {
                        [w, h] = [h, w];
                        shift = (w - h) / 2;
                    }
                    x = (w - PVI.DBOX["wpb"] > winW ? -((PVI.x * (w - winW + 80)) / winW) + 40 : (winW - w) / 2) + shift - PVI.DBOX["ml"];
                    y = (h - PVI.DBOX["hpb"] > winH ? -((PVI.y * (h - winH + 80)) / winH) + 40 : (winH - h) / 2) - shift - PVI.DBOX["mt"] + (PVI.getCapHeight() / 2);
                }
                if (e[2] !== undefined) {
                    w = Math.floor(e[2]);
                    h = Math.ceil(e[3]);
                    if (PVI.fullZm === 2 && !incrementalZoom && x !== null) {
                        const { wpb, hpb, ml, mt } = PVI.DBOX;
                        const boxWidth = w + wpb;
                        const boxHeight = h + hpb;
                        const shift = rot ? (boxHeight - boxWidth) / 2 : 0;
                        const fit = (position, space) =>
                            Math.max(Math.min(position, Math.max(0, space)), Math.min(0, space));
                        x = fit(x + ml - shift, winW - (rot ? boxHeight : boxWidth)) + shift - ml;
                        y = fit(y + mt + shift, winH - (rot ? boxWidth : boxHeight)) - shift - mt;
                    }
                    PVI.BOX.style.width = w + "px";
                    PVI.BOX.style.height = h + "px";
                    PVI.updateCaption(null, w, h);
                }
                if (x !== null) {
                    PVI.BOX.style.left = Math.floor(x) + "px";
                    PVI.BOX.style.top = Math.floor(y) + "px";
                }
                return;
            }
            PVI.setCursorHint(e);
            savePointerPos(e);
            if (PVI.freeze && !isDisabled() && !e[cfg._freezeTriggerEventKey]) return;
            if (PVI.state < 3) {
                if (cfg.hz.delayOnIdle && PVI.fireHide !== 1 && PVI.state < 2) {
                    if (PVI.timers.resolver) clearTimeout(PVI.timers.resolver);
                    clearTimeout(PVI.timers.preview);
                    PVI.timers.preview = setTimeout(PVI.load, cfg.hz.delay);
                    if (PVI._genericHoverRestart) PVI._genericHoverRestart();
                }
            } else if (
                ((trg?.IMGS_ || trg === PVI.ROOT || PVI.DIV.contains(trg)) && PVI.TBOX &&
                    (PVI.TBOX.Left > e.pageX || PVI.TBOX.Right < e.pageX || PVI.TBOX.Top > e.pageY || PVI.TBOX.Bottom < e.pageY)
                ) ||
                (!trg?.IMGS_ && trg !== PVI.ROOT && PVI.TRG !== trg && !PVI.DIV.contains(trg))
            )
                PVI.m_over({ relatedTarget: PVI.TRG, clientX: e.clientX, clientY: e.clientY });
            else if (cfg.hz.move && PVI.state > 2 && !PVI.timers.m_move && (PVI.state === 3 || cfg.hz.placement < 2 || cfg.hz.placement > 3))
                PVI.timers.m_move = win.requestAnimationFrame(PVI.m_move_show);
        },

        m_move_show: function () {
            if (PVI.state > 2) PVI.show();
            PVI.timers.m_move = null;
        },

        _preload: function (srcs) {
            if (!Array.isArray(srcs)) {
                if (typeof srcs !== "string") return;
                srcs = [srcs];
            }
            for (var i = 0, lastIdx = srcs.length - 1; i <= lastIdx; ++i) {
                var url = srcs[i];
                var isHDUrl = url[0] === "#";
                if (!((cfg.hz.hiRes && isHDUrl) || (!cfg.hz.hiRes && !isHDUrl))) {
                    if (i !== lastIdx) continue;
                    if (i !== 0) {
                        url = srcs[0];
                        isHDUrl = url[0] === "#";
                    }
                }
                if (isHDUrl) url = url.slice(1);
                if (typeof url !== "string") return;
                if (url.indexOf("&amp;") !== -1) url = url.replace(/&amp;/g, "&");
                new Image().src = url[1] === "/" ? PVI.httpPrepend(url) : url;
                return;
            }
        },

        preload: function (e) {
            if (PVI.preloading) {
                if (e === false) {
                    delete PVI.preloading;
                    if (PVI.timers.preload) {
                        clearTimeout(PVI.timers.preload);
                        delete PVI.timers.preload;
                    }
                    if (PVI._preloadObserver) {
                        PVI._preloadObserver.disconnect();
                        PVI._preloadObserver = null;
                    }
                }
                return;
            }
            if (e) return;
            PVI.preloading = [];
            var selector = 'img[src], :not(img)[style*="background-image"], a[href]';
            var collect = function (root, out) {
                if (!root || root.IMGS_ || root.nodeType !== 1) return;
                if (root.matches && root.matches(selector)) out.push(root);
                var found = root.querySelectorAll(selector);
                if (found) for (var i = 0; i < found.length; ++i) out.push(found[i]);
            };
            var nodes = function () {
                var node, src;
                var process_amount = 50;
                var onImgError = function () {
                    this.src = this.IMGS_src_arr.shift().replace(/^#/, "");
                    if (!this.IMGS_src_arr.length) this.onerror = null;
                };
                PVI.resolve_delay = 200;
                while ((node = PVI.preloading.shift())) {
                    if (
                        (node.nodeName.toUpperCase() === "A" && node.childElementCount) ||
                        node.IMGS_c_resolved ||
                        node.IMGS_c ||
                        typeof node.IMGS_caption === "string" ||
                        node.IMGS_thumb
                    )
                        continue;
                    if ((src = PVI.find(node))) {
                        node.IMGS_c_resolved = src;
                        if (Array.isArray(src)) {
                            var i,
                                img = new Image();
                            img.IMGS_src_arr = [];
                            for (i = 0; i < src.length; ++i)
                                if (cfg.hz.hiRes && src[i][0] === "#") img.IMGS_src_arr.push(src[i].slice(1));
                                else if (src[i][0] !== "#") img.IMGS_src_arr.push(src[i]);
                            if (!img.IMGS_src_arr.length) return;
                            img.onerror = onImgError;
                            img.onerror();
                        } else if (typeof src === "string" && !rgxIsSVG.test(src)) new Image().src = src;
                        break;
                    }
                    if (src === null || process_amount-- < 1) break;
                }
                PVI.resolve_delay = 0;
                if (PVI.preloading.length) PVI.timers.preload = setTimeout(nodes, 300);
                else delete PVI.timers.preload;
            };
            var queue = function (added) {
                if (!PVI.preloading || !added.length) return;
                PVI.preloading = PVI.preloading.concat(added);
                if (PVI.timers.preload) {
                    clearTimeout(PVI.timers.preload);
                    PVI.timers.preload = setTimeout(nodes, 300);
                } else nodes();
            };
            if (typeof win.MutationObserver === "function") {
                PVI._preloadObserver = new win.MutationObserver(function (records) {
                    if (!PVI.preloading) return;
                    var added = [];
                    for (var i = 0; i < records.length; ++i) {
                        var record = records[i];
                        if (!record || record.type !== "childList" || !record.addedNodes) continue;
                        for (var j = 0; j < record.addedNodes.length; ++j) {
                            collect(record.addedNodes[j], added);
                        }
                    }
                    queue(added);
                });
                var root = doc.body || doc.documentElement;
                if (root) PVI._preloadObserver.observe(root, { childList: true, subtree: true });
            }
            var initial = [];
            collect(doc.body, initial);
            queue(initial);
        },
        toggle: function (disable) {
            if (PVI.state || disable === true) PVI.init(null, true);
            else if (cfg) PVI.init();
            else Port.send({ cmd: "hello", no_grants: true });
        },

        onWinResize: function () {
            viewportDimensions();
            if (PVI.state < 3) return;
            if (!PVI.fullZm) {
                PVI.show();
            } else if (PVI.fullZm === 1) {
                if (PVI.resizeMode) {
                    PVI.resize(PVI.resizeMode);
                } else {
                    PVI.m_move();
                }
            }
        },


        // handle messages from iframes
        onIframeMessage: function (d) {
            if (d.event) {
                const event = {
                    ...d.event,
                    fromIframe: true,
                    preventDefault: () => {},
                    stopPropagation: () => {},
                    stopImmediatePropagation: () => {},
                };
                if (d.shortcutAction) {
                    PVI.runShortcutAction(d.shortcutAction, event);
                } else if (event.type === "keydown" || d.action === "key_action") {
                    PVI.key_action(event);
                } else if (event.type === "mousedown") {
                    onMouseDown(event);
                } else if (event.type === "contextmenu") {
                    onContextMenu(event);
                } else if (event.type === "keyup") {
                    PVI.keyup_modifierTap(event);
                }
                return;
            }

            if (d.message) {
                PVI.showMsg(d.message);
                return;
            }

            if (PVI.fullZm) return;

            if (d.reset) {
                PVI.reset();
                return;
            }

            PVI.create();
            PVI.fireHide = true;
            PVI.TRG = PVI.HLP;
            PVI.resetNode(PVI.TRG);
            if (d.hide) {
                PVI.hide({ target: PVI.TRG, clientX: PVI.DIV.offsetWidth / 2 + cfg.hz.margin, clientY: PVI.DIV.offsetHeight / 2 + cfg.hz.margin });
                return;
            }

            if (d.x) {
                const iRect = {
                    x: (d.x0 - PVI.x0) || 0,
                    y: (d.y0 - PVI.y0) || 0,
                };
                PVI.x = d.x + iRect.x;
                PVI.y = d.y + iRect.y;
                if (d.tbox) {
                    PVI.TBOX = {
                        left: d.tbox.left + iRect.x,
                        right: d.tbox.right + iRect.x,
                        top: d.tbox.top + iRect.y,
                        bottom: d.tbox.bottom + iRect.y,
                    }
                }
            }

            if (typeof d.msg === "string") {
                PVI.show(d.msg);
                return;
            }

            if (!d.src) return;
            PVI.TRG.IMGS_caption = d.caption;
            if (d.album) {
                PVI.TRG.IMGS_album = d.album.id;
                if (!PVI.stack[d.album.id]) PVI.stack[d.album.id] = d.album.list;
                d.album = "" + PVI.stack[d.album.id][0];
            }
            if (d.thumb && d.thumb[0]) {
                PVI.TRG.IMGS_thumb = d.thumb[0];
                PVI.TRG.IMGS_thumb_ok = d.thumb[1];
            }
            if (d.album) PVI.album(d.album);
            else PVI.set(d.src);
        },

        mdFinishResolved: function (d, trg, rule, didRunRule) {
            if (didRunRule) {
                if (trg?.IMGS_ext_data &&
                    (typeof d.m === "string" && d.m.trim().toLowerCase() === "imagus://extension" ||
                    typeof d.m?.loop === "string" && d.m.loop.trim().toLowerCase() === "imagus://extension"))
                {
                    // prevent Extension rule from executing on Videojs item
                    const ext = PVI.parseExtensionItem(trg.IMGS_ext_data);
                    if (ext) {
                        d.m = ext;
                        d.noloop = true;
                    }
                }
                if (d.params.url) d.params.url = d.params.url.join("");
                if (cfg.tls.sieveCacheRes && !d.params.rule.skip_resolve && d.m)
                    Port.send({ cmd: "resolve_cache", url: d.params.url, cache: JSON.stringify(d.m), rule_id: d.params.rule.id });
            }
            if (d.m && !Array.isArray(d.m) && typeof d.m === "object")
                if (d.m[""]) {
                    if (typeof d.m.idx === "number") d.idx = d.m.idx + 1;
                    d.m = d.m[""];
                } else if (typeof d.m.loop === "string") {
                    d.loop = true;
                    d.m = d.m.loop;
                    // BT-01: a {loop} rule is re-entered for the next page
                    // and reads `this.res` (= PVI.res) to keep accumulating,
                    // so the accumulator MUST survive until the chain ends.
                    // Record which rule owns it — only that rule may drop it
                    // (an unrelated rule's exception must not wipe an
                    // in-flight pagination). Stored as the rule ID — a
                    // primitive that survives structured clone — not as the
                    // rule object (see the catch above).
                    // 2026-11-29: the round also belongs to the chain's
                    // element. If the user has moved to another album, this
                    // continuation must die here: re-entering resolve() for
                    // the OLD target would reset the NEW chain's accumulator
                    // (its first page would vanish from the album).
                    if (!PVI.chainOwns(trg)) return;
                    PVI.res_owner = d.params.rule.id;
                }
            if (Array.isArray(d.m))
                if (d.m.length) {
                    if (Array.isArray(d.m[0])) {
                        d.m.forEach(function (el) {
                            if (Array.isArray(el[0]) && el[0].length === 1) el[0] = el[0][0];
                        });
                        if (d.m.length > 1) {
                            // 2026-11-29: the album is keyed by the LINK
                            // that started the chain, not by the page the
                            // last {loop} round fetched. A fetched URL can
                            // be shared (redirects, query-only pagination),
                            // and then two galleries landed in one stack
                            // slot: the later hover replayed the earlier
                            // gallery in full. resolve() stores the chain's
                            // start URL on the element and replays by the
                            // same key, so both places now agree.
                            const albumKey = trg.IMGS_album_src || d.params.url;
                            if (cfg.hz.debugRules) {
                                console.log("[Imagus album]", {
                                    rule: d.params.rule.id,
                                    key: albumKey,
                                    fetched: d.params.url,
                                    replay: !!PVI.stack[albumKey],
                                    items: d.m.length - 1,
                                    first: d.m[1] && d.m[1][0],
                                    el: trg === PVI.TRG ? "current" : "background",
                                });
                            }
                            trg.IMGS_album = albumKey;
                            if (PVI.stack[albumKey]) {
                                d.m = PVI.stack[albumKey];
                                d.m = d.m[d.m[0]];
                            } else {
                                PVI.createCAP();
                                d.idx = Math.max(1, Math.min(d.idx, d.m.length)) || 1;
                                d.m.unshift(d.idx);
                                PVI.stack[albumKey] = d.m;
                                d.m = d.m[d.idx];
                                d.idx += "";
                            }
                        } else d.m = d.m[0];
                    }
                    if (cfg.hz.capText && d.m[0]) {
                        if (d.m[1]) PVI.prepareCaption(trg, d.m[1]);
                        else if (/* cfg.hz.capLinkText && */ trg.IMGS_caption) d.m[1] = trg.IMGS_caption;
                    } else if (d.m[0] && d.m[1]) {
                        PVI.prepareCaption(trg, d.m[1]);
                    }
                    if (d.m[3]) {
                        trg.IMGS_filename = d.m[3];
                    }
                    d.m = d.m[0];
                } else d.m = null;
            else if (typeof d.m !== "object" && typeof d.m !== "string") d.m = false;
            if (d.m) {
                if (
                    !d.noloop &&
                    !trg.IMGS_album &&
                    typeof d.m === "string" &&
                    (d.loop || (rule.loop && rule.loop & (d.params.rule.loop_param === "img" ? 2 : 1)))
                ) {
                    // A nested lookup can run after an async rule's await, when
                    // live PVI.TRG is null or another hover; url functions such
                    // as [Extension] still need markers on the target element.
                    var savedTrg = PVI.TRG;
                    if (trg) PVI.TRG = trg;
                    try {
                        d.m = PVI.find({ href: d.m, IMGS_TRG: trg });
                    } finally {
                        PVI.TRG = savedTrg;
                    }
                    if (d.m === null || d.m === 1) return d.m;
                    else if (d.m === false) {
                        if (!d.return_url && trg === PVI.TRG) PVI.show("R_res");
                        return d.m;
                    }
                }
                if (d.return_url) return d.m;
                if (trg === PVI.TRG)
                    if (trg.IMGS_album) PVI.album(d.idx || "1");
                    else PVI.set(d.m);
                else {
                    if (cfg.hz.preload > 1 || PVI.preloading) PVI._preload(d.m);
                    trg.IMGS_c_resolved = d.m;
                }
            } else if (d.return_url) {
                delete PVI.TRG.IMGS_c_resolved;
                return d.m;
            } else if (trg === PVI.TRG) {
                if (trg.IMGS_fallback_zoom) {
                    PVI.set(trg.IMGS_fallback_zoom);
                    delete trg.IMGS_fallback_zoom;
                    return;
                }
                if (d.m === false) {
                    PVI.m_over({ relatedTarget: trg });
                    trg.IMGS_c = true;
                    if (PVI.downloadAllActive) trg.IMGS_c_resolved = null;
                    else delete trg.IMGS_c_resolved;
                } else PVI.show("R_res");
            } else if (trg) {
                // A background/synthetic answer that found nothing still has to
                // leave a definitive marker: the mass walk and Gallery Save read
                // the element's state and cannot tell "answered: nothing" from
                // "no answer" without it.
                trg.IMGS_c_resolved = null;
            }
        },

        // MASS-DOWNLOAD: the 2nd/3rd arguments belong to the listener itself —
        // `sender` and `sendResponse`, passed by the `downloadAll` branch below.
        // Leaving them out of this signature (as it was until 2026-09-21) makes
        // that branch die with "sendResponse is not defined" before the scan can
        // start. See the branch for the full story.
        onMessage: function (d, sender, sendResponse) {
            if (!d) return;
            if (d.cmd === "resolved") {
                if (d.sieveStale) {
                    // The worker re-cached the sieve (weekly update/options
                    // save) and this page's rule array is older. Adopt the new
                    // array and retry the element once with the new ids; only a
                    // real failure shows the R_res error (F-18).
                    if (Array.isArray(d.sieve)) {
                        cfg.sieve = d.sieve;
                        cfg.sieveRev = d.sieveRev;
                        PVI.convertSieveRegexes();
                        PVI.resetAllNodes();
                        PVI.stack = {};
                    }
                    var staleTrg = PVI.resolving[d.id];
                    delete PVI.resolving[d.id];
                    if (staleTrg) {
                        PVI.TRG = staleTrg;
                        try {
                            var again = PVI.find(staleTrg, PVI.x || 0, PVI.y || 0);
                            if (again === 1 || again === null) return 1;
                            if (again && again !== false) { PVI.load(again); PVI.show(); return 1; }
                        } catch (_) { }
                    }
                    PVI.show("R_res");
                    return 1;
                }
                var trg = PVI.resolving[d.id];
                var resolvedForTheRequest = !!trg;
                trg = trg || PVI.TRG;
                // A 429/503 answer (host rate limit, e.g. rule34's CAPTCHA)
                // carries no result; the mass walk must not retry that page —
                // one refusal would become a burst of repeats.
                if (trg) {
                    if (d.rateLimited) trg.IMGS_rate_limited = true;
                    else delete trg.IMGS_rate_limited;
                }
                var rule = cfg.sieve[d.params.rule.id];
                delete PVI.resolving[d.id];
                if (!trg) return 1;
                if (cfg.hz.debugRules) {
                    // Which element a resolve answer is applied to. `found:false`
                    // means the id was not in PVI.resolving (a second answer for
                    // the same id, or a direct call) and the CURRENT hover took
                    // the result — the shape that puts one gallery's album on
                    // another link.
                    console.log("[Imagus resolved]", {
                        id: d.id,
                        found: resolvedForTheRequest,
                        current: trg === PVI.TRG,
                        rule: d.params.rule.id,
                        m: Array.isArray(d.m) ? "array(" + d.m.length + ")" : typeof d.m,
                        href: String((trg && (trg.href || trg.src)) || "").slice(0, 140),
                    });
                }
                if (!d.return_url) PVI.create();
                var hoverCanceled = function () {
                    return !d.return_url && trg === PVI.TRG && !PVI.downloadAllActive && PVI.state !== 3;
                };
                if (hoverCanceled()) return 1;
                if (!d.cache && (d.m === true || d.params.rule.skip_resolve)) {
                    var reqRes = d.params.rule.req_res;
                    var debug = cfg.hz.debugRules ? "debugger;\n" : "";
                    var compileAsync = function (code) {
                        var AsyncFunction = (async function () {}).constructor;
                        return AsyncFunction("$", debug + code);
                    };
                    var handleRuleError = function (ex) {
                        // BT-01: an exception ends THIS rule's chain, so the
                        // chain-scoped accumulator must not outlive it.
                        if (PVI.res_owner === d.params.rule.id) {
                            PVI.res = undefined;
                            PVI.res_owner = undefined;
                        }
                        if (cfg.hz.debugRules) PVI.showMsg("❌ " + ex.message);
                        console.error(cfg.app?.name + ": [rule " + d.params.rule.id + "] " + ex.message);
                        if (!d.return_url && trg === PVI.TRG && !hoverCanceled()) PVI.show("R_js");
                    };
                    var finishAsyncRule = function (value) {
                        d.m = value;
                        if (PVI.CNT && PVI.CNT.filename && trg) {
                            trg.IMGS_filename = PVI.CNT.filename;
                        }
                        PVI.mdFinishResolved(d, trg, rule, true);
                    };
                    var runAsyncRule = function (fn) {
                        (async function () {
                            try {
                                if (hoverCanceled()) return;
                                PVI.node = trg;
                                PVI.res_chain_trg = trg;
                                var value = await fn.call(mdRuleContext(PVI, trg), d.params);
                                if (hoverCanceled()) return;
                                finishAsyncRule(value);
                            } catch (ex) {
                                handleRuleError(ex);
                            }
                        })();
                    };
                    try {
                        if (rule.res === 1 && typeof reqRes === "string") {
                            if (cfg.hz.debugRules) {
                                console.log("[Imagus res-src]", d.params.rule.id,
                                    reqRes.length,
                                    reqRes.includes("EH-NEXTPAGE") ? "hardened" : "no-marker");
                            }
                            var explicitAsync = /^\/\*IMAGUS_ASYNC\*\//.test(reqRes);
                            var needsAsync = explicitAsync || (cfg.hz.asyncRules && /\bXMLHttpRequest\b[\s\S]+\.open\(.+,.+,/.test(reqRes));
                            if (needsAsync) {
                                (async function () {
                                    var asyncCode;
                                    try {
                                        asyncCode = await transformToAsync(reqRes);
                                    } catch (ex) {
                                        if (cfg.hz.debugRules) PVI.showMsg("❓ " + ex.message);
                                        asyncCode = reqRes;
                                    }
                                    if (hoverCanceled()) return;
                                    try {
                                        rule.res = compileAsync(asyncCode);
                                    } catch (ex) {
                                        handleRuleError(ex);
                                        return;
                                    }
                                    runAsyncRule(rule.res);
                                })();
                                return;
                            }
                            rule.res = Function("$", debug + reqRes);
                        }
                        if (rule.res && rule.res.constructor && rule.res.constructor.name === "AsyncFunction") {
                            runAsyncRule(rule.res);
                            return;
                        }
                        if (!trg) return 1;
                        PVI.node = trg;
                        PVI.res_chain_trg = trg;
                        // A sync rule (e.g. [Extension]) can run after the hover
                        // ended; keep the captured target during this call, then
                        // restore the live value (no persistent Proxy: that rule
                        // stores `this` in its override closures).
                        var savedTrg = PVI.TRG;
                        if (trg) PVI.TRG = trg;
                        try {
                            d.m = rule.res.call(PVI, d.params);
                        } finally {
                            PVI.TRG = savedTrg;
                        }
                        if (PVI.CNT && PVI.CNT.filename && trg) {
                            trg.IMGS_filename = PVI.CNT.filename;
                        }
                    } catch (ex) {
                        handleRuleError(ex);
                        return 1;
                    }
                    return PVI.mdFinishResolved(d, trg, rule, true);
                }
                return PVI.mdFinishResolved(d, trg, rule, false);
            } else if (d.cmd === "ignore_element") {
                let url = PVI.find(PVI.TRG || PVI.contextEvent.target, PVI.contextEvent.clientX, PVI.contextEvent.clientY, true);
                if (!url) {
                    window.alert(_("CANNOT_FIND_URL"));
                    return;
                }
                url = window.prompt(_("ADD_TO_IGNORE_LIST"), `!:${url}`);
                const grant = /(!{1,2}):(.+)/.exec(url);
                if (!grant) return;

                Port.send({
                    cmd: "ignore_url",
                    grantString: url,
                });

                cfg.grantUrls ||= [];
                cfg.grantUrls.push({ op: grant[1], url: grant[2] });
                PVI.resetNode(PVI.contextEvent.target || PVI.TRG);

            } else if (d.cmd === "prefsChanged") {
                if (d.da && typeof d.da === "object" && cfg && cfg.da)
                    cfg.da = Object.assign({}, cfg.da, d.da);
            } else if (d.cmd === "reinit") {
                PVI.reset();
                PVI.resetAllNodes();
                PVI.resetExtension();
                PVI.stack = {};
                Port.send({ cmd: "hello" })

            } else if (d.cmd === "hello") {
                PVI.init(null, true);
                PVI.init(d);

            } else if (d.cmd === "download") {
                download(d);
            } else if (d.cmd === "download_done") {
                // upstream 11.14: the SW answers the single save when its
                // chrome.downloads entry reaches a terminal state. The answer
                // MUST reach this dispatcher: the same channel also carries the
                // fallback trigger msg ({cmd:"download", alterDownload:true}),
                // which is how the page-context retry starts. A sender callback
                // on Port.send would swallow both (2026-11-28 AUD-1).
                PVI.showMsg(_("DOWNLOAD_DONE"));
            } else if (d.cmd === "download_failed") {
                PVI.showMsg(_("DOWNLOAD_FAILED"));

            } else if (d.cmd === "new_frame") {
                sendRuntimeMessage({ cmd: "to_frame", frameId: d.frameId, state: PVI.state, fullZm: PVI.fullZm });

            } else if (d.cmd === "from_frame") {
                PVI.onIframeMessage?.(d);

            } else if (d.cmd === "to_frame") {
                if (!PVI.iFrame) return;
                if (d.reset) {
                    PVI.reset(undefined, undefined, false);
                    return;
                }
                if (d.state !== undefined) PVI.setState(d.state, true);
                if (d.fullZm && PVI.DIV) PVI.fzEnable();
                else if (d.fullZm === false) PVI.fzDisable();
// >>> MASS-DOWNLOAD-MESSAGES
            } else if (d.cmd === 'pauseScanning') {
                PVI.mdPaused = !!d.paused;
                if (PVI.mdPaused) {
                    if (PVI.mdPauseHeldAuto) PVI.mdPauseHeldAuto();
                } else {
                    PVI.processNextInQueue();
                }
                if (PVI.mdSessionPolling) PVI.mdForceStatusTick();
            } else if (d.cmd === 'stopScanning') {
                PVI.mdPaused = false;
                if (PVI.downloadAllActive) {
                    PVI.downloadAllActive = false;
                    PVI.downloadAllQueue = [];
                    PVI.mdAlbumQueue = [];
                    PVI.mdAlbumPhase = false;
                    PVI.ambiguousUrlGroups = [];
                    if (PVI.mdHeldAlbums) {
                        PVI.mdHeldAlbums.forEach(function (id) { delete PVI.stack[id]; });
                        PVI.mdHeldAlbums.clear();
                    }
                    PVI.mdHeldReadySent = false;
                    if (PVI.mdClearHeldPrompt) PVI.mdClearHeldPrompt();
                    if (PVI._cleanupMonkeyPatch) PVI._cleanupMonkeyPatch();
                    // A canceled scan still reports its numbers: the log is the
                    // diagnostic of last resort, and "how far did it get" is the
                    // first question after a cancel.
                    PVI._sendScanDiagnostics('canceled');
                    if (PVI.mdSessionPolling) {
                        // Cancelled during the tail: the poll reports it with the
                        // ledger's numbers (mdRenderSessionStatus) — do not blank
                        // the panel under it after three seconds.
                        PVI.mdForceStatusTick();
                    } else {
                        PVI._updateDownloadAllStatus('Scan canceled by user', {
                            warning: 'You can keep using this page.'
                        });
                        setTimeout(PVI._stopKeepAwake, 3000);
                    }
                } else if (PVI.mdSessionPolling) {
                    // The walk is over but work remains: nothing local to clean,
                    // but the panel must reflect the cancel now.
                    PVI.mdForceStatusTick();
                }
            } else if (d.cmd === 'downloadAll') {
                // Same gate as the hotkey: the popup's button must not be able to
                // cancel a running queue without the owner seeing what it costs.
                // `sender`/`sendResponse` are THIS listener's own 2nd/3rd
                // arguments, so the host's `onMessage: function (d, sender,
                // sendResponse)` has to declare them — otherwise this line dies
                // with "sendResponse is not defined" and the button starts
                // nothing at all (live 2026-09-21: the popup reported "Scan
                // initiated", the page never began, and the worker logged its own
                // false "Failed to send downloadAll to content script" because
                // nobody answered). The channel is held open only while an answer
                // is still to come: mdStartDownloadAll returns true exactly then
                // (it asks the worker about a live session first).
                if (PVI.mdStartDownloadAll(doc, sendResponse, sender)) return true;
            } else if (d.cmd === 'groupAnalysisComplete') {
                if (PVI.handleGroupAnalysisComplete) {
                    PVI.handleGroupAnalysisComplete(d.processedCount || 0);
                }
            } else if (d.cmd === 'resumeGroupAnalysis') {
                // The worker restarted mid-scan and lost the request it was
                // answering, while this page is still waiting for
                // 'groupAnalysisComplete' — nobody would ever send it, and the
                // scan sat at "Analyzing N complex items" for good (live
                // 2026-09-12 19:58: background restart 36 s into the session,
                // 8 of 42 files, nothing in flight). The groups are still in
                // memory here, so send them again — the worker's restored dedup
                // sets make that safe.
                if (!PVI.downloadAllActive) return;
                if (PVI.downloadAllQueue && PVI.downloadAllQueue.length > 0) {
                    // Still walking this page's DOM: there is nothing to re-send
                    // yet, but say so. The worker's answer window is bounded and
                    // silence is read as an orphaned content script — without
                    // this ack a live-but-busy page would be declared dead and
                    // never get its closing 'groupAnalysisComplete'.
                    Port.send({ cmd: 'resumeGroupAnalysisAck' });
                    return;
                }
                if (PVI.ambiguousUrlGroups && PVI.ambiguousUrlGroups.length > 0) {
                    const resumedMessage = `Resumed after a background restart. Analyzing ${PVI.ambiguousUrlGroups.length} complex items...`;
                    PVI._updateDownloadAllStatus(resumedMessage);
                    Port.send({ cmd: 'updateStatus', status: resumedMessage, done: false });
                    Port.send({
                        cmd: 'resolveAndDownloadGroups',
                        groups: PVI.ambiguousUrlGroups,
                        referer: window.location.href
                    });
                } else if (PVI.handleGroupAnalysisComplete) {
                    // Nothing left to resolve on this page: close the scan, so
                    // the worker is not left waiting for a 'done' that can no
                    // longer come from anywhere.
                    PVI.handleGroupAnalysisComplete(0);
                }
            } else if (d.cmd === 'downloadWithReferer') {
                PVI._downloadWithReferer(d);
            } else if (d.cmd === 'revokeObjectUrl') {
                // Chrome referer-retry cleanup: the object URL was created in
                // THIS page's registry — only we can revoke it (the SW cannot).
                try { URL.revokeObjectURL(d.url); } catch (_) {}
            } else if (d.cmd === 'mdFetchPage') {
                // The worker's bare fetch was challenged (see the helper): fetch
                // the same URL here, with this page's cookies, and hand the body
                // back for the SAME rule to parse. Over the user-script port
                // there is no sendResponse argument, so answer by a correlated
                // runtime message instead.
                mdFetchPageFromPage(d).then(function (r) {
                    if (typeof sendResponse === "function") {
                        try { sendResponse(r); } catch (e) { /* the asker is gone */ }
                    } else if (d.reqId != null) {
                        Port.send({ cmd: 'mdFetchPageResult', reqId: d.reqId, result: r });
                    }
                });
                return true;
            }
            // <<< MASS-DOWNLOAD-MESSAGES            }
        },

        resetExtension: function () {
            if (!PVI.EXTENSION) return;
            PVI.EXTENSION = undefined;
            for (const k of Object.keys(PVI)) {
                if (k.endsWith("_original") && typeof PVI[k] === "function") {
                    const originalKey = k.slice(0, -9);
                    if (typeof PVI[originalKey] === "function") {
                        PVI[originalKey] = PVI[k];
                        delete PVI[k];
                    }
                }
            }
        },

        init: function (e, deinit) {
            if (deinit) {
                if (PVI.preloading) PVI.preload(false);
                PVI.reset();
                PVI.setState(0, true);
                if (PVI.ROOT) {
                    doc.documentElement.removeChild(PVI.ROOT);
                    PVI.ROOT = PVI.ROOT_SHADOW = PVI.BOX = PVI.DIV = PVI.LDR = PVI.MSG = PVI.HVR = PVI.CNT = PVI.VID = PVI.VIDEOJS = PVI.IMG = PVI.CAP = PVI.CUR = PVI.TRG =
                        PVI.PREVIEW = PVI.POSTVIEW = PVI.interlacer = null;
                }
                PVI.lastScrollTRG = null;
                PVI.lastEvent = null;
            } else {
                if (PVI.iFrame === undefined) {
                    PVI.iFrame = !!e.isIframe;
                    win.addEventListener("keydown", PVI.key_action, { capture: !PVI.iFrame });
                    win.addEventListener("keyup", PVI.key_action, { capture: !PVI.iFrame });
                }

                if (e !== undefined) {
                    if (!e) {
                        PVI.initOnMouseMoveEnd();
                        return;
                    }
                    cfg = e.prefs;
                    if (cfg && !isDisabled() && cfg.hz.actTrigger === "0") cfg = null;
                    if (e.disabled) {
                        PVI.setState(-1, true);
                    }
                    if (!cfg?.sieve) {
                        // `sieve: undefined` means the worker has not finished
                        // its boot updatePrefs yet; deinit here left the first
                        // page dead until F5 (F-19). Retry hello briefly.
                        if (cfg && cfg.sieve === undefined) {
                            PVI._helloRetries = (PVI._helloRetries || 0) + 1;
                            if (PVI._helloRetries <= 5) {
                                setTimeout(function () {
                                    Port.send({ cmd: "hello" }, PVI.onMessage);
                                }, 250 * PVI._helloRetries);
                                return;
                            }
                        }
                        PVI.init(null, true);
                        return;
                    }
                    PVI._helloRetries = 0;
                    PVI.freeze = !isDisabled();
                    cfg._freezeTriggerEventKey = cfg.hz.actTrigger.toLowerCase() + "Key";
                    PVI.convertSieveRegexes();
                    PVI.loadKeymap();
                    var pageLoaded = function () {
                        doc.removeEventListener("DOMContentLoaded", pageLoaded);
                        if (doc.body) doc.body.IMGS_c = true;
                        if (cfg.hz.preload === 3) PVI.preload();
                        PVI.create();
                    };
                    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", pageLoaded);
                    else pageLoaded();
                } else if (!cfg?.sieve) {
                    PVI.initOnMouseMoveEnd();
                    return;
                }
                viewportDimensions();
                Port.listen(PVI.onMessage);
            }
            e = (deinit ? "remove" : "add") + "EventListener";
            doc[e]("wheel", PVI.onPageScroll, { capture: true, passive: true });
            if (!PVI.iFrame) {
                doc.documentElement[e]("mouseleave", PVI.m_leave, false);
                doc[e]("mouseleave", PVI.m_leave, false);
            }
            doc[e]("visibilitychange", PVI.onVisibilityChange, true);
            win[e]("blur", PVI.onBlur, true);
            win[e]("contextmenu", onContextMenu, true);
            win[e]("mouseover", PVI.m_over, true);
            win[e]("mousedown", onMouseDown, true);
            win[e]("mouseup", releaseFreeze, true);
            win[e]("dragend", releaseFreeze, true);
            if (!PVI.iFrame) win[e]("resize", PVI.onWinResize);
            PVI.initOnMouseMoveEnd(!!PVI.capturedMoveEvent);
            if (!win.MutationObserver) {
                PVI.attrObserver = null;
                return;
            }
            PVI.onAttrChange = null;
            if (PVI.mutObserver) {
                PVI.mutObserver.disconnect();
                PVI.mutObserver = null;
            }
            PVI.observedNodes = null;
            if (PVI._mutRebuild) { clearTimeout(PVI._mutRebuild); PVI._mutRebuild = null; }
            if (deinit) return;

            PVI.mutObserver = new win.MutationObserver(function (muts) {
                var i = muts.length;
                while (i--) {
                    var m = muts[i];
                    var trg = m.target;
                    var attr = m.attributeName;
                    notTRG: if (trg !== PVI.TRG) {
                        if (PVI.TRG) if (trg.contains(PVI.TRG) || PVI.TRG.contains(trg)) break notTRG;
                        PVI.attrObserver(trg, attr === "style", m.oldValue);
                        continue;
                    }
                    if (attr === "title" || attr === "alt") {
                        if (trg[attr] === "") continue;
                    } else if (attr === "style") {
                        var bgImg = trg.style.backgroundImage;
                        if (!bgImg) continue;
                        if (m.oldValue && m.oldValue.indexOf(bgImg) !== -1) continue;
                    }
                    PVI.nodeToReset = trg;
                }
            });
            PVI.mutObserverConf = { attributes: true, attributeOldValue: true, attributeFilter: ["href", "src", "style", "alt", "title"] };
            PVI.observedNodes = new Set();
        },

        capturedMoveEvent: null,
        onInitMouseMove: function (e) {
            if (PVI.capturedMoveEvent) {
                PVI.capturedMoveEvent = e;
                return;
            }
            PVI.capturedMoveEvent = e;
            Port.listen(PVI.onMessage);
            Port.send({ cmd: "hello" }, PVI.onMessage);
        },

        initOnMouseMoveEnd: function (triggerMouseover) {
            window.removeEventListener("mousemove", PVI.onInitMouseMove, true);
            if (cfg && triggerMouseover && (!PVI.x || PVI.state !== null)) PVI.m_over(PVI.capturedMoveEvent);
            delete PVI.onInitMouseMove;
            delete PVI.capturedMoveEvent;
            PVI.initOnMouseMoveEnd = function () {};
        },

// >>> MASS-DOWNLOAD-METHODS
        _mdLogEvent: function (kind, detail) {
            try {
                if (!PVI.mdEventLog) PVI.mdEventLog = [];
                if (PVI.mdEventLog.length >= 60000) return;
                PVI.mdEventLog.push([Date.now(), 'page', String(kind || 'event').slice(0, 48), String(detail == null ? '' : detail).replace(/\s+/g, ' ').slice(0, 160)]);
            } catch (e) { /* diagnostics only */ }
        },
        // --- Scan diagnostics (2026-09-13) ------------------------------------
        // Three content phases are timed (collect: the DOM query; prefilter:
        // visibility + stop-words + srcOnly probe; walk: the serial resolve
        // pass) plus the counters that say where candidates died. `timeouts`
        // counts the elements whose resolve never answered — each of those
        // costs the FULL da.resolutionTimeout, so a run of them IS the "long
        // pause" between two status updates.
        _mdDiagInit: function () {
            PVI.downloadAllDiag = {
                elements: 0, candidates: 0, prefiltered: 0,
                covered: 0, unresolved: 0, timeouts: 0, albums: 0, groups: 0, genericPages: 0,
                albumItems: 0, tAlbumMs: null,
                tCollectMs: null, tPrefilterMs: null, tWalkMs: null,
                startedAt: Date.now(), _t: Date.now(), _walkStart: 0
            };
            return PVI.downloadAllDiag;
        },
        // One clock for the phases: each call returns the ms since the previous
        // stamp and stores it under `key` (null key = just close the segment).
        _mdDiagStamp: function (key) {
            const d = PVI.downloadAllDiag;
            if (!d) return null;
            const now = Date.now();
            const ms = now - d._t;
            d._t = now;
            if (key) d[key] = ms;
            return ms;
        },
        // Ship the numbers ONCE, when the walk ends (either end path) or the
        // scan is canceled. The worker merges them with its own phase stamps
        // and writes the block into the Saved Log.
        _sendScanDiagnostics: function (endPhase) {
            const d = PVI.downloadAllDiag;
            if (!d || d._sent) return;
            d._sent = true;
            // Read the counters the walk already maintains instead of keeping
            // a second copy of them in sync.
            d.covered = PVI.downloadAllCoveredCount || 0;
            d.unresolved = PVI.downloadAllUnresolved || 0;
            // prefiltered was never wired: the block printed `prefiltered=0`
            // while the stats line of the SAME log said `prefiltered=222`
            // (2026-09-13). Read the walk's own counter like the two above.
            d.prefiltered = PVI.downloadAllFiltered || 0;
            d.groups = PVI.ambiguousUrlGroups ? PVI.ambiguousUrlGroups.length : 0;
            d.endPhase = endPhase || 'completed';
            d.totalMs = Date.now() - d.startedAt;
            PVI._mdLogEvent('scan_diag_send', 'end=' + (endPhase || 'completed') + ' events=' + (PVI.mdEventLog ? PVI.mdEventLog.length : 0));
            // Delivery accounting of THIS page (Port.send / mdClassifySendError
            // in common/app.js): how many messages the page sent and how many
            // of them reached nothing at all. Only the page can know this — a
            // restarted worker saw nothing of the page's half of the
            // conversation. Live 2026-09-13 21:09 is why it is here: the log
            // could not tell "the worker was deaf" from "the page stalled".
            d.sendStats = Port.snapshot();
            const payload = {};
            for (const k in d) {
                if (k.charAt(0) === '_' || typeof d[k] === 'function') continue;
                payload[k] = d[k];
            }
            Port.send({ cmd: 'scanDiagnostics', diag: payload, events: PVI.mdEventLog });
        },
        _updateDownloadAllStatus: function (progressText, opts) {
            // A fade armed by the PREVIOUS session must never dim/remove the
            // panel a NEW session just rendered: the timers read the live
            // PVI.downloadAllStatusEl at fire time (reproduced 2026-11-30: the
            // panel flashed for ~4 s at the start of a scan and was removed
            // while the walk and the downloads kept running).
            if (PVI.mdStatusFadeTimers && PVI.mdStatusFadeTimers.length) {
                PVI.mdStatusFadeTimers.forEach(clearTimeout);
                PVI.mdStatusFadeTimers.length = 0;
            }
            if (PVI.downloadAllStatusEl) PVI.downloadAllStatusEl.style.opacity = '';
            if (!PVI.downloadAllStatusEl) {
                PVI.downloadAllStatusEl = doc.createElement('div');
                const style = PVI.downloadAllStatusEl.style;
                style.position = 'fixed';
                style.top = '20px';
                style.left = '50%';
                style.transform = 'translateX(-50%)';
                style.padding = '15px 25px';
                style.backgroundColor = 'rgba(0, 0, 0, 0.85)';
                style.color = 'white';
                style.borderRadius = '8px';
                style.zIndex = '2147483647';
                style.fontSize = '16px';
                style.fontFamily = 'sans-serif';
                style.textAlign = 'center';
                style.minWidth = '400px';
                style.transition = 'opacity 0.5s';
                doc.body.appendChild(PVI.downloadAllStatusEl);
            }
            // The album-volume question is a DECISION, not a counter: it must
            // not look like the ordinary scan banner the owner has been staring
            // at for minutes. Amber card + title + countdown + a green primary.
            const alert = !!(opts && opts.alert);
            PVI.downloadAllStatusEl.style.background = 'rgba(0, 0, 0, 0.85)';
            PVI.downloadAllStatusEl.style.border = alert
                ? '2px solid #ffb74d' : '1px solid rgba(255, 255, 255, 0.12)';
            PVI.downloadAllStatusEl.style.boxShadow = alert
                ? '0 0 0 5px rgba(255, 183, 77, 0.22), 0 12px 32px rgba(0, 0, 0, 0.45)' : 'none';
            PVI.downloadAllStatusEl.style.padding = alert ? '18px 26px' : '15px 25px';
            PVI.downloadAllStatusEl.textContent = '';
            if (opts && opts.title) {
                const title = doc.createElement('div');
                title.style.cssText = 'font-size:20px;font-weight:800;color:#ffcc80;margin-bottom:8px;';
                title.textContent = String(opts.title);
                PVI.downloadAllStatusEl.appendChild(title);
            }
            const warning = doc.createElement('strong');
            // The static sentence is boilerplate; the changing numbers are the
            // point of the panel. It used to inherit the panel's 16px bold and
            // read BIGGER than the 14px status line, so the eye landed on the
            // warning instead of the counters. 13px/600 keeps it legible and
            // secondary.
            warning.style.fontSize = '13px';
            warning.style.fontWeight = '600';
            warning.textContent = (opts && opts.warning != null)
                ? String(opts.warning)
                : 'For long scans switching to another tab may stop the download.';
            const line = doc.createElement('div');
            line.style.fontSize = '16px';
            line.textContent = String(progressText == null ? '' : progressText);
            // Coloured counters (user request via the issue tracker, 2026-09-21):
            // `lineParts` renders the SAME numbers as nodes — one span per counter,
            // painted through _mdStatusColor. The textContent above stays as the
            // plain-text value, so every other caller (a plain string) renders
            // exactly as before and nothing is ever built from HTML here.
            if (opts && Array.isArray(opts.lineParts) && opts.lineParts.length) {
                line.textContent = '';
                opts.lineParts.forEach(function (part, i) {
                    if (i > 0) line.appendChild(doc.createTextNode(' · '));
                    const span = doc.createElement('span');
                    const color = _mdStatusColor(part && part.kind);
                    if (color) span.style.color = color;
                    // #18 (2026-11-28): the counters read at a glance — bigger, bold.
                    span.style.fontSize = '18px';
                    span.style.fontWeight = '700';
                    // The unit rule travels with the number (not HTML — a title
                    // attribute on the node), so the doubt "why so many failed?"
                    // is answered where it appears.
                    if (part && part.title) span.title = String(part.title);
                    span.textContent = String(part && part.text != null ? part.text : '');
                    line.appendChild(span);
                });
            }
            if (warning.textContent) {
                PVI.downloadAllStatusEl.append(warning, doc.createElement('br'), line);
            } else {
                PVI.downloadAllStatusEl.append(line);
            }
            if (opts && opts.countdown) {
                const countdown = doc.createElement('div');
                countdown.style.cssText = 'font-size:15px;font-weight:700;color:#ffe082;margin-top:8px;';
                countdown.textContent = String(opts.countdown);
                PVI.downloadAllStatusEl.appendChild(countdown);
            }
            // Tail-phase extras (2026-09-14). All optional, so every pre-existing
            // call — a plain string — renders exactly as before. `note` is the
            // background-restart banner, `hint` the plain answer to "can I close
            // this tab", `button` the confirmation that stands between a second
            // scan and the running queue (see mdStartDownloadAll).
            if (opts && opts.note) {
                const note = doc.createElement('div');
                note.style.fontSize = '13px';
                note.style.color = '#ffcc80';
                note.style.marginTop = '6px';
                note.textContent = String(opts.note);
                PVI.downloadAllStatusEl.appendChild(note);
            }
            if (opts && opts.hint) {
                const hint = doc.createElement('div');
                hint.style.fontSize = '13px';
                hint.style.marginTop = '4px';
                hint.textContent = String(opts.hint);
                PVI.downloadAllStatusEl.appendChild(hint);
            }
            if (opts && opts.button) {
                const btn = doc.createElement('button');
                btn.type = 'button';
                btn.textContent = String(opts.button.label);
                btn.style.cssText = 'margin-top:10px;padding:6px 12px;font-size:13px;'
                    + 'cursor:pointer;border:1px solid #ccc;border-radius:4px;'
                    + 'background:#fff;color:#111;';
                btn.onclick = function () {
                    try { opts.button.onClick(); } catch (e) { console.error('Mass Download confirm failed:', e); }
                };
                PVI.downloadAllStatusEl.appendChild(btn);
            }
            if (opts && opts.actions && opts.actions.length) {
                const row = doc.createElement('div');
                row.style.cssText = 'margin-top:10px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;';
                opts.actions.forEach(function (action) {
                    const btn = doc.createElement('button');
                    btn.type = 'button';
                    if (action.id) btn.id = String(action.id);
                    btn.textContent = String(action.label);
                    btn.style.cssText = 'padding:6px 12px;font-size:13px;cursor:pointer;border:1px solid #ccc;border-radius:4px;background:#fff;color:#111;';
                    if (action.primary) {
                        btn.style.cssText = 'padding:9px 18px;font-size:14px;font-weight:700;cursor:pointer;border:1px solid #43a047;border-radius:6px;background:#2e7d32;color:#fff;';
                    } else if (action.danger) {
                        btn.style.cssText += 'border-color:#e57373;color:#b71c1c;font-weight:600;';
                    }
                    btn.onclick = function () {
                        try { action.onClick(); } catch (e) { console.error('Mass Download action failed:', e); }
                    };
                    row.appendChild(btn);
                });
                PVI.downloadAllStatusEl.appendChild(row);
            }
            return PVI.downloadAllStatusEl;
        },

        _startKeepAwake: function () {
            if (PVI.downloadAllAudioEl) return;
            PVI.downloadAllAudioEl = doc.createElement('audio');
            PVI.downloadAllAudioEl.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
            PVI.downloadAllAudioEl.loop = true;
            PVI.downloadAllAudioEl.play().catch(e => { });
        },

        _stopKeepAwake: function (finalMessage) {
            if (PVI.downloadAllAudioEl) {
                PVI.downloadAllAudioEl.pause();
                PVI.downloadAllAudioEl.remove();
                PVI.downloadAllAudioEl = null;
            }
            if (PVI.downloadAllStatusEl) {
                const panel = PVI.downloadAllStatusEl;
                panel.textContent = '';
                const done = doc.createElement('strong');
                done.style.color = '#a5d6a7';
                done.textContent = String(finalMessage == null ? '' : finalMessage);
                panel.appendChild(done);
                if (!PVI.mdStatusFadeTimers) PVI.mdStatusFadeTimers = [];
                PVI.mdStatusFadeTimers.push(setTimeout(() => {
                    // Only the panel this session owned: a new scan may have
                    // replaced it, and its status must not be wiped.
                    if (!panel || PVI.downloadAllStatusEl !== panel) return;
                    panel.style.opacity = '0';
                    PVI.mdStatusFadeTimers.push(setTimeout(() => {
                        if (PVI.downloadAllStatusEl !== panel) return;
                        panel.remove();
                        PVI.downloadAllStatusEl = null;
                    }, 500));
                }, 5000));
            }
        },

        // --- After-scan session status (2026-09-14) ------------------------
        // Scan finished, session did not. Stop the audio keep-awake — it existed
        // to keep THIS PAGE unthrottled while it walked its own DOM, and the walk
        // is over — and hand the panel to the poll. Before this the panel faded
        // five seconds after the scan and the rest of the downloads ran with
        // nothing on screen (319.4 s in the live log 2026-09-14 07:35).
        mdEnterTail: function (scanDoneText) {
            // #18-1: no banner write here — the session poller has owned the
            // line since the scan started; scanDoneText is kept for callers.
            if (PVI.downloadAllAudioEl) {
                PVI.downloadAllAudioEl.pause();
                PVI.downloadAllAudioEl.remove();
                PVI.downloadAllAudioEl = null;
            }
            PVI.mdPollSessionStatus(true);
        },

        // One compact request a second (handleGetDownloadStatus with compact:true
        // — counters, never the row list), rendered into the same panel. It
        // survives a background restart by design: the next tick wakes the
        // replacement worker, which recovers the session from its snapshot, so
        // the panel reports the handover instead of freezing on the last number
        // it saw.
        //
        // Cost control (the rule: nothing may grow unbounded): the answer is a
        // handful of counters; identical answers back the interval off 1 s -> 3 s
        // after 30 s, and after 5 identical minutes the poll stops and says so.
        // A hidden tab's own timer throttling adds a second, invisible backoff.
        mdPollSessionStatus: function (reset) {
            if (reset) {
                PVI.mdSessionPollKey = null;
                PVI.mdSessionPollSameSince = 0;
                PVI.mdSessionPollGen = null;
                PVI.mdSessionPollNote = '';
            }
            if (!PVI.mdSessionVisibilityHooked) {
                PVI.mdSessionVisibilityHooked = true;
                // Background tabs throttle timers (down to ~1/minute after five
                // minutes hidden), so the panel can be a minute stale when the
                // owner comes back. One immediate tick on becoming visible makes
                // the first number they see the current one.
                doc.addEventListener('visibilitychange', PVI.mdForceStatusTick);
                // The 5s held-albums auto-confirm is a VISIBLE-prompt timer:
                // hiding the page cancels it; returning restarts it. The worker
                // never releases held albums on a background timer.
                doc.addEventListener('visibilitychange', function () {
                    if (PVI._mdLogEvent) PVI._mdLogEvent('visibility', doc.visibilityState);
                    if (doc.visibilityState !== 'hidden') return;
                    // Hidden page: the countdown is cancelled for good. The
                    // prompt remains paused until Resume/Cancel is pressed.
                    if (PVI.mdHeldPromptKey) PVI.mdHeldAutoCanceled = true;
                    if (PVI.mdHeldTimer) {
                        clearTimeout(PVI.mdHeldTimer);
                        PVI.mdHeldTimer = null;
                    }
                    PVI.mdHeldDeadline = 0;
                    PVI.mdSyncHeldDeadline();
                    PVI.mdUpdateHeldButton();
                });
            }
            if (PVI.mdSessionPolling) return;
            PVI.mdSessionPolling = true;
            PVI.mdSessionTick();
        },

        // Poll now instead of waiting for the scheduled tick (visibility change,
        // or a cancel the poll should report with real numbers).
        mdForceStatusTick: function () {
            if (!PVI.mdSessionPolling) return;
            if (doc.hidden) return;
            if (PVI.mdSessionPollTimer) {
                clearTimeout(PVI.mdSessionPollTimer);
                PVI.mdSessionPollTimer = null;
            }
            PVI.mdSessionTick();
        },

        mdStopSessionPoll: function () {
            PVI.mdSessionPolling = false;
            if (PVI.mdSessionPollTimer) {
                clearTimeout(PVI.mdSessionPollTimer);
                PVI.mdSessionPollTimer = null;
            }
        },

        mdSessionTick: function () {
            PVI.mdSessionPollTimer = null;
            if (!PVI.mdSessionPolling) return;
            let intervalMs = MD_STATUS_POLL_MS;
            const pendingRequest = Port.send({ cmd: 'getDownloadStatus', compact: true }, function (resp) {
                if (!PVI.mdSessionPolling) return;
                // No response (worker restarting, tab closing): the next tick is
                // the retry — a failed tick is not an error state, and Port
                // already reads runtime.lastError so it stays out of the console.
                if (resp && resp.phase) {
                    const key = _mdStatusKey(resp.phase, resp.outcomes, resp.pending, resp.walkStatus);
                    if (!PVI.mdSessionPollSameSince || key !== PVI.mdSessionPollKey) {
                        PVI.mdSessionPollKey = key;
                        PVI.mdSessionPollSameSince = Date.now();
                    }
                    const unchangedFor = Date.now() - PVI.mdSessionPollSameSince;
                    PVI.mdRenderSessionStatus(resp);
                    if (PVI.mdSessionPolling) {
                        if (unchangedFor >= MD_STATUS_GIVE_UP_MS) {
                            PVI.mdStopSessionPoll();
                            PVI._updateDownloadAllStatus(
                                'Nothing has changed for 5 minutes — stopped watching.',
                                { warning: 'Downloads continue in the background.' }
                            );
                            return;
                        }
                        if (unchangedFor >= MD_STATUS_BACKOFF_AFTER_MS) intervalMs = MD_STATUS_POLL_SLOW_MS;
                    }
                }
                if (PVI.mdSessionPolling) PVI.mdSessionPollTimer = setTimeout(PVI.mdSessionTick, intervalMs);
            });
            if (pendingRequest && typeof pendingRequest.catch === 'function') pendingRequest.catch(() => {});
        },

        mdConfirmCancel: function (pending) {
            // Pause first: the confirmation must never let the queue run on.
            Port.send({ cmd: 'setPaused', paused: true });
            PVI.mdPaused = true;
            const n = function (v) { return Number(v) || 0; };
            const queued = n(pending && pending.queued);
            const downloading = n(pending && pending.downloading);
            const retries = n(pending && pending.retries);
            const total = queued + n(pending && pending.filtering) + downloading + retries;
            if (!total) { Port.send({ cmd: 'stopScanning' }); return; }
            const old = doc.getElementById('imagus-md-cancel');
            if (old) old.remove();
            const overlay = doc.createElement('div');
            overlay.id = 'imagus-md-cancel';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;';
            const box = doc.createElement('div');
            box.style.cssText = 'max-width:480px;background:#fff;color:#111;border-radius:8px;padding:16px 18px;font:14px/1.45 sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.35);';
            const title = doc.createElement('div');
            title.style.cssText = 'font-size:16px;font-weight:700;margin-bottom:8px;';
            title.textContent = 'Stop downloading?';
            const body = doc.createElement('div');
            body.textContent = 'Paused. ' + queued + ' queued, ' + downloading + ' downloading'
                + (retries ? ', ' + retries + ' retry' : '')
                + '. Current downloads will be cancelled and the queue cleared. Files already downloaded stay.';
            const row = doc.createElement('div');
            row.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;margin-top:14px;';
            const stop = doc.createElement('button');
            stop.type = 'button';
            stop.textContent = 'Stop';
            stop.style.cssText = 'padding:6px 12px;border-radius:4px;border:1px solid #e57373;background:#fff;color:#b71c1c;cursor:pointer;';
            stop.onclick = function () { overlay.remove(); Port.send({ cmd: 'stopScanning' }); };
            const stay = doc.createElement('button');
            stay.type = 'button';
            stay.textContent = 'Stay paused';
            stay.style.cssText = 'padding:6px 12px;border-radius:4px;border:1px solid #ccc;background:#fff;color:#111;cursor:pointer;';
            stay.onclick = function () { overlay.remove(); };
            row.append(stop, stay);
            box.append(title, body, row);
            overlay.appendChild(box);
            doc.body.appendChild(overlay);
        },

        mdClearHeldPrompt: function () {
            if (PVI.mdHeldTimer) {
                clearTimeout(PVI.mdHeldTimer);
                PVI.mdHeldTimer = null;
            }
            if (PVI.mdHeldTick) {
                clearInterval(PVI.mdHeldTick);
                PVI.mdHeldTick = null;
            }
            PVI.mdHeldPromptKey = null;
            PVI.mdHeldDeadline = 0;
            PVI.mdHeldAutoCanceled = false;
            PVI.mdHeldReleased = false;
            if (PVI.mdHeldDeadlineSent) {
                PVI.mdHeldDeadlineSent = 0;
                Port.send({ cmd: 'heldDeadline', deadline: 0 });
            }
        },

        mdSyncHeldDeadline: function () {
            const d = PVI.mdHeldDeadline || 0;
            if (PVI.mdHeldDeadlineSent === d) return;
            PVI.mdHeldDeadlineSent = d;
            Port.send({ cmd: 'heldDeadline', deadline: d });
        },

        mdHeldResumeLabel: function () {
            if (!PVI.mdHeldDeadline || PVI.mdHeldAutoCanceled || PVI.mdHeldReleased) return 'Resume';
            const left = Math.max(0, Math.ceil((PVI.mdHeldDeadline - Date.now()) / 1000));
            return left > 0 ? 'Resume (' + left + ')' : 'Resume';
        },

        mdUpdateHeldButton: function () {
            const btn = doc.getElementById('imagus-md-held-resume');
            if (btn) btn.textContent = PVI.mdHeldResumeLabel();
        },

        mdStartHeldTick: function () {
            if (PVI.mdHeldTick) clearInterval(PVI.mdHeldTick);
            PVI.mdHeldTick = setInterval(function () {
                if (!PVI.mdHeldPromptKey) {
                    clearInterval(PVI.mdHeldTick);
                    PVI.mdHeldTick = null;
                    return;
                }
                PVI.mdUpdateHeldButton();
            }, 250);
        },

        mdPauseHeldAuto: function () {
            // A running countdown means the user has already seen the volume.
            // Pause/hide cancels the automatic decision for this prompt; it is
            // never restarted.
            if (PVI.mdHeldDeadline) PVI.mdHeldAutoCanceled = true;
            if (PVI.mdHeldTimer) {
                clearTimeout(PVI.mdHeldTimer);
                PVI.mdHeldTimer = null;
            }
            PVI.mdHeldDeadline = 0;
            PVI.mdSyncHeldDeadline();
            PVI.mdUpdateHeldButton();
        },

        mdStartHeldTimer: function (key) {
            if (PVI.mdHeldTimer) clearTimeout(PVI.mdHeldTimer);
            PVI.mdHeldTimer = null;
            // Auto-continue only while the prompt is visible, the scan is not
            // paused, and this prompt has not been cancelled/released.
            if (doc.visibilityState !== 'visible' || PVI.mdPaused
                || PVI.mdHeldAutoCanceled || PVI.mdHeldReleased) return;
            if (!PVI.mdHeldDeadline) PVI.mdHeldDeadline = Date.now() + MD_HELD_CONFIRM_MS;
            PVI.mdSyncHeldDeadline();
            const wait = Math.max(0, PVI.mdHeldDeadline - Date.now());
            PVI.mdHeldTimer = setTimeout(function () {
                PVI.mdHeldTimer = null;
                if (PVI.mdHeldPromptKey !== key) return;
                if (PVI.mdPaused || PVI.mdHeldAutoCanceled || PVI.mdHeldReleased) return;
                PVI.mdHeldReleased = true;
                PVI.mdHeldPromptKey = null;
                PVI.mdHeldDeadline = 0;
                PVI.mdSyncHeldDeadline();
                if (PVI.mdHeldTick) { clearInterval(PVI.mdHeldTick); PVI.mdHeldTick = null; }
                Port.send({ cmd: 'releaseHeldAlbums' });
            }, wait);
        },

        mdRenderHeldPrompt: function (held) {
            const key = held.albums + ':' + held.images;
            PVI.mdHeldPromptKey = key;

            // Hidden page: the countdown is cancelled permanently. The prompt
            // stays paused until the user presses Resume or Cancel; returning
            // to the page must not restart it.
            if (doc.visibilityState !== 'visible' && held.ready) {
                PVI.mdHeldAutoCanceled = true;
                if (PVI.mdHeldTimer) { clearTimeout(PVI.mdHeldTimer); PVI.mdHeldTimer = null; }
                PVI.mdHeldDeadline = 0;
            }

            const autoOff = PVI.mdPaused || PVI.mdHeldAutoCanceled || PVI.mdHeldReleased;
            if (autoOff) {
                if (PVI.mdHeldTimer) { clearTimeout(PVI.mdHeldTimer); PVI.mdHeldTimer = null; }
                PVI.mdHeldDeadline = 0;
            } else if (!PVI.mdHeldDeadline) {
                PVI.mdHeldDeadline = Date.now() + MD_HELD_CONFIRM_MS;
            }
            PVI.mdSyncHeldDeadline();

            const nImages = Number(held.images) || 0;
            const nAlbums = Number(held.albums) || 0;
            const imagesText = nImages.toLocaleString();
            const filesLabel = imagesText + (nImages === 1 ? ' file' : ' files');
            const albumsLabel = nAlbums + (nAlbums === 1 ? ' album' : ' albums');
            PVI._updateDownloadAllStatus(
                'You\'re about to download ' + filesLabel + ' from ' + albumsLabel + '.',
                {
                    alert: true,
                    title: 'Albums found',
                    warning: '',
                    actions: [
                        {
                            label: PVI.mdHeldResumeLabel(), primary: true,
                            id: 'imagus-md-held-resume',
                            onClick: function () {
                                PVI.mdHeldReleased = true;
                                if (PVI.mdHeldTimer) { clearTimeout(PVI.mdHeldTimer); PVI.mdHeldTimer = null; }
                                if (PVI.mdHeldTick) { clearInterval(PVI.mdHeldTick); PVI.mdHeldTick = null; }
                                PVI.mdHeldDeadline = 0;
                                PVI.mdSyncHeldDeadline();
                                Port.send({ cmd: 'releaseHeldAlbums' });
                            }
                        },
                        {
                            label: 'Cancel', danger: true,
                            id: 'imagus-md-held-cancel',
                            onClick: function () {
                                PVI.mdHeldReleased = true;
                                if (PVI.mdHeldTimer) { clearTimeout(PVI.mdHeldTimer); PVI.mdHeldTimer = null; }
                                if (PVI.mdHeldTick) { clearInterval(PVI.mdHeldTick); PVI.mdHeldTick = null; }
                                PVI.mdHeldDeadline = 0;
                                PVI.mdSyncHeldDeadline();
                                Port.send({ cmd: 'discardHeldAlbums' });
                            }
                        }
                    ]
                });
            PVI.mdStartHeldTick();
            if (!autoOff && PVI.mdHeldDeadline && !PVI.mdHeldTimer) PVI.mdStartHeldTimer(key);
            PVI.mdUpdateHeldButton();
        },

        mdRenderSessionStatus: function (resp) {
            const phase = resp.phase;
            if (typeof resp.paused === 'boolean') {
                PVI.mdPaused = resp.paused;
                if (PVI.mdPaused && PVI.mdPauseHeldAuto) PVI.mdPauseHeldAuto();
            }
            const held = resp.held;
            if (held && held.images > 0 && held.ready) {
                PVI.mdRenderHeldPrompt(held);
                return;
            }
            if (!held || !held.images) PVI.mdClearHeldPrompt();
            // Terminal: real numbers, then the panel leaves exactly as it used to
            // (green line, faded out) — but the numbers are now the ledger's.
            if (phase === 'done' || phase === 'canceled') {
                // A stale terminal answer can arrive while a NEW walk is already
                // running in this page (the previous session's cancel/ending).
                // Stopping the poll here left the whole new scan with no panel
                // and no status line (reproduced 2026-11-30). Keep watching; the
                // walk's own end calls mdEnterTail and re-polls.
                if (PVI.downloadAllActive) return;
                const text = _mdSummaryText(resp.summary);
                // A question about a session that has just ended is moot.
                PVI.mdSessionConfirmShown = false;
                PVI.mdStopSessionPoll();
                PVI._stopKeepAwake((phase === 'canceled' ? 'Stopped. ' : 'Finished. ') + text);
                return;
            }
            // 'none' is also what a JUST-SPAWNED worker answers for the first few
            // hundred milliseconds — mdRestoreSession runs on a 400 ms timer in
            // service-core.js, so the session is picked up right after. Reading
            // that as "the session is gone" would be a lie the poll then acted on,
            // so it prints a waiting line and keeps watching; a session that really
            // is gone ends through the normal backoff/give-up path instead.
            if (phase !== 'tail' && phase !== 'scan') {
                PVI._updateDownloadAllStatus('Waiting for the background worker…', {
                    warning: 'Downloads are running in the background.',
                    note: PVI.mdSessionPollNote
                });
                return;
            }
            // A pending question owns the panel (see mdStartDownloadAll).
            if (PVI.mdSessionConfirmShown) return;
            // A DIFFERENT generation answered: the work changed hands, it did not
            // stop. Shown once and kept for the rest of the run — a restart is a
            // fact the owner is entitled to see, not a transient blip.
            const gen = resp.worker && resp.worker.gen != null ? resp.worker.gen : null;
            const rec = resp.worker ? resp.worker.recovered : null;
            if (PVI.mdSessionPollGen == null) {
                // First answer: a `recovered` record here means the restart
                // happened during the WALK, before this panel started watching —
                // the owner is still entitled to see it.
                if (rec) PVI.mdSessionPollNote = _mdRestartNoteText(rec);
            } else if (gen != null && gen !== PVI.mdSessionPollGen) {
                // A different generation answered: the work changed hands, it did
                // not stop. Kept for the rest of the run — a restart is a fact,
                // not a transient blip.
                PVI.mdSessionPollNote = _mdRestartNoteText(rec);
            }
            if (gen != null) PVI.mdSessionPollGen = gen;

            const safe = _mdTabSafeToClose(resp.pending, resp.phase);
            const current = resp.current ? String(resp.current) : '';
            // #18-1: during the scan the line leads with the walk's own
            // position text (walkStatus); in the tail it is counters first.
            const walk = resp.phase === 'scan' && resp.walkStatus ? String(resp.walkStatus) : '';
            const lineParts = (walk ? [{ text: walk }] : []).concat(_mdTailCounterParts(resp.outcomes, resp.pending));
            // The file being fetched right now is not an outcome — it stays white.
            if (current) lineParts.push({ text: 'now: ' + current, kind: '' });
            const line = (walk ? walk + ' · ' : '') + _mdTailCounters(resp.outcomes, resp.pending) + (current ? ' · now: ' + current : '');
            PVI._updateDownloadAllStatus(line, {
                lineParts: lineParts,
                warning: safe
                    ? 'Now this tab can be closed.'
                    : 'Do not close this tab yet!',
                note: resp.paused ? 'Paused — new downloads will not start until you resume.' : PVI.mdSessionPollNote,
                actions: [
                    { label: resp.paused ? 'Resume' : 'Pause', onClick: function () { Port.send({ cmd: 'setPaused', paused: !resp.paused }); } },
                    { label: 'Cancel', danger: true, onClick: function () { PVI.mdConfirmCancel(resp.pending || {}); } }
                ]
            });
        },

        // A second scan while one is still running used to start silently:
        // handleOpenDownloadProgress -> resetMassDownloadSession() drops every
        // non-terminal row and aborts what is in flight, so the running queue
        // disappeared with no word to the owner. The start now asks first and
        // says what would be lost. Files already downloaded are never touched.
        mdStartDownloadAll: function (downloadDoc, sendResponse, sender) {
            const targetDoc = downloadDoc || doc;
            // The walk itself already refuses a second run (downloadAll's own
            // guard); this is about the TAIL, where the page is idle but the
            // worker is not.
            if (PVI.downloadAllActive || PVI.mdSessionConfirmBusy) {
                if (sendResponse) sendResponse({ status: 'already running' });
                return false;
            }
            PVI.mdSessionConfirmBusy = true;
            // The probe below is a round trip, so the flag must not outlive it.
            // It used to be cleared ONLY inside the answer callback: one lost
            // answer kept it true for the rest of the page's life and every
            // later Ctrl+Q / popup click exited at the guard above in silence —
            // no scan could be started again until the page was reloaded. The
            // watchdog and every failure path clear it through one function, and
            // the popup is answered instead of left waiting.
            let confirmTimer = setTimeout(function () {
                confirmTimer = null;
                if (!PVI.mdSessionConfirmBusy) return;
                PVI.mdSessionConfirmBusy = false;
                if (sendResponse) sendResponse({ status: 'no-answer' });
                console.warn(cfg.app?.name + ': no answer to getDownloadStatus — the scan can be started again.');
            }, 8000);
            const clearConfirm = function () {
                if (confirmTimer) {
                    clearTimeout(confirmTimer);
                    confirmTimer = null;
                }
                PVI.mdSessionConfirmBusy = false;
            };
            const pendingRequest = Port.send({ cmd: 'getDownloadStatus', compact: true }, function (resp) {
                clearConfirm();
                const phase = resp && resp.phase;
                if (phase !== 'tail' && phase !== 'scan') {
                    PVI.downloadAll(targetDoc, sendResponse, sender);
                    return;
                }
                const pending = (resp && resp.pending) || {};
                const busy = _mdCount(pending.queued) + _mdCount(pending.filtering)
                    + _mdCount(pending.downloading) + _mdCount(pending.retries);
                const done = _mdCount(resp.outcomes && resp.outcomes.completed);
                if (sendResponse) sendResponse({ status: 'confirm' });
                PVI.mdSessionConfirmShown = true;
                PVI._updateDownloadAllStatus(
                    'Session still running: ' + done + ' downloaded, ' + busy + ' item(s) left.',
                    {
                        warning: 'Start a new scan anyway?',
                        hint: 'Starting over cancels those ' + busy + ' item(s). Files already downloaded are kept.',
                        button: {
                            label: 'Start over (cancel the rest)',
                            onClick: function () {
                                PVI.mdSessionConfirmShown = false;
                                PVI.mdStopSessionPoll();
                                PVI.mdSessionPollNote = '';
                                PVI.downloadAll(targetDoc, null, sender);
                            }
                        }
                    });
            });
            // A dead extension context rejects instead of answering, and the
            // callback above then never runs: without this the flag would stay
            // set forever, which is the same silent lock-out.
            if (pendingRequest && typeof pendingRequest.catch === 'function') {
                pendingRequest.catch(function () { clearConfirm(); });
            }
            // The answer arrives from the callback above, after this returns:
            // tell the caller (onMessage) to keep the response channel open.
            return true;
        },

        filterQueueAsynchronously: function (elementsToFilter) {
            const chunkSize = 100;
            let index = 0;
            const filteredElements = [];
            const keywords = (cfg.da && cfg.da.excludedKeywords) ? cfg.da.excludedKeywords.split(',').map(w => w.trim()).filter(w => w) : [];

            // Cheap engine-assisted pre-filter (D): PVI.find(..., srcOnly=true)
            // answers "would this element resolve at all" (sieve link/img match
            // or a raw image src/bg) WITHOUT scheduling a resolution — it
            // returns at the rule-match point, before PVI.resolve/isUrlIgnored
            // run. A dead element (button/[onclick] noise on broad scans) then
            // costs one DOM walk here instead of a full reset+find+debounce
            // round in processNextInQueue. Keep/skip parity with the full flow
            // is exact: same walk, same match; ignore-listed elements simply
            // reach the full flow (as today) and are dropped there.
            const _hasResolveCandidate = function (el) {
                try {
                    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
                    return !!PVI.find(el, rect.left + rect.width / 2, rect.top + rect.height / 2, true);
                } catch (_) {
                    return true; // fail open — the full pipeline decides
                }
            };

            const processChunk = () => {
                if (!PVI.downloadAllActive) {
                    PVI._stopKeepAwake('Scanning canceled.');
                    return;
                }
                const chunkStarted = Date.now();

                let chunkEnd = Math.min(index + chunkSize, elementsToFilter.length);

                for (let i = index; i < chunkEnd; i++) {
                    const el = elementsToFilter[i];
                    if (_isElementVisible(el) && !_hasStopWords(el, keywords) && _hasResolveCandidate(el)) {
                        filteredElements.push(el);
                    } else {
                        PVI.downloadAllFiltered++;
                    }
                }

                index += chunkSize;
                PVI._mdLogEvent('prefilter_chunk', 'done=' + Math.min(index, elementsToFilter.length) + '/' + elementsToFilter.length + ' kept=' + filteredElements.length + ' ms=' + (Date.now() - chunkStarted));

                // #18-1b (2026-11-29): the candidate count is gone. It was the
                // same misleading number the reporter called out ("Found 224
                // items" reads as "the page has 224 images"); the position in
                // the element list is the honest progress.
                const progressText = `Filtering ${index > elementsToFilter.length ? elementsToFilter.length : index}/${elementsToFilter.length}…`;
                PVI._updateDownloadAllStatus(progressText);

                if (index < elementsToFilter.length) {
                    setTimeout(processChunk, 50);
                } else {
                    PVI.downloadAllQueue = filteredElements;
                    PVI.downloadAllTotal = filteredElements.length;
                    // The visible anchors are about to be resolved by the walk
                    // itself; an album answer naming the same page urls (on
                    // e-hentai the thumbnails ARE the album's /s/ pages) must
                    // not resolve them a second time.
                    PVI.mdQueuedHrefs = new Set();
                    filteredElements.forEach(function (qe) {
                        var qh = qe && typeof qe.href === 'string' ? qe.href : '';
                        if (qh) PVI.mdQueuedHrefs.add(_normalizeUrlKey(qh));
                    });
                    PVI.downloadAllFound = 0;
                    if (PVI.downloadAllDiag) {
                        PVI.downloadAllDiag.candidates = filteredElements.length;
                        // closes the prefilter segment: collect -> prefilter -> walk
                        PVI._mdDiagStamp('tPrefilterMs');
                        PVI._mdLogEvent('prefilter_done', 'kept=' + filteredElements.length + '/' + elementsToFilter.length + ' ms=' + PVI.downloadAllDiag.tPrefilterMs);
                        PVI._mdLogEvent('walk_start', 'queue=' + filteredElements.length);
                        PVI.downloadAllDiag._walkStart = Date.now();
                    }

                    Port.send({ cmd: 'updateFilterStats', found: elementsToFilter.length, filtered: PVI.downloadAllFiltered });

                    // #18-1: the static filter text is gone from the banner —
                    // the poller owns the line, and the walk starting below
                    // publishes 'Scanning 0/N…' through updateStatus within a
                    // second.
                    PVI.processNextInQueue();
                }
            };

            PVI._mdLogEvent('prefilter_start', 'elements=' + elementsToFilter.length);
            processChunk();
        },

        downloadAll: function (doc, sendResponse, sender) {
            if (PVI.downloadAllActive) {
                if (sendResponse) sendResponse({ status: 'already running' });
                return;
            }
            PVI.downloadAllActive = true;
            PVI.mdPaused = false;
            PVI.mdEventLog = [];
            PVI._mdLogEvent('start', 'href=' + location.href);
            PVI.mdHeldAlbums = new Set();
            PVI.mdHeldReadySent = false;
            if (PVI.mdClearHeldPrompt) PVI.mdClearHeldPrompt();
            // Acknowledge the popup/worker BEFORE the walk: the walk is long,
            // and a worker that waits for its response cannot tell delivery from
            // a closed channel. The final 'done' reply is no longer needed.
            if (sendResponse) {
                sendResponse({ status: 'initiated' });
                sendResponse = null;
            }
            // #18-1: the session poller is the ONLY banner writer now (the
            // walk no longer writes the line itself), so instead of stopping
            // it we RESTART it here — the panel is owned by the poller from
            // the first second of the scan to the terminal state.
            PVI.mdPollSessionStatus(true);
            PVI.mdSessionConfirmShown = false;
            PVI.mdSessionPollNote = '';
            PVI._mdDiagInit();

            const allElements = Array.from(doc.querySelectorAll('a[href], img, video, [onclick], button, [role="button"]'));
            PVI.downloadAllDiag.elements = allElements.length;
            PVI._mdDiagStamp('tCollectMs');
            PVI._mdLogEvent('collect', 'elements=' + allElements.length + ' ms=' + PVI.downloadAllDiag.tCollectMs);

            PVI.downloadAllTotal = allElements.length;
            PVI.downloadAllFound = 0;
            PVI.downloadAllFiltered = 0;
            PVI.downloadAllCoveredCount = 0;
            PVI.downloadAllUnresolved = 0;
            PVI.downloadAllUniqueUrls.clear();
            PVI.downloadAllCoveredElements.clear();
            PVI._genericScanUsed = 0;
            PVI.mdAlbumQueued = new Set();
            PVI.mdAlbumMode = (cfg.da && cfg.da.albumMode) || 'current';
            PVI.mdAlbumQueue = [];
            PVI.mdAlbumTotal = 0;
            PVI.mdAlbumPhase = false;
            PVI.ambiguousUrlGroups = [];
            PVI.downloadAllSendResponse = sendResponse || null;
            PVI.mdPageRetried = new WeakSet();

            PVI._updateDownloadAllStatus('Filtering page elements…');
            PVI._startKeepAwake();

            // Audit N-23: the `tab` payload was never read by the SW (it
            // derives the initiator from the runtime sender) — dropped.
            Port.send({ cmd: 'openDownloadProgress' });

            PVI.filterQueueAsynchronously(allElements);
        },

        processNextInQueue: function () {
            if (PVI.mdPaused) return;
            PVI.reset(true);
            if (!PVI.downloadAllActive) {
                PVI._stopKeepAwake('Scanning canceled.');
                return;
            }

            if (PVI.downloadAllQueue.length === 0) {
                if (!PVI.mdAlbumPhase && PVI.mdAlbumQueue && PVI.mdAlbumQueue.length) {
                    // The user chose to expand albums; the visible walk is over.
                    // Album pages resolve as their OWN phase: the banner names
                    // the long part, and the tab stays in 'scan' (not safe to
                    // close) until it ends.
                    PVI.mdAlbumPhase = true;
                    PVI.downloadAllQueue = PVI.mdAlbumQueue;
                    PVI._mdLogEvent('album_phase_start', 'items=' + PVI.mdAlbumTotal);
                    PVI.mdAlbumQueue = [];
                    PVI.mdAlbumTotal = PVI.downloadAllQueue.length;
                    if (PVI.downloadAllDiag) {
                        if (PVI.downloadAllDiag.tWalkMs == null)
                            PVI.downloadAllDiag.tWalkMs = Date.now() - PVI.downloadAllDiag._walkStart;
                        PVI.downloadAllDiag.albumItems = PVI.mdAlbumTotal;
                        PVI.downloadAllDiag._albumStart = Date.now();
                    }
                    Port.send({ cmd: 'updateStatus', status: `Scan complete. Visible items queued. Expanding albums 0/${PVI.mdAlbumTotal}…`, done: false });
                    PVI.processNextInQueue();
                    return;
                }
                if (PVI.mdAlbumPhase) {
                    PVI.mdAlbumPhase = false;
                    PVI._mdLogEvent('album_phase_end', 'ms=' + (PVI.downloadAllDiag && PVI.downloadAllDiag.tAlbumMs));
                    if (PVI.downloadAllDiag) {
                        PVI.downloadAllDiag.tAlbumMs = Date.now() - (PVI.downloadAllDiag._albumStart || Date.now());
                        delete PVI.downloadAllDiag._albumStart;
                    }
                }
                // The album phase (including lazy album pages) is over: the
                // held set is stable. The worker decides prompt/auto-release.
                if (PVI.mdHeldAlbums && PVI.mdHeldAlbums.size && !PVI.mdHeldReadySent) {
                    PVI.mdHeldReadySent = true;
                    Port.send({ cmd: 'heldReady' });
                }
                // The mass scan's album lists are no longer needed: the held
                // items are in the worker. Do not keep 10k album arrays on the
                // page; hover re-fetches if the user asks again.
                if (PVI.mdHeldAlbums) {
                    PVI.mdHeldAlbums.forEach(function (id) { delete PVI.stack[id]; });
                    PVI.mdHeldAlbums.clear();
                }
                if (PVI.ambiguousUrlGroups.length > 0) {
                    const statusMessage = `Scan complete. Found ${PVI.downloadAllFound} direct items. Analyzing ${PVI.ambiguousUrlGroups.length} complex items...`;
                    PVI._updateDownloadAllStatus(statusMessage);
                    Port.send({ cmd: 'updateStatus', status: statusMessage, done: false });

                    // The WALK ends here — the groups become the worker's job
                    // from this line on, and the worker's analysis can take
                    // minutes. Stamp it now, not when the analysis reports back:
                    // `walk=` is read as this page's walk (it is what the walk
                    // costs the owner), and the analysis has its own phase stamp
                    // on the worker side. Until 2026-09-21 the stamp sat in
                    // handleGroupAnalysisComplete, so `walk=` carried the
                    // analysis wait inside it.
                    if (PVI.downloadAllDiag) {
                        if (PVI.downloadAllDiag.tWalkMs == null)
                            PVI.downloadAllDiag.tWalkMs = Date.now() - PVI.downloadAllDiag._walkStart;
                    }

                    PVI._mdLogEvent('groups_send', 'groups=' + PVI.ambiguousUrlGroups.length);
                    Port.send({
                        cmd: 'resolveAndDownloadGroups',
                        groups: PVI.ambiguousUrlGroups,
                        referer: window.location.href
                    });
                } else {
                    // Diagnostics: at Found=0 the bare "Finished" line left
                    // no way to tell WHERE the items died (pre-filter?
                    // covered? no rule match at all?). The summary counts
                    // every stage so an empty scan is analyzable from the
                    // progress tab alone.
                    // The session poller replaces this within a second with
                    // the live ledger, so no counts here on purpose (issue
                    // #17: "Found N files" read as the final say).
                    const finalMessage = 'Scan complete. Downloads continue.';
                    PVI._updateDownloadAllStatus(finalMessage);
                    Port.send({ cmd: 'updateStatus', status: `Finished. Found ${PVI.downloadAllFound} items. (scanned ${PVI.downloadAllTotal}, prefiltered ${PVI.downloadAllFiltered}, covered ${PVI.downloadAllCoveredCount}, unresolved ${PVI.downloadAllUnresolved})`, done: true, sendStats: Port.snapshot() });
                    if (PVI.downloadAllDiag) {
                        if (PVI.downloadAllDiag.tWalkMs == null)
                            PVI.downloadAllDiag.tWalkMs = Date.now() - PVI.downloadAllDiag._walkStart;
                        PVI._mdLogEvent('walk_done', 'found=' + PVI.downloadAllFound + ' total=' + PVI.downloadAllTotal + ' filtered=' + PVI.downloadAllFiltered + ' unresolved=' + PVI.downloadAllUnresolved);
                        PVI._sendScanDiagnostics('no-groups');
                    }
                    PVI.downloadAllActive = false;
                    // Not the end of the session — only the end of the WALK. The
                    // panel hands over to the tail poll (mdEnterTail).
                    PVI.mdEnterTail(finalMessage);
                    if (PVI.downloadAllSendResponse) PVI.downloadAllSendResponse({ status: 'done' });
                }
                return;
            }

            const el = PVI.downloadAllQueue.shift();
            if (!el) {
                if (PVI.downloadAllQueue.length > 0 || PVI.downloadAllActive) {
                    setTimeout(PVI.processNextInQueue, 10);
                }
                return;
            }
            // Stage 4b: nested media under a resolved container (anchor/button/
            // [onclick] holder) is the same item — skip it.
            if (PVI.downloadAllCoveredElements.has(el)) {
                setTimeout(PVI.processNextInQueue, 10);
                return;
            }
            // Engine node-cache reset (B): a failed hover marks trg.IMGS_c
            // forever (resolve refuses to retry) and a successful array result
            // locks trg.IMGS_c_resolved in resolved form — without this, a
            // re-scan without reload silently skips those elements and
            // post-scan hover degrades on failed ones. resetNode only deletes
            // the node's IMGS_* caches (recursing into <a> children marked
            // dead); PVI.stack album lists survive and replay without network.
            PVI.resetNode(el);
            const itemsLeft = PVI.downloadAllQueue.length;
            const itemsScanned = PVI.mdAlbumPhase
                ? PVI.mdAlbumTotal - itemsLeft
                : PVI.downloadAllTotal - itemsLeft;
            const itemLogStart = Date.now();
            PVI._mdLogEvent('walk_item_start', 'n=' + (itemsScanned + 1) + '/' + (PVI.mdAlbumPhase ? PVI.mdAlbumTotal : PVI.downloadAllTotal) + ' tag=' + ((el && el.localName) || 'synthetic') + ' href=' + String((el && (el.href || el.src)) || ''));

            if (PVI.mdAlbumPhase) {
                if (itemsScanned % 20 === 0) {
                    Port.send({ cmd: 'updateStatus', status: `Expanding albums ${itemsScanned}/${PVI.mdAlbumTotal}…`, done: false });
                }
            } else if (itemsScanned % 20 === 0) {
                // #18-1: the walk only PUBLISHES its position now (updateStatus
                // -> mdLastWalkStatus -> compact walkStatus); the banner line is
                // rendered by the session poller every second, together with the
                // live download counters — no once-per-20-items cadence, no
                // stale "Filtering complete…" text on slow sites (issue #18).
                Port.send({ cmd: 'updateStatus', status: `Scanning ${itemsScanned}/${PVI.downloadAllTotal} elements…${mdGenericStatusSuffix()}`, done: false });
            }

            const original_set = PVI.set;
            const original_show = PVI.show;
            const original_TRG = PVI.TRG;
            // A lazy-album item is a plain { href } (see the album branch): it
            // has no box, no style and no attributes, and PVI.load(null) reads
            // PVI.TRG.getBoundingClientRect — the resolve is already in flight,
            // so the walk only needs to wait for it.
            const synthetic = typeof el.nodeType !== 'number';
            let resolved = false;
            let timeout, poll;

            const cleanup = () => {
                PVI.set = original_set;
                PVI.show = original_show;
                PVI.TRG = original_TRG;
                PVI.mdScanResolveFor = null;
                clearTimeout(timeout);
                clearInterval(poll);
                PVI._cleanupMonkeyPatch = null;
            };
            PVI._cleanupMonkeyPatch = cleanup;

            const onResolved = (result) => {
                if (resolved) return;
                resolved = true;
                cleanup();
                const _mdEndKind = result == null || result === false ? 'none' : (Array.isArray(result) ? 'array:' + result.length : 'url');
                PVI._mdLogEvent('walk_item_end', 'n=' + (itemsScanned + 1) + ' ms=' + (Date.now() - itemLogStart) + ' result=' + _mdEndKind + (typeof result === 'string' ? ' url=' + result : ''));

                if (!PVI.downloadAllActive) {
                    PVI._stopKeepAwake('Scanning canceled.');
                    return;
                }

                try {
                    const _noUrls = !result || (Array.isArray(result) && !result.some(u => typeof u === 'string' && /^(?:#?https?:)?\/\//i.test(u)));
                if (_noUrls && el && typeof el.href === 'string' && /^https?:/i.test(el.href)
                    && !el.IMGS_rate_limited
                    && _mdAlbumItemNeedsResolve(el.href)
                    && !(Array.isArray(result) && result[0] && typeof result[0] === 'object')
                    && PVI.mdPageRetried && !PVI.mdPageRetried.has(el)) {
                    // A page-link rule came back empty: the worker's cookieless
                    // copy of the page was a challenge. The old element set got
                    // a second attempt from other elements of the same page;
                    // that is exactly what this retries, without walking them.
                    PVI.mdPageRetried.add(el);
                    PVI.downloadAllQueue.unshift(el);
                    // 200 ms was the measured best (0/200/400/600 all resolve
                    // 41–43 of ~42 posts; 600 only added ~9 s of waiting).
                    setTimeout(PVI.processNextInQueue, 200);
                    return;
                }
                if (result == null || result === false) {
                        // BG-2 diagnostics: the engine produced nothing for a
                        // prefilter-passed element (no rule match / timeout).
                        // One aggregate figure in the final summary line.
                        PVI.downloadAllUnresolved++;
                        setTimeout(PVI.processNextInQueue, 10);
                        return;
                    }
                    // Genuine albums (A): for the album result shape the engine
                    // stores the item list in PVI.stack[el.IMGS_album] and calls
                    // PVI.album(idx) → PVI.set(album[idx][0]) — i.e. the capture
                    // receives ONE url of N. Enqueue every album item instead
                    // (each is a finished image, not a candidate: no SW scoring
                    // needed, the normal downloadMass path handles them). A lazy
                    // album (e-hentai's live sieve) is the exception: its items
                    // are PAGE links the rule resolves only when viewed — those
                    // become walk steps below, never downloads.
                    const albumId = el.IMGS_album;
                    const albumList = albumId ? PVI.stack[albumId] : null;
                    if (Array.isArray(albumList) && albumList.length > 1) {
                        // The user's album-expansion mode is snapshotted at scan
                        // start (downloadAll): visible/current keep only the
                        // first (visible) item of a rejected album; current
                        // expands the page's own gallery and all expands every
                        // album. Hover albums and Gallery Save never pass here.
                        const albumPlan = _mdAlbumModePlan(
                            PVI.mdAlbumMode || 'current', albumId, location.href,
                            el.IMGS_album_href || '', albumList.length - 1);
                        PVI._mdLogEvent('album_found', 'n=' + (itemsScanned + 1) + ' items=' + albumList.length + ' expand=' + (albumPlan.expand ? 1 : 0) + ' count=' + albumPlan.count + ' album=' + String(albumId));
                        // diagnostics: an album answer costs a stack replay, not
                        // a resolve — worth counting separately from the walk.
                        if (albumPlan.expand && PVI.downloadAllDiag) PVI.downloadAllDiag.albums++;
                        // Album images are HELD: the worker stores them, does not
                        // filter/download them until the user confirms (or the
                        // volume is below the option threshold). The album id is
                        // the link key; it groups the held images for the count.
                        const heldAlbumId = String(albumId);
                        if (!PVI.mdHeldAlbums) PVI.mdHeldAlbums = new Set();
                        PVI.mdHeldAlbums.add(heldAlbumId);
                        let albumLazy = 0;
                        const albumEnd = Math.min(albumList.length, 1 + albumPlan.count);
                        for (let ai = 1; ai < albumEnd; ai++) {
                            const aItem = albumList[ai];
                            if (_mdSkipYoutubeMseAlbumItem(aItem, heldAlbumId, el)) continue;
                            let aUrl = Array.isArray(aItem) ? aItem[0] : aItem;
                            let aCands = null;
                            if (Array.isArray(aUrl)) {
                                // [[sd, hd], ...] — renditions of ONE picture.
                                // A bulk save takes the best one ALWAYS: hiRes
                                // is the hover/display preference, and the
                                // direct path below already ignores it. It used
                                // to follow hiRes here, so with hiRes off a pixiv
                                // album saved *_master1200 while single-image
                                // works and the single save kept the original
                                // (measured 2026-11-30). The other rendition
                                // stays as the download's fallback chain.
                                const _pair = aUrl;
                                aUrl = _mdPickVariant(_pair, true) || _pair[0];
                                aCands = _pair
                                    .filter(u => typeof u === 'string' && u && u !== aUrl)
                                    .map(u => ({ url: _resolveUrl(String(u).replace(/^#/, '')), isHd: String(u).charAt(0) === '#' }))
                                    .filter(c => /^(?:https?:)?\/\//i.test(c.url));
                                if (!aCands.length) aCands = null;
                            }
                            if (typeof aUrl !== 'string' || !aUrl) continue;
                            // A generic page album: the visible item is the preview
                            // thumb, the third element is the photo page. Queue the
                            // page as a walk step so the site rule / direct image
                            // yields the full picture; downloading the thumb would
                            // save a preview, not the item.
                            const aPage = Array.isArray(aItem) && typeof aItem[2] === 'string' ? aItem[2] : '';
                            if (aPage) {
                                if (PVI.mdQueuedHrefs && PVI.mdQueuedHrefs.has(_normalizeUrlKey(aPage))) continue;
                                albumLazy++;
                                if (PVI.mdAlbumQueued && !PVI.mdAlbumQueued.has(aPage)) {
                                    PVI.mdAlbumQueued.add(aPage);
                                    PVI.mdAlbumQueue.push({ href: aPage, albumId: heldAlbumId });
                                    PVI.mdAlbumTotal++;
                                }
                                continue;
                            }
                            // Already a visible anchor in this walk? The DOM
                            // element resolves it anyway; resolving the album
                            // copy too is pure latency (20 of 53 pages on an
                            // e-hentai gallery page were exactly these).
                            if (PVI.mdQueuedHrefs && PVI.mdQueuedHrefs.has(_normalizeUrlKey(aUrl))) continue;
                            // Lazy album item: the rule resolves this PAGE only
                            // when it is viewed, so the downloader would save
                            // HTML. Queue it as an ordinary walk step — the rule
                            // then yields the image exactly as it does for the
                            // same link on the page.
                            if (_mdAlbumItemNeedsResolve(aUrl)) {
                                albumLazy++;
                                if (PVI.mdAlbumQueued && !PVI.mdAlbumQueued.has(aUrl)) {
                                    PVI.mdAlbumQueued.add(aUrl);
                                    PVI.mdAlbumQueue.push({ href: aUrl, albumId: heldAlbumId });
                                    PVI.mdAlbumTotal++;
                                }
                                continue;
                            }
                            const aHd = aUrl[0] === '#';
                            aUrl = _resolveUrl(aUrl.replace(/^#/, ''));
                            const aKey = _normalizeUrlKey(aUrl);
                            if (aKey && !PVI.downloadAllUniqueUrls.has(aKey)) {
                                PVI.downloadAllUniqueUrls.add(aKey);
                                PVI.downloadAllFound++;
                                PVI._mdLogEvent('send_download', 'url=' + aUrl + ' holdAlbum=1 album=' + heldAlbumId);
                                Port.send({
                                    cmd: 'downloadMass',
                                    url: aUrl,
                                    referer: window.location.href,
                                    elementInfo: { tag: el.localName, src: el.href || el.src || '' },
                                    isHd: aHd,
                                    candidates: aCands || undefined,
                                    holdAlbum: true,
                                    albumId: heldAlbumId,
                                    pageDomain: mdTopDomain(window.location.href),
                                    linkDomain: mdTopDomain(el.href || el.src || ''),
                                    fileDomain: mdTopDomain(aUrl)
                                });
                            }
                        }
                        // the container covers its nested thumbnail media (4b)
                        if (el.querySelectorAll) {
                            const covered = el.querySelectorAll('img, video');
                            covered.forEach(child => PVI.downloadAllCoveredElements.add(child));
                            PVI.downloadAllCoveredCount += covered.length;
                        }
                        // A lazy album's "found" is not a count yet: its pages
                        // are resolved one by one by the walk. Saying "Found 1
                        // items (album)" for a 53-item album was exactly the
                        // misleading number #18 removed elsewhere — the
                        // position/total says what is happening instead.
                        Port.send({ cmd: 'updateStatus', status: albumLazy
                            ? `Scanning ${itemsScanned}/${PVI.downloadAllTotal} elements…${mdGenericStatusSuffix()}`
                            : `Found ${PVI.downloadAllFound} items (album)... (${itemsScanned}/${PVI.downloadAllTotal})${mdGenericStatusSuffix()}`, done: false });
                        // The album's downloads are already queued in the worker;
                        // a fixed 150 ms wait per album only idles the walk.
                        setTimeout(PVI.processNextInQueue, 10);
                        return;
                    }
                    // A lazy album PAGE answers with the rule's variant pair
                    // ['#<hd>', '<normal>'] — one picture in two renditions, not
                    // two candidates. The old non-lazy sieve returned the normal
                    // url directly; re-creating the pair as a group cost a
                    // worker validation round per album page (~0.38 s). A bulk
                    // save takes the best rendition (hiRes is a display pref;
                    // see the album branch above), the other one is the fallback.
                    if (synthetic && Array.isArray(result) && result.length > 1
                        && result.every(u => typeof u === 'string')
                        && result.some(u => u.charAt(0) === '#')) {
                        const picked = _mdPickVariant(result, true);
                        if (picked) {
                            const pIsHd = picked.charAt(0) === '#';
                            const pUrl = _resolveUrl(picked.replace(/^#/, ''));
                            const pKey = _normalizeUrlKey(pUrl);
                            if (pKey && !PVI.downloadAllUniqueUrls.has(pKey)) {
                                PVI.downloadAllUniqueUrls.add(pKey);
                                PVI.downloadAllFound++;
                                PVI._mdLogEvent('send_download', 'url=' + pUrl + ' candidates=' + pCands.length);
                                // The other rendition is a real fallback: a '#'
                                // original can need a login while the normal URL
                                // works. The group path validated both; the
                                // download pipeline's candidate chain does the
                                // same without a pre-fetch round.
                                const pCands = [];
                                for (const u of result) {
                                    const cUrl = _resolveUrl(String(u).replace(/^#/, ''));
                                    if (!cUrl || cUrl === pUrl) continue;
                                    if (!/^(?:https?:)?\/\//i.test(cUrl)) continue;
                                    pCands.push({ url: cUrl, isHd: String(u).charAt(0) === '#' });
                                }
                                Port.send({
                                    cmd: 'downloadMass',
                                    url: pUrl,
                                    referer: window.location.href,
                                    isHd: pIsHd,
                                    candidates: pCands,
                                    ...(typeof el.albumId === 'string' && el.albumId ? { holdAlbum: true, albumId: el.albumId } : {}),
                                    pageDomain: mdTopDomain(window.location.href),
                                    linkDomain: mdTopDomain(el.href || el.src || ''),
                                    fileDomain: mdTopDomain(pUrl)
                                });
                            }
                        }
                        // Nothing left to do but enqueue: the old 100 ms pause
                        // only delayed the walk.
                        setTimeout(PVI.processNextInQueue, 10);
                        return;
                    }
                    if (Array.isArray(result) && result.length > 1) {
                        // Audit N-04: elementInfo dropped — it read PVI.TRG
                        // AFTER cleanup() had restored the pre-scan value, so
                        // it always described the wrong element, and the SW
                        // never consumed it anyway.
                        // Stage 5c: resolve protocol-relative candidates against
                        // the page scheme so the SW never fetches/downloads a
                        // bare '//host/...'. The HD '#' marker is preserved so
                        // the SW can honor the hiRes preference.
                        PVI.ambiguousUrlGroups.push({
                            urls: result.map(u => _resolveUrl(u)),
                            referer: window.location.href
                        });
                        PVI._mdLogEvent('group_queued', 'n=' + PVI.ambiguousUrlGroups.length + ' urls=' + result.length);
                        // A push, not a request: no reason to idle 100 ms.
                        setTimeout(PVI.processNextInQueue, 10);
                        return;
                    }

                    let url = Array.isArray(result)
                        ? (result.find(u => typeof u === 'string' && u[0] === '#') || result[0])
                        : result;
                    if (typeof url !== 'string' || !url) {
                        PVI.downloadAllUnresolved++;
                        setTimeout(PVI.processNextInQueue, 10);
                        return;
                    }
                    const isHd = url[0] === '#';
                    url = _resolveUrl(url.replace(/^#/, ''));

                    // Stage 4a: dedup by file identity key — '.jpeg?18505719' and
                    // '.jpg' for the same file collapse to one item. Content and
                    // SW share this contract (content: _normalizeUrlKey, SW:
                    // fileKey).
                    const normKey = _normalizeUrlKey(url);
                    if (normKey && !PVI.downloadAllUniqueUrls.has(normKey)) {
                        PVI.downloadAllUniqueUrls.add(normKey);
                        PVI.downloadAllFound++;
                        PVI._mdLogEvent('send_download', 'url=' + url + ' hd=' + (isHd ? 1 : 0));
                        // Stage 4b: a container element that resolves to a media
                        // item covers its nested <img>/<video> — same item.
                        if (el.localName !== 'img' && el.localName !== 'video' && el.querySelectorAll) {
                            const covered = el.querySelectorAll('img, video');
                            covered.forEach(child => PVI.downloadAllCoveredElements.add(child));
                            PVI.downloadAllCoveredCount += covered.length;
                        }
                        Port.send({
                            cmd: 'downloadMass',
                            url: url,
                            referer: window.location.href,
                            elementInfo: { tag: el.localName, src: el.href || el.src || '' },
                            isHd: isHd,
                            ...(typeof el.albumId === 'string' && el.albumId ? { holdAlbum: true, albumId: el.albumId } : {}),
                            pageDomain: mdTopDomain(window.location.href),
                            linkDomain: mdTopDomain(el.href || el.src || ''),
                            fileDomain: mdTopDomain(url)
                        });
                        Port.send({ cmd: 'updateStatus', status: `Found ${PVI.downloadAllFound} items... (${itemsScanned}/${PVI.downloadAllTotal})`, done: false });
                        // D: 500 → 150 ms — no shared timers between elements
                        // (each resolve schedules/clears its own), cleanup is
                        // synchronous; ~0.35 s saved per found item.
                        setTimeout(PVI.processNextInQueue, 150);
                        return;
                    }
                } catch (err) {
                    console.error('Mass Download onResolved error:', err);
                }
                setTimeout(PVI.processNextInQueue, 10);
            };

            // The walk's answer may arrive while the pointer has moved on: the
            // engine then applies it to el as a BACKGROUND answer (no PVI.set),
            // and this patch alone never saw it — the element waited out the
            // whole cap. A hover resolving in between also calls PVI.set for
            // ITS element; consuming that here gave the walk the wrong item.
            // So: consume only the walk's own element, and also read el's own
            // markers (the same oracle the Gallery Save grid uses).
            PVI.set = (src) => {
                if (PVI.TRG !== el) return original_set.call(PVI, src);
                onResolved(src);
            };
            PVI.show = (msg) => {
                if (typeof msg === 'string' && msg.startsWith('R_')) {
                    if (PVI.TRG !== el) return original_show.call(PVI, msg);
                    onResolved(null);
                }
            };

            PVI.TRG = el;
            // The walk waits for THIS element's answer; mark it so resolve()
            // sends at once instead of joining the shared hover debounce (see
            // resolve(): a hover clearing that timer used to cancel the walk's
            // request and burn a full da.resolutionTimeout).
            PVI.mdScanResolveFor = el;
            const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            PVI.x = x;
            PVI.y = y;

            var runFind = function () {
            try {
                const src = PVI.find(el, x, y);

                // Restore TRG in case upstream code reset it during find
                PVI.TRG = el;

                if (src === false) {
                    if (synthetic && el && typeof el.href === 'string' && mdGenericAlbumsOn() && PVI.genericPageImage) {
                        PVI.genericPageImage(el.href, function (img) {
                            if (!PVI.downloadAllActive) return;
                            onResolved(img || null);
                        });
                    } else onResolved(null);
                } else {
                    // The cap is armed BEFORE load. Armed after it, a resolve
                    // delivered INSIDE PVI.load (synchronous PVI.set, or the
                    // engine's PVI.show('R_...')) runs cleanup() while `timeout`
                    // is still undefined — nothing is cleared, the timer is armed
                    // afterwards and can never be cancelled, so it fires one cap
                    // later and counts a wait that never happened. Proven by the
                    // 2026-09-13 live log (block printed timeouts=272 next to
                    // unresolved=255 for a 218.9 s walk — 272 x 8 s does not fit)
                    // and locked by .unlazy/review-verify-2026-09-12/
                    // repro-walk-timeouts.mjs. A fired cap now means exactly one
                    // full da.resolutionTimeout of "nothing moved" — the "long
                    // pause between two 20-item status updates".
                    timeout = setTimeout(() => {
                        if (resolved) return; // lost the race: load already answered
                        if (PVI.downloadAllDiag) PVI.downloadAllDiag.timeouts++;
                        PVI._mdLogEvent('walk_timeout', 'n=' + (itemsScanned + 1) + ' ms=' + (((cfg.da && cfg.da.resolutionTimeout) || 8) * 1000) + ' href=' + String((el && (el.href || el.src)) || ''));
                        onResolved(null);
                    }, ((cfg.da && cfg.da.resolutionTimeout) || 8) * 1000);
                    // The walk's own answer, read from the element (the grid's
                    // oracle): PVI.set is only reached while the pointer still
                    // sits on el, and a hover moving away makes the engine file
                    // the answer as "background". `null` is the engine's
                    // definitive "nothing found" — waiting the whole cap for
                    // that was pure stall.
                    poll = setInterval(() => {
                        if (resolved) return;
                        const v = el.IMGS_c_resolved;
                        if (el.IMGS_album) onResolved(v);
                        else if (v === null) onResolved(null);
                        else if (typeof v === 'string' || Array.isArray(v)) onResolved(v);
                    }, 150);
                    if (!synthetic) PVI.load(src);
                }
            } catch (err) {
                console.error('Error during Mass Download scan:', err);
                PVI._mdLogEvent('walk_error', String((err && err.message) || err));
                onResolved(null);
            }
            };
            if (!PVI.genericScanAlbum || !PVI.genericScanAlbum(el, function (album) {
                if (album) {
                    el.IMGS_album = album.key;
                    el.IMGS_c_resolved = album.items[0][0];
                    PVI.TRG = el;
                    onResolved(album.items[0][0]);
                } else {
                    runFind();
                }
            })) runFind();
        },

        handleGroupAnalysisComplete: function (processedCount) {
            // Audit N-05: after a user cancel the SW loop still finishes and
            // sends this message — do not claim "Analysis complete" then.
            if (!PVI.downloadAllActive) return;
            // Ship the numbers (the walk's own time was already stamped when the
            // groups were handed over — see processNextInQueue). NOT re-stamped
            // here: the worker's analysis time is not walk time, and stamping it
            // here is exactly how `walk=` came to include it (fixed 2026-09-21).
            PVI._mdLogEvent('group_analysis_done', 'processed=' + (processedCount || 0));
            if (PVI.downloadAllDiag) {
                PVI._sendScanDiagnostics('groups-analyzed');
            }
            const finalMessage = `Analysis complete. Found ${PVI.downloadAllFound + (processedCount || 0)} total items.`;
            PVI._updateDownloadAllStatus(finalMessage);
            // Same diagnostics as the no-groups path: where items died.
            Port.send({ cmd: 'updateStatus', status: `Finished. Found ${PVI.downloadAllFound + (processedCount || 0)} items. (scanned ${PVI.downloadAllTotal}, prefiltered ${PVI.downloadAllFiltered}, covered ${PVI.downloadAllCoveredCount}, unresolved ${PVI.downloadAllUnresolved})`, done: true, sendStats: Port.snapshot() });

            PVI.downloadAllActive = false;
            // Groups are done, the downloads the worker started are not: the panel
            // stays and the poll keeps it honest until the worker drains.
            PVI.mdEnterTail(finalMessage);
            if (PVI.downloadAllSendResponse) PVI.downloadAllSendResponse({ status: 'done' });
        },
        // Stage 5: fetch a filter-rejected URL (403/404) from the page context
        // — auto cookies + Referer. When CORS blocks the fetch, the service
        // worker falls back to a browser-context download of the raw URL
        // (cookies sent, no tab navigation — unlike an anchor click).
        _downloadWithReferer: async function (d) {
            if (!d || !d.url) return;
            const url = _resolveUrl(d.url);
            const refStart = Date.now();
            PVI._mdLogEvent('page_fetch_start', 'url=' + url + ' mode=' + (d.mode || 'include'));
            // Mirrors the SW's MAX_FALLBACK_SIZE: the page must not buffer a
            // whole video in tab memory just to measure it. Over the cap the
            // SW falls back to a browser-context download, which streams.
            const MAX_PAGE_FETCH = 10 * 1024 * 1024;
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 30000);
            try {
                // P-1: the SW's adaptive referer probe may send mode:'omit' —
                // a cookieless fetch is valid with Access-Control-Allow-Origin:
                // '*' (a credentialed one is not), which is how cross-domain
                // hosts with wildcard CORS become page-fetchable.
                let resp = await fetch(url, { credentials: d.mode === 'omit' ? 'omit' : 'include', signal: controller.signal });
                if (!resp.ok) {
                    throw new Error('HTTP ' + resp.status);
                }
                const lenHeader = resp.headers.get('Content-Length');
                const declared = lenHeader != null && lenHeader !== '' ? parseInt(lenHeader, 10) : NaN;
                if (Number.isFinite(declared) && declared > MAX_PAGE_FETCH) {
                    throw new Error('Too large for page fetch');
                }
                // BT-05: read with a running cap instead of buffering the whole
                // body first. resp.blob() pulls the entire response into tab
                // memory before the size check below, so a chunked/gzip
                // response (no Content-Length) or a lying header could defeat
                // the cap entirely — the exact thing the cap exists to prevent.
                // The SW already does this in readBodyCapped. Body-less
                // responses (and anything without a stream) fall back to blob():
                // those are small, and the size check below still guards them.
                const readCapped = async function (response, limit) {
                    if (!response.body || typeof response.body.getReader !== 'function') return response.blob();
                    const reader = response.body.getReader();
                    const chunks = [];
                    let received = 0;
                    for (;;) {
                        const step = await reader.read();
                        if (step.done) break;
                        received += step.value.byteLength;
                        if (received > limit) {
                            try { await reader.cancel(); } catch (e) { /* best-effort */ }
                            throw new Error('Too large for page fetch');
                        }
                        chunks.push(step.value);
                    }
                    return new Blob(chunks, { type: response.headers.get('Content-Type') || '' });
                };
                const blob = await readCapped(resp, MAX_PAGE_FETCH);
                if (blob.size > MAX_PAGE_FETCH) {
                    throw new Error('Too large for page fetch');
                }
                const msg = {
                    cmd: 'refererDownloadReady',
                    url: url,
                    referer: d.referer || location.href,
                    isHd: !!d.isHd,
                    source: d.source || 'referer',
                    elementInfo: d.elementInfo || null,
                    session: d.session,
                    contentType: blob.type || (resp.headers.get('Content-Type') || ''),
                    size: blob.size
                };
                // Platform split (§14.3): Chrome's MV3 service worker has NO
                // URL.createObjectURL — the page creates the object URL and the
                // SW asks us to revoke it later (revokeObjectUrl). Firefox's
                // background is an event page — ship the Blob, the SW
                // materializes + revokes its own URL.
                if (platform === 'firefox') msg.blob = blob;
                else msg.objectUrl = URL.createObjectURL(blob);
                clearTimeout(timeoutId);
                PVI._mdLogEvent('page_fetch_ok', 'url=' + url + ' size=' + blob.size + ' ms=' + (Date.now() - refStart));
                Port.send(msg);
            } catch (e) {
                clearTimeout(timeoutId);
                PVI._mdLogEvent('page_fetch_fail', 'url=' + url + ' ms=' + (Date.now() - refStart) + ' err=' + ((e && e.message) || e));
                Port.send({
                    cmd: 'refererDownloadFailed',
                    url: url,
                    referer: d.referer || location.href,
                    isHd: !!d.isHd,
                    source: d.source || 'referer',
                    elementInfo: d.elementInfo || null,
                    session: d.session,
                    // P-1: echo the probe mode so the SW can tell an
                    // include-death (host gets one omit probe) from an
                    // omit-death (host is pinned to browser downloads).
                    mode: d.mode === 'omit' ? 'omit' : 'include',
                    error: (e && e.message) || String(e)
                });
            }
        },
        genericPageImage: function (href, cb) {
            if (!mdGenericAlbumsOn() || typeof href !== 'string' || !/^https?:/i.test(href)) { cb(null); return; }
            var t0 = Date.now();
            mdGenericPageText(href)
                .then(function (html) {
                    if (!html) { console.log('[generic-page]', { href: href, error: 'no-body', ms: Date.now() - t0 }); cb(null); return; }
                    var img = genericPageImageFromHtml(html, href);
                    console.log('[generic-page]', { href: href, img: String(img || '').slice(0, 140), ms: Date.now() - t0, bytes: html.length });
                    cb(img || null);
                });
        },
        genericScanAlbum: function (el, cb) {
            if (!mdGenericAlbumsOn() || !el || !el.closest) return false;
            if (PVI.mdAlbumMode === 'visible') return false;
            var a = el.localName === 'a' ? el : el.closest('a[href]');
            if (!a) return false;
            var im = el.localName === 'img' ? el : a.querySelector('img');
            if (!im) return false;
            if (/(?:logo|icon|sprite|avatar|badge|favicon)/i.test(im.currentSrc || im.src || '')) return false;
            if (im.naturalWidth && im.naturalWidth < 80) return false;
            var href = a.href || '';
            if (!/^https?:/i.test(href) || href === location.href) return false;
            if (/\.(?:jpe?g|png|gif|webp|avif|bmp|mp4|webm|mov|mkv)(?:[?#]|$)/i.test(href)) return false;
            if (!mdGenericLinkAllowed(href, PVI.mdAlbumMode)) return false;
            // Rules first: any site rule matching the linked page URL wins.
            var u = href.replace(PVI.rgxHTTPs, '');
            for (var i = 0; i < cfg.sieve.length; i++) {
                var r = cfg.sieve[i];
                if (r && r.link && r.link.test && r.link.test(u)) return false;
            }
            // current = the page's own gallery only: a linked card is not it.
            if (PVI.mdAlbumMode === 'current') {
                try {
                    if (!_mdSameGallery(new URL(href), new URL(location.href))) return false;
                } catch (e) { return false; }
            }
            if (PVI.stack[href]) {
                cb({ key: href, items: PVI.stack[href].slice(1) });
                return true;
            }
            var cap = mdGenericScanCap();
            PVI._genericScanUsed = PVI._genericScanUsed || 0;
            if (cap > 0 && PVI._genericScanUsed >= cap) {
                console.log('[generic-scan]', { href: href, cap: true, used: PVI._genericScanUsed, capValue: cap });
                return false;
            }
            PVI._genericScanUsed++;
            if (PVI.downloadAllDiag) PVI.downloadAllDiag.genericPages = (PVI.downloadAllDiag.genericPages || 0) + 1;
            var t0 = Date.now();
            console.log('[generic-scan]', { href: href, start: true, used: PVI._genericScanUsed, capValue: cap });
            mdGenericPageText(href)
                .then(function (html) {
                    var album = genericAlbum(html, href);
                    console.log('[generic-scan]', { href: href, kind: album.kind, count: album.count, reason: album.reason, ms: Date.now() - t0, bytes: html.length });
                    if (!album || (album.kind !== 'media' && album.kind !== 'pages') || album.count < 2) { cb(null); return; }
                    var items = album.kind === 'pages'
                        ? album.items.map(function (u, i) { return [album.thumbs[i] || u, '', u]; })
                        : album.items.map(function (url) { return [url, '']; });
                    PVI.stack[href] = [1].concat(items);
                    cb({ key: href, items: items });
                })
                .catch(function (e) {
                    console.log('[generic-scan]', { href: href, error: String(e && e.message || e), ms: Date.now() - t0 });
                    cb(null);
                });
            return true;
        },
        genericHoverAlbum: function (trg, x, y) {
            if (!mdGenericAlbumsOn() || !trg || !trg.closest) return false;
            var a = trg.closest('a[href]');
            if (!a) return false;
            // A second hover can land on a child/other element of the SAME
            // card while the fetch is in flight. Compare the anchor, not the
            // exact node, or the answer is discarded as stale (F-16).
            var sameAnchor = function () {
                return !!(PVI.TRG && PVI.TRG.closest && PVI.TRG.closest('a[href]') === a);
            };
            var im = trg.localName === 'img' ? trg : a.querySelector('img');
            if (!im) return false;
            if (/(?:logo|icon|sprite|avatar|badge|favicon)/i.test(im.currentSrc || im.src || '')) return false;
            if (im.naturalWidth && im.naturalWidth < 80) return false;
            var href = a.href || '';
            if (!/^https?:/i.test(href) || href === location.href) return false;
            if (/\.(?:jpe?g|png|gif|webp|avif|bmp|mp4|webm|mov|mkv)(?:[?#]|$)/i.test(href)) return false;
            if (!mdGenericLinkAllowed(href, cfg.da && cfg.da.albumMode)) return false;
            // Rules first: any site rule that matches the linked page URL wins.
            var u = href.replace(PVI.rgxHTTPs, '');
            for (var i = 0; i < cfg.sieve.length; i++) {
                var r = cfg.sieve[i];
                if (r && r.link && r.link.test && r.link.test(u)) return false;
            }
            // Hover-only intent delay: do not even start a page fetch while the
            // pointer is just passing over a card. The mass scan uses
            // genericScanAlbum()/mdGenericPageText() directly and stays fast.
            var genericWait = Math.max(0, Number(cfg.hz.delay) || 0);
            var scheduleGeneric = function (run) {
                if (PVI._genericHoverTimer) clearTimeout(PVI._genericHoverTimer);
                PVI._genericHoverHref = href;
                PVI._genericHoverRestart = function () { scheduleGeneric(run); };
                PVI._genericHoverTimer = setTimeout(function () {
                    PVI._genericHoverTimer = null;
                    PVI._genericHoverRestart = null;
                    if (!sameAnchor()) { PVI._genericHoverHref = null; return; }
                    PVI._genericHoverHref = null;
                    run();
                }, genericWait);
            };
            if (PVI.stack[href]) {
                if (PVI._genericHoverHref === href && PVI._genericHoverTimer) return 'pending';
                scheduleGeneric(function () {
                    var showTrg = PVI.TRG || trg;
                    showTrg.IMGS_album = href;
                    showTrg.IMGS_c_resolved = PVI.stack[href][1] && PVI.stack[href][1][0];
                    PVI.TRG = showTrg;
                    PVI.create();
                    // "1" = ABSOLUTE item 1; a number would be a +1 delta in PVI.album().
                    PVI.album("1");
                    PVI.show();
                    console.log('[generic-album]', { href: href, cached: true, items: PVI.stack[href].length - 1, idx: PVI.stack[href][0], img: String((PVI.IMG && (PVI.IMG.currentSrc || PVI.IMG.src)) || '').slice(0, 140) });
                });
                return 'pending';
            }
            PVI._genericPending = PVI._genericPending || {};
            if (PVI._genericPending[href]) return 'pending';
            if (PVI._genericHoverHref === href && PVI._genericHoverTimer) return 'pending';
            scheduleGeneric(function () {
                PVI._genericPending[href] = true;
                var t0 = Date.now();
                var fallback = function () {
                    if (!sameAnchor()) return;
                    try {
                        var showTrg = PVI.TRG || trg;
                        var s = PVI.find(showTrg, x, y);
                        if (s === 1) return;
                        if (s && s !== false) { PVI.TRG = showTrg; PVI.load(s); PVI.show(); }
                        else if (s === null) {
                            // Pending async rule resolve: keep the same hover
                            // flow as m_over instead of resetting and dropping
                            // the answer as a canceled hover.
                            PVI.TRG = showTrg;
                            PVI.SRC = null;
                            PVI.fireHide = true;
                            PVI.load(null);
                        }
                        else PVI.reset();
                    } catch (e) { PVI.reset(); }
                };
                console.log('[generic-album]', { href: href, start: true });
                mdGenericPageText(href)
                    .then(function (html) {
                    delete PVI._genericPending[href];
                    if (!sameAnchor()) { console.log('[generic-album]', { href: href, stale: true, ms: Date.now() - t0 }); return; }
                    var album = genericAlbum(html, href);
                    console.log('[generic-album]', { href: href, kind: album.kind, count: album.count, reason: album.reason, ms: Date.now() - t0, bytes: html.length });
                    if (!album || (album.kind !== 'media' && album.kind !== 'pages') || album.count < 2) { fallback(); return; }
                    if (album.kind === 'pages' && !album.thumbs.some(Boolean)) { fallback(); return; }
                    var items = album.kind === 'pages'
                        ? album.items.map(function (u, i) { return [album.thumbs[i] || u, '', u]; })
                        : album.items.map(function (url) { return [url, '']; });
                    PVI.stack[href] = [1].concat(items);
                    var showTrg = PVI.TRG || trg;
                    showTrg.IMGS_album = href;
                    showTrg.IMGS_c_resolved = items[0][0];
                    PVI.TRG = showTrg;
                    PVI.create();
                    // "1" = ABSOLUTE item 1; a number would be a +1 delta in PVI.album().
                    PVI.album("1");
                    PVI.show();
                    setTimeout(function () {
                        var d = PVI.DIV;
                        console.log('[generic-album]', { href: href, shown: true, img: String((PVI.IMG && (PVI.IMG.currentSrc || PVI.IMG.src)) || '').slice(0, 140), first: PVI.stack[href] && PVI.stack[href][1] && PVI.stack[href][1][0], state: PVI.state, display: d && d.style.display, w: d && d.getBoundingClientRect ? Math.round(d.getBoundingClientRect().width) : null, idx: PVI.stack[href] && PVI.stack[href][0] });
                    }, 1500);
                })
                .catch(function (e) {
                    delete PVI._genericPending[href];
                    console.log('[generic-album]', { href: href, error: String(e && e.message || e), ms: Date.now() - t0 });
                    fallback();
                });
            });
            return 'pending';
        },
        // <<< MASS-DOWNLOAD-METHODS
    };

// GENERIC-ALBUM-RESOLVER — pure: HTML text + page URL -> album guess.
// Runs in the content script (DOMParser available); no network, no extension APIs.
// Used by genericHoverAlbum / genericScanAlbum when no sieve rule produced an
// album; da.genericAlbums gates both callers.

// Shopify's CDN serves a resized copy for ?width=/?height= and the source image
// when they are absent: measured on colorsuper 2026-12-02, width=1200 was
// 1200x1503, while width=2048 and no width were the same 1300x1628 original.
// A generic album must show the original, not whichever rendition the page
// happened to reference. Other hosts are left alone - their resize contract is
// unmeasured, and stripping a required parameter would break the URL.
// >>> CDN-ORIGINAL-URL (tools/verify-album-mode.mjs extracts this)
function genericOriginalUrl(u) {
    try {
        const x = new URL(u);
        const shop = /\/cdn\/shop\/(?:files|s\/files)\//i.test(x.pathname)
            || /(?:^|\.)shopify\.com$/i.test(x.hostname) && /\/s\/files\//i.test(x.pathname);
        if (!shop) return u;
        if (!x.searchParams.has('width') && !x.searchParams.has('height')) return u;
        x.searchParams.delete('width');
        x.searchParams.delete('height');
        return x.href;
    } catch (e) { return u; }
}
// <<< CDN-ORIGINAL-URL

function genericAlbum(html, pageUrl) {
    const out = { pageUrl, kind: null, count: 0, items: [], thumbs: [], group: null, reason: '', stats: {} };
    let doc;
    try { doc = new DOMParser().parseFromString(html, 'text/html'); }
    catch (e) { out.reason = 'parse-error'; return out; }

    const baseEl = doc.querySelector('base[href]');
    var base = pageUrl;
    try { base = baseEl ? new URL(baseEl.getAttribute('href'), pageUrl).href : pageUrl; } catch (e) { }
    const abs = function (u) {
        try { return new URL(u, base).href; } catch (e) { return ''; }
    };
    const mediaRe = /\.(?:jpe?g|png|gif|webp|avif|bmp|mp4|webm|mov|mkv)(?:[?#]|$)/i;
    const badUrlRe = /(?:logo|icon|sprite|avatar|badge|favicon|pixel|tracking|spacer|banner|advert|\/ads?\/|placeholder|emoji|rsrc\.php)/i;
    const hintRe = /(?:gallery|product|media|photo|image|slide|carousel|grid|collection)/i;
    const badGroupRe = /(?:related|recommend|similar|upsell|also|sponsor|promo|footer|header|nav|sidebar|cookie)/i;
    const listingClassRe = /(?:product[-_ ]?list|collection|catalog|results|listing|search-results|shop-grid)/i;

    // Scripts and page chrome never contribute media.
    // Inline JSON first: a JS-rendered gallery usually ships its media in a
    // JSON block (Next.js __NEXT_DATA__, Nuxt payload, JSON-LD) instead of
    // static <img>. Used only when the DOM pass below finds no album, and the
    // longest array of image URLs wins — gallery media is a longer run than
    // the "related"/"recommended" lists that ride in the same payload.
    const jsonArrays = [];
    const jsonFlat = [];
    const jsonSeen = new Set();
    const jsonUrl = function (raw) {
        if (typeof raw !== 'string') return '';
        const s = raw.trim();
        if (!s || s.length > 2000 || !/^(?:https?:|\/|\.\.?\/)/i.test(s)) return '';
        if (!mediaRe.test(s.split('?')[0]) || badUrlRe.test(s)) return '';
        const u = abs(s);
        if (!u || jsonSeen.has(u.toLowerCase())) return '';
        return u;
    };
    const jsonWalk = function (v, depth, arr, key) {
        // Parser guard, not an album cap: an over-deep payload is skipped and
        // the DOM pass above still stands. Measured on colorsuper 2026-12-02:
        // the deepest product JSON was 5 levels, so 8 has real headroom.
        if (depth > 8) return;
        if (typeof v === 'string') {
            const u = jsonUrl(v);
            if (u) { jsonSeen.add(u.toLowerCase()); jsonFlat.push(u); if (arr) arr.push(u); }
            return;
        }
        if (!v || typeof v !== 'object') return;
        if (Array.isArray(v)) {
            const here = [];
            for (let i = 0; i < v.length; i++) jsonWalk(v[i], depth + 1, here, key);
            if (here.length >= 2) jsonArrays.push({ items: here, key: String(key || '').toLowerCase() });
            return;
        }
        Object.keys(v).forEach(function (k) {
            const t = typeof v[k];
            if (t === 'string' || (v[k] && t === 'object')) jsonWalk(v[k], depth + 1, arr, k);
        });
    };
    doc.querySelectorAll('script[type]').forEach(function (s) {
        const t = (s.getAttribute('type') || '').toLowerCase();
        if (t !== 'application/json' && t !== 'application/ld+json') return;
        const text = (s.textContent || '').trim();
        // Same contract as the depth guard: skipping one oversized block does
        // not truncate the album, the DOM pass still runs. The measured
        // colorsuper blocks are ~10 KB; this is only a pathological bound.
        if (!text || text.length > 2 * 1024 * 1024) return;
        try { jsonWalk(JSON.parse(text), 0, null, ''); } catch (e) { }
    });
    const jsonBadKeyRe = /(?:recommend|related|similar|upsell|sponsor|promo|suggest|also|more|other)/i;
    const jsonGoodKeyRe = /(?:gallery|images?|photos?|media|items?|pictures?|slides?|product|assets)/i;
    jsonArrays.sort(function (a, b) {
        const ab = jsonBadKeyRe.test(a.key);
        const bb = jsonBadKeyRe.test(b.key);
        if (ab !== bb) return ab ? 1 : -1;
        const ag = jsonGoodKeyRe.test(a.key);
        const bg = jsonGoodKeyRe.test(b.key);
        if (ag !== bg) return ag ? -1 : 1;
        return b.items.length - a.items.length;
    });

    const removeChrome = function (n) { n.remove(); };
    doc.querySelectorAll('script,style,noscript,header,footer,nav,aside,form,template,svg').forEach(removeChrome);

    const bestSrc = function (img) {
        const srcset = img.getAttribute('srcset');
        if (srcset) {
            const parts = srcset.split(',').map(function (s) {
                const m = s.trim().split(/\s+/);
                return { u: m[0], w: parseInt(m[1], 10) || 0 };
            }).filter(function (x) { return x.u; });
            if (parts.length) return parts.sort(function (a, b) { return b.w - a.w; })[0].u;
        }
        return img.getAttribute('data-src')
            || img.getAttribute('data-original')
            || img.getAttribute('data-lazy-src')
            || img.getAttribute('data-srcset')
            || img.getAttribute('src') || '';
    };
    const tooSmall = function (img) {
        const w = parseInt(img.getAttribute('width'), 10) || 0;
        const h = parseInt(img.getAttribute('height'), 10) || 0;
        return !!(w && h && (w < 80 || h < 80));
    };
    const usable = function (img, url) {
        if (!url || /^data:/i.test(url)) return false;
        if (badUrlRe.test(url)) return false;
        if (img && tooSmall(img)) return false;
        return true;
    };

    const cands = [];
    const seen = new Set();
    const add = function (el, url, kind, img, thumb) {
        url = abs(url);
        if (!url) return;
        const k = url.toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        cands.push({ el: el, url: url, kind: kind, img: img, thumb: thumb || '' });
    };

    doc.querySelectorAll('a[href]').forEach(function (a) {
        const href = a.getAttribute('href') || '';
        if (!href || /^(?:#|javascript:|mailto:|tel:)/i.test(href)) return;
        const url = abs(href);
        if (!url) return;
        const img = a.querySelector('img');
        if (mediaRe.test(url)) {
            if (img && !usable(img, bestSrc(img))) return;
            add(a, url, 'media', img);
        } else if (img) {
            const s = bestSrc(img);
            if (!usable(img, s)) return;
            add(a, url, 'page', img, abs(s));
        }
    });
    doc.querySelectorAll('img').forEach(function (img) {
        if (img.closest('a[href]')) return;
        const s = bestSrc(img);
        if (!usable(img, s)) return;
        add(img, s, 'img', img);
    });

    // Group by the CLOSEST ancestor that already contains >=2 candidates. A slider
    // tile wrapper (1 candidate) loses to its gallery (6); a listing card loses to
    // its grid (many), which is then rejected as a listing.
    // One pass over the ancestors: the old `cands.reduce(...n.contains(c.el))`
    // per ancestor was O(candidates^2) and took ~795 ms at 2 000 candidates.
    const ancestorCounts = new Map();
    cands.forEach(function (c) {
        let n = c.el;
        while (n && n !== doc.body) {
            ancestorCounts.set(n, (ancestorCounts.get(n) || 0) + 1);
            n = n.parentElement;
        }
    });
    const groupOf = function (el) {
        let n = el.parentElement, fallback = null;
        while (n && n !== doc.body) {
            const tag = n.tagName.toLowerCase();
            const cls = String(n.className || '');
            const count = ancestorCounts.get(n) || 0;
            if (count >= 2) {
                if (hintRe.test(cls) || tag === 'main' || tag === 'section' || tag === 'article') return n;
                if (!fallback) fallback = n;
            }
            n = n.parentElement;
        }
        return fallback || doc.body;
    };
    const groups = new Map();
    cands.forEach(function (c) {
        const g = groupOf(c.el);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(c);
    });

    const scored = [];
    groups.forEach(function (items, g) {
        const media = items.filter(function (x) { return x.kind === 'media' || x.kind === 'img'; });
        const pages = items.filter(function (x) { return x.kind === 'page'; });
        const cls = String(g.className || '');
        const text = (g.textContent || '').replace(/\s+/g, ' ').trim().length;
        const arts = new Set(items.map(function (x) { return x.el.closest('article'); }).filter(Boolean));
        const withHead = [...arts].filter(function (a) { return a.querySelector('h1,h2,h3,h4'); }).length;
        const listing = (arts.size >= 5 && withHead >= 4) || listingClassRe.test(cls);
        const articleLike = /article|post|story|content|text/i.test(cls) || g.tagName === 'ARTICLE';
        const textHeavy = items.length > 0 && text / items.length > 300;
        scored.push({
            g: g, items: items, media: media, pages: pages, cls: cls, text: text,
            arts: arts.size, withHead: withHead, listing: listing,
            articleLike: articleLike, textHeavy: textHeavy,
            badGroup: badGroupRe.test(cls),
        });
    });
    scored.sort(function (a, b) { return (b.media.length + b.pages.length) - (a.media.length + a.pages.length); });

    const usableGroups = scored.filter(function (x) { return !x.badGroup && !x.listing && !(x.articleLike && x.textHeavy); });
    const best = usableGroups[0];
    const top = scored[0];
    out.stats = {
        candidates: cands.length, groups: scored.length,
        top: top ? { n: top.items.length, media: top.media.length, pages: top.pages.length, cls: top.cls, listing: top.listing, textHeavy: top.textHeavy, badGroup: top.badGroup } : null,
        rejected: scored.filter(function (x) { return x.badGroup || x.listing || (x.articleLike && x.textHeavy); })
            .map(function (x) { return { n: x.items.length, cls: x.cls, listing: x.listing, textHeavy: x.textHeavy, badGroup: x.badGroup }; }).slice(0, 5),
    };
    if (!best) {
        const jsonPick = jsonArrays.length ? jsonArrays[0].items : (jsonFlat.length >= 2 ? jsonFlat : null);
        if (jsonPick && jsonPick.length >= 2) {
            out.kind = 'media';
            out.items = Array.from(new Set(jsonPick.map(genericOriginalUrl)));
            out.thumbs = out.items.slice();
            out.count = out.items.length;
            out.group = { tag: 'JSON', cls: 'inline-json' };
            out.stats.json = { arrays: jsonArrays.length, flat: jsonFlat.length, picked: out.count };
            return out;
        }
        out.reason = !top ? 'no-candidates' : top.badGroup ? 'bad-group' : top.listing ? 'listing' : 'article-like';
        return out;
    }
    if (best.media.length >= 2) {
        out.kind = 'media';
        out.items = Array.from(new Set(best.media.map(function (x) { return genericOriginalUrl(x.url); })));
        out.thumbs = out.items.slice();
    } else if (best.pages.length >= 2) {
        out.kind = 'pages';
        out.items = best.pages.map(function (x) { return x.url; });
        out.thumbs = best.pages.map(function (x) { return x.thumb || ''; });
    } else {
        out.reason = 'mixed-too-few';
        return out;
    }
    out.count = out.items.length;
    out.group = { tag: best.g.tagName, cls: best.cls };
    out.stats.best = { n: best.items.length, media: best.media.length, pages: best.pages.length, cls: best.cls, text: best.text, arts: best.arts };
    return out;
}

// One photo page -> its full image: og:image/twitter:image first, otherwise the
// largest <img> left after page chrome is removed. Used only for a lazy album
// page whose URL matched no sieve rule (rules always run in find() first).
function genericPageImageFromHtml(html, pageUrl) {
    let doc;
    try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) { return ''; }
    const baseEl = doc.querySelector('base[href]');
    var base = pageUrl;
    try { base = baseEl ? new URL(baseEl.getAttribute('href'), pageUrl).href : pageUrl; } catch (e) { }
    const abs = function (u) { try { return u ? new URL(u, base).href : ''; } catch (e) { return ''; } };
    const og = doc.querySelector('meta[property="og:image"], meta[property="og:image:url"], meta[name="twitter:image"]');
    const ogUrl = og && (og.getAttribute('content') || '');
    if (ogUrl && !/^data:/i.test(ogUrl)) return genericOriginalUrl(abs(ogUrl));
    doc.querySelectorAll('script,style,noscript,header,footer,nav,aside,form,template,svg').forEach(function (n) { n.remove(); });
    let best = '', bestArea = 0;
    doc.querySelectorAll('main img, article img, img').forEach(function (img) {
        let src = img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('src') || '';
        const ss = img.getAttribute('srcset');
        if (ss) {
            const parts = ss.split(',').map(function (s) {
                const m = s.trim().split(/\s+/);
                return { u: m[0], w: parseInt(m[1], 10) || 0 };
            }).filter(function (x) { return x.u; });
            if (parts.length) src = parts.sort(function (a, b) { return b.w - a.w; })[0].u;
        }
        if (!src || /^data:/i.test(src) || /(?:logo|icon|sprite|avatar|badge|favicon)/i.test(src)) return;
        const w = parseInt(img.getAttribute('width'), 10) || 0;
        const h = parseInt(img.getAttribute('height'), 10) || 0;
        const area = w * h;
        if (area > bestArea) { bestArea = area; best = abs(src); }
    });
    return genericOriginalUrl(best);
}

    window.addEventListener("mousemove", PVI.onInitMouseMove, true);
    window.catchEvent ||= {};
})(window, document);
