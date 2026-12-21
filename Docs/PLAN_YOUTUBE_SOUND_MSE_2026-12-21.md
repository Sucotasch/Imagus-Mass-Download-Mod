# YouTube Sound via MSE — Lab Evidence and Implementation Plan

**Date:** 2026-12-21
**Branch:** `mv3-version` (product code unchanged at `68f4d4d`; only docs/probes added in this pass)
**Goal:** YouTube videos in Imagus play with sound on Chrome and Firefox, using one `<video>` + MSE with separate YouTube adaptive video/audio streams, without breaking video on any other site.

**Hard constraints carried from the owner:**
1. Audio language selection must never produce silence because the preferred language is absent — fall through to default/original, then any usable audio (e.g. English absent, Russian present -> Russian).
2. Every change must stay scoped to YouTube `_YOUTUBE`/explicit MSE markers; existing non-YouTube video/audio/HLS paths and shared video.js/sieve rules stay unchanged.
3. Final product changes are made in both `src-mv3-overlay` and `src-mv3-overlay-firefox`; content/styles remain byte-identical.

## 1. Lab evidence (2026-12-21)

All probes run sequentially on visible Chrome for Testing 137 with profile `cft-md`, plus one Firefox 157.0.1 API probe. Logs are under `.unlazy/`.

| Test / log | Result |
|---|---|
| `youtube-rule-audiotest.mjs` / `.log` | Current stored remote `YOUTUBE` picks first audio (`ar.3` on `hUYP14z7zOQ`, `en-US.10` on `LXYMa45krME`) — wrong language/original. Confirmed `audioTrack.displayName`, `audioIsDefault`, nested `audioTrack.isAutoDubbed`. `lLWDc4RvhjY` has **no English track** (only `es-US.10` auto-dub + `ru.4` original). |
| `youtube-audio-policy-mse.mjs` / `.log` | Tested fallback selector over real tracks. `lLWDc4RvhjY`: English request -> `ru.4` default/original (no silence). `LXYMa45krME` / `kBGqUkusfnQ`: `en-US.10` is auto-dub; skipping auto-dub selects `ru.4` original, keeping `en-US.10` eligible selects the auto-dub. `hUYP14z7zOQ`: en -> `en.4` original, ru -> `ru.3` human dub. No-track videos (`dQw4w9WgXcQ`, `jNQXAC9IVRw`) return one `(no-track)` group with duplicate formats distinguished by `xtags`/`isDrc`; highest-bitrate non-DRC MP4/AAC (`itag 140`) was selected. |
| `youtube-mse-seek-autoplay.mjs` / `.log` | Selected `lLWDc4RvhjY` 704.48 s with `ru.4` after English-absent fallback: 720p H.264 `itag 136` + AAC `itag 140`; init + first segments played (`rs:4`, `ct:0.96`, `audioBytes:20892`). Distant seek to 436.78 s used only video 566690 B + audio 161733 B; `seeked` fired, `ct:438.54`, `audioBytes:62914`, no error. Unmuted `play()` without activation rejected with `NotAllowedError`; after a trusted CDP click (`userActivation.isActive:true`) unmuted play succeeded (`paused:false`, `audioBytes:62914->70516`). |
| `youtube-dnr-tabscope.mjs` / `.log` | Chrome 137 accepts session DNR rule with `requestDomains:['googlevideo.com']`, `resourceTypes:['xmlhttprequest']`, `tabIds:[A]`, response `Access-Control-Allow-Origin` set to page origin. Target tab A fetched `206 / 1024 B`; control tab B still got `TypeError: Failed to fetch`; after rule removal tab A failed again; no lingering rule. Localhost-origin MSE played under the tab-scoped rule when tab A was visible (`rs:4`, `ct:1.56`, `audioBytes:30384`); first attempt in a background tab timed out on `sourceopen`, so MSE must run in the visible tab. |
| `youtube-csp-isolated-probe.mjs` / `.log` | On a local page with `Content-Security-Policy: default-src 'self'; connect-src 'self'`, page-world fetch failed, while the extension content-script isolated world fetched `206 / 1024 B` under the tab-scoped DNR rule. No offscreen fetch relay is needed for Chrome site CSP. |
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

## 3. Proposed descriptor and rule output

Rule result keeps existing album shape/order (thumbnail entry first, media entry when user switches) but the video entry is one explicit MSE descriptor instead of `[video-only URL, audio-only URL]` and the old "Press TAB to switch to the video's audio" warning is removed. No broken HLS/embed items.

Descriptor (conceptually, serialized through the existing extension-item/caption transport with a new explicit type or marker; never inferred from a normal URL):

```js
{
  kind: "youtube-mse-v1",
  video: { url, mime, itag, width, height, initRange:{start,end}, indexRange:{start,end}, contentLength },
  audio: { url, mime, itag, initRange, indexRange, contentLength, language, label, isDefault, isAutoDubbed },
  durationMs,
  fallback: { url, mime, mode: "muxed"|"video-only" } // optional direct URL
}
```

Rule behavior:
- `YOUTUBE`-owned own rule lives as a marked `_YOUTUBE` override generated/shipped with extension (or equivalent preserved `_` key; finalize key during implementation). Update `mdRestoreYoutubeSieve` in both trees so it recognizes only our marker/version, does not delete the new generated rule, and never touches user-authored `_YOUTUBE`.
- Keep rule URL regex narrow to YouTube watch/shorts/youtu.be links; preserve time parameter (`t`) and other existing album/link behavior.
- On VISIONOS failure/login wall/no adaptive pair: return direct progressive URL if available, else legacy single-video fallback; never emit broken HLS/embed entries.
- Only formats with `url` (VISIONOS path does not require `parseDecsig`/base.js); remove `parseunthrottle` noise from own rule.

## 4. Implementation phases and gates

### Phase 1 — Own `_YOUTUBE` rule + selector + descriptor transport
1. Add rule asset (in both trees; keep data/sieve or separate data file consistent) with version marker and selector per §2.
2. Update `mdRestoreYoutubeSieve` / startup install in `background/service.js` both trees; preserve user `_YOUTUBE`; generator/reload tests.
3. Add content-side explicit parser for the descriptor marker before caption stripping; existing `videojs` marker remains untouched.
4. **Gates:** lab rule tests on `hUYP14z7zOQ`, `6C-xmYnZ_Rc`, `LXYMa45krME`, `kBGqUkusfnQ`, `lLWDc4RvhjY`, `dQw4w9WgXcQ`, `jNQXAC9IVRw`; assert English-absent -> Russian fallback, no `null` audio when any audio exists; no autoplay/capture regressions from rule alone; unit/static tests for migration and descriptor parsing.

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
4. **Gates:** real hover on YouTube search/watch pages: video item plays with sound (after required click if autoplay blocked); no "Press TAB to switch audio" warning; switching albums/re-hovering does not leak rules/MSE; direct link with `t`.

### Phase 5 — Firefox + isolation regression + release gates
1. Run the same MSE/DNR/selection live checks on Firefox 157.0.1 (need early DNR tabIds check in Phase 2; if unsupported, apply §2 fallback only). Verify FF hover with userScripts grant / existing lab method; if live extension-level DNR cannot be exercised by BiDi, use a small diagnostic extension background to confirm API behavior before writing product code.
2. Sync both trees: content.js/content CSS byte-identical, only the 3 canonical FF delta files remain (`md-ff-delta`).
3. Regression: 23 product gates; `upstream-2026-12-21-probe.mjs` 9/9; non-YouTube local `/clip.webm` baseline plus at least one real non-YouTube video page hover/play/full-zoom; verify direct `.mp4`, `.webm`, audio-only, HLS, album rules unchanged; verify no DNR rule leakage after all runs.
4. Only after all gates green: bump version/notes, rebuild Chrome/Firefox zips, release.

## 5. Risks / open items (tracked)
- **YouTube client fragility:** VISIONOS may change/require PO tokens/login; own rule must fall back gracefully and be easy to update (versioned marker + tests). No dependence on base.js/parseunthrottle.
- **Auto-dub policy:** recommended skip AI auto-dub for automatic selection; confirm owner preference if English auto-dub should win over Russian original on LXYMa/kBGq videos.
- **MP4/HD coverage:** H.264/AAC adaptive MP4 is available on tested public videos; some videos may only expose VP9/AV1/WebM or HLS. First pass uses MP4/AAC; if unsupported fall back to existing single-URL. Optional later WebM/VP9 support only if tested.
- **Memory / buffer cap:** distant seek passed; need segment eviction and concurrency cap before release; do not cache whole 734 MB video in memory.
- **Firefox DNR/scoping and MSE-in-overlay:** not yet live-verified in Firefox; Phase 2/5 gate.
- **DNR rule cleanup under crash/SW restart:** startup sweep + disarm paths required; test positive/negative control.
- **Descriptor transport size:** URLs are large; verify caption/extension-item storage + resolve cache size/escaping; keep marker explicit and parse before caption stripping.

## 6. Probe inventory added in this pass
- `.unlazy/youtube-rule-audiotest.mjs/.log`
- `.unlazy/youtube-audio-policy-mse.mjs/.log`
- `.unlazy/youtube-mse-seek-autoplay.mjs/.log`
- `.unlazy/youtube-dnr-tabscope.mjs/.log`
- `.unlazy/youtube-csp-isolated-probe.mjs/.log`
- `.unlazy/youtube-local-mse-debug.mjs/.log` (background-tab/sourceopen diagnostic)
- `.unlazy/ff-mse-steps.json`, `.unlazy/ff-mse-fixture/`, `.unlazy/ff-mse-probe.log`
- `.unlazy/youtube-baseline-upstream.log` (existing probe rerun baseline)
