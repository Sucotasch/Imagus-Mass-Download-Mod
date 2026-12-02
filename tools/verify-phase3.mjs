import assert from 'node:assert/strict';
import fs from 'node:fs';

const trees = [
  { name: 'chrome', content: 'src-mv3-overlay/content/content.js', block: 'src-mv3-overlay/mass-download/content-block.js' },
  { name: 'firefox', content: 'src-mv3-overlay-firefox/content/content.js', block: 'src-mv3-overlay-firefox/mass-download/content-block.js' }
];

function cutFn(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  let depth = 0;
  let started = false;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') { depth++; started = true; }
    else if (source[i] === '}') {
      depth--;
      if (started && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${name}: unbalanced`);
}

for (const tree of trees) {
  for (const file of [tree.content, tree.block]) {
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(/const ancestorCounts = new Map\(\)/.test(source), `${tree.name}:${file}: ancestor-count pass missing`);
    assert.ok(/ancestorCounts\.get\(n\)/.test(source), `${tree.name}:${file}: groupOf must read ancestor counts`);
    assert.ok(!/cands\.reduce\(function \(acc, c\) \{ return acc \+ \(n\.contains/.test(source), `${tree.name}:${file}: quadratic contains loop still present`);
    assert.ok(/jsonBadKeyRe/.test(source) && /jsonGoodKeyRe/.test(source), `${tree.name}:${file}: JSON key ranking missing`);
    assert.ok(/jsonArrays\.push\(\{ items: here, key:/.test(source), `${tree.name}:${file}: JSON arrays must keep their key`);
  }
}

// Execute genericAlbum with a minimal JSON-only DOM: gallery (6) must beat recommendations (10).
const source = fs.readFileSync(trees[0].content, 'utf8');
const fn = cutFn(source, 'genericAlbum');
const cdn = (source.match(/\/\/ >>> CDN-ORIGINAL-URL[\s\S]*?\/\/ <<< CDN-ORIGINAL-URL/) || [''])[0];
const gallery = Array.from({ length: 6 }, (_, i) => `https://fixture.invalid/media/gallery-${i}.png`);
const recommendations = Array.from({ length: 10 }, (_, i) => `https://fixture.invalid/media/recommend-${i}.png`);
const script = {
  getAttribute: () => 'application/json',
  textContent: JSON.stringify({ gallery, recommendations })
};
const doc = {
  querySelector: () => null,
  querySelectorAll: (selector) => selector === 'script[type]' ? [script] : [],
  body: { children: [] }
};
class TestDOMParser {
  parseFromString() { return doc; }
}
const genericAlbum = new Function('DOMParser', 'URL', `${cdn}\n${fn}\nreturn genericAlbum;`)(TestDOMParser, URL);
const album = genericAlbum('<html></html>', 'https://fixture.invalid/post');
assert.equal(album.kind, 'media', 'JSON album must be media');
assert.equal(album.count, 6, `expected gallery count 6, got ${album.count}`);
assert.ok(album.items.every(u => /gallery-/.test(u)), 'gallery URLs must win over recommendations');
assert.ok(!album.items.some(u => /recommend-/.test(u)), 'recommendations must not leak into the album');

console.log('phase3 verification passed');
