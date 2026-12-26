import { readFileSync } from 'fs';

// 2026-12-26 (upstream 12.25 rebase): defaults moved from legacy `keys` to
// `keybindings` (empty overrides = registry defaults) and the toolbar gained
// the album-save D button between S and O.  hz.toolbarButtons is the toolbar
// ORDER (content.js builds the bar from its characters), so it is pinned here.
const EXPECTED_TOOLBAR = 'XSDOCFTIG#RP';
let failed = false;

for (const t of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const d = JSON.parse(readFileSync(`${t}/data/defaults.json`, 'utf8'));
    const ok = !!d.da
        && !!d.keybindings && typeof d.keybindings === 'object' && !Array.isArray(d.keybindings)
        && !('keys' in d)
        && d.hz.saveDir === ''
        && d.hz.scaleUp === false
        && d.hz.customCss.length < 400
        && d.hz.asyncRules === true
        && d.hz.displayMessages === true
        && d.hz.toolbarButtons === EXPECTED_TOOLBAR;
    console.log(`${t}: defaults-ok=${ok} (da=${!!d.da}, keybindings=${JSON.stringify(d.keybindings)}, saveDir='${d.hz.saveDir}', scaleUp=${d.hz.scaleUp}, cssLen=${d.hz.customCss.length}, toolbar='${d.hz.toolbarButtons}')`);
    if (!ok) failed = true;
}

if (failed) {
    console.error('defaults check FAILED');
    process.exit(1);
}
console.log('defaults ok (both trees, toolbar pinned)');
