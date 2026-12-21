// Own YouTube audio+video MSE rule, shipped with the extension.
// The service worker installs this as the version-marked _YOUTUBE override
// (before the remote YOUTUBE rule) unless the profile already has a
// user-authored _YOUTUBE. See Docs/PLAN_YOUTUBE_SOUND_MSE_2026-12-21.md.
//
// The rule body runs in the content-script isolated world as an async sieve
// rule. It asks the background for the VISIONOS /player JSON (the background
// owns the SW-only DNR header rule needed for non-YouTube pages), selects an
// H.264/AAC MP4 pair with the language fallback chain, and carries the MSE
// descriptor in a base64 marker attached to the media album item.

async function mdYtMseRuleBody($) {
    const videoId = $[1];
    if (!videoId) return "";
    const resp = await this.mdYtPlayer(videoId);
    if (!resp || !resp.ok || !resp.player) return "";
    const o = resp.player;
    if (o.playabilityStatus?.status !== "OK") return "";

    const ad = o.streamingData?.adaptiveFormats || [];
    const isAvcMp4 = (f) => !!(f && f.url && /^video\/mp4/i.test(f.mimeType || "") && /avc1/i.test(f.mimeType || ""));
    const isAacMp4 = (f) => !!(f && f.url && /^audio\/mp4/i.test(f.mimeType || "") && /mp4a/i.test(f.mimeType || ""));
    const hasRanges = (f) => !!(f && f.url && f.initRange && f.indexRange);
    const mediaRes = (f) => {
        const w = Number(f.width) || 0, h = Number(f.height) || 0;
        return w && h ? Math.min(w, h) : (h || w || 0);
    };
    const supported = (f) => {
        try { return typeof MediaSource === "undefined" || MediaSource.isTypeSupported(f.mimeType); }
        catch (_) { return true; }
    };
    const rankAudio = (a, b) => {
        const ad = a.isDrc ? 1 : 0, bd = b.isDrc ? 1 : 0;
        if (ad !== bd) return ad - bd;
        const as = supported(a) ? 0 : 1, bs = supported(b) ? 0 : 1;
        if (as !== bs) return as - bs;
        const at = a.isDrc || a.xtags ? 1 : 0, bt = b.isDrc || b.xtags ? 1 : 0;
        if (at !== bt) return at - bt;
        return (b.bitrate || 0) - (a.bitrate || 0);
    };

    const videos = ad.filter((f) => isAvcMp4(f) && hasRanges(f))
        .sort((a, b) => mediaRes(b) - mediaRes(a) || (b.bitrate || 0) - (a.bitrate || 0));
    const audios = ad.filter((f) => isAacMp4(f) && hasRanges(f));
    if (!videos.length || !audios.length) return "";

    // Preview: highest AVC <=720p (fall back to the lowest available so a
    // video that only exposes larger renditions can still preview).
    const previewV = videos.find((f) => mediaRes(f) <= 720) || videos[videos.length - 1];
    // Save: >=720p and <=1080p; highest first (1080p, then 720p). No silent or
    // sub-720p save target is produced.
    const downloadV = videos.find((f) => {
        const r = mediaRes(f);
        return r >= 720 && r <= 1080;
    }) || null;
    if (!previewV) return "";

    // Group audio formats by track, pick the best usable format per track.
    const groups = new Map();
    for (const f of audios) {
        const tr = f.audioTrack || null;
        const id = tr?.id || "(no-track)";
        let g = groups.get(id);
        if (!g) {
            g = { id, track: tr, format: f, isAuto: !!tr?.isAutoDubbed, isDefault: !!tr?.audioIsDefault, name: tr?.displayName || "" };
            groups.set(id, g);
        }
        if (rankAudio(f, g.format) < 0) g.format = f;
        if (tr?.audioIsDefault) g.isDefault = true;
        if (tr?.displayName) g.name = tr.displayName;
    }
    const allGroups = [...groups.values()];
    const nonAuto = allGroups.filter((g) => !g.isAuto);
    const norm = (s) => String(s || "").toLowerCase();
    let prefs = [];
    try {
        prefs = (navigator.languages && navigator.languages.length ? [...navigator.languages] : [navigator.language || "en"]).map(norm);
    } catch (_) { prefs = ["en"]; }
    const trackCode = (g) => norm(g.id).replace(/\.\d+$/, "");
    const matchLang = (g, p) => {
        if (!g.track) return false;
        const code = trackCode(g), prim = code.split("-")[0], pp = p.split("-")[0];
        if (code === p || prim === pp) return true;
        const name = norm(g.name);
        return name === p || name.startsWith(p + " ") || name.startsWith(pp + " ") || name.includes("(" + pp);
    };
    const pickFrom = (pool) => pool.slice().sort((a, b) =>
        (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || rankAudio(a.format, b.format))[0];

    // Hard rule: browser-language track among non-auto-dubs, then original/
    // default non-auto-dub, then any non-auto-dub, then matching auto-dub,
    // then any available audio. Never returns "silence" when audio exists.
    let aud = null;
    for (const lang of prefs) {
        const m = nonAuto.filter((g) => matchLang(g, lang));
        if (m.length) { aud = pickFrom(m); break; }
    }
    if (!aud) {
        const def = nonAuto.filter((g) => g.isDefault || /original/i.test(g.name));
        if (def.length) aud = pickFrom(def);
    }
    if (!aud && nonAuto.length) aud = pickFrom(nonAuto);
    if (!aud) {
        for (const lang of prefs) {
            const m = allGroups.filter((g) => matchLang(g, lang));
            if (m.length) { aud = pickFrom(m); break; }
        }
    }
    if (!aud && allGroups.length) aud = pickFrom(allGroups);
    if (!aud) return "";

    const metaFmt = (f) => {
        const tr = f.audioTrack || null;
        return {
            url: f.url,
            mime: f.mimeType,
            itag: f.itag,
            bitrate: f.bitrate || 0,
            width: f.width || 0,
            height: f.height || 0,
            initRange: f.initRange,
            indexRange: f.indexRange,
            contentLength: f.contentLength,
            approxDurationMs: Number(f.approxDurationMs) || 0,
            audioTrack: tr ? {
                id: tr.id || "",
                displayName: tr.displayName || "",
                audioIsDefault: !!tr.audioIsDefault,
                isAutoDubbed: !!tr.isAutoDubbed
            } : null,
            isDrc: !!f.isDrc
        };
    };

    const pv = metaFmt(previewV);
    const av = metaFmt(aud.format);
    const dv = downloadV ? metaFmt(downloadV) : null;
    const title = o.videoDetails?.title || "";
    const thumb = o.videoDetails?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg");
    const startTime = Math.max(0, Number(parseFloat($[3]) || 0) || 0);
    const meta = {
        kind: "youtube-mse-v1",
        videoId,
        title,
        startTime,
        durationMs: Number(pv.approxDurationMs || av.approxDurationMs || 0) || 0,
        previewVideo: pv,
        downloadVideo: dv && dv.itag !== pv.itag ? dv : null,
        audio: av,
        canSave: !!downloadV,
        saveReason: downloadV ? "" : "720p+ AVC MP4 with AAC audio is unavailable"
    };

    let b64;
    try { b64 = btoa(unescape(encodeURIComponent(JSON.stringify(meta)))); }
    catch (_) { try { b64 = btoa(JSON.stringify(meta)); } catch (e) { return ""; } }

    const caption = `<imagus-extension type="videojs-ytmse" data="${b64}"></imagus-extension>` + title;
    const res = [[thumb, title], [pv.url + "#mp4", caption]];
    return res;
}

var MD_YT_MSE_RULE_MARK = "IMAGUS_YT_MSE_RULE_V1";
var MD_YT_MSE_RULE = {
    version: "2026.12.22.1",
    link: "^(?:(?:(?:(?:\\w+\\.)?[yY][oO][uU][tT][uU][bB][eE](?:-nocookie|kids)?\\.com|youtube\\.googleapis\\.com)/(?:.*?\\#/)?(?:(?:(?:v|embed|(?:liv)?e|shorts)/(?!videoseries|live_stream))|(?:(?:(?:watch|movie)(?:_popup)?(?:\\.php)?/?)?(?:\\?|\\#!?)(?:.*?[&;])??v=)))|youtu\\.be/)([0-9A-Za-z_-]{11})(?:\\?(thumb\\b))?(?:[?&](?:star)?t=(\\d+(?:\\.\\d+)?)s?)?(?:&end=(\\d+(?:\\.\\d+)?)s?)?.*$",
    res: ":\n/*IMAGUS_ASYNC*/\n// " + MD_YT_MSE_RULE_MARK + "\nreturn (" + mdYtMseRuleBody.toString() + ").call(this, $);"
};
