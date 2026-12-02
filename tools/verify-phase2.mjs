import assert from 'node:assert/strict';
import fs from 'node:fs';

const trees = [
  { name: 'chrome', bg: 'src-mv3-overlay/background/service.js', content: 'src-mv3-overlay/content/content.js', progress: 'src-mv3-overlay/options/download-progress.js' },
  { name: 'firefox', bg: 'src-mv3-overlay-firefox/background/service.js', content: 'src-mv3-overlay-firefox/content/content.js', progress: 'src-mv3-overlay-firefox/options/download-progress.js' }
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
  const bg = fs.readFileSync(tree.bg, 'utf8');
  const fetchFn = cutFn(bg, 'mdGenericFetch');
  assert.ok(/readBodyCapped\(r, MD_GENERIC_FETCH_MAX\)/.test(fetchFn), `${tree.name}: worker generic fetch must use the streaming cap`);
  assert.ok(!/r\.text\(\)/.test(fetchFn), `${tree.name}: worker generic fetch must not buffer text first`);

  const content = fs.readFileSync(tree.content, 'utf8');
  const helper = cutFn(content, 'mdReadTextCapped');
  assert.ok(/reader\.cancel\(\)/.test(helper), `${tree.name}: content cap must cancel the stream`);
  const pageFetch = cutFn(content, 'mdFetchPageFromPage');
  const pageText = cutFn(content, 'mdGenericPageText');
  assert.ok(/mdReadTextCapped\(r, 8 \* 1024 \* 1024\)/.test(pageFetch), `${tree.name}: page fetch must use the cap`);
  assert.ok(/mdReadTextCapped\(r, 8 \* 1024 \* 1024\)/.test(pageText), `${tree.name}: generic page text must use the cap`);
  assert.ok(!/r\.text\(\)/.test(pageFetch), `${tree.name}: page fetch must not buffer text first`);
  assert.ok(!/r\.text\(\)/.test(pageText), `${tree.name}: generic page text must not buffer text first`);

  const progress = fs.readFileSync(tree.progress, 'utf8');
  assert.ok(/Number\(resp\.stats && resp\.stats\.found\)/.test(progress), `${tree.name}: phase tick must read resp.stats.found`);
  assert.ok(!/Number\(st\.found\)/.test(progress), `${tree.name}: phase tick must not read undefined st`);

  const tickText = cutFn(progress, 'mdPhaseTick');
  const lineEl = { textContent: '' };
  const makeEl = () => ({ textContent: '' });
  const tick = new Function(
      'document', 'chrome', 'statsDownloadedEl', 'statsFailedLedgerEl', 'statsActiveEl', 'mdPhaseLineEl',
      `${tickText}\nreturn mdPhaseTick;`
  )(
      { hidden: false },
      { runtime: { sendMessage(_msg, cb) { cb({ phase: 'scan', outcomes: {}, pending: { downloading: 0, retries: 0 }, stats: { found: 12 } }); } } },
      makeEl(), makeEl(), makeEl(), lineEl
  );
  tick();
  assert.ok(/12/.test(lineEl.textContent), `${tree.name}: phase tick must render stats.found (got ${JSON.stringify(lineEl.textContent)})`);
}

// Execute the content helper on a 12 MiB stream with an 8 MiB cap.
const content = fs.readFileSync(trees[0].content, 'utf8');
const fnText = cutFn(content, 'mdReadTextCapped');
const body = new ReadableStream({
  start(controller) {
    for (let i = 0; i < 12; i++) controller.enqueue(new Uint8Array(1024 * 1024).fill(65));
    controller.close();
  }
});
const response = new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } });
const capped = await new Function(`return (async ${fnText})`)()(response, 8 * 1024 * 1024);
assert.equal(capped, null, 'content cap must return null for a body over the limit');

const small = new Response('hello', { status: 200 });
const text = await new Function(`return (async ${fnText})`)()(small, 1024);
assert.equal(text, 'hello', 'content cap must return small bodies unchanged');

console.log('phase2 verification passed');
