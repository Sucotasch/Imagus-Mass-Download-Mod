import { readFileSync } from 'fs';

// 2026-11-29: this file used to print defaults-ok=false and still exit 0, so it
// could never fail. It now asserts, and it pins hz.toolbarButtons: the string is
// the toolbar ORDER (content.js builds the bar from its characters), and the
// 11.14 port added the I/T/# buttons while leaving the default on the old
// "XSOCGIRP" — fresh installs and Settings→Reset silently lost T and #.
const EXPECTED_TOOLBAR = 'XSOCTIG#RP';
let failed = false;

for (const t of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const d = JSON.parse(readFileSync(`${t}/data/defaults.json`, 'utf8'));
    const ok = !!d.da
        && d.keys.downloadAll === 'Q'
        && d.hz.saveDir === ''
        && d.hz.scaleUp === false
        && d.keys.toggleScaleUp === '`'
        && d.hz.customCss.length < 400
        && d.hz.toolbarButtons === EXPECTED_TOOLBAR;
    console.log(`${t}: defaults-ok=${ok} (da=${!!d.da}, dl=${d.keys.downloadOrder ?? d.keys.downloadAll}, saveDir='${d.hz.saveDir}', scaleUp=${d.hz.scaleUp}, toggle='${d.keys.toggleScaleUp}', cssLen=${d.hz.customCss.length}, toolbar='${d.hz.toolbarButtons}')`);
    if (!ok) failed = true;
}

if (failed) {
    console.error('defaults check FAILED');
    process.exit(1);
}
console.log('defaults ok (both trees, toolbar pinned)');
