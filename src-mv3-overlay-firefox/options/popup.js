'use strict';

document.addEventListener('DOMContentLoaded', function () {
    const downloadBtn = document.getElementById('downloadAllBtn');
    const statusDiv = document.getElementById('status');

    // Album expansion mode: the same da.albumMode pref the options page edits.
    const albumMode = document.getElementById('albumMode');
    const albumHint = document.getElementById('albumHint');
    const albumMore = document.getElementById('albumMoreLink');
    const albumNextScan = document.getElementById('albumNextScan');
    const t = function (key, fallback) {
        try { return chrome.i18n.getMessage(key) || fallback; } catch (e) { return fallback; }
    };
    const hintKeys = {
        visible: 'DA_ALBUM_MODE_VISIBLE_HINT',
        current: 'DA_ALBUM_MODE_CURRENT_HINT',
        all: 'DA_ALBUM_MODE_ALL_HINT'
    };
    const hintFallback = {
        visible: 'Only the items visible on this page. Albums are not expanded.',
        current: 'The same, plus every page (pagination) of the gallery you are in. Galleries linked from the page are not touched.',
        all: 'Every gallery reachable from the page — the one you are in, linked and scroll-loaded ones — with all their pages. The most expensive mode; the scan can be stopped.'
    };
    const setHint = function (mode) {
        if (albumHint) albumHint.textContent = t(hintKeys[mode] || hintKeys.current, hintFallback[mode] || hintFallback.current);
    };
    const refreshScanState = function () {
        if (!albumNextScan) return;
        chrome.runtime.sendMessage({ cmd: 'getDownloadStatus', compact: true }, function (resp) {
            if (chrome.runtime.lastError) return;
            const active = !!(resp && (resp.phase === 'scan' || resp.phase === 'tail'));
            albumNextScan.textContent = active ? t('DA_ALBUM_MODE_NEXT_SCAN', 'Applies to the next scan while one is running.') : '';
            albumNextScan.style.display = active ? 'block' : 'none';
        });
    };
    const label = document.getElementById('albumModeLabel');
    if (label) label.textContent = t('DA_ALBUM_MODE_SHORT', 'Albums');
    const optText = {
        visible: t('DA_ALBUM_MODE_VISIBLE', 'Visible only'),
        current: t('DA_ALBUM_MODE_CURRENT', 'Visible + this gallery'),
        all: t('DA_ALBUM_MODE_ALL', 'All galleries on the page')
    };
    if (albumMode) {
        for (const opt of albumMode.options) if (optText[opt.value]) opt.textContent = optText[opt.value];
        chrome.storage.local.get('da', function (r) {
            let da = r && r.da;
            try { if (typeof da === 'string') da = JSON.parse(da); } catch (e) { da = null; }
            const mode = (da && da.albumMode) || 'current';
            albumMode.value = mode;
            setHint(mode);
            refreshScanState();
        });
        albumMode.addEventListener('change', function () {
            setHint(albumMode.value);
            refreshScanState();
            chrome.runtime.sendMessage({ cmd: 'savePrefs', prefs: { da: { albumMode: albumMode.value } } }, function () {
                void chrome.runtime.lastError;
            });
        });
    }
    if (albumMore) albumMore.addEventListener('click', function (e) {
        e.preventDefault();
        chrome.runtime.openOptionsPage();
        window.close();
    });

    downloadBtn.addEventListener('click', async function () {
        downloadBtn.disabled = true;
        statusDiv.textContent = 'Initializing mass download...';

        try {
            // Send to background script, which proxies to the content script.
            // Direct chrome.tabs.sendMessage from popup fails in Chrome MV3 because
            // content.js onMessage doesn't call sendResponse, closing the channel.
            chrome.runtime.sendMessage({ cmd: 'downloadAll' }, function (response) {
                if (chrome.runtime.lastError) {
                    statusDiv.textContent = 'Error: Could not connect to the page. Please refresh the page and ensure Developer Mode is on.';
                    downloadBtn.disabled = false;
                } else if (response && response.status === 'error') {
                    statusDiv.textContent = 'Error: ' + (response.message || 'The page did not acknowledge the scan.');
                    downloadBtn.disabled = false;
                } else if (response && response.status === 'already running') {
                    statusDiv.textContent = 'A scan is already running on this page.';
                    downloadBtn.disabled = false;
                } else {
                    // Audit N-10: the popup never receives updateStatus (the SW
                    // pushes status only to the progress tab) and it closes
                    // itself below — constant string via textContent.
                    statusDiv.textContent = 'Scan initiated! Opening progress tab...';
                    setTimeout(window.close, 2000);
                }
            });
        } catch (err) {
            statusDiv.textContent = 'Error: ' + err.message;
            downloadBtn.disabled = false;
        }
    });
});
