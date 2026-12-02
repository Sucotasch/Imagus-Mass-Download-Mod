import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const trees = [
  {
    name: 'chrome',
    bg: 'src-mv3-overlay/background/service.js',
    core: 'src-mv3-overlay/mass-download/service-core.js',
    content: 'src-mv3-overlay/content/content.js',
    popup: 'src-mv3-overlay/options/popup.js'
  },
  {
    name: 'firefox',
    bg: 'src-mv3-overlay-firefox/background/service.js',
    core: 'src-mv3-overlay-firefox/mass-download/service-core.js',
    content: 'src-mv3-overlay-firefox/content/content.js',
    popup: 'src-mv3-overlay-firefox/options/popup.js'
  }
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

function evalFns(source, names, extra = {}) {
  const ctx = vm.createContext({ ...extra });
  for (const name of names) vm.runInContext(cutFn(source, name), ctx);
  return ctx;
}

const prefDefaults = {
  s: 'default',
  n: 10,
  b: true,
  arr: ['x']
};
const stored = { s: 'stored', n: 7, b: false, arr: ['stored'] };

for (const tree of trees) {
  const bg = fs.readFileSync(tree.bg, 'utf8');
  const ctx = evalFns(bg, ['mdPrefOwn', 'mdPrefScalar', 'mdPrefArray']);
  assert.equal(ctx.mdPrefScalar({ s: '' }, stored, prefDefaults, 's'), '', `${tree.name}: empty string must survive`);
  assert.equal(ctx.mdPrefScalar({ n: 0 }, stored, prefDefaults, 'n'), 0, `${tree.name}: zero must survive`);
  assert.equal(ctx.mdPrefScalar({ b: false }, stored, prefDefaults, 'b'), false, `${tree.name}: false must survive`);
  assert.equal(ctx.mdPrefScalar({}, stored, prefDefaults, 's'), 'stored', `${tree.name}: absent key must use stored`);
  assert.equal(ctx.mdPrefScalar({}, {}, prefDefaults, 's'), 'default', `${tree.name}: absent key must use default`);
  assert.equal(ctx.mdPrefScalar({ s: 5 }, stored, prefDefaults, 's'), 'default', `${tree.name}: wrong type must use default`);
  assert.deepEqual(ctx.mdPrefArray({ arr: [] }, stored, prefDefaults, 'arr'), [], `${tree.name}: empty array must survive`);
  assert.deepEqual(ctx.mdPrefArray({ arr: 'no' }, stored, prefDefaults, 'arr'), ['x'], `${tree.name}: non-array must use default`);

  const regCtx = evalFns(bg, ['mdRegistrationAlreadyDone']);
  assert.equal(regCtx.mdRegistrationAlreadyDone({ message: "Duplicate script ID 'app.js'" }), true, `${tree.name}: Duplicate must be accepted`);
  assert.equal(regCtx.mdRegistrationAlreadyDone({ message: 'is already registered' }), true, `${tree.name}: old wording must be accepted`);
  assert.equal(regCtx.mdRegistrationAlreadyDone({ message: 'quota exceeded' }), false, `${tree.name}: other errors must stay errors`);
  assert.ok(/registerContentScripts\(\)\s*{/.test(bg), `${tree.name}: wrapper missing`);
  assert.ok(/mdRegistrationPromise/.test(bg), `${tree.name}: in-flight promise missing`);
  assert.ok(/async function mdDoRegisterContentScripts\(\)/.test(bg), `${tree.name}: inner registration missing`);

  const cache = cutFn(bg, 'cacheSieve');
  assert.ok(/not an object/.test(cache), `${tree.name}: cacheSieve must skip non-object rules`);
  assert.ok(/link is not a string/.test(cache), `${tree.name}: cacheSieve must reject non-string link`);
  assert.ok(/img is not a string/.test(cache), `${tree.name}: cacheSieve must reject non-string img`);
  assert.ok(/invalid regex/.test(cache), `${tree.name}: cacheSieve must reject invalid regex`);

  const core = fs.readFileSync(tree.core, 'utf8');
  assert.ok(/truncated:\s*{/.test(cutFn(core, 'mdBuildSnapshot')), `${tree.name}: build snapshot must record truncation`);
  assert.ok(/Object\.defineProperty\(snap, '_full'/.test(cutFn(core, 'mdBuildSnapshot')), `${tree.name}: full counts must be non-enumerable`);
  const fit = cutFn(core, 'mdFitSnapshot');
  assert.ok(/snap\._full/.test(fit) && /snap\.truncated/.test(fit), `${tree.name}: fit must recompute truncation`);
  const apply = cutFn(core, 'mdApplySnapshot');
  assert.ok(/snap\.truncated/.test(apply), `${tree.name}: apply must read truncation`);
  assert.ok(/NOT restored \(snapshot cap\)/.test(apply), `${tree.name}: apply must report loss`);
  assert.ok(/truncated:\s*truncated/.test(apply), `${tree.name}: recovered info must carry truncation`);

  const dl = cutFn(core, 'handleDownloadAll');
  assert.ok(/return true;/.test(dl), `${tree.name}: downloadAll must hold the response channel`);
  assert.ok(/status:\s*'error'/.test(dl), `${tree.name}: downloadAll must report delivery errors`);
  if (tree.name === 'chrome') {
    assert.ok(/chrome\.tabs\.sendMessage\(tabId, \{ cmd: 'downloadAll' \}, \{ frameId: 0 \}, function/.test(dl),
      'chrome: downloadAll must wait for the content callback');
  } else {
    assert.ok(/mdSendToContent\(tabId, \{ cmd: 'downloadAll' \}/.test(dl),
      'firefox: downloadAll must use the user-script port');
  }

  const content = fs.readFileSync(tree.content, 'utf8');
  const startDl = content.indexOf('downloadAll: function (doc, sendResponse, sender) {');
  assert.ok(startDl >= 0, `${tree.name}: downloadAll not found`);
  const ack = content.indexOf("sendResponse({ status: 'initiated' })", startDl);
  const store = content.indexOf('PVI.downloadAllSendResponse = sendResponse', startDl);
  assert.ok(ack > startDl && ack < store, `${tree.name}: content must acknowledge before the walk`);

  const popup = fs.readFileSync(tree.popup, 'utf8');
  assert.ok(/response\.status === 'error'/.test(popup), `${tree.name}: popup must handle status:error`);

  // mdFitSnapshot behavior with a fake snapshot
  const fitCtx = evalFns(core, ['mdSnapshotBytes', 'mdStripSnapshotHeavy', 'mdFitSnapshot']);
  const snap = {
    rows: Array.from({ length: 400 }, (_, i) => ({ url: `u${i}`, task: { headline: 'x'.repeat(200) } })),
    filterQueue: Array.from({ length: 400 }, (_, i) => ({ url: `f${i}`, headline: 'x'.repeat(200) })),
    downloadQueue: Array.from({ length: 400 }, (_, i) => ({ url: `d${i}`, headline: 'x'.repeat(200) })),
    processedUrls: Array.from({ length: 400 }, (_, i) => `p${i}`),
    processedHashes: Array.from({ length: 400 }, (_, i) => `h${i}`),
    scanDiagnostics: { a: 'x'.repeat(2000) },
    hostModes: { a: 1 }
  };
  Object.defineProperty(snap, '_full', {
    value: { rows: 400, filterQueue: 400, downloadQueue: 400 },
    enumerable: false
  });
  const fitted = fitCtx.mdFitSnapshot(snap, 2000);
  const lost = fitted.truncated.rows + fitted.truncated.filterQueue + fitted.truncated.downloadQueue;
  assert.ok(lost > 0, `${tree.name}: byte fit must expose loss`);
  assert.ok(!JSON.stringify(fitted).includes('_full'), `${tree.name}: _full must not serialize`);
}
console.log('phase1 verification passed');
