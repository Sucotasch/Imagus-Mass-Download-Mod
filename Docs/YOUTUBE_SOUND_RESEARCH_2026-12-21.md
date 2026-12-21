# YouTube Sound Research — 2026-12-21

**State:** product code unchanged (`mv3-version` at `98cb1bc`). This is a lab/web research pass for the YouTube video-with-sound problem.

## Problem in the current tree

The stored remote `YOUTUBE` rule (remote `kuzn123/Imagus-Sieve-RuBoard` sieve on the lab profile) contains `adaptiveFormats` and the warning text, but no `pickAudioTrack` fix. Its selection tail is:

```js
fL = vo.find(i => i.mimeType.includes('audio')).url
fH = vo.find(i => i.height < window.screen.height).url
...
fH = ['#' + fH + ct, fL + ct]
res.push([fH, "YouTube's made MP4 video with audio difficult to access. Press TAB to switch to the video's audio"])
```

So HD is delivered as `[video-only, audio-only]`; Imagus plays one URL at a time (default video-only = silent, TAB = audio-only). The bundled `YOUTUBE-h-q-p` fallback is the older muxed rule, but stored profiles after cleanup use the remote adaptive rule.

Two additional facts measured in the lab:

1. **Multi-dub audio ordering:** on dubbing-enabled videos the first `adaptiveFormats` audio entry is not the original/default track:
   - `hUYP14z7zOQ`: first audio `itag 139`, `audioTrack.id=ar.3` ("Arabic"); default is `en.4` ("English original"); 20+ languages including `ru.3`.
   - `6C-xmYnZ_Rc`: first `ar.3`; default English original; 20+ languages.
   - `LXYMa45krME`: first `en-US.10` (`isAutoDubbed:true`); default `ru.4` ("Russian original").
   - `dQw4w9WgXcQ`: no dub metadata (5 audio formats, no `audioTrack`).
   Therefore the current remote `vo.find(mimeType.includes('audio'))` picks the first (often Arabic) track, not the browser/original/default track. This must be fixed if audio is reintroduced.
2. **Iframe embed is not a fallback in this lab:** fresh and previous probes show YouTube embed (`https://www.youtube.com/embed/dQw4w9WgXcQ?...`, including `origin`, `widget_referrer`, `youtube-nocookie.com`, and another video) renders `"Видео недоступно / Код ошибки: 152 - 4"` with `readyState:0`, in both old `yt-embed-variants.log` and fresh research probes. A localhost page did not expose a playable youtube child context either.

## Triangle-Downloader: what is useful and what is not

`Triangle-Downloader` solves **download**, not hover playback:

- MAIN-world `content_hook.js` patches `MediaSource.prototype.addSourceBuffer` / `SourceBuffer.prototype.appendBuffer` at `document_start`, records the player's own decrypted video/audio chunks separately, and drives the player by seeking/hops to fill the buffer.
- `offscreen.js` muxes the captured tracks with `ffmpeg.wasm` and saves through `chrome.downloads`.
- Its quality switching is done through YouTube's native settings menu because `setPlaybackQuality` / `setPlaybackQualityRange` are ignored by SABR; it also disables AV1 for its VP9/ffmpeg path.

Useful ideas for Imagus:

- Keep audio and video tracks explicitly separate; never assume one `buffered`/`currentTime` edge covers both.
- Native `MediaSource` playback (two `SourceBuffer`s) gives browser-managed A/V sync; MSE is what YouTube itself uses.
- `player().getPlayerResponse()` is current after SPA navigation, unlike stale `ytInitialPlayerResponse`.
- Do not invest in legacy `base.js`/`decipher` parsing if a path can consume already-signed URLs/streams.
- Do not run a seek-driven capture or ffmpeg.wasm in Imagus: it is download-only, slow, memory-heavy, and requires an active YouTube player.

## Web research summary

- Video.js maintainers/users: separate `<video>` + `<audio>` elements are hard to keep in sync (play/pause/buffering/seeking; Safari/Firefox artifacts); recommended path is MSE with both tracks in one `<video>` or a muxed/HLS stream; if using two elements, use `requestAnimationFrame`/small drift thresholds and handle loading states (`videojs/video.js#5259`).
- MSE+DASH background: one `<video>` + `MediaSource` with one video and one audio `SourceBuffer`; naive full buffering is not enough for long videos; adaptive formats expose `initRange`/`indexRange` and libraries like Shaka/dash.js or a range loader manage segments (`moebuta.org/posts/proxying-youtube-videos-part-ii`).
- `YTSpoofingStream` is a production-style two-stream example: native video remains, a separate audio pipeline is synced against the video clock (startup hold, coarse forward alignment around >0.35 s, ignoring initial SPA seeks, 1.0x clock); it requires TV/YTM auth and complex volume/silence handling. Useful as sync-controller reference, not as an Imagus dependency.
- Web searches for YouTube sound/Imagus confirm this is a known split-stream issue, not a trivial option flip.

## Fresh lab measurements (2026-12-21)

Run on `cft-md` profile with the Chrome for Testing 137 lab harness, visible window, sequential runs; probes are `.unlazy/youtube-sound-research*.mjs` and logs are `.unlazy/youtube-sound-research*.log`.

### 1. Iframe embed

`youtube-sound-research2.mjs`: on a YouTube search page, embedding `https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0` and `youtube-nocookie.com` iframe:

```json
{"url":"https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0",
 "state":"{\"body\":\"Видео недоступно\\nКод ошибки: 152 - 4\\nПосмотреть видео на YouTube\",\"v\":{\"rs\":0,\"paused\":true,\"dur\":null,\"w\":0,\"h\":0}}"}
```

Result: **embed not usable in this lab** (same error as prior `yt-embed-variants.log`). Treat as environment-specific until proven otherwise; do not base a product fix on it.

### 2. Multi-audio track order

`youtube-sound-research2.mjs` VISIONOS `/player` response:

- `hUYP14z7zOQ`: 105 audio formats; first `ar.3` Arabic; default `en.4` English original; `ru.3` present.
- `6C-xmYnZ_Rc`: 115 audio formats; first `ar.3`; default `en.4`.
- `LXYMa45krME`: 15 audio formats; first `en-US.10` auto-dubbed; default `ru.4` original.
- `dQw4w9WgXcQ`: 5 audio formats; no track metadata.

So current remote rule's `vo.find(audio)` would select the wrong language on multi-dub videos.

### 3. MSE with two adaptive URLs in one `<video>` — **works in basic and chunk-streaming tests**

On a YouTube page, VISIONOS formats for `jNQXAC9IVRw`:

- video: `itag 160`, `mimeType video/mp4; codecs="avc1.4D400B"`, 195278 bytes, `initRange {0..701}`, `indexRange {702..769}`
- audio: `itag 139`, `mimeType audio/mp4; codecs="mp4a.40.5"`, 117526 bytes, `initRange {0..731}`, `indexRange {732..787}`

`youtube-sound-research.mjs` fetched both URLs, appended them to two `SourceBuffer`s of one `MediaSource` on one `<video muted>`:

```json
{"state":{"rs":4,"ns":2,"paused":false,"ct":2.46811,"dur":19.133241,
"w":192,"h":144,"muted":true,"audioBytes":17240,"err":null,"buffered":[0,19.133241]}}
```

`youtube-sound-research2.mjs` then tested **chunk streaming** (two `fetch(...).body.getReader()` streams, appending chunks as they arrive): after only the first chunks (video 16384 B, audio 15126 B) the video was playing (`readyState:4`, `currentTime:0.4676`, `audioBytes:4871`, no play error); after draining both streams: `readyState:4`, `paused:false`, `currentTime:2.478`, `duration:19.133`, `audioBytes:17240`, no error.

Implication: a mini MSE player can give native A/V sync without ffmpeg and without hidden-audio drift. It is not yet a product solution:

- **MIME/codec metadata is required.** `MediaSource.isTypeSupported('video/mp4')` and `'audio/mp4'` are `false` in Chrome; `addSourceBuffer` needs exact codecs (`video/mp4; codecs="avc1.4D400B"`, `audio/mp4; codecs="mp4a.40.5"`). The remote YOUTUBE rule currently outputs only URLs with `#mp4`, not `mimeType`/codec/initRange/indexRange.
- **Cross-origin fetch works from YouTube pages, fails from other sites.** From `https://www.youtube.com/...` page, `fetch(googlevideoUrl, {Range})` returns 206; from `http://127.0.0.1:9850` it throws `TypeError: Failed to fetch` (CORS). Background worker fetch (`fetch` inside SW) returned 206. A DNR session rule adding response `Access-Control-Allow-Origin: http://127.0.0.1:9850` made the localhost page fetch return `206 / 2048 B` (tested and removed; rule id 999 in `youtube-sound-research3.log`). This is a potential cross-origin path, but must be scoped/security-reviewed (global rule vs tab-scoped; cleanup; exposing headers only while needed).
- **Seeking is not solved by the basic test.** `initRange`/`indexRange` exist; full-file append buffered everything. A real implementation needs segment/index range handling (or Shaka/dash.js, which adds a large dependency) to avoid downloading whole multi-minute videos just to show a popup and to support seeking. No prototype for range seeking yet.
- **Single `<video>` autoplay policy** still applies to unmuted playback; the MSE lab test used `muted:true`. Need test unmuted hover on a real YouTube page and external sites (activation/MEI variance).
- **Long/HD streams** and memory caps were not tested; short 19 s 144p only.

### 4. Hidden `<audio>` + `<video>` historical evidence (already in `.unlazy`)

- Prior production-lab probes (`yt-long-probe-*.log`) proved hidden `<audio>` can play (`audioBytes > 0`) with video-only video.js, but measured drift ~0.2–0.7 s as audio buffered separately; occasional autoplay `NotAllowedError` led to muted fallbacks, and the workaround was eventually reverted to avoid self-inflicted mute/desync bugs (`knowledge.md` 2026-12-18).
- `yt-blocked-after.log` / `yt-realblock-debug2.log` show Chrome autoplay rejection paths: without user activation, unmuted `play()` fails (`NotAllowedError`), muted fallback can still be rejected for audio depending media element state.
- Therefore hidden audio is feasible but needs a carefully designed controller if revisited (single clock, startup alignment, buffering state, no mid-playback seeking, explicit user gesture/unmute handling; cf. YTSpoofingStream notes).

### 5. Other old probes worth reusing

- `.unlazy/yt-client-matrix.log`: `ANDROID` / `ANDROID_VR` / `VISIONOS` / `IOS` / `WEB` player clients; WEB returns progressive muxed `itag 18` (360p, sometimes ciphered) + adaptive separate tracks; VISIONOS exposes adaptive URLs and `hlsManifestUrl`; `ANDROID`/`ANDROID_VR` often only `itag 18` muxed; several clients fail/login-wall. Confirms there is no reliable 1080p muxed single file.
- `.unlazy/yt-hls-inspect.log` / `yt-hls-structure.log`: HLS master has separate `TYPE=AUDIO` groups (itag 233/234) and video variants; segments are MPEG-TS/ID3 (`47 40...`, `49 44 33...`). Previous Video.js VHS failed (`yt-hls-network.log` `readyState:0`, `ERR_BLOCKED_BY_ORB`). HLS would need a real HLS engine and CORS/ORB handling; not a quick fix.
- `.unlazy/yt-final-probe.log`, `yt-warning-after-cleanup.log`: remote rule returns 4 items (thumbnail, 720p silent native, broken HLS blob, broken embed blob) and the warning caption; no audio track in native item without a combining layer.

## Decision / next prototype recommendation

1. **Do not use iframe embed** as the fallback: lab error `152-4` on all tested variants.
2. **Do not port Triangle-Downloader's MSE capture + ffmpeg**: wrong tool for instant hover.
3. **MSE two-URL single-`<video>` is the strongest technical path** supported by fresh evidence: browser-native A/V sync and chunk streaming already start playback. Before product code, prototype in a throwaway probe:
   - carry exact `mimeType`/codecs + `initRange`/`indexRange` (or parse init/index), audio-track metadata from rule/player response;
   - implement range/seek using `initRange`/`indexRange` and `fetch` Range (or evaluate Shaka/dash.js cost);
   - handle non-YouTube origins via a scoped DNR CORS rule or extension fetch relay, with cleanup/security review;
   - test unmuted autoplay, long video, seek/loop, full-zoom/rotate, album switching, and fallback to direct video-only when MSE fails.
4. **Hidden-`<audio>` sync is the smaller fallback** if MSE metadata/seek/CORS work is too large: keep remote rule, split `[video-only, audio-only]` in content, add dedicated sync controller with the audited pitfalls above, and fix audio track selection (current remote rule picks first dub, often Arabic; must choose browser language/default/original or expose language choice). Do not repeat the old naive `timeupdate` sync.
5. Reuse existing `.unlazy/yt-*.mjs` probes/logs and the new `youtube-sound-research*.mjs` scripts as baseline; no product code has been changed in this research pass.

> Follow-up (2026-12-21): additional lab tests and the implementation plan are in `Docs/PLAN_YOUTUBE_SOUND_MSE_2026-12-21.md`; logs are listed in §6 there.

## Throwaway MSE prototype — 2026-12-21 (`.unlazy/youtube-mse-prototype.mjs`)

Read-only prototype on the YouTube search page, video `dQw4w9WgXcQ` (213 s), picking `itag 136` 720p MP4 H.264 (26,455,880 B) + `itag 140` AAC (3,449,447 B). It parses the MP4 `sidx` boxes from `indexRange`, fetches only `initRange` and individual `sidx` byte ranges, and appends them into two `SourceBuffer`s of one `<video>`.

Result (`youtube-mse-prototype.log`):

- Video `sidx`: timescale 12800, 38 references, first segment `0..5.24 s` (675,354 B), last `209.04..213.04 s`. Audio `sidx`: timescale 44100, 22 references, first `0..9.98 s` (162,083 B).
- After only init + first video/audio segment: `readyState: 4`, `1280×720`, `muted: true` fallback, `audioBytes: 24365`, no media error.
- **Unmuted autoplay without user activation failed** with `NotAllowedError: play() failed because the user didn't interact with the document first` (page `userActivation.{isActive,hasBeenActive}=false`); muted fallback played. So mute/gesture UX must be handled.
- **Distant seek worked from byte ranges only**: target 117 s; video segment `114.72..121.72 s` = 847,425 B, audio `109.83..119.81 s` = 161,708 B appended (no whole-file download). `seeked` fired, then `currentTime` advanced to `118.76`, `audioBytesBefore: 24365`, `audioBytesAfter: 62958`, `1280×720`, no error. Buffered ranges became `[[0,5.24],[114.72,119.81]]`.
- `out.ok === true` for MIME support, initial play, seek, video dimensions, and audio decode growth.

This removes the biggest unknowns for a mini-MSE player: exact codec strings are needed, but once provided the browser can stream/seek two adaptive URLs with native A/V sync and no full-file buffering. Remaining prototype gaps: selecting/encoding audio language track metadata, WebM/AV1 variants, longer/4K memory, DNR/tab-scoped CORS, and fallback UI when MSE/autoplay fails.

## Own YouTube rule: recommendation

Yes — if this path is pursued, a **local `_YOUTUBE` override derived from the existing remote adaptive rule** is the cleanest place to fix the two rule-level defects and carry MSE metadata:

1. Select audio by `navigator.language`/default/original track and highest bitrate (do not take the first audio entry — it is Arabic/auto-dub on multi-dub videos).
2. Select video (e.g. MP4/H.264 when available for MSE compatibility, respecting height/screen) and expose `mimeType`, `initRange`, `indexRange`, `contentLength`, `approxDurationMs` and audio-track metadata to content rather than only bare `#mp4` URLs.
3. Prefer direct URL formats from the VISIONOS `adaptiveFormats` response; skip the broken legacy `parseunthrottle`/HLS/embed items where not needed (current remote rule logs `cannot parse unthrottle function` on every hover).
4. Keep remote `YOUTUBE` disabled/migrated only for generated overrides (as previous `mdRestoreYoutubeSieve` did), preserve a user's own `_YOUTUBE`, and keep a direct video-only fallback if API/MSE fails.

Caveats: this makes Imagus responsible for following YouTube/VISIONOS/PO-token changes; the rule must still be tested on multi-dub, age/login-gated, livestream, Shorts and non-YouTube links, and the earlier migration helper must be updated so it does not delete the new override. A custom rule does not eliminate the need for the MSE content player (metadata transport + playback + fallback still require content changes).

## Hard constraints for implementation (raised 2026-12-22)

### 1. Audio-language selection must never produce silence

Choosing English by default is only acceptable if an English audio format actually exists. The selection must be a fallback chain over formats present in the response:

1. Preferred browser languages (`navigator.languages`; match base code, e.g. `ru-RU` -> `ru`) against `audioTrack.id` / language / `displayName`; within a language prefer original/non-auto-dub, then default, then highest bitrate supported format.
2. If no preferred language exists -> the track with `audioIsDefault: true` / original/default track.
3. If still none -> **any available audio format** (prefer MSE-supported MP4/AAC, highest bitrate).
4. If no usable audio format exists at all -> fall back to a muxed progressive stream if available, otherwise video-only with an explicit muted state in the UI.

Never select "the English track" without verifying it is present; a missing `en` must fall through to available `ru` (or whichever track exists). Also verify that the selected track actually has a usable URL + supported MIME/codec, not just a track descriptor; if not, continue the chain. Add a lab case where the video has Russian + other dubs but no English, and a case where only one audio track exists.

### 2. Non-YouTube video behavior must stay untouched

- Rule work stays only in the local YouTube override (`_YOUTUBE`, derived from the adaptive rule) and matches only YouTube URLs. Do not edit shared sieve rules, generic media rules or shared videojs defaults.
- The MSE path must be explicit opt-in triggered only by the YouTube rule's marker/payload (e.g. a dedicated token/object). Ordinary single-URL video (`#mp4`, `.webm`, HLS, etc.) on every site, including YouTube's own fallback item, must keep the existing `PVI.set` -> `openVideojs` path unchanged.
- CORS/DNR for `googlevideo.com` must apply only during an active YouTube MSE popup, scoped to the initiating tab/origin where platform support allows, and always removed on popup close/error. If tab-scoped response-header rewrite is unavailable, use an extension-side fetch relay rather than a global CORS relaxation. Never expose `Access-Control-Allow-Origin` to unrelated origins.
- MSE failure fallback applies only inside the YouTube path (muxed or video-only); it must never change how non-YouTube media loads.
- Prove isolation before release: contract tests for non-YouTube direct video/audio and existing rules; real lab hover/play/seek/loop/full-zoom on at least one non-YouTube video page; both Chrome and Firefox; keep `src-mv3-overlay` and `src-mv3-overlay-firefox` synced with byte-identical content/styles.

