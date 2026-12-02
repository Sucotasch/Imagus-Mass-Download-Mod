import assert from 'node:assert/strict';
import fs from 'node:fs';

// _mdSameGallery lives inside content.js (a browser script), so pull its
// marked block out and evaluate it. Both platform trees ship the same file.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
  const src = fs.readFileSync(`${tree}/content/content.js`, 'utf8');
  const block = src.match(/\/\/ >>> ALBUM-MODE-SAME-GALLERY[\s\S]*?\/\/ <<< ALBUM-MODE-SAME-GALLERY/);
  assert.ok(block, `${tree}: marked block missing`);
  const same = new Function(block[0] + '\nreturn _mdSameGallery;')();
  const u = (s) => new URL(s);

  // The page's own gallery: trailing slash, hash and pagination are noise.
  assert.equal(same(u('https://e-hentai.org/g/123/abc/'), u('https://e-hentai.org/g/123/abc/')), true);
  assert.equal(same(u('https://e-hentai.org/g/123/abc/?p=3'), u('https://e-hentai.org/g/123/abc/')), true);
  assert.equal(same(u('https://x.test/gal?page=2'), u('https://x.test/gal?page=2#top')), true);
  assert.equal(same(u('https://x.test/gal?p=1&p=2'), u('https://x.test/gal?p=2&p=1')), true);

  // Different pages that merely share the pathname must NOT pass: this is the
  // rule34 listing-vs-post case that made "current" expand like "all".
  const list = 'https://rule34.xxx/index.php?page=post&s=list&tags=oz_the_freak';
  const post = 'https://rule34.xxx/index.php?page=post&s=view&id=123';
  assert.equal(same(u(post), u(list)), false);
  assert.equal(same(u(post), u(list + '&pid=42')), false);

  // Different gallery, host or query identity.
  assert.equal(same(u('https://e-hentai.org/g/123/abc/'), u('https://e-hentai.org/g/124/abc/')), false);
  assert.equal(same(u('https://a.test/x'), u('https://b.test/x')), false);
  assert.equal(same(u('https://x.test/view.php?id=1'), u('https://x.test/view.php?id=2')), false);

  assert.match(src, /_mdSameGallery\(new URL\(href\), new URL\(location\.href\)\)/,
    `${tree}: generic scan does not use the shared check`);

  // Shopify renditions: the album must carry the source image, not width=1200.
  const cdn = src.match(/\/\/ >>> CDN-ORIGINAL-URL[\s\S]*?\/\/ <<< CDN-ORIGINAL-URL/);
  assert.ok(cdn, `${tree}: CDN-original block missing`);
  const orig = new Function(cdn[0] + '\nreturn genericOriginalUrl;')();
  assert.equal(orig('https://colorsuper.com/cdn/shop/files/a.jpg?v=1793927346&width=1200'),
    'https://colorsuper.com/cdn/shop/files/a.jpg?v=1793927346');
  assert.equal(orig('https://cdn.shopify.com/s/files/1/a.jpg?width=500&height=500&v=2'),
    'https://cdn.shopify.com/s/files/1/a.jpg?v=2');
  assert.equal(orig('https://colorsuper.com/cdn/shop/files/a.jpg?v=1&width=1200'),
    'https://colorsuper.com/cdn/shop/files/a.jpg?v=1');
  assert.equal(orig('https://colorsuper.com/cdn/shop/files/a.jpg?v=1'),
    'https://colorsuper.com/cdn/shop/files/a.jpg?v=1');
  assert.equal(orig('https://example.com/img.jpg?width=1200'),
    'https://example.com/img.jpg?width=1200');

  // No silent item caps in the generic resolver (album size is the page's).
  assert.equal(/slice\(0, 60\)/.test(src), false, `${tree}: the album is truncated to 60 items`);
  assert.equal(/i < 400/.test(src), false, `${tree}: the JSON walk truncates an array at 400`);
}

// The UI must not promise pagination that only some site rules provide.
const en = fs.readFileSync('src-mv3-overlay/_locales/en/messages.json', 'utf8');
const ru = fs.readFileSync('src-mv3-overlay/_locales/ru/messages.json', 'utf8');
assert.ok(!/every page|all their pages/i.test(en), 'en hints still promise generic pagination');
assert.ok(!/все страницы|со всеми страницами/i.test(ru), 'ru hints still promise generic pagination');
assert.ok(/scroll it first/i.test(en) && /прокрутите/i.test(ru), 'scroll caveat missing');

console.log('album-mode verification passed');
