// Regenerate mass-download/content-block.js from content/content.js for both
// overlays. The block is a reference mirror, checked by md-marker-check; this
// keeps a manual edit of content.js from silently diverging from the mirror.
//
// Run: node tools/sync-content-block.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKERS = ['HELPERS', 'PROPERTIES', 'HOTKEY', 'MESSAGES', 'METHODS'];
function section(source, name) {
    const open = `>>> MASS-DOWNLOAD-${name}`;
    const close = `<<< MASS-DOWNLOAD-${name}`;
    const i1 = source.indexOf(open);
    const i2 = source.indexOf(close);
    if (i1 < 0 || i2 < i1) throw new Error(`marker ${name} missing`);
    return source.substring(i1, i2 + close.length);
}

for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentPath = path.join(repoRoot, tree, 'content/content.js');
    const blockPath = path.join(repoRoot, tree, 'mass-download/content-block.js');
    const content = fs.readFileSync(contentPath, 'utf8');
    let block = fs.readFileSync(blockPath, 'utf8');
    for (const name of MARKERS) {
        const a = section(content, name);
        const b = section(block, name);
        block = block.replace(b, () => a);
    }
    fs.writeFileSync(blockPath, block);
    console.log('synced', path.relative(repoRoot, blockPath));
}
