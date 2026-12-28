# 🚀 Imagus Mass Download Mod (MV3 Version)

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-green.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

TL;DR: This is a deeply modified version of the **Imagus** extension, rebuilt for the modern **Chrome Manifest V3** standard. Beyond the core "hover-to-enlarge" functionality, this mod introduces a powerful toolkit for bulk media downloading.

> **⚠ Experimental:** The mass-download subsystem is under active development. It is delivered as an unpacked overlay on top of Imagus Reborn and may receive breaking changes between versions — test before relying on it for critical use.

> **Note:** The `mv3-version` branch is the current development line for the Manifest V3 overlay, rebuilt on top of Imagus Reborn to comply with Google Chrome's latest security and performance requirements.

## Key Features
Core:
Enlarges thumbnails and shows images/videos when hovering over links.
▪ An extensible set of rules for getting images, media or other content with higher resolution.
▪ A list of user-defined rules to block/allow the extension to work on specific sites.

Mod:
- **Advanced Mass Download:** A completely redesigned two-phase algorithm scans the page, validates URLs in the background, and uses heuristics to find the best quality media, ensuring more accurate and reliable downloads.
- **Album handling:** the mass scan can save only the visible items, the visible items plus the pages of the gallery you are in (as far as its site rule expands them), or every gallery reachable from the page. Choose it in **Options → Mass Download → Album handling** or the popup's **Albums** selector.
- **Gallery detection (experimental):** when no site rule matches a thumbnail's linked page URL, follow its page and use its media as an album. Hover follows one page per deliberate hover; the mass scan follows linked pages up to **Max gallery pages per scan** (0 = all). Site rules take priority; off by default.
- **Gallery Save:** Open Imagus' gallery grid, tick items with checkboxes or click **Select all**, then click **Save Selected (N)** or **Save All** — cells carry proven full-size URLs; links without a preview yet are resolved through the engine automatically.
- **Save Whole Album (Ctrl+Shift+S / D):** save every item of the active hover/Full Zoom album directly without opening Gallery Mode. The toolbar **D** button appears only when the active item belongs to an album; both the hotkey and the button are rebindable in **Options → Shortcuts**.
- **Copy URL Button (C):** The hover-popup toolbar has a **C** button (upstream 9.6): one click copies the current media URL, a double click copies the whole album as clean URLs (one per line, no `data:` URIs). The classic **Ctrl+C** double-press still copies the hovered item's *title text* — unlike upstream, this behavior was deliberately kept (upstream users filed [issue #144](https://github.com/hababr/Imagus-Reborn/issues/144) after losing it).
- **Quick Start Hotkey:** Press `Ctrl+Q` to instantly start the mass download process on the current page (default binding; rebind it in **Options → Shortcuts**). The old hidden `Shift+Q` duplicate is gone — bind it manually in the shortcuts editor if you want it.
- **Persistent Progress UI:** A dedicated tab opens to show the real-time progress of all downloads. It provides detailed stats on completed, pending, failed, and skipped files.
- **Powerful Pre-download Filtering:** To avoid downloading unwanted content, the mod includes a robust filtering system:
  - **Pre-scan Filtering:** In-page filtering of invisible elements and elements matching excluded keywords *before* the main scan, significantly improving performance on large pages.
  - **Excluded Keywords (CSS/Text):** Configure a comma-separated list of words to skip elements whose text/alt/title or URL matches them (e.g., "avatar", "profile").
  - **Filter by Type & Size:** Automatically skips common UI image types and checks file sizes before downloading to avoid tiny images or videos. These values are configurable.
- **Hotlink Protection (Referer-Retry):** when a CDN rejects the resolution/download with 403, the worker asks the initiating tab for the same page (same-origin, cookies + Referer); 429/503 answers are marked rate-limited and are not retried as a burst.
- **Operation Control:** The download process can be fully canceled at any time. Failed or canceled downloads can be retried individually from the progress page.
- **Download Diagnostics:** The progress tab can export a text log of every item (content type, file size, HTTP status, filter method, HD flag, source) along with session statistics and active settings — useful for debugging blocked or skipped downloads.
- **Firefox build:** a mirrored `src-mv3-overlay-firefox` tree ships the same feature set for Firefox 136+ (see installation below). Firefox support is real only from **v2026.8.20.9** — earlier overlay releases shipped a background that died on load, so the extension did nothing there. Current version: **v2026.12.29.1** (re-base on upstream Imagus Reborn v2026.12.25 + 12.28 cursor/grants backports).

## 🛠 Installation (Developer Mode)

Since this mod uses custom enhancements, it must be installed manually via Developer Mode:

**Quick install:** Download the latest release from [Releases](https://github.com/Sucotasch/Imagus-Mass-Download-Mod/releases/latest), extract, and load `src-mv3-overlay` as unpacked extension.

**Or clone from source:**

1. Clone this repository or download the ZIP for the `mv3-version` branch.
2. Navigate to `chrome://extensions/` in your browser.
3. Enable **"Developer mode"** in the top-right corner.
4. Click the **"Load unpacked"** button.
5. Select the **`src-mv3-overlay`** folder from the downloaded project directory.

The extension is now installed and ready to use.

### Firefox (136+)

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **"Load Temporary Add-on..."** and pick `src-mv3-overlay-firefox/manifest.json`.
3. When prompted on the extension settings page, grant the optional **userScripts** permission — without it the extension silently does not work.
4. Temporary add-ons are removed when Firefox closes; repeat step 2 for a new session.

## Usage
Pin the extension button on the Chrome toolbar, open a page with images or videos, click the button, and use **Download All Media** in the popup. After starting the bulk download, a new tab with progress, statistics, and controls opens. Filtering options are in the settings page under **Preferences → Mass Download** (open it via **More options…** in the popup or the **Options** context-menu item).

---

### 👨‍💻 About
Based on the original [Imagus](https://github.com/Zren/chrome-extension-imagus) core and [Imagus Reborn](https://github.com/hababr/Imagus-Reborn) manifest v3 version.  
This community-driven modification focuses on feature expansion and long-term compatibility with the Chrome Extension SDK.


# Long read:

# 🚀 Imagus Mass Download Mod (MV3 Version)

## Technical Documentation & User Guide

---

# 📑 Table of Contents / Оглавление

1. [Overview / Обзор](#overview--обзор)
2. [Key Features / Ключевые функции](#key-features--ключевые-функции)
3. [Architecture / Архитектура](#architecture--архитектура)
4. [Mass Download Algorithm / Алгоритм массовой загрузки](#mass-download-algorithm--алгоритм-массовой-загрузки)
5. [Installation / Установка](#installation--установка)
6. [Configuration / Настройка](#configuration--настройка)
7. [Usage Examples / Примеры использования](#usage-examples--примеры-использования)
8. [Troubleshooting / Решение проблем](#troubleshooting--решение-проблем)

---

# English Version

## Overview 📋

**Imagus Mass Download Mod** is a community-modified version of the Imagus Chrome extension, rebuilt for **Manifest V3** compliance. Beyond the core "hover-to-enlarge" functionality, this mod introduces a powerful toolkit for **bulk media downloading** from web pages.

| Attribute | Value |
|-----------|-------|
| **Base Project** | Imagus (Zren/chrome-extension-imagus) |
| **MV3 Port** | Imagus Reborn (hababr/Imagus-Reborn) |
| **Current Branch** | `mv3-version` |
| **License** | MIT |
| **Browsers** | Google Chrome (Chromium-based), Mozilla Firefox 136+ |
| **Manifest Version** | V3 |

---

## Key Features 🔑

### Core Imagus Functionality
- **Hover-to-Enlarge**: Automatically enlarges thumbnails and shows images/videos when hovering over links
- **Extensible Rules**: Configurable sieves for getting higher resolution media from different websites
- **Site Filtering**: User-defined rules to block/allow the extension on specific sites

### Mass Download Mod Features

| Feature | Description |
|---------|-------------|
| **Two-Phase Download Algorithm** | Scans page → Validates URLs → Selects best quality → Downloads |
| **Album Handling** | Visible only / visible + the open gallery's pages / every gallery reachable from the page (mass scan only) |
| **Gallery Detection** | Experimental (off by default): when no site rule matches the thumbnail's linked page URL, follow that page and use its media as an album; bounded in the mass scan by Max gallery pages per scan |
| **Gallery Save** | Checkboxes in the gallery grid: **Select all**, **Save Selected (N)**, **Save All** |
| **Save Whole Album** | `Ctrl+Shift+S` or toolbar **D** saves the whole active album without opening Gallery Mode (rebindable in **Options → Shortcuts**) |
| **Quick Start Hotkey** | `Ctrl+Q` instantly starts mass download on current page |
| **Persistent Progress UI** | Dedicated tab shows real-time download statistics |
| **Pre-download Filtering** | Filter by type, size, and excluded keywords before downloading |
| **Hotlink Protection** | 403 resolution retried through the initiating tab; 429/503 is rate-limited, not retried as a burst |
| **Circuit Breaker Protection** | Auto-disables validation on high failure rates (>70%) |
| **Operation Control** | Pause/Resume, Cancel All, Retry failed rows individually |

---

## Architecture 🏗

### Component Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                     CHROME BROWSER                              │
├─────────────────────────────────────────────────────────────────┤
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────────────┐  │
│  │   Content   │    │  Service    │    │      Options        │  │
│  │   Script    │◄──►│   Worker    │◄──►│        UI           │  │
│  │ (content.js)│    │(service.js) │    │  (options.html)     │  │
│  └─────────────┘    └─────────────┘    └─────────────────────┘  │
│         │                  │                      │              │
│         │                  │                      │              │
│         ▼                  ▼                      ▼              │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────────────┐  │
│  │   Page DOM  │    │  Download   │    │   Progress Tab      │  │
│  │   Scanner   │    │   Queue     │    │ (download-progress) │  │
│  └─────────────┘    └─────────────┘    └─────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

### File Structure

```
src-mv3-overlay/
├── manifest.json              # Extension manifest (MV3)
├── background/
│   ├── async_transform.js     # Async rule transform helper (acorn)
│   └── service.js             # Service Worker + mass-download helpers
├── content/
│   ├── content.js             # Content script (PVI + inline mass-download patches)
│   ├── async_request.js       # Async-sieve request helper
│   ├── main_world.js          # Page-world bridge
│   ├── youtube-mse.js         # YouTube MSE preview/remux glue
│   ├── content.css
│   └── styles.css
├── mass-download/
│   ├── service-init.js        # Global variables (queues, stats)
│   ├── service-core.js        # Filter, download, progress, groups
│   ├── md-dnr.js              # Declarative Net Request Referer rules
│   └── content-block.js       # Reference copy of content.js patch blocks
├── common/
│   └── app.js                 # Shared utilities (Port, readCfg)
├── options/
│   ├── options.html / options.js / options.css / options-init.js
│   ├── popup.html / popup.js  # Toolbar popup
│   ├── download-progress.html / download-progress.js
│   └── SieveUI.js             # Rule editor component
├── offscreen/
│   ├── offscreen.html
│   └── offscreen.js
├── data/
│   ├── defaults.json          # Default configuration
│   └── sieve.json             # Media extraction rules
├── vendor/
│   ├── mp4box.all.js          # MP4Box.js for YouTube remux
│   └── LICENSE-mp4box.txt
├── lib/
│   ├── ace/                   # Code editor library
│   ├── acorn.min.js
│   ├── beautify.min.js
│   └── videojs_mod.js / videojs_mod.css
└── _locales/                  # UI translations
```

### Message Passing Flow

```
User Action → Content Script → Service Worker → Storage/Network
     │              │                │              │
     │              │                │              ▼
     │              │                │        chrome.storage
     │              │                │              │
     │              ▼                ▼              │
     │         chrome.runtime       fetch()        │
     │              │                │              │
     └──────────────┴────────────────┴──────────────┘
                    Response Flow
```

---

## Mass Download Algorithm 🔄

### Two-Phase Architecture

#### Phase 1: Collection (Content Script)
```javascript
1. Scan DOM for all <img>, <video>, <a> elements (plus [onclick]/button probes)
2. Match URLs against Imagus sieves via simulated hovers (monkey-patched capture)
3. Group media by visual area/source link
4. Send URL arrays to background for validation
5. Immediately process single URLs through existing pipeline
```

#### Phase 2: Validation (Background Service Worker)
```javascript
// Location: service.js (filterQueue processing)
1. Receive URL arrays from content script
2. Apply heuristic scoring algorithm
3. Validate URLs via HEAD/fetch requests
4. Select best URL per group (quality + size)
5. Return selected URLs to download pipeline
```

### Heuristic Scoring System

| Factor | Points | Description |
|--------|--------|-------------|
| Media Extension | +50 | .jpg, .png, .mp4, .webm, etc. (checked on the URL without `?query`/`#frag`) |
| Dimensions in URL | +30 | Based on width × height / 10000 |
| Quality Keywords | +20 | "original", "full", "hd", "master" |
| Negative Keywords | -20 | "thumb", "small", "sample", "preview", "mini" |
| HTTPS Protocol | +5 | Secure connection preferred |
| Clean URL | +10 | No query parameters |
| Script URLs | -15 | .php, .asp, .jsp, .cgi, .do |

> The `sample` penalty is deliberate: some sites mark the *downscaled* sample with `#`
> (`low_quality_first`), so a naive "`#` first" tiebreak would pick the sample over
> the full-size original. HD preference only applies within one quality class.

### Circuit Breaker Pattern

```
┌─────────────────────────────────────────────────────────┐
│                  CIRCUIT BREAKER                        │
├─────────────────────────────────────────────────────────┤
│  Trigger: ≥8 recent failures OR failure rate > 70%     │
│  Sliding Window: Last 10 attempts tracked              │
│  Recovery: Auto-re-enable after 30,000ms timeout       │
│  Fallback: Heuristic-only selection when triggered     │
└─────────────────────────────────────────────────────────┘
```

### Performance Safeguards

| Protection | Value | Purpose |
|------------|-------|---------|
| URL validation timeout | 1500 ms | Max time per candidate HEAD/GET probe (group path) |
| Fallback GET timeout | 3000 ms | Default per-request timeout in the filter queue |
| Filter chunking | 100 elems / 50 ms | Keeps the page responsive during DOM pre-filter |
| Inter-element pause | 150 ms | Breathing room between resolved items |
| Concurrency (filters) | 5 | Parallel URL validation requests |
| Concurrency (downloads) | 3 | Parallel `chrome.downloads` |
| GET-fallback body cap | 10 MB | Validation downloads never read more than this |
| Download watchdog | 5 min | A stuck download slot is force-released |
| Circuit breaker window | last 10 / ≥8 fails or >70% | Heuristic-only fallback for 30 s |

---

## Installation 📥

### Prerequisites
- Google Chrome 120+ / Mozilla Firefox 136+ (Manifest V3 support)
- Developer Mode enabled (Chrome) / `about:debugging` access (Firefox)

### Step-by-Step Installation

```bash
# 1. Clone the repository
git clone https://github.com/Sucotasch/Imagus-Mass-Download-Mod.git
cd Imagus-Mass-Download-Mod

# 2. Checkout the MV3 branch
git checkout mv3-version
```

### Chrome Extension Loading

1. Navigate to `chrome://extensions/`
2. Enable **"Developer mode"** (top-right toggle)
3. Click **"Load unpacked"**
4. Select the **`src-mv3-overlay`** folder
5. Extension is now active ✓

### Firefox Extension Loading

1. Navigate to `about:debugging#/runtime/this-firefox`
2. Click **"Load Temporary Add-on..."**
3. Select **`src-mv3-overlay-firefox/manifest.json`**
4. Grant the optional **userScripts** permission when the settings page asks
5. Note: temporary add-ons are removed when Firefox closes ✓

### Verification

```
✓ Extension icon appears in toolbar
✓ Right-click context menu shows Imagus options
✓ Ctrl+Q triggers mass download on any page
```

---

## Configuration ⚙

### Accessing Settings

1. Click the extension icon in the toolbar.
2. In the popup, **Download All Media** starts a scan; the **Albums** selector chooses the album handling mode for the next scan, and **More options…** opens the settings page. You can also right-click the toolbar icon and choose **Options**.
3. The settings page has these tabs: **Preferences**, **Shortcuts**, **Sieve**, **Grants**, **Info**.
   - **Preferences** contains the general Imagus settings, including the **Mass Download** section
   - **Shortcuts** contains the rebindable hotkeys
   - **Sieve** contains the site media extraction rules (the rule editor)

### Key Configuration Options

#### Mass Download Settings (`da` namespace in `defaults.json`)

These controls are in **Options → Mass Download**:

| Setting | Default | Description |
|---------|---------|-------------|
| Max Concurrent Filters | 5 | Parallel HEAD/GET validation requests |
| Max Concurrent Downloads | 3 | Parallel `chrome.downloads` downloads; set 1 to save in page order |
| Min Image Size (KB) | 45 | Skip images smaller than this; 0 disables the limit |
| Min Video Size (MB) | 2 | Skip videos smaller than this; 0 disables the limit |
| Excluded Extensions | `.svg, .ico, .gif` | Skip these file types (matched by MIME and/or URL extension) |
| Excluded Keywords (CSS/Text) | ad, banner, icon, logo, avatar, profile, user | Skip elements whose text/alt/title or URL matches one of these words |
| Download Unknown Types | true | Download files with an unknown MIME type |
| Resolution Timeout (s) | 8 | Max time for a site rule to resolve a preview (minimum 3; also the generic page-fetch timeout) |
| Show Progress Tab | true | Auto-open the progress tab on scan start |
| Max Progress Records | 100 | Limit rows kept in the progress list |
| Warn before downloading held album images above N (0 = never) | 200 | Ask before downloading held album images when there are more than N |
| Album handling | Visible + this gallery | Mass-scan album scope: **Visible only**, **Visible + this gallery**, or **All galleries on the page** |
| Gallery detection (experimental) | false | Off by default: when no site rule matches a thumbnail's linked page URL, follow that page and use its media as an album |
| Max gallery pages per scan | 0 (all) | Discovery budget for Gallery detection in the mass scan; only new page fetches count |

These values live under the `"da"` key in `data/defaults.json`:

```json
"da": {
    "maxConcurrentFilters": 5,
    "maxConcurrentDownloads": 3,
    "minImageSize": 45,
    "minVideoSize": 2,
    "excludedExtensions": ".svg, .ico, .gif",
    "excludedKeywords": "ad, banner, icon, logo, avatar, profile, user",
    "downloadOnUnknown": true,
    "resolutionTimeout": 8,
    "albumMode": "current",
    "genericAlbums": false,
    "genericScanCap": 0,
    "showProgressTab": true,
    "maxProgressRecords": 100,
    "albumConfirmMin": 200
}
```

### Sieve Rules Editor

The **Sieve** tab includes an embedded **Ace Editor** for modifying site rules:

1. Open **Options → Sieve**
2. Select a rule or click **+** (tooltip **New rule**) to create one; use the pencil icon (tooltip **Rename rule**) to rename it
3. Edit the rule fields (`link`, `url`, `res`, `img`, `to`, `note`); JavaScript bodies in `res`/`url`/`to` start with `:` and are edited in Ace
4. Click **Save** to apply

### Sieve Update Source

The URL used for sieve updates is configurable:

1. Open **Options → Sieve**
2. Click the **≡** button (tooltip **Details**) in the top toolbar of the rule list
3. In the revealed panel, set **Sieve repository URL (GitHub raw or jsDelivr mirror)** and keep **Automatically update Sieve** checked for weekly updates
4. Click **Save**

Weekly automatic updates use this URL. If GitHub returns HTTP 429 (rate limit), the extension automatically falls back to the jsDelivr mirror of the same repository.

Example Sieve Rule (JSON rule entry):
```json
{
    "Example": {
        "link": "^example\\.com/thumb/(\\d+)\\.jpg",
        "to": "https://example.com/full/$1.jpg"
    }
}
```

<a id="optional-youtube-rule"></a>
### Optional YouTube Rule with Sound (Manual)

This build keeps the MSE YouTube runtime, but the `_YOUTUBE` rule is **not installed automatically** any more. YouTube links use the standard remote `YOUTUBE` rule unless you add an optional `_YOUTUBE` rule yourself. Two variants are provided below:

- **Combined (recommended):** based on the rich remote `YOUTUBE` rule (thumbnail sidebar/description/rating, HLS/Embed, order options) with the silent native slot replaced by the MSE video+audio preview when available. If the MSE helper is unavailable, it falls back to the standard rich album.
- **Minimal MSE-only:** thumbnail + one MSE video item with sound and 720p+ remux Save.

**How to add:** open **Options → Sieve**, use the **Import** button (**↓**, tooltip **Import**) to paste the JSON object from below (or import it from a file), then click **Save**. To create it manually, click **+** (**New rule**), rename the rule to **`_YOUTUBE`** (leading underscore), fill the `link`/`url`/`res`/`img` fields from the JSON, and save. A key starting with `_` is preserved across remote sieve updates and is not overwritten by the repository. Use only one `_YOUTUBE` rule; replace the minimal one with the combined one (or vice versa) if you switch.

**How to delete or disable:** open **Options → Sieve**, disable the `_YOUTUBE` rule with **Ø** (tooltip **Disable/enable rule**) or delete it with **-** (tooltip **Remove rule**), then click **Save**. The standard remote `YOUTUBE` rule resumes automatically. If you upgraded from v2026.12.23.1 or earlier, an old generated `_YOUTUBE` may still be stored in your profile: remove or replace it manually using these instructions.

**Updates:** manual rules are not updated automatically. This README is the reference copy; if the rule changes, replace it manually. The combined rule is a manual fork of the standard `YOUTUBE` layout (base: remote rule updated 2026-12-15) and does not receive remote updates. It works only with this extension's MSE support (MSE preview + remux Save); the minimal rule will not work in upstream Imagus or other extensions.

**Combined `_YOUTUBE` rule (rich features + MSE sound):**

<!-- YOUTUBE_COMBINED_RULE_START -->
~~~json
{
    "_YOUTUBE": {
        "link": "^(?:(?:(?:(?:\\w+\\.)?[yY][oO][uU][tT][uU][bB][eE](?:-nocookie|kids)?\\.com|youtube\\.googleapis\\.com)/(?:.*?\\#/)?(?:(?:(?:v|embed|(?:liv)?e|shorts)/(?!videoseries|live_stream))|(?:(?:(?:watch|movie)(?:_popup)?(?:\\.php)?/?)?(?:\\?|\\#!?)(?:.*?[&;])??v=)))|youtu\\.be/)([0-9A-Za-z_-]{11})(?:\\?(thumb\\b))?(?:[?&](?:star)?t=(\\d+(?:\\.\\d+)?)s?)?(?:&end=(\\d+(?:\\.\\d+)?)s?)?.*$",
        "url": ": (() => { var disable_on_thumbs = true, disable_on_links = false, disable_on_iframe = true; const n = this.node; if (!this.styleAdded) { const style = document.createElement(\"style\"); style.textContent = ` .ytLockupMetadataViewModelTitle span[role=\"text\"] { pointer-events: none; } `; document.head.appendChild(style); this.styleAdded = true; } if ( disable_on_iframe && n.IMGS_TRG?.localName === 'iframe' || disable_on_links && !n.IMGS_TRG && n.nodeName !== 'IMG' || disable_on_thumbs && (/\\/embed\\/[\\w-]{11}\\?thumb\\?/.test(n.href) || n.id === \"thumbnail\" || this.TRG.matches?.(` .ytd-thumbnail, .ytd-thumbnail-overlay-time-status-renderer, .ytd-thumbnail-overlay-hover-text-renderer, .ytd-thumbnail-overlay-toggle-button-renderer, .ytp-ce-covering-overlay, .ytp-modern-videowall-still-image, .ytLockupViewModelContentImage, .yt-lockup-view-model__content-image `) || this.TRG.closest?.('.ytThumbnailViewModelHost, #thumbnail-container') ) || (n.id !== 'title' && n.id !== 'video-title' && this.TRG.matches(` shreddit-embed, .progress, [class*=\"ytp-impression-link\"], .ytp-youtube-button.ytp-button.yt-uix-sessionlink, .ytp-title-link.yt-uix-sessionlink, .ytd-badge-supported-renderer, .ytd-playlist-panel-video-renderer, .ytd-macro-markers-list-item-renderer, .ytd-structured-description-playlist-lockup-renderer, .ytd-structured-description-video-lockup-renderer, .ytd-video-meta-block, .ytd-compact-movie-renderer, .ytd-compact-video-renderer, .ytp-modern-videowall-still, .ytp-modern-videowall-still-info-content, .yt-simple-endpoint.ytd-comment-view-model, .ytThumbnailBottomOverlayViewModelHost, .ytThumbnailBottomOverlayViewModelBadgeContainer, ytrb-likes, ytrb-dislikes, ytrb-bar, ytrb-no-rating, YTD-BADGE-SUPPORTED-RENDERER, .ytp-ce-video-duration, .ytp-modern-videowall-still-info-author, .ytp-modern-videowall-still-view-count-and-date-info, .ytp-modern-videowall-still-info-duration, yt-simple-endpoint `) || this.TRG.closest?.(`.sponsorThumbnailLabel, .ytp-cued-thumbnail-overlay, .ytThumbnailHoverOverlayToggleActionsViewModelHost, .ytp-chrome-bottom, ytmusic-menu-navigation-item-renderer`) ) ) { this.TRG.IMGS_c = true; throw 'Imagus: ignore element'; } return 'https://www.youtube.com/embed/' + $[1] + '?' + $[2] + '&' + $[3] + '&' + $[4] })()",
        "res": ":\n/*IMAGUS_ASYNC*/\n// IMAGUS_YT_MSE_COMBINED_V1 (2026-12-26; base remote YOUTUBE 2026-12-15; guards playabilityStatus, keeps MSE fallback)\n// config options\nvar config = {\n  // change the display order of the image/videos by using 1, 2, 3, or 4. disable with 0\n  order: {\n    \"thumb\": 1,\n    \"native (360p)\": 2, // Shows silent MP4 video.\n    \"hls (1080p/4K)\": 3,\n    \"embed (360p-1080p)\": 4\n  },\n  returnDislikes: true, // get dislikes and rating from ReturnYouTubeDislike.com\n  useSidebar: true, // show description at the left of the thumbnail (Requires either thumbVideoInfo, nativeVideoInfo, or both to be set to true)\n  useSmallerThumbnail: false, // use lower resolution thumbnail\n  thumbVideoInfo: true, // display sidebar or detailed caption on thumbnail\n  nativeVideoInfo: false, // display sidebar or detailed caption on native player\n  nativeVideoTopComments: true, // display top comments with mp4 video\n  showVerticalThumbnail: true // true shows vertical thumbnails on vertical videos\n}\n\nfallback = (error) => {\n  var items = [];\n  if (__ytMseItem) {\n    if (__ytMseThumb) items.push(__ytMseThumb);\n    items.push(__ytMseItem);\n  } else if (typeof thumbnail === 'string' && thumbnail) {\n    items.push([thumbnail, typeof title === 'string' ? title : '']);\n  }\n  items.push(['', `<imagus-extension type=\"iframe\" url=\"https://youtube.com/embed/${$[1]}?${timeParam}\"></imagus-extension>${error || ''}`]);\n  this.TRG.IMGS_ext_data = items;\n  return { loop: 'imagus://extension' }\n}\n\n// Optional audio+video MSE item: requires this extension's content/background support.\n// When MSE is unavailable (e.g. upstream Imagus or another extension), the rich\n// standard album below is returned unchanged (native MP4 is video-only, TAB = audio).\nvar __ytMseItem = null, __ytMseThumb = null;\ntry {\n  var __ytMseRes = await (async function mdYtMseRuleBody($) {\n    const videoId = $[1];\n    if (!videoId) return \"\";\n    const resp = await this.mdYtPlayer(videoId);\n    if (!resp || !resp.ok || !resp.player) return \"\";\n    const o = resp.player;\n    if (o.playabilityStatus?.status !== \"OK\") return \"\";\n\n    const ad = o.streamingData?.adaptiveFormats || [];\n    const isAvcMp4 = (f) => !!(f && f.url && /^video\\/mp4/i.test(f.mimeType || \"\") && /avc1/i.test(f.mimeType || \"\"));\n    const isAacMp4 = (f) => !!(f && f.url && /^audio\\/mp4/i.test(f.mimeType || \"\") && /mp4a/i.test(f.mimeType || \"\"));\n    const hasRanges = (f) => !!(f && f.url && f.initRange && f.indexRange);\n    const mediaRes = (f) => {\n        const w = Number(f.width) || 0, h = Number(f.height) || 0;\n        return w && h ? Math.min(w, h) : (h || w || 0);\n    };\n    const supported = (f) => {\n        try { return typeof MediaSource === \"undefined\" || MediaSource.isTypeSupported(f.mimeType); }\n        catch (_) { return true; }\n    };\n    const rankAudio = (a, b) => {\n        const ad = a.isDrc ? 1 : 0, bd = b.isDrc ? 1 : 0;\n        if (ad !== bd) return ad - bd;\n        const as = supported(a) ? 0 : 1, bs = supported(b) ? 0 : 1;\n        if (as !== bs) return as - bs;\n        const at = a.isDrc || a.xtags ? 1 : 0, bt = b.isDrc || b.xtags ? 1 : 0;\n        if (at !== bt) return at - bt;\n        return (b.bitrate || 0) - (a.bitrate || 0);\n    };\n\n    const videos = ad.filter((f) => isAvcMp4(f) && hasRanges(f))\n        .sort((a, b) => mediaRes(b) - mediaRes(a) || (b.bitrate || 0) - (a.bitrate || 0));\n    const audios = ad.filter((f) => isAacMp4(f) && hasRanges(f));\n    if (!videos.length || !audios.length) return \"\";\n\n    // Preview: highest AVC <=720p (fall back to the lowest available so a\n    // video that only exposes larger renditions can still preview).\n    const previewV = videos.find((f) => mediaRes(f) <= 720) || videos[videos.length - 1];\n    // Save: >=720p and <=1080p; highest first (1080p, then 720p). No silent or\n    // sub-720p save target is produced.\n    const downloadV = videos.find((f) => {\n        const r = mediaRes(f);\n        return r >= 720 && r <= 1080;\n    }) || null;\n    if (!previewV) return \"\";\n\n    // Group audio formats by track, pick the best usable format per track.\n    const groups = new Map();\n    for (const f of audios) {\n        const tr = f.audioTrack || null;\n        const id = tr?.id || \"(no-track)\";\n        let g = groups.get(id);\n        if (!g) {\n            g = { id, track: tr, format: f, isAuto: !!tr?.isAutoDubbed, isDefault: !!tr?.audioIsDefault, name: tr?.displayName || \"\" };\n            groups.set(id, g);\n        }\n        if (rankAudio(f, g.format) < 0) g.format = f;\n        if (tr?.audioIsDefault) g.isDefault = true;\n        if (tr?.displayName) g.name = tr.displayName;\n    }\n    const allGroups = [...groups.values()];\n    const nonAuto = allGroups.filter((g) => !g.isAuto);\n    const norm = (s) => String(s || \"\").toLowerCase();\n    let prefs = [];\n    try {\n        prefs = (navigator.languages && navigator.languages.length ? [...navigator.languages] : [navigator.language || \"en\"]).map(norm);\n    } catch (_) { prefs = [\"en\"]; }\n    const trackCode = (g) => norm(g.id).replace(/\\.\\d+$/, \"\");\n    const matchLang = (g, p) => {\n        if (!g.track) return false;\n        const code = trackCode(g), prim = code.split(\"-\")[0], pp = p.split(\"-\")[0];\n        if (code === p || prim === pp) return true;\n        const name = norm(g.name);\n        return name === p || name.startsWith(p + \" \") || name.startsWith(pp + \" \") || name.includes(\"(\" + pp);\n    };\n    const pickFrom = (pool) => pool.slice().sort((a, b) =>\n        (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || rankAudio(a.format, b.format))[0];\n\n    // Hard rule: browser-language track among non-auto-dubs, then original/\n    // default non-auto-dub, then any non-auto-dub, then matching auto-dub,\n    // then any available audio. Never returns \"silence\" when audio exists.\n    let aud = null;\n    for (const lang of prefs) {\n        const m = nonAuto.filter((g) => matchLang(g, lang));\n        if (m.length) { aud = pickFrom(m); break; }\n    }\n    if (!aud) {\n        const def = nonAuto.filter((g) => g.isDefault || /original/i.test(g.name));\n        if (def.length) aud = pickFrom(def);\n    }\n    if (!aud && nonAuto.length) aud = pickFrom(nonAuto);\n    if (!aud) {\n        for (const lang of prefs) {\n            const m = allGroups.filter((g) => matchLang(g, lang));\n            if (m.length) { aud = pickFrom(m); break; }\n        }\n    }\n    if (!aud && allGroups.length) aud = pickFrom(allGroups);\n    if (!aud) return \"\";\n\n    const metaFmt = (f) => {\n        const tr = f.audioTrack || null;\n        return {\n            url: f.url,\n            mime: f.mimeType,\n            itag: f.itag,\n            bitrate: f.bitrate || 0,\n            width: f.width || 0,\n            height: f.height || 0,\n            initRange: f.initRange,\n            indexRange: f.indexRange,\n            contentLength: f.contentLength,\n            approxDurationMs: Number(f.approxDurationMs) || 0,\n            audioTrack: tr ? {\n                id: tr.id || \"\",\n                displayName: tr.displayName || \"\",\n                audioIsDefault: !!tr.audioIsDefault,\n                isAutoDubbed: !!tr.isAutoDubbed\n            } : null,\n            isDrc: !!f.isDrc\n        };\n    };\n\n    const pv = metaFmt(previewV);\n    const av = metaFmt(aud.format);\n    const dv = downloadV ? metaFmt(downloadV) : null;\n    const title = o.videoDetails?.title || \"\";\n    const thumb = o.videoDetails?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || (\"https://i.ytimg.com/vi/\" + videoId + \"/hqdefault.jpg\");\n    const startTime = Math.max(0, Number(parseFloat($[3]) || 0) || 0);\n    const meta = {\n        kind: \"youtube-mse-v1\",\n        videoId,\n        title,\n        startTime,\n        durationMs: Number(pv.approxDurationMs || av.approxDurationMs || 0) || 0,\n        previewVideo: pv,\n        downloadVideo: dv && dv.itag !== pv.itag ? dv : null,\n        audio: av,\n        canSave: !!downloadV,\n        saveReason: downloadV ? \"\" : \"720p+ AVC MP4 with AAC audio is unavailable\"\n    };\n\n    let b64;\n    try { b64 = btoa(unescape(encodeURIComponent(JSON.stringify(meta)))); }\n    catch (_) { try { b64 = btoa(JSON.stringify(meta)); } catch (e) { return \"\"; } }\n\n    const caption = `<imagus-extension type=\"videojs-ytmse\" data=\"${b64}\"></imagus-extension>` + title;\n    const res = [[thumb, title], [pv.url + \"#mp4\", caption]];\n    return res;\n}).call(this, $);\n  if (__ytMseRes && __ytMseRes[1] && __ytMseRes[1][1] && String(__ytMseRes[1][1]).includes('<imagus-extension type=\"videojs-ytmse\"')) {\n    __ytMseItem = __ytMseRes[1];\n    if (__ytMseRes[0] && Array.isArray(__ytMseRes[0])) __ytMseThumb = __ytMseRes[0];\n  }\n} catch (__ytMseErr) { console.warn(\"Imagus YouTube MSE selector failed\", __ytMseErr); }\nif (config.order['embed (360p-1080p)'] && !config.order.thumb && !config.order['native (360p)'] && !config.order['hls (1080p/4K)']) return fallback()\n\nconst that = this;\nvar fL, fH, f = {},\n  g = false,\n  cipher, decsig, o, vo, mfr, ps, basejs, hls, player_param, visit_id = $._.match(/\"VISITOR_DATA\":\"([^\"]+)/)?.[1]\nvar x = new XMLHttpRequest\nwindow.imagusCache = window.imagusCache || {}\n\nvar timeParam = ($[3] ? 't=' + $[3] + ($[4] ? ',' + $[4] : '') + '&' : '')\nvar baseJsUrl = 'https://www.youtube.com' + JSON.parse($._.match(/\\\"[^\\\"]+player_[^\\\"]+\\/base.js[^\"]*\\\"/)[0])\nif (window.imagusCache[baseJsUrl]) {\n  basejs = window.imagusCache[baseJsUrl]\n} else {\n  try {\n    x.open('GET', baseJsUrl, false)\n    x.send()\n    basejs = x.responseText\n    window.imagusCache[baseJsUrl] = basejs\n  } catch (e) {\n    return fallback(this)\n  }\n}\n\nconst escapeRegExp = s => s.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')\nconst parseunthrottle = data => {\n  const helper = [/'use strict';(var [A-Za-z0-9_$]+=[\"'][^\\n]+?[\"']\\.split\\([\"'][^\\n]+?[\"']\\)),/.exec(data)?.[1] || /'use strict';(var [A-Za-z0-9_$]+=\\[.+?\\]),[A-Za-z0-9_$]{1,3}[;,]/s.exec(data)?.[1], /[\\n;,]((?:var [A-Za-z0-9_$]{1,3}=function.+?;\\n\\n?){5,})[A-Za-z0-9_$]{1,3}=function/s.exec(data)?.[1]].filter(Boolean).join('\\n')\n  const fnnameresult = /[A-Za-z0-9_$]=[A-Za-z0-9_$]\\[[A-Za-z0-9_$]\\[\\d+\\]\\]\\[[A-Za-z0-9_$]\\[\\d+\\]\\]\\|\\|null\\)&&\\([A-Za-z]=([^(]+?)(?:\\[(\\d+)\\])?\\([a-zA-Z0-9]\\)/.exec(data)\n  var fnname = fnnameresult[1]\n  if (fnnameresult[2]) fnname = new RegExp('var ' + escapeRegExp(fnname) + '\\\\s*=\\\\s*\\\\[(.+?)\\\\][,;]').exec(data)[1].split(',')[parseInt(fnnameresult[2])]\n  const _argnamefnbodyresult = new RegExp(escapeRegExp(fnname) + '=function\\\\(([^\\\\)]+)\\\\){(.+?return \\\\w(?:\\\\.join\\\\([^\\\\)]+|\\\\[[A-Za-z0-9_$]\\\\[\\\\d+\\\\]\\\\]\\\\([A-Za-z0-9_$]\\\\[\\\\d+\\\\])\\\\))};', 's').exec(data)\n  const [_, argname, fnbody] = _argnamefnbodyresult\n  return new Function([argname], helper + '\\n' + fnbody.replace(/if\\(typeof [a-zA-Z0-9\\$_]+===[^\\),;]+\\)return \\w;/, ''))\n}\ntry {\n  var unthrottle = window.imagusCache[baseJsUrl + '_unthrottle'] || parseunthrottle(basejs)\n  window.imagusCache[baseJsUrl + '_unthrottle'] = unthrottle\n} catch (e) {\n  console.error('Imagus: cannot parse unthrottle function. Error:', e)\n}\n\nfunction nt(s) {\n  var u = new URL(s)\n  var p = u.searchParams\n  var n = p.get('n')\n  if (!n) return s\n  p.set('n', unthrottle ? unthrottle(n) : '')\n  u.search = p.toString()\n  return u.toString()\n}\n\nconst getParam = (u = '') => {\n  try {\n    x.open('GET', 'https://www.youtube.com/' + u + '#youtube_pp', false)\n    x.send()\n    var param = x.responseText.match(/\"playerParams\":\"([^\"]+)\",\"playerExtra/)?.[1]\n    this._yt_player_param_ = param\n    return param\n  } catch (e) {\n    console.error('Failed to get player param', e)\n    return null\n  }\n}\nplayer_param = this._yt_player_param_\n\nconst api_key = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8'\nconst client_ver = '2.20211221.00.00'\nconst sigtime = Number(basejs.match(/signatureTimestamp\\s*:\\s*(\\d+)/)[1])\nconst vid = $[1]\n\nfunction player_response(embed) {\n  try {\n    x.open('POST', 'https://www.youtube.com/youtubei/v1/%70%6C%61%79%65%72?imagus&key=' + api_key, false)\n    x.setRequestHeader('Content-Type', 'application/json')\n    if (player_param) x.setRequestHeader('X-Goog-Visitor-Id', visit_id)\n    var data = {\n      context: {\n        client: {\n          clientName: 'WEB',\n          clientVersion: client_ver\n        }\n      },\n      videoId: vid,\n      playbackContext: {\n        contentPlaybackContext: {\n          signatureTimestamp: sigtime,\n          html5Preference: 'HTML5_PREF_WANTS'\n        }\n      },\n      contentCheckOk: true,\n      racyCheckOk: true\n    }\n    if (embed === 'agegate') data.context.client.clientScreen = 'EMBED'\n    if (embed === 'embed') data.context.client = { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' }\n    if (embed) data.context.thirdParty = { embedUrl: 'https://www.youtube.com/' }\n    if (player_param) data.params = player_param\n    x.send(JSON.stringify(data))\n    o = JSON.parse(x.responseText)\n    mfr = (o && o.microformat) || mfr\n    ps = o && o.playabilityStatus\n    return !!ps && ps.status === 'OK'\n  } catch (e) {\n    ps = { status: 'ERROR', reason: (e && e.message) || 'player response failed' }\n    return false\n  }\n}\n\nfunction video_response(embed) {\n  x.open('POST', 'https://www.youtube.com/youtubei/v1/%70%6C%61%79%65%72?imagus&key=' + api_key, false)\n  x.setRequestHeader('Content-Type', 'application/json')\n  if (player_param) x.setRequestHeader('X-Goog-Visitor-Id', visit_id)\n  var data = {\n    context: {\n      client: {\n        clientName: 'ANDROID',\n        clientVersion: '20.10.38',\n        userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',\n        osName: 'Android',\n        osVersion: '11',\n      }\n    },\n    videoId: vid,\n    playbackContext: {\n      contentPlaybackContext: {\n        signatureTimestamp: sigtime,\n        html5Preference: 'HTML5_PREF_WANTS'\n      }\n    },\n    contentCheckOk: true,\n    racyCheckOk: true\n  }\n  if (embed === 'agegate') data.context.client.clientScreen = 'EMBED'\n  if (embed === 'embed') data.context.client = { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' }\n  if (embed) data.context.thirdParty = { embedUrl: 'https://www.youtube.com/' }\n  if (player_param) data.params = player_param\n  try {\n    x.send(JSON.stringify(data))\n    vo = JSON.parse(x.responseText)\n    ps = o && o.playabilityStatus\n    return !!ps && ps.status === 'OK'\n  } catch (e) {\n    return false\n  }\n}\n\nfunction getDislikes(id) {\n  if (!config.returnDislikes) return \"\";\n\n  function apply(html, repeat = 1) {\n    let sp = that.DIV.querySelector(`#ds_${id}`);\n    if (sp) {\n      sp.innerHTML = html;\n      that.TRG.IMGS_ext_data[1][1] = that.TRG.IMGS_ext_data[1][1].replace(`<span id=\"ds_${id}\">`, '$&' + html);\n    } else if (repeat < 10) {\n      setTimeout(apply, 1000, html, repeat + 1);\n    }\n  }\n\n  fetch(`https://returnyoutubedislikeapi.com/Votes?videoId=${id}`)\n    .then(resp => resp.json()).then(dl => {\n      if (dl?.rating) {\n        var colorShift = Math.round(120 * Math.max(0, dl.rating - 3) / 2) // rates from 0 to 3 will be red; from 3 to 5: scale from red to green\n        var rateStyle = `background-color: hsl(${colorShift} 100% 31%); padding: 0 3px 0 1px; border-radius: 2px; color: white; line-height: 18px; display: inline-block`;\n        dl.rating = `<span style=\"${rateStyle}\">&#11088;${Math.round(dl.rating * 20 * 10) / 10}%</span>`;\n        apply(`Rating:\\t${dl.rating}  | &#128077;&#127995;${dl.likes?.toLocaleString()}  | &#128078;&#127995;${dl.dislikes?.toLocaleString()} <br>(by returnyoutubedislike.com)`);\n      }\n    });\n\n  return `<span id=\"ds_${id}\"></span>`;\n}\n\nconst prepResult = (res, content) => {\n  // hls\n  if (hls) res.push(['', `<imagus-extension type=\"videojs\" url=\"${hls}\"></imagus-extension>${title}`])\n  // embeded player\n  res.push(['', `<imagus-extension type=\"iframe\" url=\"https://youtube.com/embed/${$[1]}?${timeParam}\"></imagus-extension>`])\n\n  if (config.useSmallerThumbnail) res[0][0] = res[0][0].replace('maxresdefault', '0')\n\n  if (config.useSidebar) {\n    content = content.replace(/https?:\\/\\/[\\w\\.\\/?=&+@#\\-]+/g, '<a href=\"$&\" target=\"_blank\">$&</a>')\n    if (config.nativeVideoInfo && fL?.length) res.find(i => /\\.googlevideo\\.com\\/videoplayback\\?/.test(i[0]))[1] = `<imagus-extension type=\"sidebar\">${content}</imagus-extension>`\n    if (config.thumbVideoInfo) res.find(i => /\\.ytimg\\.com\\//.test(i[0]))[1] = `<imagus-extension type=\"sidebar\">${content}</imagus-extension>`\n  } else {\n    content = content.replace(/https?:\\/\\/[\\w\\.\\/?=&+@#\\-]+/g, '')\n    content = content.replace(/[\\s\\n]*\\n[\\s\\n]*/g, ' | ')\n    if (config.nativeVideoInfo && fL?.length) res.find(i => /\\.googlevideo\\.com\\/videoplayback\\?/.test(i[0]))[1] = content\n    if (config.thumbVideoInfo) res.find(i => /\\.ytimg\\.com\\//.test(i[0]))[1] = content\n  }\n  if (config.nativeVideoTopComments && config.order['native (360p)'] && fL?.length) res.find(i => /\\.googlevideo\\.com\\/videoplayback\\?/.test(i[0]))[1] = `<imagus-extension type=\"sidebar\">${getComments()}</imagus-extension>YouTube's made MP4 video with audio difficult to access. Press TAB to switch to the video's audio`\n  var orderSort = Object.entries(config.order).filter(i => i[1] > 0).sort((a, b) => a[1] - b[1]).map(i => i[0])\n  var ordered = orderSort.map(type => {\n    switch (type) {\n      case 'thumb':\n        return res[0]\n      case 'native (360p)':\n        return res[1] || res[2]\n      case 'hls (1080p/4K)':\n        return res[2] || res[1]\n      case 'embed (360p-1080p)':\n        return res[3] || res[2] || res[1]\n    }\n  })\n  ordered.length = res.length\n  ordered = ordered.filter(Boolean)\n  this.TRG.IMGS_ext_data = ordered\n  return { loop: 'imagus://extension' }\n}\n\nif (!player_param) {\n  for (let i of [null, 'embed', 'agegate'])\n    if (player_response(i)) break\n  if (ps && ['ERROR', 'LOGIN_REQUIRED'].indexOf(ps.status) != -1) player_param = getParam() || getParam('results?search_query=z')\n}\n\nif (player_param)\n  for (let i of [null, 'embed', 'agegate'])\n    if (player_response(i)) break\n\nif (ps && ['ERROR', 'LOGIN_REQUIRED'].indexOf(ps.status) != -1) return fallback('Failed to get thumbnail and video. Error: [' + ps.status + ', ' + ps.reason + ']. Using embed player as backup')\nif (!ps) return fallback('Failed to get YouTube player response. Using embed player as backup')\nif (!o || !o.videoDetails || !mfr || !mfr.playerMicroformatRenderer) return fallback('Failed to parse YouTube player response. Using embed player as backup')\n// [ps.errorScreen.playerErrorMessageRenderer.thumbnail.thumbnails[0].url, '[' + ps.status + ', ' + ps.reason + ']']\n\n//for (let i of [null, 'embed', 'agegate'])\n//  if (video_response(i)) break\n\nvar q = o.videoDetails,\n  r = mfr.playerMicroformatRenderer\nvar title = q.title,\n  lenSec = parseInt(q.lengthSeconds),\n  sText = r.title.simpleText,\n  thumbnail = r.thumbnail.thumbnails[0].url + '?noloop'\nvar ss = lenSec % 60,\n  mm = (lenSec - ss) / 60 % 60,\n  hh = (lenSec - ss - mm * 60) / 3600\nvar lenStr = (hh === 0 ? '' : hh + ':') + ('0' + mm).slice(-2) + ':' + ('0' + ss).slice(-2)\nvar rt = Number(q.averageRating)\nvar descr = [\n  `<h3>${title}</h3>`,\n  title !== sText && sText,\n  'Author:\\t<a href=\"//www.youtube.com/channel/' + q.channelId + '\" target=\"_blank\" style=\"color:white\">' + q.author + '</a>',\n  'Date:\\t' + (r.publishDate ? new Date(Date.parse(r.publishDate)).toLocaleString() : ''),\n  'Length:\\t' + lenStr,\n  'Views:\\t' + (q.viewCount | 0).toLocaleString(),\n  getDislikes(q.videoId),\n  '\\n' + q.shortDescription\n].filter(Boolean).join('\\n')\n\nif (ps.status !== 'OK') return fallback('Failed to get thumbnail and video. Error: [' + ps.status + ', ' + ps.reason + ']. Using embed player as backup')\n\nvar fs = vo?.streamingData?.formats||[]\n\nif (config.showVerticalThumbnail && fs?.[0]?.height > fs?.[0]?.width) {\n  try {\n    var oar_thumbnail\n    for (let i of ['default', '2']) {\n      oar_thumbnail = thumbnail.replace(/\\/maxres[^.]+(\\.[^?]+).*/, '/oar' + i + '$1')\n      x.open('HEAD', oar_thumbnail, false)\n      x.send()\n      if (x.status == 200) {\n        thumbnail = oar_thumbnail + '?noloop'\n        break\n      }\n    }\n  } catch (e) {}\n}\n\nfunction getComments() {\n  try {\n    let c, id\n    x.open('GET', 'https://www.youtube.com/watch?v=' + $[1], false)\n    x.send()\n    id = x.responseText.match(/\"continuationCommand\":{\"token\":\"([^\"]+)/)[1]\n    x.open('POST', 'https://www.youtube.com/youtubei/v1/next?prettyPrint=false', false)\n    x.send(`{\"context\":{\"client\":{\"clientName\":\"WEB\",\"clientVersion\":\"2.20251212.01.00\"},},\"continuation\":\"${id}\"}`)\n    c = JSON.parse(x.responseText).frameworkUpdates.entityBatchUpdate.mutations\n    c = c.flatMap(i => i.payload.commentEntityPayload || [])\n    return c.map(i => [i.author?.displayName + ' ' + i.properties?.publishedTime, i.properties?.content?.content, '&#128077;&#127995;' + (/\\d/.test(i.toolbar?.likeCountNotliked) ? i.toolbar.likeCountNotliked : 0) + (/\\d/.test(i.toolbar?.replyCount) ? ' | Replies: ' + i.toolbar.replyCount : '')].join('\\n')).join('\\n\\n')\n  } catch (e) {\n    return 'Error loading comments\\n' + e\n  }\n}\n\nif ((Number(config.order['hls (1080p/4K)']) > 0 || (Number(config.order['native (360p)'])) > 0 ) && visit_id) {\n  x.open('POST', 'https://www.youtube.com/youtubei/v1/%70%6C%61%79%65%72?imagus&key=' + api_key, false)\n  x.setRequestHeader('Content-Type', 'application/json')\n  x.setRequestHeader('X-Goog-Visitor-Id', visit_id)\n  var hls_data = {\n    context: {\n      'client': {\n        'clientName': 'VISIONOS',\n        'clientVersion': '1.02',\n        'deviceMake': 'Apple',\n        'deviceModel': 'RealityDevice17,1',\n        'userAgent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',\n        'osName': 'visionOS',\n        'osVersion': '26.5.23O471',\n      }\n    },\n    videoId: vid,\n    playbackContext: {\n      contentPlaybackContext: {\n        signatureTimestamp: sigtime,\n        html5Preference: 'HTML5_PREF_WANTS'\n      }\n    },\n    contentCheckOk: true,\n    racyCheckOk: true\n  }\n  x.send(JSON.stringify(hls_data))\n  hls = JSON.parse(x.responseText).streamingData\n  vo = hls.adaptiveFormats\n  console.log('imagus',vo)\n  hls = hls?.hlsManifestUrl\n}\nif (!fs) return prepResult([[thumbnail, '']], '<h3>No suitable formats to download, probably livestreaming</h3><br>' + descr)\nfs.forEach(function(format) {\n  if (format.url) { f[format.itag] = nt(format.url); return; }\n  cipher = new URLSearchParams(format.signatureCipher)\n  if (cipher.get('sig')) { f[format.itag] = `${cipher.get('url')}&signature=${cipher.get('sig')}`; return; }\n  g = true\n})\nif (g) {\n  try {\n    descr = '*' + descr\n    const parseDecsig = data => {\n      if (data.startsWith('var script')) {\n        // they inject the script via script tag\n        const obj = {}\n        const document = {\n          createElement: () => obj,\n          head: { appendChild: () => {} }\n        }\n        eval(data)\n        data = obj.innerHTML\n      }\n      const fnnameresult = /=([a-zA-Z0-9\\$_]+?)\\(decodeURIComponent/.exec(data)\n      const fnname = fnnameresult[1]\n      const _argnamefnbodyresult = new RegExp(escapeRegExp(fnname) + '=function\\\\((.+?)\\\\){(.+?)}').exec(data)\n      const [_, argname, fnbody] = _argnamefnbodyresult\n      const helpernameresult = /;(.+?)\\..+?\\(/.exec(fnbody) || /;([A-Za-z0-9_$]+)/.exec(fnbody)\n      const helpername = helpernameresult[1]\n      const helperresult = new RegExp('var ' + escapeRegExp(helpername) + '={[\\\\s\\\\S]+?};').exec(data)\n      const helper = helperresult[0]\n      const helper2 = /'use strict';(var [A-Za-z0-9_$]+=[\"'][^\\n]+?[\"']\\.split\\([\"'][^\\n]+?[\"']\\)),/.exec(data)?.[1] || /'use strict';(var [A-Za-z0-9_$]+=\\[.+?\\]),[A-Za-z0-9_$]{1,3}[;,]/s.exec(data)?.[1] || ''\n      return new Function([argname], helper + '\\n' + helper2 + '\\n' + fnbody)\n    }\n    decsig = parseDecsig(basejs)\n  } catch (ex) {\n    decsig = () => { return }\n    console.error(ex)\n  }\n  fs.forEach(function(format) {\n    if (f[format.itag]) return\n    cipher = new URLSearchParams(format.signatureCipher)\n    f[format.itag] = nt(`${cipher.get('url')}&${cipher.get('sp') || 'signature'}=${decsig(cipher.get('s'))}`)\n  })\n}\n\nif (__ytMseItem) {\n  fL = null\n  fH = null\n} else {\n  fL = vo && vo.find(i=>i.mimeType.includes('audio'))?.url\n  fH = vo && vo.find(i=>i.height < window.screen.height)?.url\n}\nvar ct = (timeParam ? '#' + timeParam : '') + '#mp4'\n\nvar res = [[thumbnail, title]]\nif (__ytMseItem) {\n  res.push(__ytMseItem)\n} else if (fH) {\n  fH = ['#' + fH + ct, fL + ct]\n  res.push([fH, \"YouTube's made MP4 video with audio difficult to access. Press TAB to switch to the video's audio\"])\n}\nreturn prepResult(res, descr)",
        "useimg": 1,
        "img": "^(?:i(?:\\d|mg)?\\.ytimg\\.com/(?:vi|an_webp)[^/]*/([\\w\\-]{11})/(?:[\\w]+?)\\.(?:\\w+)(?!.*[&?]noloop)|^(?:(?:(?:(?:\\w+\\.)?[yY][oO][uU][tT][uU][bB][eE](?:-nocookie|kids)?\\.com|youtube\\.googleapis\\.com)/(?:.*?\\#/)?(?:(?:(?:v|embed|e|shorts)/(?!videoseries|live_stream))|(?:(?:(?:watch|movie)(?:_popup)?(?:\\.php)?/?)?(?:\\?|\\#!?)(?:.*?[&;])??v=)))|youtu\\.be/)([0-9A-Za-z_-]{11})(?!&lc=)(?:\\?(thumb\\b))?(?:[?&](?:star)?t=(\\d+(?:\\.\\d+)?)s?)?(?:&end=(\\d+(?:\\.\\d+)?)s?)?.*$)",
        "loop": 2,
        "note": "Combined official-like YouTube filter + optional MSE sound item for Imagus Reborn MD.\nRequires extension support for videojs-ytmse markers (MSE preview + 720p+ remux Save).\nIf MSE is unavailable, falls back to the standard rich YouTube album (native MP4 is video-only).\nKey must be _YOUTUBE (leading underscore) so sieve updates preserve this manual override.\nBase rich rule: Imagus-Sieve-RuBoard YOUTUBE (2026-12-15). Updated manually with README; not auto-updated."
    }
}
~~~
<!-- YOUTUBE_COMBINED_RULE_END -->

**Minimal `_YOUTUBE` rule (MSE preview + Save only):**

<!-- YOUTUBE_MINIMAL_RULE_START -->
~~~json
{
    "_YOUTUBE": {
        "link": "^(?:(?:(?:(?:\\w+\\.)?[yY][oO][uU][tT][uU][bB][eE](?:-nocookie|kids)?\\.com|youtube\\.googleapis\\.com)/(?:.*?\\#/)?(?:(?:(?:v|embed|(?:liv)?e|shorts)/(?!videoseries|live_stream))|(?:(?:(?:watch|movie)(?:_popup)?(?:\\.php)?/?)?(?:\\?|\\#!?)(?:.*?[&;])??v=)))|youtu\\.be/)([0-9A-Za-z_-]{11})(?:\\?(thumb\\b))?(?:[?&](?:star)?t=(\\d+(?:\\.\\d+)?)s?)?(?:&end=(\\d+(?:\\.\\d+)?)s?)?.*$",
        "res": ":\n/*IMAGUS_ASYNC*/\n// IMAGUS_YT_MSE_RULE_V1\nreturn (async function mdYtMseRuleBody($) {\n    const videoId = $[1];\n    if (!videoId) return \"\";\n    const resp = await this.mdYtPlayer(videoId);\n    if (!resp || !resp.ok || !resp.player) return \"\";\n    const o = resp.player;\n    if (o.playabilityStatus?.status !== \"OK\") return \"\";\n\n    const ad = o.streamingData?.adaptiveFormats || [];\n    const isAvcMp4 = (f) => !!(f && f.url && /^video\\/mp4/i.test(f.mimeType || \"\") && /avc1/i.test(f.mimeType || \"\"));\n    const isAacMp4 = (f) => !!(f && f.url && /^audio\\/mp4/i.test(f.mimeType || \"\") && /mp4a/i.test(f.mimeType || \"\"));\n    const hasRanges = (f) => !!(f && f.url && f.initRange && f.indexRange);\n    const mediaRes = (f) => {\n        const w = Number(f.width) || 0, h = Number(f.height) || 0;\n        return w && h ? Math.min(w, h) : (h || w || 0);\n    };\n    const supported = (f) => {\n        try { return typeof MediaSource === \"undefined\" || MediaSource.isTypeSupported(f.mimeType); }\n        catch (_) { return true; }\n    };\n    const rankAudio = (a, b) => {\n        const ad = a.isDrc ? 1 : 0, bd = b.isDrc ? 1 : 0;\n        if (ad !== bd) return ad - bd;\n        const as = supported(a) ? 0 : 1, bs = supported(b) ? 0 : 1;\n        if (as !== bs) return as - bs;\n        const at = a.isDrc || a.xtags ? 1 : 0, bt = b.isDrc || b.xtags ? 1 : 0;\n        if (at !== bt) return at - bt;\n        return (b.bitrate || 0) - (a.bitrate || 0);\n    };\n\n    const videos = ad.filter((f) => isAvcMp4(f) && hasRanges(f))\n        .sort((a, b) => mediaRes(b) - mediaRes(a) || (b.bitrate || 0) - (a.bitrate || 0));\n    const audios = ad.filter((f) => isAacMp4(f) && hasRanges(f));\n    if (!videos.length || !audios.length) return \"\";\n\n    // Preview: highest AVC <=720p (fall back to the lowest available so a\n    // video that only exposes larger renditions can still preview).\n    const previewV = videos.find((f) => mediaRes(f) <= 720) || videos[videos.length - 1];\n    // Save: >=720p and <=1080p; highest first (1080p, then 720p). No silent or\n    // sub-720p save target is produced.\n    const downloadV = videos.find((f) => {\n        const r = mediaRes(f);\n        return r >= 720 && r <= 1080;\n    }) || null;\n    if (!previewV) return \"\";\n\n    // Group audio formats by track, pick the best usable format per track.\n    const groups = new Map();\n    for (const f of audios) {\n        const tr = f.audioTrack || null;\n        const id = tr?.id || \"(no-track)\";\n        let g = groups.get(id);\n        if (!g) {\n            g = { id, track: tr, format: f, isAuto: !!tr?.isAutoDubbed, isDefault: !!tr?.audioIsDefault, name: tr?.displayName || \"\" };\n            groups.set(id, g);\n        }\n        if (rankAudio(f, g.format) < 0) g.format = f;\n        if (tr?.audioIsDefault) g.isDefault = true;\n        if (tr?.displayName) g.name = tr.displayName;\n    }\n    const allGroups = [...groups.values()];\n    const nonAuto = allGroups.filter((g) => !g.isAuto);\n    const norm = (s) => String(s || \"\").toLowerCase();\n    let prefs = [];\n    try {\n        prefs = (navigator.languages && navigator.languages.length ? [...navigator.languages] : [navigator.language || \"en\"]).map(norm);\n    } catch (_) { prefs = [\"en\"]; }\n    const trackCode = (g) => norm(g.id).replace(/\\.\\d+$/, \"\");\n    const matchLang = (g, p) => {\n        if (!g.track) return false;\n        const code = trackCode(g), prim = code.split(\"-\")[0], pp = p.split(\"-\")[0];\n        if (code === p || prim === pp) return true;\n        const name = norm(g.name);\n        return name === p || name.startsWith(p + \" \") || name.startsWith(pp + \" \") || name.includes(\"(\" + pp);\n    };\n    const pickFrom = (pool) => pool.slice().sort((a, b) =>\n        (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || rankAudio(a.format, b.format))[0];\n\n    // Hard rule: browser-language track among non-auto-dubs, then original/\n    // default non-auto-dub, then any non-auto-dub, then matching auto-dub,\n    // then any available audio. Never returns \"silence\" when audio exists.\n    let aud = null;\n    for (const lang of prefs) {\n        const m = nonAuto.filter((g) => matchLang(g, lang));\n        if (m.length) { aud = pickFrom(m); break; }\n    }\n    if (!aud) {\n        const def = nonAuto.filter((g) => g.isDefault || /original/i.test(g.name));\n        if (def.length) aud = pickFrom(def);\n    }\n    if (!aud && nonAuto.length) aud = pickFrom(nonAuto);\n    if (!aud) {\n        for (const lang of prefs) {\n            const m = allGroups.filter((g) => matchLang(g, lang));\n            if (m.length) { aud = pickFrom(m); break; }\n        }\n    }\n    if (!aud && allGroups.length) aud = pickFrom(allGroups);\n    if (!aud) return \"\";\n\n    const metaFmt = (f) => {\n        const tr = f.audioTrack || null;\n        return {\n            url: f.url,\n            mime: f.mimeType,\n            itag: f.itag,\n            bitrate: f.bitrate || 0,\n            width: f.width || 0,\n            height: f.height || 0,\n            initRange: f.initRange,\n            indexRange: f.indexRange,\n            contentLength: f.contentLength,\n            approxDurationMs: Number(f.approxDurationMs) || 0,\n            audioTrack: tr ? {\n                id: tr.id || \"\",\n                displayName: tr.displayName || \"\",\n                audioIsDefault: !!tr.audioIsDefault,\n                isAutoDubbed: !!tr.isAutoDubbed\n            } : null,\n            isDrc: !!f.isDrc\n        };\n    };\n\n    const pv = metaFmt(previewV);\n    const av = metaFmt(aud.format);\n    const dv = downloadV ? metaFmt(downloadV) : null;\n    const title = o.videoDetails?.title || \"\";\n    const thumb = o.videoDetails?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || (\"https://i.ytimg.com/vi/\" + videoId + \"/hqdefault.jpg\");\n    const startTime = Math.max(0, Number(parseFloat($[3]) || 0) || 0);\n    const meta = {\n        kind: \"youtube-mse-v1\",\n        videoId,\n        title,\n        startTime,\n        durationMs: Number(pv.approxDurationMs || av.approxDurationMs || 0) || 0,\n        previewVideo: pv,\n        downloadVideo: dv && dv.itag !== pv.itag ? dv : null,\n        audio: av,\n        canSave: !!downloadV,\n        saveReason: downloadV ? \"\" : \"720p+ AVC MP4 with AAC audio is unavailable\"\n    };\n\n    let b64;\n    try { b64 = btoa(unescape(encodeURIComponent(JSON.stringify(meta)))); }\n    catch (_) { try { b64 = btoa(JSON.stringify(meta)); } catch (e) { return \"\"; } }\n\n    const caption = `<imagus-extension type=\"videojs-ytmse\" data=\"${b64}\"></imagus-extension>` + title;\n    const res = [[thumb, title], [pv.url + \"#mp4\", caption]];\n    return res;\n}).call(this, $);"
    }
}
~~~
<!-- YOUTUBE_MINIMAL_RULE_END -->

### Download Folder & Small-Image Scale-Up

Both settings are in the settings page:

- **Folder in Downloads to save to** (**Options → Preferences → General**): a subfolder inside the browser's Downloads folder. Leave it empty to save directly to Downloads. Supported placeholders: `{page_domain}`, `{link_domain}` (the domain of the hovered link, not the media file), `{file_domain}` (the media file's own domain), `{y}`, `{m}`, `{d}` — for example `{page_domain}/{y}-{m}`. Unknown placeholders become `unknown`, and unsafe path segments are sanitized.
- **Scale up small images to fit window** (**Options → Preferences → Appearance**, default hotkey `` ` ``, rebindable): while a popup is open, toggle enlarging small images to fill the window.

> **Scope:** the download folder applies to both single hover **Save** and bulk downloads (**Mass Download** / **Gallery Save**): all of them pass the resolved directory as the `filename` prefix to `chrome.downloads.download()`. The extension does not use `chrome.downloads.onDeterminingFilename`, so other extensions and download managers are unaffected.

---

## Usage Examples 📖

### Basic Hover-to-Enlarge

```
1. Navigate to any image gallery (e.g., Imgur, Pinterest)
2. Hover mouse over thumbnail
3. Full-size image appears automatically
4. Click to open in new tab or save
```

### Mass Download (Quick Start)

```
1. Navigate to page with multiple images/videos
2. Press Ctrl+Q (or click the extension icon → Download All Media)
3. Progress tab opens automatically
4. Monitor download status in real-time
5. Cancel or retry failed downloads as needed
```

### Gallery Detection (Experimental)

```
1. Options → Mass Download → enable Gallery detection (experimental) (off by default)
2. Open a site where the linked page of a thumbnail is not matched by a site rule's `link` regex (e.g., a shop collection)
3. Hover a thumbnail: the linked page opens as an album if it has 2+ usable images
4. Scroll the album with the wheel, press A for the grid, or use Save Selected / Save All
5. For the mass scan, set Album handling to "All galleries on the page"
   and, if needed, Max gallery pages per scan (0 = all pages)
```

Site rules take priority: if any site rule's `link` regex matches the linked page URL, generic parsing is skipped.

**The two options**

- **Gallery detection (experimental)** — the master switch; off by default. When enabled, a thumbnail
  whose linked page has 2+ usable images opens as an album, but only if no site rule matches
  that linked page URL.
- **Max gallery pages per scan** — how many linked pages the mass scan may open while
  looking for galleries. `0` = all pages. Only new page fetches count; an album already
  found by hovering is reused, and hover itself is not limited by this number.

**How it interacts with Album handling**

| Album handling | Gallery detection in the mass scan |
|---|---|
| Visible only | Off: only the items visible on the page, no linked pages are opened |
| Visible + this gallery | Only the page's own gallery; linked cards are not followed (pagination is rule-driven, not generic) |
| All galleries on the page | Linked pages, including other sites in this mode, up to the page cap |

The mode is read when the scan starts, so changing it during a scan applies to the next
one. Hover on the same site works in every mode; a page on another site is only followed
in **All galleries on the page**. These options control discovery only — Gallery Save always uses the
full album of the gallery you opened.

### Gallery Save

```
1. Hover a link that opens an album and open the gallery grid (toolbar G button or A key)
2. Tick items with checkboxes or click Select all
3. Click Save Selected (N) or Save All — proven full-size URLs go straight into the download queue
4. Links whose preview hasn't loaded yet are resolved through the engine automatically on Save
5. Progress appears in the same progress tab as mass download
```

### Progress Tab Features

| Feature | Description |
|---------|-------------|
| **Primary counters** | **Downloaded**, **In progress**, **Failed** |
| **Details** | Expandable counters: **Found (elements)**, **Prefiltered**, **Skipped**, **Rows in List**, **Completed in List**, **Failed (rows)**, **Canceled** |
| **File list** | Preview, file info, size, status, progress, and actions; failed/canceled rows have a **Retry** button |
| **Controls** | **Pause** / **Resume**, **Cancel All**, **Clear Completed**, **Clear All**, **Refresh** |
| **Save Log** | Exports a text diagnostics file with the item table, session statistics, **Event timeline**, scan diagnostics, active settings, and extension version |

### Filtering Options

These settings are in **Options → Mass Download**:

- **Excluded Extensions** — comma-separated extensions/MIME types to skip (default `.svg, .ico, .gif`).
- **Excluded Keywords (CSS/Text)** — comma-separated words; an element is skipped when a word matches its text/alt/title as a whole word or appears as a URL segment/parameter (default `ad, banner, icon, logo, avatar, profile, user`).
- **Min Image Size (KB)** / **Min Video Size (MB)** — skip files smaller than these limits; `0` disables the respective limit (defaults `45` KB and `2` MB).
- **Download Unknown Types** — when unchecked, items whose MIME type is not recognised as image/video are skipped.

### Keyboard Shortcuts

Default shortcuts (rebindable in **Options → Shortcuts**; the **Disable shortcuts while editing text** setting disables them while typing in text fields):

| Shortcut | Action |
|----------|--------|
| `Ctrl+Q` | Start mass download on the current page (rebindable in **Options → Shortcuts**) |
| `Ctrl+Shift+S` | Save the whole active album without opening Gallery Mode (same as toolbar **D** on albums; rebindable) |
| `A` | Open/close the gallery grid while the popup is shown (then tick items and use **Save Selected (N)** / **Save All**) |
| `Tab` | Toggle the HD/standard rendition preference (hiRes) while the overlay is shown |
| `P` | Open the options page while the popup is shown |

`Shift+Q` is no longer a hidden duplicate of the mass-download hotkey: use the shortcuts editor to bind **Mass-download from the current page** to it (or any other key) if desired.

Cancel is available via **Cancel All** in the progress tab; use **Pause** / **Resume** to stop and continue the queue.

---

## Troubleshooting 🔧

### Common Issues

| Issue | Solution |
|-------|----------|
| Extension not loading | Ensure Developer Mode is enabled (Chrome); in Firefox load the temporary add-on again after restarting |
| Extension appears inactive / mass download not starting | Allow user scripts for the extension: Chrome — extension Details → **Allow user scripts**; Firefox — grant the optional **userScripts** permission when the settings page asks. Reload the page and try again |
| Downloads failing | Check **Resolution Timeout (s)**, **Excluded Extensions**, and **Excluded Keywords (CSS/Text)** in **Options → Mass Download** |
| Service Worker suspending | A periodic alarm keeps the worker alive during long scans; the content script also plays a silent looping audio track as a secondary keep-alive |
| Sieve rules not working | Check the rule's JavaScript syntax and regular expressions in the **Sieve** tab; if needed, enable **Enable rules debugging** in the **≡** (**Details**) panel |

### Debug Mode

```javascript
// MV3 has no background page — inspect the Service Worker instead:
// chrome://extensions/ → Imagus Reborn MD → "service worker"

// On any extension page (options / progress tab) console:
chrome.storage.local.get(null, console.log)
```

### Performance Optimization

```
1. Reduce concurrency on slow connections (for example, Max Concurrent Filters 3 instead of 5)
2. Increase Min Image Size / Min Video Size to skip small files
3. Add more Excluded Keywords (CSS/Text) for problematic sites
4. Raise Resolution Timeout (s) for slow hosts; reduce Max Concurrent Filters if hosts rate-limit
```

---

## What Changed vs Stable 2026.7.25.1

This build is an experimental overlay on top of Imagus Reborn. Compared with the stable 2026.7.25.1 line, the mass-download subsystem has been substantially reworked and later upstream fixes (through v2026.12.14) have been ported:

### Mass Download and albums
- Two-phase scan: the content script collects media and resolves site rules; the service worker validates candidates with HEAD/GET, applies size/type/keyword filters, and downloads through a bounded queue with a per-host circuit breaker.
- **Album handling** modes (**Visible only** / **Visible + this gallery** / **All galleries on the page**) are wired to the mass scan; hover albums and Gallery Save keep the full album. Page-link albums (for example `/s/` viewer pages) become lazy walk steps instead of being downloaded as HTML.
- **Gallery detection (experimental, off by default)**: when no site rule's `link` regex matches a thumbnail's linked page URL, the extension can fetch that page and show its media as an album. Hover follows one page per hover; the mass scan is bounded by **Max gallery pages per scan**; cross-site pages are only followed in **All galleries on the page** mode.
- **Gallery Save**: the gallery grid has checkboxes with **Select all**, **Save Selected (N)**, and **Save All**; un-resolved previews are resolved through the extension engine on demand, and sends are chunked.
- **Large albums** can be held for confirmation before downloading (threshold **Warn before downloading held album images above N (0 = never)**); the progress tab offers **Resume** / **Cancel**.
- Progress tab controls: **Pause** / **Resume**, **Cancel All** (with confirmation), **Clear Completed**, **Clear All**, **Refresh**, and per-row **Retry**; primary counters are **Downloaded / In progress / Failed** with expandable **Details**.
- **Save Log** exports diagnostics: item table, session statistics, **Event timeline**, scan diagnostics, active settings, and extension version.
- **Hotlink protection**: 403/404 resolution retries through the initiating tab (same-origin cookies + Referer); 429/503 responses are treated as rate-limited without retry bursts.
- Bulk downloads and single saves use `chrome.downloads.download()` instead of an anchor click, so starting a download never navigates the scanned tab; a keepalive alarm and silent audio keep the service worker alive during long runs, and session state recovers after worker restarts.
- **Folder in Downloads to save to** supports `{page_domain}`, `{link_domain}`, `{file_domain}`, `{y}`, `{m}`, `{d}` and applies to both single Save and Mass Download/Gallery Save (implemented without `chrome.downloads.onDeterminingFilename`).

### Ported from upstream
- **v2026.9.6**: **Copy URL button (C)** in the popup toolbar (double-click copies the whole album as clean URLs); `{file_domain}` plus corrected content-script `{link_domain}`; muted videos are no longer paused on hover; iframe popup positioning fix ([upstream #135](https://github.com/hababr/Imagus-Reborn/issues/135)); Sieve editor **Format** applies to all open editors; toolbar buttons are real `<button>` elements; fresh installs default full-zoom resize mode to original.
- **v2026.9.14 – v2026.11.14**: full caption on hover, **T** copy-caption button, **Ctrl+Space** play/pause and hold-to-speed-up, single-arrow album time-jump option, image copy action and popup message box, grants toggle fix, SieveUI drag/search/delete/hotkeys, Turkish locale, media volume orientation, caption wrap, custom filename/domain substitutions, and CSP-safe caption/gallery handling.
- **v2026.11.14 – v2026.12.14**: runtime messaging/iframe bridge/MAIN-world hook, asynchronous rule transformation and safe resolve handling, find media/source detection improvements, canceled resolve guard and title retention, rotated video/album popup fixes, cursor action hints, and hotkey-editor improvements.
- **YouTube MSE preview with sound**: optional `_YOUTUBE` rules (see **Optional YouTube Rule with Sound**) add an MSE video+audio preview item and remux Save for 720p+ AAC when available; the standard remote `YOUTUBE` rule is not modified and the `_`-prefixed rule survives sieve updates.
- Deliberately NOT ported from upstream 9.6: SPA reinit on every URL change ([upstream #143](https://github.com/hababr/Imagus-Reborn/issues/143)) and the Ctrl+C rework ([upstream #144](https://github.com/hababr/Imagus-Reborn/issues/144)); copy-title on Ctrl+C is kept and album copying is on the **C** button.

### Sieve updates and media handling
- Sieve repository URL is configurable in **Options → Sieve → ≡ (Details)**; on GitHub 429 the updater falls back to the jsDelivr mirror; updates use conditional requests and the update indicator clears after a successful update; forced updates bypass conditional requests.
- Shared dedup key normalizes HD `#`, `//`, queries on media files, and `.jpeg`/`.jpg`; container elements cover nested media; protocol-relative URLs are resolved; dead candidate URLs fall through to the next candidate; HTML pages are not counted as downloaded files.
- Rules starting with `_` are preserved across automatic updates.

> **Status:** the mass-download engine is under active development and may change between releases.

---

# Русская Версия

## Обзор 📋

**Imagus Mass Download Mod** — это модифицированная версия расширения Imagus для Chrome, переработанная для соответствия стандарту **Manifest V3**. Помимо основной функции "наведение для увеличения", этот мод предоставляет мощный инструмент для **массовой загрузки медиа** с веб-страниц.

| Атрибут | Значение |
|---------|----------|
| **Базовый проект** | Imagus (Zren/chrome-extension-imagus) |
| **MV3 порт** | Imagus Reborn (hababr/Imagus-Reborn) |
| **Текущая ветка** | `mv3-version` |
| **Лицензия** | MIT |
| **Браузеры** | Google Chrome (на базе Chromium), Mozilla Firefox 136+ |
| **Версия манифеста** | V3 |

---

## Ключевые функции 🔑

### Основной функционал Imagus
- **Наведение для увеличения**: Автоматически увеличивает миниатюры и показывает изображения/видео при наведении на ссылки
- **Расширяемые правила**: Настраиваемые правила фильтров для получения медиа более высокого разрешения с разных сайтов
- **Фильтрация сайтов**: Пользовательские правила для блокировки/разрешения расширения на конкретных сайтах

### Функции мода массовой загрузки

| Функция | Описание |
|---------|----------|
| **Двухфазный алгоритм загрузки** | Сканирование страницы → Валидация URL → Выбор лучшего качества → Загрузка |
| **Обработка альбомов** | Массовый скан: только видимое, видимое + страницы открытой галереи (насколько их добавляет правило сайта), или все галереи на странице |
| **Поиск галерей (экспериментально)** | Экспериментально (по умолчанию выключено): если ни одно правило сайта не совпало с URL страницы по ссылке миниатюры, открыть её и показать медиа как альбом; в массовом скане ограничен параметром «Макс. страниц галерей за скан» |
| **Gallery Save** | Чекбоксы в сетке галереи: **Select all**, **Save Selected (N)**, **Save All** |
| **Сохранение всего альбома** | `Ctrl+Shift+S` или кнопка **D** на панели сохраняет весь активный альбом без открытия Gallery Mode (переназначается в **Настройки → Сочетания клавиш**) |
| **Горячая клавиша быстрого старта** | `Ctrl+Q` мгновенно запускает массовую загрузку на текущей странице |
| **Постоянный UI прогресса** | Отдельная вкладка показывает статистику загрузок в реальном времени |
| **Предварительная фильтрация** | Фильтрация по типу, размеру и исключённым ключевым словам перед загрузкой |
| **Обход hotlink-защиты** | При 403/404 URL повторяется через fetch со страницы (куки + Referer сайта) |
| **Защита Circuit Breaker** | Авто-отключение валидации при высоком проценте ошибок (>70%) |
| **Контроль операций** | Pause/Resume, Cancel All, повторная загрузка неудачных строк индивидуально |

---

## Архитектура 🏗

### Обзор компонентов

```
┌─────────────────────────────────────────────────────────────────┐
│                     БРАУЗЕР CHROME                              │
├─────────────────────────────────────────────────────────────────┤
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────────────┐  │
│  │  Контент    │    │  Service    │    │      Настройки      │  │
│  │   скрипт    │◄──►│   Worker    │◄──►│        UI           │  │
│  │ (content.js)│    │(service.js) │    │  (options.html)     │  │
│  └─────────────┘    └─────────────┘    └─────────────────────┘  │
│         │                  │                      │              │
│         │                  │                      │              │
│         ▼                  ▼                      ▼              │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────────────┐  │
│  │   DOM       │    │  Очередь    │    │   Вкладка прогресса │  │
│  │   сканер    │    │  загрузки   │    │ (download-progress) │  │
│  └─────────────┘    └─────────────┘    └─────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

### Структура файлов

```
src-mv3-overlay/
├── manifest.json              # Манифест расширения (MV3)
├── background/
│   ├── async_transform.js     # Преобразование async-правил (acorn)
│   └── service.js             # Service Worker и помощники массовой загрузки
├── content/
│   ├── content.js             # Контент-скрипт (PVI + встроенные патчи)
│   ├── async_request.js       # Помощник асинхронных запросов правил
│   ├── main_world.js          # Мост в мир страницы
│   ├── youtube-mse.js         # MSE-превью/remux для YouTube
│   ├── content.css
│   └── styles.css
├── mass-download/
│   ├── service-init.js        # Глобальные переменные (очереди, статистика)
│   ├── service-core.js        # Фильтрация, загрузка, прогресс, группы
│   ├── md-dnr.js              # Правила Declarative Net Request (Referer)
│   └── content-block.js       # Эталон встроенных блоков content.js
├── common/
│   └── app.js                 # Общие утилиты (Port, readCfg)
├── options/
│   ├── options.html / options.js / options.css / options-init.js
│   ├── popup.html / popup.js  # Попап на панели
│   ├── download-progress.html / download-progress.js
│   └── SieveUI.js             # Компонент редактора правил
├── offscreen/
│   ├── offscreen.html
│   └── offscreen.js
├── data/
│   ├── defaults.json          # Конфигурация по умолчанию
│   └── sieve.json             # Правила извлечения медиа
├── vendor/
│   ├── mp4box.all.js          # MP4Box.js для remux YouTube
│   └── LICENSE-mp4box.txt
├── lib/
│   ├── ace/                   # Библиотека редактора кода
│   ├── acorn.min.js
│   ├── beautify.min.js
│   └── videojs_mod.js / videojs_mod.css
└── _locales/                  # Переводы интерфейса
```

### Поток передачи сообщений

```
Действие пользователя → Контент скрипт → Service Worker → Хранилище/Сеть
     │              │                │              │
     │              │                │              ▼
     │              │                │        chrome.storage
     │              │                │              │
     │              ▼                ▼              │
     │         chrome.runtime       fetch()        │
     │              │                │              │
     └──────────────┴────────────────┴──────────────┘
                    Поток ответа
```

---

## Алгоритм массовой загрузки 🔄

### Двухфазная архитектура

#### Фаза 1: Сбор (Контент скрипт)
```javascript
1. Сканирование DOM для всех элементов <img>, <video>, <a> (плюс пробы [onclick]/button)
2. Сопоставление URL с фильтрами Imagus через имитацию наведения (перехват set/show)
3. Группировка медиа по визуальной области/исходной ссылке
4. Отправка массивов URL в фон для валидации
5. Немедленная обработка одиночных URL через существующий конвейер
```

#### Фаза 2: Валидация (Фоновый Service Worker)
```javascript
// Расположение: service.js (обработка filterQueue)
1. Получение массивов URL от контент скрипта
2. Применение алгоритма эвристической оценки
3. Валидация URL через HEAD/fetch запросы
4. Выбор лучшего URL для каждой группы (качество + размер)
5. Возврат выбранных URL в конвейер загрузки
```

### Система эвристической оценки

| Фактор | Баллы | Описание |
|--------|-------|----------|
| Расширение медиа | +50 | .jpg, .png, .mp4, .webm и т.д. (ищется в URL без `?query`/`#frag`) |
| Размеры в URL | +30 | На основе width × height / 10000 |
| Ключевые слова качества | +20 | "original", "full", "hd", "master" |
| Негативные ключевые слова | -20 | "thumb", "small", "sample", "preview", "mini" |
| HTTPS протокол | +5 | Предпочтение безопасному соединению |
| Чистый URL | +10 | Без параметров запроса |
| Скрипт URL | -15 | .php, .asp, .jsp, .cgi, .do |

> Штраф за `sample` намеренный: некоторые сайты помечают уменьшенный sample маркером `#`
> (`low_quality_first`), поэтому наивный tiebreak «`#` первым» выбрал бы sample вместо
> полного оригинала. Предпочтение HD применяется только внутри одного класса качества.

### Паттерн Circuit Breaker

```
┌─────────────────────────────────────────────────────────┐
│                  CIRCUIT BREAKER                        │
├─────────────────────────────────────────────────────────┤
│  Триггер: ≥8 ошибок подряд ИЛИ rate > 70%             │
│  Скользящее окно: Последние 10 попыток                 │
│  Восстановление: Авто-включение после 30,000мс         │
│  Резерв: Только эвристика при срабатывании             │
└─────────────────────────────────────────────────────────┘
```

### Защиты производительности

| Защита | Значение | Назначение |
|--------|----------|------------|
| Таймаут валидации URL | 1500 мс | Макс. время на пробу кандидата (групповой путь) |
| Таймаут fallback GET | 3000 мс | Таймаут по умолчанию в очереди фильтрации |
| Порции фильтрации | 100 эл. / 50 мс | Отзывчивость страницы при пре-фильтре DOM |
| Пауза между элементами | 150 мс | Передышка между разрешёнными элементами |
| Параллелизм (фильтры) | 5 | Параллельные запросы валидации |
| Параллелизм (загрузки) | 3 | Параллельные chrome.downloads |
| Лимит тела GET-fallback | 10 МБ | Валидация не читает больше этого объёма |
| Watchdog загрузок | 5 мин | Зависший слот загрузки принудительно освобождается |
| Окно Circuit Breaker | посл. 10 / ≥8 ошибок или >70% | Fallback «только эвристика» на 30 с |

---

## Установка 📥

### Требования
- Google Chrome 120+ / Mozilla Firefox 136+ (поддержка Manifest V3)
- Включен режим разработчика (Chrome) / доступ к `about:debugging` (Firefox)

### Пошаговая установка

```bash
# 1. Клонировать репозиторий
git clone https://github.com/Sucotasch/Imagus-Mass-Download-Mod.git
cd Imagus-Mass-Download-Mod

# 2. Переключиться на ветку MV3
git checkout mv3-version
```

### Загрузка расширения в Chrome

1. Перейти в `chrome://extensions/`
2. Включить **"Режим разработчика"** (переключатель вверху справа)
3. Нажать **"Загрузить распакованное"**
4. Выбрать папку **`src-mv3-overlay`**
5. Расширение теперь активно ✓

### Загрузка расширения в Firefox

1. Перейти в `about:debugging#/runtime/this-firefox`
2. Нажать **"Загрузить временное дополнение..."**
3. Выбрать **`src-mv3-overlay-firefox/manifest.json`**
4. На странице настроек выдать опциональное разрешение **userScripts**
5. Временные дополнения удаляются при закрытии Firefox ✓

### Проверка

```
✓ Иконка расширения появляется на панели инструментов
✓ Контекстное меню правого клика показывает опции Imagus
✓ Ctrl+Q запускает массовую загрузку на любой странице
```

---

## Настройка ⚙

### Доступ к настройкам

1. Нажать на иконку расширения на панели инструментов.
2. В попапе кнопка **Download All Media** запускает сканирование; переключатель **Альбомы** задаёт режим обработки альбомов для следующего скана, а ссылка **More options…** открывает страницу настроек. Также можно нажать правой кнопкой на иконку расширения и выбрать **Параметры**.
3. На странице настроек есть вкладки: **Настройки**, **Сочетания клавиш**, **Фильтры**, **Разрешения**, **Инфо**.
   - **Настройки** содержат общие настройки Imagus, включая раздел **Массовая загрузка**
   - **Сочетания клавиш** — переназначаемые горячие клавиши
   - **Фильтры** — правила извлечения медиа с сайтов (редактор правил)

### Ключевые опции конфигурации

#### Настройки массовой загрузки

Эти параметры находятся в **Настройки → Массовая загрузка** (хранятся под ключом `"da"` в `data/defaults.json`):

| Настройка | По умолчанию | Описание |
|-----------|--------------|----------|
| Макс. параллельных фильтров | 5 | Параллельные HEAD/GET-проверки кандидатов |
| Макс. параллельных загрузок | 3 | Параллельные `chrome.downloads`; значение 1 сохраняет файлы в порядке страницы |
| Мин. размер изображения (КБ) | 45 | Пропускать изображения меньше этого размера; 0 отключает лимит |
| Мин. размер видео (МБ) | 2 | Пропускать видео меньше этого размера; 0 отключает лимит |
| Искл. расширения | `.svg, .ico, .gif` | Пропускать эти типы файлов (по MIME и/или расширению URL) |
| Искл. ключевые слова (CSS/Text) | ad, banner, icon, logo, avatar, profile, user | Пропускать элементы, у которых текст/alt/title или URL совпадает с одним из слов |
| Загружать неизвестные типы | true | Скачивать файлы с неизвестным MIME-типом |
| Таймаут разрешения (с) | 8 | Макс. время разрешения превью правилом сайта (минимум 3; также таймаут generic-загрузки страницы) |
| Показывать вкладку прогресса | true | Автоматически открывать вкладку прогресса при старте скана |
| Макс. записей прогресса | 100 | Ограничение числа строк, хранимых в списке прогресса |
| Предупреждать перед загрузкой отложенных изображений альбомов, если их больше N (0 — не спрашивать) | 200 | Спрашивать перед загрузкой отложенных изображений альбома, если их больше N |
| Обработка альбомов | Видимое + открытая галерея | Область альбомов при массовом скане: **Только видимое**, **Видимое + открытая галерея** или **Все галереи на странице** |
| Поиск галерей (экспериментально) | false | По умолчанию выключено: если ни одно правило сайта не совпало со страницей по ссылке миниатюры, загрузить её и показать медиа как альбом |
| Макс. страниц галерей за скан | 0 (все) | Бюджет поиска галерей в массовом скане; считаются только новые загрузки страниц |

Значения лежат под ключом `"da"` в `data/defaults.json`:

```json
"da": {
    "maxConcurrentFilters": 5,
    "maxConcurrentDownloads": 3,
    "minImageSize": 45,
    "minVideoSize": 2,
    "excludedExtensions": ".svg, .ico, .gif",
    "excludedKeywords": "ad, banner, icon, logo, avatar, profile, user",
    "downloadOnUnknown": true,
    "resolutionTimeout": 8,
    "albumMode": "current",
    "genericAlbums": false,
    "genericScanCap": 0,
    "showProgressTab": true,
    "maxProgressRecords": 100,
    "albumConfirmMin": 200
}
```

### Редактор правил фильтров

На вкладке **Фильтры** встроен **Ace Editor** для изменения правил сайтов:

1. Откройте **Настройки → Фильтры**
2. Выберите правило или нажмите **+** (подсказка **Новый фильтр**), чтобы создать новое; для переименования используйте значок карандаша (подсказка **Переименовать фильтр**)
3. Редактируйте поля правила (`link`, `url`, `res`, `img`, `to`, `note`) — JavaScript-тела в `res`/`url`/`to` начинаются с `:` и редактируются в Ace
4. Нажмите **Сохранить** для применения

### Источник обновления фильтров

Ссылка, из которой обновляются фильтры, настраивается так:

1. Откройте **Настройки → Фильтры**
2. Нажмите кнопку **≡** (подсказка **Подробности**) в верхней панели списка правил
3. В открывшейся панели задайте **URL репозитория фильтров (raw GitHub или зеркало jsDelivr)** и оставьте включённым **Автоматическое обновление фильтров** для еженедельных обновлений
4. Нажмите **Сохранить**

Еженедельное автоматическое обновление использует этот URL. При ответе GitHub HTTP 429 (превышение лимита) расширение автоматически переключается на зеркало jsDelivr того же репозитория.

Пример правила фильтра (JSON-запись правила):
```json
{
    "Example": {
        "link": "^example\\.com/thumb/(\\d+)\\.jpg",
        "to": "https://example.com/full/$1.jpg"
    }
}
```

<a id="optional-youtube-rule-ru"></a>
### Опциональное правило YouTube со звуком (вручную)

В этой сборке MSE-рантайм YouTube сохранён, но правило `_YOUTUBE` **больше не устанавливается автоматически**. Без него для ссылок YouTube используется стандартное remote-правило `YOUTUBE`, пока вы не добавите опциональное правило `_YOUTUBE` вручную. Ниже приведены два варианта:

- **Combined (рекомендуется):** основано на rich remote-правиле `YOUTUBE` (сайдбар с миниатюрой/описанием/рейтингом, HLS/Embed, настройка порядка пунктов), в котором silent native-пункт заменяется на MSE-превью видео со звуком, если оно доступно. Если MSE-помощник недоступен, правило возвращает стандартный rich-альбом.
- **Minimal MSE-only:** миниатюра и один MSE-видео-пункт со звуком и remux Save для 720p+.

**Как добавить:** откройте **Настройки → Фильтры**, нажмите кнопку **Импорт** (`↓`, подсказка **Импорт**), вставьте JSON-объект из раздела ниже (или импортируйте его из файла) и нажмите **Сохранить**. При ручном создании нажмите **+** (**Новый фильтр**), переименуйте правило в **`_YOUTUBE`** (с ведущим подчёркиванием), заполните поля `link`/`url`/`res`/`img` из JSON и сохраните. Ключ, начинающийся с `_`, сохраняется при обновлении удалённого набора фильтров и не перезаписывается репозиторием. Используйте только одно правило `_YOUTUBE`; при смене варианта замените минимальное правило на combined (или наоборот).

**Как удалить или отключить:** откройте **Настройки → Фильтры**, отключите правило `_YOUTUBE` кнопкой **Ø** (подсказка **Отключить/включить правило**) или удалите кнопкой **-** (подсказка **Удалить фильтр**) и нажмите **Сохранить**. После этого снова автоматически начинает работать стандартное remote-правило `YOUTUBE`. Если вы обновлялись с v2026.12.23.1 или более ранней версии, в профиле могло остаться старое автоматически созданное правило `_YOUTUBE`: удалите или замените его вручную по этой инструкции.

**Обновления:** ручные правила не обновляются автоматически. Эта README-копия является справочной; при изменении правила замените его вручную. Combined-правило — это ручной форк раскладки стандартного `YOUTUBE` (база: remote-правило, обновлённое 2026-12-15), и оно не получает remote-обновлений. Оно работает только с MSE-поддержкой этого расширения (MSE-превью и remux Save); minimal-правило не будет работать в upstream Imagus или других расширениях.

**Combined-правило `_YOUTUBE` (богатые возможности + MSE-звук):**

<!-- YOUTUBE_COMBINED_RULE_START_RU -->
~~~json
{
    "_YOUTUBE": {
        "link": "^(?:(?:(?:(?:\\w+\\.)?[yY][oO][uU][tT][uU][bB][eE](?:-nocookie|kids)?\\.com|youtube\\.googleapis\\.com)/(?:.*?\\#/)?(?:(?:(?:v|embed|(?:liv)?e|shorts)/(?!videoseries|live_stream))|(?:(?:(?:watch|movie)(?:_popup)?(?:\\.php)?/?)?(?:\\?|\\#!?)(?:.*?[&;])??v=)))|youtu\\.be/)([0-9A-Za-z_-]{11})(?:\\?(thumb\\b))?(?:[?&](?:star)?t=(\\d+(?:\\.\\d+)?)s?)?(?:&end=(\\d+(?:\\.\\d+)?)s?)?.*$",
        "url": ": (() => { var disable_on_thumbs = true, disable_on_links = false, disable_on_iframe = true; const n = this.node; if (!this.styleAdded) { const style = document.createElement(\"style\"); style.textContent = ` .ytLockupMetadataViewModelTitle span[role=\"text\"] { pointer-events: none; } `; document.head.appendChild(style); this.styleAdded = true; } if ( disable_on_iframe && n.IMGS_TRG?.localName === 'iframe' || disable_on_links && !n.IMGS_TRG && n.nodeName !== 'IMG' || disable_on_thumbs && (/\\/embed\\/[\\w-]{11}\\?thumb\\?/.test(n.href) || n.id === \"thumbnail\" || this.TRG.matches?.(` .ytd-thumbnail, .ytd-thumbnail-overlay-time-status-renderer, .ytd-thumbnail-overlay-hover-text-renderer, .ytd-thumbnail-overlay-toggle-button-renderer, .ytp-ce-covering-overlay, .ytp-modern-videowall-still-image, .ytLockupViewModelContentImage, .yt-lockup-view-model__content-image `) || this.TRG.closest?.('.ytThumbnailViewModelHost, #thumbnail-container') ) || (n.id !== 'title' && n.id !== 'video-title' && this.TRG.matches(` shreddit-embed, .progress, [class*=\"ytp-impression-link\"], .ytp-youtube-button.ytp-button.yt-uix-sessionlink, .ytp-title-link.yt-uix-sessionlink, .ytd-badge-supported-renderer, .ytd-playlist-panel-video-renderer, .ytd-macro-markers-list-item-renderer, .ytd-structured-description-playlist-lockup-renderer, .ytd-structured-description-video-lockup-renderer, .ytd-video-meta-block, .ytd-compact-movie-renderer, .ytd-compact-video-renderer, .ytp-modern-videowall-still, .ytp-modern-videowall-still-info-content, .yt-simple-endpoint.ytd-comment-view-model, .ytThumbnailBottomOverlayViewModelHost, .ytThumbnailBottomOverlayViewModelBadgeContainer, ytrb-likes, ytrb-dislikes, ytrb-bar, ytrb-no-rating, YTD-BADGE-SUPPORTED-RENDERER, .ytp-ce-video-duration, .ytp-modern-videowall-still-info-author, .ytp-modern-videowall-still-view-count-and-date-info, .ytp-modern-videowall-still-info-duration, yt-simple-endpoint `) || this.TRG.closest?.(`.sponsorThumbnailLabel, .ytp-cued-thumbnail-overlay, .ytThumbnailHoverOverlayToggleActionsViewModelHost, .ytp-chrome-bottom, ytmusic-menu-navigation-item-renderer`) ) ) { this.TRG.IMGS_c = true; throw 'Imagus: ignore element'; } return 'https://www.youtube.com/embed/' + $[1] + '?' + $[2] + '&' + $[3] + '&' + $[4] })()",
        "res": ":\n/*IMAGUS_ASYNC*/\n// IMAGUS_YT_MSE_COMBINED_V1 (2026-12-26; base remote YOUTUBE 2026-12-15; guards playabilityStatus, keeps MSE fallback)\n// config options\nvar config = {\n  // change the display order of the image/videos by using 1, 2, 3, or 4. disable with 0\n  order: {\n    \"thumb\": 1,\n    \"native (360p)\": 2, // Shows silent MP4 video.\n    \"hls (1080p/4K)\": 3,\n    \"embed (360p-1080p)\": 4\n  },\n  returnDislikes: true, // get dislikes and rating from ReturnYouTubeDislike.com\n  useSidebar: true, // show description at the left of the thumbnail (Requires either thumbVideoInfo, nativeVideoInfo, or both to be set to true)\n  useSmallerThumbnail: false, // use lower resolution thumbnail\n  thumbVideoInfo: true, // display sidebar or detailed caption on thumbnail\n  nativeVideoInfo: false, // display sidebar or detailed caption on native player\n  nativeVideoTopComments: true, // display top comments with mp4 video\n  showVerticalThumbnail: true // true shows vertical thumbnails on vertical videos\n}\n\nfallback = (error) => {\n  var items = [];\n  if (__ytMseItem) {\n    if (__ytMseThumb) items.push(__ytMseThumb);\n    items.push(__ytMseItem);\n  } else if (typeof thumbnail === 'string' && thumbnail) {\n    items.push([thumbnail, typeof title === 'string' ? title : '']);\n  }\n  items.push(['', `<imagus-extension type=\"iframe\" url=\"https://youtube.com/embed/${$[1]}?${timeParam}\"></imagus-extension>${error || ''}`]);\n  this.TRG.IMGS_ext_data = items;\n  return { loop: 'imagus://extension' }\n}\n\n// Optional audio+video MSE item: requires this extension's content/background support.\n// When MSE is unavailable (e.g. upstream Imagus or another extension), the rich\n// standard album below is returned unchanged (native MP4 is video-only, TAB = audio).\nvar __ytMseItem = null, __ytMseThumb = null;\ntry {\n  var __ytMseRes = await (async function mdYtMseRuleBody($) {\n    const videoId = $[1];\n    if (!videoId) return \"\";\n    const resp = await this.mdYtPlayer(videoId);\n    if (!resp || !resp.ok || !resp.player) return \"\";\n    const o = resp.player;\n    if (o.playabilityStatus?.status !== \"OK\") return \"\";\n\n    const ad = o.streamingData?.adaptiveFormats || [];\n    const isAvcMp4 = (f) => !!(f && f.url && /^video\\/mp4/i.test(f.mimeType || \"\") && /avc1/i.test(f.mimeType || \"\"));\n    const isAacMp4 = (f) => !!(f && f.url && /^audio\\/mp4/i.test(f.mimeType || \"\") && /mp4a/i.test(f.mimeType || \"\"));\n    const hasRanges = (f) => !!(f && f.url && f.initRange && f.indexRange);\n    const mediaRes = (f) => {\n        const w = Number(f.width) || 0, h = Number(f.height) || 0;\n        return w && h ? Math.min(w, h) : (h || w || 0);\n    };\n    const supported = (f) => {\n        try { return typeof MediaSource === \"undefined\" || MediaSource.isTypeSupported(f.mimeType); }\n        catch (_) { return true; }\n    };\n    const rankAudio = (a, b) => {\n        const ad = a.isDrc ? 1 : 0, bd = b.isDrc ? 1 : 0;\n        if (ad !== bd) return ad - bd;\n        const as = supported(a) ? 0 : 1, bs = supported(b) ? 0 : 1;\n        if (as !== bs) return as - bs;\n        const at = a.isDrc || a.xtags ? 1 : 0, bt = b.isDrc || b.xtags ? 1 : 0;\n        if (at !== bt) return at - bt;\n        return (b.bitrate || 0) - (a.bitrate || 0);\n    };\n\n    const videos = ad.filter((f) => isAvcMp4(f) && hasRanges(f))\n        .sort((a, b) => mediaRes(b) - mediaRes(a) || (b.bitrate || 0) - (a.bitrate || 0));\n    const audios = ad.filter((f) => isAacMp4(f) && hasRanges(f));\n    if (!videos.length || !audios.length) return \"\";\n\n    // Preview: highest AVC <=720p (fall back to the lowest available so a\n    // video that only exposes larger renditions can still preview).\n    const previewV = videos.find((f) => mediaRes(f) <= 720) || videos[videos.length - 1];\n    // Save: >=720p and <=1080p; highest first (1080p, then 720p). No silent or\n    // sub-720p save target is produced.\n    const downloadV = videos.find((f) => {\n        const r = mediaRes(f);\n        return r >= 720 && r <= 1080;\n    }) || null;\n    if (!previewV) return \"\";\n\n    // Group audio formats by track, pick the best usable format per track.\n    const groups = new Map();\n    for (const f of audios) {\n        const tr = f.audioTrack || null;\n        const id = tr?.id || \"(no-track)\";\n        let g = groups.get(id);\n        if (!g) {\n            g = { id, track: tr, format: f, isAuto: !!tr?.isAutoDubbed, isDefault: !!tr?.audioIsDefault, name: tr?.displayName || \"\" };\n            groups.set(id, g);\n        }\n        if (rankAudio(f, g.format) < 0) g.format = f;\n        if (tr?.audioIsDefault) g.isDefault = true;\n        if (tr?.displayName) g.name = tr.displayName;\n    }\n    const allGroups = [...groups.values()];\n    const nonAuto = allGroups.filter((g) => !g.isAuto);\n    const norm = (s) => String(s || \"\").toLowerCase();\n    let prefs = [];\n    try {\n        prefs = (navigator.languages && navigator.languages.length ? [...navigator.languages] : [navigator.language || \"en\"]).map(norm);\n    } catch (_) { prefs = [\"en\"]; }\n    const trackCode = (g) => norm(g.id).replace(/\\.\\d+$/, \"\");\n    const matchLang = (g, p) => {\n        if (!g.track) return false;\n        const code = trackCode(g), prim = code.split(\"-\")[0], pp = p.split(\"-\")[0];\n        if (code === p || prim === pp) return true;\n        const name = norm(g.name);\n        return name === p || name.startsWith(p + \" \") || name.startsWith(pp + \" \") || name.includes(\"(\" + pp);\n    };\n    const pickFrom = (pool) => pool.slice().sort((a, b) =>\n        (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || rankAudio(a.format, b.format))[0];\n\n    // Hard rule: browser-language track among non-auto-dubs, then original/\n    // default non-auto-dub, then any non-auto-dub, then matching auto-dub,\n    // then any available audio. Never returns \"silence\" when audio exists.\n    let aud = null;\n    for (const lang of prefs) {\n        const m = nonAuto.filter((g) => matchLang(g, lang));\n        if (m.length) { aud = pickFrom(m); break; }\n    }\n    if (!aud) {\n        const def = nonAuto.filter((g) => g.isDefault || /original/i.test(g.name));\n        if (def.length) aud = pickFrom(def);\n    }\n    if (!aud && nonAuto.length) aud = pickFrom(nonAuto);\n    if (!aud) {\n        for (const lang of prefs) {\n            const m = allGroups.filter((g) => matchLang(g, lang));\n            if (m.length) { aud = pickFrom(m); break; }\n        }\n    }\n    if (!aud && allGroups.length) aud = pickFrom(allGroups);\n    if (!aud) return \"\";\n\n    const metaFmt = (f) => {\n        const tr = f.audioTrack || null;\n        return {\n            url: f.url,\n            mime: f.mimeType,\n            itag: f.itag,\n            bitrate: f.bitrate || 0,\n            width: f.width || 0,\n            height: f.height || 0,\n            initRange: f.initRange,\n            indexRange: f.indexRange,\n            contentLength: f.contentLength,\n            approxDurationMs: Number(f.approxDurationMs) || 0,\n            audioTrack: tr ? {\n                id: tr.id || \"\",\n                displayName: tr.displayName || \"\",\n                audioIsDefault: !!tr.audioIsDefault,\n                isAutoDubbed: !!tr.isAutoDubbed\n            } : null,\n            isDrc: !!f.isDrc\n        };\n    };\n\n    const pv = metaFmt(previewV);\n    const av = metaFmt(aud.format);\n    const dv = downloadV ? metaFmt(downloadV) : null;\n    const title = o.videoDetails?.title || \"\";\n    const thumb = o.videoDetails?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || (\"https://i.ytimg.com/vi/\" + videoId + \"/hqdefault.jpg\");\n    const startTime = Math.max(0, Number(parseFloat($[3]) || 0) || 0);\n    const meta = {\n        kind: \"youtube-mse-v1\",\n        videoId,\n        title,\n        startTime,\n        durationMs: Number(pv.approxDurationMs || av.approxDurationMs || 0) || 0,\n        previewVideo: pv,\n        downloadVideo: dv && dv.itag !== pv.itag ? dv : null,\n        audio: av,\n        canSave: !!downloadV,\n        saveReason: downloadV ? \"\" : \"720p+ AVC MP4 with AAC audio is unavailable\"\n    };\n\n    let b64;\n    try { b64 = btoa(unescape(encodeURIComponent(JSON.stringify(meta)))); }\n    catch (_) { try { b64 = btoa(JSON.stringify(meta)); } catch (e) { return \"\"; } }\n\n    const caption = `<imagus-extension type=\"videojs-ytmse\" data=\"${b64}\"></imagus-extension>` + title;\n    const res = [[thumb, title], [pv.url + \"#mp4\", caption]];\n    return res;\n}).call(this, $);\n  if (__ytMseRes && __ytMseRes[1] && __ytMseRes[1][1] && String(__ytMseRes[1][1]).includes('<imagus-extension type=\"videojs-ytmse\"')) {\n    __ytMseItem = __ytMseRes[1];\n    if (__ytMseRes[0] && Array.isArray(__ytMseRes[0])) __ytMseThumb = __ytMseRes[0];\n  }\n} catch (__ytMseErr) { console.warn(\"Imagus YouTube MSE selector failed\", __ytMseErr); }\nif (config.order['embed (360p-1080p)'] && !config.order.thumb && !config.order['native (360p)'] && !config.order['hls (1080p/4K)']) return fallback()\n\nconst that = this;\nvar fL, fH, f = {},\n  g = false,\n  cipher, decsig, o, vo, mfr, ps, basejs, hls, player_param, visit_id = $._.match(/\"VISITOR_DATA\":\"([^\"]+)/)?.[1]\nvar x = new XMLHttpRequest\nwindow.imagusCache = window.imagusCache || {}\n\nvar timeParam = ($[3] ? 't=' + $[3] + ($[4] ? ',' + $[4] : '') + '&' : '')\nvar baseJsUrl = 'https://www.youtube.com' + JSON.parse($._.match(/\\\"[^\\\"]+player_[^\\\"]+\\/base.js[^\"]*\\\"/)[0])\nif (window.imagusCache[baseJsUrl]) {\n  basejs = window.imagusCache[baseJsUrl]\n} else {\n  try {\n    x.open('GET', baseJsUrl, false)\n    x.send()\n    basejs = x.responseText\n    window.imagusCache[baseJsUrl] = basejs\n  } catch (e) {\n    return fallback(this)\n  }\n}\n\nconst escapeRegExp = s => s.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')\nconst parseunthrottle = data => {\n  const helper = [/'use strict';(var [A-Za-z0-9_$]+=[\"'][^\\n]+?[\"']\\.split\\([\"'][^\\n]+?[\"']\\)),/.exec(data)?.[1] || /'use strict';(var [A-Za-z0-9_$]+=\\[.+?\\]),[A-Za-z0-9_$]{1,3}[;,]/s.exec(data)?.[1], /[\\n;,]((?:var [A-Za-z0-9_$]{1,3}=function.+?;\\n\\n?){5,})[A-Za-z0-9_$]{1,3}=function/s.exec(data)?.[1]].filter(Boolean).join('\\n')\n  const fnnameresult = /[A-Za-z0-9_$]=[A-Za-z0-9_$]\\[[A-Za-z0-9_$]\\[\\d+\\]\\]\\[[A-Za-z0-9_$]\\[\\d+\\]\\]\\|\\|null\\)&&\\([A-Za-z]=([^(]+?)(?:\\[(\\d+)\\])?\\([a-zA-Z0-9]\\)/.exec(data)\n  var fnname = fnnameresult[1]\n  if (fnnameresult[2]) fnname = new RegExp('var ' + escapeRegExp(fnname) + '\\\\s*=\\\\s*\\\\[(.+?)\\\\][,;]').exec(data)[1].split(',')[parseInt(fnnameresult[2])]\n  const _argnamefnbodyresult = new RegExp(escapeRegExp(fnname) + '=function\\\\(([^\\\\)]+)\\\\){(.+?return \\\\w(?:\\\\.join\\\\([^\\\\)]+|\\\\[[A-Za-z0-9_$]\\\\[\\\\d+\\\\]\\\\]\\\\([A-Za-z0-9_$]\\\\[\\\\d+\\\\])\\\\))};', 's').exec(data)\n  const [_, argname, fnbody] = _argnamefnbodyresult\n  return new Function([argname], helper + '\\n' + fnbody.replace(/if\\(typeof [a-zA-Z0-9\\$_]+===[^\\),;]+\\)return \\w;/, ''))\n}\ntry {\n  var unthrottle = window.imagusCache[baseJsUrl + '_unthrottle'] || parseunthrottle(basejs)\n  window.imagusCache[baseJsUrl + '_unthrottle'] = unthrottle\n} catch (e) {\n  console.error('Imagus: cannot parse unthrottle function. Error:', e)\n}\n\nfunction nt(s) {\n  var u = new URL(s)\n  var p = u.searchParams\n  var n = p.get('n')\n  if (!n) return s\n  p.set('n', unthrottle ? unthrottle(n) : '')\n  u.search = p.toString()\n  return u.toString()\n}\n\nconst getParam = (u = '') => {\n  try {\n    x.open('GET', 'https://www.youtube.com/' + u + '#youtube_pp', false)\n    x.send()\n    var param = x.responseText.match(/\"playerParams\":\"([^\"]+)\",\"playerExtra/)?.[1]\n    this._yt_player_param_ = param\n    return param\n  } catch (e) {\n    console.error('Failed to get player param', e)\n    return null\n  }\n}\nplayer_param = this._yt_player_param_\n\nconst api_key = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8'\nconst client_ver = '2.20211221.00.00'\nconst sigtime = Number(basejs.match(/signatureTimestamp\\s*:\\s*(\\d+)/)[1])\nconst vid = $[1]\n\nfunction player_response(embed) {\n  try {\n    x.open('POST', 'https://www.youtube.com/youtubei/v1/%70%6C%61%79%65%72?imagus&key=' + api_key, false)\n    x.setRequestHeader('Content-Type', 'application/json')\n    if (player_param) x.setRequestHeader('X-Goog-Visitor-Id', visit_id)\n    var data = {\n      context: {\n        client: {\n          clientName: 'WEB',\n          clientVersion: client_ver\n        }\n      },\n      videoId: vid,\n      playbackContext: {\n        contentPlaybackContext: {\n          signatureTimestamp: sigtime,\n          html5Preference: 'HTML5_PREF_WANTS'\n        }\n      },\n      contentCheckOk: true,\n      racyCheckOk: true\n    }\n    if (embed === 'agegate') data.context.client.clientScreen = 'EMBED'\n    if (embed === 'embed') data.context.client = { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' }\n    if (embed) data.context.thirdParty = { embedUrl: 'https://www.youtube.com/' }\n    if (player_param) data.params = player_param\n    x.send(JSON.stringify(data))\n    o = JSON.parse(x.responseText)\n    mfr = (o && o.microformat) || mfr\n    ps = o && o.playabilityStatus\n    return !!ps && ps.status === 'OK'\n  } catch (e) {\n    ps = { status: 'ERROR', reason: (e && e.message) || 'player response failed' }\n    return false\n  }\n}\n\nfunction video_response(embed) {\n  x.open('POST', 'https://www.youtube.com/youtubei/v1/%70%6C%61%79%65%72?imagus&key=' + api_key, false)\n  x.setRequestHeader('Content-Type', 'application/json')\n  if (player_param) x.setRequestHeader('X-Goog-Visitor-Id', visit_id)\n  var data = {\n    context: {\n      client: {\n        clientName: 'ANDROID',\n        clientVersion: '20.10.38',\n        userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',\n        osName: 'Android',\n        osVersion: '11',\n      }\n    },\n    videoId: vid,\n    playbackContext: {\n      contentPlaybackContext: {\n        signatureTimestamp: sigtime,\n        html5Preference: 'HTML5_PREF_WANTS'\n      }\n    },\n    contentCheckOk: true,\n    racyCheckOk: true\n  }\n  if (embed === 'agegate') data.context.client.clientScreen = 'EMBED'\n  if (embed === 'embed') data.context.client = { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' }\n  if (embed) data.context.thirdParty = { embedUrl: 'https://www.youtube.com/' }\n  if (player_param) data.params = player_param\n  try {\n    x.send(JSON.stringify(data))\n    vo = JSON.parse(x.responseText)\n    ps = o && o.playabilityStatus\n    return !!ps && ps.status === 'OK'\n  } catch (e) {\n    return false\n  }\n}\n\nfunction getDislikes(id) {\n  if (!config.returnDislikes) return \"\";\n\n  function apply(html, repeat = 1) {\n    let sp = that.DIV.querySelector(`#ds_${id}`);\n    if (sp) {\n      sp.innerHTML = html;\n      that.TRG.IMGS_ext_data[1][1] = that.TRG.IMGS_ext_data[1][1].replace(`<span id=\"ds_${id}\">`, '$&' + html);\n    } else if (repeat < 10) {\n      setTimeout(apply, 1000, html, repeat + 1);\n    }\n  }\n\n  fetch(`https://returnyoutubedislikeapi.com/Votes?videoId=${id}`)\n    .then(resp => resp.json()).then(dl => {\n      if (dl?.rating) {\n        var colorShift = Math.round(120 * Math.max(0, dl.rating - 3) / 2) // rates from 0 to 3 will be red; from 3 to 5: scale from red to green\n        var rateStyle = `background-color: hsl(${colorShift} 100% 31%); padding: 0 3px 0 1px; border-radius: 2px; color: white; line-height: 18px; display: inline-block`;\n        dl.rating = `<span style=\"${rateStyle}\">&#11088;${Math.round(dl.rating * 20 * 10) / 10}%</span>`;\n        apply(`Rating:\\t${dl.rating}  | &#128077;&#127995;${dl.likes?.toLocaleString()}  | &#128078;&#127995;${dl.dislikes?.toLocaleString()} <br>(by returnyoutubedislike.com)`);\n      }\n    });\n\n  return `<span id=\"ds_${id}\"></span>`;\n}\n\nconst prepResult = (res, content) => {\n  // hls\n  if (hls) res.push(['', `<imagus-extension type=\"videojs\" url=\"${hls}\"></imagus-extension>${title}`])\n  // embeded player\n  res.push(['', `<imagus-extension type=\"iframe\" url=\"https://youtube.com/embed/${$[1]}?${timeParam}\"></imagus-extension>`])\n\n  if (config.useSmallerThumbnail) res[0][0] = res[0][0].replace('maxresdefault', '0')\n\n  if (config.useSidebar) {\n    content = content.replace(/https?:\\/\\/[\\w\\.\\/?=&+@#\\-]+/g, '<a href=\"$&\" target=\"_blank\">$&</a>')\n    if (config.nativeVideoInfo && fL?.length) res.find(i => /\\.googlevideo\\.com\\/videoplayback\\?/.test(i[0]))[1] = `<imagus-extension type=\"sidebar\">${content}</imagus-extension>`\n    if (config.thumbVideoInfo) res.find(i => /\\.ytimg\\.com\\//.test(i[0]))[1] = `<imagus-extension type=\"sidebar\">${content}</imagus-extension>`\n  } else {\n    content = content.replace(/https?:\\/\\/[\\w\\.\\/?=&+@#\\-]+/g, '')\n    content = content.replace(/[\\s\\n]*\\n[\\s\\n]*/g, ' | ')\n    if (config.nativeVideoInfo && fL?.length) res.find(i => /\\.googlevideo\\.com\\/videoplayback\\?/.test(i[0]))[1] = content\n    if (config.thumbVideoInfo) res.find(i => /\\.ytimg\\.com\\//.test(i[0]))[1] = content\n  }\n  if (config.nativeVideoTopComments && config.order['native (360p)'] && fL?.length) res.find(i => /\\.googlevideo\\.com\\/videoplayback\\?/.test(i[0]))[1] = `<imagus-extension type=\"sidebar\">${getComments()}</imagus-extension>YouTube's made MP4 video with audio difficult to access. Press TAB to switch to the video's audio`\n  var orderSort = Object.entries(config.order).filter(i => i[1] > 0).sort((a, b) => a[1] - b[1]).map(i => i[0])\n  var ordered = orderSort.map(type => {\n    switch (type) {\n      case 'thumb':\n        return res[0]\n      case 'native (360p)':\n        return res[1] || res[2]\n      case 'hls (1080p/4K)':\n        return res[2] || res[1]\n      case 'embed (360p-1080p)':\n        return res[3] || res[2] || res[1]\n    }\n  })\n  ordered.length = res.length\n  ordered = ordered.filter(Boolean)\n  this.TRG.IMGS_ext_data = ordered\n  return { loop: 'imagus://extension' }\n}\n\nif (!player_param) {\n  for (let i of [null, 'embed', 'agegate'])\n    if (player_response(i)) break\n  if (ps && ['ERROR', 'LOGIN_REQUIRED'].indexOf(ps.status) != -1) player_param = getParam() || getParam('results?search_query=z')\n}\n\nif (player_param)\n  for (let i of [null, 'embed', 'agegate'])\n    if (player_response(i)) break\n\nif (ps && ['ERROR', 'LOGIN_REQUIRED'].indexOf(ps.status) != -1) return fallback('Failed to get thumbnail and video. Error: [' + ps.status + ', ' + ps.reason + ']. Using embed player as backup')\nif (!ps) return fallback('Failed to get YouTube player response. Using embed player as backup')\nif (!o || !o.videoDetails || !mfr || !mfr.playerMicroformatRenderer) return fallback('Failed to parse YouTube player response. Using embed player as backup')\n// [ps.errorScreen.playerErrorMessageRenderer.thumbnail.thumbnails[0].url, '[' + ps.status + ', ' + ps.reason + ']']\n\n//for (let i of [null, 'embed', 'agegate'])\n//  if (video_response(i)) break\n\nvar q = o.videoDetails,\n  r = mfr.playerMicroformatRenderer\nvar title = q.title,\n  lenSec = parseInt(q.lengthSeconds),\n  sText = r.title.simpleText,\n  thumbnail = r.thumbnail.thumbnails[0].url + '?noloop'\nvar ss = lenSec % 60,\n  mm = (lenSec - ss) / 60 % 60,\n  hh = (lenSec - ss - mm * 60) / 3600\nvar lenStr = (hh === 0 ? '' : hh + ':') + ('0' + mm).slice(-2) + ':' + ('0' + ss).slice(-2)\nvar rt = Number(q.averageRating)\nvar descr = [\n  `<h3>${title}</h3>`,\n  title !== sText && sText,\n  'Author:\\t<a href=\"//www.youtube.com/channel/' + q.channelId + '\" target=\"_blank\" style=\"color:white\">' + q.author + '</a>',\n  'Date:\\t' + (r.publishDate ? new Date(Date.parse(r.publishDate)).toLocaleString() : ''),\n  'Length:\\t' + lenStr,\n  'Views:\\t' + (q.viewCount | 0).toLocaleString(),\n  getDislikes(q.videoId),\n  '\\n' + q.shortDescription\n].filter(Boolean).join('\\n')\n\nif (ps.status !== 'OK') return fallback('Failed to get thumbnail and video. Error: [' + ps.status + ', ' + ps.reason + ']. Using embed player as backup')\n\nvar fs = vo?.streamingData?.formats||[]\n\nif (config.showVerticalThumbnail && fs?.[0]?.height > fs?.[0]?.width) {\n  try {\n    var oar_thumbnail\n    for (let i of ['default', '2']) {\n      oar_thumbnail = thumbnail.replace(/\\/maxres[^.]+(\\.[^?]+).*/, '/oar' + i + '$1')\n      x.open('HEAD', oar_thumbnail, false)\n      x.send()\n      if (x.status == 200) {\n        thumbnail = oar_thumbnail + '?noloop'\n        break\n      }\n    }\n  } catch (e) {}\n}\n\nfunction getComments() {\n  try {\n    let c, id\n    x.open('GET', 'https://www.youtube.com/watch?v=' + $[1], false)\n    x.send()\n    id = x.responseText.match(/\"continuationCommand\":{\"token\":\"([^\"]+)/)[1]\n    x.open('POST', 'https://www.youtube.com/youtubei/v1/next?prettyPrint=false', false)\n    x.send(`{\"context\":{\"client\":{\"clientName\":\"WEB\",\"clientVersion\":\"2.20251212.01.00\"},},\"continuation\":\"${id}\"}`)\n    c = JSON.parse(x.responseText).frameworkUpdates.entityBatchUpdate.mutations\n    c = c.flatMap(i => i.payload.commentEntityPayload || [])\n    return c.map(i => [i.author?.displayName + ' ' + i.properties?.publishedTime, i.properties?.content?.content, '&#128077;&#127995;' + (/\\d/.test(i.toolbar?.likeCountNotliked) ? i.toolbar.likeCountNotliked : 0) + (/\\d/.test(i.toolbar?.replyCount) ? ' | Replies: ' + i.toolbar.replyCount : '')].join('\\n')).join('\\n\\n')\n  } catch (e) {\n    return 'Error loading comments\\n' + e\n  }\n}\n\nif ((Number(config.order['hls (1080p/4K)']) > 0 || (Number(config.order['native (360p)'])) > 0 ) && visit_id) {\n  x.open('POST', 'https://www.youtube.com/youtubei/v1/%70%6C%61%79%65%72?imagus&key=' + api_key, false)\n  x.setRequestHeader('Content-Type', 'application/json')\n  x.setRequestHeader('X-Goog-Visitor-Id', visit_id)\n  var hls_data = {\n    context: {\n      'client': {\n        'clientName': 'VISIONOS',\n        'clientVersion': '1.02',\n        'deviceMake': 'Apple',\n        'deviceModel': 'RealityDevice17,1',\n        'userAgent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',\n        'osName': 'visionOS',\n        'osVersion': '26.5.23O471',\n      }\n    },\n    videoId: vid,\n    playbackContext: {\n      contentPlaybackContext: {\n        signatureTimestamp: sigtime,\n        html5Preference: 'HTML5_PREF_WANTS'\n      }\n    },\n    contentCheckOk: true,\n    racyCheckOk: true\n  }\n  x.send(JSON.stringify(hls_data))\n  hls = JSON.parse(x.responseText).streamingData\n  vo = hls.adaptiveFormats\n  console.log('imagus',vo)\n  hls = hls?.hlsManifestUrl\n}\nif (!fs) return prepResult([[thumbnail, '']], '<h3>No suitable formats to download, probably livestreaming</h3><br>' + descr)\nfs.forEach(function(format) {\n  if (format.url) { f[format.itag] = nt(format.url); return; }\n  cipher = new URLSearchParams(format.signatureCipher)\n  if (cipher.get('sig')) { f[format.itag] = `${cipher.get('url')}&signature=${cipher.get('sig')}`; return; }\n  g = true\n})\nif (g) {\n  try {\n    descr = '*' + descr\n    const parseDecsig = data => {\n      if (data.startsWith('var script')) {\n        // they inject the script via script tag\n        const obj = {}\n        const document = {\n          createElement: () => obj,\n          head: { appendChild: () => {} }\n        }\n        eval(data)\n        data = obj.innerHTML\n      }\n      const fnnameresult = /=([a-zA-Z0-9\\$_]+?)\\(decodeURIComponent/.exec(data)\n      const fnname = fnnameresult[1]\n      const _argnamefnbodyresult = new RegExp(escapeRegExp(fnname) + '=function\\\\((.+?)\\\\){(.+?)}').exec(data)\n      const [_, argname, fnbody] = _argnamefnbodyresult\n      const helpernameresult = /;(.+?)\\..+?\\(/.exec(fnbody) || /;([A-Za-z0-9_$]+)/.exec(fnbody)\n      const helpername = helpernameresult[1]\n      const helperresult = new RegExp('var ' + escapeRegExp(helpername) + '={[\\\\s\\\\S]+?};').exec(data)\n      const helper = helperresult[0]\n      const helper2 = /'use strict';(var [A-Za-z0-9_$]+=[\"'][^\\n]+?[\"']\\.split\\([\"'][^\\n]+?[\"']\\)),/.exec(data)?.[1] || /'use strict';(var [A-Za-z0-9_$]+=\\[.+?\\]),[A-Za-z0-9_$]{1,3}[;,]/s.exec(data)?.[1] || ''\n      return new Function([argname], helper + '\\n' + helper2 + '\\n' + fnbody)\n    }\n    decsig = parseDecsig(basejs)\n  } catch (ex) {\n    decsig = () => { return }\n    console.error(ex)\n  }\n  fs.forEach(function(format) {\n    if (f[format.itag]) return\n    cipher = new URLSearchParams(format.signatureCipher)\n    f[format.itag] = nt(`${cipher.get('url')}&${cipher.get('sp') || 'signature'}=${decsig(cipher.get('s'))}`)\n  })\n}\n\nif (__ytMseItem) {\n  fL = null\n  fH = null\n} else {\n  fL = vo && vo.find(i=>i.mimeType.includes('audio'))?.url\n  fH = vo && vo.find(i=>i.height < window.screen.height)?.url\n}\nvar ct = (timeParam ? '#' + timeParam : '') + '#mp4'\n\nvar res = [[thumbnail, title]]\nif (__ytMseItem) {\n  res.push(__ytMseItem)\n} else if (fH) {\n  fH = ['#' + fH + ct, fL + ct]\n  res.push([fH, \"YouTube's made MP4 video with audio difficult to access. Press TAB to switch to the video's audio\"])\n}\nreturn prepResult(res, descr)",
        "useimg": 1,
        "img": "^(?:i(?:\\d|mg)?\\.ytimg\\.com/(?:vi|an_webp)[^/]*/([\\w\\-]{11})/(?:[\\w]+?)\\.(?:\\w+)(?!.*[&?]noloop)|^(?:(?:(?:(?:\\w+\\.)?[yY][oO][uU][tT][uU][bB][eE](?:-nocookie|kids)?\\.com|youtube\\.googleapis\\.com)/(?:.*?\\#/)?(?:(?:(?:v|embed|e|shorts)/(?!videoseries|live_stream))|(?:(?:(?:watch|movie)(?:_popup)?(?:\\.php)?/?)?(?:\\?|\\#!?)(?:.*?[&;])??v=)))|youtu\\.be/)([0-9A-Za-z_-]{11})(?!&lc=)(?:\\?(thumb\\b))?(?:[?&](?:star)?t=(\\d+(?:\\.\\d+)?)s?)?(?:&end=(\\d+(?:\\.\\d+)?)s?)?.*$)",
        "loop": 2,
        "note": "Combined official-like YouTube filter + optional MSE sound item for Imagus Reborn MD.\nRequires extension support for videojs-ytmse markers (MSE preview + 720p+ remux Save).\nIf MSE is unavailable, falls back to the standard rich YouTube album (native MP4 is video-only).\nKey must be _YOUTUBE (leading underscore) so sieve updates preserve this manual override.\nBase rich rule: Imagus-Sieve-RuBoard YOUTUBE (2026-12-15). Updated manually with README; not auto-updated."
    }
}
~~~
<!-- YOUTUBE_COMBINED_RULE_END_RU -->

**Minimal-правило `_YOUTUBE` (MSE-превью + только Save):**

<!-- YOUTUBE_MINIMAL_RULE_START_RU -->
~~~json
{
    "_YOUTUBE": {
        "link": "^(?:(?:(?:(?:\\w+\\.)?[yY][oO][uU][tT][uU][bB][eE](?:-nocookie|kids)?\\.com|youtube\\.googleapis\\.com)/(?:.*?\\#/)?(?:(?:(?:v|embed|(?:liv)?e|shorts)/(?!videoseries|live_stream))|(?:(?:(?:watch|movie)(?:_popup)?(?:\\.php)?/?)?(?:\\?|\\#!?)(?:.*?[&;])??v=)))|youtu\\.be/)([0-9A-Za-z_-]{11})(?:\\?(thumb\\b))?(?:[?&](?:star)?t=(\\d+(?:\\.\\d+)?)s?)?(?:&end=(\\d+(?:\\.\\d+)?)s?)?.*$",
        "res": ":\n/*IMAGUS_ASYNC*/\n// IMAGUS_YT_MSE_RULE_V1\nreturn (async function mdYtMseRuleBody($) {\n    const videoId = $[1];\n    if (!videoId) return \"\";\n    const resp = await this.mdYtPlayer(videoId);\n    if (!resp || !resp.ok || !resp.player) return \"\";\n    const o = resp.player;\n    if (o.playabilityStatus?.status !== \"OK\") return \"\";\n\n    const ad = o.streamingData?.adaptiveFormats || [];\n    const isAvcMp4 = (f) => !!(f && f.url && /^video\\/mp4/i.test(f.mimeType || \"\") && /avc1/i.test(f.mimeType || \"\"));\n    const isAacMp4 = (f) => !!(f && f.url && /^audio\\/mp4/i.test(f.mimeType || \"\") && /mp4a/i.test(f.mimeType || \"\"));\n    const hasRanges = (f) => !!(f && f.url && f.initRange && f.indexRange);\n    const mediaRes = (f) => {\n        const w = Number(f.width) || 0, h = Number(f.height) || 0;\n        return w && h ? Math.min(w, h) : (h || w || 0);\n    };\n    const supported = (f) => {\n        try { return typeof MediaSource === \"undefined\" || MediaSource.isTypeSupported(f.mimeType); }\n        catch (_) { return true; }\n    };\n    const rankAudio = (a, b) => {\n        const ad = a.isDrc ? 1 : 0, bd = b.isDrc ? 1 : 0;\n        if (ad !== bd) return ad - bd;\n        const as = supported(a) ? 0 : 1, bs = supported(b) ? 0 : 1;\n        if (as !== bs) return as - bs;\n        const at = a.isDrc || a.xtags ? 1 : 0, bt = b.isDrc || b.xtags ? 1 : 0;\n        if (at !== bt) return at - bt;\n        return (b.bitrate || 0) - (a.bitrate || 0);\n    };\n\n    const videos = ad.filter((f) => isAvcMp4(f) && hasRanges(f))\n        .sort((a, b) => mediaRes(b) - mediaRes(a) || (b.bitrate || 0) - (a.bitrate || 0));\n    const audios = ad.filter((f) => isAacMp4(f) && hasRanges(f));\n    if (!videos.length || !audios.length) return \"\";\n\n    // Preview: highest AVC <=720p (fall back to the lowest available so a\n    // video that only exposes larger renditions can still preview).\n    const previewV = videos.find((f) => mediaRes(f) <= 720) || videos[videos.length - 1];\n    // Save: >=720p and <=1080p; highest first (1080p, then 720p). No silent or\n    // sub-720p save target is produced.\n    const downloadV = videos.find((f) => {\n        const r = mediaRes(f);\n        return r >= 720 && r <= 1080;\n    }) || null;\n    if (!previewV) return \"\";\n\n    // Group audio formats by track, pick the best usable format per track.\n    const groups = new Map();\n    for (const f of audios) {\n        const tr = f.audioTrack || null;\n        const id = tr?.id || \"(no-track)\";\n        let g = groups.get(id);\n        if (!g) {\n            g = { id, track: tr, format: f, isAuto: !!tr?.isAutoDubbed, isDefault: !!tr?.audioIsDefault, name: tr?.displayName || \"\" };\n            groups.set(id, g);\n        }\n        if (rankAudio(f, g.format) < 0) g.format = f;\n        if (tr?.audioIsDefault) g.isDefault = true;\n        if (tr?.displayName) g.name = tr.displayName;\n    }\n    const allGroups = [...groups.values()];\n    const nonAuto = allGroups.filter((g) => !g.isAuto);\n    const norm = (s) => String(s || \"\").toLowerCase();\n    let prefs = [];\n    try {\n        prefs = (navigator.languages && navigator.languages.length ? [...navigator.languages] : [navigator.language || \"en\"]).map(norm);\n    } catch (_) { prefs = [\"en\"]; }\n    const trackCode = (g) => norm(g.id).replace(/\\.\\d+$/, \"\");\n    const matchLang = (g, p) => {\n        if (!g.track) return false;\n        const code = trackCode(g), prim = code.split(\"-\")[0], pp = p.split(\"-\")[0];\n        if (code === p || prim === pp) return true;\n        const name = norm(g.name);\n        return name === p || name.startsWith(p + \" \") || name.startsWith(pp + \" \") || name.includes(\"(\" + pp);\n    };\n    const pickFrom = (pool) => pool.slice().sort((a, b) =>\n        (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || rankAudio(a.format, b.format))[0];\n\n    // Hard rule: browser-language track among non-auto-dubs, then original/\n    // default non-auto-dub, then any non-auto-dub, then matching auto-dub,\n    // then any available audio. Never returns \"silence\" when audio exists.\n    let aud = null;\n    for (const lang of prefs) {\n        const m = nonAuto.filter((g) => matchLang(g, lang));\n        if (m.length) { aud = pickFrom(m); break; }\n    }\n    if (!aud) {\n        const def = nonAuto.filter((g) => g.isDefault || /original/i.test(g.name));\n        if (def.length) aud = pickFrom(def);\n    }\n    if (!aud && nonAuto.length) aud = pickFrom(nonAuto);\n    if (!aud) {\n        for (const lang of prefs) {\n            const m = allGroups.filter((g) => matchLang(g, lang));\n            if (m.length) { aud = pickFrom(m); break; }\n        }\n    }\n    if (!aud && allGroups.length) aud = pickFrom(allGroups);\n    if (!aud) return \"\";\n\n    const metaFmt = (f) => {\n        const tr = f.audioTrack || null;\n        return {\n            url: f.url,\n            mime: f.mimeType,\n            itag: f.itag,\n            bitrate: f.bitrate || 0,\n            width: f.width || 0,\n            height: f.height || 0,\n            initRange: f.initRange,\n            indexRange: f.indexRange,\n            contentLength: f.contentLength,\n            approxDurationMs: Number(f.approxDurationMs) || 0,\n            audioTrack: tr ? {\n                id: tr.id || \"\",\n                displayName: tr.displayName || \"\",\n                audioIsDefault: !!tr.audioIsDefault,\n                isAutoDubbed: !!tr.isAutoDubbed\n            } : null,\n            isDrc: !!f.isDrc\n        };\n    };\n\n    const pv = metaFmt(previewV);\n    const av = metaFmt(aud.format);\n    const dv = downloadV ? metaFmt(downloadV) : null;\n    const title = o.videoDetails?.title || \"\";\n    const thumb = o.videoDetails?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || (\"https://i.ytimg.com/vi/\" + videoId + \"/hqdefault.jpg\");\n    const startTime = Math.max(0, Number(parseFloat($[3]) || 0) || 0);\n    const meta = {\n        kind: \"youtube-mse-v1\",\n        videoId,\n        title,\n        startTime,\n        durationMs: Number(pv.approxDurationMs || av.approxDurationMs || 0) || 0,\n        previewVideo: pv,\n        downloadVideo: dv && dv.itag !== pv.itag ? dv : null,\n        audio: av,\n        canSave: !!downloadV,\n        saveReason: downloadV ? \"\" : \"720p+ AVC MP4 with AAC audio is unavailable\"\n    };\n\n    let b64;\n    try { b64 = btoa(unescape(encodeURIComponent(JSON.stringify(meta)))); }\n    catch (_) { try { b64 = btoa(JSON.stringify(meta)); } catch (e) { return \"\"; } }\n\n    const caption = `<imagus-extension type=\"videojs-ytmse\" data=\"${b64}\"></imagus-extension>` + title;\n    const res = [[thumb, title], [pv.url + \"#mp4\", caption]];\n    return res;\n}).call(this, $);"
    }
}
~~~
<!-- YOUTUBE_MINIMAL_RULE_END_RU -->

### Папка загрузок и увеличение маленьких изображений

Обе настройки находятся на странице настроек:

- **Папка в Загрузках для сохранения** (**Настройки → Общие**): подпапка внутри папки «Загрузки» браузера. Оставьте пустой, чтобы сохранять непосредственно в «Загрузки». Поддерживаются заполнители: `{page_domain}`, `{link_domain}` (домен ссылки, на которую наведён курсор, а не медиафайла), `{file_domain}` (домен самого медиафайла), `{y}`, `{m}`, `{d}` — например `{page_domain}/{y}-{m}`. Неизвестные заполнители заменяются на `unknown`, небезопасные сегменты пути очищаются.
- **Масштабировать маленькие изображения по размеру окна** (**Настройки → Внешний вид**, горячая клавиша по умолчанию `` ` ``, переназначается): при открытом попапе переключает растягивание маленьких изображений до размера окна.

> **Область действия:** папка загрузок применяется и к одиночному **Save** на попапе при наведении, и к массовым загрузкам (**Массовая загрузка** / **Gallery Save**): все они передают вычисленную папку как префикс `filename` в `chrome.downloads.download()`. Расширение не использует `chrome.downloads.onDeterminingFilename`, поэтому другие расширения и менеджеры загрузок не затрагиваются.

---

## Примеры использования 📖

### Базовое наведение для увеличения

```
1. Перейти в любую галерею изображений (например, Imgur, Pinterest)
2. Навести курсор на миниатюру
3. Полноразмерное изображение появляется автоматически
4. Нажать для открытия в новой вкладке или сохранения
```

### Массовая загрузка (быстрый старт)

```
1. Перейти на страницу с несколькими изображениями/видео
2. Нажать Ctrl+Q (или нажать кнопку **Download All Media** в попапе расширения)
3. Вкладка прогресса открывается автоматически
4. Отслеживать статус загрузки в реальном времени
5. Отменить или повторить неудачные загрузки по мере необходимости
```

### Поиск галерей (экспериментально)

```
1. Настройки → Массовая загрузка → включите Поиск галерей (экспериментально) (по умолчанию выключено)
2. Откройте сайт, где страница по ссылке миниатюры не совпадает с regex `link` правила сайта (например, коллекция магазина)
3. Наведите на миниатюру: страница по ссылке откроется как альбом, если на ней 2+ подходящих изображений
4. Листайте альбом колесом, нажмите A для сетки или используйте Save Selected / Save All
5. Для массового скана выберите Обработка альбомов → "Все галереи на странице",
   а при необходимости задайте Макс. страниц галерей за скан (0 — все страницы)
```

Правила сайта в приоритете: если regex `link` какого-либо правила совпадает с URL страницы по ссылке, generic-разбор пропускается.

**Два параметра**

- **Поиск галерей (экспериментально)** — главный переключатель; по умолчанию выключен. Если включён,
  страница по ссылке миниатюры с 2+ подходящими изображениями открывается как альбом, но только
  если ни одно правило сайта не совпало с URL этой страницы.
- **Макс. страниц галерей за скан** — сколько страниц по ссылкам массовый скан может открыть
  в поисках галерей. `0` — все страницы. Считаются только новые загрузки страниц; альбом,
  уже найденный при наведении, переиспользуется, а само наведение этим лимитом не ограничено.

**Взаимодействие с обработкой альбомов**

| Обработка альбомов | Поиск галерей в массовом скане |
|---|---|
| Только видимое | Выключен: только элементы, видимые на странице, ссылки на страницы не открываются |
| Видимое + открытая галерея | Только собственная галерея страницы; карточки по ссылкам не открываются (пагинация идёт по правилу, не generic) |
| Все галереи на странице | Страницы по ссылкам, включая другие сайты в этом режиме, в пределах лимита страниц |

Режим считывается при старте скана, поэтому его изменение во время скана применится к следующему.
Наведение на том же сайте работает в любом режиме; страница на другом сайте открывается только
в режиме **Все галереи на странице**. Эти параметры управляют только поиском — Gallery Save всегда
использует полный альбом открытой галереи.

### Gallery Save (сохранение из галереи)

```
1. Навести на ссылку с альбомом и открыть сетку галереи (кнопка G в тулбаре или клавиша A)
2. Отметить элементы чекбоксами или нажать Select all
3. Нажать Save Selected (N) или Save All — проверенные полноразмерные URL уходят прямо в очередь загрузок
4. Ссылки без загруженной превью автоматически разрешаются через движок Imagus при сохранении
5. Прогресс отображается в той же вкладке, что и при массовой загрузке
```

### Функции вкладки прогресса

| Функция | Описание |
|---------|----------|
| **Основные счётчики** | **Downloaded**, **In progress**, **Failed** |
| **Details** | Раскрываемый блок: **Found (elements)**, **Prefiltered**, **Skipped**, **Rows in List**, **Completed in List**, **Failed (rows)**, **Canceled** |
| **Список файлов** | Превью, информация о файле, размер, статус, прогресс и действия; у неудачных/отменённых строк есть кнопка **Retry** |
| **Управление** | **Pause** / **Resume**, **Cancel All**, **Clear Completed**, **Clear All**, **Refresh** |
| **Save Log** | Экспортирует текстовый диагностический файл: таблицу элементов, статистику сеанса, **Event timeline**, диагностику сканирования, активные настройки и версию расширения |

### Параметры фильтрации

Эти настройки находятся в **Настройки → Массовая загрузка**:

- **Искл. расширения** — расширения/MIME-типы через запятую, которые нужно пропускать (по умолчанию `.svg, .ico, .gif`).
- **Искл. ключевые слова (CSS/Text)** — слова через запятую; элемент пропускается, если слово совпадает с его текстом/alt/title как отдельное слово или встречается как сегмент/параметр URL (по умолчанию `ad, banner, icon, logo, avatar, profile, user`).
- **Мин. размер изображения (КБ)** / **Мин. размер видео (МБ)** — пропускать файлы меньше этих значений; `0` отключает соответствующий лимит (по умолчанию `45` КБ и `2` МБ).
- **Загружать неизвестные типы** — если снято, элементы с нераспознанным MIME-типом (не изображение/видео) пропускаются.

### Горячие клавиши

Горячие клавиши по умолчанию (переназначаются в **Настройки → Сочетания клавиш**; настройка **Неактивные сочетания клавиш при редактировании текста** отключает их при вводе текста):

| Клавиши | Действие |
|---------|----------|
| `Ctrl+Q` | Запустить массовую загрузку на текущей странице (переназначается в **Настройки → Сочетания клавиш**) |
| `Ctrl+Shift+S` | Сохранить весь активный альбом без открытия Gallery Mode (то же, что кнопка **D** на альбомах; переназначается) |
| `A` | Открыть/закрыть сетку галереи при открытом попапе (затем отметить элементы и нажать **Save Selected (N)** / **Save All**) |
| `Tab` | Переключить предпочтение HD/стандартного разрешения (hiRes) при открытом оверлее |
| `P` | Открыть страницу настроек при открытом попапе |

Скрытая комбинация `Shift+Q` больше не дублирует массовую загрузку: при необходимости назначьте действие **Массовая загрузка с текущей страницы** на неё (или другую клавишу) в редакторе сочетаний.

Отмена доступна кнопкой **Cancel All** на вкладке прогресса; **Pause** / **Resume** останавливают и продолжают очередь.

---

## Решение проблем 🔧

### Распространенные проблемы

| Проблема | Решение |
|----------|---------|
| Расширение не загружается | Включите режим разработчика (Chrome); в Firefox повторите загрузку временного дополнения после перезапуска браузера |
| Расширение неактивно / массовая загрузка не запускается | Разрешите user scripts для расширения: Chrome — страница «Детали» расширения → **Allow user scripts**; Firefox — выдайте опциональное разрешение **userScripts**, когда его запросит страница настроек. Обновите страницу и повторите |
| Загрузки не работают | Проверьте **Таймаут разрешения (с)**, **Искл. расширения** и **Искл. ключевые слова (CSS/Text)** в **Настройки → Массовая загрузка** |
| Service Worker приостанавливается | Периодический alarm удерживает воркер активным во время длинных сканирований; контент-скрипт также проигрывает тихий зацикленный аудиопоток как вторичный keep-alive |
| Правила фильтров не работают | Проверьте синтаксис JavaScript и регулярных выражений в правиле на вкладке **Фильтры**; при необходимости включите **Включить отладку правил** в панели **≡** (**Подробности**) |

### Режим отладки

```javascript
// В MV3 нет background page — инспектируйте Service Worker:
// chrome://extensions/ → Imagus Reborn MD → "service worker"

// В консоли любой страницы расширения (настройки / прогресс):
chrome.storage.local.get(null, console.log)
```

### Оптимизация производительности

```
1. Уменьшите параллелизм на медленных соединениях (например, Макс. параллельных фильтров 3 вместо 5)
2. Увеличьте Мин. размер изображения / Мин. размер видео, чтобы пропускать мелкие файлы
3. Добавьте больше исключённых ключевых слов для проблемных сайтов
4. Увеличьте Таймаут разрешения (с) для медленных хостов; уменьшите Макс. параллельных фильтров при rate-limit
```

---

## Что изменилось относительно стабильной 2026.7.25.1

Эта сборка — экспериментальный оверлей поверх Imagus Reborn. По сравнению со стабильной веткой 2026.7.25.1 подсистема массовой загрузки существенно переработана, а поздние исправления upstream (по v2026.12.14) портированы:

### Массовая загрузка и альбомы
- Двухфазное сканирование: контент-скрипт собирает медиа и применяет правила сайтов; service worker валидирует кандидатов через HEAD/GET, применяет фильтры по размеру/типу/ключевым словам и скачивает через очередь с ограничением параллелизма и circuit breaker на хост.
- Режимы **Обработка альбомов** (**Только видимое** / **Видимое + открытая галерея** / **Все галереи на странице**) применяются к массовому сканированию; альбомы при наведении и Gallery Save сохраняют полный альбом. Альбомы из ссылок-страниц (например, `/s/`-просмотрщики) становятся ленивыми шагами обхода, а не скачиваются как HTML.
- **Поиск галерей (экспериментально, по умолчанию выключен)**: если regex `link` ни одного правила сайта не совпал с URL страницы по ссылке миниатюры, расширение может загрузить эту страницу и показать её медиа как альбом. Наведение открывает не более одной страницы на наведение; массовый скан ограничен параметром **Макс. страниц галерей за скан**; на другие сайты переходит только в режиме **Все галереи на странице**.
- **Gallery Save**: в сетке галереи есть чекбоксы и кнопки **Select all**, **Save Selected (N)** и **Save All**; ещё не загруженные превью разрешаются через движок расширения по требованию, отправка идёт чанками.
- Большие альбомы могут придерживаться до подтверждения перед скачиванием (порог **Предупреждать перед загрузкой отложенных изображений альбомов, если их больше N (0 — не спрашивать)**); вкладка прогресса предлагает **Resume** / **Cancel**.
- Управление на вкладке прогресса: **Pause** / **Resume**, **Cancel All** (с подтверждением), **Clear Completed**, **Clear All**, **Refresh**, построчный **Retry**; основные счётчики **Downloaded / In progress / Failed** и раскрываемый блок **Details**.
- **Save Log** экспортирует диагностику: таблицу элементов, статистику сеанса, **Event timeline**, диагностику сканирования, активные настройки и версию расширения.
- **Обход hotlink-защиты**: при 403/404 разрешение повторяется через вкладку-инициатор (same-origin cookies + Referer); ответы 429/503 считаются rate-limit и не вызывают шквал повторов.
- Массовая загрузка и одиночное сохранение используют `chrome.downloads.download()` вместо клика по `a download`, поэтому запуск загрузки не навигирует сканирующую вкладку; keepalive-alarm и тихий аудиопоток удерживают service worker во время долгих сеансов; состояние сеанса восстанавливается после перезапуска worker.
- **Папка в Загрузках для сохранения** поддерживает `{page_domain}`, `{link_domain}`, `{file_domain}`, `{y}`, `{m}`, `{d}` и применяется и к одиночному сохранению, и к массовой загрузке/Gallery Save (реализовано без `chrome.downloads.onDeterminingFilename`).

### Портировано из upstream
- **v2026.9.6**: кнопка **Copy URL (C)** в тулбаре попапа (двойной клик копирует весь альбом чистыми URL); `{file_domain}` и исправленный `{link_domain}` вычисляются в контент-скрипте; приглушённые видео больше не ставятся на паузу при наведении; исправлено позиционирование попапа в iframe ([upstream #135](https://github.com/hababr/Imagus-Reborn/issues/135)); **Format** в редакторе фильтров форматирует все открытые редакторы; кнопки тулбара — настоящие `<button>`; свежие установки по умолчанию используют режим full-zoom original.
- **v2026.9.14 – v2026.11.14**: полный заголовок при наведении, кнопка **T** для копирования заголовка, **Ctrl+Space** play/pause и ускорение при удержании, опция перехода по времени альбома одной стрелкой, копирование изображения и окно сообщений в попапе, исправление переключателя grants, перетаскивание/поиск/удаление и горячие клавиши в SieveUI, турецкая локаль, ориентация регулятора громкости, перенос заголовка, подстановки имён файлов/доменов и CSP-безопасная обработка заголовка/галереи.
- **v2026.11.14 – v2026.12.14**: runtime-сообщения, мост iframe и MAIN-world hook, асинхронное преобразование правил и безопасная обработка resolve, улучшенное определение источника медиа в `find`, защита от отменённого resolve и сохранение заголовка, исправления повёрнутого видео и попапа альбома, подсказки действий колёса мыши и улучшения редактора горячих клавиш.
- **YouTube MSE-превью со звуком**: опциональные правила `_YOUTUBE` (см. **Опциональное правило YouTube со звуком (вручную)**) добавляют MSE-пункт видео со звуком и remux Save для 720p+ AAC, когда это доступно; стандартное remote-правило `YOUTUBE` не изменяется, а правило с префиксом `_` переживает обновление фильтров.
- Намеренно НЕ портировано из upstream 9.6: SPA-reinit при каждой смене URL ([upstream #143](https://github.com/hababr/Imagus-Reborn/issues/143)) и переделка Ctrl+C ([upstream #144](https://github.com/hababr/Imagus-Reborn/issues/144)); копирование заголовка по Ctrl+C сохранено, а копирование альбома вынесено на кнопку **C**.

### Обновление фильтров и обработка медиа
- URL репозитория фильтров настраивается в **Настройки → Фильтры → ≡ (Подробности)**; при ответе GitHub 429 обновление переключается на зеркало jsDelivr; используются условные запросы, индикатор обновления сбрасывается после успешного обновления, а принудительные обновления обходят условные запросы.
- Общий ключ дедупликации нормализует HD-маркер `#`, `//`, query у медиафайлов и `.jpeg`/`.jpg`; элементы-контейнеры покрывают вложенные медиа; протокольно-относительные URL приводятся к абсолютному виду; при мёртвом кандидате берётся следующий; HTML-страницы не считаются скачанными файлами.
- Правила, начинающиеся с `_`, сохраняются при автоматическом обновлении.

> **Статус:** движок массовой загрузки находится в активной разработке и может меняться между релизами.

---

## 📄 License / Лицензия

```
MIT License

Copyright (c) Imagus Mass Download Mod Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Bundled third-party components retain their own licenses — for example, MP4Box.js is covered by `vendor/LICENSE-mp4box.txt`, and Video.js / videojs-contrib-quality-levels components are under Apache License 2.0.

---

## 🔗 Links / Ссылки

| Resource | Link |
|----------|------|
| **Original Imagus** | https://github.com/Zren/chrome-extension-imagus |
| **Imagus Reborn (MV3)** | https://github.com/hababr/Imagus-Reborn |
| **This Repository** | https://github.com/Sucotasch/Imagus-Mass-Download-Mod |
| **Chrome Web Store** | Not published; install as an unpacked extension (see Installation) |
| **Manifest V3 Docs** | https://developer.chrome.com/docs/extensions/mv3/intro/ |

---

*Last Updated: 2026-12-29 | Version: 2026.12.29.1 (Chrome + Firefox 136+)*
