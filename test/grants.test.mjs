import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const grantsCode = fs.readFileSync(new URL("../src-mv3-overlay/common/grants.js", import.meta.url), "utf8");
const serviceCode = fs.readFileSync(new URL("../src-mv3-overlay/background/service.js", import.meta.url), "utf8");

const { Grants } = (() => {
    const context = vm.createContext({ URL, RegExp });
    vm.runInContext(grantsCode, context, { filename: "src-mv3-overlay/common/grants.js" });
    return context;
})();

test("plain grant rules match host boundaries instead of URL substrings (#164)", () => {
    const blockX = { op: "!", url: "x.com/" };
    assert.equal(Grants.matches("https://x.com/home", blockX), true);
    assert.equal(Grants.matches("https://mobile.x.com/search?q=test", blockX), true);
    assert.equal(Grants.matches("http://x.com", blockX), true);
    assert.equal(Grants.matches("https://yandex.com/images", blockX), false);
    assert.equal(Grants.matches("https://notx.com/", blockX), false);
    assert.equal(Grants.matches("https://x.com.evil.example/", blockX), false);
    assert.equal(Grants.matches("https://example.com/?next=https://x.com/", blockX), false);
});

test("grant rules can include an explicit scheme and path prefix", () => {
    const httpsRule = { op: "!", url: "https://x.com/" };
    assert.equal(Grants.matches("https://x.com/home", httpsRule), true);
    assert.equal(Grants.matches("http://x.com/home", httpsRule), false);

    const pathRule = { op: "!", url: "example.com/private" };
    assert.equal(Grants.matches("https://www.example.com/private", pathRule), true);
    assert.equal(Grants.matches("https://www.example.com/private/photo.jpg", pathRule), true);
    assert.equal(Grants.matches("https://www.example.com/privateer", pathRule), false);
    assert.equal(Grants.matches("https://www.example.com/public/private", pathRule), false);

    const slashPathRule = { op: "!", url: "example.com/private/" };
    assert.equal(Grants.matches("https://example.com/private/a", slashPathRule), true);
    assert.equal(Grants.matches("https://example.com/private", slashPathRule), false);
});

test("grant rules support opaque and blob URL schemes", () => {
    assert.equal(Grants.matches("data:text/plain,hello", { op: "!", url: "data:" }), true);
    assert.equal(Grants.matches("data:text/plain,hello", { op: "!", url: "data:text/plain" }), true);
    assert.equal(Grants.matches("data:text/html,hello", { op: "!", url: "data:text/plain" }), false);
    assert.equal(Grants.matches("blob:https://example.com/1234", { op: "!", url: "blob:" }), true);
    assert.equal(Grants.matches("blob:https://example.com/1234", { op: "!", url: "blob:https://example.com/" }), true);
    assert.equal(Grants.matches("blob:https://other.example/1234", { op: "!", url: "blob:https://example.com/" }), false);
    assert.equal(Grants.matches("about:blank", { op: "!", url: "about:" }), true);
});

test("plain host:port rules stay host rules", () => {
    const local = { op: "!", url: "localhost:3000/" };
    assert.equal(Grants.matches("http://localhost:3000/page", local), true);
    assert.equal(Grants.matches("http://localhost:3001/page", local), false);

    const withPort = { op: "!", url: "example.com:8080/api/" };
    assert.equal(Grants.matches("https://example.com:8080/api/x", withPort), true);
    assert.equal(Grants.matches("https://example.com:9090/api/x", withPort), false);
});

test("wildcards, regex rules, and malformed rules keep working safely", () => {
    assert.equal(Grants.matches("https://anything.example/", { op: "!", url: "*" }), true);
    assert.equal(Grants.matches("https://www.example.com/a", { op: "!!", url: "^https?://www\\.example\\.com/" }), true);
    assert.equal(Grants.matches("https://www.example.com/a", { op: "!!", url: /^https?:\/\/other\./i }), false);
    assert.equal(Grants.matches("not a url", { op: "!", url: "example.com/" }), false);
    assert.equal(Grants.matches("https://example.com/", { op: "!", url: "not a host" }), false);
    assert.equal(Grants.matches("https://example.com/", { op: "!!", url: "(" }), false);
});

test("service worker grants block only matching hosts and preserve rule order", async () => {
    const context = await loadServiceWorker();
    context.cachedPrefs = { grants: [{ op: "!", url: "x.com/" }] };
    assert.equal(context.grantsIsBlocked("https://x.com/home"), true);
    assert.equal(context.grantsIsBlocked("https://mobile.x.com/home"), true);
    assert.equal(context.grantsIsBlocked("https://yandex.com/images"), false);

    context.cachedPrefs = {
        grants: [
            { op: "!", url: "*" },
            { op: "~", url: "https://imgur.com/" },
        ],
    };
    assert.equal(context.grantsIsBlocked("https://example.com/"), true);
    assert.equal(context.grantsIsBlocked("https://imgur.com/a/abc"), false);
    assert.equal(context.grantsIsBlocked("https://yandex.com/images"), true);

    context.cachedPrefs = {
        grants: [
            { op: "~", url: "example.com/" },
            { op: "!", url: "example.com/private" },
        ],
    };
    assert.equal(context.grantsIsBlocked("https://example.com/public"), false);
    assert.equal(context.grantsIsBlocked("https://example.com/private/a"), true);

    context.cachedPrefs = {
        grants: [
            { op: "!", url: "https://x.com/" },
            { op: "!!", url: /^https?:\/\/www\.example\.com\/private/i },
        ],
    };
    assert.equal(context.grantsIsBlocked("http://x.com/home"), false);
    assert.equal(context.grantsIsBlocked("https://www.example.com/private/1"), true);
    assert.equal(context.grantsIsBlocked("https://www.example.com/public"), false);
});

test("grantUrlAdd skips duplicate rules but allows a different operator", async () => {
    const context = await loadServiceWorker();
    let writes = 0;
    let deinitQueries = 0;
    let stored = [{ op: "!", url: "https://example.com/image.jpg" }];

    context.chrome.storage.local.get = async keys => ({
        grantUrls: JSON.stringify(stored),
    });
    context.chrome.storage.local.set = async items => {
        ++writes;
        stored = JSON.parse(items.grantUrls);
    };
    context.chrome.tabs.query = async () => {
        ++deinitQueries;
        return [];
    };

    await context.grantUrlAdd("!:https://example.com/image.jpg");
    assert.equal(writes, 0);
    assert.equal(deinitQueries, 0);

    await context.grantUrlAdd("!!:https://example.com/image.jpg");
    assert.equal(writes, 1);
    assert.deepEqual(stored.map(r => r.op).sort(), ["!", "!!"]);
    assert.equal(deinitQueries, 1);

    await context.grantUrlAdd("!!:https://example.com/image.jpg");
    assert.equal(writes, 1);
    assert.equal(deinitQueries, 1);

    await context.grantUrlAdd("!!:^https://example\\.com/image");
    assert.equal(writes, 2);
    assert.equal(stored.length, 3);
});

// Loads the real grantsIsBlocked/grantUrlAdd functions from service.js with
// only their worker dependencies stubbed (the full SW also loads the
// mass-download modules in bg_wrapper.js).
async function loadServiceWorker() {
    const slice = (pattern) => {
        const match = pattern.exec(serviceCode);
        assert.ok(match, `service.js: missing ${pattern}`);
        return match[0];
    };
    const grantsIsBlocked = slice(/function grantsIsBlocked\(url\) \{[\s\S]*?\n\}/);
    const grantUrlAdd = slice(/async function grantUrlAdd\(str\) \{[\s\S]*?\n\}/);
    const chrome = {
        storage: {
            local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        },
        tabs: { query: async () => [] },
    };
    const context = vm.createContext({ chrome, console, URL, RegExp, JSON });
    vm.runInContext(grantsCode, context, { filename: "src-mv3-overlay/common/grants.js" });
    vm.runInContext(`
var cachedPrefs = {};
var cfg = {
    async get(key) {
        const items = await chrome.storage.local.get(key);
        const out = {};
        for (const k in items) {
            try {
                if (!items[k]) throw new Error();
                out[k] = JSON.parse(items[k]);
            } catch { }
        }
        return out;
    },
    async set(items) {
        for (const k in items) items[k] = JSON.stringify(items[k]);
        await chrome.storage.local.set(items);
    }
};
async function updatePrefs(prefs) { await cfg.set(prefs); }
function deinitTabs() { chrome.tabs.query({}); }
${grantsIsBlocked}
${grantUrlAdd}
`, context, { filename: "service-grants-slice" });
    return context;
}
