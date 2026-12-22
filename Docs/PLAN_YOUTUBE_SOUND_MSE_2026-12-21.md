# YouTube Sound via MSE — Lab Evidence and Implementation Plan

**Date:** 2026-12-21 (research/plan), implementation 2026-12-22
**Branch:** `mv3-version`
**Goal:** YouTube videos in Imagus play with sound on Chrome and Firefox, using one `<video>` + MSE with separate YouTube adaptive video/audio streams, without breaking video on any other site.

**Implementation status 2026-12-22:** Phases 1–5 implemented in both overlay trees, gates/live tests passed. **Releases v2026.12.22.1 and v2026.12.22.2 were deleted** after the owner reported the build does not work in the system browser; version reverted to the last published release **v2026.12.21.1**. System-browser validation is still required before any release. See §8 for files/results. Firefox Save hotkey/remux lacks a live end-to-end run because the Firefox BiDi harness cannot trigger the browser-reserved Ctrl+S shortcut and cannot reach closed-shadow toolbar controls; Chrome Save and Firefox preview/background/DNR paths are live-verified.

**Hard constraints carried from the owner:**
1. Audio language selection must never produce silence because the preferred language is absent — fall through to default/original, then any usable audio (e.g. English absent, Russian present -> Russian).
2. Every change must stay scoped to YouTube `_YOUTUBE`/explicit MSE markers; existing non-YouTube video/audio/HLS paths and shared video.js/sieve rules stay unchanged.
3. Final product changes are made in both `src-mv3-overlay` and `src-mv3-overlay-firefox`; content/styles remain byte-identical.
4. **Download constraint (owner, 2026-12-22): YouTube downloads must be >=720p WITH SOUND. Saves below 720p or silent saves do not make sense and must not be produced as a normal result; if a >=720p + audio pair cannot be produced, fail with a clear message instead.** Chosen download approach: **option 2 — remux fragmented MP4 inside Imagus** (no ffmpeg/WASM). Third-party `mp4box.js` 2.6.0 (BSD-3-Clause) is allowed if bundled locally and proven in a lab prototype; otherwise use an in-house minimal ISO-BMFF remuxer.

## 1. Lab evidence (2026-12-21)

All probes run sequentially on visible Chrome for Testing 137 with profile `cft-md`, plus one Firefox 157.0.1 API probe. Logs are under `.unlazy/`.

| Test / log | Result |
|---|---|
| `youtube-rule-audiotest.mjs` / `.log` | Current stored remote `YOUTUBE` picks first audio (`ar.3` on `hUYP14z7zOQ`, `en-US.10` on `LXYMa45krME`) — wrong language/original. Confirmed `audioTrack.displayName`, `audioIsDefault`, nested `audioTrack.isAutoDubbed`. `lLWDc4RvhjY` has **no English track** (only `es-US.10` auto-dub + `ru.4` original). |
| `youtube-audio-policy-mse.mjs` / `.log` | Tested fallback selector over real tracks. `lLWDc4RvhjY`: English request -> `ru.4` default/original (no silence). `LXYMa45krME` / `kBGqUkusfnQ`: `en-US.10` is auto-dub; skipping auto-dub selects `ru.4` original, keeping `en-US.10` eligible selects the auto-dub. `hUYP14z7zOQ`: en -> `en.4` original, ru -> `ru.3` human dub. No-track videos (`dQw4w9WgXcQ`, `jNQXAC9IVRw`) return one `(no-track)` group with duplicate formats distinguished by `xtags`/`isDrc`; highest-bitrate non-DRC MP4/AAC (`itag 140`) was selected. |
| `youtube-mse-seek-autoplay.mjs` / `.log` | Selected `lLWDc4RvhjY` 704.48 s with `ru.4` after English-absent fallback: 720p H.264 `itag 136` + AAC `itag 140`; init + first segments played (`rs:4`, `ct:0.96`, `audioBytes:20892`). Distant seek to 436.78 s used only video 566690 B + audio 161733 B; `seeked` fired, `ct:438.54`, `audioBytes:62914`, no error. Unmuted `play()` without activation rejected with `NotAllowedError`; after a trusted CDP click (`userActivation.isActive:true`) unmuted play succeeded (`paused:false`, `audioBytes:62914->70516`). |
| `youtube-dnr-tabscope.mjs` / `.log` | Chrome 137 accepts session DNR rule with `requestDomains:['googlevideo.com']`, `resourceTypes:['xmlhttprequest']`, `tabIds:[A]`, response `Access-Control-Allow-Origin` set to page origin. Target tab A fetched `206 / 1024 B`; control tab B still got `TypeError: Failed to fetch`; after rule removal tab A failed again; no lingering rule. Localhost-origin MSE played under the tab-scoped rule when tab A was visible (`rs:4`, `ct:1.56`, `audioBytes:30384`); first attempt in a background tab timed out on `sourceopen`, so MSE must run in the visible tab. |
| `youtube-csp-isolated-probe.mjs` / `.log` | On a local page with `Content-Security-Policy: default-src 'self'; connect-src 'self'`, page-world fetch failed, while the extension content-script isolated world fetched `206 / 1024 B` under the tab-scoped DNR rule. No offscreen fetch relay is needed for Chrome site CSP. |
| `youtube-muxed-availability.mjs` / `.log` | Public videos (`jNQXAC9IVRw`, `dQw4w9WgXcQ`, `lLWDc4RvhjY`): VISIONOS `formats: []` (no progressive muxed). WEB exposes `itag 18` muxed MP4 (240p/360p): direct URL for `jNQ`/`lLWD`, `signatureCipher` for `dQw`. ANDROID exposes direct `itag 18` URL for `dQw`, empty `formats` for the others in that run. |
| `youtube-android-rule-probe.mjs` / `.log` | ANDROID 20.10.38 gives URL-bearing AVC MP4 adaptive video + AAC audio tracks with `audioTrack` metadata, but default flags differ from VISIONOS: on `LXYMa45krME` ANDROID marked `en-US.10` (auto-dub) `audioIsDefault:true` while VISIONOS marked `ru.4` original default. Confirms auto-dub must be excluded from default-tier selection and that client metadata is not identical. |
| `ff-mse-probe.log` | Firefox 157.0.1: `MediaSource` present, `isTypeSupported` true for `video/mp4; codecs="avc1.4D401F"`, `audio/mp4; codecs="mp4a.40.2"`, `video/webm; codecs="vp9"`, `audio/webm; codecs="opus"`; `addSourceBuffer` accepted all four. Caveat: local page navigation step failed (`NS_ERROR_CONNECTION_REFUSED`), so this is engine API evidence only; Firefox extension DNR scoping and full hover remain to verify. |
| `youtube-baseline-upstream.log` | Existing non-YouTube baseline: `upstream-2026-12-21-probe.mjs` passed 9/9 (local `/clip.webm` video.js hover, mute click, rotate, full-zoom rotate, shift-wheel, etc.), zero page exceptions. This is the regression baseline for the untouched path. |
| Earlier `.unlazy/youtube-mse-prototype.log`, `youtube-sound-research*.log` | Chunk-streaming MSE with two adaptive URLs works on YouTube; generic `video/mp4`/`audio/mp4` rejected (exact codec MIME required); iframe embed `152-4`; hidden `<audio>` drift issues. |

## 2. Decisions derived from the evidence

1. **Path:** own version-marked `_YOUTUBE` sieve rule + content-side MSE player feeding two SourceBuffers of one `<video>` (inside existing overlay/video.js shell where viable). No iframe embed, no ffmpeg.wasm/capture, no HLS conversion, no hidden `<audio>` sync.
2. **Audio policy:** group formats by audio track; choose by `navigator.languages` among **non-auto-dubbed** tracks, then default/original, then any non-auto-dub, then any usable audio; within a track prefer MSE-supported MP4/AAC, non-DRC, highest bitrate. This follows the product's existing original-audio preference (`content.js` `loadedmetadata` selects `original`) and avoids silently choosing AI auto-dubs. Policy difference is visible in test data if the owner wants preferred-language auto-dubs instead; make it one small predicate in the rule.
3. **Video policy:** choose video-only `video/mp4` H.264 (`avc1`) with exact `mimeType`; default cap across screen height / 720p unless `hiRes`/existing sizing preference dictates otherwise; keep progressive fallback URL. If no supported MP4 or no MP4 audio -> fallback to existing single-URL path.
4. **DNR:** Chrome tab-scoped session rule (`tabIds` + `requestDomains:['googlevideo.com']` + `resourceTypes:['xmlhttprequest']`), exact page origin ACAO, armed only for a live YouTube MSE popup and always removed on close/error/tab close/navigation. On Firefox, verify `tabIds` session support early; if unavailable, YouTube-origin pages (where googlevideo CORS already allows youtube.com origin) can use MSE without DNR, other origins fall back to single-URL video (never a global CORS rule). No global CORS relaxation.
5. **Playback UX:** try unmuted play; on `NotAllowedError` start muted and show an explicit click-to-enable-sound hint/control; a real click inside the popup unmutes and continues; never silence permanently. Existing autoplay/mediaVolume/loop/hotkey settings stay honored.
6. **Isolation:** MSE opens only when content explicitly parses a YouTube MSE descriptor marker; normal `#mp4`/`.webm`/HLS/direct URLs and all non-YouTube sites remain on `PVI.set` -> existing `openVideojs` path. `_YOUTUBE` migration must preserve real user-authored `_YOUTUBE` and only refresh our generated/marked rule.
7. **Downloads (chosen option 2):** YouTube Save downloads both selected adaptive tracks and muxes them locally with a pure-JS fragmented-MP4 remuxer into one `.mp4` >=720p with sound. MSE preview remains display-only. The existing generic URL downloader is not fed a silent/video-only YouTube URL; the MSE item is handled by the dedicated YouTube save pipeline (explicit marker), while all non-YouTube downloads remain on the untouched URL path.

## 3. Proposed descriptor and rule output

Rule result keeps existing album shape/order (thumbnail entry first, media entry when user switches). The media entry's `[0]` **stays a real direct URL (`downloadUrl`)** so the existing single-save and mass-download paths keep working; MSE metadata is attached alongside it via a new explicit type/marker in the caption (parsed into a TRG property before caption stripping, then hidden from visible text). The video entry is one MSE item instead of `[video-only URL, audio-only URL]`; the old "Press TAB to switch to the video's audio" warning is removed, as are broken HLS/embed items.

Descriptor (conceptually, serialized through the existing extension-item/caption transport; never inferred from a normal URL):

```js
{
  kind: "youtube-mse-v1",
  // preview tracks (<=720p for fast hover)
  video: { url, mime, itag, width, height, initRange:{start,end}, indexRange:{start,end}, contentLength },
  // download target: highest AVC MP4 >=720p and <=1080p (720p fallback; may equal video)
  downloadVideo: { url, mime, itag, width, height, initRange, indexRange, contentLength },
  // selected language track; same audio URL/init/index used by preview and download
  audio: { url, mime, itag, initRange, indexRange, contentLength, language, label, isDefault, isAutoDubbed },
  durationMs,
  // optional preview fallback only; NOT a valid save target if <720p/silent
  fallback: { url, mime, mode: "muxed"|"video-only" }
}
```

Rule behavior:
- `YOUTUBE`-owned own rule lives as a marked `_YOUTUBE` override generated/shipped with extension (or equivalent preserved `_` key; finalize key during implementation). Update `mdRestoreYoutubeSieve` in both trees so it recognizes only our marker/version, does not delete the new generated rule, and never touches user-authored `_YOUTUBE`.
- Keep rule URL regex narrow to YouTube watch/shorts/youtu.be links; preserve time parameter (`t`) and other existing album/link behavior.
- On VISIONOS failure/login wall/no adaptive pair: return direct progressive URL if available, else legacy single-video fallback; never emit broken HLS/embed entries.
- Only formats with `url` (VISIONOS path does not require `parseDecsig`/base.js); remove `parseunthrottle` noise from own rule.

### Download contract (single Save + mass download)

- **Requirement:** YouTube save result is one `.mp4` with video >=720p and sound. Default target: highest AVC/H.264 MP4 up to 1080p if present, else 720p; never select <720p; never emit silent video-only as a successful save. If no >=720p MP4 + AAC audio pair is available, show an explicit error (“720p+ with sound is unavailable”) and do not download a degraded file.
- **Implementation:** dedicated content-side YouTube save pipeline (explicit MSE marker): fetch complete selected video (>=720p) and selected-language audio tracks via `googlevideo` range/sidx segments, remux locally into a fragmented MP4 using a custom pure-JS ISO-BMFF remuxer, then hand the finished Blob/stream to the browser download mechanism. `MediaRecorder`/WebCodecs are not used (real-time/lossy; no muxer).
- **Album/mass download:** the MSE media item must not be enqueued as a raw URL to `downloadMass` (that would save video-only or the wrong quality). Mark it explicitly: single Save invokes the remux save; mass scan either invokes the same bounded remux job or skips with a clear status until mass integration lands. Non-MSE YouTube/other-site album items remain on existing URL flow.
- **MSE preview item:** album item `[0]`/marker may still carry direct URLs for metadata/folders, but no silent/raw adaptive URL may be downloaded as a normal path. The marker must be set before `prepareCaption` strips markup, and `download`/`getSrc` must divert to the remux pipeline before any blob/MSE URL is touched.
- **Non-YouTube downloads:** untouched by construction (MSE branch activates only for the explicit marker; no global URL/handler changes). Add regression gates for single Save and mass download on the local `/clip.webm` fixture and real images.

## 4. Implementation phases and gates

### Phase 1 — Own `_YOUTUBE` rule + selector + descriptor transport
1. Add rule asset (in both trees; keep data/sieve or separate data file consistent) with version marker and selector per §2.
2. Update `mdRestoreYoutubeSieve` / startup install in `background/service.js` both trees; preserve user `_YOUTUBE`; generator/reload tests.
3. Add content-side explicit parser for the descriptor marker before caption stripping; existing `videojs` marker remains untouched.
4. **Gates:** lab rule tests on `hUYP14z7zOQ`, `6C-xmYnZ_Rc`, `LXYMa45krME`, `kBGqUkusfnQ`, `lLWDc4RvhjY`, `dQw4w9WgXcQ`, `jNQXAC9IVRw`; assert English-absent -> Russian fallback, no `null` audio when any audio exists; no autoplay/capture regressions from rule alone; descriptor includes valid >=720p `downloadVideo` or clearly reports its absence; no silent/low-res URL reaches downloadMass.

### Phase 2 — Background tab-scoped DNR lifecycle (Chrome)
1. Add background messages to arm/disarm a dedicated session rule for `sender.tab.id` + `sender.origin`/page origin; reserve a range of rule IDs separate from `md-dnr.js` host rules; serialize updates; cleanup on disarm, popup close, tab close, tab navigation, extension reload/SW restart.
2. Never arm for non-YouTube MSE requests; rule condition restricted to `googlevideo.com`, `xmlhttprequest`, one tabId, exact origin header.
3. **Gates:** two-tab live test (target 206, control CORS fail, remove -> target fail, no lingering rules); popup close/error/tab close cleanup; SW restart leaves no rule (or startup sweep removes stale rule); strict-CSP local page content-script fetch 206 (re-run).

### Phase 3 — Content MSE controller in isolation
1. Implement compact `sidx` parser + range fetcher + per-popup segment cache/scheduler: fetch initRange, append to two SourceBuffers with exact MIME; keep buffer window capped (e.g. near current position, drop old ranges; cap segment/range concurrency); fetch next segments ahead; handle seeking via target segment lookup and `updateend`; set/derive duration; abort in-flight fetches on close/switch.
2. Integrate with visible overlay: primary route is same video.js shell/player with `MediaSource` blob URL/native tech so controls, full-zoom, rotate, loop, hotkeys work; if video.js fights MSE source, use a dedicated `<video>` inside existing overlay with equivalent controls/rotation/full-zoom wrappers — decide by live test, keep scope small.
3. Cleanup: abort fetches, revoke blob URL, detach listeners, end/close MediaSource, release sidx cache, disarm DNR.
4. **Gates:** visible Chrome lab MSE play/stream/seek/start-middle-end/backward seek/pause-resume/loop/full-zoom/rotate/close-reopen; long 704 s video; buffer cap/memory check; codec-unsupported and parser/error paths fall back cleanly to existing video-only; no unhandled console exceptions; background-tab not used for MSE.

### Phase 4 — Wire rule + player, UI and fallback
1. `PVI.set` branches to MSE only when descriptor marker is present; otherwise identical path.
2. Unmuted play attempt -> `NotAllowedError` -> muted start + visible "click to enable sound" hint/controls; trusted click unmute test; volume/autoplay prefs honored; caption/language display; album switching between thumbnail/video items cleans up/arms correctly; `t=` start param honored in initial segment target.
3. On MSE failure, fall back inside the YouTube branch to `fallback` URL via existing `openVideojs` (and caption note if video-only); cleanup DNR.
4. **Gates:** real hover on YouTube search/watch pages: video item plays with sound (after required click if autoplay blocked); no "Press TAB to switch audio" warning; switching albums/re-hovering does not leak rules/MSE; direct link with `t`; a raw video-only/low-res URL is never handed to `downloadMass` as a normal save path for MSE items; if remux phase is not yet wired, save shows explicit unavailable message instead of saving silent/<720p.

### Phase 5 — Custom YouTube download remux (chosen option 2: >=720p + sound)
Implement §6 in this order:
1. Rule metadata `downloadVideo` (highest AVC >=720p, prefer 1080p, else 720p) + selected AAC `audio` + `canSave`/reason; preview item still fast <=720p.
2. Pure-JS fMP4 remuxer module + unit tests on captured init/sidx/segment fixtures; demo muxer in a throwaway lab page first if useful.
3. Dedicated save pipeline for explicit MSE marker: single Save first; fetch both tracks' full segments with DNR rule kept armed, stream to FSA (Chrome) or Blob fallback (Firefox), produce `.mp4` >=720p with sound; abort/cleanup; clear error if `canSave:false`.
4. Mass download integration for MSE items (bounded jobs) or explicit skip/count until integrated; never raw silent/low-res `downloadMass` URLs.
5. **Gates:** all §6.6 gates (parser/moov merge/interleave, short + 1080p/720p live save, ffprobe/player verification, cancel/cleanup, no <720p/silent fallback, non-YouTube save/mass regression).

### Phase 6 — Firefox + isolation regression + release gates
1. Run the same MSE/DNR/selection live checks on Firefox 157.0.1 (need early DNR tabIds check in Phase 2; if unsupported, apply §2 fallback only). Verify FF hover with userScripts grant / existing lab method; if live extension-level DNR cannot be exercised by BiDi, use a small diagnostic extension background to confirm API behavior before writing product code. Also verify FF custom download remux (Blob fallback; player sees >=720p + sound) in Phase 5.
2. Sync both trees: content.js/content CSS byte-identical, only the 3 canonical FF delta files remain (`md-ff-delta`).
3. Regression: 23 product gates; `upstream-2026-12-21-probe.mjs` 9/9; non-YouTube local `/clip.webm` baseline plus at least one real non-YouTube video page hover/play/full-zoom; verify direct `.mp4`, `.webm`, audio-only, HLS, album rules unchanged; verify single Save + mass download on local video/images; YouTube Save verification: one `.mp4` >=720p with both video and audio tracks (ffprobe/browser playback/audio decode bytes), never silent/low-res, error shown when unavailable; verify no DNR rule leakage after all runs.
4. Only after all gates green: bump version/notes, rebuild Chrome/Firefox zips, release.

## 5. Recommendations for open questions (with rationale)

1. **Auto-dub policy: skip AI auto-dubs in automatic selection; fall back to original/default.** Filter `audioTrack.isAutoDubbed` from both the language-match and default tiers; only pick an auto-dub if it is the only audio available. Rationale: the product already prefers the original track (`content.js` selects `original`), auto-dub quality/availability is less stable, and client metadata disagrees: VISIONOS marked `ru.4` original/default on `LXYMa45krME`, while `ANDROID` marked `en-US.10` auto-dub as default. Skipping auto-dubs in every tier makes selection identical across clients and still satisfies “never silence” (`lLWDc4RvhjY` en -> `ru.4`). If the owner explicitly wants browser-language auto-dub, it is one predicate change; tests already cover both outcomes (`en_allow` vs `en_skip` in `youtube-audio-policy-mse.log`).
2. **Codecs: MP4/H.264 + AAC only in the first pass (preview and remux download).** VISIONOS returns all tested public videos with AVC MP4 video and AAC MP4 audio URLs; Firefox 157 and Chrome 137 both support these MSE codecs and browser playback of the muxed output. VP9/Opus/AAC-WebM need a different container parser (WebM cues/clusters instead of MP4 `sidx`); H.264/AAC is sufficient for >=720p pair now. If no supported >=720p MP4 pair exists: preview may use legacy single-URL fallback, but Save shows explicit error (no silent/<720p file).
3. **Preview quality: default 720p MP4, no in-popup quality switching initially; download quality: highest AVC 720p-1080p (prefer 1080p, fallback 720p).** The tested 720p preview stream used ~0.48-0.85 MB video segments per ~5 s and ~0.16 MB audio segments per ~10 s; 4K/1440p segments multiply preview size/memory and hover startup latency. Preview chooses highest MP4 <=720p; Save independently targets `downloadVideo` >=720p (see §6) so a useful 1080p file doesn't slow hover. This matches the current remote rule's practical 720p behavior on a 1080p screen.
4. **Buffer policy: bounded streaming window, not full-file caching.** Keep roughly 30 s ahead of the playhead and evict ranges >30–60 s behind; cap total buffered/media bytes per popup (suggest ~24–32 MB, tune by lab). Rationale: distant seek only needed target video/audio segments (~0.75 MB total in the 704 s test) and started immediately; a full-file cache would be hundreds of MB (720p `lLWDc4RvhjY` is ~73 MB video + ~11 MB audio). The cap protects long/HD videos and multiple tab activity.
5. **Firefox DNR: use tab-scoped DNR if `tabIds` session rules work; otherwise MSE only on YouTube-origin pages and fall back to single-URL video elsewhere.** On a YouTube page, fetch of googlevideo already succeeds without DNR; DNR is only needed when a YouTube link is hovered from another origin. If Firefox cannot scope header rewrite per tab, do not add a global CORS rule: fall back on non-YouTube origins, and only build an extension-side fetch relay if sound on those origins becomes mandatory. This keeps the security boundary and avoids brittle byte-relay complexity; verify FF behavior early in Phase 2.
6. **Downloads (chosen option 2, owner 2026-12-22): deliver single `.mp4` >=720p WITH SOUND via local fragmented-MP4 remux; no silent or <720p saves.** Record the selected video >=720p (prefer highest AVC/H.264 up to 1080p; fallback 720p) plus selected-language AAC audio; fetch all segments, remux to fMP4, save. Bundled `mp4box.js` 2.6.0 (BSD-3-Clause, local vendor, license included) is acceptable if the lab prototype proves two-track muxing/playback/memory; otherwise write the minimal in-house remuxer. 360p `itag 18` progressive URLs are not acceptable as the Save result. Separate files (`.mp4` + `.m4a`) are a diagnostic fallback only, not a normal successful Save. Existing `downloadMass` cannot mux; remux approach avoids ffmpeg/re-encoding. See §6 for design/gates.
7. **Album/order & descriptor transport: preserve existing album order (thumbnail first, media entry next) and keep real URL info in the item while marking MSE explicitly.** Hovering still shows the same first item users expect; selecting the video item opens MSE. Transporting metadata via the caption/extension marker (parsed before visible-caption stripping) avoids a bulk data URI/URL-fragment hack. Non-YouTube downloader path stays unchanged; the explicitly marked YouTube MSE item is diverted before `getSrc`/`downloadMass` to the remux save pipeline and is never saved as a raw silent/low-res URL. Empty/broken HLS/embed entries are dropped.

## 6. Custom YouTube download remux — detailed design (Phase 5, chosen option 2, owner 2026-12-22)

**Requirement:** one `.mp4` >=720p with sound. No silent saves, no <720p saves. If only lower/silent/no pair is available, report a clear error and do not save a degraded file.

**Approach:** extend the MSE download path (not the generic non-YouTube URL downloader) with a fragmented-MP4 remuxer; no ffmpeg/WASM, no re-encode. Selected helper: `mp4box@2.6.0` (BSD-3-Clause; local vendor bundle, copyright/license included). **Preliminary lab check passed (2026-12-22):** classic wrapper bundle 382,939 B built from the package CJS chunks; loads via `Function(code)()` in the Imagus Chrome isolated world under strict page CSP; parses real 720p AVC/AAC tracks and writes a playable 2-track fragmented MP4 (details below). Remaining implementation work: batch fragments instead of per-sample moof/mdat, release input samples/limit memory for long 1080p, include license/notice in both trees, verify Firefox isolated-world load.

1. **Rule metadata:** include `downloadVideo` = highest AVC/H.264 MP4 >=720p (prefer 1080p if present, else 720p) and selected-language AAC `audio` (URLs, exact MIME, initRange/indexRange, contentLength); preview `video` stays <=720p for fast hover. If no >=720p AVC + audio pair exists, mark `canSave:false` + reason (e.g. only 480p / audio missing).
2. **Save trigger:** explicit MSE marker routes single Save and (later/bounded) mass scan to the YouTube save pipeline; never send raw video-only/audio-only/<720p URL to `downloadMass`. Save button disabled/explained if `canSave:false`.
3. **Fetch:** fetch `initRange` + `sidx` index for both tracks; parse `sidx` refs; fetch each media segment by byte range (`Range` header) from `googlevideo` using the popup/tab-scoped DNR window (keep the tab rule armed while saving; reuse after popup close only if save still owned by that tab). One segment in flight per track keeps memory bounded; abort/cancel and cleanup on error/popup/tab close.
4. **Remuxer (mp4box.js or pure JS ISO-BMFF):** build a fragmented MP4 from video+audio init `moov` boxes and interleaved fragments. If using `mp4box.js`: vendor a pinned local build (no CDN/remote code), load via extension file (`injectJs`/bundled script), parse both tracks, extract samples or merge tracks via `addTrack`/`addSample`, write output `.mp4`, and verify it plays with both tracks in Chrome/Firefox; keep LICENSE/copyright notice in the extension. If using in-house remux:
   - combine `ftyp` + new `moov` with two `trak`s (video track ID 1, audio track ID 2), unique track IDs, `mvhd` timescale/duration, `mvex/trex` for both tracks, per-track `mdhd` timescales retained;
   - patch each fragment's `tfhd.track_ID` to 1/2, keep per-track `tfdt` times, assign monotonic `mfhd.sequence_number`, keep `trun` offsets valid (moof size unchanged), omit/rebuild `sidx`;
   - interleave video/audio `moof+mdat` by decode start time across different timescales; write to output sink (Chrome: File System Access API stream if available / large-file path; fallback Blob chunks for Firefox/`chrome.downloads`).
   - retain original audio timescale/offset; verify no `data_offset` assumptions break when moof is copied byte-for-byte aside from patched IDs/sequence fields.
5. **Quality/acceptance boundary:** output must have video height >=720 and a non-empty AAC audio track; duration/seeking sane; file plays in Chrome and Firefox `<video>` and at least one external player (VLC/ffprobe if present); A/V duration drift <= one fragment (~<=1 s); no silent/low-res save path.
6. **Gates:**
   - unit tests for box parser/walker, moov merge, track-id/sequence patching, interleaving with differing timescales (video 12800, audio 44100) using captured init/sidx samples;
   - live short video (`jNQXAC9IVRw`) and 720p/1080p long video (`lLWDc4RvhjY` / `dQw4w9WgXcQ`) save: file size plausible, `ffprobe`/browser sees `avc1` >=720p + `mp4a` AAC, duration matches, play/seek/audio bytes > 0 in browser;
   - low-res-only/silent fixture -> `canSave:false` / explicit error, no file;
   - cancel/close/tab-close during save aborts fetch, removes DNR rule, no temp/blob leak; repeated save works;
   - non-YouTube Save/mass-download regression unchanged.

**Memory/OS limits to validate:** File System Access API is Chrome/Edge; Firefox falls back to Blob in memory. For very long 1080p videos, warn/limit or stream via FSA on Chrome; test 704 s / 1080p and record peak memory before release. Fragmented MP4 is valid `.mp4` for modern browsers/players; if external compatibility requires regular non-fragmented MP4, that is an extra remux pass not included in this phase.

### 6.7 Preliminary mp4box lab results (2026-12-22)

- Package: `mp4box@2.6.0`, tarball 458,396 B / unpacked 2,503,498 B, `BSD-3-Clause`; dist CJS chunks wrapped into classic IIFE `mp4box-bundle.js` = **382,939 B** (no remote loading).
- Chrome isolated-world test under `Content-Security-Policy: default-src 'self'; script-src 'self'; connect-src 'self'; media-src 'self'`: `Function(code)()` loads `MP4Box`, `createFile`/`init`/`addTrack`/`addSample`/`getBuffer` available; no CSP error.
- Real fixture `dQw4w9WgXcQ`: video 720p AVC (`itag 136`, 1280x720, 5326 samples, 26,455,880 B) + audio AAC (`itag 140`, 44.1 kHz stereo, 9177 samples, 3,449,447 B). Prototype muxed in Node in ~551 ms to `out-dqw.mp4` **31,363,850 B** (29,008 boxes due per-sample fragments; overhead 1.7 MB); in the Chrome isolated world including local fetches: ~1.07 s total, heap ~163 MB, byte-identical size.
- `ffprobe`: valid MP4 with h264 1280x720 duration 213.04 s + aac 44100 stereo duration 213.0895 s, start 0; `ffmpeg -t 3 -f null -` decoded with no errors.
- Chrome `<video>` playback: metadata 213.0895 s / 1280x720; plays (`currentTime 1.56`, video+audio decoded bytes >0); seek to 120 s works (`seeked`, ct 121.56, decoded bytes grow, no error).
- Firefox 157 `<video>` playback: metadata 213.0895 s / 1280x720; plays; seek 120 s works; no media error (Firefox lacks `webkitAudioDecodedByteCount`, audio presence verified by ffprobe).
- Remaining to optimize in product: batch fragments (e.g. ~1 s moof/mdat) instead of one fragment per sample; reduce/limit copies/memory for long 1080p; verify Firefox isolated-world bundle load; add `vendor/LICENSE-mp4box.txt` and byte-identical vendor files to both trees.

### 6.8 A/V sync finding and proof (2026-12-22)

- **Caught:** first prototype dropped input edit lists. The YouTube video init has `edts/elst` with `media_time = 512` at video timescale 12800 = **40 ms** (segment_duration 2726912 at input movie timescale 12800); audio had no edts. Without it, ffprobe showed output video first PTS 0.040 s vs audio 0.000 s (constant 40 ms offset vs source; not growing drift, but wrong alignment).
- **Fix in prototype:** copy `edts` from each input track into the output trak (inserted between `tkhd` and `mdia`); rescale `elst.segment_duration` from input movie timescale to output movie timescale (2726912 -> 213040 at 1000), keep `media_time` unchanged (track media timescale). Audio/none handled generically.
- **Proof after fix (ffprobe packet comparison, all packets):**
  - video: 5326 source = 5326 output, 0 differing PTS/DTS/duration/size/flags, max PTS/DTS diff 0; first PTS 0.000000 / DTS -0.040000, last PTS 213.000000 / DTS 212.960000, identical to input.
  - audio: 9177 source = 9177 output, 0 differing fields, max diff 0; first PTS/DTS 0.000000, last PTS/DTS 213.066304, identical to input.
  - output format duration 213.089524 s; video track 213.04 s + audio track 213.0895 s (natural track-length tail ~49.5 ms, not drift).
  - Chrome and Firefox playback/seek 120 s re-run on the edit-list-restored file: pass, no media errors.
- **Product requirements from this finding:** copy edit lists for BOTH tracks (not hardcode video/512); preserve track timescales, CTS/DTS/composition offsets/B-frames and original start-time alignment; when batching fragments keep `tfdt = first sample dts - track.first_dts` and monotonic sequence numbers; test additional videos (audio edit list/priming, non-zero/negative start DTS, long 704 s) with the same full-packet source-vs-output PTS/DTS comparison before release. No runtime clock/live sync is involved in the remuxed file, so drift cannot accumulate if timestamps and edit lists are preserved; any mismatch is a constant offset/authoring bug and must be caught by these gates.

## 8. Implementation record (2026-12-22)

**Files added/changed in both trees (`src-mv3-overlay`, `src-mv3-overlay-firefox`):**
- `data/youtube-rule.js` — own async `_YOUTUBE` rule body (VISIONOS adaptive selection; H.264/AAC MP4; preview <=720p; download target 720p/1080p; language fallback chain; auto-dub skipped; base64 MSE descriptor marker; explicit async marker).
- `content/youtube-mse.js` — MSE preview controller (`MediaSource` + two `SourceBuffer`s, sidx parser, range fetch, 30 s prefetch, seek/abort, buffer eviction both behind and far-ahead, DNR holds) and `remuxYoutube` (mp4box parse/extract, edit-list copy, interleaved output Blob).
- `vendor/mp4box.all.js` (382,939 B local classic wrapper) + `vendor/LICENSE-mp4box.txt`.
- `content/content.js` — lazy helper/mp4box loading via `injectJs`; `PVI.mdYtPlayer`/`ytDnr*`/`openYoutubeMse`/`startYoutubeMse`/`stopYoutubeMse`/`ytMseFallback`/`saveYoutubeMse`; album marker parser; `set` MSE branch; `getSrc`/`download` routing; reset cleanup; async marker support independent of `hz.asyncRules`; mass-scan album skip helper (`_mdSkipYoutubeMseAlbumItem`) so raw silent URLs are not sent to `downloadMass`.
- `background/service.js` (both, keeping exactly the 3 canonical FF delta files) + FF manifest script list — own-rule ensure/migration (`mdEnsureYoutubeRule`, preserves user `_YOUTUBE`); `ytPlayer` proxy with SW-only (`tabIds:[-1]`) Origin/Referer DNR rule, visitorData retry, 5 min player cache; `ytMseDnr` tab-scoped googlevideo CORS rule (32-slot pool), boot adoption of live rules, tab close/update cleanup, onInstalled reset; cases `ytPlayer`/`ytMseDnr`.
- `mass-download/content-block.js` regenerated in both trees; `tools/md-unit-smoke.mjs` updated/expanded with rule migration, audio selection/quality contract, and sidx parser tests.

**Live verification (lab):**
- Chrome: own rule first/installed and player proxy `ok` with 16 adaptive formats, cached second call 1 ms; `youtube-mse-rule-live.log`: lLWD/LXY/kBGq pick `ru.4` original, hUYP with `ru-RU` picks `ru.3`, dQw no-track 140, jNQ (240p only) `canSave:false`.
- Chrome MSE preview on YouTube search (`me at the zoo`): album 1/2 thumbnail -> ArrowRight video item plays (`readyState:4`, blob URL, `muted:false`, audio/video decoded bytes > 0); seek 150 s and back 30 s on 213 s video works (`ct` 154/34, no error, buffer window ~36 s); rotate (`#imagus-videojs` dataset rotate 90) and full-zoom class work; non-YouTube localhost+strict CSP MSE preview works under tab-scoped DNR; DNR session rule removed after pointer leaves.
- Chrome Save on 24 s 1080p+audio test (`cRouWtwX0f4`): remux to 10,770,203 B MP4, `ffprobe` h264 1920x1080 + aac stereo, duration 23.777 s; start_time 0 both; download complete toast; 240p-only `jNQXAC9IVRw` previews and Save shows "Save unavailable: 720p+ AVC MP4 with AAC audio is unavailable", no file created. Output filename request from lab was `Imagus/youtube.com/720p compared to 1080p side by side test.mp4` (CDP download behavior flattened to UUID).
- Firefox 157 (granted lab profile): local page hover -> MSE video playing in screenshot (720p, caption `2 / 2`, controls, `[-0:20]`), no JS errors; background `ytPlayer` and MSE DNR work cross-origin in Firefox. Firefox Save not live-completed in this pass (BiDi cannot drive Ctrl+S/closed-shadow toolbar; see status note).
- Non-YouTube baseline: `upstream-2026-12-21-probe.mjs` 9/9 PASS after the feature; all 23 product gates + `md-unit-smoke` PASS; `md-ff-delta` and `md-marker-check` PASS.

**Hardening (unreleased, 2026-12-22):** remux now batches fragments (video sync-aligned ~1 s target/cap 8 s; audio ~1 s) and emits one Blob per fragment, dropping sample views as it goes (no per-sample moof/mdat, no whole-output copy). Offline lab on the 213 s 720p dQw4w9WgXcQ fixture: 247 moof/mdat vs ~29k boxes, output 30,052,334 B (-1.31 MB), 540 ms Node; full ffprobe packet compare 5326 video + 9177 audio packets with 0 PTS/DTS/duration/size/flag diffs. Live Chrome Save (batched product): 1080p 24 s test (`cRouWtwX0f4`) -> 10,547,747 B, 29 moof/mdat, ffprobe h264 1920x1080 + aac stereo, 23.777 s; full packet compare vs freshly fetched source (1423 video + 1024 audio) 0 diffs. 720p-only fallback live from a local non-YouTube page (`LXYMa45krME`, previewVideo fallback since no 1080p): 10,938,164 B, 167 moof/mdat, h264 1280x720 + aac stereo, 142.060 s; full packet compare vs source (4260 video + 6118 audio) 0 diffs. One earlier 720p Save attempt hit a transient googlevideo 403 and surfaced the explicit error with no file; immediate rerun succeeded. All product gates re-run PASS after batching. Remaining: full long/1080p memory profiling and Firefox Save live run after a UI-capable harness step. `mp4box` is vendored/pinned locally with BSD-3 license; no remote code.

**System-browser bug found and fixed (2026-12-22):** reproduced in the actual installed Edge 159 profile with only our extension (`msedge.exe` system Edge profile, then reloaded extension): hover preview logged `YouTube MSE fallback: Failed to fetch` and showed the direct silent video fallback. CDP network trace showed the tab-scoped DNR rule setting `Access-Control-Allow-Origin` to the page origin while googlevideo answered range requests with a `302 cms_redirect` to another googlevideo mirror; the redirected request carries `Origin: null`, so CORS failed with `AllowOriginMismatch`/`MissingAllowOriginHeader`. Lab profiles had hit non-redirecting mirrors, hiding it. Fix in both trees' `background/service.js`: the tab-scoped googlevideo rule now sets `Access-Control-Allow-Origin: *` (all requests are uncredentialed), ignores origin matching, and drops stale origin-valued session rules on adoption. Verified live in system Edge on a local page and YouTube watch page: all 206 responses `ACAO="*"`, preview plays MSE blob `readyState 4`, unmuted, audio/video decoded bytes > 0, no fallback toast. `md-unit-smoke` now locks the wildcard rule and stale-rule adoption. **Transport root cause (2026-12-22):** CFT 137/141 background fetch to `www.youtube.com/youtubei/v1/player` goes HTTP/2/IPv6 (`ip=2a09:...`), while installed Edge 159 goes HTTP/3 QUIC/IPv4 (`ip=104.28.200.200`); Edge with `--disable-quic` matches CFT. Lab flags, fresh profiles, and CFT 141 all reproduce h2/IPv6; removing `--disable-background-networking`/`NetworkServiceSandbox`/`--no-sandbox` changes nothing. Full measured table, controls, mirror-dependence note, and reusable helper logs are saved in `Docs/LAB_ENVIRONMENT.md` ("Network transport skew") and `knowledge.md`; feedback to the harness maintainer is in `~/.ext-dev-loop/FEEDBACK-ext-dev-loop-2026-12-01.md` (Guest report #4). No release made yet.

## 7. Implementation record (2026-12-22)

Implemented in §8 below (both trees): own `_YOUTUBE` rule + background `ytPlayer` proxy/visitor cache + tab-scoped DNR arm/disarm, MSE preview controller with sidx/seek/buffer cap, mp4box-backed 720p/1080p-with-sound Save (edit lists preserved, no silent/<720p save), mass-scan raw-save skip, vendor license, async-rule marker support, unit smoke tests. Chrome live preview/seek/Save/low-res rejection/non-YouTube CSP/DNR cleanup and Firefox live MSE preview/background/DNR verified; Firefox Save needs a UI-capable harness step (BiDi cannot trigger Ctrl+S or closed-shadow toolbar). All 23 product gates + md-unit-smoke pass; see §8 for files/results.

## 8. Risks / open items (tracked)
- **YouTube client fragility:** VISIONOS may change/require PO tokens/login; own rule must fall back gracefully and be easy to update (versioned marker + tests). No dependence on base.js/parseunthrottle.
- **Auto-dub policy:** recommended skip AI auto-dub in all tiers; ANDROID vs VISIONOS default-flag discrepancy supports this. Confirm owner preference if English auto-dub should win over Russian original on `LXYMa`/`kBGq` videos.
- **MP4/HD coverage:** H.264/AAC adaptive MP4 is available on tested public videos; some videos may only expose VP9/AV1/WebM or HLS. First pass uses MP4/AAC; if unsupported fall back to existing single-URL. Optional later WebM/VP9 support only if tested.
- **Memory / buffer cap:** distant seek passed; need segment eviction and concurrency cap before release; do not cache whole 734 MB video in memory.
- **Firefox DNR/scoping and MSE-in-overlay:** not yet live-verified in Firefox; Phase 2/5 gate.
- **DNR rule cleanup under crash/SW restart:** startup sweep + disarm paths required; test positive/negative control.
- **Descriptor transport size:** URLs are large; verify caption/extension-item storage + resolve cache size/escaping; keep marker explicit and parse before caption stripping.
- **Rule API access from non-YouTube pages (resolved path, 2026-12-22):** direct `fetch`/XHR to `www.youtube.com/youtubei/v1/player` from a non-YouTube local page's Imagus isolated world fails CORS (`youtube-cross-origin-player-fetch.log`); a plain SW fetch gets 403 HTML (`youtube-sw-player-debug.log`); a content fetch with response-header DNR ACAO still failed in the first attempt (`youtube-content-player-dnr.log`). **Working path proven (`youtube-sw-player-dnr.log`):** a session DNR `modifyHeaders` request rule with `urlFilter:'||www.youtube.com/youtubei/v1/player'`, `resourceTypes:['xmlhttprequest']`, `tabIds:[-1]` (SW/non-tab requests only), setting request `Origin: https://www.youtube.com` + `Referer: https://www.youtube.com/`; SW fetch without visitor returns `LOGIN_REQUIRED` plus `responseContext.visitorData`, retry with `X-Goog-Visitor-Id:<that visitorData>` returns 200 JSON with adaptive formats (16 on jNQ). Direct SW fetch with valid visitor also returns 200. Plan: add a background `ytPlayer` proxy helper (arms this SW-only DNR rule, fetches, cleans up/caches visitorData per session); verify the same path in Firefox before rule phase. This does not affect the MSE player or remux prototypes.

## 6. Probe inventory added in this pass
- `.unlazy/youtube-rule-audiotest.mjs/.log`
- `.unlazy/youtube-audio-policy-mse.mjs/.log`
- `.unlazy/youtube-mse-seek-autoplay.mjs/.log`
- `.unlazy/youtube-dnr-tabscope.mjs/.log`
- `.unlazy/youtube-csp-isolated-probe.mjs/.log`
- `.unlazy/youtube-muxed-availability.mjs/.log`
- `.unlazy/youtube-android-rule-probe.mjs/.log`
- `.unlazy/youtube-local-mse-debug.mjs/.log` (background-tab/sourceopen diagnostic)
- `.unlazy/ff-mse-steps.json`, `.unlazy/ff-mse-fixture/`, `.unlazy/ff-mse-probe.log`
- `.unlazy/youtube-baseline-upstream.log` (existing probe rerun baseline)
