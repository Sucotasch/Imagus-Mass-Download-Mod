import assert from 'node:assert/strict';
import fs from 'node:fs';

const trees = [
  { name: 'chrome', ui: 'src-mv3-overlay/options/SieveUI.js', content: 'src-mv3-overlay/content/content.js', manifest: 'src-mv3-overlay/manifest.json' },
  { name: 'firefox', ui: 'src-mv3-overlay-firefox/options/SieveUI.js', content: 'src-mv3-overlay-firefox/content/content.js', manifest: 'src-mv3-overlay-firefox/manifest.json' }
];

const expectedVersion = '2026.12.08.1';
for (const tree of trees) {
  const manifest = JSON.parse(fs.readFileSync(tree.manifest, 'utf8'));
  assert.equal(manifest.version, expectedVersion, `${tree.name}: manifest version must be ${expectedVersion}`);
}

for (const tree of trees) {
  const ui = fs.readFileSync(tree.ui, 'utf8');
  assert.ok(/isTwoSpaceAdded \?/.test(ui), `${tree.name}: SieveUI search modes must be exclusive`);
  assert.ok(/isOneSpaceAdded \?/.test(ui), `${tree.name}: one-space mode must be explicit`);
  assert.ok(!/what\.test\(name\) \|\|/.test(ui), `${tree.name}: old OR-chain still present`);

  const content = fs.readFileSync(tree.content, 'utf8');
  assert.ok(/parseExtensionItem\(item\)[\s\S]{0,120}typeof item\?\.\[1\] !== "string"/.test(content),
    `${tree.name}: parseExtensionItem must type-check item[1]`);
  assert.ok(!/\.exec\(item\?\.\[1\]\)/.test(content),
    `${tree.name}: parseExtensionItem still passes a non-string to exec`);
  assert.ok(/url = PVI\.stack\[PVI\.TRG\.IMGS_album\];[\s\S]{0,40}if \(!Array\.isArray\(url\)\) return;/.test(content),
    `${tree.name}: history() must stop on a missing album stack`);
}

console.log('phase4 verification passed');
