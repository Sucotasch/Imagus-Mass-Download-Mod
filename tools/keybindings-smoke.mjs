// keybindings-smoke.mjs — overlay contracts on top of upstream 12.25 keybindings.
// Run: node tools/keybindings-smoke.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tree = 'src-mv3-overlay';
const ctx = vm.createContext({});
for (const file of ['common/keybindings.js', 'common/keybindings-legacy.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, tree, file), 'utf8'), ctx, { filename: file });
}
const { Keybindings, LegacyKeys } = ctx;
const plain = value => JSON.parse(JSON.stringify(value));
const consts = { pending: false, popup: false, visible: false, fullZm: false, album: false, video: false, image: false, singleArrowSeek: false };
const ctxOf = flags => ({ ...consts, ...flags });

const saveAlbum = Keybindings.getAction('save.saveAlbum');
assert.equal(saveAlbum.group, 'save');
assert.equal(saveAlbum.labelMessage, 'SC_ACTION_SAVE_SAVE_ALBUM');
assert.equal(saveAlbum.when, 'popup && album');
assert.deepEqual(plain(Keybindings.defaultBindings('save.saveAlbum')), [{ key: 'ctrl+shift+S', when: '' }]);

const mass = Keybindings.getAction('mass.downloadAll');
assert.equal(mass.group, 'general');
assert.equal(mass.labelMessage, 'SC_ACTION_GENERAL_MASS_DOWNLOAD');
assert.equal(mass.when, '');
assert.deepEqual(plain(Keybindings.defaultBindings('mass.downloadAll')), [{ key: 'ctrl+Q', when: '' }]);

const stock = Keybindings.createKeymap({});
assert.equal(stock.resolve('ctrl+Q', ctxOf({})).action.id, 'mass.downloadAll');
assert.equal(stock.resolve('ctrl+shift+S', ctxOf({ popup: true, album: true, image: true })).action.id, 'save.saveAlbum');
assert.equal(stock.resolve('ctrl+shift+S', ctxOf({ popup: true, image: true })), null);
assert.equal(stock.resolve('shift+Q', ctxOf({ popup: true, album: true, image: true })), null);
assert.equal(stock.resolve('ctrl+shift+Q', ctxOf({ popup: true, album: true, image: true })), null);

assert.deepEqual(plain(LegacyKeys.toOverrides({ downloadAll: 'Q' })), {});
assert.deepEqual(plain(LegacyKeys.toOverrides({ downloadAll: 'K' })), { 'mass.downloadAll': ['ctrl+K'] });
assert.deepEqual(plain(LegacyKeys.toOverrides({ downloadAll: '' })), { 'mass.downloadAll': [] });
const kMap = Keybindings.createKeymap(Keybindings.sanitizeOverrides(LegacyKeys.toOverrides({ downloadAll: 'K' })));
assert.equal(kMap.resolve('ctrl+K', ctxOf({})).action.id, 'mass.downloadAll');
assert.equal(LegacyKeys.view(kMap).downloadAll, 'K');
assert.equal(LegacyKeys.view(stock).downloadAll, 'Q');

// Content handlers and toolbar button must exist.
for (const t of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const content = fs.readFileSync(path.join(root, t, 'content/content.js'), 'utf8');
    assert.match(content, /"save\.saveAlbum": function \(/, `${t}: save.saveAlbum handler`);
    assert.match(content, /"mass\.downloadAll": function \(/, `${t}: mass.downloadAll handler`);
    assert.match(content, /"D": \{ tag: "button", attrs: \{ class: "icon-download-album", "data-action": "savealbum"/, `${t}: D toolbar button`);
    assert.match(content, /case "savealbum":\s*PVI\.runShortcutAction\("save\.saveAlbum"\)/, `${t}: tbarClick savealbum`);
    assert.ok(content.includes('PVI.saveAlbum = function'), `${t}: PVI.saveAlbum`);
    const css = fs.readFileSync(path.join(root, t, 'content/styles.css'), 'utf8');
    assert.ok(css.includes('.icon-download-album'), `${t}: D icon CSS`);
    assert.ok(css.includes('[data-action="savealbum"]'), `${t}: D hide rule`);
    const defaults = JSON.parse(fs.readFileSync(path.join(root, t, 'data/defaults.json'), 'utf8'));
    assert.equal(defaults.hz.toolbarButtons, 'XSDOCFTIG#RP', `${t}: toolbar default`);
    const service = fs.readFileSync(path.join(root, t, 'background/service.js'), 'utf8');
    assert.ok(service.includes('"XSOCFTIG#RP"') && service.includes('"XSDOCFTIG#RP"'), `${t}: toolbar migration`);
    assert.ok(service.includes('"SAVE_ALBUM"') && service.includes('"ALBUM_SAVE_START"'), `${t}: scriptMessages`);
}

// Every locale used by chrome.i18n must carry the new labels (English fallback is fine).
const localesDir = path.join(root, tree, '_locales');
for (const loc of fs.readdirSync(localesDir)) {
    const messages = JSON.parse(fs.readFileSync(path.join(localesDir, loc, 'messages.json'), 'utf8'));
    for (const key of ['SC_ACTION_SAVE_SAVE_ALBUM', 'SC_ACTION_GENERAL_MASS_DOWNLOAD', 'SAVE_ALBUM', 'ALBUM_SAVE_START']) {
        assert.ok(messages[key] && messages[key].message, `${loc}: missing ${key}`);
    }
    assert.ok(messages.HZ_TOOLBAR_BTNS_TIP.message.includes('<b>D</b>'), `${loc}: HZ_TOOLBAR_BTNS_TIP D line`);
    assert.ok(messages.HZ_TOOLBAR_BTNS_TIP.message.includes('XSDOCFTIG#RP'), `${loc}: HZ_TOOLBAR_BTNS_TIP default`);
}

console.log('keybindings-smoke: all assertions passed');
