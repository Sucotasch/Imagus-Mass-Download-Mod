#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const check = args.includes('--check') ? args[args.indexOf('--check')+1] : 'all';
function read(p){ return fs.readFileSync(p,'utf8'); }
function assert(c,m){ if(!c){ console.error('FAIL: '+m); process.exit(1);} }

// 2026-11-29: two invariants below used to be checked with `A || includes(...)`
// conditions that are true for any file, so they could never fail. These
// helpers read the real functions instead.
function cutBalanced(source, needle) {
  const at = source.indexOf(needle);
  if (at < 0) return null;
  let depth = 0;
  for (let j = source.indexOf('{', at); j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}' && --depth === 0) return source.slice(at, j + 1);
  }
  return null;
}
// True when the function body's last statement is an unconditional `return true`.
function endsWithBlanketReturnTrue(fnText) {
  if (!fnText) return false;
  const body = fnText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const inner = body.slice(0, body.lastIndexOf('}'));
  return /return\s+true\s*;?\s*$/.test(inner);
}

if(check==='da-propagation' || check==='all'){
  let defaults = JSON.parse(read('src-mv3-overlay/data/defaults.json'));
  assert(defaults.da != null, 'defaults.json da must exist');
  assert(defaults.da.maxConcurrentFilters != null, 'maxConcurrentFilters default required');
  let optsHtml = read('src-mv3-overlay/options/options.html');
  assert(optsHtml.includes('da_'), 'options.html must have da_ inputs');
  let optsJs = read('src-mv3-overlay/options/options.js');
  // options.js handles da_ generically via pref split: field.name.split("_") and prefs[pref[0]][pref[1]]
  // Check for generic handling OR explicit da_ reference
  assert(optsJs.includes('name.split') || optsJs.includes('prefs[pref[0]]') || optsJs.includes('da_') || optsJs.includes('cachedPrefs.da'), 'options.js must handle da_ generically');
  let svc = read('src-mv3-overlay/background/service.js');
  assert(svc.includes('cachedPrefs.da') || svc.includes('da:'), 'service.js must propagate da');
  let core = read('src-mv3-overlay/mass-download/service-core.js');
  // showProgressTab !== false vs ?? false
  assert(core.includes('showProgressTab !== false'), 'showProgressTab !== false required (not ?? false)');
  assert(core.includes('maxProgressRecords != null'), 'maxProgressRecords != null required');
  console.log('da-propagation check ok');
}
if(check==='locales-xss' || check==='all'){
  let en = JSON.parse(read('src-mv3-overlay/_locales/en/messages.json'));
  assert(en.DA_MAXCONCURRENTFILTERS || Object.keys(en).some(k=>k.startsWith('DA_')), 'en locales DA_* required');
  // check de has DA_ or fallback
  let dePath = 'src-mv3-overlay/_locales/de/messages.json';
  if(fs.existsSync(dePath)){
    let de = JSON.parse(read(dePath));
    let missing = Object.keys(en).filter(k=>k.startsWith('DA_') && !de[k]);
    if(missing.length>0) console.warn(`warn: de missing ${missing.length} DA_ keys: ${missing.join(',')}`);
  }
  let progress = read('src-mv3-overlay/options/download-progress.js');
  assert(progress.includes('escapeHtml'), 'progress must use escapeHtml');
  let popup = read('src-mv3-overlay/options/popup.js');
  assert(popup.includes('downloadAll'), 'popup must trigger downloadAll');
  // popup must use frameId handling via SW
  let svcCore = read('src-mv3-overlay/mass-download/service-core.js');
  assert(svcCore.includes('frameId: 0'), 'frameId:0 required for downloadAll');
  console.log('locales-xss check ok');
}
if(check==='invariants' || check==='all'){
  let content = read('src-mv3-overlay/content/content.js');
  assert(content.includes('PVI') && content.includes('>>>'), 'content PVI inline markers required (I1)');
  let bgWrapper = read('src-mv3-overlay/background/bg_wrapper.js');
  let svc = read('src-mv3-overlay/background/service.js');
  assert(bgWrapper.includes('importScripts(') && bgWrapper.includes('"../mass-download/service-init.js"')
    && bgWrapper.indexOf('"../mass-download/service-init.js"') < bgWrapper.indexOf('"../mass-download/service-core.js"')
    && bgWrapper.indexOf('"../mass-download/service-core.js"') < bgWrapper.indexOf('"service.js"'),
    'importScripts order required (I2: service-init -> service-core -> service.js in bg_wrapper)');
  assert(!/^\s*importScripts\s*\(/m.test(svc), 'service.js must not call importScripts itself (I2)');
  let init = read('src-mv3-overlay/mass-download/service-init.js');
  assert(init.includes('filterQueue') && init.includes('downloadQueue'), 'queues must be in-memory (I3)');
  // I4 (2026-11-29): no blanket `return true` at the end of the dispatcher.
  // The inline controls prove the detector fires on a blanket body and stays
  // quiet on a scoped one; both trees are checked.
  assert(endsWithBlanketReturnTrue('function handleMessage(){ switch (x) { } return true; }'),
    'I4 control: a blanket return true must be detected');
  assert(!endsWithBlanketReturnTrue('function handleMessage(){ switch (x) { case "a": sendResponse(1); return true; } }'),
    'I4 control: a scoped return true must be accepted');
  for (const t of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const h = cutBalanced(read(`${t}/background/service.js`), 'function handleMessage(');
    assert(h, `${t}: handleMessage not found (I4)`);
    assert(!endsWithBlanketReturnTrue(h), `${t}: handleMessage must not end with a blanket return true (I4)`);
  }
  // I5 (2026-11-29): the sieve merge must carry local `_` rules. Both halves
  // are required INSIDE updateSieve; `includes('_')` alone is true for any file.
  const sieveSvc = cutBalanced(read('src-mv3-overlay/background/service.js'), 'async function updateSieve(');
  assert(sieveSvc, 'updateSieve not found (I5)');
  assert(/key\.startsWith\(\s*["']_["']\s*\)/.test(sieveSvc) &&
    /merged\[key\]\s*=\s*curSieve\[key\]/.test(sieveSvc),
    'updateSieve must merge local _ rules (I5)');
  console.log('invariants I4/I5 enforced');
  let core = read('src-mv3-overlay/mass-download/service-core.js');
  assert(core.includes('releaseDownloadSlot') && core.includes('downloadIdToTask'), 'slots via releaseDownloadSlot (I6)');
  assert(svc.includes('da: cachedPrefs.da') || svc.includes('da:'), 'initTab da (I7)');
  // I8 marker sync checked elsewhere but ensure block exists
  assert(fs.existsSync('src-mv3-overlay/mass-download/content-block.js'), 'content-block.js must exist (I8)');
  assert(core.includes('resetMassDownloadSession'), 'resetMassDownloadSession (I9)');
  console.log('invariants check ok');
}
// 2026-11-29: the export checkbox shipped with hardcoded English while its
// locale key sat unused in en/ru. The label and the tooltip must be driven by
// data-lng like the rest of the menu, and en must define both keys.
if(check==='export-sieve' || check==='all'){
  let optsHtml = read('src-mv3-overlay/options/options.html');
  assert(optsHtml.includes('data-lng="PREF_EXPORT_SIEVE"'), 'export checkbox must carry data-lng="PREF_EXPORT_SIEVE"');
  assert(!/>\s*Include sieve rules\s*</.test(optsHtml), 'export checkbox label must not be hardcoded English');
  assert(optsHtml.includes('data-lngattr="title" data-lng="PREF_EXPORT_SIEVE_HINT"'), 'export checkbox tooltip must be localized');
  let en = JSON.parse(read('src-mv3-overlay/_locales/en/messages.json'));
  assert(en.PREF_EXPORT_SIEVE && en.PREF_EXPORT_SIEVE_HINT, 'en must define PREF_EXPORT_SIEVE and its hint');
  let ru = JSON.parse(read('src-mv3-overlay/_locales/ru/messages.json'));
  assert(ru.PREF_EXPORT_SIEVE_HINT, 'ru must define the sieve-export hint');
  console.log('export sieve label localized');
}
if(check==='mass-tab' || check==='all'){
  let optsHtml = read('src-mv3-overlay/options/options.html');
  let optsJs = read('src-mv3-overlay/options/options.js');
  let optsCss = read('src-mv3-overlay/options/options.css');
  assert(/<nav id="nav_menu">[\s\S]*?href="#mass"[\s\S]*?data-lng="DA_MASS_DOWNLOAD"[\s\S]*?<\/nav>/.test(optsHtml),
    'MASS-TAB: nav must link to #mass with DA_MASS_DOWNLOAD');
  assert(optsHtml.indexOf('href="#mass"') < optsHtml.indexOf('href="#sieve"'), 'MASS-TAB: Mass Download tab sits before Sieve');
  assert(/<section id="mass_sec"[^>]*>/.test(optsHtml), 'MASS-TAB: #mass_sec section must exist');
  const settingsBlock = optsHtml.slice(optsHtml.indexOf('<section id="settings_sec"'), optsHtml.indexOf('<section id="mass_sec"'));
  const massBlock = optsHtml.slice(optsHtml.indexOf('<section id="mass_sec"'), optsHtml.indexOf('<section id="tools_sec"'));
  assert(!/name="da_/.test(settingsBlock), 'MASS-TAB: da_* fields must not stay inside settings_sec');
  assert(/name="da_albumMode"/.test(massBlock) && /name="da_maxConcurrentFilters"/.test(massBlock) && /name="da_genericAlbums"/.test(massBlock),
    'MASS-TAB: da_* fields live inside #mass_sec');
  assert(/mass_sec"\)\.style\.display/.test(optsJs) && /#mass_sec \.prow/.test(optsJs),
    'MASS-TAB: optionsPageSearch must include #mass_sec rows');
  assert(/\["settings", "tools", "mass", "sieve", "grants", "info"\]/.test(optsJs),
    'MASS-TAB: clearOptionsSearch must restore the mass section');
  assert(/if \(el\.type === "checkbox" \|\| el\.type === "radio"\) el\.checked = el\.defaultChecked;/.test(optsJs)
    && /fld_type === "radio"\) fld\.checked = fld\.defChecked = String\(prefs\[pref\[0\]\]\[pref\[1\]\]\) === fld\.value;/.test(optsJs)
    && /fldType === "radio"\) \{ if \(fld\.checked\) prefs\[pref\[0\]\]\[pref\[1\]\] = fld\.value; \}/.test(optsJs),
    'MASS-TAB: album-mode radios load, save and reset through the generic prefs machinery');
  assert(/chrome\.storage\.onChanged\.addListener/.test(optsJs) && /da_albumMode/.test(optsJs),
    'MASS-TAB: options radios follow popup writes live');
  assert(/#mass_sec\b/.test(optsCss), 'MASS-TAB: #mass_sec styles present');
  const localesDir = 'src-mv3-overlay/_locales';
  for (const loc of fs.readdirSync(localesDir)) {
    const messages = JSON.parse(read(`${localesDir}/${loc}/messages.json`));
    assert(messages.DA_MASS_DOWNLOAD && messages.DA_MASS_DOWNLOAD.message, `MASS-TAB: ${loc} missing DA_MASS_DOWNLOAD`);
  }
  console.log('mass download tab checks ok');
}
console.log('ui verification passed');
