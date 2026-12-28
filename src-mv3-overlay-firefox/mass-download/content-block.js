// mass-download/content-block.js
// REFERENCE FILE: Mass-download code for content.js.
// This code must be added INLINE to content.js (not loaded separately).
// PVI is IIFE-local and inaccessible from external files.
//
// Source of truth at runtime: content/content.js
// After editing mass-download in content.js, re-extract these marked sections here.
//
// Structure:
//   1. Helper functions (add after IIFE opening, before `var flip`)
//   2. PVI properties (add inside PVI object literal, after `palette`)
//   3. Hotkey handler (add inside PVI.key_action, before final else pv = false)
//   4. Message handlers (add inside PVI.onMessage, after download handler)
//   5. PVI methods (add at end of PVI object, before closing `};`)
//
// Markers match content.js exactly:
//   // >>> MASS-DOWNLOAD-<SECTION>
//   // <<< MASS-DOWNLOAD-<SECTION>


// ============================================================
// SECTION 1: Helper functions
// Location: After IIFE opening `(function (win, doc) {`, before `var flip`
// ============================================================

    // Generic albums: find a gallery page behind a thumbnail when no sieve rule
    // produces an album. Off by default; rules first; same-origin; no recursion.
    // Hover has no page limit (one deliberate hover = one page), the mass scan
    // stops after da.genericScanCap pages (0 = no limit).
    var MD_GENERIC_SCAN_CAP_DEFAULT = 0;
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


// ============================================================
// SECTION 2: PVI properties
// Location: Inside PVI object literal, after `palette` block
// grep-pattern: `pile_bg: "rgb(255, 255, 0)",`
// ============================================================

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


// ============================================================
// SECTION 3: Hotkey handler
// Location: Inside PVI.key_action, before the final `else pv = false;`
// ============================================================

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


// ============================================================
// SECTION 4: Message handlers
// Location: Inside PVI.onMessage, after `download(d)`
// ============================================================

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
            // <<< MASS-DOWNLOAD-MESSAGES


// ============================================================
// SECTION 5: PVI methods
// Location: At end of PVI object, before closing `};`
// grep-pattern: `window.addEventListener("mousemove"`
// ============================================================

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
    const badUrlRe = /(?:logo|icon|sprite|avatar|badge|favicon|pixel|tracking|spacer|banner|advert|\/ads?\/|placeholder|emoji)/i;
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
