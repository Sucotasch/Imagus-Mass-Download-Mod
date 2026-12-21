// YouTube MSE preview controller and local fMP4 remux save engine.
// Loaded lazily by content.js in the content-script isolated world.
// No remote code, no ffmpeg: preview uses MediaSource + two SourceBuffers;
// save uses the locally vendored mp4box.js bundle to remux video+audio.
(function () {
    "use strict";
    if (globalThis.__ImagusYtMse) return;

    const AHEAD_SEC = 30;
    const BEHIND_SEC = 45;
    const OPEN_TIMEOUT_MS = 10000;

    function parseSidx(buf, fmt) {
        let off = -1;
        for (let i = 0; i + 8 <= buf.length && i < 256; i++) {
            if (buf[i + 4] === 0x73 && buf[i + 5] === 0x69 && buf[i + 6] === 0x64 && buf[i + 7] === 0x78) { off = i; break; }
        }
        if (off < 0) throw new Error("sidx box not found");
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const u32 = (p) => ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0;
        const u16 = (p) => (buf[p] << 8) | buf[p + 1];
        const version = buf[off + 8];
        let pos = off + 12 + 4; // full box + reference_ID
        const timescale = u32(pos); pos += 4;
        const ept = version === 0 ? u32(pos) : Number(dv.getBigUint64(pos)); pos += version === 0 ? 4 : 8;
        const firstOffset = version === 0 ? u32(pos) : Number(dv.getBigUint64(pos)); pos += version === 0 ? 4 : 8;
        pos += 2; // reserved
        const count = u16(pos); pos += 2;
        if (!timescale || !count) throw new Error("invalid sidx");
        const base = Number(fmt.indexRange.end) + 1 + firstOffset;
        let byte = base, t = ept / timescale;
        const refs = [];
        for (let i = 0; i < count; i++) {
            if (pos + 12 > buf.length) throw new Error("truncated sidx");
            const w = u32(pos); pos += 4;
            const size = w & 0x7fffffff;
            const dur = u32(pos); pos += 4;
            pos += 4; // SAP
            const start = t, end = t + dur / timescale;
            refs.push({ start, end, bs: byte, be: byte + size - 1, size });
            byte += size;
            t = end;
        }
        return refs;
    }

    function abortError(e) {
        return e && (e.name === "AbortError" || /aborted/i.test(String(e.message || "")));
    }

    async function rangeFetch(info, start, end, signal) {
        const r = await fetch(info.url, { headers: { Range: "bytes=" + start + "-" + end }, signal });
        if (r.status !== 206 && r.status !== 200) throw new Error("googlevideo HTTP " + r.status);
        const ab = await r.arrayBuffer();
        return new Uint8Array(ab);
    }

    function createMseController(opts) {
        const meta = opts.meta || {};
        const video = opts.video;
        const player = opts.player;
        const vInfo = meta.previewVideo, aInfo = meta.audio;
        const state = {
            disposed: false, failed: false, started: false, armed: false,
            ms: null, objectUrl: null, epoch: 0, pumpTimer: null, pumpQueued: false,
            interval: null, opened: false, duration: 0
        };
        const tracks = [];
        const listeners = [];

        function duration() {
            if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
            if (state.duration > 0) return state.duration;
            return Math.max(0, Number(meta.durationMs) || 0) / 1000;
        }
        function schedulePump(delay) {
            if (state.disposed || !state.started) return;
            if (delay) {
                if (state.pumpTimer) return;
                state.pumpTimer = setTimeout(() => { state.pumpTimer = null; schedulePump(0); }, delay);
                return;
            }
            if (state.pumpQueued) return;
            state.pumpQueued = true;
            Promise.resolve().then(() => {
                state.pumpQueued = false;
                if (state.disposed || !state.started) return;
                pumpTrack(tracks[0]);
                pumpTrack(tracks[1]);
            });
        }
        function makeTrack(kind, info) {
            const t = { kind, info, sb: null, refs: null, init: null, inflight: null, ctrl: null, opChain: Promise.resolve(), evicting: false };
            tracks.push(t);
            return t;
        }
        const vTrack = makeTrack("video", vInfo);
        const aTrack = makeTrack("audio", aInfo);

        function addListener(target, type, fn, capture) {
            target.addEventListener(type, fn, capture);
            listeners.push([target, type, fn, capture]);
        }
        function queueOp(track, fn) {
            const p = track.opChain.catch(() => {}).then(fn);
            track.opChain = p.catch(() => {});
            return p;
        }
        function waitUpdate(sb) {
            if (!sb.updating) return Promise.resolve();
            return new Promise((res, rej) => {
                const ok = () => { cleanup(); res(); };
                const bad = () => { cleanup(); rej(new Error("SourceBuffer operation failed")); };
                const cleanup = () => { sb.removeEventListener("updateend", ok); sb.removeEventListener("error", bad); };
                sb.addEventListener("updateend", ok, { once: true });
                sb.addEventListener("error", bad, { once: true });
            });
        }
        function queueAppend(track, bytes) {
            if (!track.sb || state.disposed) return Promise.resolve();
            return queueOp(track, async () => {
                const sb = track.sb;
                if (!sb || state.disposed) return;
                if (sb.updating) await waitUpdate(sb);
                if (state.disposed) return;
                await new Promise((res, rej) => {
                    const ok = () => { cleanup(); res(); };
                    const bad = () => { cleanup(); rej(new Error("SourceBuffer append failed")); };
                    const cleanup = () => { sb.removeEventListener("updateend", ok); sb.removeEventListener("error", bad); };
                    sb.addEventListener("updateend", ok, { once: true });
                    sb.addEventListener("error", bad, { once: true });
                    try { sb.appendBuffer(bytes); } catch (e) { cleanup(); rej(e); }
                });
            });
        }
        function bufRanges(sb) {
            const out = [];
            if (!sb) return out;
            try {
                for (let i = 0; i < sb.buffered.length; i++) out.push({ start: sb.buffered.start(i), end: sb.buffered.end(i) });
            } catch (_) { }
            return out;
        }
        function findRefContaining(refs, t) {
            if (!refs || !refs.length) return -1;
            for (let i = 0; i < refs.length; i++) if (refs[i].start <= t && t < refs[i].end) return i;
            if (t < refs[0].start) return 0;
            return refs.length - 1;
        }
        function nextRefIndex(refs, bufferedEnd) {
            if (!refs || !refs.length) return -1;
            for (let i = 0; i < refs.length; i++) if (refs[i].start >= bufferedEnd - 0.08) return i;
            return -1;
        }
        function loadSegment(track, idx, epoch) {
            if (state.disposed || epoch !== state.epoch || !track.refs || !track.refs[idx]) return Promise.resolve();
            if (track.inflight) return track.inflight;
            const ref = track.refs[idx];
            const ctrl = new AbortController();
            track.ctrl = ctrl;
            let p;
            p = (async () => {
                try {
                    const bytes = await rangeFetch(track.info, ref.bs, ref.be, ctrl.signal);
                    if (state.disposed || epoch !== state.epoch) return;
                    await queueAppend(track, bytes);
                } catch (e) {
                    if (abortError(e) || state.disposed || epoch !== state.epoch) return;
                    throw e;
                } finally {
                    if (track.inflight === p) track.inflight = null;
                    if (track.ctrl === ctrl) track.ctrl = null;
                    if (!state.disposed && epoch === state.epoch) schedulePump(0);
                }
            })();
            track.inflight = p;
            p.catch((e) => { if (!state.disposed && epoch === state.epoch) fail(e); });
            return p;
        }
        function evictOld(track, now) {
            if (track.evicting || state.disposed || !track.sb) return;
            const old = bufRanges(track.sb).find((r) => r.end < now - BEHIND_SEC || r.start > now + AHEAD_SEC + 15);
            if (!old) return;
            track.evicting = true;
            queueOp(track, async () => {
                const sb = track.sb;
                if (!sb || state.disposed) return;
                if (sb.updating) await waitUpdate(sb);
                if (state.disposed) return;
                await new Promise((res) => {
                    const done = () => { cleanup(); res(); };
                    const bad = () => { cleanup(); res(); };
                    const cleanup = () => { sb.removeEventListener("updateend", done); sb.removeEventListener("error", bad); };
                    sb.addEventListener("updateend", done, { once: true });
                    sb.addEventListener("error", bad, { once: true });
                    try { sb.remove(old.start, old.end); } catch (_) { cleanup(); res(); }
                });
            }).catch(() => {}).finally(() => { track.evicting = false; schedulePump(40); });
        }
        function pumpTrack(track) {
            if (state.disposed || !state.started || !track.sb || !track.refs || track.inflight) return;
            const sb = track.sb;
            if (sb.updating) { schedulePump(100); return; }
            const nowRaw = Number(video.currentTime);
            if (!Number.isFinite(nowRaw)) return;
            const dur = duration();
            const now = Math.max(0, Math.min(nowRaw, dur > 0 ? Math.max(0, dur - 0.001) : nowRaw));
            const ranges = bufRanges(sb);
            const covering = ranges.find((r) => r.start <= now + 0.2 && r.end >= now - 0.05);
            if (!covering) {
                const idx = findRefContaining(track.refs, now);
                if (idx >= 0) loadSegment(track, idx, state.epoch);
                return;
            }
            const needUntil = dur > 0 ? Math.min(dur, now + AHEAD_SEC) : now + AHEAD_SEC;
            evictOld(track, now);
            const nextIdx = nextRefIndex(track.refs, covering.end);
            if (nextIdx >= 0 && track.refs[nextIdx].start < needUntil - 0.05) {
                loadSegment(track, nextIdx, state.epoch);
                return;
            }
        }
        function abortedInflight() {
            for (const t of tracks) {
                if (t.ctrl) { try { t.ctrl.abort(); } catch (_) { } t.ctrl = null; }
                t.inflight = null;
            }
        }
        function onSeeking() {
            if (state.disposed || !state.started) return;
            state.epoch++;
            abortedInflight();
            schedulePump(0);
        }
        function onPump() { schedulePump(0); }
        function onVolumeChange() {
            if (!video.muted && video.volume > 0) {
                try { opts.onSoundUnblocked?.(); } catch (_) { }
            }
        }
        function cleanup() {
            if (state.disposed) return;
            state.disposed = true;
            if (state.pumpTimer) { clearTimeout(state.pumpTimer); state.pumpTimer = null; }
            if (state.interval) { clearInterval(state.interval); state.interval = null; }
            abortedInflight();
            for (const [target, type, fn, capture] of listeners) {
                try { target.removeEventListener(type, fn, capture); } catch (_) { }
            }
            listeners.length = 0;
            if (state.objectUrl) {
                // The player may still hold this URL until the next source is set;
                // revoking it locally is safe and releases the MediaSource.
                try { URL.revokeObjectURL(state.objectUrl); } catch (_) { }
                state.objectUrl = null;
            }
            if (state.armed) {
                state.armed = false;
                try { opts.releaseDnr?.(); } catch (_) { }
            }
        }
        function fail(err) {
            if (state.disposed || state.failed) return;
            state.failed = true;
            const e = err instanceof Error ? err : new Error(String(err || "YouTube MSE failed"));
            cleanup();
            try { opts.onError?.(e); } catch (_) { }
        }

        async function fetchIndexAndInit(track) {
            const info = track.info;
            const idxBytes = await rangeFetch(info, Number(info.indexRange.start), Number(info.indexRange.end));
            const initBytes = await rangeFetch(info, Number(info.initRange.start), Number(info.initRange.end));
            track.refs = parseSidx(idxBytes, info);
            track.init = initBytes;
        }

        async function tryPlay() {
            if (state.disposed) return;
            video.muted = false;
            try {
                await video.play();
            } catch (e) {
                if (e && e.name === "NotAllowedError") {
                    video.muted = true;
                    try { await video.play(); } catch (e2) {
                        if (e2 && e2.name !== "AbortError" && e2.name !== "NotAllowedError") throw e2;
                    }
                    try { opts.onSoundBlocked?.(); } catch (_) { }
                } else if (!e || e.name !== "AbortError") {
                    throw e;
                }
            }
        }

        async function start() {
            try {
                if (!video || !player || !vInfo || !aInfo) throw new Error("YouTube MSE metadata missing");
                if (!vInfo.initRange || !vInfo.indexRange || !aInfo.initRange || !aInfo.indexRange) throw new Error("YouTube MSE ranges missing");
                if (typeof MediaSource === "undefined" || !MediaSource.isTypeSupported(vInfo.mime) || !MediaSource.isTypeSupported(aInfo.mime)) {
                    throw new Error("MSE codecs unsupported");
                }
                if (opts.armDnr) {
                    await opts.armDnr();
                    if (state.disposed) { try { opts.releaseDnr?.(); } catch (_) { } return; }
                    state.armed = true;
                }
                if (state.disposed) return;
                const ms = new MediaSource();
                state.ms = ms;
                const url = URL.createObjectURL(ms);
                state.objectUrl = url;
                state.duration = Math.max(0, Number(meta.durationMs) || 0) / 1000;
                let openResolve, openReject;
                const opened = new Promise((res, rej) => { openResolve = res; openReject = rej; });
                const onOpen = () => { state.opened = true; openResolve(); };
                const onVideoError = () => { const err = video.error; openReject(new Error("video error " + (err ? err.code + ":" + err.message : "unknown"))); };
                ms.addEventListener("sourceopen", onOpen, { once: true });
                addListener(video, "error", onVideoError);
                addListener(video, "seeking", onSeeking);
                addListener(video, "timeupdate", onPump);
                addListener(video, "waiting", onPump);
                addListener(video, "stalled", onPump);
                addListener(video, "playing", onPump);
                addListener(video, "volumechange", onVolumeChange);
                let timer;
                const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("MediaSource sourceopen timeout")), OPEN_TIMEOUT_MS); });
                try { player.autoplay(false); } catch (_) { }
                try { player.src({ src: url, type: "video/mp4" }); } catch (e) { throw e; }
                try {
                    await Promise.race([opened, timeout]);
                } finally {
                    clearTimeout(timer);
                    ms.removeEventListener("sourceopen", onOpen);
                    try { video.removeEventListener("error", onVideoError); } catch (_) { }
                }
                if (state.disposed) return;
                vTrack.sb = ms.addSourceBuffer(vInfo.mime);
                aTrack.sb = ms.addSourceBuffer(aInfo.mime);
                for (const t of tracks) {
                    try { t.sb.mode = "segments"; } catch (_) { }
                    t.sb.addEventListener("error", () => fail(new Error("SourceBuffer " + t.kind + " error")));
                }
                await Promise.all([fetchIndexAndInit(vTrack), fetchIndexAndInit(aTrack)]);
                if (state.disposed) return;
                await queueAppend(vTrack, vTrack.init);
                await queueAppend(aTrack, aTrack.init);
                if (state.disposed) return;
                const startAt = Math.max(0, Number(meta.startTime) || 0);
                const vi = findRefContaining(vTrack.refs, startAt);
                const ai = findRefContaining(aTrack.refs, startAt);
                if (vi < 0 || ai < 0) throw new Error("no media segments");
                state.epoch++;
                const epoch = state.epoch;
                await Promise.all([loadSegment(vTrack, vi, epoch), loadSegment(aTrack, ai, epoch)]);
                if (state.disposed) return;
                state.started = true;
                if (startAt > 0.05) {
                    try { video.currentTime = startAt; } catch (_) { }
                }
                state.interval = setInterval(() => schedulePump(0), 750);
                schedulePump(0);
                if (opts.autoplay !== false) await tryPlay();
            } catch (e) {
                fail(e);
            }
        }

        return {
            start,
            dispose: cleanup,
            fail,
            get disposed() { return state.disposed; },
            get armed() { return state.armed; },
            get video() { return video; },
            get tracks() { return tracks; }
        };
    }

    // ---------------------------------------------------------------------
    // Save: fetch complete video >=720p + selected AAC audio and remux to a
    // single fragmented MP4 using the bundled mp4box.js. No re-encode.
    // ---------------------------------------------------------------------
    function extractTrack(MP4Box, ab, label) {
        return new Promise((resolve, reject) => {
            const file = MP4Box.createFile(true);
            const samples = [];
            let info = null, id = null, done = false;
            const fail = (e) => { if (!done) { done = true; reject(e); } };
            file.onError = (e) => fail(new Error(label + " parse: " + e));
            file.onReady = (inf) => {
                info = inf;
                id = inf.tracks[0].id;
                file.setExtractionOptions(id, null, { nbSamples: 100000000 });
                file.onSamples = (_id, _u, ss) => { for (const s of ss) samples.push(s); };
                file.start();
            };
            try {
                ab.fileStart = 0;
                file.appendBuffer(ab);
                file.flush();
            } catch (e) { return fail(e); }
            // mp4box processes appendBuffer/flush synchronously; give callbacks a
            // short turn to settle, then require the full sample count.
            setTimeout(() => {
                if (done) return;
                if (!info) return fail(new Error(label + ": no moov"));
                const nb = info.tracks[0].nb_samples || 0;
                if (!samples.length || (nb && samples.length < nb)) {
                    return fail(new Error(label + ": incomplete samples (" + samples.length + "/" + nb + ")"));
                }
                const trak = file.getTrackById(id);
                const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
                if (!trak || !entry) return fail(new Error(label + ": missing sample entry"));
                done = true;
                resolve({ info, samples, trak, entry });
            }, 60);
        });
    }

    function copyEditList(out, MP4Box, outTrackId, srcTrak, srcMovieTimescale) {
        const edts = srcTrak && srcTrak.edts;
        if (!edts) return;
        const outTrak = out.getTrackById(outTrackId);
        if (!outTrak) return;
        const outMovieTimescale = out.moov.mvhd.timescale;
        if (edts.elst && Array.isArray(edts.elst.entries)) {
            for (const e of edts.elst.entries) {
                if (e.segment_duration > 0) {
                    e.segment_duration = Math.round(e.segment_duration * outMovieTimescale / srcMovieTimescale);
                }
            }
        }
        const idx = outTrak.boxes.findIndex((b) => b.type === "tkhd");
        outTrak.boxes.splice(idx >= 0 ? idx + 1 : 1, 0, edts);
        outTrak.edts = edts;
    }

    // Short batches keep fragments seekable and small. Video batches start at
    // a sync sample (target ~1 s, capped at 8 s); audio uses ~1 s batches.
    function videoBatchEnd(samples, start) {
        let t = start, dur = 0;
        while (t < samples.length) {
            dur += samples[t].duration / samples[t].timescale;
            t++;
            if (t >= samples.length) break;
            if (dur >= 1 && samples[t].is_sync) break;
            if (dur >= 8) break;
        }
        return t;
    }
    function audioBatchEnd(samples, start) {
        let t = start, dur = 0;
        while (t < samples.length) {
            dur += samples[t].duration / samples[t].timescale;
            t++;
            if (dur >= 1) break;
        }
        return t;
    }
    function makeFragment(out, MP4Box, trackId, srcSamples, start, end) {
        const trak = out.getTrackById(trackId);
        if (trak.first_dts === undefined) trak.first_dts = srcSamples[start].dts;
        const batch = [];
        const payload = [];
        let payloadSize = 0;
        for (let i = start; i < end; i++) {
            const s = srcSamples[i];
            const data = s.data;
            if (!data) throw new Error("missing remux sample data");
            batch.push({
                track_id: trackId, timescale: s.timescale, duration: s.duration,
                cts: s.cts, dts: s.dts, is_sync: s.is_sync, size: data.byteLength
            });
            payload.push(data);
            payloadSize += data.byteLength;
        }
        const moof = out.createMoof(batch);
        moof.computeSize();
        moof.trafs[0].truns[0].data_offset = moof.size + 8;
        const mds = new MP4Box.DataStream();
        mds.isofile = out;
        moof.write(mds);
        const moofBytes = new Uint8Array(mds.buffer, 0, mds.getPosition());
        const mdatHeader = new Uint8Array(8);
        new DataView(mdatHeader.buffer).setUint32(0, payloadSize + 8);
        mdatHeader.set([0x6d, 0x64, 0x61, 0x74], 4); // "mdat"
        // The Blob copies each payload once; drop our views so extracted input
        // buffers can be collected while later fragments are built.
        const frag = new Blob([moofBytes, mdatHeader, ...payload], { type: "video/mp4" });
        for (let i = start; i < end; i++) srcSamples[i].data = null;
        return frag;
    }

    function muxWithMp4Box(MP4Box, v, a) {
        const out = MP4Box.createFile();
        out.init({ brands: ["isom", "iso6", "avc1", "mp41"], timescale: 1000, duration: 0 });
        const movieTimescale = out.moov.mvhd.timescale;
        const vDurSec = v.info.duration / v.info.timescale;
        const aDurSec = a.info.duration / a.info.timescale;
        const durSec = Math.max(vDurSec, aDurSec);
        out.moov.mvhd.duration = Math.ceil(durSec * movieTimescale);
        const vTrackId = out.addTrack({
            id: 1, type: "avc1", width: v.info.tracks[0].video.width, height: v.info.tracks[0].video.height,
            timescale: v.info.tracks[0].timescale, duration: Math.round(vDurSec * movieTimescale),
            media_duration: v.info.tracks[0].duration, hdlr: "vide", name: "VideoHandler",
            language: "und", description_boxes: v.entry.boxes || []
        });
        const aTrackId = out.addTrack({
            id: 2, type: "mp4a", channel_count: a.info.tracks[0].audio.channel_count,
            samplesize: a.info.tracks[0].audio.sample_size, samplerate: a.info.tracks[0].audio.sample_rate,
            timescale: a.info.tracks[0].timescale, duration: Math.round(aDurSec * movieTimescale),
            media_duration: a.info.tracks[0].duration, hdlr: "soun", name: "SoundHandler",
            language: "und", description_boxes: a.entry.boxes || []
        });
        if (!vTrackId || !aTrackId) throw new Error("mp4box addTrack failed");
        // Preserve edit lists (e.g. video media_time=512/12800=40ms): without
        // this the muxed file has a constant A/V offset vs the source.
        copyEditList(out, MP4Box, vTrackId, v.trak, v.info.timescale);
        copyEditList(out, MP4Box, aTrackId, a.trak, a.info.timescale);
        // ftyp+moov are complete before any fragments are appended.
        const hs = out.getBuffer();
        const parts = [new Uint8Array(hs.buffer, 0, hs.byteLength)];
        let vi = 0, ai = 0;
        while (vi < v.samples.length || ai < a.samples.length) {
            const vt = vi < v.samples.length ? v.samples[vi].dts / v.samples[vi].timescale : Infinity;
            const at = ai < a.samples.length ? a.samples[ai].dts / a.samples[ai].timescale : Infinity;
            if (vt <= at) {
                const end = videoBatchEnd(v.samples, vi);
                parts.push(makeFragment(out, MP4Box, vTrackId, v.samples, vi, end));
                vi = end;
            } else {
                const end = audioBatchEnd(a.samples, ai);
                parts.push(makeFragment(out, MP4Box, aTrackId, a.samples, ai, end));
                ai = end;
            }
        }
        return new Blob(parts, { type: "video/mp4" });
    }

    async function fetchFullTrack(info, signal, onBytes) {
        const expected = Number(info.contentLength) || 0;
        const headers = expected > 0 ? { Range: "bytes=0-" + (expected - 1) } : {};
        const resp = await fetch(info.url, { headers, signal });
        if (resp.status !== 206 && resp.status !== 200) throw new Error("googlevideo HTTP " + resp.status);
        if (!resp.body || typeof resp.body.getReader !== "function") {
            const ab = await resp.arrayBuffer();
            if (expected && ab.byteLength < expected) throw new Error("incomplete YouTube track (" + ab.byteLength + "/" + expected + ")");
            try { onBytes?.(ab.byteLength, expected); } catch (_) { }
            return ab;
        }
        const reader = resp.body.getReader();
        const chunks = [];
        let received = 0;
        for (;;) {
            const step = await reader.read();
            if (step.done) break;
            if (step.value && step.value.byteLength) {
                chunks.push(step.value);
                received += step.value.byteLength;
                try { onBytes?.(received, expected); } catch (_) { }
            }
        }
        if (expected && received < expected) throw new Error("incomplete YouTube track (" + received + "/" + expected + ")");
        const all = new Uint8Array(received);
        let off = 0;
        for (const c of chunks) { all.set(c, off); off += c.byteLength; }
        return all.buffer;
    }

    async function remuxYoutube(meta, MP4Box, hooks) {
        const hooksObj = hooks || {};
        const downloadInfo = meta.downloadVideo || meta.previewVideo;
        const audioInfo = meta.audio;
        if (!meta.canSave || !downloadInfo || !audioInfo) {
            throw new Error(meta.saveReason || "720p+ AVC MP4 with AAC audio is unavailable");
        }
        if (!MP4Box || typeof MP4Box.createFile !== "function") throw new Error("mp4box unavailable");
        const aborter = hooksObj.signal ? null : new AbortController();
        const signal = hooksObj.signal || (aborter && aborter.signal);
        try {
            let vAb = await fetchFullTrack(downloadInfo, signal, (n, total) => hooksObj.onProgress?.({ phase: "video", received: n, total }));
            hooksObj.onProgress?.({ phase: "extract-video" });
            const v = await extractTrack(MP4Box, vAb, "video");
            vAb = null;
            let aAb = await fetchFullTrack(audioInfo, signal, (n, total) => hooksObj.onProgress?.({ phase: "audio", received: n, total }));
            hooksObj.onProgress?.({ phase: "extract-audio" });
            const a = await extractTrack(MP4Box, aAb, "audio");
            aAb = null;
            hooksObj.onProgress?.({ phase: "mux" });
            const blob = muxWithMp4Box(MP4Box, v, a);
            hooksObj.onProgress?.({ phase: "done", size: blob.size });
            return blob;
        } finally {
        }
    }

    globalThis.__ImagusYtMse = {
        parseSidx,
        createMseController,
        remuxYoutube
    };
})();
