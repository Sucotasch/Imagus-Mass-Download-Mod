// md-unit-smoke.mjs — minimal pure-helper smoke tests for mass-download.
// No framework on purpose (repo has none; see Audit/FULL_AUDIT_2026-08-18.md BUG-10 / §6).
//
// Run:  node tools/md-unit-smoke.mjs   (from the repo root)
//
// The helpers under test live inside mass-download/service-core.js, which
// cannot be imported (it expects chrome.* globals at load time via the
// surrounding service worker). So we cut the pure functions out of the
// source text and eval them — top-level declarations start at column 0,
// which makes the slices stable.

import assert from 'assert';
import { existsSync, readFileSync } from 'fs';
import { createHash } from 'crypto';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import vm from 'node:vm';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(
    join(repoRoot, 'src-mv3-overlay/mass-download/service-core.js'),
    'utf8'
);

function cutConst(name) {
    const start = src.indexOf(`const ${name} = {`);
    assert.ok(start >= 0, `const ${name} not found`);
    const end = src.indexOf('\n};', start);
    return src.slice(start, end + 3);
}

function cutFn(name) {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `function ${name} not found`);
    // top-level closers sit at column 0, inner closers are indented
    const end = src.indexOf('\n}', start);
    return src.slice(start, end + 2);
}

// Same slicing, but against an arbitrary source text (Fix E: md-dnr.js
// helpers live in their own file, not in service-core.js).
function cutFnFrom(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `function ${name} not found in given source`);
    const end = source.indexOf('\n}', start);
    return source.slice(start, end + 2);
}

// Brace-balanced extraction: required for helpers that live inside an IIFE
// (options/download-progress.js has no column-0 closers, so cutFnFrom would run
// to the end of the file there). The extracted helpers are pure (no DOM, no
// chrome), so a plain brace-depth scan is enough.
function cutFnBalanced(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `function ${name} not found`);
    let depth = 0;
    for (let j = source.indexOf('{', start); j < source.length; j++) {
        const ch = source[j];
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return source.slice(start, j + 1);
        }
    }
    throw new Error(`unbalanced braces while extracting ${name}`);
}

const code = [
    cutConst('MIME_TO_EXT'),
    cutConst('EXT_ALIASES'),
    cutFn('normalizeExt'),
    cutFn('getUrlExtension'),
    cutFn('isExcludedType'),
    cutFn('deriveFilename'),
].join('\n');

const factory = new Function(`${code}\nreturn { normalizeExt, getUrlExtension, isExcludedType, deriveFilename };`);
const { normalizeExt, getUrlExtension, isExcludedType, deriveFilename } = factory();

// --- getUrlExtension: pathname-based, ignores query/hash (old host-dot bug) ---
assert.equal(getUrlExtension('https://example.com/a/photo.png'), '.png');
assert.equal(getUrlExtension('https://cdn.example.com/a.b/c.webp?x=1'), '.webp');
assert.equal(getUrlExtension('https://example.com/photo.jpg#frag'), '.jpg');
assert.equal(getUrlExtension('https://example.com/noext'), '');
// Known/accepted behavior: a dotfile basename yields the dot-segment as its
// "extension" ('.hidden'). Harmless for exclusion lists in practice.
assert.equal(getUrlExtension('https://example.com/.hidden'), '.hidden');
assert.equal(getUrlExtension('not a url at all'), '');

// --- normalizeExt: alias table (Audit BUG-05) ---
assert.equal(normalizeExt('.jpeg'), '.jpg');
assert.equal(normalizeExt('.JPE'), '.jpg');
assert.equal(normalizeExt('.tif'), '.tiff');
assert.equal(normalizeExt('.png'), '.png');
assert.equal(normalizeExt(''), '');

// --- isExcludedType ---
// URL extension alone (server omitted Content-Type):
assert.ok(isExcludedType('https://ex.com/a.jpeg', '', ['.jpg']), 'alias .jpeg must match excluded .jpg');
assert.ok(!isExcludedType('https://ex.com/a.jpg', 'image/jpeg', ['.png']), 'jpg with jpg MIME not excluded by .png list');
// MIME mapping:
assert.ok(isExcludedType('https://ex.com/get', 'image/png', ['.png']));
assert.ok(isExcludedType('https://ex.com/get', 'image/png; charset=binary', ['.png']), 'MIME params stripped');
// Raw MIME in list:
assert.ok(isExcludedType('https://ex.com/get', 'image/svg+xml', ['image/svg+xml']));
// Neither matches:
assert.ok(!isExcludedType('https://ex.com/a.mp4', 'video/mp4', ['.png', '.svg']));
// Empty list excludes nothing (Audit N-01 regression lock):
assert.ok(!isExcludedType('https://ex.com/a.png', 'image/png', []));
// Case-insensitive list entries:
assert.ok(isExcludedType('https://ex.com/a.PNG', '', ['.png']));

// --- deriveFilename (P2, audit 2026-09-08): display name for filter-phase
// deaths; mirrors the F5 algorithm of processDownloadQueue + sanitization ---
// Front-controller URL: basename 'index.php' is garbage — the meaningful
// segment comes from the path-shaped query, ext from the MIME type:
assert.equal(deriveFilename('https://artuntamed.com/index.php?media/galleries/224305/attachments/117336/full', 'image/jpeg'), '117336.jpg');
// Plain media URL: real basename kept, ext from URL not MIME:
assert.equal(deriveFilename('https://wimg.rule34.xxx/images/123/abc.jpg?TS=1', ''), 'abc.jpg');
// MIME ext appended only when the segment lacks a real letter-only
// extension ('.NNN' counts as one — i-flag; a numeric id '.117336'
// does not, so the MIME ext is appended):
assert.equal(deriveFilename('https://ex.com/get?media/slug.NNN/full', 'video/mp4'), 'slug.NNN');
assert.equal(deriveFilename('https://ex.com/get?media/slug.117336/full', 'video/mp4'), 'slug.117336.mp4');
// FS-unsafe characters sanitized:
assert.equal(deriveFilename('https://ex.com/a/b/c:q*.png', ''), 'c_q_.png');
// Garbage tail segment 'full' skipped, earlier segment wins:
assert.equal(deriveFilename('https://ex.com/media/slug.117336/full', ''), 'slug.117336');
// Unparseable input: undefined, never a throw:
assert.equal(deriveFilename('not a url at all', ''), undefined);

// --- mdWithExtension (2026-10-22): the single-save name must not lose its
// extension when the resolved URL has none (cuid-style CDN ids, HLS segments,
// sieves that hand back a bare id). The media type the content sends was dead
// data before: it only ever landed in the name when a filename came with it.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const sw = readFileSync(join(repoRoot, tree, 'background/service.js'), 'utf8').replace(/\r\n/g, '\n');
    const withExt = new Function(`${cutFnFrom(sw, 'mdWithExtension')}\nreturn mdWithExtension;`)();
    assert.equal(withExt('abc123', 'mp4'), 'abc123.mp4', `${tree}: a bare name gains the type extension`);
    assert.equal(withExt('abc123', 'MP4'), 'abc123.mp4', `${tree}: the extension is lower-cased`);
    assert.equal(withExt('abc123', '.jpg'), 'abc123.jpg', `${tree}: a leading dot in the hint is tolerated`);
    assert.equal(withExt('abc123.JPEG', 'jpg'), 'abc123.JPEG', `${tree}: an existing extension is never doubled`);
    assert.equal(withExt('clip.mp4', 'mp4'), 'clip.mp4', `${tree}: mp4 + mp4 stays one extension`);
    assert.equal(withExt('abc123', '../x'), 'abc123', `${tree}: a malformed hint is ignored`);
    assert.equal(withExt('abc123', 'jpeg2000'), 'abc123', `${tree}: over-long hints are ignored`);
    assert.equal(withExt(undefined, 'jpg'), undefined, `${tree}: nothing to name stays nothing`);
    assert.equal(withExt('', 'jpg'), '', `${tree}: an empty name stays empty`);
    // The caller only takes the result when it differs — otherwise Chrome's own
    // Content-Disposition/URL derivation keeps precedence.
    assert.equal(withExt('clip.mp4', 'jpg'), 'clip.mp4', `${tree}: a typed name is left alone`);
    assert.equal(withExt('v1.2', 'jpg'), 'v1.2.jpg', `${tree}: a numeric tail is not an extension`);
    assert.equal(withExt('clip.3gp', '3gp'), 'clip.3gp', `${tree}: 3gp is an extension`);
    assert.equal(withExt('video.3g2', '3g2'), 'video.3g2', `${tree}: 3g2 is an extension`);
    assert.equal(withExt('archive.7z', '7z'), 'archive.7z', `${tree}: 7z is an extension`);
    assert.equal(withExt('file.a', 'jpg'), 'file.a.jpg', `${tree}: a one-letter tail is not an extension`);
}

console.log('md-unit-smoke: all assertions passed');

// --- Stage-4a dedup contract: SW fileKey() must equal content _normalizeUrlKey() ---
// Two hand-maintained copies of the same algorithm (content is inline per I1);
// this locks them together so they cannot drift (lesson of BUG-04). Verified
// for BOTH trees so a Firefox-side edit cannot silently diverge either.

function cutVarFn(source, name) {
    const start = source.indexOf(`var ${name} = function (`);
    assert.ok(start >= 0, `var ${name} not found`);
    const end = source.indexOf('\n    };', start); // closer indented by 4
    return source.slice(start, end + 8);
}

// A method of the PVI object literal (`        name: function (…) {` … `        },`),
// for source-level locks on wiring that cannot be executed in isolation (DOM).
function cutMethodFn(source, name) {
    const start = source.indexOf(`        ${name}: function (`);
    assert.ok(start >= 0, `method ${name} not found`);
    const end = source.indexOf('\n        },', start); // closer indented by 8
    assert.ok(end > start, `method ${name} has no closer`);
    return source.slice(start, end);
}

const cutFnFor = (source) => (name) => {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `function ${name} not found`);
    const end = source.indexOf('\n}', start);
    return source.slice(start, end + 2);
};

for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const swSrc = readFileSync(join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8');
    const contentSrc = readFileSync(join(repoRoot, `${tree}/content/content.js`), 'utf8');

    const swFactory = new Function(`${cutFnFor(swSrc)('fileKey')}\nreturn fileKey;`);
    const contentFactory = new Function(
        `${cutVarFn(contentSrc, '_normalizeUrlKey')}\nreturn _normalizeUrlKey;`
    );
    const fileKey = swFactory();
    const normalizeKey = contentFactory();

    const samples = [
        'https://wimg.rule34.xxx/images/123/abc.jpg?TS=1700000000',
        'https://wimg.rule34.xxx/images/123/abc.jpg',
        '//wimg.rule34.xxx/images//123/abc.jpeg',
        '#https://example.com/gallery/full.png',
        'https://example.com/a/b.webm?key=1#frag',
        'https://example.com/noext',
        // BG-4 (2026-09-07): front-controller URLs keep their identity query
        'https://artuntamed.com/index.php?media/galleries/224305/full',
        'https://artuntamed.com/index.php?media/galleries/224305/attachments/117336/full',
        'https://artuntamed.com/index.php?media/galleries/999999/full',
        'https://cdn.e-hentai.org/fullimg.php?gid=224305&page=2&x=9',
        '#https://artuntamed.com/index.php?media/galleries/224305/full',
    ];
    for (const u of samples) {
        assert.strictEqual(fileKey(u), normalizeKey(u), `${tree}: contract mismatch on ${u}`);
    }

    // Fix D (2026-09-09 live test) lock: mdRemoveFileThenErase — the stub
    // cleanup helper. The 2026-09-09 live test left 11 SERVER_FAILED stubs
    // in Chrome's history because the old (removeFile).then(erase) chain
    // SKIPPED the erase whenever removeFile rejected (a 5xx interruption
    // usually leaves no partial file on disk, so removeFile fails "file not
    // found"). The helper uses the callback form — the callback fires in
    // EVERY outcome, so the erase runs exactly once either way, strictly
    // after removeFile (order matters: erase drops the history record
    // removeFile needs).
    const runFixD = (behavior) => {
        const calls = { removeFile: 0, erase: 0 };
        const runtime = { lastError: null };
        const mockChrome = {
            runtime: runtime,
            downloads: {
                removeFile: (id, cb) => {
                    calls.removeFile++;
                    if (id !== 7) throw new Error(`${tree}: Fix D — helper must pass the download id`);
                    behavior(runtime, cb);
                    return undefined; // callback API shape: no promise returned
                },
                erase: (q) => {
                    if (q.id !== 7) throw new Error(`${tree}: Fix D — erase must target the same id`);
                    if (calls.removeFile !== 1) throw new Error(`${tree}: Fix D — erase must run strictly after removeFile`);
                    calls.erase++;
                    return Promise.resolve();
                }
            }
        };
        // The helper logs through `manifest.name` (a service-init global), exactly
        // like the rest of the module — model it so the leaked-scope ReferenceError
        // of 2026-09-12 cannot come back.
        const prev = globalThis.chrome;
        const prevManifest = globalThis.manifest;
        globalThis.chrome = mockChrome;
        globalThis.manifest = { name: 'test' };
        try {
            const fn = new Function(
                `${cutFnFor(swSrc)('mdSwallow')}\n${cutFnFor(swSrc)('mdRemoveFileThenErase')}\nreturn mdRemoveFileThenErase;`
            )();
            fn(7);
        } finally {
            if (prev === undefined) delete globalThis.chrome;
            else globalThis.chrome = prev;
            if (prevManifest === undefined) delete globalThis.manifest;
            else globalThis.manifest = prevManifest;
        }
        return calls;
    };
    // (a) removeFile succeeds — erase exactly once, after removeFile:
    const fixDok = runFixD((runtime, cb) => cb());
    assert.equal(fixDok.removeFile, 1, `${tree}: Fix D — removeFile invoked`);
    assert.equal(fixDok.erase, 1, `${tree}: Fix D — erase runs when removeFile succeeds`);
    // (b) removeFile FAILS (runtime.lastError inside the callback). The
    // 2026-09-09 live shape; the corrected cause (2026-09-12, Chromium
    // downloads API contract) is that an INTERRUPTED item is never 'complete',
    // so removeFile is not even applicable — the error is expected, the message
    // is "Download must be complete". The old promise chain skipped the erase
    // exactly here; the callback helper must still erase exactly once, and it
    // must consume lastError so Chrome does not log "Unchecked runtime.lastError".
    const fixDfail = runFixD((runtime, cb) => {
        runtime.lastError = { message: 'No file to delete' };
        cb();
        runtime.lastError = null;
    });
    assert.equal(fixDfail.erase, 1, `${tree}: Fix D — erase STILL runs when removeFile fails (2026-09-09 live defect)`);

    // Fix C-2 (2026-09-09 live test) lock: mediaHashKey — the cross-host
    // content-hash key. The wimg/ahrimp4 twins (live rows [001]+[021]) must
    // collapse while fileKey keeps them apart (host is identity there);
    // names that are not pure >=16-hex (sample_/thumbnail_) never match
    // their original; .jpeg aliases .jpg.
    const mediaHash = new Function(`${cutFnFor(swSrc)('mediaHashKey')}\nreturn mediaHashKey;`)();
    const wimgMp4 = 'https://wimg.rule34.xxx/images/1234/d4081168999e3cc659608c145f8768d7.mp4';
    const ahrimpMp4 = 'https://ahrimp4.rule34.xxx/images/1234/d4081168999e3cc659608c145f8768d7.mp4';
    assert.strictEqual(mediaHash(wimgMp4), mediaHash(ahrimpMp4), `${tree}: cross-host twins share the hash key`);
    assert.equal(mediaHash(wimgMp4), 'd4081168999e3cc659608c145f8768d7.mp4', `${tree}: key = lowercase hex base + ext`);
    assert.notStrictEqual(fileKey(wimgMp4), fileKey(ahrimpMp4), `${tree}: fileKey keeps hosts apart — the twins are why the hash key exists`);
    assert.strictEqual(mediaHash(wimgMp4 + '?TS=1700000000'), mediaHash(wimgMp4), `${tree}: cache-buster query dropped`);
    assert.equal(mediaHash('#' + wimgMp4), mediaHash(wimgMp4), `${tree}: HD '#' marker stripped`);
    assert.equal(mediaHash('https://wimg.rule34.xxx/samples/1522/sample_d4081168999e3cc659608c145f8768d7.jpg'), '', `${tree}: sample_ names are not hash-shaped`);
    assert.equal(mediaHash('https://wimg.rule34.xxx/thumbnails/99/thumb_d4081168999e3cc659608c145f8768d7.jpg'), '', `${tree}: thumbnail_ names are not hash-shaped`);
    assert.equal(mediaHash('https://h.com/abcdef0123456789.jpeg'), 'abcdef0123456789.jpg', `${tree}: 16-hex + .jpeg aliases .jpg`);
    assert.equal(mediaHash('https://h.com/ABCDEF0123456789.jpg'), 'abcdef0123456789.jpg', `${tree}: uppercase hex lowercased, same key as .jpeg twin`);
    assert.equal(mediaHash('https://h.com/abcdef012345678.jpg'), '', `${tree}: 15 hex chars is NOT hash-shaped`);
    assert.equal(mediaHash('https://h.com/d4081168999e3cc659608c145f8768d7.php'), '', `${tree}: non-media extension is not a dedup key`);
    assert.equal(mediaHash('https://h.com/d4081168999e3cc659608c145f8768d7'), '', `${tree}: no extension is not hash-shaped`);

    // Spot-check the semantics themselves (once, on the Chrome tree):
    if (tree === 'src-mv3-overlay') {
        // BG-4: query dropped ONLY on real media-file paths (cache-busters)
        assert.equal(fileKey('https://h.com/a.jpg?TS=1'), 'https://h.com/a.jpg');
        assert.equal(fileKey('https://h.com/a.jpg?TS=1#frag'), 'https://h.com/a.jpg');
        assert.equal(fileKey('https://h.com/a.jpeg?x=1'), 'https://h.com/a.jpg');
        assert.equal(fileKey('//h.com/a//b.jpeg'), 'https://h.com/a/b.jpg');
        assert.equal(fileKey('#https://h.com/x.png'), 'https://h.com/x.png');
        // BG-4: identity-carrying query on a front-controller path is KEPT
        assert.equal(fileKey('https://h.com/index.php?id=5&x=1'), 'https://h.com/index.php?id=5&x=1');
        assert.equal(fileKey('#https://h.com/index.php?media/1/full'), 'https://h.com/index.php?media/1/full');
        // The ArtUntamed failure mode: 11 gallery items, path '/index.php' for
        // all, identity ONLY in the query -> 11 distinct keys, not 1.
        const at = [
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1300/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1301/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1302/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1303/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1304/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1305/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1306/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1307/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1308/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1309/full',
            'https://artuntamed.com/index.php?media/galleries/224305/artworks/1310/full',
        ];
        assert.equal(new Set(at.map(fileKey)).size, 11, 'BG-4: ArtUntamed 11 items must key distinctly');

        // Fix C-1 (2026-09-09 live test) lock: mergeIntersectingGroups —
        // groups whose fileKey sets intersect collapse into ONE basket.
        // The live shape ([024]+[025]): one rule34 post = two DOM elements;
        // both resolve the SAME candidate set (the post's original URL plus
        // its sample), so the two groups share a fileKey and must merge —
        // before the fix each group validated independently and downloaded
        // BOTH files. Groups that share NO key stay separate.
        const mergeGroups = new Function(`${cutFnFor(swSrc)('mergeIntersectingGroups')}\n${cutFnFor(swSrc)('fileKey')}\nreturn mergeIntersectingGroups;`)();
        const g1 = { urls: ['https://wimg.rule34.xxx/images/123/0123456789abcdef0123456789abcdef.jpg',
                           'https://wimg.rule34.xxx/samples/99/sample_0123456789abcdef0123456789abcdef.jpg'] };
        const g2 = { urls: ['https://wimg.rule34.xxx/images/123/0123456789abcdef0123456789abcdef.jpg',
                            'https://wimg.rule34.xxx/images/123/0123456789abcdef0123456789abcdef.webm'] };
        const merged2 = mergeGroups([g1, g2]);
        assert.equal(merged2.length, 1, 'C-1: groups sharing ONE candidate URL merge into one basket');
        assert.equal(merged2[0].urls.length, 3, 'C-1: basket unions all distinct URLs');
        // First-appearance order regardless of group order:
        const merged3 = mergeGroups([g2, g1]);
        assert.equal(merged3[0].urls[0], 'https://wimg.rule34.xxx/images/123/0123456789abcdef0123456789abcdef.jpg', 'C-1: first-appearance order kept');
        // The live [024]+[025] shape: single-URL group + group containing
        // that same URL → one basket, original and sample become candidates
        // of ONE item (validation picks one, the other is fallback).
        const post2 = [
            { urls: ['https://wimg.rule34.xxx/images/123/0123456789abcdef0123456789abcdef.jpg'] },
            { urls: ['https://wimg.rule34.xxx/images/123/0123456789abcdef0123456789abcdef.jpg',
                     'https://wimg.rule34.xxx/samples/99/sample_0123456789abcdef0123456789abcdef.jpg'] },
        ];
        const merged4 = mergeGroups(post2);
        assert.equal(merged4.length, 1, 'C-1: same original resolved from two elements merges');
        assert.equal(merged4[0].urls.length, 2, 'C-1: original + sample live as candidates of ONE item');
        // Disjoint groups stay separate (a sample_-only group shares no key
        // with a different post's original — never merged):
        const g3 = { urls: ['https://wimg.rule34.xxx/samples/99/sample_fedcba9876543210fedcba9876543210.jpg'] };
        const g4 = { urls: ['https://wimg.rule34.xxx/images/456/fedcba9876543210fedcba9876543210.webm'] };
        const merged5 = mergeGroups([g3, g4]);
        assert.equal(merged5.length, 2, 'C-1: disjoint groups stay separate');
        assert.equal(merged5[0].urls.length, 1, 'C-1: disjoint basket keeps its single URL');
        // Pure function — input untouched:
        assert.equal(g3.urls.length, 1, 'C-1: input groups array not mutated');
        // Degenerate inputs:
        assert.equal(mergeGroups([]).length, 0, 'C-1: empty input');
        assert.equal(mergeGroups(null).length, 0, 'C-1: null input');
        const solo = mergeGroups([{ urls: ['https://h.com/a.jpg'] }]);
        assert.equal(solo.length, 1, 'C-1: single group passes through');

        // Fix E (2026-09-10 pixiv live test) lock: md-dnr registry
        // contract. mdDnrRequestFor decides whether a URL gets a DNR
        // session rule: registry host -> { host, referer } with the
        // task referer preferred over the registry fallback; every
        // other host -> null (no rule, unchanged behavior).
        const dnrSrc = readFileSync(join(repoRoot, 'src-mv3-overlay/mass-download/md-dnr.js'), 'utf8');
        const registrySrc = /var MD_DNR_MEDIA_HOSTS = (\{[\s\S]*?\});/.exec(dnrSrc)[1];
        const dnrFns = new Function(`
${cutFnFrom(dnrSrc, 'mdDnrHostConfig')}
${cutFnFrom(dnrSrc, 'mdDnrRequestFor')}
${cutFnFrom(dnrSrc, 'mdRuleIdForHost')}
var MD_DNR_MEDIA_HOSTS = ${registrySrc};
return { mdDnrRequestFor: mdDnrRequestFor, mdRuleIdForHost: mdRuleIdForHost, hosts: MD_DNR_MEDIA_HOSTS };`)();
        const dnrReq = dnrFns.mdDnrRequestFor;
        // Registry coverage + referer preference:
        const r1 = dnrReq('https://i.pximg.net/img-original/img/2026/09/05/01/07/25/149281512_p0.jpg', 'https://www.pixiv.net/en/users/3597480');
        assert.ok(r1 && r1.host === 'i.pximg.net', 'Fix E: registry host covered');
        assert.equal(r1.referer, 'https://www.pixiv.net/en/users/3597480', 'Fix E: task referer preferred');
        // No referer (popup save) -> registry fallback (site root):
        const r2 = dnrReq('https://i.pximg.net/img-master/img/2023/02/17/17/51/48/105462891_p0_master1200.jpg', '');
        assert.equal(r2.referer, 'https://www.pixiv.net/', 'Fix E: empty referer falls back to registry site root');
        // A non-http(s) referer is replaced by the fallback, never garbage:
        const r3 = dnrReq('https://i-f.pximg.net/a.png', 'javascript:1');
        assert.equal(r3.referer, 'https://www.pixiv.net/', 'Fix E: non-http referer replaced by fallback');
        // Non-registry hosts never get a rule — behavior unchanged:
        assert.equal(dnrReq('https://wimg.rule34.xxx/images/123/a.jpg', 'https://rule34.xxx/'), null, 'Fix E: non-registry host -> null');
        assert.equal(dnrReq('ftp://i.pximg.net/a.jpg', ''), null, 'Fix E: non-http(s) scheme -> null');
        assert.equal(dnrReq('not a url', ''), null, 'Fix E: garbage input -> null');
        // Every registry host has a UNIQUE stable rule id (1..N):
        const hosts = Object.keys(dnrFns.hosts);
        const idSet = new Set(hosts.map(dnrFns.mdRuleIdForHost));
        assert.equal(idSet.size, hosts.length, 'Fix E: rule ids unique per host');
        assert.equal(Math.min(...idSet), 1, 'Fix E: rule ids start at 1');
        assert.equal(dnrFns.mdRuleIdForHost('unknown.host.example'), hosts.length + 1, 'Fix E: unknown host gets a spare id');
        // Hostname hygiene: trailing dot / case are normalized:
        const r4 = dnrReq('https://I.PXIMG.NET./a.jpg', '');
        assert.ok(r4 && r4.host === 'i.pximg.net', 'Fix E: case + trailing dot normalized');

        // Fix E-2 (2026-09-10 second pixiv live test) lock: the widened
        // rule contract. Established by live logs (2026-09-10 v2026.8.20.7
        // and v2026.8.20.8, then 2026-09-11 v2026.8.20.9): the session rule
        // matches the SW fetch (HEAD/200 — the filter phase is cured) and
        // NOT the chrome.downloads.download request (identical 42
        // SERVER_FORBIDDEN across all three runs). Resource-type widening
        // is therefore NOT the lever for the download path — do not add a
        // fourth variant of that hypothesis. Locks kept here: explicit
        // resourceTypes (main_frame included, no initiatorDomains) for the
        // fetch path, and NOTHING engine-specific in the list, because
        // Firefox rejects the entire updateSessionRules call on an unknown
        // enum value (Fix E-3: `webbundle` killed every FF pixiv item).
        // There is deliberately NO byte-buffering tier (SW transfer →
        // object URL): a SW Blob cannot cross the JSON messaging boundary,
        // the MV3 SW has no createObjectURL, and pixiv PNGs run 30-40 MB —
        // the browser-context download streams any size instead.
        const buildMatch = /var MD_DNR_RESOURCE_TYPES = (\[[\s\S]*?\]);/.exec(dnrSrc);
        assert.ok(buildMatch, 'Fix E-2: MD_DNR_RESOURCE_TYPES declared');
        const resourceTypes = new Function('return ' + buildMatch[1])();
        assert.ok(Array.isArray(resourceTypes) && resourceTypes.length >= 13,
            'Fix E-2: explicit resourceTypes list (13+ documented types)');
        assert.ok(resourceTypes.includes('main_frame'),
            'Fix E-2: main_frame matched (covers initiator-less requests)');
        assert.ok(resourceTypes.includes('xmlhttprequest'),
            'Fix E-2: xmlhttprequest still matched (SW fetch path stays covered)');
        // Fix E-3 (2026-09-11): the list must stay inside the enum both
        // engines accept. Firefox throws "Invalid enumeration value
        // \"webbundle\"" for the whole call, which left the FF tree with no
        // rule at all (42/42 pixiv items died in the filter phase).
        const COMMON_RESOURCE_TYPES = new Set([
            'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font',
            'object', 'xmlhttprequest', 'ping', 'csp_report', 'media',
            'websocket', 'other',
        ]);
        assert.ok(!resourceTypes.includes('webbundle'),
            'Fix E-3: webbundle must not be requested (Firefox rejects the whole rule)');
        const unknown = resourceTypes.filter(t => !COMMON_RESOURCE_TYPES.has(t));
        assert.equal(unknown.length, 0,
            'Fix E-3: resourceTypes must be the cross-engine subset (offending: ' + unknown.join(', ') + ')');
        const ensureBody = cutFnFrom(dnrSrc, 'mdDnrEnsureRule');
        assert.ok(/mdDnrApplyRule\(host, want\)/.test(ensureBody),
            'Fix E-3: ensure queues the host and calls mdDnrApplyRule');
        const applyBody = cutFnFrom(dnrSrc, 'mdDnrApplyRule');
        assert.ok(/try\s*\{[\s\S]*updateSessionRules\(/.test(applyBody),
            'Fix E-3: updateSessionRules call wrapped in try (Firefox throws synchronously on a bad enum)');
        assert.ok(/catch\s*\(/.test(applyBody),
            'Fix E-3: synchronous DNR failure is caught, never thrown at the caller');
        assert.ok(/function mdDnrInstallFailed\(/.test(dnrSrc),
            'Fix E-3: install failures funnel through mdDnrInstallFailed (warn once per host)');
        const ruleBody = cutFnFrom(dnrSrc, 'mdDnrBuildRule');
        assert.ok(ruleBody.includes("resourceTypes: MD_DNR_RESOURCE_TYPES"),
            'Fix E-2: buildRule wires the explicit resourceTypes list');
        assert.ok(!ruleBody.includes('initiatorDomains'),
            'Fix E-2: initiatorDomains scope dropped (downloads requests carry no extension initiator)');
        assert.ok(ruleBody.includes("'Referer'"),
            'Fix E-2: rule still substitutes the Referer header');
        // No transfer machinery may reappear (reverted 2026-09-10 after
        // review — the SW-heap buffering architecture is wrong for
        // 30-40 MB pixiv PNGs and blocked by the JSON messaging
        // boundary on Chrome):
        assert.ok(!/mdTransferToBlob/.test(dnrSrc), 'Fix E-2: no SW byte-transfer tier');
        assert.ok(!/mdMakeObjectUrl/.test(dnrSrc), 'Fix E-2: no page object-URL round-trip');

        // FF Fix 1 + Fix 2 (2026-09-10, v2026.8.20.9) lock: the Firefox
        // event page died at load (importScripts is WorkerGlobalScope-only)
        // and pixiv downloads 403'd there too. Contract:
        //  - FF manifest loads the mass-download modules via the
        //    background.scripts array (in importScripts order) BEFORE
        //    service.js, which calls mdDnrRearm() at top level;
        //  - FF service.js contains NO importScripts call;
        //  - FF service-core.js passes a Referer header into
        //    chrome.downloads.download for registry hosts only (Firefox
        //    70+ allows Referer in downloads headers; Chrome's
        //    downloads API forbids it — there the DNR rule remains the
        //    only carrier for the fetch path; see the Fix E-3 status note
        //    in md-dnr.js for what that does and does not cover);
        //  - the FF popup-save path in background/service.js does the same.
        const ffManifest = JSON.parse(readFileSync(
            join(repoRoot, 'src-mv3-overlay-firefox/manifest.json'), 'utf8'));
        const ffBg = ffManifest.background?.scripts || [];
        assert.ok(ffBg.length === 9, 'FF Fix 1: background.scripts lists 9 files (12.25 modules + md modules)');
        assert.equal(ffBg[0], 'lib/acorn.min.js', 'FF Fix 1: acorn loads first for async transform');
        assert.equal(ffBg[1], 'common/keybindings.js', 'FF Fix 1: keybindings loads before service.js');
        assert.equal(ffBg[2], 'common/keybindings-legacy.js', 'FF Fix 1: legacy keys loader loads before service.js');
        assert.equal(ffBg[3], 'common/grants.js', 'FF Fix 1: grants loads before service.js');
        assert.equal(ffBg[4], 'background/async_transform.js', 'FF Fix 1: async transform loads before service.js');
        assert.equal(ffBg[5], 'mass-download/service-init.js', 'FF Fix 1: init module first of mass modules');
        assert.equal(ffBg[6], 'mass-download/service-core.js', 'FF Fix 1: core module second');
        assert.equal(ffBg[7], 'mass-download/md-dnr.js', 'FF Fix 1: dnr module third');
        assert.equal(ffBg[8], 'background/service.js', 'FF Fix 1: service.js runs after the modules');
        const chromeBgWrapper = readFileSync(join(repoRoot, 'src-mv3-overlay/background/bg_wrapper.js'), 'utf8');
        assert.ok(/^\s*importScripts\s*\(/m.test(chromeBgWrapper), 'Chrome SW wrapper owns importScripts');
        for (const mod of ['../lib/acorn.min.js', '../common/keybindings.js', '../common/keybindings-legacy.js', '../common/grants.js', 'async_transform.js', '../mass-download/service-init.js', '../mass-download/service-core.js', '../mass-download/md-dnr.js', 'service.js']) {
            assert.ok(chromeBgWrapper.includes(mod), 'Chrome bg_wrapper imports ' + mod);
        }
        const chromeServiceNoImport = readFileSync(join(repoRoot, 'src-mv3-overlay/background/service.js'), 'utf8');
        assert.ok(!/^\s*importScripts\s*\(/m.test(chromeServiceNoImport),
            'Chrome service.js carries no importScripts itself (bg_wrapper owns load order)');
        assert.ok(!ffBg.includes('data/youtube-rule.js'),
            'FF Fix 1: the optional YouTube rule is manual (README), not auto-loaded');
        const ffServiceSrc = readFileSync(
            join(repoRoot, 'src-mv3-overlay-firefox/background/service.js'), 'utf8');
        assert.ok(!/^\s*importScripts\s*\(/m.test(ffServiceSrc),
            'FF Fix 1: no importScripts call in the FF event page (comment mentions are fine)');
        const ffCoreSrc = readFileSync(
            join(repoRoot, 'src-mv3-overlay-firefox/mass-download/service-core.js'), 'utf8');
        const ffDl = cutFnFrom(ffCoreSrc, 'processDownloadQueue');
        assert.ok(ffDl.includes('mdDnrRequestFor(task.url, task.referer)'),
            'FF Fix 2: download options derived from the registry lookup');
        assert.ok(/headers:\s*\[\{\s*name:\s*"Referer"/.test(ffDl),
            'FF Fix 2: Referer header passed to downloads.download');
        assert.ok(ffDl.includes('platform === "firefox"'),
            'FF Fix 2: header path guarded to Firefox only');
        // The Chrome tree must NOT grow the downloads-header path (its
        // downloads API forbids Referer):
        const chromeDl = cutFnFrom(src, 'processDownloadQueue');
        assert.ok(!/headers:\s*\[\{\s*name:\s*["\']Referer/.test(chromeDl),
            'FF Fix 2: Chrome tree keeps the DNR rule as its mechanism');
        // The popup-save path in FF service.js carries the same header:
        assert.ok(/params\.headers\s*=\s*\[\{\s*name:\s*"Referer"/.test(ffServiceSrc),
            'FF Fix 2: popup-save path also passes Referer');

        // F-09 parity (2026-10-24): a download queue must never start work that
        // belongs to a replaced session. Chrome has the guard; the FF copy lost it,
        // and no test looked inside processDownloadQueue to notice.
        for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
            const coreSrc = readFileSync(
                join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8');
            const dl = cutFnFrom(coreSrc, 'processDownloadQueue');
            assert.ok(/if \(!task \|\| task\._session !== sessionId\) continue;/.test(dl),
                `${tree}: processDownloadQueue must drop tasks of a replaced session`);
            // mdAdoptIfAlreadyDownloaded awaits the history index: the callback must
            // not write a row of a session the task no longer belongs to.
            const adopt = cutFnFrom(coreSrc, 'mdAdoptIfAlreadyDownloaded');
            const cb = adopt.slice(adopt.indexOf('.then(function (index) {'));
            const guard = cb.search(/if \(task\._session !== sessionId \|\| !scanInProgress \|\| userCanceled\) return;/);
            assert.ok(guard > 0 && cb.indexOf('try {') > guard,
                `${tree}: the adopt callback must drop a stale session before it writes a row`);
        }

        // BT-06 (2026-09-11): every mass-download case that answers nothing is
        // fire-and-forget out of the content/userScript world, and in Gecko an
        // unanswered sendMessage REJECTS (Port.send in _downloadWithReferer has
        // no .catch) — so each such case must call mdAck(). The three
        // self-answering cases own sendResponse and must NOT call it. This lock
        // closes the gap that let refererDownloadReady/Failed ship without
        // mdAck(): before it, grep -c mdAck tools/md-unit-smoke.mjs was 0.
        const caseBody = (srcText, cmd) => {
            const i = srcText.indexOf(`case '${cmd}':`);
            if (i < 0) return null;
            const j = srcText.indexOf("case '", i + 10);
            return srcText.slice(i, j < 0 ? i + 400 : j);
        };
        const ACKED = ['openDownloadProgress', 'registerProgressTab', 'downloadMass',
            'resolveAndDownloadGroups', 'resumeGroupAnalysisAck', 'updateStatus', 'updateFilterStats',
            'reportSkippedItem', 'stopScanning', 'clearCompletedDownloads',
            'clearAllDownloads', 'retryDownload', 'refererDownloadReady',
            'refererDownloadFailed'];
        for (const cmd of ACKED) {
            const body = caseBody(ffServiceSrc, cmd);
            assert.ok(body !== null, `BT-06: FF service.js lost case '${cmd}'`);
            assert.ok(/mdAck\(\)/.test(body), `BT-06: FF case '${cmd}' must call mdAck()`);
        }
        for (const cmd of ['downloadAll', 'getDownloadStatus', 'getDownloadLog']) {
            const body = caseBody(ffServiceSrc, cmd);
            assert.ok(body !== null, `BT-06: FF service.js lost case '${cmd}'`);
            assert.ok(!/mdAck\(\)/.test(body),
                `BT-06: FF case '${cmd}' answers itself and must NOT call mdAck()`);
        }
        const chromeServiceSrc = readFileSync(
            join(repoRoot, 'src-mv3-overlay/background/service.js'), 'utf8');
        assert.ok(!/mdAck\(\)/.test(chromeServiceSrc),
            'BT-06: mdAck() is a Firefox-only shim — the Chrome service worker must not grow it');

        // Offscreen tier (2026-09-11, Chrome pixiv): the only context that can
        // both pass a Referer-gated CDN (extension origin: no CORS, DNR applies)
        // and produce an object URL (the MV3 SW cannot). Locks:
        //  - the permission exists in the Chrome manifest and NOT in FF (FF
        //    keeps its native downloads-header path);
        //  - the helper document exists in BOTH trees (md-ff-delta enforces the
        //    file sets) and is identical; it streams with a cap;
        //  - the SW gates the tier on chrome.offscreen, on a LIVE DNR rule and
        //    on one attempt per task;
        //  - the item is handed over as an object-URL download whose revoke is
        //    routed to the offscreen document, not to the content script;
        //  - the size/type policy still applies (no settings bypass);
        //  - the FF copy of service-core.js never references the tier.
        const offJs = readFileSync(
            join(repoRoot, 'src-mv3-overlay/offscreen/offscreen.js'), 'utf8');
        const offJsFf = readFileSync(
            join(repoRoot, 'src-mv3-overlay-firefox/offscreen/offscreen.js'), 'utf8');
        const chromeManifest = JSON.parse(readFileSync(
            join(repoRoot, 'src-mv3-overlay/manifest.json'), 'utf8'));
        assert.ok((chromeManifest.permissions || []).includes('offscreen'),
            'offscreen tier: Chrome manifest declares the offscreen permission');
        assert.ok(!(ffManifest.permissions || []).includes('offscreen'),
            'offscreen tier: FF manifest must not request offscreen');
        assert.equal(offJs.replace(/\r\n/g, '\n'), offJsFf.replace(/\r\n/g, '\n'),
            'offscreen tier: helper document identical in both trees');
        assert.ok(offJs.includes('URL.createObjectURL'),
            'offscreen tier: helper creates the object URL');
        // 32 MiB is deliberately NOT MAX_FALLBACK_SIZE (10 MiB): that one caps a
        // heap the mod fills and drains itself, while these bytes go straight to
        // chrome.downloads as a blob. Measured over every saved log: 773 sized
        // rows, max 29.97 MB, none above 32 MiB; the 10 MiB value refused 15.
        assert.ok(/MAX_OFFSCREEN_FETCH = 32 \* 1024 \* 1024/.test(offJs),
            'offscreen tier: helper caps the buffered body at the measured 32 MiB');
        assert.ok(/liveObjectUrls\+\+/.test(offJs) && /idleWithBlobsSince/.test(offJs),
            'offscreen tier: idle close cannot tear down an unrevoked blob');
        assert.ok(/HARD_LIFETIME_MS/.test(offJs),
            'offscreen tier: a document the SW abandoned still closes on its own');
        assert.ok(!/\.blob\(\)/.test(offJs),
            'offscreen tier: helper streams with a running cap, never resp.blob()');
        assert.ok(/Content-Length/.test(offJs) && /tooLarge: true/.test(offJs),
            'offscreen tier: a declared oversize body is refused before it is read');
        assert.ok(offJs.includes('mdOffscreenRevoke'),
            'offscreen tier: helper serves the revoke command');
        const swOff = cutFnFrom(src, 'mdTryOffscreenDownload');
        assert.ok(/mdOffscreenSupported\(\)/.test(swOff),
            'offscreen tier: SW gates on the API check');
        assert.ok(/mdDnrRuleActiveFor\(/.test(swOff),
            'offscreen tier: SW requires a LIVE DNR rule before fetching');
        assert.ok(/task\._offscreenTried\) return false/.test(swOff),
            'offscreen tier: one attempt per task (no retry loop)');
        assert.ok(/const miss = function/.test(swOff),
            'offscreen tier: a failed attempt is recorded in _attempts (survives the advance)');
        assert.ok(swOff.includes("filterMethod: 'OFFSCREEN'"),
            'offscreen tier: rows are marked OFFSCREEN');
        assert.ok(swOff.includes("_objectUrlScope: 'offscreen'"),
            'offscreen tier: revoke routed to the document');
        assert.ok(/isExcludedType\(task\.url, type, excludedExtensions\)/.test(swOff),
            'offscreen tier: size/type policy still applies');
        assert.ok(/chrome\.offscreen/.test(cutFnFrom(src, 'mdOffscreenSupported')),
            'offscreen tier: a missing API degrades to the previous behavior');
        assert.ok(/mdOffscreenRevokeObjectUrl\(task\._objectUrl\)/.test(
            cutFnFrom(src, 'releaseDownloadSlot')),
            'offscreen tier: object URLs of this tier are revoked in the document');
        assert.ok(!/mdOffscreen|OFFSCREEN/.test(ffCoreSrc),
            'offscreen tier: FF service-core.js must not reference the tier');
        assert.ok(/function mdDnrRuleActiveFor\(/.test(dnrSrc),
            'offscreen tier: md-dnr exposes the live-rule lookup');
        assert.ok(/mdDnrActive\[req\.host\] === req\.referer/.test(dnrSrc),
            'offscreen tier: the lookup reflects real install state and matches the task referer');

        // --- 2026-09-12 third-party review round: BT-01 / NF-2 / NF-7 / NF-8 ---
        // BT-01 (NF-1): the PVI.res owner guard must compare the rule ID. Object
        // identity can NEVER match across {loop} rounds — every round arrives as
        // a NEW structured clone (chrome.runtime messaging / the FF JSON relay)
        // — so `=== d.params.rule` was dead code and a dead chain's accumulator
        // poisoned the next paginated album (e-hentai /g/).
        for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
            const cSrc = readFileSync(join(repoRoot, `${tree}/content/content.js`), 'utf8');
            assert.ok(cSrc.includes('if (PVI.res_owner === d.params.rule.id) {'),
                `BT-01: ${tree} must guard the accumulator by the rule ID`);
            assert.ok(cSrc.includes('PVI.res_owner = d.params.rule.id;'),
                `BT-01: ${tree} must store the owner as the rule ID`);
            assert.ok(!cSrc.includes('PVI.res_owner = d.params.rule;'),
                `BT-01: ${tree} must not store the owner as the rule OBJECT (dead comparison)`);
        }

        // --- 2026-09-21 live: the two scan START paths ----------------------------
        // FIX-1: the popup's button did nothing and the console said
        // "Uncaught ReferenceError: sendResponse is not defined" — the host
        // declared `onMessage: function (d)` while its downloadAll branch (inside
        // the mirrored MESSAGES section) passed `sendResponse`/`d.sender`. The
        // branch is mirrored into content-block.js, the signature is NOT, so
        // nothing else keeps the two in step: lock it here.
        // FIX-2: the confirm probe is a round trip and the busy flag was cleared
        // only by its answer — one lost answer locked the start out of the page
        // for good. Executed below on the real method text with a fake clock.
        // FIX-3: `walk=` was stamped after the worker's group analysis, so it
        // carried the analysis wait (this is what made `walk=171.9 s` read as the
        // walk). The stamp must sit at the walk's own end, before the handover.
        for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
            const cSrc = readFileSync(join(repoRoot, `${tree}/content/content.js`), 'utf8');

            assert.ok(/onMessage: function \(d, sender, sendResponse\)/.test(cSrc),
                `FIX-1: ${tree} must declare the listener's own sender/sendResponse`);
            assert.ok(cSrc.includes('if (PVI.mdStartDownloadAll(doc, sendResponse, sender)) return true;'),
                `FIX-1: ${tree} must forward them and hold the channel only while an answer is pending`);
            assert.ok(!cSrc.includes('PVI.mdStartDownloadAll(doc, sendResponse, d.sender)'),
                `FIX-1: ${tree} must not read the sender off the message (d.sender is always undefined)`);

            // cutMethodFn cuts at the `\n` of the method's closing line (CRLF in
            // these trees), so the text it returns stops one line short of the
            // method's own `}`. Every earlier caller was a text assert; this one
            // EXECUTES the text, so the closer is put back.
            const start = cutMethodFn(cSrc, 'mdStartDownloadAll') + '\n        }';
            assert.ok(start.includes('let confirmTimer = setTimeout(function () {'),
                `FIX-2: ${tree} must arm a watchdog for the confirm probe`);
            assert.ok(start.includes('const clearConfirm = function () {'),
                `FIX-2: ${tree} must clear the flag through ONE function`);
            assert.ok(start.includes('pendingRequest.catch(function () { clearConfirm(); })'),
                `FIX-2: ${tree} must clear the flag when the send itself fails`);
            assert.ok(start.indexOf('return false;') > -1
                && start.indexOf('return false;') < start.indexOf('PVI.mdSessionConfirmBusy = true;'),
                `FIX-2: ${tree} must report the refusal synchronously (no async answer)`);

            const walk = cutMethodFn(cSrc, 'processNextInQueue');
            const stampAt = walk.indexOf('tWalkMs = Date.now() - PVI.downloadAllDiag._walkStart');
            const handoverAt = walk.indexOf("cmd: 'resolveAndDownloadGroups'");
            assert.ok(stampAt > -1 && handoverAt > stampAt,
                `FIX-3: ${tree} must stamp tWalkMs at the walk's end, BEFORE the group handover`);
            assert.ok(!/tWalkMs\s*=/.test(cutMethodFn(cSrc, 'handleGroupAnalysisComplete')),
                `FIX-3: ${tree} must not re-stamp tWalkMs after the worker's analysis`);

            // Executed: real method text, stub PVI/Port, fake clock. Every branch
            // must leave the page able to start a scan again.
            const drive = function (opts) {
                const timers = [];
                const pvi = {
                    downloadAllActive: !!opts.active,
                    mdSessionConfirmBusy: false,
                    started: 0,
                    warnShown: false,
                    downloadAll: function () { pvi.started++; },
                    _updateDownloadAllStatus: function () {},
                    mdStopSessionPoll: function () {},
                    mdSessionConfirmShown: false,
                    mdSessionPollNote: '',
                };
                const port = {
                    sent: 0,
                    send: function (msg, cb) {
                        port.sent++;
                        if (opts.mode === 'reject') {
                            // A real rejected Promise settles in a microtask; this
                            // synchronous thenable proves the same wiring (the
                            // `.catch(clearConfirm)` handler) inside the sync lock.
                            return { catch: function (c) { c(); } };
                        }
                        if (opts.mode === 'silent') { port.answer = cb; return Promise.resolve(); }
                        cb(opts.answer);
                        return Promise.resolve();
                    },
                };
                const answers = [];
                const fn = new Function('PVI', 'Port', 'cfg', 'doc', 'setTimeout', 'clearTimeout', 'console',
                    'return (' + '{' + start + '}' + ').mdStartDownloadAll;')(
                    pvi, port, { app: { name: 'test' } }, {},
                    function (f) { timers.push(f); return timers.length; },
                    function (id) { if (id) timers[id - 1] = null; },
                    { warn: function () { pvi.warnShown = true; } }
                );
                return {
                    fn: fn,
                    pvi: pvi,
                    port: port,
                    answers: answers,
                    fireTimers: function () { timers.forEach(function (t) { if (t) t(); }); },
                };
            };

            // (a) a live session: refused on the spot, synchronously
            const a = drive({ active: true });
            assert.strictEqual(a.fn({}, function (r) { a.answers.push(r); }, null), false,
                `FIX-1: ${tree} must answer a refusal synchronously (channel closes at once)`);
            assert.deepStrictEqual(a.answers, [{ status: 'already running' }],
                `FIX-1: ${tree} must never refuse in silence`);
            assert.strictEqual(a.port.sent, 0, `FIX-1: ${tree} must not probe the worker when it already refuses`);

            // (b) the answer never comes: the watchdog must re-arm the start
            const b = drive({ mode: 'silent' });
            assert.strictEqual(b.fn({}, function (r) { b.answers.push(r); }, null), true,
                `FIX-1: ${tree} must keep the channel open while its answer is pending`);
            assert.strictEqual(b.pvi.mdSessionConfirmBusy, true, `FIX-2: ${tree} sets the flag while probing`);
            b.fireTimers();
            assert.strictEqual(b.pvi.mdSessionConfirmBusy, false,
                `FIX-2: ${tree} must clear the flag when the answer never arrives`);
            assert.deepStrictEqual(b.answers, [{ status: 'no-answer' }],
                `FIX-2: ${tree} must tell the caller instead of leaving it waiting`);
            assert.ok(b.pvi.warnShown, `FIX-2: ${tree} must say in the console why the start is armed again`);
            assert.strictEqual(b.fn({}, null, null), true, `FIX-2: ${tree} must accept a start after the watchdog`);

            // (c) the send itself fails (dead extension context): the callback
            // never runs, so only the catch can clear the flag
            const c = drive({ mode: 'reject' });
            assert.strictEqual(c.fn({}, null, null), true, `FIX-1: ${tree} returns true while pending`);
            assert.strictEqual(c.pvi.mdSessionConfirmBusy, false,
                `FIX-2: ${tree} must clear the flag when the send fails`);

            // (d) a real answer clears it and starts the scan exactly once
            const d = drive({ mode: 'answer', answer: { phase: 'idle' } });
            d.fn({}, null, null);
            assert.strictEqual(d.pvi.mdSessionConfirmBusy, false,
                `FIX-2: ${tree} must clear the flag when the answer arrives`);
            assert.strictEqual(d.pvi.started, 1, `FIX-1: ${tree} must start the scan exactly once`);
            // ...and the NEXT start is not blocked by a leftover flag
            assert.strictEqual(d.fn({}, null, null), true,
                `FIX-2: ${tree} must not leave the next start blocked`);
            assert.strictEqual(d.pvi.started, 2, `FIX-1: ${tree} must still accept a later scan`);
            console.log(`md-unit-smoke: scan-start locks hold (${tree})`);
        }
        // The fix lives in the ENGINE part of onMessage, outside the five
        // mirrored marker sections — content-block.js must NOT mirror it.
        assert.ok(!readFileSync(join(repoRoot, 'src-mv3-overlay/mass-download/content-block.js'), 'utf8')
            .includes('res_owner'),
            'BT-01: guard is outside the markers; content-block.js must not mirror it');

        // NF-2: the one-verdict guard must exist in BOTH trees (FF lacked it and
        // the branch runs inside the async downloads.search callback, so two
        // deltas could advance the item twice).
        assert.ok(/_interruptHandled/.test(src), 'NF-2: Chrome keeps the one-verdict guard');
        assert.ok(/_interruptHandled/.test(ffCoreSrc), 'NF-2: FF must carry the same guard');
        assert.ok(/existingTask\._interruptHandled = true;/.test(ffCoreSrc),
            'NF-2: FF must set the guard before advancing the candidate chain');

        // NF-7: an in-flight offscreen fetch must survive the idle close, and a
        // stalled request must be aborted by a watchdog that re-arms on progress
        // (a TOTAL timeout would silently downgrade large media to a derivative).
        assert.ok(/if \(liveObjectUrls > 0 \|\| inFlight > 0\)/.test(offJs),
            'NF-7: idle close must not fire while a fetch is in flight');
        assert.ok(/STALL_TIMEOUT_MS = 60000/.test(offJs) && /controller\.signal/.test(offJs),
            'NF-7: the offscreen request carries an abort signal with a stall watchdog');
        assert.ok((offJs.match(/armStall\(controller\)/g) || []).length >= 2,
            'NF-7: the stall watchdog re-arms on progress (not a total deadline)');

        // NF-8 (Errors.txt): no downloads-API callback may ignore lastError
        // (Chrome logs "Unchecked runtime.lastError"), and removeFile must not be
        // asked for the file of an item that cannot have one — an interrupted
        // item is never 'complete' (Chromium downloads API contract), so the old
        // unconditional call could only produce "Download must be complete".
        for (const [label, text] of [['Chrome core', src], ['FF core', ffCoreSrc]]) {
            assert.ok(!/downloads\.(cancel|erase|removeFile)\([^)]*,\s*\(\)\s*=>\s*\{\s*\}\)/.test(text),
                `NF-8: ${label} must not leave a downloads-API callback ignoring lastError`);
            assert.ok(/chrome\.runtime\.lastError/.test(cutFnFrom(text, 'mdRemoveFileThenErase')),
                `NF-8: ${label} removeFile callback must read lastError`);
        }
        assert.ok(/if \(results\[0\]\.state === 'complete'\) mdRemoveFileThenErase/.test(src),
            'NF-8: removeFile only for a COMPLETE item, erase only otherwise');
        assert.ok(/chrome\.runtime\.lastError/.test(chromeServiceSrc),
            'NF-8: the popup-save cancel/erase pair must consume lastError too');

        // --- 2026-09-12: session-state loss (worker marker + tab detection) ---
        // A mass-download session lives in SW memory ONLY. Live evidence of the
        // failure locked here (log/imagus-mass-download-log-2026-09-11T18-20-54
        // .txt, the user's "Empty log"): the answering worker reported
        // "Session start: -", found=0 and "total shown=0" while the progress tab
        // still displayed 406 found / 100 rows — the worker had been respawned,
        // so every row the user saw stuck at "pending" could never progress.
        // The marker makes that state provable from a single log: a worker whose
        // workerStart is newer than the session start never owned the session.
        const chromeServiceSrc2 = readFileSync(
            join(repoRoot, 'src-mv3-overlay/background/service.js'), 'utf8');
        for (const [label, coreText, svcText] of [
            ['Chrome', src, chromeServiceSrc2],
            ['FF', ffCoreSrc, ffServiceSrc],
        ]) {
            assert.ok(/var workerStartMs = Date\.now\(\);/.test(coreText),
                `session loss: ${label} must stamp this worker's start time`);
            assert.ok(/function mdRecordWorkerStart\(/.test(coreText)
                && /chrome\.storage\.session\.set\(\{ mdWorkerStarts: workerStarts, mdGenerationEnds: workerStartEnds \}\)/.test(coreText),
                `session loss: ${label} must persist the worker start history (and the end reasons, GEN-2) in storage.session`);
            assert.ok(/^mdRecordWorkerStart\(\);$/m.test(coreText),
                `session loss: ${label} must record the start at evaluation time`);
            // Evaluation order: FF runs this file BEFORE background/service.js,
            // which owns `var manifest` — an unguarded manifest.name in code that
            // runs at evaluation time throws inside the promise chain and is
            // swallowed by the .catch, silently losing the start history.
            assert.ok(!/console\.info\(manifest\.name \+ ': mass-download worker/.test(coreText),
                `session loss: ${label} must not read manifest at evaluation time`);
            assert.ok(/function mdWorkerLabel\(/.test(coreText)
                && /typeof manifest !== 'undefined'/.test(coreText),
                `session loss: ${label} must guard the manifest lookup`);
            assert.ok(coreText.indexOf("mdGenerationEnds: workerStartEnds })") <
                coreText.indexOf("console.info(mdWorkerLabel() + ': mass-download worker gen '"),
                `session loss: ${label} must persist before it logs (log failure cannot skip the write)`);
            // The start line must carry how long the PREVIOUS instance lived —
            // that single number is what separates an idle kill (~30 s) from the
            // 5-minute per-operation limit, a crash, or a deliberate reload.
            assert.ok(/const lived = prevStart \? ' \(lived '/.test(coreText),
                `session loss: ${label} must report the previous worker's lifetime`);
            assert.ok(/ended' \+ lived/.test(coreText),
                `session loss: ${label} must print the lifetime on the start line`);
            assert.ok(/has no previous start\b|first start of this browser session/.test(coreText),
                `session loss: ${label} must mark a first-ever start (counter reset = browser restart)`);
            assert.ok(/mass-download session opened by worker gen/.test(
                cutFnFrom(coreText, 'handleOpenDownloadProgress')),
                `session loss: ${label} must log the session start together with its generation`);
            assert.ok(/extension \(re\)loaded — onInstalled reason:/.test(svcText),
                `session loss: ${label} must log extension reloads (reload wipes the session too)`);
            assert.ok(/browser session started — worker start history reset/.test(svcText),
                `session loss: ${label} must log browser starts (they reset the start counter)`);
            assert.ok(/if \(!task \|\| task\._slotReleased\) return;/.test(coreText),
                `session loss: ${label} slot guard intact (marker work must not disturb it)`);
            assert.ok(/worker: workerMarker\(\)/.test(coreText),
                `session loss: ${label} getDownloadStatus must ship the worker marker`);
            assert.ok(/sessionStart: sessionStartTime,/.test(coreText),
                `session loss: ${label} getDownloadStatus must ship the session start`);
            assert.ok(/worker: workerMarker\(\)/.test(svcText),
                `session loss: ${label} getDownloadLog must ship the worker marker`);
            assert.ok(/sessionStart: sessionStartTime/.test(cutFnFrom(coreText, 'handleRegisterProgressTab')),
                `session loss: ${label} registerProgressTab must ship the session start`);
            // Exactly one live mirror: removals awaited before the create, and a
            // registering page takes over from a stale tracked tab. Otherwise the
            // SW keeps pushing to one tab while a second one (visibly empty) sits
            // next to it — live report 2026-09-12.
            assert.ok(/await Promise\.all\(staleIds\.map\(id => chrome\.tabs\.remove\(id\)\.catch\(\(\) => \{\}\)\)\)/.test(coreText),
                `progress tab: ${label} must await the removals before creating a replacement`);
            assert.ok(/if \(tabId != null && downloadProgressTabId != null && downloadProgressTabId !== tabId\)/.test(coreText),
                `progress tab: ${label} a registering page must supersede a stale tracked tab`);
        }
        // Tab side: the classifier is the decision-maker for the banner and for
        // the Save Log marker, so it is extracted and exercised for both trees.
        const tabSources = {};
        for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
            tabSources[tree] = readFileSync(
                join(repoRoot, `${tree}/options/download-progress.js`), 'utf8');
            const tabText = tabSources[tree];
            assert.ok(/setInterval\(workerWatchdog, 5000\)/.test(tabText),
                `session loss: ${tree} must probe the worker on a timer`);
            // FIX-8: the probe must NOT stop once the loss is reported. A session
            // can come back (fresh scan, or a worker that restored its queues from
            // the snapshot) and the page is no longer registered with that worker,
            // so a push could never reach it — the old `if (stateLost) return;`
            // left the page frozen on stale rows forever (live 2026-09-12).
            assert.ok(/if \(!stateLost && Date\.now\(\) - lastPushAt < SILENCE_MS\) return;/.test(cutFnBalanced(tabText, 'workerWatchdog')),
                `session loss: ${tree} probe must keep polling after the loss (the session can be recovered)`);
            assert.ok(/chrome\.runtime\.sendMessage\(\{ cmd: 'registerProgressTab' \}\)/.test(cutFnBalanced(tabText, 'workerWatchdog')),
                `session loss: ${tree} a new/recovered session must make the page re-register (pushes need a registration)`);
            // The probe must not bail out on a background tab — that is exactly
            // the case that matters (the user watches the source page while the
            // session dies). Only the reported state short-circuits it.
            assert.ok(!/document\.visibilityState !== 'visible'\) return;/.test(cutFnBalanced(tabText, 'workerWatchdog')),
                `session loss: ${tree} probe must work from a background tab (no visibility gate)`);
            assert.ok(/clearStateLost\(\);/.test(cutFnBalanced(tabText, 'handleMessage')),
                `session loss: ${tree} a live push must drop the banner again`);
            assert.ok(/clearStateLost\(\);/.test(cutFnBalanced(tabText, 'clearAll')),
                `session loss: ${tree} Clear All must drop the banner with the rows`);
            assert.ok(/stateLost: verdict === 'lost'/.test(tabText),
                `session loss: ${tree} Save Log must carry the lost-state verdict`);
            assert.ok(/classifyWorkerState\(response, Object\.values\(downloadItems\), lastSeenSessionStart\)/.test(tabText),
                `session loss: ${tree} Save Log must classify the rows the page shows`);
            assert.ok(/classifyWorkerState\(resp, Object\.values\(downloadItems\), lastSeenSessionStart\)/.test(tabText),
                `session loss: ${tree} the probe must classify the rows the page shows`);
            assert.ok(/lastPushAt = Date\.now\(\);/.test(cutFnBalanced(tabText, 'handleMessage')),
                `session loss: ${tree} every SW push must reset the silence clock`);
        }
        assert.equal(
            cutFnBalanced(tabSources['src-mv3-overlay-firefox'], 'classifyWorkerState').replace(/\r\n/g, '\n'),
            cutFnBalanced(tabSources['src-mv3-overlay'], 'classifyWorkerState').replace(/\r\n/g, '\n'),
            'session loss: the classifier must be a copy, not a fork (both trees)');
        const tabText = tabSources['src-mv3-overlay'];
        const nonTerminalDecl = /const NON_TERMINAL = \{[^\n]*\};/.exec(tabText);
        assert.ok(nonTerminalDecl, 'session loss: NON_TERMINAL status table declared');
        const clsFactory = new Function([
            nonTerminalDecl[0],
            cutFnBalanced(tabText, 'countNonTerminal'),
            cutFnBalanced(tabText, 'classifyWorkerState'),
            'return { countNonTerminal, classifyWorkerState };',
        ].join('\n'));
        const { countNonTerminal, classifyWorkerState } = clsFactory();
        const pendingRows = [{ status: 'pending' }, { status: 'downloading' }, { status: 'scanning' }];
        const doneRows = [{ status: 'completed' }, { status: 'failed' }, { status: 'skipped' }];
        assert.equal(countNonTerminal(pendingRows), 3);
        assert.equal(countNonTerminal(doneRows), 0);
        assert.equal(countNonTerminal([]), 0);
        assert.equal(countNonTerminal(undefined), 0);
        assert.equal(classifyWorkerState([], [], null), 'ok');
        // The decisive case: rows on screen, worker that never opened a session.
        assert.equal(classifyWorkerState({ items: {}, sessionStart: null }, pendingRows, null), 'lost');
        assert.equal(classifyWorkerState({ items: {}, sessionStart: null }, pendingRows, 123), 'lost');
        // Second proof: the answering worker is younger than the session.
        assert.equal(classifyWorkerState(
            { items: { a: 1 }, sessionStart: 1000, worker: { start: 2000, gen: 2 } }, pendingRows, 1000), 'lost');
        // A live, owned session must never raise the banner.
        assert.equal(classifyWorkerState(
            { items: { a: 1 }, sessionStart: 2000, worker: { start: 1000, gen: 1 } }, pendingRows, 2000), 'ok');
        // A different session start is a new scan, not a loss.
        assert.equal(classifyWorkerState(
            { items: { a: 1 }, sessionStart: 3000, worker: { start: 1000, gen: 1 } }, pendingRows, 2000), 'newsession');
        // Nothing in flight -> never a banner (fresh tab, finished session).
        assert.equal(classifyWorkerState({ items: {}, sessionStart: null }, doneRows, null), 'ok');
        assert.equal(classifyWorkerState({ items: {}, sessionStart: null }, pendingRows.slice(0, 0), null), 'ok');

        // --- 2026-09-12: gradient download watchdog ---
        // rule34 live dump: rows frozen at "Downloading 0% / size -" while the
        // rest of the queue stayed pending, because one dead download holds one
        // of only `maxConcurrentDownloads` slots for the full hard timeout.
        // STALL_MS must therefore be strictly shorter than WATCHDOG_MS, re-arm
        // on every onChanged delta (a slow but live transfer is never cut) and
        // free the slot only after the browser calls (no second verdict).
        for (const [label, coreText] of [['Chrome', src], ['FF', ffCoreSrc]]) {
            const stall = /const STALL_MS = (\d+) \* 1000;/.exec(coreText);
            const hard = /const HARD_MS = (\d+) \* 60 \* 1000;/.exec(coreText);
            assert.ok(stall, `stall watchdog: ${label} must declare STALL_MS`);
            assert.ok(hard, `stall watchdog: ${label} must keep the hard timeout net`);
            assert.ok(/const HARD_TOTAL_MS = \d+ \* 60 \* 1000;/.test(coreText),
                `stall watchdog: ${label} must keep a total ceiling for trickle downloads`);
            assert.ok(Number(stall[1]) * 1000 < Number(hard[1]) * 60 * 1000,
                `stall watchdog: ${label} stall window must be shorter than the hard net`);
            assert.ok(/armStallWatchdog\(task, downloadId\);/.test(coreText),
                `stall watchdog: ${label} the download callback must arm it`);
            assert.ok(/armHardWatchdog\(task, downloadId\);/.test(coreText),
                `stall watchdog: ${label} the download callback must arm the hard net`);
            assert.ok(/task\._downloadId = downloadId;/.test(coreText),
                `stall watchdog: ${label} must set _downloadId before arming (cancel target)`);
            assert.ok(/if \(existingTask\._stallTimer\) armStallWatchdog\(existingTask, delta\.id\);/.test(coreText),
                `stall watchdog: ${label} every onChanged delta must re-arm it`);
            assert.ok(/if \(existingTask\._watchdog\) armHardWatchdog\(existingTask, delta\.id\);/.test(coreText),
                `stall watchdog: ${label} every onChanged delta must re-arm the hard net`);
            // Re-arm must sit BEFORE the async downloads.search: the timer has to
            // be pushed back for every delta, not only for deltas whose search
            // returns a row.
            assert.ok(coreText.indexOf('armStallWatchdog(existingTask, delta.id)') <
                coreText.indexOf('chrome.downloads.search({ id: delta.id }'),
                `stall watchdog: ${label} the re-arm must precede the search callback`);
            const arm = cutFnFrom(coreText, 'armStallWatchdog');
            assert.ok(/clearTimeout\(task\._stallTimer\);/.test(arm),
                `stall watchdog: ${label} arming twice must not leak a timer`);
            assert.ok(/chrome\.downloads\.cancel/.test(arm) && /chrome\.downloads\.erase/.test(arm),
                `stall watchdog: ${label} must cancel + erase the dead download`);
            assert.ok(arm.indexOf('chrome.downloads.cancel') < arm.indexOf('releaseDownloadSlot(task)'),
                `stall watchdog: ${label} must free the slot only after the browser calls`);
            assert.ok(/if \(chrome\.runtime\.lastError\)/.test(arm),
                `stall watchdog: ${label} cancel callback must consume lastError`);
            assert.ok(/clearTimeout\(task\._stallTimer\);/.test(cutFnFrom(coreText, 'releaseDownloadSlot')),
                `stall watchdog: ${label} releaseDownloadSlot must clear the stall timer`);
            const hardArm = cutFnFrom(coreText, 'armHardWatchdog');
            assert.ok(/clearTimeout\(task\._watchdog\);/.test(hardArm),
                `stall watchdog: ${label} hard net arming twice must not leak a timer`);
            assert.ok(/task\._hardStartedAt/.test(hardArm) && /HARD_TOTAL_MS/.test(hardArm),
                `stall watchdog: ${label} hard net must keep the per-attempt total budget`);
            const hardFail = cutFnFrom(coreText, 'mdHardTimeout');
            assert.ok(/chrome\.downloads\.search/.test(hardFail) && /state === 'complete'/.test(hardFail),
                `stall watchdog: ${label} hard net must not fail an already-complete download`);
            assert.ok(/chrome\.downloads\.cancel/.test(hardFail) && /releaseDownloadSlot\(task\)/.test(hardFail),
                `stall watchdog: ${label} hard net must cancel and free the slot`);
            assert.ok(/clearTimeout\(task\._watchdog\);/.test(cutFnFrom(coreText, 'releaseDownloadSlot')),
                `stall watchdog: ${label} releaseDownloadSlot must clear the hard timer`);
        }

        // F-06: Firefox incognito is spanning, so a private session must not be
        // written into the shared storage.session. The in-memory session still
        // works; only recovery for private windows is lost.
        for (const [label, coreText] of [['Chrome', src], ['FF', ffCoreSrc]]) {
            assert.ok(/mdSessionPrivate = tabs\[0\]\.incognito === true/.test(coreText),
                `F-06: ${label} — the session must remember a private initiator`);
            assert.ok(/mdSessionPrivate = sender\.tab\?\.incognito === true/.test(coreText),
                `F-06: ${label} — a content-initiated task must set the private flag`);
            assert.ok(/if \(mdSessionPrivate\) \{ mdDropSessionSnapshot\(\); return; \}/.test(coreText),
                `F-06: ${label} — a private session must not be persisted`);
        }

        // --- 2026-09-12: session snapshot + recovery (FIX-7) ---
        // Live evidence (log/Chrome Pending imagus-mass-download-log-2026-09-12
        // T16-17-02.txt): the answering worker had "Session start: -", gen 2, and
        // "previous gen 1 ended (lived 93s)" — the scan was still in flight (462
        // found on screen, 47 rows pending forever) in a worker that no longer
        // existed. The marker made the loss provable; the snapshot makes it
        // recoverable, which is what these locks protect.
        const SNAP_START = '// --- Session snapshot and recovery (FIX-7, 2026-09-12)';
        const snapBlock = (t) => t
            .slice(t.indexOf(SNAP_START), t.indexOf('function handleGetDownloadStatus', t.indexOf(SNAP_START)))
            .replace(/\r\n/g, '\n')
            // F-01: the only permitted transport delta is the Firefox private port.
            .replace(/\bmdSendToContent\(/g, 'chrome.tabs.sendMessage(');
        assert.ok(src.indexOf(SNAP_START) > 0, 'FIX-7: snapshot block present in the Chrome core');
        assert.equal(snapBlock(ffCoreSrc), snapBlock(src),
            'FIX-7: the snapshot/recovery block must be a copy, not a fork (both trees)');
        assert.ok(/const MD_SNAPSHOT_KEY = 'mdSessionSnapshot';/.test(src),
            'FIX-7: the snapshot key is declared');
        assert.ok(/rows: rows,/.test(cutFnFrom(src, 'mdBuildSnapshot')),
            'FIX-7: the snapshot must carry the row table — without it nothing is restored');
        assert.ok(!/objectUrl:|_blob:|_stallTimer:|_watchdog:/.test(cutFnFrom(src, 'mdSnapshotTask')),
            'FIX-7: no live handle may be persisted (an object URL/blob cannot cross a restart)');
        assert.ok(/volatile: !!\(t\._objectUrl \|\| t\._blob\)/.test(cutFnFrom(src, 'mdSnapshotTask')),
            'FIX-7: a materialized payload must be flagged so the next worker knows it is gone');
        const apply = cutFnFrom(src, 'mdApplySnapshot');
        assert.ok(/sessionStartTime = workerStartMs;/.test(apply),
            'FIX-7: the recovered session must be re-keyed to the recovering worker (else the tab reads it as lost forever)');
        assert.ok(/globalProcessedUrls\.delete\(fileKey\(t\.url\)\)/.test(apply),
            'FIX-7: re-queued URLs must be released from the dedup set (else the filter drops them as duplicates)');
        assert.ok(/activeDownloads \+= adopt\.length;/.test(apply),
            'FIX-7/FIX-9: adopted in-flight downloads must claim their slots before the queue restarts');
        assert.ok(/armStallWatchdog\(item\.task, item\.downloadId\)/.test(apply),
            'FIX-7: an orphaned in-flight download must get a fresh stall watchdog');
        assert.ok(/advanceToNextCandidate\(item\.task, 'interrupted: '/.test(apply),
            'FIX-7: a download interrupted while the worker was dead must continue its candidate chain');
        // RESTORE-WINDOW (2026-10-23): the drop is unchanged for a settled worker, but it
        // now sits behind the restore-pending gate (a flush can run before the 400 ms
        // restore has read the snapshot). The gate-before-drop ordering is locked in the
        // restore-window block below.
        const flushLocked = cutFnFrom(src, 'mdFlushSession');
        assert.ok(/if \(!scanInProgress\) \{/.test(flushLocked) && /mdDropSessionSnapshot\(\);/.test(flushLocked),
            'FIX-7: a finished session must leave no recoverable snapshot');
        for (const [label, coreText, svcText] of [['Chrome', src, chromeServiceSrc2], ['FF', ffCoreSrc, ffServiceSrc]]) {
            assert.ok(/setTimeout\(mdRestoreSession, 400\);/.test(coreText),
                `FIX-7: ${label} must attempt the restore AFTER the onInstalled dispatch (a reload is not a crash)`);
            // Held albums keep a finished scan recoverable: a worker death while
            // the confirm prompt is up must restore the held set.
            assert.ok(/if \(!snap\.scanInProgress(?: && !snap\.heldPending)?\) \{[\s\S]{0,120}if \(!scanInProgress\) mdDropSessionSnapshot\(\);[\s\S]{0,60}return;/.test(coreText),
                `FIX-7: ${label} must refuse a finished session's snapshot (and only drop it when no live session owns the key)`);
            // A throw inside the apply must land in a DEFINED state, never in a
            // half-restored session (rows pending with no queue behind them is
            // exactly the freeze FIX-7 removes), and the slot counter must not be
            // zeroed (adoption callbacks may still release slots — N-19).
            assert.ok(/catch \(e\) \{\s*\n\s*mdAbortRecovery\(e\);/.test(coreText),
                `FIX-7: ${label} a failed apply must abort the recovery instead of leaving a half-session`);
            const abort = cutFnFrom(coreText, 'mdAbortRecovery');
            assert.ok(/scanInProgress = false;/.test(abort) && /mdDropSessionSnapshot\(\);/.test(abort),
                `FIX-7: ${label} abort must close the session and drop the snapshot`);
            assert.ok(!/activeDownloads\s*=\s*0/.test(abort),
                `FIX-7: ${label} abort must NOT zero activeDownloads (negative counter breaks the cap)`);
            assert.ok(/status === 'pending' \|\| e\.status === 'scanning' \|\| e\.status === 'downloading'/.test(abort),
                `FIX-7: ${label} abort must surface non-terminal rows as failures (no invisible pending rows)`);
            // Race: the storage read is async — a scan started by this worker while
            // it was in flight already owns the state and must never be stomped.
            // STOP-1 (2026-10-08) put a second apply on the same path (the stop
            // branch), so the invariant is stated where it lives: the ownership
            // guard must come BEFORE the first apply, and the apply must sit in its
            // immediate continuation — not somewhere else in the function.
            const restoreFn = cutFnFrom(coreText, 'mdRestoreSession');
            const guardAt = restoreFn.indexOf('if (scanInProgress) return;');
            const applyAt = restoreFn.indexOf('mdApplySnapshot(snap);');
            assert.ok(guardAt >= 0 && applyAt > guardAt && (applyAt - guardAt) < 1400,
                `FIX-7: ${label} must never restore on top of a session started during the read`);
            assert.ok(/if \(!\(Number\(snap\.workerStart\) < workerStartMs\)\) return;/.test(coreText),
                `FIX-7: ${label} must refuse its own/newer snapshot (no self-restore, no double restore)`);
            assert.ok(/chrome\.runtime\.onSuspend\.addListener/.test(coreText),
                `FIX-7: ${label} must log a proactive suspension (the only non-guess diagnosis of an idle kill)`);
            // GEN-2 (2026-09-14) inserted one statement ahead of the flush (the end
            // reason, which must be written before the async flush or a torn-down
            // worker loses it). The invariant is not "flush is first" but "the flush
            // still runs inside the suspension callback, with no await in front".
            const suspendAt = coreText.indexOf('chrome.runtime.onSuspend.addListener');
            const flushAt = coreText.indexOf('mdFlushSession();', suspendAt);
            assert.ok(suspendAt >= 0 && flushAt > suspendAt,
                `FIX-7: ${label} must flush the snapshot while the suspension callback still runs`);
            assert.ok(!/await/.test(coreText.slice(suspendAt, flushAt)),
                `FIX-7: ${label} must not await before the flush (the worker is being torn down)`);
            assert.ok(/onInstalled\.addListener\(function \(e\) \{[\s\S]{0,700}mdDropSessionSnapshot\(\);/.test(svcText),
                `FIX-7: ${label} onInstalled must drop the snapshot (a reload discards the session)`);
            assert.ok(/recovered: mdRecoveredInfo/.test(coreText),
                `FIX-7: ${label} the worker marker must ship the recovery record`);
            assert.ok(/mdSchedulePersist\(\);/.test(cutFnFrom(coreText, 'updateDownloadProgress')),
                `FIX-7: ${label} row transitions must schedule a snapshot (the download phase is the long tail)`);
            assert.ok(/mdFlushSession\(\);/.test(cutFnFrom(coreText, 'checkAllQueuesEmpty')),
                `FIX-7: ${label} a drained session must drop the snapshot`);
            assert.ok(/mdDropSessionSnapshot\(\);/.test(cutFnFrom(coreText, 'handleStopScanning')),
                `FIX-7: ${label} an explicit stop discards the recoverable session`);
            // --- D-9 (2026-09-12): "queue empty, page gone" — asked, not guessed ---
            // An open session whose page never reports `done` was indistinguishable
            // from a working scan: pending rows, live worker, keep-alive alarm every
            // 30 s. The first version inferred it from a timer; nobody can justify
            // that threshold (hidden tabs legitimately throttle), so it was replaced
            // by ASKING Chrome whether the page still exists.
            assert.ok(/mdProbeInitiatorTab\(\);/.test(coreText.slice(coreText.indexOf('chrome.alarms.onAlarm.addListener'))),
                `D-9: ${label} the keep-alive alarm must probe the page (the only periodic tick while a session is open)`);
            const probe = cutFnFrom(coreText, 'mdProbeInitiatorTab');
            assert.ok(/if \(!scanInProgress \|\| contentScanDone \|\| !mdNoWorkInFlight\(\)\) return;/.test(probe),
                `D-9: ${label} the probe must act only on an open scan with nothing in flight and no \`done\` yet`);
            assert.ok(/if \(downloadInitiatorTabId == null\) \{ mdConcludeAbandonedScan\(\); return; \}/.test(probe),
                `D-9: ${label} no initiator at all means nothing can ever report — conclude it`);
            assert.ok(/chrome\.tabs\.get\(downloadInitiatorTabId\)/.test(probe),
                `D-9: ${label} the decision must come from Chrome (does the tab exist), not from a timer`);
            const conclude = cutFnFrom(coreText, 'mdConcludeAbandonedScan');
            assert.ok(/contentScanDone = true;/.test(conclude),
                `D-9: ${label} a gone page must conclude the scan so the session can end`);
            assert.ok(/completionNotified = true;/.test(conclude) && !/updateDownloadProgress\(/.test(conclude),
                `D-9: ${label} a gone page must not fail rows nor claim completion over stranded ones`);
            assert.ok(/setTimeout\(checkAllQueuesEmpty, 100\)/.test(conclude),
                `D-9: ${label} the conclusion must hand over to the normal drain path`);
            assert.ok(/mdConcludeAbandonedScan\(\); \}\);/.test(coreText),
                `D-9: ${label} the failed-message path must share the same conclusion`);
            // Regression lock for the rejected design: no silence timer, no liveness
            // bookkeeping in handleMessage, no log field — asking is the whole fix.
            assert.ok(!/MD_CONTENT_SILENCE_MIN_MS|mdContentSeenAt|mdPageSilentMs|mdNoteContentSeen|MD_PAGE_MSG_CMDS/.test(coreText + svcText),
                `D-9: ${label} must stay threshold-free (no inferred silence window anywhere)`);
            // The page is the only source of the closing `done` status. A failed
            // message to it used to null the initiator id unconditionally — which
            // both killed every later retry and left the session open forever
            // waiting for a page that was alive all along.
            assert.ok(!/processedCount: foundUrls \}\)\.catch\(\(\) => \{ downloadInitiatorTabId = null; \}\)/.test(coreText),
                `D-9: ${label} a failed group notification must not blind-null the initiator tab`);
            assert.ok(/\.catch\(\(\) => \{ mdCheckInitiatorGone\(\); \}\)/.test(coreText),
                `D-9: ${label} a failed group notification must ask whether the tab is really gone`);
            const gone = cutFnFrom(coreText, 'mdCheckInitiatorGone');
            assert.ok(/chrome\.tabs\.get\(tabId\)/.test(gone),
                `D-9: ${label} the check must ask Chrome whether the tab still exists`);
            assert.ok(/keeping the session and its retries/.test(gone),
                `D-9: ${label} an existing tab must keep its id and its retries`);
            assert.ok(/\.catch\(function \(\) \{ mdConcludeAbandonedScan\(\); \}\)/.test(gone),
                `D-9: ${label} the message path and the alarm path must share ONE conclusion function`);
        }
        for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
            assert.ok(/Recovered: session resumed after a background restart/.test(tabSources[tree]),
                `FIX-7: ${tree} Save Log must name a recovered session (never as a lost one)`);
        }

        // --- 2026-09-12: the offscreen tier can no longer hold a slot hostage (FIX-9) ---
        // chrome.runtime.sendMessage settles only when the document ANSWERS; a
        // document torn down mid-fetch left mdTryOffscreenDownload pending
        // forever while it held one of maxConcurrentDownloads slots. Three such
        // hangs = the cap pinned and every remaining row 'pending' with no error.
        assert.ok(/function mdOffscreenFetchBounded\(/.test(src), 'FIX-9: the offscreen wait must be bounded');
        assert.ok(!/await mdOffscreenSend\(\{ cmd: 'mdOffscreenFetch'/.test(src),
            'FIX-9: the tier must never await an unbounded answer while holding a download slot');
        assert.ok(/mdOffscreenFetchBounded\(\{ cmd: 'mdOffscreenFetch'/.test(cutFnFrom(src, 'mdTryOffscreenDownload')),
            'FIX-9: mdTryOffscreenDownload must use the bounded wait');
        assert.ok(/mdOffscreenRevokeObjectUrl\(late\.objectUrl\)/.test(cutFnFrom(src, 'mdOffscreenFetchBounded')),
            'FIX-9: a late answer must not leak its object URL');
        assert.ok(!/mdOffscreenFetchBounded/.test(ffCoreSrc),
            'FIX-9: FF has no offscreen tier — the helper must not be mirrored there');
    }
}

// ===========================================================================
// 2026-09-12 batch — D-1, D-5, D-6, D-7, D-8 (decisions taken after
// REVIEW_BT_AND_V) plus the D-10 REVERT. These are the DURABLE locks; the interactive/behavioural
// verification of the same fixes (real functions cut out and executed against
// fake storage and DOM) lives in .unlazy/review-verify-2026-09-12/ and is not
// part of the repo. Every lock below states WHY it exists, because a future
// "cleanup" that removes one of these mechanics is exactly what they guard.
// ===========================================================================
{
    const batchTrees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    // N-20: line endings are not uniform across the repo — normalize before
    // matching multi-line text so a CRLF file cannot make a lock "fail".
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');

    // --- D-8: the firefox branch of verify-security.mjs ---------------------
    // It asserted the CHROME wiring (importScripts) against the FF tree, which
    // made it red on every single run since the overlay port — a permanently
    // red gate that verified nothing. NOTE: scripts/ is a LOCAL, untracked
    // tool directory, so the lock only runs where the file exists (it must not
    // turn the whole smoke run into an ENOENT on a fresh clone).
    const secPath = join(repoRoot, 'scripts/verify-security.mjs');
    if (existsSync(secPath)) {
        const sec = readFileSync(secPath, 'utf8');
        assert.ok(!/assert\(ffSvc\.includes\('mass-download\/service-core\.js'\)/.test(sec),
            'D-8: the firefox branch must stop asserting the chrome importScripts string');
        assert.ok(/!ffSvc\.includes\('importScripts\('/.test(sec),
            'D-8: firefox must be asserted to NOT call importScripts (event page has none)');
        assert.ok(/ffIdx\('mass-download\/service-init\.js'\) < ffIdx\('mass-download\/service-core\.js'\)/.test(sec),
            'D-8: the firefox module ORDER must be asserted, not just presence');
    } else {
        console.log('md-unit-smoke: D-8 lock skipped (scripts/verify-security.mjs is a local, untracked tool)');
    }

    // --- D-5: the lastError noise wrapper -----------------------------------
    for (const tree of batchTrees) {
        const app = readNorm(tree, 'common/app.js');
        assert.ok(/const handler = callback \|\| Port\.listener;/.test(app),
            `D-5: ${tree} — the response callback must still be resolved at call time`);
        assert.ok(/chrome\.runtime\.sendMessage\(message, function \(response\) \{/.test(app),
            `D-5: ${tree} — send must wrap the response callback`);
        // 2026-09-14: the wrapper still READS lastError inside the callback (that
        // read is what silences the false "message port closed" reports) and now
        // also classifies it (D-5b). The old lock asserted the exact spelling
        // `void chrome.runtime.lastError;`, which tied the invariant to one line
        // of code instead of to the behaviour; this one asserts the behaviour.
        assert.ok(/mdClassifySendError\(chrome\.runtime\.lastError && chrome\.runtime\.lastError\.message\)/.test(app),
            `D-5: ${tree} — lastError must be read INSIDE the callback (that read silences the false "message port closed" reports) and classified`);
        assert.ok(/return handler\(response\);/.test(app),
            `D-5: ${tree} — the response must be forwarded unchanged`);
        // The wrapper must not be "simplified" into dropping the callback:
        // upstream answers `resolve` through sendResponse (context.postMessage),
        // so that callback IS the resolve channel.
        const svcFile = readNorm(tree, 'background/service.js');
        assert.ok(/postMessage: sendResponse/.test(svcFile),
            `D-5: ${tree} — resolve answers arrive via sendResponse; the listener callback must stay wired`);
    }

    // --- D-5b: what counts as a LOST message (executed, not regex-matched) ---
    // These counters are the instrument that decides whether the next live run
    // sends us after the message channel or after the page's walk (live
    // 2026-09-13 21:09: the page found ~180 items, the worker took over 8). A
    // wrong classifier makes that decision wrong, so the function is EXECUTED
    // on real source text rather than pattern-matched.
    for (const tree of batchTrees) {
        const app = readNorm(tree, 'common/app.js');
        const classify = new Function(`${cutFnFrom(app, 'mdClassifySendError')}\nreturn mdClassifySendError;`)();
        assert.ok(classify(undefined) === 'ok' && classify('') === 'ok' && classify(null) === 'ok',
            `D-5b: ${tree} — no lastError means no failure`);
        assert.ok(classify('Could not establish connection. Receiving end does not exist.') === 'no-receiver',
            `D-5b: ${tree} — "Receiving end does not exist" is the message that was NOT delivered`);
        assert.ok(classify('Extension context invalidated.') === 'context-gone',
            `D-5b: ${tree} — an invalidated extension context is also a message that went nowhere`);
        assert.ok(classify('The message port closed before a response was received.') === 'no-answer',
            `D-5b: ${tree} — a closed port is the NORMAL shape of every fire-and-forget command; counting it as a loss would report 100% loss on a healthy run`);
        assert.ok(/Port\.stats\.sent\+\+/.test(app) && /Port\.stats\.failed\+\+/.test(app),
            `D-5b: ${tree} — both counters must actually be incremented (a sent count with no loss count is decoration)`);
        const coreDiag = readNorm(tree, 'mass-download/service-core.js');
        assert.ok(/failed: Math\.min\(failed, sent\)/.test(coreDiag),
            `D-5b: ${tree} — a page cannot have lost more messages than it sent; clamp instead of logging an impossible number`);
        assert.ok(/raw\.lastError\.slice\(0, 40\)/.test(coreDiag),
            `D-5b: ${tree} — lastError is a page-controlled string and must be truncated before it reaches the log`);
        assert.ok(/d\.sendStats = Port\.snapshot\(\);/.test(readNorm(tree, 'content/content.js')),
            `D-5b: ${tree} — the page's counters must ride with the scan diagnostics, or the log keeps its blind spot`);
        assert.ok(/mdRecordSendStats\(msg\.sendStats\)/.test(readNorm(tree, 'mass-download/service-core.js')),
            `D-5b: ${tree} — the status messages must carry the counters too, so the newest numbers survive a lost final message`);
    }

    // --- D-5c: the user-script listener must be registered SYNCHRONOUSLY -----
    // A user script's message reaches the worker ONLY through
    // onUserScriptMessage (the userScripts docs: "they don't use onMessage").
    // Registering it at the end of the async registerContentScripts() put it
    // behind an awaited chrome.storage.local.get — i.e. the worker was deaf to
    // its own page for the whole boot window, silently. Live 2026-09-13 21:09:
    // the page found ~180 items while the worker took over 8.
    for (const tree of batchTrees) {
        const svcSrc = readNorm(tree, 'background/service.js');
        const regs = svcSrc.match(/onUserScriptMessage\?\.addListener/g) || [];
        assert.ok(regs.length === 1,
            `D-5c: ${tree} — exactly one onUserScriptMessage registration (two would deliver every message twice, zero would make the worker deaf)`);
        assert.ok(/^chrome\.runtime\.onUserScriptMessage\?\.addListener\(onMessage\);$/m.test(svcSrc),
            `D-5c: ${tree} — it must be a top-level registration next to onMessage, not a nested one`);
        assert.ok(!/await chrome\.runtime\.onUserScriptMessage/.test(svcSrc),
            `D-5c: ${tree} — the late (awaited) registration must not come back: it is the boot-window deafness`);
    }

    // --- D-6: credentialed filter requests ----------------------------------
    for (const tree of batchTrees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        assert.ok(/let response = await fetch\(task\.url, \{\n\s+method: 'HEAD',\n\s+credentials: 'include',/.test(core),
            `D-6: ${tree} — the HEAD validation must send cookies`);
        assert.ok(/response = await fetch\(task\.url, \{\n\s+credentials: 'include',/.test(core),
            `D-6: ${tree} — the GET fallback must send cookies`);
        assert.ok(/const response = await fetch\(absUrl, \{\n\s+credentials: 'include',/.test(core),
            `D-6: ${tree} — group-candidate validation must send cookies too`);
    }

    // --- D-7: the breaker is PER HOST --------------------------------------
    for (const tree of batchTrees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        assert.ok(!/urlValidationStats/.test(core),
            `D-7: ${tree} — the global breaker object must be gone (it had no reader left)`);
        // Whole-line comments are stripped: the removal is DOCUMENTED in place,
        // and the lock is about the declaration, not about the note.
        const initCode = readNorm(tree, 'mass-download/service-init.js').replace(/^\s*\/\/.*$/gm, '');
        assert.ok(!/urlValidationStats/.test(initCode),
            `D-7: ${tree} — service-init must not declare it either`);
        const findBest = cutFnFrom(core, 'findBestUrlWithValidation');
        assert.ok(/const breakerHost = mdBreakerHost\(\(candidates\[0\] \|\| \{\}\)\.url\);/.test(findBest),
            `D-7: ${tree} — the breaker probe must be scoped to the candidate host`);
        assert.ok(/if \(mdBreakerIsOpen\(breakerHost\)\)/.test(findBest),
            `D-7: ${tree} — the short-circuit must ask about that host only`);
        assert.ok(/mdBreakerRecordFailure\(breakerHost\);/.test(findBest),
            `D-7: ${tree} — failures must be charged to that host`);
        assert.ok(/mdBreakerRecordSuccess\(breakerHost\);/.test(findBest),
            `D-7: ${tree} — a validated group must clear that host's streak`);
        // Regression lock: the probe is a READ. Clearing the streak on every
        // probe capped a host at ONE accumulated failure, so the breaker could
        // never trip (caught by the executable harness before commit).
        const probe = cutFnFrom(core, 'mdBreakerIsOpen');
        assert.ok(/if \(!st \|\| !st\.openUntil\) return false;/.test(probe),
            `D-7: ${tree} — probing a host without an open cooldown must return immediately`);
        assert.ok(/if \(Date\.now\(\) < st\.openUntil\) return true;\n\s+st\.openUntil = 0;/.test(probe),
            `D-7: ${tree} — the streak may be wiped only when a cooldown has been served`);
        assert.ok(/MD_BREAKER_MAX_HOSTS/.test(core) && /if \(breakerByHost\.size > MD_BREAKER_MAX_HOSTS\) mdBreakerPrune\(\);/.test(core),
            `D-7: ${tree} — page-controlled host names must not grow the breaker map without bound`);
        assert.ok(/mdBreakerReset\(\);/.test(cutFnFrom(core, 'resetMassDownloadSession')),
            `D-7: ${tree} — a new session must reset the breaker (Audit N-12 intent)`);
        const clearAllFn = cutFnFrom(core, 'handleClearAll');
        assert.ok(!/resetMassDownloadSession\(\)/.test(clearAllFn)
            && !/handleStopScanning\(\)/.test(clearAllFn),
            `CLEAR-SCOPE: ${tree} — Clear All must not stop or reset the session (Pause/Cancel own work)`);
    }

    // --- D-10: REVERTED 2026-09-12 (after the owner's review) ---------------
    // "Do not download what this browser session already downloaded" is GONE, by
    // decision. Its benefit (no "name (1).jpg" on a re-scan) was inferred from
    // reading the code and never reported as a symptom, while its cost was a real
    // denial of a legitimate wish — files deleted, moved, or simply wanted again.
    // The tell that the fix was wrong: it needed a SECOND fix (deletion
    // detection + Retry on every terminal row) just to undo its own harm.
    // These locks keep it out: the per-scan dedup stays per-scan, and no
    // session-spanning downloaded-keys memory may return unnoticed.
    for (const tree of batchTrees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const code = core.replace(/^\s*\/\/.*$/gm, '');
        for (const gone of ['mdSessionDownloads', 'sessionDownloadedKeys', 'mdRememberDownloaded',
                            'mdClearSessionDownloads', 'mdDedupSkipReason', 'MD_SKIP_ALREADY_DOWNLOADED']) {
            assert.ok(!code.includes(gone),
                `D-10 REVERTED: ${tree} must not carry the ${gone} machinery (see Docs/FIX_PLAN_REVIEW_2026-09-12.md)`);
        }
        // The dedup branch must stay pure per-scan: no second set in it, and the
        // explicit Retry remains the only sanctioned re-download path.
        const dedupBranch = cutFnFrom(core, 'processFilterQueue');
        assert.ok(/Explicit retries bypass the set/.test(dedupBranch),
            `D-10 REVERTED: ${tree} — an explicit retry stays the single sanctioned re-download path`);
    }


    // --- D-1: the e-hentai pagination guard ---------------------------------
    for (const tree of batchTrees) {
        const svcFile = readNorm(tree, 'background/service.js');
        assert.ok(/MD_SIEVE_RES_MARK = '\/\* D-1 hardened \*\/'/.test(svcFile),
            `D-1: ${tree} — the hardening marker must exist (it makes the patch idempotent)`);
        assert.ok(/'E-Hentai\|Exhentai-x-q-p': \[/.test(svcFile),
            `D-1: ${tree} — the patch table must target the e-hentai gallery rule`);
        const cs = cutFnFrom(svcFile, 'cacheSieve');
        assert.ok(/rule\.res = hardenSieveRes\(ruleName, rule\.res\);/.test(cs),
            `D-1: ${tree} — the guard must be applied where the body is cached — that text is what req_res hands to the page`);
        const hs = cutFnFrom(svcFile, 'hardenSieveRes');
        assert.ok(/indexOf\(MD_SIEVE_RES_MARK\) !== -1/.test(hs),
            `D-1: ${tree} — applying it twice must be a no-op`);
        assert.ok(/console\.warn\(/.test(hs) && /return res;/.test(hs),
            `D-1: ${tree} — if upstream reformats the rule it must warn and return the ORIGINAL text, never ship a half-patch`);
        const sieve = JSON.parse(readNorm(tree, 'data/sieve.json'));
        assert.ok(!/D-1 hardened/.test(sieve['E-Hentai|Exhentai-x-q-p'].res),
            `D-1: ${tree} — the STORED rule stays upstream text: hardening at cache time cannot conflict with a weekly sieve update`);
    }

    // --- ArtUntamed: every album page, not just the first -------------------
    // The live rule ("ArtUntamed") returns the album branch's first page (50
    // data-src) and has no {loop}; its own note says it shows only 50. The fix
    // is applied to the cached body, not to data/sieve.json, because the weekly
    // sieve update overwrites that file.
    let artPatch = null;
    for (const tree of batchTrees) {
        const svcFile = readNorm(tree, 'background/service.js');
        const hs = cutFnFrom(svcFile, 'hardenSieveRes');
        assert.ok(/\/\^ArtUntamed\\b\//.test(hs),
            `ArtUntamed: ${tree} - the pagination patch must be wired into hardenSieveRes`);
        const fp = cutFnFrom(svcFile, 'hardenArtUntamedPagination');
        assert.ok(/MD_ART_PAG_MARK = '\/\* AU-1 paginated \*\/'/.test(svcFile),
            `ArtUntamed: ${tree} — the marker must exist (it makes the patch idempotent)`);
        assert.ok(/indexOf\(MD_ART_PAG_MARK\) !== -1/.test(fp),
            `ArtUntamed: ${tree} — applying it twice must be a no-op`);
        assert.ok(/let res = this\.res \|\| \[\];/.test(fp),
            `ArtUntamed: ${tree} — the rule must accumulate the pages it already fetched`);
        assert.ok(/console\.warn\(/.test(fp) && /return res;/.test(fp),
            `ArtUntamed: ${tree} — if upstream reformats the rule it must warn and return the ORIGINAL text`);
        assert.ok(/pageNav-jump--next/.test(fp),
            `ArtUntamed: ${tree} — continuation must use the pageNav Next link`);
        assert.ok(/pageNav-page--current/.test(fp) && /Math\.max/.test(fp),
            `ArtUntamed: ${tree} - the loop must stop at the pageNav's own last page`);
        assert.ok(/class="\[\^"\]\*pageNav-page--current/.test(fp),
            `ArtUntamed: ${tree} - the current page is not the first class (pageNav-page pageNav-page--current)`);
        assert.ok(/curN > \(this\.__auPage \|\| 0\)/.test(fp),
            `ArtUntamed: ${tree} - the loop must require forward page progress (no repeated page can spin)`);
        assert.ok(!/res\.length\s*</.test(fp),
            `ArtUntamed: ${tree} - no invented item cap; the site's last page is the limit`);
        const patchFn = new Function('manifest', `${fp}
const MD_ART_PAG_MARK = '/* AU-1 paginated */';
return hardenArtUntamedPagination;`)({ name: 'smoke' });
        const liveRule = String.raw`:
const getVid = v => 1
if($[1]==='albums')return [...$._.matchAll(/data-src="([^"]+)/g)].map(i=>[i[1].endsWith('/full') ? i[1] : getVid(i[1])])`;
        const livePatched = patchFn(liveRule);
        assert.ok(livePatched !== liveRule
            && /this\.res \|\| \[\]/.test(livePatched)
            && /loop: next\[1\]/.test(livePatched)
            && !/res\.length\s*</.test(livePatched),
            `ArtUntamed: ${tree} — the LIVE sieve shape must be patched: it returns the first page and stops`);
        assert.equal(patchFn(livePatched), livePatched,
            `ArtUntamed: ${tree} — the live shape must be patched once`);
        if (artPatch === null) artPatch = fp;
        else assert.equal(fp, artPatch,
            `ArtUntamed: ${tree} — the guard must be byte-identical in both trees`);
        const sieve = JSON.parse(readNorm(tree, 'data/sieve.json'));
        assert.ok(!/pageNav-jump--next|this\.res/.test(sieve['ArtUntamed-g-x'].res),
            `ArtUntamed: ${tree} — the STORED rule stays upstream text: a sieve update must not silently undo the fix`);
    }

    // --- P1: the progress tab must not decode every downloaded image ---------
    // Full-size <img> previews in the rolling table were the memory driver:
    // the table is capped at 100 rows, but over a 7k run every URL passes
    // through it. Icons by default, one modal image on demand, and a throttled
    // render keep the tab bounded.
    for (const tree of batchTrees) {
        const tabJs = readNorm(tree, 'options/download-progress.js');
        const tabHtml = readNorm(tree, 'options/download-progress.html');
        const thumb = cutFnBalanced(tabJs, 'getThumbnail');
        assert.ok(!/<img/.test(thumb) && /MD_TYPE_ICON/.test(thumb),
            `P1: ${tree} — the table thumbnail must be an icon, not a full-size <img> preview`);
        const open = cutFnBalanced(tabJs, 'openPreview');
        assert.ok(/previewImg\.src = item\.url/.test(open),
            `P1: ${tree} — the one preview image must load on demand`);
        const close = cutFnBalanced(tabJs, 'closePreview');
        assert.ok(/previewImg\.removeAttribute\('src'\)/.test(close),
            `P1: ${tree} — closing the preview must release the decoded bitmap`);
        assert.ok(/id="previewModal"/.test(tabHtml) && /id="previewImg"/.test(tabHtml),
            `P1: ${tree} — the modal markup must exist`);
        const wd = cutFnBalanced(tabJs, 'workerWatchdog');
        assert.ok(/getDownloadStatus', compact: true/.test(wd),
            `P1: ${tree} — the 5s liveness probe must not request the full row snapshot`);
        assert.ok(/MD_RENDER_MS/.test(tabJs) && /function scheduleDisplay/.test(tabJs),
            `P1: ${tree} — the table render must be coalesced`);
        assert.ok(/updateDownloadItem\(request\);\s*\n\s*scheduleDisplay\(\)/.test(tabJs),
            `P1: ${tree} — per-item updates must go through scheduleDisplay, not updateDisplay`);

        const core = readNorm(tree, 'mass-download/service-core.js');
        const ser = new Function('classifyUrlQuality', 'mdIsRestoredTask',
            `${cutFnFrom(core, 'serializeProgressEntry')}\nreturn serializeProgressEntry;`)(() => null, () => false);
        const full = ser({ url: 'u', status: 'completed', task: { elementInfo: { a: 1 }, _attempts: [{ url: 'a' }] } }, false);
        const small = ser({ url: 'u', status: 'completed', task: { elementInfo: { a: 1 }, _attempts: [{ url: 'a' }] } }, true);
        assert.ok(full.elementInfo && full.attempts && !('elementInfo' in small) && !('attempts' in small),
            `P1: ${tree} — the progress snapshot must omit elementInfo/attempts; the Saved Log keeps them`);
        assert.ok(/items: serializeAllProgress\(true\)/.test(core),
            `P1: ${tree} — progress-tab snapshots must use the compact serialization`);
        const svc = readNorm(tree, 'background/service.js');
        assert.ok(/const items = serializeAllProgress\(\);/.test(svc),
            `P1: ${tree} — the Saved Log must still receive the full telemetry`);
    }

    // --- P2: pause/resume and pause-first Cancel -----------------------------
    for (const tree of batchTrees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const svc = readNorm(tree, 'background/service.js');
        const content = readNorm(tree, 'content/content.js');
        const tab = readNorm(tree, 'options/download-progress.js');
        const tabHtml = readNorm(tree, 'options/download-progress.html');

        assert.ok(/var mdPaused = false;/.test(core),
            `P2: ${tree} — the paused flag must exist`);
        assert.ok(/if \(mdPaused\) return;/.test(cutFnFrom(core, 'processFilterQueue')),
            `P2: ${tree} — a paused worker must not start new filters`);
        assert.ok(/while \(!mdPaused && activeFilters < maxConcurrentFilters && filterQueue\.length > 0\)/.test(cutFnFrom(core, 'processFilterQueue')),
            `P2: ${tree} — an in-flight filter must not keep draining the queue after Pause`);
        assert.ok(/if \(mdPaused\) return;/.test(cutFnFrom(core, 'processDownloadQueue')),
            `P2: ${tree} — a paused worker must not start new downloads`);
        const setPaused = cutFnFrom(core, 'handleSetPaused');
        assert.ok(/mdPaused = paused;/.test(setPaused) && /pauseScanning/.test(setPaused) && /if \(!paused\)/.test(setPaused),
            `P2: ${tree} — pausing must stop the page walk and resuming must restart the queues`);
        // PAUSE-TRANSPORT: the resume must restart the worker queues even when
        // the page message cannot be delivered. Both trees now share
        // mdSendToContent (tabs.sendMessage normally, private port fallback).
        const transportAt = setPaused.indexOf("cmd: 'pauseScanning'");
        const resumeAt = setPaused.indexOf('if (!paused)');
        assert.ok(resumeAt >= 0 && transportAt > resumeAt,
            `P2: ${tree} — the queue restart must come BEFORE the page transport (a failed send must not park the queue)`);
        assert.ok(/mdSendToContent\(downloadInitiatorTabId, \{ cmd: 'pauseScanning'/.test(setPaused)
            && /function mdSendToContent\(/.test(svc),
            `P2: ${tree} — the shared transport must carry the pause message`);
        assert.ok(/paused: mdPaused/.test(cutFnFrom(core, 'handleGetDownloadStatus')),
            `P2: ${tree} — the status answer must carry the paused state`);
        assert.ok(/paused: mdPaused/.test(cutFnFrom(core, 'mdBuildSnapshot')),
            `P2: ${tree} — the session snapshot must preserve paused across a worker restart`);
        assert.ok(/mdPaused = snap\.paused === true;/.test(core),
            `P2: ${tree} — a restored session must come back paused, not resume itself`);
        assert.ok(/case 'setPaused':/.test(svc),
            `P2: ${tree} — the message switch must accept setPaused`);
        assert.ok(/mdPaused = false;/.test(cutFnFrom(core, 'handleStopScanning')),
            `P2: ${tree} — Cancel must clear the paused flag`);

        assert.ok(/processNextInQueue: function \(\) \{\s*if \(PVI\.mdPaused\) return;/.test(content),
            `P2: ${tree} — the page walk must stop on pause`);
        assert.ok(/d\.cmd === 'pauseScanning'/.test(content) && /PVI\.mdPaused = !!d\.paused/.test(content),
            `P2: ${tree} — the worker's pause message must reach the page`);
        const cancelFn = content.slice(content.indexOf('mdConfirmCancel: function'), content.indexOf('mdRenderSessionStatus: function'));
        assert.ok(/Port\.send\(\{ cmd: 'setPaused', paused: true \}\)/.test(cancelFn)
            && cancelFn.indexOf("cmd: 'setPaused'") < cancelFn.indexOf("cmd: 'stopScanning'"),
            `P2: ${tree} — Cancel must pause FIRST, then ask before stopping`);
        assert.ok(/opts\.actions/.test(content) && /'Pause' : 'Resume'|\? 'Resume' : 'Pause'/.test(content),
            `P2: ${tree} — the banner must carry the Pause/Resume + Cancel actions`);

        assert.ok(/id="pauseAllBtn"/.test(tabHtml) && /id="cancelModal"/.test(tabHtml),
            `P2: ${tree} — the progress tab needs Pause and the Cancel confirmation`);
        const requestCancel = cutFnBalanced(tab, 'requestCancel');
        assert.ok(/setPaused', paused: true/.test(requestCancel)
            && requestCancel.indexOf("setPaused") < requestCancel.indexOf("stopScanning"),
            `P2: ${tree} — progress-tab Cancel must pause BEFORE stopping`);
        assert.ok(/function updatePauseButton/.test(tab) && /'Resume' : 'Pause'/.test(tab),
            `P2: ${tree} — one Pause/Resume toggle must follow the worker state`);
    }

    // The blocks this batch added must stay byte-identical across the trees.
    // --- Progress window: the eviction order must not lie -------------------
    // 2026-09-12: the cap evicted `completed` rows FIRST — the status order it
    // sorted by started at `completed: 0` — so the table became a biased sample
    // of failures and contradicted the scan counters ("17 completed" beside
    // downloaded=30). The log archive shows the same divergence every time a run
    // hit the cap (117 downloaded vs 90 rows, 77 vs 44, 30 vs 17) and exact
    // agreement every time it did not (34/34, 45/45, 33/33, 29/29). Behaviour is
    // verified by execution in .unlazy/…/repro-row-window.mjs; these locks keep
    // the rule and the wording that explains it.
    for (const tree of batchTrees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const tab = readNorm(tree, 'options/download-progress.js');
        // Comments are stripped: the removed order is documented in place.
        const coreCode = core.replace(/^\s*\/\/.*$/gm, '');
        const tabCode = tab.replace(/^\s*\/\/.*$/gm, '');
        const FINISHED = 'const finished = { completed: 1, skipped: 1, failed: 1, canceled: 1 };';
        assert.ok(cutFnFrom(core, 'mdEvictOldestRows').includes(FINISHED),
            `ROWS: ${tree} — the eviction helper must use the shared finished-status set`);
        assert.ok(tabCode.includes(FINISHED),
            `ROWS: ${tree} — the tab runs its own cap on its own copy and must use the SAME rule as the worker`);
        assert.ok(!/completed: 0/.test(coreCode) && !/completed: 0/.test(tabCode),
            `ROWS REGRESSION: ${tree} — the completed-first eviction order must not return`);
        // 2026-09-21 (live log 09-20): 44 SUPERSEDED candidate attempts sat in the
        // window while completed rows were evicted, so the page read as "nothing
        // was downloaded". A replaced candidate is not an outcome — it goes first,
        // before any finished row, and a live row goes last (its updates must keep
        // landing somewhere). The SAME expression must sit in the tab's own cap.
        const RANK = 'const rank = (r) => ((r && r.superseded) ? 0 : (finished[r && r.status] ? 1 : 2));';
        assert.ok(cutFnFrom(core, 'mdEvictOldestRows').includes(RANK)
            && /rank\(sa\) - rank\(sb\) \|\| \(sa\.timestamp \|\| 0\) - \(sb\.timestamp \|\| 0\)/.test(cutFnFrom(core, 'mdEvictOldestRows')),
            `ROWS: ${tree} — a replaced candidate drops first, then the oldest finished row, and a live row last`);
        assert.ok(tabCode.includes(RANK),
            `ROWS: ${tree} — the tab's own cap must drop another candidate's replaced attempts first too`);
        // The visible window's ORDER is part of the answer (mdRowRank, executed
        // below): a run fails in a burst at the end, so chronological-only order
        // filled the screen with failures. Locked here, executed in the tab block.
        assert.ok(/function mdRowRank\(/.test(tabCode)
            && /items\.sort\(\(a, b\) => mdRowRank\(a\) - mdRowRank\(b\) \|\| b\.timestamp - a\.timestamp\)/.test(cutFnBalanced(tab, 'renderTable')),
            `ROWS: ${tree} — renderTable must order the window by mdRowRank, newest first inside a group`);
        assert.ok(/Rows are grouped: running first/.test(cutFnBalanced(tab, 'mdListNoteText')),
            `ROWS: ${tree} — the note must state the order, or a grouped list looks shuffled`);
        // EXECUTED, on the shape of the live 2026-09-20 run (100 rows: 44 replaced
        // candidates, 37 failures, 18 completed): every failure sits after every
        // delivery, and a replaced candidate sits with the retired rows — never
        // counted as a failure and never above a file that really downloaded.
        const rowRank = new Function(
            "const MD_TERMINAL = { completed: 1, failed: 1, skipped: 1, canceled: 1 };\n"
            + `${cutFnBalanced(tab, 'mdRowRank')}\nreturn mdRowRank;`)();
        const rankLive = rowRank({ status: 'downloading' });
        const rankDone = rowRank({ status: 'completed' });
        const rankFailed = rowRank({ status: 'failed' });
        const rankRetired = rowRank({ status: 'skipped' });
        assert.ok(rankLive < rankDone && rankDone < rankFailed && rankFailed < rankRetired,
            `ROWS: ${tree} — the window must show running, then downloaded, then failed, then retired`);
        assert.strictEqual(rowRank({ status: 'skipped', superseded: true }), rankRetired,
            `ROWS: ${tree} — a replaced candidate is retired, never mixed in with failures`);
        assert.strictEqual(rowRank({ status: 'canceled' }), rankRetired,
            `ROWS: ${tree} — a cancel is the user's verdict, not a delivery and not a bug`);
        assert.strictEqual(rowRank(null), rankRetired,
            `ROWS: ${tree} — an empty row cannot push a real delivery down`);
        // A capped window must SAY that it is a window, or its counts read as bugs.
        assert.ok(/Rows in this log: /.test(tabCode) && /da\.maxProgressRecords/.test(tabCode),
            `ROWS: ${tree} — the Saved Log must name the row cap next to the scan totals`);
        assert.ok(/getElementById\('listNote'\)/.test(tabCode),
            `ROWS: ${tree} — the tab must explain the rolling window on screen`);
        // 2026-09-12 19:46 (owner report): downloaded=41 vs completed=40 with a
        // FULL 100-row list — the old note compared the total row count, so it
        // stayed silent exactly when it was needed and the gap read as a lost
        // file. Compare COMPLETED rows with the live counter instead.
        assert.ok(/function mdLogCapNote\(/.test(tabCode) && /mdLogCapNote\(byStatus, stats\)/.test(tabCode),
            `ROWS: ${tree} — the Saved Log must route its cap note through mdLogCapNote()`);
        assert.ok(/const completed = byStatus\.completed \|\| 0;/.test(cutFnFrom(tab, 'mdLogCapNote'))
            && /if \(completed >= downloaded\) return '';/.test(cutFnFrom(tab, 'mdLogCapNote')),
            `ROWS: ${tree} — the note must fire when completed rows < downloaded (and stay silent when they agree)`);
        assert.ok(!/items\.length < \(stats\.downloaded/.test(tabCode),
            `ROWS REGRESSION: ${tree} — the total-row-count comparison never fired on a full list; it must not return`);
        // 2026-09-13: the on-screen note must print the LIVE counters beside the
        // capped rows. Live Firefox run: 100 failed rows, 0 completed rows,
        // downloaded=291 — the page read as "everything failed" while the files
        // were on disk and only the Saved Log said so. Executed in
        // .unlazy/…/repro-row-window.mjs.
        assert.ok(/function mdListNoteText\(/.test(tabCode)
            && /mdListNoteText\(maxProgressRecords, lastStats\)/.test(cutFnBalanced(tab, 'updateListNote')),
            `ROWS: ${tree} — the window note must be built by mdListNoteText() from the live stats`);
        // The exact phrase, not just "downloaded=": the fallback sentence mentions
        // "(downloaded=, skipped=)" too, and a lock that a fallback satisfies would
        // be deaf to the counters being removed.
        assert.ok(/This session: downloaded=/.test(cutFnBalanced(tab, 'mdListNoteText')),
            `ROWS: ${tree} — the note must print the live downloaded counter (not just name the log)`);
        // 2026-11-05 (#17-C): the tile moved to the outcome ledger (items, not
        // transitions — a retried item is counted once). The invariant the cap
        // cannot falsify it is KEPT: mdPhaseTick reads the ledger counter, and
        // updateGlobalStats no longer writes the tile.
        assert.ok(/statsDownloadedEl\.textContent = Number\(out\.completed\) \|\| 0/.test(cutFnBalanced(tab, 'mdPhaseTick'))
            && !/statsDownloadedEl\.textContent = stats\.downloaded/.test(cutFnBalanced(tab, 'updateGlobalStats')),
            `ROWS: ${tree} — the Downloaded tile must be fed by the outcome ledger (the cap cannot falsify it)`);
        const tabHtml = readNorm(tree, 'options/download-progress.html');
        assert.ok(/id="listNote"/.test(tabHtml), `ROWS: ${tree} — the note element must exist in the page`);
        assert.ok(/id="stats-downloaded"/.test(tabHtml) && /Downloaded/.test(tabHtml),
            `ROWS: ${tree} — the page needs a Downloaded tile next to the row counts`);
        assert.ok(/Rows in List/.test(tabHtml),
            `ROWS: ${tree} — the window count must not be labelled "To Download"`);
        assert.ok(/Completed in List/.test(tabHtml),
            `ROWS: ${tree} — the completed count must say it describes the list`);
    }

    const cutSpan = (text, a, b) => text.slice(text.indexOf(a), text.indexOf(b, text.indexOf(a)));
    const [cCore, fCore] = batchTrees.map(t => readNorm(t, 'mass-download/service-core.js'));
    assert.strictEqual(
        cutSpan(cCore, 'const MD_BREAKER_FAILURES', 'async function validateSingleUrlContent'),
        cutSpan(fCore, 'const MD_BREAKER_FAILURES', 'async function validateSingleUrlContent'),
        'D-7: the breaker block must be byte-identical in both trees');
    const [cApp, fApp] = batchTrees.map(t => readNorm(t, 'common/app.js'));
    assert.strictEqual(cApp, fApp, 'D-5: common/app.js must stay byte-identical in both trees');
    const [cInit, fInit] = batchTrees.map(t => readNorm(t, 'mass-download/service-init.js'));
    assert.strictEqual(cInit, fInit, 'D-7: mass-download/service-init.js must stay byte-identical in both trees');

    // --- Superseded candidate attempts: 'failed' must mean ITEMS -----------
    // 2026-09-12 (log 19-07-38): 42 previews -> 42 files -> 42 completed rows,
    // yet the table showed 46 FAILED rows. 38 of them were dead alternates of
    // items that DID download (images/x.jpg 404s while images/x.png exists, the
    // real file being samples/sample_x.jpg) and 8 belonged to the 2 items whose
    // whole chain 404'd. A failed row must now mean "this item got no file": an
    // advanced attempt becomes 'skipped' + superseded (which is what keeps its
    // Retry) and the terminal row names how many candidates died. The behaviour
    // is executed in .unlazy/…/repro-supersede-attempts.mjs; these locks keep
    // the contract and catch a silent return of the phantom failure text.
    for (const tree of batchTrees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const tab = readNorm(tree, 'options/download-progress.js');
        const coreCode = core.replace(/^\s*\/\/.*$/gm, '');
        const tabCode = tab.replace(/^\s*\/\/.*$/gm, '');
        assert.ok(/function mdSupersedeAttempt\(/.test(core),
            `SUPERSEDE: ${tree} — the single decision point must exist`);
        assert.ok(cutFnFrom(core, 'advanceToNextCandidate').includes('mdSupersedeAttempt(oldUrl, reason, prog.task)'),
            `SUPERSEDE: ${tree} — an advanced candidate must be marked superseded, never left as a failure`);
        assert.ok(cutFnFrom(core, 'requeueNextCandidateForFilter').includes("mdSupersedeAttempt(task.url, 'filter-reject', task)"),
            `SUPERSEDE: ${tree} — the filter-phase requeue must mark the rejected candidate too`);
        assert.ok(!/trying alternate URL/.test(coreCode),
            `SUPERSEDE REGRESSION: ${tree} — no row may claim "trying alternate URL": at the chain's end nothing is retried`);
        assert.ok((coreCode.match(/mdItemFailedText\(/g) || []).length === 12,
            `SUPERSEDE: ${tree} — all 11 exhausted-chain sites + the definition must use mdItemFailedText`);
        assert.ok(/all ' \+ n \+ ' candidate URLs failed/.test(cutFnFrom(core, 'mdItemFailedText')),
            `SUPERSEDE: ${tree} — the terminal row must say how many candidates died`);
        // 2026-09-21 (owner report): "all 9 candidate URLs failed" was read as nine
        // losses for one picture. The row now names the unit: ONE item.
        assert.ok(/\(1 item, not ' \+ n \+ '\)/.test(cutFnFrom(core, 'mdItemFailedText')),
            `SUPERSEDE: ${tree} — the row must say the loss is ONE item, not N URLs`);
        assert.ok(/if \(task\) task\._attempts = recordCandidateAttempt\(task, reason\);/.test(cutFnFrom(core, 'advanceToNextCandidate')),
            `SUPERSEDE: ${tree} — the LAST candidate's attempt must enter the chain (the rows no longer carry it)`);
        assert.ok(cutFnFrom(core, 'mdSupersedeAttempt').includes("if (prog && prog.status === 'canceled') return;"),
            `SUPERSEDE: ${tree} — a user cancel is the user's verdict, never a superseded attempt`);
        assert.ok(!/Server rejected the URL \(HTTP 403\/404/.test(coreCode),
            `SUPERSEDE REGRESSION: ${tree} — the old 403/404 conflation in the reason text must not return`);
        assert.ok(/'Server says there is no such file \(HTTP 404/.test(coreCode)
            && /'Server refused access to the URL \(HTTP 403/.test(coreCode),
            `SUPERSEDE: ${tree} — SERVER_BAD_CONTENT is Chromium's HTTP 404 and SERVER_FORBIDDEN its 403`);
        assert.ok(/superseded: !!\(t && t\._superseded\)/.test(cutFnFrom(core, 'serializeProgressEntry')),
            `SUPERSEDE: ${tree} — the flag must cross into the tab, or the row loses its Retry`);
        assert.ok(/item\.status === 'failed' \|\| item\.status === 'canceled' \|\| item\.superseded/.test(tabCode),
            `SUPERSEDE: ${tree} — the tab must keep Retry on a superseded row`);
        assert.ok(/superseded candidate URLs/.test(tabCode),
            `SUPERSEDE: ${tree} — the Save Log must explain the superseded rows, or skipped looks like noise`);
    }
    // Both trees must carry the SAME block (the FF tree is a copy + deltas).
    for (const fn of ['mdSupersedeAttempt', 'mdItemFailedText', 'advanceToNextCandidate', 'requeueNextCandidateForFilter', 'mapDownloadInterruptReason']) {
        assert.strictEqual(cutFnFrom(readNorm(batchTrees[0], 'mass-download/service-core.js'), fn),
            cutFnFrom(readNorm(batchTrees[1], 'mass-download/service-core.js'), fn),
            `SUPERSEDE: ${fn} must be byte-identical in both trees`);
    }

    // --- Resume after a background restart (2026-09-12 19:58 live) ----------
    // The worker restarted mid-scan and lost the request it was answering, while
    // the page kept waiting for `groupAnalysisComplete` — no one could send it,
    // so the scan sat on "Analyzing 82 complex items" with 8 of 42 files and
    // NOTHING in flight (the queues had drained: the probe's tab-exists branch
    // deliberately kept the session). The fix has three parts, and all three must
    // stay wired: the restore asks the page to resume, the answer stops the
    // bounded wait, and a page that cannot answer ends the wait instead of
    // freezing. Executed in .unlazy/…/repro-resume-after-restart.mjs.
    for (const tree of batchTrees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const coreCode = core.replace(/^\s*\/\/.*$/gm, '');
        const content = readNorm(tree, 'content/content.js');
        const block = readNorm(tree, 'mass-download/content-block.js');
        assert.ok(/function mdAskInitiatorToResume\(/.test(core),
            `RESUME: ${tree} — the restore must be able to ask the page to resume`);
        assert.ok(/const MD_RESUME_ANSWER_MS = 20000;/.test(core),
            `RESUME: ${tree} — the answer window must be bounded (an orphaned content script never answers)`);
        // The wiring: a helper nobody calls is dead code.
        assert.ok(/mdAskInitiatorToResume\(\);\n\s*mdSchedulePersist\(\);/.test(cutFnFrom(core, 'mdApplySnapshot')),
            `RESUME: ${tree} — mdApplySnapshot must actually send the resume request`);
        assert.ok(/if \(mdResumeAskedAt && \(Date\.now\(\) - mdResumeAskedAt\) > MD_RESUME_ANSWER_MS\)/.test(cutFnFrom(core, 'mdProbeInitiatorTab'))
            && /did not answer the resume request/.test(cutFnFrom(core, 'mdProbeInitiatorTab')),
            `RESUME: ${tree} — the probe must conclude when the asked page cannot answer, even with a live tab`);
        const groups = cutFnFrom(core, 'handleResolveGroups');
        assert.ok(/mdResumeAskedAt = 0;/.test(groups),
            `RESUME: ${tree} — an arriving group payload is the answer: it must clear the window`);
        // The busy-page answer: handler + dispatched switch case (a handler
        // nobody calls is dead code, and the window would expire anyway).
        assert.ok(/function mdResumeAck\(\) \{\s*mdResumeAskedAt = 0;\s*\}/.test(core),
            `RESUME: ${tree} — mdResumeAck must only clear the window`);
        const sw = readNorm(tree, 'background/service.js');
        assert.ok(/case 'resumeGroupAnalysisAck':\s*\n\s*mdResumeAck\(\);/.test(sw),
            `RESUME: ${tree} — the SW switch must dispatch resumeGroupAnalysisAck`);
        assert.ok(/mdResumeAskedAt = 0;/.test(cutFnFrom(core, 'handleUpdateStatus')),
            `RESUME: ${tree} — so must the closing done-message`);
        // A re-sent group must never re-download a file we already have: the
        // snapshot's key lists are debounced, so terminal ROWS are seeded too.
        const apply = cutFnFrom(core, 'mdApplySnapshot');
        assert.ok(/st !== 'completed' && st !== 'skipped' && st !== 'canceled'/.test(apply)
            && /globalProcessedUrls\.add\(k\)/.test(apply),
            `RESUME: ${tree} — terminal rows must seed the dedup keys, or the resumed groups duplicate downloads`);
        // Page side: the handler, and the two guards that keep it honest.
        const branch = content.slice(content.indexOf("d.cmd === 'resumeGroupAnalysis'"), content.indexOf("d.cmd === 'downloadWithReferer'"));
        assert.ok(/cmd: 'resolveAndDownloadGroups'[\s\S]*groups: PVI\.ambiguousUrlGroups/.test(branch),
            `RESUME: ${tree} — the page must re-send the groups it still holds`);
        // The bounded window reads SILENCE as "the page is gone", so a busy page
        // must answer instead of returning silently — otherwise the worker
        // concludes a healthy scan and the page never gets its closing
        // groupAnalysisComplete (the exact freeze this batch is fixing, only
        // self-inflicted). Checked as a shape: ack, then return.
        assert.ok(/PVI\.downloadAllQueue && PVI\.downloadAllQueue\.length > 0\)\s*\{[\s\S]*?cmd: 'resumeGroupAnalysisAck'[\s\S]*?return;/.test(branch),
            `RESUME: ${tree} — a page still walking its own DOM queue must ack, not stay silent`);
        assert.ok(!/PVI\.downloadAllQueue && PVI\.downloadAllQueue\.length > 0\) return;/.test(branch),
            `RESUME: ${tree} — the silent early-return must be gone (it looks like a dead page)`);
        assert.ok(branch === block.slice(block.indexOf("d.cmd === 'resumeGroupAnalysis'"), block.indexOf("d.cmd === 'downloadWithReferer'")),
            `RESUME: ${tree} — content.js and content-block.js must carry the identical branch`);
    }
    const normTransport = (t) => t.replace(/\bmdSendToContent\(/g, 'chrome.tabs.sendMessage(');
    for (const fn of ['mdAskInitiatorToResume', 'mdResumeAck', 'mdProbeInitiatorTab', 'handleResolveGroups']) {
        assert.strictEqual(normTransport(cutFnFrom(readNorm(batchTrees[0], 'mass-download/service-core.js'), fn)),
            normTransport(cutFnFrom(readNorm(batchTrees[1], 'mass-download/service-core.js'), fn)),
            `RESUME: ${fn} must be byte-identical in both trees (F-01 transport delta allowed)`);
    }

    console.log('md-unit-smoke: 2026-09-12 batch locks (D-1, D-5, D-6, D-7, D-8 + D-10 revert + progress-window rule + supersede rule + resume-after-restart) hold in both trees');
}

// ===========================================================================
// 2026-09-13 — SCAN DIAGNOSTICS. Owner's live report (big rule34 listing):
// "Scanned 320/674 in a flash, then blocks of 20 with long pauses; the panel
// disappeared while downloads kept running; the progress page is capped".
// The walk is SERIAL and every element may wait out da.resolutionTimeout, so a
// run of timeouts IS the pause — but the Saved Log could not tell that from a
// slow host, and `found=` in it actually counted DOM elements, not files.
// These locks keep the instrumentation wired in both trees; the rendering and
// the payload shaping are EXECUTED (not regex-matched) in
// .unlazy/review-verify-2026-09-12/repro-scan-diagnostics.mjs.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    for (const tree of trees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const content = readNorm(tree, 'content/content.js');
        const block = readNorm(tree, 'mass-download/content-block.js');
        const sw = readNorm(tree, 'background/service.js');
        const tab = readNorm(tree, 'options/download-progress.js');

        // --- content half: phases + counters --------------------------------
        assert.ok(/downloadAllDiag: null,/.test(content),
            `DIAG: ${tree} — PVI must carry the diagnostics object`);
        assert.ok(/PVI\._mdDiagInit\(\);/.test(content)
            && /PVI\.downloadAllDiag\.elements = allElements\.length;/.test(content),
            `DIAG: ${tree} — the walk must open a fresh record and count the DOM elements`);
        assert.ok(/PVI\._mdDiagStamp\('tCollectMs'\);/.test(content)
            && /PVI\._mdDiagStamp\('tPrefilterMs'\);/.test(content)
            && /tWalkMs = Date\.now\(\) - PVI\.downloadAllDiag\._walkStart;/.test(content),
            `DIAG: ${tree} — all three phases (collect, prefilter, walk) must be timed`);
        // The paused counter is the whole point: without it a timeout is
        // indistinguishable from "no rule matched".
        assert.ok(/PVI\.downloadAllDiag\.timeouts\+\+;/.test(content),
            `DIAG: ${tree} — elements that waited out da.resolutionTimeout must be counted`);
        // Shipped once, from every end of the walk — a cancel included.
        assert.ok(/PVI\._sendScanDiagnostics\('no-groups'\);/.test(content)
            && /PVI\._sendScanDiagnostics\('groups-analyzed'\);/.test(content)
            && /PVI\._sendScanDiagnostics\('canceled'\);/.test(content),
            `DIAG: ${tree} — every end path (no groups / analyzed / canceled) must ship the numbers`);
        assert.ok(/cmd: 'scanDiagnostics', diag: payload/.test(content),
            `DIAG: ${tree} — the payload must be sent as scanDiagnostics`);
        // The counters the walk already keeps must not be duplicated.
        assert.ok(/d\.covered = PVI\.downloadAllCoveredCount \|\| 0;/.test(content)
            && /d\.unresolved = PVI\.downloadAllUnresolved \|\| 0;/.test(content),
            `DIAG: ${tree} — covered/unresolved must be read from the live counters`);
        // The record's own bookkeeping (_t, _walkStart, _sent) must never cross
        // the message boundary: the worker would persist it into the log.
        assert.ok(/if \(k\.charAt\(0\) === '_' \|\| typeof d\[k\] === 'function'\) continue;/.test(content),
            `DIAG: ${tree} — the payload must strip the record's private fields`);
        // null/'/undefined mean "never measured"; Number(null) is 0, so a missing
        // figure would be printed as a FACT ("timeouts=0") instead of a dash.
        assert.ok(/const v = \(raw === null \|\| raw === undefined \|\| raw === ''\) \? NaN : Number\(raw\);/.test(core),
            `DIAG: ${tree} — an unmeasured value must stay unmeasured (null is not zero)`);
        assert.ok(/if \(!msg \|\| !msg\.diag \|\| typeof msg\.diag !== 'object'\) return;/.test(cutFnFrom(core, 'handleScanDiagnostics')),
            `DIAG: ${tree} — a malformed payload must be ignored, not merged`);

        // --- worker half: the handler, the merge and the snapshot -----------
        assert.ok(/function handleScanDiagnostics\(msg\)/.test(core),
            `DIAG: ${tree} — the worker must own a handler for the page's numbers`);
        assert.ok(/case 'scanDiagnostics':/.test(sw),
            `DIAG: ${tree} — a handler nobody dispatches is dead code`);
        assert.ok(/mdScanDiagnostics = null;/.test(core),
            `DIAG: ${tree} — a new session must not inherit the previous run's numbers`);
        assert.ok(/scanDiagnostics: mdScanDiagnostics \|\| null,/.test(cutFnFrom(core, 'mdBuildSnapshot')),
            `DIAG: ${tree} — the page's half must survive a worker restart (the walk usually ran BEFORE it)`);
        assert.ok(/mdScanDiagnostics = snap\.scanDiagnostics/.test(cutFnFrom(core, 'mdApplySnapshot')),
            `DIAG: ${tree} — and must be restored by the recovering worker`);
        assert.ok(/scanDiagnostics: mdScanDiagnosticsForLog\(\),/.test(sw),
            `DIAG: ${tree} — getDownloadLog must ship the diagnostics with the log`);
        // The invisible tail: the page closed its scan (panel gone) long before
        // the queues drained — that span is exactly what the user could not see.
        assert.ok(/mdScanPhases\.scanDone = Date\.now\(\);/.test(cutFnFrom(core, 'handleUpdateStatus')),
            `DIAG: ${tree} — the scan-closed moment must be stamped (it anchors the after-scan tail)`);
        assert.ok(/mdScanPhases\.drained = Date\.now\(\);/.test(cutFnFrom(core, 'checkAllQueuesEmpty')),
            `DIAG: ${tree} — the drain must be stamped where the session really ends`);
        assert.ok(/scanTailMs:/.test(cutFnFrom(core, 'mdScanPhaseReport')),
            `DIAG: ${tree} — the report must expose the after-scan tail`);

        // --- log half: the block and the label that lied ---------------------
        assert.ok(/function mdScanDiagLines\(diag\)/.test(tab) && /mdScanDiagLines\(opts && opts\.diagnostics\)/.test(tab),
            `DIAG: ${tree} — the Saved Log must print the block (and a builder nobody calls is dead code)`);
        assert.ok(/diagnostics: response\.scanDiagnostics \|\| null/.test(tab),
            `DIAG: ${tree} — the log payload must be wired into the renderer`);
        assert.ok(/Stats \(scan totals, live counters\): elements=/.test(tab),
            `DIAG: ${tree} — stats.found counts DOM ELEMENTS: the label must say so (it read as "821 files")`);
        assert.ok(!/Stats \(scan totals, live counters\): found=/.test(tab),
            `DIAG REGRESSION: ${tree} — the misleading found= label must not return`);

        // --- 2026-09-13, second live log (20:33:09) --------------------------
        // The block reported `unresolved=255 timeouts=272` for a 218.9 s walk:
        // 272 x 8 s cannot fit, and a REAL cap-wait also lands in `unresolved`,
        // so a count above the unresolved total proves phantom increments. Cause:
        // the cap was armed AFTER PVI.load, so a resolve delivered inside load ran
        // cleanup() while `timeout` was still undefined; the timer could never be
        // cancelled and fired one cap later. Executed in repro-walk-timeouts.mjs.
        assert.ok(/if \(resolved\) return; \/\/ lost the race: load already answered/.test(content),
            `DIAG: ${tree} — a cap that lost the race (load answered) must not be counted as a wait`);
        {
            const walkStart = content.indexOf('processNextInQueue: function () {');
            const armIdx = content.indexOf('timeout = setTimeout(', walkStart);
            const loadIdx = content.indexOf('PVI.load(src);', walkStart);
            assert.ok(walkStart > 0 && armIdx > walkStart && loadIdx > armIdx,
                `DIAG: ${tree} — the cap must be armed BEFORE PVI.load (armed after, cleanup() cannot clear it)`);
        }
        // `prefiltered` was never wired: the block printed 0 while the stats line
        // of the SAME log said 222.
        assert.ok(/d\.prefiltered = PVI\.downloadAllFiltered \|\| 0;/.test(content),
            `DIAG: ${tree} — the prefilter count must come from the walk's counter, not its zeroed default`);
        // The worker half of that log printed `groups=- ... after-scan tail=-`: the
        // phase stamps died with the interrupted generation while the page's half
        // travelled in the snapshot.
        assert.ok(/scanPhases: mdSnapshotPhases\(\),/.test(cutFnFrom(core, 'mdBuildSnapshot')),
            `DIAG: ${tree} — the worker's phase stamps must travel in the session snapshot`);
        assert.ok(/mdRestorePhases\(snap\.scanPhases\);/.test(cutFnFrom(core, 'mdApplySnapshot')),
            `DIAG: ${tree} — and be restored by the generation that takes the session over`);
        assert.ok(!/MD_SNAPSHOT_PHASES = \[[^\]]*'drained'/.test(core),
            `DIAG: ${tree} — 'drained' must never be restored: a stale "finished" stamp freezes every span`);
        assert.ok(/if \(n === 0\) return;/.test(cutFnFrom(core, 'mdRestorePhases')),
            `DIAG: ${tree} — an empty/garbage phase field must not wipe the live stamps`);
        assert.ok(/resumed: !!mdRecoveredInfo,/.test(cutFnFrom(core, 'mdScanPhaseReport')),
            `DIAG: ${tree} — the restart note must be driven by the recovery fact, not by gen > 1`);
        assert.ok(/const restarted = sw\.resumed === true;/.test(cutFnFrom(tab, 'mdScanDiagLines')),
            `DIAG: ${tree} — the Saved Log must say when "session" is the taking-over generation's uptime`);
        // 2026-09-14: the 21:52 log printed `downloads=192.8s ... session=31.3s` — a
        // span longer than the session beside it. It is correct (the interrupted
        // generation's stamps are kept and ride the snapshot) but unreadable
        // without this sentence, which is exactly the class of defect we fix.
        assert.ok(/may CROSS generations/.test(cutFnFrom(tab, 'mdScanDiagLines')),
            `DIAG: ${tree} — a resumed run's spans must be declared to cross generations (downloads > session)`);

        // --- the mirror: content.js == content-block.js ----------------------
        for (const m of ['HELPERS', 'PROPERTIES', 'MESSAGES', 'METHODS']) {
            const a = content.slice(content.indexOf(`>>> MASS-DOWNLOAD-${m}`), content.indexOf(`<<< MASS-DOWNLOAD-${m}`));
            const b = block.slice(block.indexOf(`>>> MASS-DOWNLOAD-${m}`), block.indexOf(`<<< MASS-DOWNLOAD-${m}`));
            assert.strictEqual(a, b, `DIAG: ${tree} — the ${m} section must stay byte-identical in content-block.js`);
        }

        // --- versioned EXECUTION: the two phase-stamp helpers ----------------
        // The .unlazy repro harnesses are not part of the repo, so the two
        // invariants that decide whether a restarted run's numbers are readable
        // are executed here on the REAL functions from each tree: `drained`
        // never travels (a restored "finished" stamp would freeze every span in
        // mdScanPhaseReport and label the resumed session as drained), and a
        // missing/garbage field never wipes the live stamps.
        const phaseVar = (core.match(/^var MD_SNAPSHOT_PHASES = \[[^\]]*\];$/m) || [])[0];
        assert.ok(!!phaseVar && !/'drained'/.test(phaseVar),
            `DIAG: ${tree} — the snapshot whitelist must exist and must not contain 'drained'`);
        const phaseWorld = new Function(`${phaseVar}
var mdScanPhases = Object.create(null);
${cutFnFrom(core, 'mdSnapshotPhases')}
${cutFnFrom(core, 'mdRestorePhases')}
return {
    snap: mdSnapshotPhases,
    restore: mdRestorePhases,
    set: function (p) { mdScanPhases = p; },
    get: function () { return mdScanPhases; }
};`)();
        phaseWorld.set({ groups: 1000, groupsEnd: 2000, download: 3000, scanDone: 4000, drained: 5000 });
        const snapPhases = phaseWorld.snap();
        assert.ok(snapPhases.groups === 1000 && snapPhases.groupsEnd === 2000
            && snapPhases.download === 3000 && snapPhases.scanDone === 4000 && !('drained' in snapPhases),
            `DIAG: ${tree} — the snapshot must carry the four stamps and never 'drained'`);
        phaseWorld.set({ groups: 9 });
        phaseWorld.restore(null);
        phaseWorld.restore('nope');
        phaseWorld.restore({ download: 'not-a-number' });
        phaseWorld.restore({});
        assert.strictEqual(phaseWorld.get().groups, 9,
            `DIAG: ${tree} — a missing/empty/garbage phase field must not wipe the live stamps`);
        phaseWorld.restore({ download: 7000, groups: 'x', evil: 1 });
        assert.ok(phaseWorld.get().download === 7000 && phaseWorld.get().groups === undefined
            && phaseWorld.get().evil === undefined,
            `DIAG: ${tree} — restore takes only whitelisted numeric stamps (a snapshot is storage, not trust)`);
    }
    console.log('md-unit-smoke: scan-diagnostics locks hold in both trees');
}

// ===========================================================================
// 2026-09-14 — UNFINISHED WORK + WORKER GENERATIONS. Two questions that decided
// what to fix next and that NO existing number answered:
//   (A) WHY the worker restarted. The 21:52 log showed `interrupted worker
//       21:50:20` -> `gen 8 21:50:40` (the generation lived <=20 s) and the
//       reason existed only as an in-memory console line, never in a log.
//   (B) Whether the run was FINISHED. Live 2026-09-13 21:52 the owner watched a
//       pause, read it as "the downloads are over", and 68 items were still
//       queued while every number on screen and in the log counted only what was
//       DONE. A stalled queue and a clean finish rendered identically.
// The counters are EXECUTED here on the real functions from each tree; the
// rendering locks keep the wiring (worker -> push -> tab -> Saved Log) intact.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    const tabTexts = {};

    for (const tree of trees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const svc = readNorm(tree, 'background/service.js');
        const tab = readNorm(tree, 'options/download-progress.js');
        const html = readNorm(tree, 'options/download-progress.html');
        tabTexts[tree] = tab;

        // --- (B) the worker owns the readout, and it must be honest ----------
        assert.ok(/function mdPendingSnapshot\(/.test(core),
            `UNFIN: ${tree} — the worker must own the unfinished-work readout`);
        assert.ok(/^var mdLastProgressAt = 0;$/m.test(core),
            `UNFIN: ${tree} — the idle clock must start unset ("never measured" is not "0s ago")`);
        // A stall is NOT a timer guess: it is "work is waiting and nothing can
        // move it". A big file with no progress events must not trip it, which is
        // exactly what an idle-only test would do.
        assert.ok(/stalled: \(filterQueue\.length \+ downloadQueue\.length\) > 0/.test(cutFnFrom(core, 'mdPendingSnapshot'))
            && /activeFilters === 0 && activeDownloads === 0 && activeRefererRetries === 0/.test(cutFnFrom(core, 'mdPendingSnapshot')),
            `UNFIN: ${tree} — stalled must require a non-empty queue AND nothing in flight`);
        assert.ok(/mdLastProgressAt = Date\.now\(\);/.test(cutFnFrom(core, 'updateDownloadProgress')),
            `UNFIN: ${tree} — the idle clock must be stamped where a row actually changes`);
        // Wiring: the counts are useless if they never leave the worker.
        assert.ok(/pending: mdPendingSnapshot\(\), paused: mdPaused,(?: held: mdHeldCounts\(\),)? forProgressTab: true/.test(cutFnFrom(core, 'sendToProgressTab')),
            `UNFIN: ${tree} — every push must carry the unfinished counts and the paused flag (a session that STOPS pushing is the case that matters)`);
        assert.ok(/pending: mdPendingSnapshot\(\)/.test(cutFnFrom(core, 'handleGetDownloadStatus')),
            `UNFIN: ${tree} — a one-shot status poll must answer the same question as a push`);
        assert.ok(/pending: mdPendingSnapshot\(\),/.test(svc),
            `UNFIN: ${tree} — Save Log must ship the unfinished counts with the log`);

        // --- (A) the start history must reach the log ------------------------
        assert.ok(/starts: workerStarts\.slice\(\),/.test(cutFnFrom(core, 'workerMarker')),
            `UNFIN: ${tree} — the worker marker must ship the whole start history (the Saved Log is what we read)`);
        assert.ok(/function mdWorkerStartLines\(worker\)/.test(tab)
            && /mdWorkerStartLines\(data\.worker\)/.test(tab),
            `UNFIN: ${tree} — the Saved Log must print the generations (a builder nobody calls is dead code)`);
        assert.ok(/function mdPendingLogLines\(pending\)/.test(tab)
            && /mdPendingLogLines\(data\.pending\)/.test(tab),
            `UNFIN: ${tree} — the Saved Log must print the unfinished counts`);

        // --- tab wiring: the missing half on screen --------------------------
        assert.ok(/function mdPendingNoteText\(pending\)/.test(tab),
            `UNFIN: ${tree} — the tab's note must be a pure, testable builder`);
        assert.ok(/updatePendingNote\(request\.pending\)/.test(cutFnBalanced(tab, 'handleMessage')),
            `UNFIN: ${tree} — a push must refresh the note`);
        assert.ok(/updatePendingNote\(response\.pending\)/.test(cutFnBalanced(tab, 'handleStatusResponse')),
            `UNFIN: ${tree} — the status poll must refresh the note too`);
        assert.ok(/if \(queued === 0 && busy === 0\)/.test(cutFnBalanced(tab, 'mdPendingNoteText')),
            `UNFIN: ${tree} — a finished run must say so (and a NON-empty queue must never print that sentence)`);
        assert.ok(/id="pendingNote"/.test(html),
            `UNFIN: ${tree} — the note element must exist in the page`);

        // --- EXECUTION: the real mdPendingSnapshot on the live numbers -------
        const pendWorld = (queued, filters, downloads, retries, lastAt) => new Function(`
var filterQueue = ${JSON.stringify(new Array(queued))};
var downloadQueue = [];
var activeFilters = ${filters};
var activeDownloads = ${downloads};
var activeRefererRetries = ${retries};
var mdLastProgressAt = ${lastAt};
var mdSnapshotError = null;
${cutFnFrom(core, 'mdPendingSnapshot')}
return mdPendingSnapshot;`)();
        // The 21:52 run: 68 queued, nothing in flight, 12 s since a row changed.
        const stalledRun = pendWorld(68, 0, 0, 0, Date.now() - 12000)();
        assert.strictEqual(stalledRun.queued, 68);
        assert.ok(stalledRun.stalled === true,
            `UNFIN: ${tree} — 68 queued and nothing in flight IS the stall signature`);
        assert.ok(Math.abs(stalledRun.idleSec - 12) <= 1,
            `UNFIN: ${tree} — idle must be seconds since the last row change`);
        // Anything in flight means the session can still move work: not stalled.
        assert.strictEqual(pendWorld(68, 0, 2, 0, Date.now())().stalled, false,
            `UNFIN: ${tree} — active downloads must suppress the stall verdict`);
        assert.strictEqual(pendWorld(68, 3, 0, 0, Date.now())().stalled, false,
            `UNFIN: ${tree} — active filters must suppress the stall verdict`);
        assert.strictEqual(pendWorld(68, 0, 0, 1, Date.now())().stalled, false,
            `UNFIN: ${tree} — an in-flight referer retry is work, not a stall`);
        // The finished case must stay silent — the whole point of the fix.
        const cleanRun = pendWorld(0, 0, 0, 0, Date.now() - 3600000)();
        assert.strictEqual(cleanRun.stalled, false,
            `UNFIN: ${tree} — a drained session must never be reported as stalled`);
        assert.strictEqual(pendWorld(0, 0, 0, 0, 0)().idleSec, null,
            `UNFIN: ${tree} — before any row changes there is no idle figure (not 0)`);

        // --- EXECUTION: the two renderers --------------------------------
        const noteOf = new Function(`${cutFnBalanced(tab, 'mdPendingNoteText')}
return mdPendingNoteText;`)();
        const stalledText = noteOf({ filtering: 0, downloading: 0, queued: 68, retries: 0, stalled: true, idleSec: 12 });
        assert.ok(/STALLED/.test(stalledText) && /68/.test(stalledText) && /12s/.test(stalledText),
            `UNFIN: ${tree} — the stalled sentence must name the queue, the verdict and the idle time`);
        assert.ok(/none/.test(noteOf({ filtering: 0, downloading: 0, queued: 0, retries: 0, stalled: false, idleSec: 400 })),
            `UNFIN: ${tree} — a drained session must read as finished`);
        const busyText = noteOf({ filtering: 3, downloading: 2, queued: 68, retries: 1, stalled: false, idleSec: 4 });
        assert.ok(/3 filtering/.test(busyText) && /2 downloading/.test(busyText)
            && /68 queued/.test(busyText) && /1 referer retry/.test(busyText) && /idle 4s/.test(busyText),
            `UNFIN: ${tree} — the live sentence must carry all four counts`);
        // An older worker ships no `pending`: the note must degrade to silence,
        // not to "Unfinished work: 0" (which is a claim it cannot make).
        assert.strictEqual(noteOf(null), '');
        assert.strictEqual(noteOf(undefined), '');

        const genOf = new Function(`${cutFnBalanced(tab, 'fmtTs')}
${cutFnBalanced(tab, 'mdWorkerStartLines')}
return mdWorkerStartLines;`)();
        const genLines = genOf({ start: 91000, gen: 3, starts: [1000, 31000, 91000] });
        const genText = genLines.join('\n');
        assert.ok(/gen 1/.test(genText) && /gen 3/.test(genText),
            `UNFIN: ${tree} — every generation of the browser session must be listed`);
        assert.ok(/lived 30s/.test(genText),
            `UNFIN: ${tree} — a generation's lifetime is the diagnosis (idle kill vs crash)`);
        assert.ok(/still live/.test(genText),
            `UNFIN: ${tree} — the answering generation has no successor: it must not be given a fake lifetime`);
        assert.deepStrictEqual(genOf(null), []);
        assert.deepStrictEqual(genOf({ starts: [] }), []);

        const pendLogOf = new Function(`${cutFnBalanced(tab, 'mdPendingLogLines')}
return mdPendingLogLines;`)();
        const stalledLog = pendLogOf({ filtering: 0, downloading: 0, queued: 68, retries: 0, stalled: true, idleSec: 12 }).join('\n');
        assert.ok(/STALLED/.test(stalledLog) && /queued=68/.test(stalledLog) && /idle=12s/.test(stalledLog),
            `UNFIN: ${tree} — the log's stalled block must carry the numbers, not just the word`);
        assert.ok(/No unfinished work/.test(pendLogOf({ filtering: 0, downloading: 0, queued: 0, retries: 0, stalled: false, idleSec: 9 }).join('\n')),
            `UNFIN: ${tree} — a drained run must be stated as finished in the log`);
        assert.deepStrictEqual(pendLogOf(null), []);
    }

    // Copy-not-fork: the tab is byte-identical across trees, and these builders
    // are the ones a future edit would most likely touch in one tree only.
    assert.strictEqual(
        cutFnBalanced(tabTexts['src-mv3-overlay-firefox'], 'mdPendingNoteText').replace(/\r\n/g, '\n'),
        cutFnBalanced(tabTexts['src-mv3-overlay'], 'mdPendingNoteText').replace(/\r\n/g, '\n'),
        'UNFIN: the tab note builder must be a copy, not a fork (both trees)');

    console.log('md-unit-smoke: unfinished-work + worker-generation locks hold in both trees');
}

// ===========================================================================
// 2026-09-14 — GEN-2: WHY a generation died. The first version of the
// generation block printed only the distance between starts, and the live log
// (22:40:54) delivered 9 generations in 8 minutes with 3s/4s/6s gaps — numbers
// NO idle timer can produce (Chrome's floor is ~30 s), which proved the metric
// was being read as a lifetime when it is only an upper bound. A generation now
// records its own end: 'suspend' (Chrome asked, it answered), 'error: …' (it
// threw), or nothing at all (reported as 'abrupt' — no invention).
// The attribution rule is pure and EXECUTED here; the writers are locked into
// the three places that can observe an end.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');

    for (const tree of trees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const tab = readNorm(tree, 'options/download-progress.js');

        assert.ok(/^const MD_GEN_END_KEY = 'mdGenerationEnd';$/m.test(core),
            `GEN-2: ${tree} — the end record needs one owner key`);
        assert.ok(/function mdWriteGenerationEnd\(reason\)/.test(core)
            && /function mdClearGenerationEnd\(\)/.test(core),
            `GEN-2: ${tree} — write and clear must both exist (a canceled suspension must not leave a false end)`);
        assert.ok(/function mdGenEndLabel\(prevStart, rec\)/.test(core),
            `GEN-2: ${tree} — the attribution rule must be a pure function the harness can execute`);
        // The three observers. Without the FIRST one there is no answer at all —
        // the idle termination is the common case and onSuspend is its only
        // notification. The order matters: the reason must be written before the
        // (async) flush, or a torn-down worker loses it.
        assert.ok(/mdWriteGenerationEnd\('suspend'\);/.test(cutFnFrom(core, 'mdRestoreSession'))
            || /mdWriteGenerationEnd\('suspend'\);/.test(core),
            `GEN-2: ${tree} — the suspension must record its reason`);
        assert.ok(core.indexOf("mdWriteGenerationEnd('suspend');") < core.indexOf('mdFlushSession();',
            core.indexOf("chrome.runtime.onSuspend.addListener")),
            `GEN-2: ${tree} — the reason must be written BEFORE the flush (a killed worker loses async writes)`);
        assert.ok(/mdClearGenerationEnd\(\);/.test(core),
            `GEN-2: ${tree} — a canceled suspension must drop the record`);
        assert.ok(/addEventListener\('error', function \(e\)/.test(core)
            && /addEventListener\('unhandledrejection', function \(e\)/.test(core),
            `GEN-2: ${tree} — a crashed generation must be able to say so (a throwing worker registers no listeners)`);
        assert.ok(/mdWriteGenerationEnd\('error: ' \+ mdErrorText\(e && \(e\.message \|\| e\.error\)\)\)/.test(core)
            && /mdWriteGenerationEnd\('error: ' \+ mdErrorText\(e && e\.reason\)\)/.test(core),
            `GEN-2: ${tree} — both crash paths must carry the error text`);
        // Wiring: the record is useless unless the next start reads it and the
        // marker ships it.
        assert.ok(/mdGenEndLabel\(prevStart, r && r\[MD_GEN_END_KEY\] \? r\[MD_GEN_END_KEY\] : null\)/.test(cutFnFrom(core, 'mdRecordWorkerStart')),
            `GEN-2: ${tree} — the next start must attribute the previous end`);
        assert.ok(/function mdNextGenerationEnds\(prev, prevEnds, prevReason\)/.test(core)
            && /workerStartEnds = mdNextGenerationEnds\(prev, prevEnds, prevReason\)/.test(cutFnFrom(core, 'mdRecordWorkerStart')),
            `GEN-2: ${tree} — the reasons array must stay PARALLEL to the starts array (and that rule must be a pure, testable function)`);
        // The misalignment SHIPPED once: a plain `prevEnds.concat([prevReason, null])`
        // gave every start two slots, and the live 22:56 log printed the only
        // recorded reason on gen 3 while it belonged to gen 1.
        assert.ok(!/prevEnds\.concat\(\[prevReason, null\]\)/.test(cutFnFrom(core, 'mdRecordWorkerStart')),
            `GEN-2 REGRESSION: ${tree} — the off-by-one concat must not come back (it puts a fact on the wrong generation)`);
        assert.ok(/const aligned = ends\.length === starts\.length;/.test(cutFnBalanced(tab, 'mdWorkerStartLines'))
            && /\(aligned && ends\[i\]\) \? ', ended: '/.test(cutFnBalanced(tab, 'mdWorkerStartLines')),
            `GEN-2: ${tree} — a misaligned pair must print NO tokens (a token on the wrong generation is a lie)`);
        assert.ok(/ends: workerStartEnds\.slice\(\),/.test(cutFnFrom(core, 'workerMarker')),
            `GEN-2: ${tree} — the worker marker must ship the end reasons (the log is what we read)`);
        // Renderer: the token per generation, and the CORRECTED reading note — the
        // old one called `lived` a lifetime, which the 3 s gaps disproved.
        assert.ok(/ended: ' \+ ends\[i\]/.test(cutFnFrom(tab, 'mdWorkerStartLines')),
            `GEN-2: ${tree} — each dead generation must print why it ended`);
        assert.ok(/upper bound on the lifetime/.test(cutFnFrom(tab, 'mdWorkerStartLines')),
            `GEN-2: ${tree} — the block must say that "lived" is a start-to-start bound, not a lifetime`);
        assert.ok(!/lived ~30s was terminated by the idle timer/.test(cutFnFrom(tab, 'mdWorkerStartLines')),
            `GEN-2 REGRESSION: ${tree} — "~30 s = idle kill" must not come back (3 s gaps in the 22:40 log disprove it)`);
        assert.ok(/if \(!sawEnd\)/.test(cutFnFrom(tab, 'mdWorkerStartLines')),
            `GEN-2: ${tree} — a log with no recorded ends (older worker) must say so instead of staying silent`);

        // --- EXECUTION: the attribution rule on hostile records ---------------
        const label = new Function(`${cutFnFrom(core, 'mdGenEndLabel')}\nreturn mdGenEndLabel;`)();
        assert.strictEqual(label(0, { at: 5, reason: 'suspend' }), null,
            `GEN-2: ${tree} — the first start of a browser session has no predecessor to explain`);
        assert.strictEqual(label(1000, { at: 1500, reason: 'suspend' }), 'suspend',
            `GEN-2: ${tree} — a suspension answered by the dying worker is a fact`);
        assert.strictEqual(label(1000, { at: 1500, reason: 'error: boom' }), 'error: boom',
            `GEN-2: ${tree} — a crash must carry its message`);
        assert.strictEqual(label(1000, { at: 1500, reason: 'error: ' + 'x'.repeat(300) }).length, 80,
            `GEN-2: ${tree} — a page/worker error string must be clipped before it reaches the log`);
        // The staleness check: a record from an EARLIER generation must never be
        // attributed to this one, or the log invents a cause for an abrupt kill.
        assert.strictEqual(label(2000, { at: 1500, reason: 'suspend' }), 'abrupt',
            `GEN-2: ${tree} — a record PREDATING the previous start belongs to an earlier generation`);
        assert.strictEqual(label(1000, null), 'abrupt',
            `GEN-2: ${tree} — a generation that left no word is 'abrupt', never a guess`);
        assert.strictEqual(label(1000, { at: 1500, reason: 'nonsense' }), 'abrupt',
            `GEN-2: ${tree} — an unknown reason is not a claim`);
        assert.strictEqual(label(1000, 'garbage'), 'abrupt');
        assert.strictEqual(label(1000, { reason: 'suspend' }), 'abrupt',
            `GEN-2: ${tree} — a record without a timestamp cannot be placed in time`);

        // --- EXECUTION: the parallel-array rule -------------------------------
        // Parity is the whole point: one slot per start, in order.
        const nextEnds = new Function(`${cutFnFrom(core, 'mdNextGenerationEnds')}\nreturn mdNextGenerationEnds;`)();
        assert.deepStrictEqual(nextEnds([], [], null), [null],
            `GEN-2: ${tree} — the first start of a browser session adds one slot, not two`);
        assert.deepStrictEqual(nextEnds([1], [null], 'suspend'), ['suspend', null],
            `GEN-2: ${tree} — the previous generation's slot is FILLED at the next start, not appended after`);
        assert.deepStrictEqual(nextEnds([1, 2], ['suspend', null], 'abrupt'), ['suspend', 'abrupt', null],
            `GEN-2: ${tree} — ends[i] must answer for starts[i], one to one`);
        assert.deepStrictEqual(nextEnds([1, 2], [], 'error: x'), [null, 'error: x', null],
            `GEN-2: ${tree} — a missing stored entry must not shift the rest onto other generations`);
        assert.deepStrictEqual(nextEnds([1, 2], [null, 5], 'suspend'), [null, 'suspend', null],
            `GEN-2: ${tree} — a non-string stored entry is not a reason`);
        assert.strictEqual(nextEnds([1, 2], ['a', null], 'b').length, 3,
            `GEN-2: ${tree} — parity is an invariant, not a coincidence`);
        assert.strictEqual(nextEnds(new Array(30).fill(1), new Array(30).fill('suspend'), 'suspend').length, 24,
            `GEN-2: ${tree} — the array is capped like the starts array`);

        // --- EXECUTION: the live 22:40 list (9 generations, 3s..257s) ---------
        const render = new Function(`${cutFnBalanced(tab, 'fmtTs')}
${cutFnBalanced(tab, 'mdWorkerStartLines')}
return mdWorkerStartLines;`)();
        const T = (m, s) => Date.UTC(2026, 8, 13, 22, m, s);
        const starts = [T(32, 49), T(37, 6), T(37, 38), T(37, 41), T(37, 46), T(38, 47), T(39, 1), T(40, 1), T(40, 6)];
        const text = render({
            start: T(40, 6), gen: 9, starts,
            ends: ['suspend', 'abrupt', 'abrupt', 'abrupt', 'abrupt', 'abrupt', 'abrupt', 'suspend', null]
        }).join('\n');
        assert.ok(/gen 2: .*lived 32s, ended: abrupt\)/.test(text),
            `GEN-2: ${tree} — the live list must print the token next to the number`);
        assert.ok(/gen 8: .*ended: suspend\)/.test(text),
            `GEN-2: ${tree} — a suspension-answered generation must read as such`);
        assert.ok(/gen 9: .*still live/.test(text) && !/gen 9: .*ended:/.test(text),
            `GEN-2: ${tree} — the answering generation has no end and must not be given one`);
        const noEnds = render({ start: 1, gen: 1, starts: [1000, 2000] }).join('\n');
        // `/ended: /` with the comma is the per-generation TOKEN; the reading note
        // itself mentions `ended:` in prose and must not satisfy this lock.
        assert.ok(!/, ended: /.test(noEnds) && /No end reason recorded/.test(noEnds),
            `GEN-2: ${tree} — an old worker (no ends) must produce no invented tokens and say so`);
        // The 22:56 log's OWN shape: 5 starts, 10 slots, one reason. It printed
        // that reason on gen 3 (belonging to gen 1). Now it must print nothing.
        const misaligned = render({
            start: 1, gen: 5, starts
            : [1, 2, 3, 4, 5], ends: [null, null, 'abrupt', null, 'suspend', null, 'error: b', null, null, null]
        }).join('\n');
        assert.ok(!/, ended: /.test(misaligned) && /are\s*\n?\s*NOT aligned|NOT aligned/.test(misaligned),
            `GEN-2: ${tree} — a misaligned list must print no tokens and say why (the live 22:56 bug)`);
    }

    console.log('md-unit-smoke: generation-end (GEN-2) locks hold in both trees');
}

// ===========================================================================
// 2026-09-14 — GEN-3: the end of a generation is not observable from inside it.
// The live 23:08 log had FIVE generations in a row end 'abrupt' (no onSuspend, no
// error, or an async write cut off), so asking the dying worker cannot work. The
// answer has to come from a fact recorded WHILE it was alive: the snapshot it
// already writes carries the moment it was written, and the recovering worker
// turns that into "how long before my start was it last seen doing something".
// Read ONE-SIDED — only a small value proves anything.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    const tabTexts = {};

    for (const tree of trees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const tab = readNorm(tree, 'options/download-progress.js');
        tabTexts[tree] = tab;

        assert.ok(/activeAt: Date\.now\(\),/.test(cutFnFrom(core, 'mdBuildSnapshot')),
            `GEN-3: ${tree} — the snapshot must carry the moment it was written (the last known sign of life)`);
        assert.ok(/activeGapMs: snap\.activeAt \? Math\.max\(0, workerStartMs - snap\.activeAt\) : null,/.test(cutFnFrom(core, 'mdApplySnapshot')),
            `GEN-3: ${tree} — the recovering worker must turn it into a gap, and must tolerate an older snapshot (no field)`);
        assert.ok(/function mdActivityGapText\(gapMs\)/.test(tab)
            && /mdActivityGapText\(rc\.activeGapMs\)/.test(tab),
            `GEN-3: ${tree} — the Saved Log must print it (a builder nobody calls is dead code)`);
        // The rendering is deliberately one-sided: a small gap disproves an idle
        // kill, a large one proves nothing. Over-claiming here would recreate
        // exactly the defect this whole line of work exists to remove.
        assert.ok(/NOT an idle kill/.test(cutFnBalanced(tab, 'mdActivityGapText'))
            && /upper bound only/.test(cutFnBalanced(tab, 'mdActivityGapText')),
            `GEN-3: ${tree} — the text must say which side proves what`);
        assert.ok(!/proves.*idle kill|means it was idle/i.test(cutFnBalanced(tab, 'mdActivityGapText')),
            `GEN-3 REGRESSION: ${tree} — a long gap must never be presented as an idle kill`);

        // --- EXECUTION -------------------------------------------------------
        const gapText = new Function(`${cutFnBalanced(tab, 'mdActivityGapText')}\nreturn mdActivityGapText;`)();
        assert.ok(/NOT an idle kill/.test(gapText(2000)),
            `GEN-3: ${tree} — activity 2s before the replacement disproves an idle kill`);
        assert.ok(/NOT an idle kill/.test(gapText(0)),
            `GEN-3: ${tree} — a replacement right on top of activity is the same case`);
        assert.ok(/upper bound only/.test(gapText(60000)) && !/NOT an idle kill/.test(gapText(60000)),
            `GEN-3: ${tree} — a long gap is inconclusive, and must read that way`);
        assert.ok(!/idle kill/.test(gapText(30000)),
            `GEN-3: ${tree} — the boundary case must NOT claim an idle kill either`);
        // A snapshot from an older build has no `activeAt`, and an old worker
        // ships no `activeGapMs`: the line must vanish, not print "null".
        assert.strictEqual(gapText(null), '');
        assert.strictEqual(gapText(undefined), '');
        assert.strictEqual(gapText(NaN), '');
        assert.strictEqual(gapText(-5), '');
        assert.strictEqual(gapText('nonsense'), '');
    }

    assert.strictEqual(
        cutFnBalanced(tabTexts['src-mv3-overlay-firefox'], 'mdActivityGapText').replace(/\r\n/g, '\n'),
        cutFnBalanced(tabTexts['src-mv3-overlay'], 'mdActivityGapText').replace(/\r\n/g, '\n'),
        'GEN-3: the gap renderer must be a copy, not a fork (both trees)');

    console.log('md-unit-smoke: last-activity (GEN-3) locks hold in both trees');
}

console.log('md-unit-smoke: dedup contract (fileKey == _normalizeUrlKey) holds in both trees');

// ===========================================================================
// 2026-09-14 — GEN-4: what the dead generation still had open.
// Every generation in the 23:08 and 23:24 logs ended 'abrupt' (no onSuspend, no
// error) while the last one had been active ONE SECOND before its replacement,
// i.e. they were KILLED while working, not stopped for being idle. Chrome
// documents exactly two kills of that kind, both about requests that never
// finish: "a single request taking longer than 5 minutes" and "a fetch()
// response taking more than 30 seconds to arrive". A dying worker cannot answer
// for itself, so the age of its oldest open request is recorded in the snapshot
// it already writes, and reported by the worker that takes over. Read
// ONE-SIDED, like GEN-3: a small number EXCLUDES a hung request; a large one is
// only consistent with the documented kill.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    const tabTexts = {};

    for (const tree of trees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const tab = readNorm(tree, 'options/download-progress.js');
        const bg = readNorm(tree, 'background/service.js');
        tabTexts[tree] = tab;

        // --- wiring ---------------------------------------------------------
        assert.ok(/inflight: mdInflightList\(\),/.test(cutFnFrom(core, 'mdBuildSnapshot')),
            `GEN-4: ${tree} — the snapshot must carry what is still in flight`);
        assert.ok(/inflight: mdInflightDeathInfo\(snap, workerStartMs\),/.test(cutFnFrom(core, 'mdApplySnapshot')),
            `GEN-4: ${tree} — and the worker that takes over must turn it into the death report`);
        assert.ok(/function mdInflightStart\(kind, url, capMs\)/.test(core)
            && /mdInflightStart\('HEAD', task\.url, headMs\)/.test(core)
            && /mdInflightStart\('GET', task\.url, getMs\)/.test(core)
            && /mdInflightStart\('validate', absUrl, timeout\)/.test(core),
            `GEN-4: ${tree} — every long-running SW fetch must register itself`);
        assert.ok(/function mdInflightEnd\(id\)/.test(core)
            && (core.match(/mdInflightEnd\(/g) || []).length >= 5,
            `GEN-4: ${tree} — and deregister on every exit path (a leaked entry lies forever)`);
        // The two requests that had NO cap at all — both upstream paths, both
        // reached in the DOWNLOAD/resolve phase, i.e. exactly where a hang kills
        // the worker mid-session.
        assert.ok(/signal: controller\.signal \}\)/.test(cutFnFrom(bg, 'getFilenameFromHeaders'))
            && /setTimeout\(\(\) => controller\.abort\(\), MD_FILENAME_HEAD_MS\)/
                .test(cutFnFrom(bg, 'getFilenameFromHeaders')),
            `GEN-4: ${tree} — the filename HEAD must be bounded (an unbounded fetch is a documented kill)`);
        assert.ok(/signal: resolveController\.signal,/.test(bg)
            && /setTimeout\(\(\) => resolveController\.abort\(\), MD_RESOLVE_FETCH_MS\)/.test(bg)
            && /mdResolveSettled\(\)/.test(bg),
            `GEN-4: ${tree} — the sieve resolver fetch must be bounded too, and must deregister`);
        assert.ok(/function mdInflightDeathLines\(info\)/.test(tab)
            && /mdInflightDeathLines\(rc\.inflight\)/.test(tab),
            `GEN-4: ${tree} — the Saved Log must print it (a builder nobody calls is dead code)`);

        // The wording may never upgrade "consistent with" into "proof" — that is
        // the exact class of error this line of work removes.
        const linesSrc = cutFnBalanced(tab, 'mdInflightDeathLines');
        assert.ok(/too short for any request timeout/.test(linesSrc)
            && /not proof/.test(linesSrc) && !/proves/.test(linesSrc),
            `GEN-4: ${tree} — the text must say which side proves what, and claim nothing more`);

        // --- EXECUTION ------------------------------------------------------
        const info = new Function(`${cutFnFrom(core, 'mdInflightDeathInfo')}\nreturn mdInflightDeathInfo;`)();
        const inflightLines = new Function(`${cutFnBalanced(tab, 'mdInflightDeathLines')}\nreturn mdInflightDeathLines;`)();
        const one = (startedAt, capMs) => ({ inflight: [{ kind: 'HEAD', url: 'cdn.example.com/x.jpg', startedAt, capMs }] });

        // Young request: the kill was NOT a request timeout. Decisive, so it must
        // be stated.
        const young = info(one(10000, 8000), 12000);
        assert.strictEqual(young.oldestMs, 2000);
        assert.ok(/too short for any request timeout/.test(inflightLines(young)[0], 'young'));
        // Old request: consistent with the documented kill and nothing more.
        const old = info(one(1000, 8000), 1000 + 62000);
        assert.strictEqual(old.oldestMs, 62000);
        assert.strictEqual(old.capMs, 8000);
        assert.ok(/^oldest SW request still open when that generation went silent: 62s \(HEAD cdn\.example\.com\/x\.jpg, own cap 8s\)/
            .test(inflightLines(old)[0]), 'old: the line must name the age, kind and cap');
        assert.ok(/not proof/.test(inflightLines(old)[0]) && !/NOT an idle kill|proves/.test(inflightLines(old)[0]),
            'old: an upper bound must never be printed as proof');
        // The oldest entry wins, whatever the order in the snapshot.
        assert.strictEqual(info({ inflight: [
            { kind: 'GET', startedAt: 5000, capMs: 0 },
            { kind: 'HEAD', startedAt: 1000, capMs: 0 }
        ] }, 8000).kind, 'HEAD');
        // Nothing in flight is a FACT, and it is printed (that is the whole point
        // of one-sided reporting) — with the snapshot, not a cause, as its claim.
        const none = info({ inflight: [] }, 5000);
        assert.strictEqual(none.count, 0);
        assert.ok(/no SW request was in flight/.test(inflightLines(none)[0])
            && !/cause/.test(inflightLines(none)[0]),
            'empty: report the fact, not a cause');
        // Older builds / unreadable input print nothing at all.
        assert.strictEqual(info(null, 1), null);
        assert.strictEqual(info({}, 1), null);
        assert.strictEqual(info({ inflight: [] }, NaN), null);
        assert.strictEqual(info({ inflight: [{ startedAt: 'nope' }] }, 5000), null);
        assert.deepStrictEqual(inflightLines(null), []);
        assert.deepStrictEqual(inflightLines(undefined), []);
        assert.deepStrictEqual(inflightLines('nonsense'), []);
        assert.deepStrictEqual(inflightLines({}), []);
    }

    // A copy, not a fork: the two trees carry byte-identical renderers.
    assert.strictEqual(
        cutFnBalanced(tabTexts['src-mv3-overlay-firefox'], 'mdInflightDeathLines').replace(/\r\n/g, '\n'),
        cutFnBalanced(tabTexts['src-mv3-overlay'], 'mdInflightDeathLines').replace(/\r\n/g, '\n'),
        'GEN-4: the in-flight renderer must be a copy, not a fork (both trees)');

    console.log('md-unit-smoke: open-request-at-death (GEN-4) locks hold in both trees');
}

// ===========================================================================
// 2026-09-14 — SESSION STATUS (the after-scan tail).
// The walk ends long before the WORK does: the live log 2026-09-14 07:35
// measured 319.4 s of filtering/downloading after the page's panel had faded
// out, and the owner could not tell "still running" from "finished", could not
// see the two background restarts that happened inside it, and could not know
// whether closing the tab was safe. The panel now lives through the tail, fed by
// ONE compact poll a second (counters, never the row list) with a backoff and a
// give-up, and a second scan asks before it cancels a running queue.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    const contentTexts = {}, tabTexts = {};

    // Object-literal methods (PVI.xxx: function () {}) — brace-balanced.
    const cutMethod = (source, name) => {
        const start = source.indexOf(`        ${name}: function (`);
        assert.ok(start >= 0, `method ${name} not found`);
        let depth = 0;
        for (let j = source.indexOf('{', start); j < source.length; j++) {
            const ch = source[j];
            if (ch === '{') depth++;
            else if (ch === '}') {
                depth--;
                if (depth === 0) return source.slice(start, j + 1);
            }
        }
        throw new Error(`unbalanced braces while extracting ${name}`);
    };

    for (const tree of trees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const init = readNorm(tree, 'mass-download/service-init.js');
        const content = readNorm(tree, 'content/content.js');
        const tab = readNorm(tree, 'options/download-progress.js');
        contentTexts[tree] = content;
        tabTexts[tree] = tab;

        // --- the phase has ONE owner: the worker ------------------------------
        const phaseSrc = cutFnFrom(core, 'mdSessionPhase');
        for (const p of ['scan', 'tail', 'done', 'canceled', 'none']) {
            assert.ok(phaseSrc.includes(`'${p}'`),
                `STATUS: ${tree} — mdSessionPhase must be able to report '${p}'`);
        }
        assert.ok(/phase: phase/.test(cutFnFrom(core, 'handleGetDownloadStatus')),
            `STATUS: ${tree} — the poll answer must carry the phase (the page must not re-derive it)`);

        // --- the poll must never pull the row list ----------------------------
        const gds = cutFnFrom(core, 'handleGetDownloadStatus');
        assert.ok(/if \(!msg\.compact\) payload\.items = serializeAllProgress\(true\);/.test(gds),
            `STATUS: ${tree} — compact answers must skip serializeAllProgress: a per-second row serialization is the one cost this feature may not add`);
        assert.ok(/if \(msg\.compact\) \{/.test(gds) && /payload\.outcomes = mdOutcomeCounts\(\);/.test(gds)
            && /payload\.current = mdCurrentItemText\(\);/.test(gds),
            `STATUS: ${tree} — counters and the running file ride in the compact answer`);
        assert.ok(/payload\.summary = mdSessionSummary\(\);/.test(gds),
            `STATUS: ${tree} — terminal phases must carry the real totals`);
        // The summary's elapsed time is the RUN's wall-clock start, not the
        // recovering worker's: mdApplySnapshot re-keys sessionStartTime on every
        // restart (the progress tab needs that), so using it would silently drop
        // all pre-restart time from the banner total. Execute the real functions.
        const summaryFn = new Function(
            'mdSessionOutcomes', 'mdRunOrigin', 'mdRecoveredInfo', 'sessionStartTime', 'userCanceled', 'Date',
            `${cutFnFrom(core, 'mdSessionOriginMs')}\n${cutFnFrom(core, 'mdSessionSummary')}\nreturn mdSessionSummary;`
        );
        const restoredSummary = summaryFn(
            { completed: 1, failed: 0, skipped: 0, canceled: 0 },
            1000, { sessionStart: 1000 }, 5000, false, { now: () => 61000 }
        )();
        assert.strictEqual(restoredSummary.elapsedSec, 60,
            `STATUS: ${tree} — elapsedSec must use the run origin after a restart, not the re-keyed worker start`);
        const freshSummary = summaryFn(
            { completed: 0, failed: 0, skipped: 0, canceled: 0 },
            0, null, 5000, false, { now: () => 61000 }
        )();
        assert.strictEqual(freshSummary.elapsedSec, 56,
            `STATUS: ${tree} — a fresh session still measures elapsed from its own start`);
        // Comments are stripped first: the explanation next to the guard names the
        // function on purpose, and a lock that trips on its own documentation is
        // noise, not protection.
        const gdsCode = gds.replace(/^\s*\/\/.*$/gm, '');
        const GUARD = 'if (!msg.compact) payload.items = serializeAllProgress(true);';
        const afterGuard = gdsCode.slice(gdsCode.indexOf(GUARD) + GUARD.length);
        assert.ok(!/serializeAllProgress/.test(afterGuard),
            `STATUS REGRESSION: ${tree} — no second serializeAllProgress call may sneak into the poll path`);

        // --- the outcome ledger ------------------------------------------------
        assert.ok(/function mdNoteOutcome\(url, status\)/.test(core),
            `STATUS: ${tree} — the ledger needs its single writer`);
        assert.ok(/mdNoteOutcome\(url, status\);/.test(cutFnFrom(core, 'updateDownloadProgress')),
            `STATUS: ${tree} — every row transition must feed the ledger (updateDownloadProgress is the single funnel)`);
        assert.ok(/function mdResetOutcomes\(\)/.test(core)
            && /mdResetOutcomes\(\);/.test(cutFnFrom(core, 'resetMassDownloadSession')),
            `STATUS: ${tree} — a new session starts a clean ledger`);
        assert.ok(/var MD_OUTCOME_KEYS/.test(init) && /mdSessionOutcomes\[k\] = 0;/.test(init),
            `STATUS: ${tree} — the ledger shape has ONE definition (the row-cap lock forbids the literal)`);
        assert.ok(/outcomes: \{/.test(cutFnFrom(core, 'mdBuildSnapshot')),
            `STATUS: ${tree} — the ledger must survive a worker restart (the rows cannot: they are capped)`);
        const apply = cutFnFrom(core, 'mdApplySnapshot');
        assert.ok(/mdOutcomeCount\(oc\.completed\)/.test(apply) && /mdOutcomeCount\(oc\.failed\)/.test(apply),
            `STATUS: ${tree} — restored ledger numbers are re-validated, never trusted`);
        assert.ok(/else mdNoteOutcome\(row\.url, status\);/.test(apply),
            `STATUS: ${tree} — a row this restore just failed (volatile) is a NEW outcome and must be counted`);
        assert.ok(/summary: mdSessionSummary\(\)/.test(core),
            `STATUS: ${tree} — allDownloadsComplete must carry the totals (it was a five-second line with none)`);
        const cur = cutFnFrom(core, 'mdCurrentItemText');
        assert.ok(/e\.status !== 'downloading'\) continue;/.test(cur) && !/'(pending|filtering)'/.test(cur),
            `STATUS: ${tree} — "now: X" may not name a queued or filtering item as if it were running`);

        // --- content: the panel lives through the tail -------------------------
        assert.ok((content.match(/PVI\.mdEnterTail\(finalMessage\);/g) || []).length === 2,
            `STATUS: ${tree} — BOTH scan-end paths (direct and groups) must hand the panel to the tail`);
        const enterTail = cutMethod(content, 'mdEnterTail');
        assert.ok(/downloadAllAudioEl\.pause\(\)/.test(enterTail),
            `STATUS: ${tree} — the audio keep-awake belongs to the WALK and must stop when it ends`);
        assert.ok(/PVI\.mdPollSessionStatus\(true\);/.test(enterTail),
            `STATUS: ${tree} — the panel must hand over to the poll instead of fading out`);
        const poll = cutMethod(content, 'mdPollSessionStatus');
        assert.ok(/doc\.addEventListener\('visibilitychange', PVI\.mdForceStatusTick\);/.test(poll)
            && /mdSessionVisibilityHooked/.test(poll),
            `STATUS: ${tree} — a throttled background tab must refresh the moment it becomes visible, and hook once`);
        const tick = cutMethod(content, 'mdSessionTick');
        assert.ok(/cmd: 'getDownloadStatus', compact: true/.test(tick),
            `STATUS: ${tree} — the panel must poll the COMPACT answer`);
        assert.ok(/MD_STATUS_BACKOFF_AFTER_MS/.test(tick) && /MD_STATUS_GIVE_UP_MS/.test(tick)
            && /mdStopSessionPoll\(\);/.test(tick),
            `STATUS: ${tree} — identical answers must back off and then stop (an unlimited 1 Hz poll is not allowed)`);
        assert.ok(/Downloads continue in the background\./.test(tick),
            `STATUS: ${tree} — giving up must say the work still runs`);
        assert.ok(/typeof pendingRequest\.catch === 'function'/.test(tick),
            `STATUS: ${tree} — the tick must not leave an unhandled rejection`);
        const render = cutMethod(content, 'mdRenderSessionStatus');
        assert.ok(/phase === 'done' \|\| phase === 'canceled'/.test(render) && /mdStopSessionPoll\(\)/.test(render),
            `STATUS: ${tree} — terminal phases stop the poll`);
        assert.ok(/resp\.worker\.recovered/.test(render) && /mdSessionPollGen/.test(render),
            `STATUS: ${tree} — a background restart must be reported, including one that happened during the walk`);
        assert.ok(/_mdTabSafeToClose\(resp\.pending, resp\.phase\)/.test(render)
            && /Now this tab can be closed\./.test(render) && /Do not close this tab yet!/.test(render),
            `STATUS: ${tree} — the panel must answer "can I close this tab" both ways`);
        assert.ok(!/hint:/.test(render) && !/Do not close this tab yet:/.test(render),
            `STATUS: ${tree} — the warning already says it; no duplicate close hint`);
        // 2026-11-29: "Safe to close" during the WALK was a lie — the walk
        // itself lives in this page. Execute the predicate.
        const safeFn = new Function(`
${cutVarFn(content, '_mdCount')}
${cutVarFn(content, '_mdTabSafeToClose')}
return _mdTabSafeToClose;`)();
        const emptyPending = { queued: 0, filtering: 0, downloading: 0, retries: 0 };
        assert.strictEqual(safeFn(emptyPending, 'scan'), false,
            `STATUS: ${tree} — the tab is NOT safe to close while the walk runs`);
        assert.strictEqual(safeFn(emptyPending, 'tail'), true,
            `STATUS: ${tree} — an idle tail is safe to close`);
        assert.strictEqual(safeFn({ ...emptyPending, downloading: 2 }, 'tail'), true,
            `STATUS: ${tree} — active browser downloads do not need the page`);
        assert.strictEqual(safeFn({ ...emptyPending, queued: 2 }, 'tail'), false,
            `STATUS: ${tree} — a non-empty queue is not safe`);
        assert.strictEqual(safeFn(null, 'scan'), false,
            `STATUS: ${tree} — a missing pending block is never a green light`);
        // A worker that just spawned answers 'none' for a few hundred ms, before
        // mdRestoreSession (400 ms timer) picks the session up. Declaring it dead
        // there would stop the watch on a healthy run.
        const noneBranch = render.slice(render.indexOf("phase !== 'tail' && phase !== 'scan'"),
            render.indexOf('// A pending question owns the panel'));
        assert.ok(noneBranch.length > 0 && /Waiting for the background worker/.test(noneBranch)
            && !/mdStopSessionPoll/.test(noneBranch),
            `STATUS: ${tree} — a 'none' answer must WAIT for the restore, never declare the session dead`);
        assert.ok(/if \(PVI\.mdSessionConfirmShown\) return;/.test(render),
            `STATUS: ${tree} — a displayed question must own the panel (a poll tick would wipe its button)`);

        // --- content: a second scan asks first ---------------------------------
        const startAll = cutMethod(content, 'mdStartDownloadAll');
        assert.ok(/cmd: 'getDownloadStatus', compact: true/.test(startAll)
            && /phase !== 'tail' && phase !== 'scan'/.test(startAll),
            `STATUS: ${tree} — starting a scan must ask the worker what is still running`);
        assert.ok(/Start over \(cancel the rest\)/.test(startAll) && /Files already downloaded are kept\./.test(startAll),
            `STATUS: ${tree} — the confirmation must say what is cancelled and what is kept`);
        assert.ok(/PVI\.mdStartDownloadAll\(doc\);/.test(content),
            `STATUS: ${tree} — the hotkey must use the gated start`);
        // 2026-09-21: this lock pinned `d.sender` and so CERTIFIED the bug — it
        // checked the sending side of the handoff while the receiving side
        // (`onMessage: function (d)`) never declared the names, and the button
        // died with "sendResponse is not defined" (see the FIX-1 locks above,
        // which check both ends).
        assert.ok(/PVI\.mdStartDownloadAll\(doc, sendResponse, sender\)/.test(content),
            `STATUS: ${tree} — and so must the popup path`);
        assert.ok(!/PVI\.downloadAll\(doc\);\n\s+pv = true;/.test(content),
            `STATUS REGRESSION: ${tree} — the hotkey must not bypass the confirmation`);
        assert.ok(/PVI\.mdStopSessionPoll\(\);\n\s+PVI\.mdSessionPollNote = '';/.test(content),
            `STATUS: ${tree} — a new scan owns the panel again (two writers on one element)`);

        // --- the tab: the run's real totals ------------------------------------
        assert.ok(/getElementById\('sessionSummary'\)/.test(tab) && /mdSessionSummaryText\(summary\)/.test(tab),
            `STATUS: ${tree} — the tab must print the run's totals, not only the capped grid`);
        assert.ok(/if \(request\.summary\) updateSessionSummary\(request\.summary\);/.test(tab),
            `STATUS: ${tree} — allDownloadsComplete must render the summary`);
        assert.ok(/if \(response\.summary\) updateSessionSummary\(response\.summary\);/.test(tab),
            `STATUS: ${tree} — so must a refresh after the run (the totals outlive the tab)`);
        assert.ok(/clearSessionSummary\(\);/.test(tab),
            `STATUS: ${tree} — and the next run clears it (stale totals beside new counters read as corruption)`);

        // --- EXECUTION: the phase ----------------------------------------------
        const phaseFn = new Function(`${phaseSrc}\nreturn function (state) {
            userCanceled = !!state.canceled;
            contentScanDone = !!state.contentScanDone;
            scanInProgress = !!state.scanInProgress;
            filterQueue = []; downloadQueue = [];
            activeFilters = state.activeFilters || 0;
            activeDownloads = state.activeDownloads || 0;
            activeRefererRetries = state.retries || 0;
            mdHeldPending = !!state.heldPending;
            for (let i = 0; i < (state.queued || 0); i++) downloadQueue.push({});
            return mdSessionPhase();
        };`)();
        assert.strictEqual(phaseFn({ canceled: true, scanInProgress: true }), 'canceled',
            `STATUS: ${tree} — a cancel wins over every other phase`);
        assert.strictEqual(phaseFn({ scanInProgress: true }), 'scan',
            `STATUS: ${tree} — a walk in progress is 'scan'`);
        assert.strictEqual(phaseFn({ contentScanDone: true, activeDownloads: 2 }), 'tail',
            `STATUS: ${tree} — the walk is over, a download is running: 'tail'`);
        assert.strictEqual(phaseFn({ contentScanDone: true, queued: 5 }), 'tail',
            `STATUS: ${tree} — a non-empty queue is 'tail'`);
        assert.strictEqual(phaseFn({ contentScanDone: true, retries: 1 }), 'tail',
            `STATUS: ${tree} — a referer retry is 'tail' (the page is still needed)`);
        assert.strictEqual(phaseFn({ contentScanDone: true, heldPending: true }), 'tail',
            `STATUS: ${tree} — held album images are still work: the session is not 'done'`);
        assert.strictEqual(phaseFn({ contentScanDone: true }), 'done',
            `STATUS: ${tree} — the walk is over and nothing is left: 'done'`);
        assert.strictEqual(phaseFn({}), 'none',
            `STATUS: ${tree} — no session at all is 'none'`);

        // --- EXECUTION: the ledger moves, it does not count ---------------------
        const termSrc = (core.match(/var MD_TERMINAL_STATUSES = \{[^}]*\};/) || [''])[0];
        assert.ok(termSrc, `STATUS: ${tree} — the terminal status set must exist`);
        const ledger = new Function(`
            ${termSrc}
            var mdOutcomeByUrl = new Map();
            var mdSessionOutcomes = {};
            ['completed', 'failed', 'skipped', 'canceled'].forEach(function (k) { mdSessionOutcomes[k] = 0; });
            ${cutFnFrom(core, 'mdNoteOutcome')}
            return { note: mdNoteOutcome, outcomes: mdSessionOutcomes, byUrl: mdOutcomeByUrl };`)();
        ledger.note('u1', 'completed');
        assert.strictEqual(ledger.outcomes.completed, 1,
            `STATUS: ${tree} — a completion is one outcome`);
        ledger.note('u1', 'completed');
        assert.strictEqual(ledger.outcomes.completed, 1,
            `STATUS: ${tree} — the same terminal write twice must not count twice`);
        ledger.note('u1', 'failed');
        assert.strictEqual(ledger.outcomes.failed, 1, `STATE: ${tree} — a retry failure moves the item`);
        assert.strictEqual(ledger.outcomes.completed, 0, `STATUS: ${tree} — and leaves the old bucket empty`);
        ledger.note('u1', 'downloading');
        assert.strictEqual(ledger.outcomes.failed, 0,
            `STATUS: ${tree} — a retry re-opens the item: no outcome yet`);
        ledger.note('u1', 'completed');
        assert.strictEqual(ledger.outcomes.completed, 1, `STATUS: ${tree} — the recovered download counts once`);
        assert.strictEqual(ledger.outcomes.failed, 0, `STATUS: ${tree} — and its old failure is gone`);
        ledger.note('', 'completed');
        assert.strictEqual(ledger.outcomes.completed, 1, `STATUS: ${tree} — an empty url is not an outcome`);
        ledger.note('u2', 'pending');
        assert.strictEqual(ledger.outcomes.completed, 1,
            `STATUS: ${tree} — a plain queue write changes nothing`);
    }

    // --- EXECUTION: the panel's text builders ----------------------------------
    const contentOf = (tree) => contentTexts[tree];
    const helperFactory = (tree) => {
        const c = contentOf(tree);
        return new Function(`
            ${cutVarFn(c, '_mdCount')}
            ${cutVarFn(c, '_mdStatusColor')}
            ${cutVarFn(c, '_mdTailCounterParts')}
            ${cutVarFn(c, '_mdTailCounters')}
            ${cutVarFn(c, '_mdTabSafeToClose')}
            ${cutVarFn(c, '_mdDurationText')}
            ${cutVarFn(c, '_mdSummaryText')}
            ${cutVarFn(c, '_mdStatusKey')}
            ${cutVarFn(c, '_mdRestartNoteText')}
            return { _mdCount, _mdStatusColor, _mdTailCounterParts, _mdTailCounters, _mdTabSafeToClose, _mdSummaryText, _mdStatusKey, _mdRestartNoteText };`)();
    };
    for (const tree of trees) {
        const h = helperFactory(tree);
        // Counters only: no denominator, no ETA — the owner's rule.
        // UNITS ARE PART OF THE NUMBER (owner report 2026-09-21: "что считается за
        // failed, почему такое большое число"): `downloaded` counts FILES saved,
        // `failed` counts ITEMS whose every candidate 404'd — one preview is one
        // item even when its chain tried nine URLs. The bare numbers hid that, and
        // 37 files beside 37 failures over 42 previews read as a broken counter.
        assert.strictEqual(
            h._mdTailCounters({ completed: 34, failed: 2 }, { filtering: 0, downloading: 3, queued: 12, retries: 0 }),
            'Downloaded 34 file(s) · 2 item(s) failed · 3 active · 12 queued',
            `STATUS: ${tree} — the tail line is counters with their units, nothing else`);
        assert.ok(!/of \d|ETA|remaining|~/.test(h._mdTailCounters({ completed: 1 }, { queued: 1 })),
            `STATUS: ${tree} — no estimate may appear in the tail line`);
        assert.strictEqual(h._mdTailCounters(null, null), '',
            `STATUS: ${tree} — an empty answer renders an empty line, not "undefined"`);
        // COLOURED COUNTERS (owner's request via the issue tracker, 2026-09-21):
        // "белым сколько сейчас загружается, зеленым сколько загружено, красным —
        // что не удалось". The kind travels WITH the number, and one closed map
        // decides what a kind looks like — the same numbers, two views.
        assert.deepStrictEqual(
            h._mdTailCounterParts({ completed: 34, failed: 2 }, { filtering: 0, downloading: 3, queued: 12, retries: 0 }),
            [
                { text: 'Downloaded 34 file(s)', kind: 'done' },
                {
                    text: '2 item(s) failed', kind: 'fail',
                    title: 'Items whose every candidate URL failed. One preview is one item, '
                        + 'even when its chain tried nine URLs — this is not a count of URLs.'
                },
                { text: '3 active', kind: '' },
                { text: '12 queued', kind: '' }
            ],
            `STATUS: ${tree} — downloaded carries the green kind, failed the red one (+ the unit rule as a title), running stays plain`);
        assert.strictEqual(
            h._mdTailCounters({ completed: 34, failed: 2 }, { filtering: 0, downloading: 3, queued: 12, retries: 0 }),
            h._mdTailCounterParts({ completed: 34, failed: 2 }, { filtering: 0, downloading: 3, queued: 12, retries: 0 })
                .map((p) => p.text).join(' · '),
            `STATUS: ${tree} — the plain line is those parts, not a second source of numbers`);
        assert.deepStrictEqual(h._mdTailCounterParts(null, null), [],
            `STATUS: ${tree} — nothing to report, nothing to paint`);
        assert.strictEqual(h._mdStatusColor('done'), '#a5d6a7',
            `STATUS: ${tree} — green is the finish line's own green, not a new shade`);
        assert.strictEqual(h._mdStatusColor('fail'), '#ef9a9a',
            `STATUS: ${tree} — red is the amber note's partner (Material 200 family)`);
        // White is the panel's own colour: an unknown kind must inherit it rather
        // than invent a colour (a closed map, not "any name paints something").
        for (const kind of ['', null, undefined, 'active', 'queued', 'error']) {
            assert.strictEqual(h._mdStatusColor(kind), '',
                `STATUS: ${tree} — kind ${String(kind)} must stay white`);
        }
        // The close-the-tab verdict is a consequence of the worker's own numbers.
        assert.strictEqual(h._mdTabSafeToClose({ queued: 0, filtering: 0, downloading: 0, retries: 0 }), true,
            `STATUS: ${tree} — a drained queue is safe`);
        assert.strictEqual(h._mdTabSafeToClose({ queued: 0, filtering: 0, downloading: 1, retries: 0 }), true,
            `STATUS: ${tree} - a started chrome.download does not use the page (the referer retry is filter-phase)`);
        assert.strictEqual(h._mdTabSafeToClose({ queued: 0, filtering: 0, downloading: 0, retries: 1 }), false,
            `STATUS: ${tree} — an active referer retry is NOT safe`);
        assert.strictEqual(h._mdTabSafeToClose(null), false,
            `STATUS: ${tree} — unknown state must not be sold as safe`);
        // The final line: real totals, wall-clock duration.
        assert.strictEqual(h._mdSummaryText({ completed: 185, failed: 11, skipped: 81, elapsedSec: 222 }),
            'Downloaded 185 file(s) · 11 item(s) failed · 81 item(s) skipped · 3m 42s',
            `STATUS: ${tree} — the summary must render the ledger (with its units) and the duration`);
        assert.strictEqual(h._mdSummaryText(null), '',
            `STATUS: ${tree} — an older worker ships no summary: print nothing`);
        // Backoff identity: a live download with still counters must not look frozen.
        const base = { filtering: 0, downloading: 1, queued: 4, retries: 0 };
        const out = { completed: 3, failed: 0, skipped: 0, canceled: 0 };
        assert.strictEqual(
            h._mdStatusKey('tail', out, Object.assign({ idleSec: 2 }, base)),
            h._mdStatusKey('tail', out, Object.assign({ idleSec: 1 }, base)),
            `STATUS: ${tree} — progress inside the last seconds keeps one identity`);
        assert.notStrictEqual(
            h._mdStatusKey('tail', out, Object.assign({ idleSec: 2 }, base)),
            h._mdStatusKey('tail', out, Object.assign({ idleSec: 90 }, base)),
            `STATUS: ${tree} — a frozen worker must look different from a busy one`);
        assert.notStrictEqual(h._mdStatusKey('tail', out, base), h._mdStatusKey('done', out, base),
            `STATUS: ${tree} — the phase is part of the identity`);
        assert.ok(/169/.test(h._mdRestartNoteText({ requeued: 169 }))
            && /nothing lost/.test(h._mdRestartNoteText({ requeued: 169 }))
            && /nothing lost/.test(h._mdRestartNoteText(null)),
            `STATUS: ${tree} — the restart line must carry the re-queued count when there is one`);
    }

    // --- EXECUTION: the tab's totals line --------------------------------------
    for (const tree of trees) {
        const tabText = tabTexts[tree];
        const summaryText = new Function(
            `${cutFnBalanced(tabText, 'mdSessionSummaryText')}\nreturn mdSessionSummaryText;`)();
        const text = summaryText({ completed: 185, failed: 11, skipped: 81, canceled: 0, elapsedSec: 222 });
        assert.ok(/Downloaded 185 file\(s\)/.test(text) && /11 item\(s\) failed/.test(text) && /3m 42s/.test(text),
            `STATUS: ${tree} — the tab summary must print the real totals with their units`);
        assert.ok(/capped/.test(text),
            `STATUS: ${tree} — and must say WHY it differs from the grid above (the list is a window)`);
        assert.ok(/^Stopped — /.test(summaryText({ completed: 4, failed: 0, elapsedSec: 5, userCanceled: true })),
            `STATUS: ${tree} — a cancelled run must not be reported as finished`);
        assert.strictEqual(summaryText(null), '', `STATUS: ${tree} — no summary, no line`);
        assert.strictEqual(summaryText(undefined), '', `STATUS: ${tree} — and no crash on an old worker`);
    }

    // --- LOCKED: wiring of the coloured line ------------------------------------
    // The colours only exist if the poll renderer HANDS the parts to the panel and
    // the panel paints them. Both halves are locked, plus the anti-XSS property
    // that matters here: the line is built from nodes, never from HTML.
    for (const tree of trees) {
        const c = contentOf(tree);
        assert.ok(/lineParts: lineParts,/.test(c),
            `STATUS: ${tree} — mdRenderSessionStatus must pass the coloured parts to the panel`);
        assert.ok(/if \(current\) lineParts\.push\(\{ text: 'now: ' \+ current, kind: '' \}\);/.test(c),
            `STATUS: ${tree} — the file in flight is an outcome-less row: it stays white`);
        assert.ok(/Array\.isArray\(opts\.lineParts\)/.test(c),
            `STATUS: ${tree} — the panel must accept lineParts (and keep the plain-string path)`);
        assert.ok(/span\.style\.color = color;/.test(c),
            `STATUS: ${tree} — the colour must be applied to a <span>, not injected as markup`);
        const banner = cutMethodFn(c, '_updateDownloadAllStatus');
        assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(banner),
            `STATUS: ${tree} — the status banner is built from nodes only (never HTML)`);
        // 2026-11-29 (owner): the static warning used to inherit the panel's
        // 16px bold and read LARGER than the live numbers. The hierarchy is
        // explicit now: static warning < status line < changing counters.
        assert.ok(/warning\.style\.fontSize = '13px'/.test(banner)
            && /warning\.style\.fontWeight = '600'/.test(banner),
            `STATUS: ${tree} — the boilerplate warning is secondary, not the loudest part of the panel`);
        assert.ok(/line\.style\.fontSize = '16px'/.test(banner),
            `STATUS: ${tree} — the status line must outrank the warning`);
        assert.ok(/span\.style\.fontSize = '18px'/.test(c) && /span\.style\.fontWeight = '700'/.test(c),
            `STATUS: ${tree} — the changing counters stay the loudest part of the panel`);
        // #18-1b (2026-11-29): the prefilter lines must not carry an element or
        // candidate count — the reporter read "Found 224 items" as "224 images".
        assert.ok(!/Found \$\{filteredElements\.length\} candidates/.test(c)
            && !/Found \$\{PVI\.downloadAllTotal\} potential items/.test(c),
            `STATUS: ${tree} — the filtering lines must not show a count that reads as the image total`);
        assert.ok(/Filtering \$\{index > elementsToFilter\.length \? elementsToFilter\.length : index\}\/\$\{elementsToFilter\.length\}…/.test(c),
            `STATUS: ${tree} — the prefilter line keeps the element position only`);
        assert.ok(/doc\.createTextNode\(' · '\)/.test(banner),
            `STATUS: ${tree} — the separator is text, so no counter can invent markup`);
        assert.ok(/if \(part && part\.title\) span\.title = String\(part\.title\);/.test(c),
            `STATUS: ${tree} — the unit rule must reach the DOM as a title attribute (still no HTML)`);
    }

    // A copy, not a fork: the two trees carry byte-identical renderers.
    for (const name of ['_mdStatusColor', '_mdTailCounterParts', '_mdTailCounters', '_mdSummaryText', '_mdRestartNoteText', '_mdStatusKey']) {
        assert.strictEqual(
            cutVarFn(contentTexts['src-mv3-overlay-firefox'], name).replace(/\r\n/g, '\n'),
            cutVarFn(contentTexts['src-mv3-overlay'], name).replace(/\r\n/g, '\n'),
            `STATUS: ${name} must be a copy, not a fork (both trees)`);
    }
    assert.strictEqual(
        cutFnBalanced(tabTexts['src-mv3-overlay-firefox'], 'mdSessionSummaryText'),
        cutFnBalanced(tabTexts['src-mv3-overlay'], 'mdSessionSummaryText'),
        'STATUS: the tab summary renderer must be a copy, not a fork (both trees)');
    assert.strictEqual(
        cutFnBalanced(tabTexts['src-mv3-overlay-firefox'], 'mdRowRank'),
        cutFnBalanced(tabTexts['src-mv3-overlay'], 'mdRowRank'),
        'ROWS: mdRowRank must be a copy, not a fork (both trees)');

    console.log('md-unit-smoke: after-scan session status locks hold in both trees');
}

// ===========================================================================
// 2026-09-21 — SIEVE mirror + userScripts visibility.
//
// Two live failures, one day apart in the log:
//   (a) "Uncaught (in promise) Error: No sieve repository configured" in the SW
//       console after a full browser restart. The jsDelivr fallback computed its URL
//       only while `useMirror` was false, but the fallback re-enters updateSieve WITH
//       useMirror=true - so the retry had no URL, threw one line into the catch that
//       was supposed to save the update, and the mirror had never fetched anything.
//       The selector is now a pure function, and this lock EXECUTES it: a mirror
//       attempt must have a URL to fetch, whatever the repository.
//   (b) "the extension stopped working and nothing said why" after a restart with
//       Chrome's per-extension "Allow User scripts" toggle off - chrome.userScripts
//       is undefined then, nothing registers, and the only trace was a console line.
//       The missing API must now reach the user: a title on the toolbar icon, and
//       the options page (whose banner deep-links to the toggle) once per BROWSER
//       SESSION, plus a throttled self-heal so flipping the toggle works on the next
//       page load instead of the next browser restart.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    const cutFnSource = (source, name) => {
        const start = source.indexOf(`function ${name}(`);
        assert.ok(start >= 0, `function ${name} not found`);
        const end = source.indexOf('\n}', start);
        return source.slice(start, end + 2);
    };
    const RAW = 'https://raw.githubusercontent.com/kuzn123/Imagus-Sieve-RuBoard/master/update.txt';
    const CDN = 'https://cdn.jsdelivr.net/gh/kuzn123/Imagus-Sieve-RuBoard@master/update.txt';
    const copies = {};

    // --- (a) the sieve URL selector: EXECUTED, not described -------------------
    for (const tree of trees) {
        const svc = readNorm(tree, 'background/service.js');
        const { sieveUrlFor } = new Function(
            `${cutFnSource(svc, 'jsDelivrMirror')}\n${cutFnSource(svc, 'sieveUrlFor')}\nreturn { sieveUrlFor };`
        )();
        assert.strictEqual(sieveUrlFor(true, false, RAW), '/data/sieve.json',
            `SIEVE: ${tree} — a local update reads the bundled sieve`);
        assert.strictEqual(sieveUrlFor(false, false, RAW), RAW,
            `SIEVE: ${tree} — the first attempt reads the configured repository`);
        assert.strictEqual(sieveUrlFor(false, true, RAW), CDN,
            `SIEVE REGRESSION: ${tree} — the mirror retry must have a URL to fetch (it used to be null, and the retry threw instead of fetching)`);
        assert.strictEqual(sieveUrlFor(false, true, 'https://example.com/sieve.json'), 'https://example.com/sieve.json',
            `SIEVE: ${tree} — a non-GitHub repository still leaves the retry something to fetch`);
        assert.strictEqual(sieveUrlFor(false, true, undefined), null,
            `SIEVE: ${tree} — "no repository configured" must stay an honest null (the local fallback follows)`);
        assert.ok(/if \(!local && !useMirror && mirrorUrl\)/.test(svc)
            && /const mirrorUrl = local \? null : jsDelivrMirror\(sieveRepoUrl\);/.test(svc),
            `SIEVE: ${tree} — the fallback condition must see a mirror computed INDEPENDENTLY of useMirror`);
        copies[tree] = {
            url: cutFnSource(svc, 'sieveUrlFor'),
            jsd: cutFnSource(svc, 'jsDelivrMirror'),
        };
    }
    assert.strictEqual(copies['src-mv3-overlay-firefox'].url, copies['src-mv3-overlay'].url,
        'SIEVE: the URL selector must be a copy, not a fork (both trees)');
    assert.strictEqual(copies['src-mv3-overlay-firefox'].jsd, copies['src-mv3-overlay'].jsd,
        'SIEVE: jsDelivrMirror must be a copy, not a fork (both trees)');

    // --- (b) the userScripts notice: wiring, because the user is the assertion --
    for (const tree of trees) {
        const svc = readNorm(tree, 'background/service.js');
        assert.ok(/try \{ us = chrome\.userScripts; \} catch \{\}/.test(svc) && /if \(!us\) \{\s*\n\s*mdWarnUserScriptsMissing\(/.test(svc),
            `US: ${tree} — the userScripts getter may throw without dev mode; it must be read in try and still take the VISIBLE path`);
        const helper = cutFnSource(svc, 'mdWarnUserScriptsMissing');
        assert.ok(/cfg\.sessionGet\("mdUsOptionsOpened"\)/.test(helper)
            && /cfg\.sessionSet\(\{ mdUsOptionsOpened: true \}\)/.test(helper),
            `US: ${tree} — the notice must be once per BROWSER SESSION: storage.session is the one store cleared exactly at the restart that drops the grant`);
        assert.ok(/chrome\.runtime\.openOptionsPage\(\)/.test(helper),
            `US: ${tree} — the user must be SHOWN where the toggle is (the options banner deep-links to it)`);
        assert.ok(/chrome\.action\.setTitle/.test(helper),
            `US: ${tree} — and it must be readable by hovering the icon, without opening anything`);
        assert.ok(/mdUsRetryAt = Date\.now\(\) \+ 30_000/.test(helper),
            `US: ${tree} — the self-heal must be throttled (one attempt per 30 s)`);
        assert.ok(/if \(mdUsRetryAt && Date\.now\(\) >= mdUsRetryAt\) \{\s*\n\s*mdUsRetryAt = 0;\s*\n\s*registerContentScripts\(\);/.test(svc),
            `US: ${tree} — flipping the toggle must heal on the next page load, not at the next browser restart`);
        assert.ok(/mdUsRetryAt = 0;/.test(svc) && /chrome\.action\.setTitle\(\{ title: MD_ACTION_TITLE \}\)/.test(svc),
            `US: ${tree} — a successful registration disarms the retry and restores the title`);
        assert.strictEqual((svc.match(/chrome\.action\.setTitle\(\{ title: MD_ACTION_TITLE \}\)/g) || []).length, 2,
            `US: ${tree} — the title text has ONE owner (MD_ACTION_TITLE) and exactly two call sites`);
        assert.ok(/const MD_ACTION_TITLE = [^\n]*Click to toggle on this site/.test(svc),
            `US: ${tree} — MD_ACTION_TITLE must be the definition of that text`);
        assert.ok(!/setTitle\(\{ title: `\$\{manifest\.name\}/.test(svc),
            `US: ${tree} — no second hand-written copy of the title may come back`);
        // 2026-09-21: the branch is reachable on Firefox too (measured live on 155.0.1:
        // with userScripts optional and ungranted the notice opened the options page),
        // and Firefox has neither a Details page nor an "Allow user scripts" toggle.
        assert.ok(/const usHint = platform === "firefox"/.test(helper) && /User Scripts permission/.test(helper),
            `US: ${tree} — the notice must name THIS platform's way to grant user scripts`);
        assert.ok(/open Details and enable/.test(helper),
            `US: ${tree} — and Chrome must keep its own wording`);

        // Registration must be idempotent: a healthy boot only reads getScripts
        // and never unregisters/re-registers (that window skipped app.js and
        // broke content.js with "Port is not defined").
        const defsStart = svc.indexOf('const MD_USER_SCRIPTS = [');
        assert.ok(defsStart >= 0, `US: ${tree} — script definitions missing`);
        const defsSrc = svc.slice(defsStart, svc.indexOf('\n];', defsStart) + 3);
        assert.ok(/prefsReady = updatePrefs\(null\);\s*\nregisterContentScripts\(\);/.test(svc),
            `US: ${tree} — boot registration must not wait for prefs and must run every worker boot via ensure`);
        const runReg = async (have, noApi, throwsOnAccess = false) => {
            const calls = { configure: 0, get: 0, update: [], register: [], unregister: [] };
            let warns = 0;
            const api = noApi ? undefined : {
                configureWorld: async () => { calls.configure++; },
                getScripts: async () => { calls.get++; return JSON.parse(JSON.stringify(have)); },
                update: async (list) => { calls.update.push(list.map((s) => s.id)); },
                register: async (list) => { calls.register.push(list.map((s) => s.id)); },
                unregister: async (filter) => { calls.unregister.push(filter); },
            };
            const fn = new Function('chrome', 'manifest', 'mdWarnUserScriptsMissing', `
                let mdUsRetryAt = 123;
                let optionsOpened = false;
                const MD_ACTION_TITLE = 'T';
                ${defsSrc}
                ${cutFnSource(svc, 'mdSameUserScript')}
                async ${cutFnSource(svc, 'mdDoRegisterContentScripts')}
                return { run: mdDoRegisterContentScripts, defs: MD_USER_SCRIPTS, state: () => ({ mdUsRetryAt, optionsOpened }) };
            `);
            const chromeObj = { action: { setTitle: () => {} }, runtime: { openOptionsPage: () => {} } };
            if (throwsOnAccess) Object.defineProperty(chromeObj, 'userScripts', { get() { throw new Error('The userScripts API is only available for users in developer mode.'); } });
            else chromeObj.userScripts = api;
            const ctx = fn(
                chromeObj,
                { name: 'test', version: '1' },
                () => { warns++; },
            );
            await ctx.run();
            return { calls, warns, state: ctx.state(), defs: ctx.defs };
        };
        const empty = await runReg([]);
        const defs = empty.defs;
        assert.deepStrictEqual(defs.map((s) => s.id), ['main_world.js', 'app.js', 'content.js'],
            `US: ${tree} — main_world, app and content descriptors are registered`);
        assert.strictEqual(defs[0].world, 'MAIN', `US: ${tree} — main_world runs in MAIN world`);
        assert.strictEqual(defs[0].js[0].file, 'content/main_world.js', `US: ${tree} — main_world file path`);
        assert.deepStrictEqual(empty.calls.register, [['main_world.js', 'app.js', 'content.js']],
            `US: ${tree} — an empty registration registers all scripts in one call`);
        assert.deepStrictEqual(empty.calls.unregister, [], `US: ${tree} — first registration must not unregister first`);
        const healthy = await runReg(defs);
        assert.strictEqual(healthy.calls.get, 1, `US: ${tree} — healthy boot must read getScripts`);
        assert.deepStrictEqual(healthy.calls.update, [], `US: ${tree} — healthy boot must not update`);
        assert.deepStrictEqual(healthy.calls.register, [], `US: ${tree} — healthy boot must not register`);
        assert.deepStrictEqual(healthy.calls.unregister, [], `US: ${tree} — healthy boot must not unregister`);
        const partial = await runReg([defs[0], defs[1]]);
        assert.deepStrictEqual(partial.calls.register, [['content.js']],
            `US: ${tree} — a partial registration adds only the missing script`);
        assert.deepStrictEqual(partial.calls.unregister, [], `US: ${tree} — partial repair must not unregister the existing scripts`);
        const changed = await runReg([defs[0], { ...defs[1], runAt: 'document_idle' }, defs[2]]);
        assert.deepStrictEqual(changed.calls.update, [['app.js']],
            `US: ${tree} — a changed descriptor is updated in place, not dropped`);
        assert.deepStrictEqual(changed.calls.register, [], `US: ${tree} — unchanged script must stay untouched`);
        assert.deepStrictEqual(changed.calls.unregister, [], `US: ${tree} — changed descriptor must not unregister the script`);
        const extra = await runReg([...defs, { id: 'legacy.js', js: [{ file: 'x.js' }] }]);
        assert.deepStrictEqual(extra.calls.unregister, [{ ids: ['legacy.js'] }],
            `US: ${tree} — only stale script ids are unregistered`);
        assert.deepStrictEqual(extra.calls.register, [], `US: ${tree} — stale cleanup must not touch active scripts`);
        const missingApi = await runReg([], true);
        assert.strictEqual(missingApi.warns, 1, `US: ${tree} — missing API still goes through the visible warning`);
        assert.strictEqual(missingApi.calls.get, 0, `US: ${tree} — missing API must not call getScripts`);
        const throwingApi = await runReg([], false, true);
        assert.strictEqual(throwingApi.warns, 1, `US: ${tree} — a throwing userScripts getter must still reach the visible warning, not an unhandled rejection`);
        assert.strictEqual(throwingApi.calls.get, 0, `US: ${tree} — a throwing getter must not call getScripts`);
        const suoi = readNorm(tree, 'options/SieveUI.js');
        assert.ok(/checkUpdate: async function \(\) \{\s*\n\s*try \{[\s\S]*?\} catch \(_\) \{/.test(suoi),
            `US: ${tree} ? the sieve update check must swallow fetch/offline failures without an unhandled rejection`);
    }
    console.log('md-unit-smoke: sieve mirror + userScripts visibility locks hold in both trees');
}

// ===========================================================================
// 2026-09-21 — the options page must survive being opened before `cfg` lands.
//
// Found by the NEW Firefox backend of ext-dev-loop (probe.mjs --browser firefox),
// which is the only channel that shows it — Firefox's own stderr carried:
//   JavaScript error: moz-extension://<uuid>/options/options.js, line 349:
//   TypeError: can't access property "mOrig", cfg.keys is undefined
// in 4 of 4 fresh-profile runs (and NOT on a warm profile, i.e. a startup race).
// The page is opened by our own "user scripts are OFF" notice while the browser is
// still starting, `cfg` arrives asynchronously via cfg_get, and the zoom-key hint
// line read the GLOBAL cfg.keys.
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    for (const tree of trees) {
        const opt = readNorm(tree, 'options/options.js');
        // 12.25 replaced the old zoom-key hint rows with ShortcutEditor and
        // awaits readCfg() before load()/ui init. Keep the startup-race guard:
        // no unguarded cfg.keys read and cfg is loaded before the UI touches it.
        assert.ok(!/\[cfg\.keys\./.test(opt) && !/cfg\.keys\.[A-Za-z]/.test(opt),
            `OPTIONS: ${tree} - no unguarded cfg.keys read may come back`);
        assert.ok(/await readCfg\(\);[\s\S]{0,120}load\(\);/.test(opt),
            `OPTIONS: ${tree} - readCfg() must finish before the options page loads`);
        assert.ok(/const css = cfg\?\.hz\?\.customCssOptions \|\| "";/.test(opt),
            `OPTIONS: ${tree} - custom CSS option read must tolerate an unloaded cfg`);
        assert.ok(/const shosts = \(Array\.isArray\(prefs\[pref\[0\]\]\) \? prefs\[pref\[0\]\] : \[\]\)\.map/.test(opt),
            `OPTIONS: ${tree} - grants textarea must tolerate a missing/non-array grants pref (fresh Firefox profile)`);
        assert.ok(/els\[l\]\.textContent = "";[\s\S]{0,80}insertHTML\(els\[l\], string\);/.test(opt),
            `OPTIONS: ${tree} - processLNG must clear fallback text before inserting a translation (no mixed en/ru labels)`);
        assert.ok(/if \(scripts\?\.length > 0\) \{\s*\n\s*\$[^\n]*\.style\.display = "none";\s*\n\s*return;/.test(opt),
            `OPTIONS: ${tree} - the userScripts readiness banner must hide on success`);
        assert.ok(/hasUnsavedChanges\(\) && navigator\.userActivation\?\.hasBeenActive/.test(opt),
            `OPTIONS: ${tree} - beforeunload must be gated on user activation`);
        const optCss = readNorm(tree, 'options/options.css');
        assert.ok(/section\.warning \{\s*[^}]*background: antiquewhite;[^}]*min-height: 0;/.test(optCss),
            `OPTIONS: ${tree} - the userScripts warning must keep the compact antiquewhite style`);
        assert.ok(/input\[type="range"\] \{\s*height: 24px;\s*vertical-align: middle;\s*\}/.test(optCss)
            && /#sieve_container \.resize-handle \{[^}]*cursor: ns-resize;/.test(optCss),
            `OPTIONS: ${tree} - horizontal range sliders must not use ns-resize; toolbar/resize handle keeps it`);
        for (const [icon, sha] of [['icon.png', '479bcb782930531e821361ff164720cb75bbf59deaee0ff2977faa2286fe658a'], ['icon-18.png', 'f4a6f7a05cc00dc6e34f933c891f65ee04b7d5aafab5f703e570d8e107f2dccc']]) {
            const got = createHash('sha256').update(readFileSync(join(repoRoot, tree, 'common/img', icon))).digest('hex');
            assert.strictEqual(got, sha, `OPTIONS: ${tree} - ${icon} must be the mod icon from mv3-version`);
        }
    }
    console.log('md-unit-smoke: the options page tolerates an unloaded cfg (both trees)');
}

// ===========================================================================
// 2026-09-21 — RESTORE-DUP: a restored item must not become a ' (1)' copy.
//
// Measured in the live folder: b8e371b4130c1c24212b8ddd2f274af3.png (1061104 B,
// 20:16:03) and its ' (1)' twin (same 1061104 B, 20:17:10). One URL, two worker
// generations: the dying one HAD saved the file, but the completion never reached
// the snapshot (debounced write, worker killed inside the window), so the row came
// back non-terminal and was re-queued — with its dedup key deliberately released.
// The fix asks Chrome's own history, for RESTORED tasks only, whether a COMPLETE
// file for that exact URL already exists, and adopts it instead of downloading a
// second copy. Availability is respected: exists === false means the user deleted
// it and it IS downloaded again.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const readNorm = (tree, rel) =>
        readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
    const cutFnSource = (source, name) => {
        const start = source.indexOf(`function ${name}(`);
        assert.ok(start >= 0, `function ${name} not found`);
        const end = source.indexOf('\n}', start);
        return source.slice(start, end + 2);
    };
    const copies = {};
    const guards = {};
    const matchers = {};
    const markedKeys = {};
    for (const tree of trees) {
        const core = readNorm(tree, 'mass-download/service-core.js');
        const helper = cutFnSource(core, 'mdAdoptIfAlreadyDownloaded');
        const dlQueue = cutFnSource(core, 'processDownloadQueue');

        // The question is about the disk, and since FIX-DUP-2 it is asked ONCE for the
        // whole RUN: a session-scoped index (bounded by the run's start, so a fresh
        // scan still re-downloads a page on request) keyed by URL AND by the name
        // Chrome wrote. The old per-URL query was structurally blind to two live
        // shapes: a blob: download (Chrome records the blob URL, the http URL is
        // nowhere) and a chain re-run that picked ANOTHER candidate of the same item
        // (the 10:34 sample/original pairs).
        const refresh = cutFnSource(core, 'mdWrittenIndexRefresh');
        assert.ok(/chrome\.downloads\.search\(query,/.test(refresh) && /startedAfter/.test(refresh),
            `DUP: ${tree} — the history question must be ONE session-scoped query (startedAfter the run's start)`);
        assert.ok(/if \(chrome\.runtime\.lastError\)/.test(refresh),
            `DUP: ${tree} — NF-8: the search callback must consume runtime.lastError`);
        // The bound must be the RUN's start, not this worker's: mdApplySnapshot re-keys
        // sessionStartTime to the recovering worker, so using it would hide everything
        // the killed generation wrote — i.e. exactly the files this check exists for.
        assert.ok(/mdRecoveredInfo && mdRecoveredInfo\.sessionStart/.test(cutFnSource(core, 'mdSessionOriginMs')),
            `DUP: ${tree} — the query bound must be the snapshot's session start (the run), not the worker's own`);
        // FIX-DUP-4 (2026-09-21, live 11:38 run): that bound was still ONE GENERATION OLD
        // — sessionStart is re-keyed by every recovery and then stored again — so the
        // window slid forward ~30 s per restart and by the sixth generation it could not
        // see files the run had written minutes earlier (28 of the 43 ' (1)' pairs). The
        // origin is now carried in the snapshot as an EARLIEST value, and the carry is
        // pure, so it is executed below.
        assert.ok(/if \(mdRunOrigin\) return mdRunOrigin;/.test(cutFnSource(core, 'mdSessionOriginMs')),
            `DUP-4: ${tree} — the run's carried origin must win over the one-generation-old sessionStart`);
        const nextOrigin = new Function(`${cutFnSource(core, 'mdNextRunOrigin')}\nreturn mdNextRunOrigin;`)();
        assert.strictEqual(nextOrigin(0, { runOrigin: 1000, sessionStart: 1500 }), 1000,
            `DUP-4: ${tree} — the first recovery must take the run's origin from the snapshot`);
        assert.strictEqual(nextOrigin(1000, { runOrigin: 1000, sessionStart: 2000 }), 1000,
            `DUP-4: ${tree} — and the next generation must NOT move it forward: that slide is the window that lost the run's own files`);
        assert.strictEqual(nextOrigin(1000, { sessionStart: 2000 }), 1000,
            `DUP-4: ${tree} — a snapshot without the field must not reset it either (older snapshot shape)`);
        assert.strictEqual(nextOrigin(0, { sessionStart: 1500 }), 1500,
            `DUP-4: ${tree} — a run whose first snapshot predates the field still gets its start back`);
        assert.strictEqual(nextOrigin(1000, {}), 1000,
            `DUP-4: ${tree} — a snapshot with neither field must leave the origin alone`);
        assert.strictEqual(nextOrigin(0, null), 0,
            `DUP-4: ${tree} — and no snapshot at all is 0 (the caller falls back to this worker's start)`);
        // The chain is only alive if the snapshot CARRIES it and the recovery CONSUMES it.
        assert.ok(/runOrigin: mdRunOrigin \|\| sessionStartTime/.test(cutFnSource(core, 'mdBuildSnapshot')),
            `DUP-4: ${tree} — the snapshot must carry the run's origin to the next generation`);
        assert.ok(/mdRunOrigin = mdNextRunOrigin\(mdRunOrigin, snap\)/.test(cutFnSource(core, 'mdApplySnapshot')),
            `DUP-4: ${tree} — and the recovering worker must take it from there`);
        const sessionReset = cutFnSource(core, 'resetMassDownloadSession');
        assert.ok(/mdRunOrigin = 0;/.test(sessionReset) && /mdRestoredKeys\.clear\(\)/.test(sessionReset),
            `DUP-3/4: ${tree} — a NEW scan is a new run: its own origin, and no inherited restore marks`);
        assert.ok(/mdMarkTaskRestored\(t\)/.test(cutFnSource(core, 'mdApplySnapshot')),
            `DUP-3: ${tree} — the restore path must mark the ITEM, not only the object it is about to rebuild`);
        // And a file written by THIS worker must land in the index immediately.
        assert.ok(/mdWrittenIndexNote\(url, delta\.id, results\[0\]\.filename/.test(core),
            `DUP: ${tree} — a completed download must be added to the index at once`);
        assert.ok(/mdWrittenIndex = null;/.test(cutFnSource(core, 'resetMassDownloadSession')),
            `DUP: ${tree} — a new scan must drop the index (otherwise a re-scan would adopt its own previous files)`);
        assert.ok(/const found = index \? mdFindAlreadyWritten\(task, index\) : null;/.test(helper),
            `DUP: ${tree} — the decision must come from the pure matcher (executed below), not from a URL comparison inline`);
        assert.ok(/found\.state === 'in_progress'/.test(helper) && /MD_HISTORY_WAIT_TRIES/.test(helper),
            `DUP: ${tree} — a file Chrome is STILL WRITING must be waited for: racing it is exactly the ' (1)' copy`);
        assert.ok(/\} else if \(found\.exists\) \{/.test(helper),
            `DUP: ${tree} — a deleted file (exists === false) must fall through to a real download`);
        // It is a result, so it must travel the standard funnel (row + ledger) and be
        // counted exactly once, like any other completed download.
        assert.ok(/updateDownloadProgress\(task\.url, 'completed', 100,/.test(helper),
            `DUP: ${tree} — the adopted row must go through updateDownloadProgress (single funnel: row AND ledger)`);
        assert.ok(/downloadStats\.downloaded\+\+/.test(helper) && /sendToProgressTab\(\{ cmd: 'updateStats'/.test(helper),
            `DUP: ${tree} - and the run counters must count it`);
        // COMPLETED-ID (2026-12-18, real LeafRake log): one Chrome download id is
        // one written file. Restored candidate rows (same item, .jpg/.jpeg/.png)
        // all found the same written entry and were each marked completed, so 71
        // files showed as 74 completions. The id owner is tracked in the snapshot,
        // and both adopt paths (plus the snapshot in-flight adopt) must consult it.
        const initSrc = readNorm(tree, 'mass-download/service-init.js');
        const prefilterHelper = cutFnSource(core, 'mdAdoptRestoredBeforeFilter');
        assert.ok(/var mdCompletedDownloadIds = new Map\(\);/.test(initSrc),
            `COMPLETED-ID: ${tree} - the completed downloadId map must be declared`);
        assert.ok(/mdCompletedDownloadIds\.clear\(\);/.test(cutFnSource(core, 'mdResetOutcomes')),
            `COMPLETED-ID: ${tree} - a new session must clear the completed downloadId map`);
        assert.ok(/completedIds: Array\.from\(mdCompletedDownloadIds\.entries\(\)\),/.test(cutFnSource(core, 'mdBuildSnapshot')),
            `COMPLETED-ID: ${tree} - the snapshot must carry completed download ids across restarts`);
        const applyDedup = cutFnSource(core, 'mdApplySnapshot');
        assert.ok(/mdCompletedDownloadIds\.clear\(\);/.test(applyDedup)
            && /Array\.isArray\(snap\.completedIds\)/.test(applyDedup)
            && /mdCompletedDownloadIds\.set\(row\.downloadId, row\.url\)/.test(applyDedup),
            `COMPLETED-ID: ${tree} - restore must seed completed ids from the snapshot and completed rows`);
        assert.ok(/status === 'completed' && downloadId != null/.test(cutFnSource(core, 'updateDownloadProgress'))
            && /mdCompletedDownloadIds\.set\(downloadId, url\)/.test(cutFnSource(core, 'updateDownloadProgress')),
            `COMPLETED-ID: ${tree} - every completed transition must record its downloadId`);
        assert.ok(/const owner = mdCompletedIdOwner\(found\.id\)/.test(helper)
            && /owner !== task\.url\) mdSupersedeAttempt\(task\.url, 'same download already recorded', task\)/.test(helper),
            `COMPLETED-ID: ${tree} - download-stage adopt must not count a second row for one download id`);
        assert.ok(/const owner = mdCompletedIdOwner\(found\.id\)/.test(prefilterHelper)
            && /mdSupersedeAttempt\(task\.url, 'same download already recorded', task\)/.test(prefilterHelper),
            `COMPLETED-ID: ${tree} - prefilter adopt must not count a second row for one download id`);
        assert.ok(/const owner = mdCompletedIdOwner\(item\.downloadId\)/.test(applyDedup),
            `COMPLETED-ID: ${tree} - snapshot in-flight adopt must dedup by download id too`);
        const completedOwner = new Function(
            `var mdCompletedDownloadIds = new Map([[7, 'https://x.test/a.png']]);\n`
            + cutFnSource(core, 'mdCompletedIdOwner')
            + '\nreturn mdCompletedIdOwner;')();
        assert.strictEqual(completedOwner(7), 'https://x.test/a.png',
            `COMPLETED-ID: ${tree} - a completed id reports its owning row URL`);
        assert.strictEqual(completedOwner(8), null,
            `COMPLETED-ID: ${tree} - an unseen id is free to adopt`);
        assert.strictEqual(completedOwner(null), null,
            `COMPLETED-ID: ${tree} - a download without an id cannot be matched`);
        // A task parked for the answer must leave the queue, and the queue must be
        // resumed exactly once — otherwise the item is either downloaded anyway or
        // stuck forever.
        assert.ok(/downloadQueue\.splice\(queued, 1\)/.test(helper),
            `DUP: ${tree} — the parked task must leave the queue once the answer is 'already done'`);
        assert.ok(/delete task\._historyPending;\s*\n\s*processDownloadQueue\(\);/.test(helper),
            `DUP: ${tree} — every path must clear the pending flag and resume the queue (no stall, no spin)`);
        assert.ok(/\} finally \{\n            if \(!retry\) finish\(\);/.test(helper),
            `DUP: ${tree} — the resume must be unconditional EXCEPT the parked retry (whose own timer resumes it): a throw inside the adopt path must not strand a parked task`);
        assert.ok(/if \(waits < MD_HISTORY_WAIT_TRIES\)/.test(helper) && /task\._historyWaits = waits \+ 1;/.test(helper),
            `DUP: ${tree} — the wait loop must be BOUNDED, or a stuck download would pin the queue forever`);
        // Scope: ONLY restored work. A fresh scan may still download a page again.
        // The branch lives in the pure mdHistoryGuard so the sequence is executable
        // below — and, above all, TERMINATING. 2026-09-21 it was not: the flag was
        // read in the drain loop and written NOWHERE, so a restored item was parked
        // by its own answer, re-picked, asked again… forever. Nothing downloaded, the
        // panel stayed on 'Scanning', and the Save Log of the 09:27:34 run showed
        // `queued=4` with NOTHING in flight (worker gen 3 recovering 4 rows).
        assert.ok(/const history = mdHistoryGuard\(task\);/.test(dlQueue)
            && /if \(history === 'park'\) \{ downloadQueue\.unshift\(task\); break; \}/.test(dlQueue)
            && /if \(history === 'check'\) \{/.test(dlQueue),
            `DUP: ${tree} — the drain loop must branch on the guard (ask / park / proceed)`);
        assert.ok(/task\._historyChecked = true;/.test(dlQueue),
            `DUP: ${tree} — asking the history question must MARK it asked; the missing write is the stall that froze every restored run`);
        const guardAt = dlQueue.indexOf('const history = mdHistoryGuard(task);');
        const slotAt = dlQueue.indexOf('activeDownloads++');
        const stampAt = dlQueue.indexOf("mdPhaseStamp('download')");
        assert.ok(guardAt > 0 && slotAt > guardAt && stampAt > guardAt,
            `DUP: ${tree} — the check must run BEFORE the slot is claimed and the download is started (that is where files get created)`);
        assert.ok(/t\._restored = true;/.test(cutFnSource(core, 'mdApplySnapshot')),
            `DUP: ${tree} — mdApplySnapshot must mark the work it resurrects (the only place the flag can come from)`);

        // --- F-19: a row the snapshot queues already carry is not queued twice -----
        // Live 2026-10-22 19:07: a 100-row table whose whole downloadQueue was also in
        // the snapshot came back as 192 requeued tasks, and the banner's `queued`
        // jumped by the whole queue — every waiting task has a non-terminal row AND an
        // entry in snap.downloadQueue, and both were applied. The rule is keyed by
        // (url, source, page order): the three fields a row copy and its queue copy
        // share because both are serialized from the same live object. Two DIFFERENT
        // tasks that merely share a URL (a retry, a second page hit) stay untouched.
        const applySrc = cutFnSource(core, 'mdApplySnapshot');
        const keysAt = applySrc.indexOf('mdQueuedSnapshotKeys(snap.filterQueue, snap.downloadQueue)');
        const rowsAt = applySrc.indexOf('const nonTerminal');
        assert.ok(keysAt > 0 && rowsAt > keysAt,
            `F-19: ${tree} — the queue keys must be collected before the rows are triaged`);
        assert.ok(/if \(mdRowAlreadyQueued\(task, queuedSnapshotKeys\)\) \{\s*\n\s*dedupedRows\+\+;\s*\n\s*\} else if \(!pushRequeue\(task\)\) \{\s*\n\s*dedupedRows\+\+;/.test(applySrc),
            `F-19: ${tree} — a row already carried by a snapshot queue must not be re-queued`);
        assert.ok(/const pushRequeue = function \(t\) \{/.test(applySrc)
            && /if \(t\) pushRequeue\(t\);/.test(applySrc),
            `F-19: ${tree} — duplicate snapshot queue entries must collapse through the same key`);
        assert.ok(/requeue\.forEach\(function \(t\) \{ filterQueue\.push\(t\); \}\);/.test(applySrc),
            `F-19: ${tree} — both snapshot queues must still be put back unchanged`);
        assert.ok(/dedupedRows: dedupedRows,/.test(applySrc),
            `F-19: ${tree} — the saved log must carry the number that explains the queued delta`);

        // EXECUTION: the matcher itself, on the shapes the live run produced.
        const dedup = new Function(`${cutFnSource(core, 'mdRequeueKey')}\n`
            + `${cutFnSource(core, 'mdQueuedSnapshotKeys')}\n`
            + `${cutFnSource(core, 'mdRowAlreadyQueued')}\n`
            + 'return { key: mdRequeueKey, keys: mdQueuedSnapshotKeys, queued: mdRowAlreadyQueued };')();
        const snapKeys = dedup.keys(
            [{ url: 'https://a.test/x.png', source: 'group', order: 12 }],
            [{ url: 'https://a.test/y.jpg', source: 'element', order: 13 }]);
        assert.strictEqual(snapKeys.size, 2, `F-19: ${tree} — both snapshot queues contribute keys`);
        assert.strictEqual(dedup.queued({ url: 'https://a.test/x.png', source: 'group', _order: 12 }, snapKeys), true,
            `F-19: ${tree} — the row copy of a queued task IS that task`);
        assert.strictEqual(dedup.queued({ url: 'https://a.test/x.png', source: 'group', _order: 14 }, snapKeys), false,
            `F-19: ${tree} — another page order is another task and must never be merged`);
        assert.strictEqual(dedup.queued({ url: 'https://a.test/x.png', source: 'element', _order: 12 }, snapKeys), false,
            `F-19: ${tree} — another source is other work (an explicit retry must survive)`);
        assert.strictEqual(dedup.queued({ url: 'https://a.test/z.png', source: 'group', _order: 12 }, snapKeys), false,
            `F-19: ${tree} — another URL is not a duplicate`);
        assert.strictEqual(dedup.queued({ url: 'https://a.test/x.png', _order: 12 }, new Set([dedup.key('https://a.test/x.png', '', 12)])), true,
            `F-19: ${tree} — an absent source defaults to 'recovered', exactly as mdTaskFromSnapshot does`);
        assert.strictEqual(dedup.queued(null, snapKeys), false, `F-19: ${tree} — a row without a task is never a duplicate`);
        assert.strictEqual(dedup.queued({ url: 'https://a.test/x.png', source: 'group' }, null), false,
            `F-19: ${tree} — no key set means no filtering`);
        assert.strictEqual(dedup.keys(undefined, null).size, 0, `F-19: ${tree} — an absent snapshot contributes nothing`);

        // --- EXECUTION: one restored task, one answer, no second question ----------
        // The guard branch is lifted VERBATIM out of processDownloadQueue and driven
        // as the real loop would drive it. Observables: did it ask (stub called,
        // queue kept the task), did the pass AFTER the answer proceed (queue drained
        // — a parked task would be back in it), and how many iterations it burned.
        const parkBlock = /const history = mdHistoryGuard\(task\);[\s\S]*?\n        \}/.exec(dlQueue);
        assert.ok(parkBlock, `DUP: ${tree} — the guard branch could not be cut out of processDownloadQueue`);
        // FIX-DUP-3: the guard asks by ITEM, so its sandbox needs the mark machinery
        // (fileKey comes from the same file, at the bottom).
        const markSrc = cutFnSource(core, 'mdRestoredKey') + '\n'
            + cutFnSource(core, 'mdMarkTaskRestored') + '\n'
            + cutFnSource(core, 'mdIsRestoredTask') + '\n'
            + cutFnSource(core, 'fileKey');
        const drive = new Function('downloadQueue', 'mdAdoptIfAlreadyDownloaded', 'marks', `
var mdRestoredKeys = new Set();
${markSrc}
// F-15: the guard block re-queues through the sorted insert; the sandbox only
// needs FIFO semantics for this termination test.
function mdInsertDownload(t) { downloadQueue.push(t); }
(marks || []).forEach(mdMarkTaskRestored);
${cutFnSource(core, 'mdHistoryGuard')}
let iterations = 0;
while (downloadQueue.length > 0 && iterations++ < 8) {
    const task = downloadQueue.shift();
${parkBlock[0]}
    break;
}
return { iterations: iterations, isRestored: mdIsRestoredTask, keys: mdRestoredKeys };
`);
        const queue = [{ _restored: true }];
        const asked = [];
        const firstIterations = drive(queue, function (t) { asked.push(t); }).iterations;
        assert.strictEqual(asked.length, 1, `DUP: ${tree} — a restored task must be asked about exactly once`);
        assert.strictEqual(queue.length, 1, `DUP: ${tree} — the parked task goes back into the queue for the answer`);
        assert.strictEqual(queue[0]._historyChecked, true,
            `DUP: ${tree} — the question must be marked asked here, or the next pass asks it again (endless park/resume)`);
        assert.ok(firstIterations <= 3, `DUP: ${tree} — asking must not spin the loop (${firstIterations} iterations)`);
        // The answer arrives (mdAdoptIfAlreadyDownloaded's finish: pending cleared,
        // queue resumed). It must NOT re-ask, and the item must reach the download.
        delete queue[0]._historyPending;
        drive(queue, function (t) { asked.push(t); });
        assert.strictEqual(queue.length, 0,
            `DUP: ${tree} — after the answer the item must proceed to the download (a task still in the queue is the 2026-09-21 freeze)`);
        assert.strictEqual(asked.length, 1, `DUP: ${tree} — the download history is asked once per task, never per pass`);
        // Third flag state — asked, answer still on its way — parks instead of
        // re-picking: the drain loop is synchronous and would re-ask immediately.
        const parked = { _restored: true, _historyChecked: true, _historyPending: true };
        drive([parked], function () {});
        assert.strictEqual(parked._historyChecked, true, `DUP: ${tree} — an in-flight question changes nothing about the flags`);
        // And a fresh-scan task never enters the machinery at all.
        const fresh = [{}];
        drive(fresh, function () {});
        assert.strictEqual(fresh.length, 0, `DUP: ${tree} — a fresh-scan task goes straight to the download`);

        // --- EXECUTION: the mark must survive the DOWNLOAD-side clones (FIX-DUP-3) ----
        // The filter phase rebuilds the task object whenever it re-routes the item
        // (pinned host / offscreen tier / next candidate) and the copy carries no
        // `_restored`. Live 11:38: EVERY one of the 43 cross-generation ' (1)' pairs
        // went down that path (`pick: breaker-open … host pinned to browser download`).
        const MARK_URL = 'https://wimg.rule34.xxx/images/4906/abc123def456abc123def456abc123de.png';
        const MARK_SAMPLE = 'https://wimg.rule34.xxx/samples/4906/sample_abc123def456abc123def456abc123de.jpg';
        const clone = { url: MARK_URL, _candidates: [{ url: MARK_SAMPLE }] };   // the clone shape
        const unmarked = drive([], function () {});
        assert.strictEqual(unmarked.isRestored(clone), false,
            `FIX-DUP-3: ${tree} — before the restore nothing is marked (a fresh scan must not enter the machinery)`);
        // The marked sandbox is driven exactly as mdApplySnapshot does it: the ITEM is
        // marked, never this object.
        const marked = drive([], function () {}, [{ url: MARK_URL, _candidates: [{ url: MARK_SAMPLE }] }]);
        assert.strictEqual(marked.isRestored(clone), true,
            `FIX-DUP-3: ${tree} — a clone of restored work IS restored work (the field it lost is what made it download a second copy)`);
        assert.strictEqual(marked.isRestored({ url: MARK_SAMPLE }), true,
            `FIX-DUP-3: ${tree} — and so is a task re-routed onto another candidate of the same item`);
        // The candidate branch itself: advanceToNextCandidate hands the item a URL that is
        // NOT the one that came back from the snapshot, and carries the group instead.
        assert.strictEqual(marked.isRestored({ url: 'https://wimg.rule34.xxx/images/9999/other.png', _candidates: [{ url: MARK_URL }] }), true,
            `FIX-DUP-3: ${tree} — a task carrying the marked URL among its candidates is the same item`);
        assert.strictEqual(marked.isRestored({ url: 'https://other.tld/zzz.png' }), false,
            `FIX-DUP-3: ${tree} — an unrelated item is never marked`);
        const askedClone = [];
        const clonePass = drive([clone], function (t) { askedClone.push(t); }, [{ url: MARK_URL }]);
        assert.strictEqual(askedClone.length, 1,
            `FIX-DUP-3: ${tree} — the clone must be ASKED about the download history, not downloaded on the spot`);
        assert.strictEqual(clone._historyChecked, true,
            `FIX-DUP-3: ${tree} — and the question must be marked asked, so the park/resume sequence still terminates`);
        assert.ok(clonePass.iterations <= 3,
            `FIX-DUP-3: ${tree} — asking must not spin the loop (${clonePass.iterations} iterations)`);
        markedKeys[tree] = markSrc;

        // --- EXECUTION: the matcher itself, against a synthetic index -------------
        // Pure, so it runs here exactly as the worker runs it. Every case below is a
        // shape seen in the live logs; the two that FAILED before FIX-DUP-2 are marked.
        const matchSrc = cutFnSource(core, 'mdFindAlreadyWritten')
            + '\n' + cutFnSource(core, 'mdTargetName')
            + '\n' + cutFnSource(core, 'mdWrittenUrlKey')
            + '\n' + cutFnSource(core, 'mdBlobEntry')
            + '\n' + cutFnSource(core, 'mdHashShapedName')
            + '\n' + cutFnSource(core, 'mdHtmlEntry')
            + '\n' + cutFnSource(core, 'mdBasename');
        const matcher = new Function('deriveFilename', `${matchSrc}; return { find: mdFindAlreadyWritten, name: mdTargetName, key: mdWrittenUrlKey };`)(
            () => '');
        const idx = (entries) => {
            const byUrl = new Map(), byName = new Map();
            for (const e of entries) {
                const key = matcher.key(e.url);
                if (key) byUrl.set(key, e);
                if (e.name) byName.set(String(e.name).toLowerCase(), e);
            }
            return { byUrl, byName };
        };
        const entry = (o) => Object.assign({ state: 'complete', exists: true, id: 7 }, o);
        const A = 'https://wimg.rule34.xxx/images/4906/abc123def456abc123def456abc123de.png';
        const SAMPLE = 'https://wimg.rule34.xxx/samples/4906/sample_abc123def456abc123def456abc123de.jpg';
        // (a) the same URL, written in another generation. Case and the HD '#'
        // prefix are the two spellings the mod itself produces for one file.
        assert.strictEqual(matcher.find({ url: A }, idx([entry({ url: A })])).id, 7,
            `DUP-2: ${tree} — an exact URL match must be adopted`);
        assert.strictEqual(matcher.find({ url: '#' + A }, idx([entry({ url: A })])).id, 7,
            `DUP-2: ${tree} — the HD '#' prefix must not hide the file that was written`);
        assert.strictEqual(matcher.find({ url: A.toUpperCase() }, idx([entry({ url: A })])), null,
            `DUP-2: ${tree} — path case is file identity (F-13): A.PNG must not adopt a.png`);
        // (b) the SAME ITEM through another candidate: the older generation wrote the
        // original, the restored chain now wants the sample. This is the 29-pair shape.
        const cand = { _candidates: [{ url: SAMPLE, isHd: false }], url: A };
        assert.strictEqual(matcher.find(cand, idx([entry({ url: SAMPLE })])).id, 7,
            `DUP-2: ${tree} — a candidate of the same group already on disk must be adopted (not a second resolution of the same picture)`);
        // (c) a blob: download — the file exists but the http URL is NOT in the history.
        // This is the case the per-URL query could never see.
        const blobEntry = entry({ url: 'blob:chrome-extension://abc/xyz', name: 'abc123def456abc123def456abc123de.png' });
        assert.strictEqual(matcher.find({ url: A, filename: 'abc123def456abc123def456abc123de.png' }, idx([blobEntry])).id, 7,
            `DUP-2: ${tree} — a blob: download must be found by the file name it wrote`);
        // (c2) a plain human name from an HTTP download is NOT identity: two hosts can
        // serve DIFFERENT files under 'banner.png', and adopting the wrong one would be
        // worse than the duplicate this check prevents.
        assert.strictEqual(matcher.find({ url: 'https://a.tld/x/banner.png', filename: 'banner.png' },
            idx([entry({ url: 'https://b.tld/y/banner.png', name: 'banner.png' })])), null,
            `DUP-2: ${tree} — a plain same-name HTTP write must not be adopted (wrong-file risk)`);
        // (c3) …while a hash-shaped name IS content identity, exactly as the dedup sets
        // already assume for rule34-style names.
        assert.strictEqual(matcher.find(
            { url: 'https://wimg.rule34.xxx/samples/4906/sample_abc.jpg', filename: 'abc123def456abc123def456abc123de.png' },
            idx([entry({ url: 'https://other.tld/0/abc123def456abc123def456abc123de.png', name: 'abc123def456abc123def456abc123de.png' })])).id, 7,
            `DUP-2: ${tree} — a hash-shaped name is content identity and must be adopted`);
        // (d) name identity only counts when the name identifies a file: 'full' and
        // 'index.php' are shared by every item on such a site.
        assert.strictEqual(matcher.name({ url: 'https://x.tld/media/slug.1/full', filename: 'full' }), '',
            `DUP-2: ${tree} — a front-controller name must never be treated as file identity`);
        assert.strictEqual(matcher.name({ url: 'https://x.tld/a.php', filename: 'index.php' }), '',
            `DUP-2: ${tree} — neither must 'index.php'`);
        assert.strictEqual(matcher.find({ url: A, filename: 'full.png' }, idx([entry({ url: 'blob:x', name: 'full.png' })])), null,
            `DUP-2: ${tree} — an ambiguous name must not adopt anything`);
        // (e) an unrelated item is never adopted, and neither is an unparsable URL.
        assert.strictEqual(matcher.find({ url: 'https://other.tld/zzz.png' }, idx([entry({ url: A })])), null,
            `DUP-2: ${tree} — another item's file must not be adopted`);
        assert.strictEqual(matcher.find({ url: 'not a url' }, idx([entry({ url: A })])), null,
            `DUP-2: ${tree} — an unparsable URL must be a miss, not a crash`);
        // (f) 2026-11-30 — an HTML record is not a file of the item. Chrome saved a
        // login/Cloudflare page under this URL; adopting it is how the run reported
        // 69 completed rows over 65 files on disk.
        assert.strictEqual(matcher.find({ url: A }, idx([entry({ url: A, mime: 'text/html' })])), null,
            `ACCT: ${tree} — an HTML download record must never satisfy the item`);
        assert.strictEqual(matcher.find({ url: A, filename: 'abc123def456abc123def456abc123de.png' },
            idx([entry({ url: 'blob:x', name: 'abc123def456abc123def456abc123de.png', mime: 'text/html' })])), null,
            `ACCT: ${tree} — nor may a hash-shaped HTML record be adopted by name`);
        assert.strictEqual(matcher.find({ url: A, _candidates: [{ url: SAMPLE }] },
            idx([entry({ url: A, mime: 'text/html' }), entry({ url: SAMPLE })])).id, 7,
            `ACCT: ${tree} — an HTML candidate must not stop the chain from adopting a real file of the same item`);

        copies[tree] = helper;
        guards[tree] = cutFnSource(core, 'mdHistoryGuard');
        matchers[tree] = matchSrc;
    }
    assert.strictEqual(copies['src-mv3-overlay-firefox'], copies['src-mv3-overlay'],
        'DUP: the adoption helper must be a copy, not a fork (both trees)');
    assert.strictEqual(guards['src-mv3-overlay-firefox'], guards['src-mv3-overlay'],
        'DUP: the history guard must be a copy, not a fork (both trees) — one contract, one behaviour');
    assert.strictEqual(matchers['src-mv3-overlay-firefox'], matchers['src-mv3-overlay'],
        'DUP-2: the written-file matcher must be a copy, not a fork (both trees)');
    assert.strictEqual(markedKeys['src-mv3-overlay-firefox'], markedKeys['src-mv3-overlay'],
        'DUP-3: the restored-item mark must be a copy, not a fork (both trees)');
    console.log('md-unit-smoke: restore-duplicate locks hold in both trees');
}

// ===========================================================================
// 2026-09-21 — SAVE-1: the SINGLE save (hover toolbar / hotkey) on a
// Referer-gated CDN.
//
// Chrome refuses an extension-initiated download of an i.pximg.net file (the
// downloads request never carries the Referer — md-dnr.js STATES this), so the
// existing fallback asks the PAGE for the bytes; a cross-origin response without
// CORS headers can never satisfy that, and the user saw the alert "Download
// failed: Failed to fetch" with no file (already diagnosed in
// Docs/PLAN_96_FOLLOWUP_2026-09-13.md §D2, never implemented).
//
// The extension-origin offscreen document is the mechanism this project has
// ALREADY proven for the mass path (62 `OFFSCREEN/200` completed rows across 3
// saved logs). Here it runs OUTSIDE the session on purpose: no progress row, no
// counters, no size policy — the user asked for THIS file, which is what
// upstream's save does. Chrome-only: Firefox's downloads API carries the Referer
// natively, so its tree must NOT carry the tier (asserted below).
// ===========================================================================
{
    const CHROME_CORE = 'src-mv3-overlay/mass-download/service-core.js';
    const CHROME_SVC = 'src-mv3-overlay/background/service.js';
    const FF_CORE = 'src-mv3-overlay-firefox/mass-download/service-core.js';
    const FF_SVC = 'src-mv3-overlay-firefox/background/service.js';
    const readNorm = (rel) =>
        readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');
    const cutFn = (source, name) => {
        const start = source.indexOf(`function ${name}(`);
        assert.ok(start >= 0, `SAVE-1: function ${name} not found`);
        const end = source.indexOf('\n}', start);
        // `async` is part of the declaration: the helper is awaited below.
        const head = source.slice(Math.max(0, start - 6), start).endsWith('async ') ? 'async ' : '';
        return head + source.slice(start, end + 2);
    };
    const core = readNorm(CHROME_CORE);
    const svc = readNorm(CHROME_SVC);
    const helper = cutFn(core, 'mdSaveViaOffscreen');

    // --- the delta must stay a DELTA: Firefox needs no tier --------------------
    assert.ok(!/mdSaveViaOffscreen/.test(readNorm(FF_CORE))
        && !/mdSaveViaOffscreen/.test(readNorm(FF_SVC)),
        'SAVE-1: the offscreen single-save tier is Chrome-only — the FF tree\'s downloads API carries the Referer itself');

    // --- the gates: every one of them is a reason the tier must stay OFF ------
    assert.ok(/if \(!mdOffscreenSupported\(\)\) return false;/.test(helper),
        'SAVE-1: no offscreen API (or Firefox) means no tier');
    assert.ok(/if \(msg\._offscreenDone\) return false;/.test(helper),
        'SAVE-1: one attempt per item — a second one would fetch the file twice');
    assert.ok(/if \(!mdDnrRequestFor\(msg\.url, msg\.referer\)\) return false;/.test(helper),
        'SAVE-1: registry hosts only (i.pximg.net family) — every other host keeps the plain path');
    assert.ok(/mdDnrEnsureForTask\(msg\)/.test(helper) && /if \(!mdDnrRuleActiveFor\(msg\.url, msg\.referer\)\) return false;/.test(helper),
        'SAVE-1: the Referer rule must be LIVE before the fetch, or the fetch 403s like everything else');
    assert.ok(/mdOffscreenFetchBounded\(\{ cmd: 'mdOffscreenFetch'/.test(helper),
        'SAVE-1: the bounded tier fetch (the one the mass path uses) is the carrier');
    // --- the result must become a real download -------------------------------
    assert.ok(/msg\._offscreenObjectUrl = res\.objectUrl;/.test(helper) && /msg\._objectUrlScope = 'offscreen';/.test(helper),
        'SAVE-1: the object URL must be handed over in its OWN field AND tagged for revoke routing (a payload in _objectUrl would be re-used by a later page-fetch fallback)');
    assert.ok(/msg\.alterDownload = false;/.test(helper)
        && /download\(msg, \{ id: msg\.tabId \}, msg\.sendResponse\);/.test(helper),
        'SAVE-1: the success path re-enters download() as a real download (registered, tracked, revocable)');
    // --- and it must NOT touch the mass-download session ----------------------
    assert.ok(!/updateDownloadProgress|downloadStats|downloadQueue/.test(helper),
        'SAVE-1: no progress row, no counters, no queue — a single save is not a scan');

    // --- wiring in the interrupt handler --------------------------------------
    const interruptAt = svc.indexOf('request alternative download method');
    assert.ok(interruptAt > 0, 'SAVE-1: the alterDownload interrupt branch not found');
    const interrupt = svc.slice(interruptAt);
    const cleanupAt = svc.indexOf('cleanup();', interruptAt);
    const tierAt = svc.indexOf('mdSaveViaOffscreen(msg).then', interruptAt);
    assert.ok(cleanupAt > 0 && tierAt > cleanupAt,
        'SAVE-1: the entry must leave downloadItems BEFORE the async attempt (state and error arrive as separate deltas — a second verdict would fetch twice)');
    assert.ok(/mdSaveViaOffscreen\(msg\)\.then\(function \(handled\) \{\n\s*if \(!handled\) fallBackToPageFetch\(\);/.test(svc),
        'SAVE-1: the page fetch stays the fallback, and only for a tier that did NOT handle the item');
    assert.ok(/const fallBackToPageFetch = \(\) => \{\n\s*msg\.alterDownload = true;/.test(svc),
        'SAVE-1: the fallback is exactly the old path (alterDownload + rule ensure + response to the page)');
    assert.ok(/if \(msg\._objectUrlScope === 'offscreen'\) \{[\s\S]{0,220}mdOffscreenRevokeObjectUrl\(msg\._objectUrl\);/.test(svc),
        'SAVE-1: the offscreen-created URL must be revoked by the document that made it (same routing as the mass path)');
    assert.ok(/const objectUrl = msg\.blob \? URL\.createObjectURL\(msg\.blob\)\s*: \(msg\._offscreenObjectUrl \|\| msg\.objectUrl \|\| null\);/.test(svc),
        'SAVE-1: download() must accept the offscreen, content and page object URLs as its payload');
    assert.ok(/delete msg\._offscreenObjectUrl;/.test(svc),
        'SAVE-1: the payload must be CONSUMED once — the page-fetch fallback re-enters download() with the same msg object and must download msg.url, not a stale offscreen URL');

    // --- EXECUTION: the real helper, with the tier stubbed ---------------------
    const driveSave = (opts) => {
        globalThis.__save1 = { download: [], fetched: [] };
        const factory = new Function('msg', `
const platform = 'chrome';
const manifest = { name: 'test' };
let mdOffscreenSetup = null;
function mdOffscreenSupported() { return ${opts.supported}; }
function mdOffscreenEnsure() { return Promise.resolve(${opts.ensure}); }
function mdDnrRequestFor() { return ${opts.registry} ? { host: 'i.pximg.net', referer: 'https://www.pixiv.net/' } : null; }
function mdDnrEnsureForTask() { return Promise.resolve(true); }
function mdDnrRuleActiveFor() { return ${opts.rule} ? { host: 'i.pximg.net' } : null; }
function mdOffscreenFetchBounded(m) { globalThis.__save1.fetched.push(m); return Promise.resolve(${JSON.stringify(opts.res)}); }
function download(m, tab) {
    globalThis.__save1.download.push({ target: m._offscreenObjectUrl || m._objectUrl || null,
        name: m.urlName || null, alter: m.alterDownload === true,
        scope: m._objectUrlScope || null, tabId: tab && tab.id });
}
${cutFn(core, 'mdSaveViaOffscreen')}
return mdSaveViaOffscreen(msg);
`);
        return factory;
    };
    const PIXIV = 'https://i.pximg.net/img-original/img/2024/10/12/00/01/26/123241937_p0.jpg';
    const OK = { ok: true, objectUrl: 'blob:chrome-extension://x/abc', size: 530300, contentType: 'image/jpeg' };

    await (async () => {
        // (a) a host the registry does not know: untouched behaviour, no fetch
        let call = driveSave({ supported: true, ensure: true, registry: false, rule: true, res: OK })({ url: 'https://cdn.example.com/a.jpg' });
        assert.strictEqual(await call, false, 'SAVE-1: a non-registry host must never enter the tier');
        assert.strictEqual(globalThis.__save1.fetched.length, 0, 'SAVE-1: and it must not cost a fetch');
        // (b) registry host whose rule is not live: refuse rather than fetch a 403
        call = driveSave({ supported: true, ensure: true, registry: true, rule: false, res: OK })({ url: PIXIV });
        assert.strictEqual(await call, false, 'SAVE-1: without a LIVE Referer rule the fetch is a guaranteed 403');
        // (c) Firefox (no offscreen API): the branch is dead there
        call = driveSave({ supported: false, ensure: true, registry: true, rule: true, res: OK })({ url: PIXIV });
        assert.strictEqual(await call, false, 'SAVE-1: on Firefox the tier does not exist (the FF downloads API carries the Referer)');
        // (d) the happy path: pixiv, live rule -> one fetch, one download of the blob URL
        const msg = { url: PIXIV };
        call = driveSave({ supported: true, ensure: true, registry: true, rule: true, res: OK })(msg);
        assert.strictEqual(await call, true, 'SAVE-1: a registry host with a live rule must be handled by the tier');
        assert.strictEqual(globalThis.__save1.fetched.length, 1, 'SAVE-1: exactly one fetch per save');
        assert.strictEqual(globalThis.__save1.fetched[0].url, PIXIV,
            'SAVE-1: the ORIGINAL url is fetched (not a blob, not the page)');
        assert.strictEqual(globalThis.__save1.download.length, 1, 'SAVE-1: the bytes must end in a real download');
        assert.strictEqual(globalThis.__save1.download[0].target, OK.objectUrl,
            'SAVE-1: the download target is the offscreen document\'s object URL');
        assert.strictEqual(globalThis.__save1.download[0].name, '123241937_p0.jpg',
            'SAVE-1: the file name comes from the CDN url, not from the blob URL');
        assert.strictEqual(globalThis.__save1.download[0].alter, false,
            'SAVE-1: it is a REAL download, so download() registers and tracks it');
        assert.strictEqual(globalThis.__save1.download[0].scope, 'offscreen',
            'SAVE-1: tagged so the object URL is revoked by the offscreen document');
        // (e) the one-shot rule: the same message must never be fetched twice
        assert.strictEqual(msg._offscreenDone, true, 'SAVE-1: the attempt must be marked as made');
        assert.strictEqual(await driveSave({ supported: true, ensure: true, registry: true, rule: true, res: OK })(msg), false,
            'SAVE-1: a second verdict for the same item must not fetch it again');
        // (f) a refused/failed fetch hands the item back to the old path
        const fail = driveSave({ supported: true, ensure: true, registry: true, rule: true, res: { ok: false, error: 'HTTP 403', status: 403 } })({ url: PIXIV });
        assert.strictEqual(await fail, false, 'SAVE-1: a refused fetch must fall back, not fail the save');
        assert.strictEqual(globalThis.__save1.download.length, 0, 'SAVE-1: and it must not start a download of its own');
        // (g) a too-large body is a policy refusal, i.e. the same fallback
        const big = driveSave({ supported: true, ensure: true, registry: true, rule: true, res: { ok: false, error: 'Too large for offscreen fetch', tooLarge: true } })({ url: PIXIV });
        assert.strictEqual(await big, false, 'SAVE-1: over the 32 MiB tier cap the page path is tried');
        // (h) a document that cannot be created leaves everything as it was
        const nodoc = driveSave({ supported: true, ensure: false, registry: true, rule: true, res: OK })({ url: PIXIV });
        assert.strictEqual(await nodoc, false, 'SAVE-1: no offscreen document means no tier');
    })();

    delete globalThis.__save1;
    console.log('md-unit-smoke: single-save offscreen locks hold (Chrome-only delta)');
}

// ── LOGFMT-1: the duplicate fingerprint must survive a refactor ─────────────
//
// Why this lock exists: the 2026-09-21 10:34 run left 297 files on disk with 36
// byte-identical ' (1)' pairs and 29 pictures stored twice (sample + original),
// while the log showed ONE row per URL — the evidence needed to name the cause
// (the name Chrome ACTUALLY wrote) was never captured, so the only way to find
// the duplicates was a five-minute walk over the download folder. These fields
// and the two log sections are what make the next log answer it by itself.
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    for (const tree of trees) {
        const core = readFileSync(join(repoRoot, tree, 'mass-download/service-core.js'), 'utf8');
        const serialize = cutFnFrom(core, 'serializeProgressEntry');
        // The requested name (ours) and the recorded name (Chrome's) must BOTH
        // ship: only their difference reveals the ' (1)' second copy.
        assert.ok(/requestedName: t \? \(t\._requestedName/.test(serialize),
            `LOGFMT-1: ${tree} — serializeProgressEntry must ship the requested target name`);
        assert.ok(/recordedName: t \? \(t\._recordedName/.test(serialize),
            `LOGFMT-1: ${tree} — serializeProgressEntry must ship the name Chrome actually wrote`);
        assert.ok(/uniqName:/.test(serialize) && /browserId:/.test(serialize),
            `LOGFMT-1: ${tree} — the duplicate marker and the Chrome download id must ship too`);
        assert.ok(/restored:/.test(serialize) && /historyAdopted:/.test(serialize),
            `LOGFMT-1: ${tree} — a row must say whether it came from a snapshot / from history`);
        // mdOutcomesForLog is the UNCAPPED ledger: the row table is capped at
        // da.maxProgressRecords, and the dropped rows are where such evidence hides.
        const ledger = cutFnFrom(core, 'mdOutcomesForLog');
        assert.ok(/mdOutcomeByUrl\.forEach/.test(ledger),
            `LOGFMT-1: ${tree} — the log's terminal list must come from the ledger, not the capped row table`);
        // Both ends of the fingerprint: the SW writes the fields, the tab reads them.
        assert.ok(/existingTask\._recordedName = mdBasename\(results\[0\]\.filename\)/.test(core),
            `LOGFMT-1: ${tree} — a completed download must record Chrome's file name`);
        assert.ok(/task\._requestedName = mdBasename\(dlFilename \|\| filename\)/.test(core),
            `LOGFMT-1: ${tree} — the download start must record the name we asked for`);
        // mdBasename is pure: execute it rather than trusting the cut text.
        const cutBase = cutFnFrom(core, 'mdBasename');
        const basename = new Function(`${cutBase}; return mdBasename;`)();
        assert.strictEqual(basename('C:\\dir\\a (1).png'), 'a (1).png',
            `LOGFMT-1: ${tree} — Windows path basename`);
        assert.strictEqual(basename('/home/u/a.png'), 'a.png',
            `LOGFMT-1: ${tree} — POSIX path basename`);
        assert.strictEqual(basename(null), null, `LOGFMT-1: ${tree} — no path, no name (never "undefined" in the log)`);
    }
    const tab = readFileSync(join(repoRoot, 'src-mv3-overlay/options/download-progress.js'), 'utf8');
    assert.ok(/DUPLICATE FILE NAMES/.test(tab),
        'LOGFMT-1: the log must group rows by written name and name the duplicates itself');
    assert.ok(/Terminal items, uncapped/.test(tab),
        'LOGFMT-1: the log must list the uncapped ledger (the row cap hid the evidence)');
    assert.ok(/adopted from Chrome\\'s download history/.test(tab),
        'LOGFMT-1: the Recovered line must report how many items history rescued');
    console.log('md-unit-smoke: duplicate-hunt logging locks hold (LOGFMT-1)');
}

// ── SAVE-2: an UNANSWERED offscreen delivery is not a refusal ───────────────
//
// The live complaint (2026-09-21): single saves on pixiv "work, then fail with
// 'Failed to fetch', on the same page and the same picture". The progress tab
// registers chrome.runtime.onMessage and ignores commands it does not know, so
// while it is open (the default) a message the CLOSED offscreen document never
// received comes back as a silent `undefined` instead of a rejection — and the
// old code read that as "the tier refused" and fell back to the page fetch that
// a Referer-gated CDN can never satisfy. The document also self-closes after
// 30 s idle while the worker's cached setup promise stays resolved, so success
// and failure alternated by construction. Executed here: an undefined answer
// must be retried (and the stale cache dropped), while the fire-and-forget
// revoke must NOT resurrect a document for a URL that died with it.
{
    const core = readFileSync(join(repoRoot, 'src-mv3-overlay/mass-download/service-core.js'), 'utf8');
    const sendSrc = cutFnFrom(core, 'mdOffscreenSend');
    assert.ok(/MD_OFFSCREEN_SEND_MS/.test(sendSrc) && /mdOffscreenSetup = null/.test(sendSrc),
        'SAVE-2: the send must drop the stale setup and retry on a bounded ladder');

    const drive = (answers, revive) => {
        let calls = 0, ensures = 0;
        const chromeStub = {
            runtime: {
                sendMessage: function () {
                    const a = answers[Math.min(calls, answers.length - 1)];
                    calls++;
                    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
                }
            }
        };
        const body = 'var MD_OFFSCREEN_SEND_MS = [1, 1, 1];\nvar mdOffscreenSetup = Promise.resolve(true);\n'
            + sendSrc + '\nreturn mdOffscreenSend({ cmd: "mdOffscreenFetch" }, 0'
            + (revive === false ? ', false' : '') + ');';
        const p = new Function('chrome', 'mdOffscreenEnsure', body)(chromeStub, function () {
            ensures++;
            return Promise.resolve(true);
        });
        return { p: p, stats: () => ({ calls: calls, ensures: ensures }) };
    };

    (async () => {
        // (a) a silent `undefined` (open progress tab / closed document) is not an answer
        const a = drive([undefined, { ok: true, objectUrl: 'blob:x' }]);
        const resA = await a.p;
        assert.strictEqual(resA.ok, true, 'SAVE-2: an unanswered delivery must be retried, not reported as a refusal');
        assert.strictEqual(a.stats().calls, 2, 'SAVE-2: exactly one retry for one silent answer');
        assert.strictEqual(a.stats().ensures, 1, 'SAVE-2: the stale setup cache must be dropped and the document recreated');

        // (b) a real rejection (no receiver at all) behaves the same way
        const b = drive([new Error('Could not establish connection'), { ok: true }]);
        assert.strictEqual((await b.p).ok, true, 'SAVE-2: a rejected delivery (document gone) must be retried too');
        assert.strictEqual(b.stats().ensures, 1, 'SAVE-2: and recreate the document once');

        // (c) the revoke is fire-and-forget: never recreate a document to tell it
        // about an object URL that died with the document
        const c = drive([undefined], false);
        await c.p.then(() => assert.fail('SAVE-2: a revoke with no document must settle as a failure'), () => {});
        assert.strictEqual(c.stats().ensures, 0, 'SAVE-2: a revoke must never recreate the offscreen document');

        // (d) the ladder is bounded: an always-silent document must not loop forever
        const d = drive([undefined]);
        await d.p.then(() => assert.fail('SAVE-2: a permanently silent document must end in a rejection'), () => {});
        assert.strictEqual(d.stats().calls, 4, 'SAVE-2: one initial send + the three ladder steps, then stop');
        console.log('md-unit-smoke: offscreen delivery locks hold (SAVE-2)');

// F-05: two destructive settings must be locked, not just documented:
// conflictAction overwrite would silently replace user files, and removing
// the DNR operation would stop the Referer header. The mutation probe
// (g-repro suite-mutation-gaps) used to pass with both mutated.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const svcLock = readFileSync(join(repoRoot, tree, 'background/service.js'), 'utf8');
    assert.ok(/conflictAction:\s*"uniquify"/.test(svcLock),
        `LOCKS: ${tree} — downloads must never overwrite an existing file`);
    // The mass queue has its OWN chrome.downloads.download call; the single-save
    // lock above does not cover it, and the mutation probe caught exactly that.
    const massLock = readFileSync(join(repoRoot, tree, 'mass-download/service-core.js'), 'utf8');
    assert.ok(/conflictAction:\s*"uniquify"/.test(massLock),
        `LOCKS: ${tree} — mass downloads must never overwrite an existing file`);
    const dnrLock = readFileSync(join(repoRoot, tree, 'mass-download/md-dnr.js'), 'utf8');
    assert.ok(/operation:\s*'set'/.test(dnrLock),
        `LOCKS: ${tree} — DNR must SET the Referer, not remove it`);
}
console.log('md-unit-smoke: overwrite and DNR locks hold (F-05)');
    })();
}

// --- MAIN-02 candidate reachability: an item's OWN identity must not block its
// own fallback chain (live measurement 2026-10-08) ---
// rule34's synthesised chain is {images,samples}/…{jpg,jpeg,png,gif}; its first
// pick is always '.jpg' — an extension that host never serves — and fileKey AND
// mediaHashKey both normalize '.jpeg' onto '.jpg'. processFilterQueue seeds BOTH
// global sets with that first pick before it is known to work, so the fallback
// used to throw away the chain's real '.jpeg' original as "a duplicate" of the
// URL that had just failed; the post then fell through to the downscaled sample
// or was lost outright once no sample existed. These locks pin the exemption,
// and the negative control pins that cross-item dedup is NOT traded away.
const cutConstFor = (source) => (name) => {
    const start = source.indexOf(`const ${name} = {`);
    assert.ok(start >= 0, `const ${name} not found`);
    const end = source.indexOf('\n};', start);
    return source.slice(start, end + 3);
};

for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const swSrc = readFileSync(join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8');
    const md5 = 'c238b56865c46a8e2bb1bec89b0144f4';
    const img = `https://wimg.rule34.xxx/images/3942/${md5}`;
    const smp = `https://wimg.rule34.xxx/samples/3942/sample_${md5}`;
    const EXTS = ['jpg', 'jpeg', 'png', 'gif'];
    const chain = () => EXTS.map((e) => ({ url: `${img}.${e}`, isHd: true }))
        .concat(EXTS.map((e) => ({ url: `${smp}.${e}`, isHd: false })));

    // Everything the picker needs, cut from the real source. Only
    // `ensureAbsoluteUrl` is stubbed (every URL here is already absolute), so
    // the subject stays the dedup guards and every key function is the real one.
    const pickerCode = [
        cutConstFor(swSrc)('MIME_TO_EXT'),
        cutConstFor(swSrc)('EXT_ALIASES'),
        cutFnFor(swSrc)('normalizeExt'),
        cutFnFor(swSrc)('getUrlExtension'),
        cutFnFor(swSrc)('isExcludedType'),
        cutFnFor(swSrc)('fileKey'),
        cutFnFor(swSrc)('candidateKey'),
        cutFnFor(swSrc)('mediaHashKey'),
        cutFnFor(swSrc)('pickNextCandidate'),
    ].join('\n');

    const PRELUDE = [
        'var scanInProgress = true;',
        'var userCanceled = false;',
        'var cachedPrefs = { da: {} };',
        'var globalProcessedUrls = new Set();',
        'var globalProcessedMediaHashes = new Set();',
        "var getExcludedExtensions = function () { return ['.svg', '.ico', '.gif']; };",
        'var ensureAbsoluteUrl = function (u) { return u; };',
    ].join('\n');
    const EPILOGUE = 'return { pick: pickNextCandidate, urls: globalProcessedUrls, hashes: globalProcessedMediaHashes, fileKey: fileKey, mediaHashKey: mediaHashKey };';
    const makePicker = () => new Function(PRELUDE + '\n' + pickerCode + '\n' + EPILOGUE)();

    // Seed EXACTLY the way processFilterQueue does: both sets, from one URL.
    const seed = (p, urls) => {
        for (const u of urls) {
            p.urls.add(p.fileKey(u));
            const h = p.mediaHashKey(u);
            if (h) p.hashes.add(h);
        }
    };

    // A — the real starting state: the group's own first pick is registered.
    {
        const p = makePicker();
        seed(p, [`${img}.jpg`]);
        const pick = p.pick({ url: `${img}.jpg`, _candidates: chain().filter((c) => c.url !== `${img}.jpg`) });
        assert.ok(pick, `${tree}: MAIN-02 — a candidate must remain reachable`);
        assert.strictEqual(pick.url, `${img}.jpeg`,
            `${tree}: MAIN-02 — the '.jpeg' twin of the item's own failed '.jpg' must be reachable (it used to be fileKey-dup)`);
    }
    // B — control: with nothing registered the pick is the same.
    {
        const p = makePicker();
        const pick = p.pick({ url: `${img}.jpg`, _candidates: chain().filter((c) => c.url !== `${img}.jpg`) });
        assert.strictEqual(pick && pick.url, `${img}.jpeg`,
            `${tree}: MAIN-02 control — '.jpeg' is the expected pick with nothing registered`);
    }
    // C — negative control: ANOTHER item's file is still deduped away.
    {
        const p = makePicker();
        seed(p, [`${img}.jpeg`]);
        const other = 'https://wimg.rule34.xxx/images/3942/ffffffffffffffffffffffffffffffff.jpg';
        const pick = p.pick({ url: other, _candidates: [{ url: `${img}.jpeg` }, { url: `${img}.png` }] });
        assert.ok(pick, `${tree}: MAIN-02 — a cross-item duplicate must not remove the whole chain`);
        assert.notStrictEqual(pick.url, `${img}.jpeg`,
            `${tree}: MAIN-02 — cross-item dedup must NOT be traded away for the exemption`);
        assert.strictEqual(pick.url, `${img}.png`, `${tree}: MAIN-02 — the chain continues past the other item's file`);
    }
    // D — the identical URL is still never retried, and .gif stays excluded.
    {
        const p = makePicker();
        seed(p, [`${img}.jpg`]);
        assert.strictEqual(p.pick({ url: `${img}.jpg`, _candidates: [{ url: `${img}.jpg` }] }), null,
            `${tree}: MAIN-02 — the identical URL is still rejected by candidateKey`);
        const p2 = makePicker();
        seed(p2, [`${img}.jpg`]);
        assert.strictEqual(p2.pick({ url: `${img}.jpg`, _candidates: [{ url: `${img}.gif` }] }), null,
            `${tree}: MAIN-02 — the exemption must not widen the net past excludedExtensions`);
    }
    // E — the second half of the exemption: the item's own ATTEMPTS. After a
    // filter re-queue the task's url is the sample's '.jpg' while the chain still
    // holds its '.jpeg' twin; only `_attempts` shows the sample is the own file.
    {
        const p = makePicker();
        seed(p, [`${smp}.jpg`]);
        const pick = p.pick({ url: `${smp}.jpg`, _attempts: [{ url: `${img}.jpg` }], _candidates: [{ url: `${smp}.jpeg` }, { url: `${smp}.png` }] });
        assert.strictEqual(pick && pick.url, `${smp}.jpeg`,
            `${tree}: MAIN-02 — the sample's own '.jpeg' twin must be reachable through _attempts`);
    }
    // F — the whole walk through the real function, registering each pick the way
    // advanceToNextCandidate does. Before the fix this walk started at '.png'.
    {
        const p = makePicker();
        seed(p, [`${img}.jpg`]);
        const cands = chain().filter((c) => c.url !== `${img}.jpg`);
        let cur = `${img}.jpg`;
        const attempts = [];
        const walk = [];
        for (let i = 0; i < 10; i++) {
            const pick = p.pick({ url: cur, _attempts: attempts.slice(), _candidates: cands });
            if (!pick) break;
            walk.push(pick.url);
            attempts.push({ url: cur });
            p.urls.add(p.fileKey(pick.url));
            const h = p.mediaHashKey(pick.url);
            if (h) p.hashes.add(h);
            cur = pick.url;
        }
        assert.deepStrictEqual(walk,
            [`${img}.jpeg`, `${img}.png`, `${smp}.jpg`, `${smp}.jpeg`, `${smp}.png`],
            `${tree}: MAIN-02 — the fallback walk must reach the originals before the samples`);
    }
}
console.log('md-unit-smoke: candidate reachability locks hold (MAIN-02)');

// --- F-10b: the trailing USER_CANCELED of our own erase() is not a user cancel ---
// Measured live 2026-10-22 (pixiv, `Pixiv imagus-mass-download-log-2026-10-22T13-22-52.txt`):
// every item ended as "Canceled by user" (54/54, downloaded=0) although the user
// pressed nothing. The worker's own instrumented run
// (`.unlazy/pixiv-cancel-trace.mjs`) showed the sequence: the browser download is
// `interrupted` with SERVER_FORBIDDEN, the interrupted branch ERASES that history
// entry (Fix A) and starts the offscreen retry, and Chrome then emits a second,
// `error`-only delta for the SAME id — USER_CANCELED. F-10's new USER_* branch read
// that echo as the user's verdict: it overwrote the row, set _interruptHandled and
// released the slot, so the offscreen fetch that had just been marked 'pending'
// aborted itself ("row is canceled"). The verdict of an already-interrupted
// download belongs to the interrupted branch; only the FIRST verdict may be a
// user cancel.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const s = readFileSync(join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8');
    const branch = /if \(userErr\.startsWith\("USER_"\)\) \{([\s\S]*?)releaseDownloadSlot\(existingTask\);\s*return;\s*\}/.exec(s);
    assert.ok(branch, `${tree}: F-10 — the USER_* verdict branch is missing`);
    assert.ok(branch[1].includes('if (existingTask._interruptHandled) return;'),
        `${tree}: F-10b — a USER_CANCELED trailing our own chrome.downloads.erase() must not be read as a user cancel`);
    assert.ok(branch[1].indexOf('if (existingTask._interruptHandled) return;') < branch[1].indexOf('updateDownloadProgress'),
        `${tree}: F-10b — the guard must run before the row is marked canceled`);
}
console.log('md-unit-smoke: F-10b lock holds (trailing USER_CANCELED is not a user cancel)');

// --- RESTORE-WINDOW (2026-10-23): the first second of a restarted worker must not
// lose the items the page is still sending, and the snapshot must survive until the
// delayed restore has READ it ---
// Measured live with `.unlazy/restore-window-live.mjs` against the real worker:
//   A) a downloadMass task was in the filter when mdApplySnapshot applied a snapshot
//      with a foreign sessionId. The old code adopted that id, so the task failed
//      `task._session !== sessionId` right after its HEAD and its row stayed 'scanning'
//      forever (observed: sessionId 0 -> 42, activeFilters 0, task in no queue). The
//      snapshot id belongs to a DEAD worker and is never compared across workers, so
//      adopting it bought nothing and cost every early task of the new worker.
//   B) a snapshot was written, scanInProgress set false and mdFlushSession called before
//      the 400 ms restore: the old flush DELETED the recoverable snapshot. The flush must
//      stay out of the way until mdRestoreSession settles — and must clear the pending
//      flag on EVERY path, or a finished session could never be dropped again.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const s = readFileSync(join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8');

    // A. no adoption of the dead worker's session id (source and the function itself).
    assert.ok(!/sessionId\s*=\s*Number\(snap\.sessionId\)/.test(s),
        `${tree}: RESTORE-WINDOW — mdApplySnapshot must not adopt the snapshot's sessionId`);
    assert.ok(!cutFnFrom(s, 'mdApplySnapshot').includes('snap.sessionId'),
        `${tree}: RESTORE-WINDOW — mdApplySnapshot still reads the dead worker's sessionId`);
    // The snapshot field may still be WRITTEN (diagnostics); it must never be READ.
    assert.ok(!/Number\(snap\.sessionId\)/.test(s),
        `${tree}: RESTORE-WINDOW — a snapshot sessionId read came back`);

    // B. the drop is gated by the pending flag, and only after the gate.
    const flush = cutFnFrom(s, 'mdFlushSession');
    const guard = flush.indexOf('if (mdRestorePending) return;');
    const drop = flush.indexOf('mdDropSessionSnapshot()');
    assert.ok(guard > 0, `${tree}: RESTORE-WINDOW — mdFlushSession is missing the restore-pending gate`);
    assert.ok(drop > guard, `${tree}: RESTORE-WINDOW — the gate must run before the snapshot is dropped`);

    // The flag starts true (a fresh worker has not read anything yet) and is cleared by
    // the restore's own finalizer, on both settlement paths.
    assert.ok(s.includes('var mdRestorePending = true;'),
        `${tree}: RESTORE-WINDOW — mdRestorePending must start true for a fresh worker`);
    const restore = cutFnFrom(s, 'mdRestoreSession');
    assert.ok(restore.includes('mdRestorePending = false'),
        `${tree}: RESTORE-WINDOW — the sync storage failure must clear mdRestorePending`);
    assert.ok(restore.includes('mdRestoreSettled, mdRestoreSettled'),
        `${tree}: RESTORE-WINDOW — the restore must clear mdRestorePending on success AND failure`);
    assert.ok(s.includes('function mdRestoreSettled() { mdRestorePending = false; }'),
        `${tree}: RESTORE-WINDOW — mdRestoreSettled must clear the flag`);
}
console.log('md-unit-smoke: restore-window locks hold (early tasks and the snapshot survive a restart)');

// --- MAIN-06: a TRANSIENT interrupt must retry the SAME url, not advance ---
// Measured 2026-10-08: SERVER_FAILED did not reproduce with the url alone or at
// concurrency 6 (5 of 6 completed in both waves; the single failure was a genuine
// SERVER_BAD_CONTENT, a real 404), yet the interrupt branch always moved the chain
// FORWARD — so one 5xx/rate event replaced a reachable original with the
// downscaled sample. Only the transport/5xx class is retryable now; a real 404 and
// a user cancel must keep the old behaviour.
function cutRetryConstants(source) {
    const start = source.indexOf('var MD_RETRYABLE_INTERRUPTS = [');
    assert.ok(start >= 0, 'MAIN-06: the retryable-reason list is not declared');
    const endMark = 'var MD_RETRY_BACKOFF_MS = 1200;';
    const end = source.indexOf(endMark, start);
    assert.ok(end > start, 'MAIN-06: the retry constant block is not terminated as expected');
    return source.slice(start, end + endMark.length);
}

const retrySrc = readFileSync(join(repoRoot, 'src-mv3-overlay/mass-download/service-core.js'), 'utf8');
const mdIsRetryableInterrupt = new Function(
    `${cutRetryConstants(retrySrc)}\n${cutFnFor(retrySrc)('mdIsRetryableInterrupt')}\nreturn mdIsRetryableInterrupt;`
)();
// The retryable class: a passing server or transport event.
assert.strictEqual(mdIsRetryableInterrupt('SERVER_FAILED'), true, 'MAIN-06: a 5xx/truncated transfer is retryable');
assert.strictEqual(mdIsRetryableInterrupt('NETWORK_TIMEOUT'), true, 'MAIN-06: a transport timeout is retryable');
assert.strictEqual(mdIsRetryableInterrupt('NETWORK_DISCONNECTED'), true, 'MAIN-06: a dropped connection is retryable');
// The negative controls: these must keep advancing, never retry.
assert.strictEqual(mdIsRetryableInterrupt('SERVER_BAD_CONTENT'), false, 'MAIN-06: a real 404 must still advance to the next candidate');
assert.strictEqual(mdIsRetryableInterrupt('SERVER_FORBIDDEN'), false, 'MAIN-06: an auth refusal must not be retried (the host means it)');
assert.strictEqual(mdIsRetryableInterrupt('USER_CANCELED'), false, 'MAIN-06: a user cancel is the user\u2019s verdict, not a failure to work around');
assert.strictEqual(mdIsRetryableInterrupt('FILE_FAILED'), false, 'MAIN-06: a file error is not a server problem');
assert.strictEqual(mdIsRetryableInterrupt(''), false, 'MAIN-06: an empty reason must not be treated as retryable');
assert.strictEqual(mdIsRetryableInterrupt(undefined), false, 'MAIN-06: a missing reason must not be treated as retryable');
assert.strictEqual(mdIsRetryableInterrupt('server_failed'), false, 'MAIN-06: the list is exact (Chrome\u2019s enum spelling), not fuzzy');

for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const s = readFileSync(join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8');
    const fn = cutFnFor(s)('mdRetryInterruptedDownload');
    assert.ok(/mdIsRetryableInterrupt\(reason\)/.test(fn), `${tree}: MAIN-06 — the retry must be gated by the classification`);
    assert.ok(/tries >= MD_MAX_SAME_URL_RETRIES/.test(fn), `${tree}: MAIN-06 — the retry budget must be enforced`);
    assert.ok(/_retries: tries \+ 1/.test(fn), `${tree}: MAIN-06 — the retry must increment the attempt counter (else the budget never closes)`);
    assert.ok(/return false;/.test(fn), `${tree}: MAIN-06 — the retry must be able to decline`);
    assert.ok(!/mdSupersedeAttempt/.test(fn), `${tree}: MAIN-06 — the same url is retried, so its row must NOT be superseded`);
    assert.ok(!/_slotReleased/.test(fn), `${tree}: MAIN-06 — the retry must build a FRESH task; carrying a released object would leak the slot`);
    // The wiring: offered BEFORE the chain advances, and only after the cancel /
    // duplicate-verdict guards (a canceled or already-judged download must not retry).
    const retryCall = s.indexOf('mdRetryInterruptedDownload(existingTask, results[0].error)');
    assert.ok(retryCall > 0, `${tree}: MAIN-06 — the interrupt branch must call the retry`);
    const advanceCall = s.indexOf('advanceToNextCandidate(existingTask, interruptReason)', retryCall);
    assert.ok(advanceCall > retryCall, `${tree}: MAIN-06 — the retry must be offered BEFORE the chain advances`);
    assert.ok(s.indexOf('alreadyCanceled || !firstVerdict') < retryCall, `${tree}: MAIN-06 — a canceled or already-judged download must not retry`);
    assert.ok(/if \(!scanInProgress \|\| userCanceled\) return;/.test(fn), `${tree}: MAIN-06 — the backoff must re-check the session before re-queuing`);
    assert.ok(/_session: task\._session/.test(fn), `${tree}: MAIN-06 — the retry must inherit the owner session`);
    assert.ok(/newTask\._session !== sessionId/.test(fn), `${tree}: MAIN-06 — a late retry from an old session must be dropped as stale`);
    assert.ok(!/newTask\._session = sessionId;/.test(fn), `${tree}: MAIN-06 — a retry must not adopt itself into a new session`);
}
console.log('md-unit-smoke: interrupt-retry locks hold (MAIN-06)');

// --- MAIN-02, SECOND SITE: the filter-queue dedup must not eat an item's own twin ---
// processFilterQueue's fileKey guard is the CROSS-ITEM dedup, but '.jpeg' collapses
// onto '.jpg', so a candidate re-queued by the SAME item (…/<md5>.jpeg after its own
// …/<md5>.jpg had already been registered) was skipped as 'Duplicate (same file)'.
// Measured live 2026-10-08: 22 such rows and 12 posts left with no file, while a
// page-side test proved every one of those originals reachable. The exemption must
// be keyed on the item's OWN attempt history only — keying it on task.url would
// exempt every first-time URL and disable cross-item dedup completely.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const s = readFileSync(join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8');
    const idx = s.indexOf('const ownCandidate = ownKeys.has(dupKey)');
    assert.ok(idx > 0, `${tree}: the filter-queue dedup must compute an own-candidate verdict`);
    const win = s.slice(Math.max(0, idx - 1800), idx + 1200);
    assert.ok(/if \(!ownCandidate && \(globalProcessedUrls\.has\(dupKey\)/.test(win),
        `${tree}: the cross-item guard must be skipped ONLY for own candidates`);
    assert.ok(/if \(Array\.isArray\(task\._attempts\)\)/.test(win),
        `${tree}: the own-candidate set must come from task._attempts`);
    assert.ok(/ownKeys\.add\(ak\)/.test(win), `${tree}: every own attempt url must contribute its fileKey`);
    assert.ok(!/ownKeys\.add\(fileKey\(task\.url\)\)/.test(win),
        `${tree}: ownKeys must NOT include the task's own url — that would disable cross-item dedup entirely`);
    assert.ok(!/globalProcessedUrls\.delete/.test(win), `${tree}: the exemption must not delete cross-item bookkeeping`);
}
console.log('md-unit-smoke: filter-queue own-candidate locks hold (MAIN-02 second site)');

// --- The user's Stop must survive a worker restart (STOP-1, 2026-10-08) -------
// Measured: the worker dies mid-download, and a Stop that lands in that window is
// SWALLOWED — the next generation restored the session from the last flushed
// snapshot and ran it to `done` (paired-ending-stop2/3.log: the restored session
// came back with userCanceled = false). Nothing the stop did survives: userCanceled
// is in-memory and the snapshot drop is an async remove that a dying worker never
// completes. The stop is now recorded in storage.session, and a restore that finds a
// stop NEWER than the snapshot it would resume must cancel instead of resume. The
// rule is pure, so it is EXECUTED here; the wiring points are locked as text.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const core = readFileSync(join(repoRoot, `${tree}/mass-download/service-core.js`), 'utf8').replace(/\r\n/g, '\n');
    assert.ok(/function mdStopWins\(stopRec, snap\)/.test(core),
        `${tree}: STOP-1 — the stop-wins rule must be a pure function the harness can execute`);
    assert.ok(/mdMarkStopped\(\);/.test(cutFnFrom(core, 'handleStopScanning')),
        `${tree}: STOP-1 — a user stop must be recorded where a dying worker cannot lose it`);
    assert.ok(/mdClearStopped\(\);/.test(cutFnFrom(core, 'resetMassDownloadSession')),
        `${tree}: STOP-1 — a new session must not inherit the previous run's stop`);
    const restore = cutFnFrom(core, 'mdRestoreSession');
    assert.ok(/chrome\.storage\.session\.get\(\[MD_SNAPSHOT_KEY, MD_STOP_KEY\]\)/.test(restore),
        `${tree}: STOP-1 — the restore must read the stop record together with the snapshot`);
    assert.ok(/if \(mdStopWins\(r && r\[MD_STOP_KEY\], snap\)\)/.test(restore),
        `${tree}: STOP-1 — a restore that finds a newer stop must not resume the session`);
    assert.ok(/handleStopScanning\(\);/.test(restore),
        `${tree}: STOP-1 — it must cancel through the ONE cancel path, never a second, subtly different one`);
    // A stop OLDER than the snapshot belongs to an earlier run: cancelling a fresh
    // session because of it would be a worse bug than the one being fixed.
    const wins = new Function(`${cutFnFrom(core, 'mdStopWins')}\nreturn mdStopWins;`)();
    assert.strictEqual(wins({ at: 2000 }, { activeAt: 1000 }), true,
        `${tree}: STOP-1 — a stop recorded AFTER the snapshot ends the session`);
    assert.strictEqual(wins({ at: 1000 }, { activeAt: 2000 }), false,
        `${tree}: STOP-1 — a stop from an earlier run must NOT cancel a new session`);
    assert.strictEqual(wins(null, { activeAt: 1000 }), false,
        `${tree}: STOP-1 — no record means no stop`);
    assert.strictEqual(wins({}, { activeAt: 1000 }), false,
        `${tree}: STOP-1 — a malformed record must not cancel anything`);
    assert.strictEqual(wins({ at: 5 }, null), true,
        `${tree}: STOP-1 — a stop with no snapshot to compare against still ends the session`);
}
console.log('md-unit-smoke: the user stop survives a restart locks hold (STOP-1)');

// --- F-14 (2026-10-20): regression locks for the remediation contracts -------
// Small, source-cut or pure-function checks in the existing no-framework style.
const fsMod = await import('node:fs');
const readNorm = (tree, rel) =>
    fsMod.readFileSync(join(repoRoot, `${tree}/${rel}`), 'utf8').replace(/\r\n/g, '\n');
// 12.25: one shared grant matcher (common/grants.js) for worker + content.
const GrantsLib = (() => {
    const context = vm.createContext({ URL, RegExp, console });
    vm.runInContext(readNorm('src-mv3-overlay', 'common/grants.js'), context, { filename: 'common/grants.js' });
    return context.Grants;
})();
const cManifest = JSON.parse(fsMod.readFileSync(join(repoRoot, 'src-mv3-overlay/manifest.json'), 'utf8'));
const fManifest = JSON.parse(fsMod.readFileSync(join(repoRoot, 'src-mv3-overlay-firefox/manifest.json'), 'utf8'));
assert.ok(cManifest.permissions.includes('contextMenus'), 'F-05: Chrome must request contextMenus');
assert.ok(fManifest.permissions.includes('contextMenus'), 'F-05: Firefox must keep contextMenus');
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const manifest = JSON.parse(fsMod.readFileSync(join(repoRoot, `${tree}/manifest.json`), 'utf8'));
    const scripts = manifest.content_scripts || [];
    assert.strictEqual(scripts.length, 1, `F-01: ${tree} — one CSS-only content script entry is expected`);
    assert.deepStrictEqual(scripts[0].css, ['content/content.css'], `F-01: ${tree} — content_scripts only injects CSS`);
    assert.ok(!scripts[0].js, `F-01: ${tree} — no page-visible JS relay content script`);
    assert.ok(!fsMod.existsSync(join(repoRoot, `${tree}/content/relay.js`)),
        `F-01: ${tree} — the forgeable relay must stay deleted`);
}

for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const core = readNorm(tree, 'mass-download/service-core.js');
    const sw = readNorm(tree, 'background/service.js');
    const content = readNorm(tree, 'content/content.js');

    // F-04: grants survive storage as plain strings; invalid regexes are skipped safely.
    assert.strictEqual(GrantsLib.matches('https://example.com/a', { op: '!!', url: 'example\\.com' }), true,
        `F-04: ${tree} - a regex grant matches without .test on a string`);
    assert.strictEqual(GrantsLib.matches('https://example.com/a', { op: '!!', url: '[' }), false,
        `F-04: ${tree} - an invalid regex grant is skipped without throwing`);
    assert.strictEqual(GrantsLib.matches('https://example.com/a', { op: ';', url: 'x' }), false,
        `F-04: ${tree} - a semicolon grant is not a matcher rule`);
    assert.ok(/processedGrants\.push\(\{ op: grant\.op, url: grant\.url \}\)/.test(sw),
        `F-04: ${tree} - storage must receive plain {op,url}, never a RegExp`);

    // F-06: the single-save handoff passes the tab object, not a boolean.
    assert.ok(/download\(msg, sender\.tab, sendResponse\)/.test(sw),
        `F-06: ${tree} — download() must receive sender.tab`);
    assert.ok(/typeof tab === "object" \? tab\.id : null/.test(cutFnFrom(sw, 'download')),
        `F-06: ${tree} — download() must tolerate a missing tab`);

    // F-08: both referer handlers check session ownership before touching the counter.
    for (const fnName of ['handleRefererDownloadReady', 'handleRefererDownloadFailed']) {
        const fn = cutFnFrom(core, fnName);
        const guard = fn.indexOf('msg.session !== sessionId');
        const dec = fn.indexOf('activeRefererRetries = Math.max');
        assert.ok(guard >= 0 && dec > guard, `F-08: ${tree} — ${fnName} must guard before decrementing`);
    }

    // F-09/F-10: stale deltas and user cancels cannot write rows or leak slots.
    const onChanged = core.slice(core.indexOf('chrome.downloads.onChanged.addListener'));
    assert.ok(/existingTask\._session !== sessionId/.test(onChanged),
        `F-09: ${tree} — onChanged must reject an old-session task before any row write`);
    assert.ok(/userErr\.startsWith\("USER_"\)/.test(onChanged),
        `F-10: ${tree} — mass user-cancel must be terminal`);
    assert.ok(/delta\.error\?\.current\?\.startsWith\("USER_"\)/.test(sw),
        `F-10: ${tree} — single-save user-cancel must be terminal`);
    if (tree === 'src-mv3-overlay') {
        assert.ok(/task\._session !== sessionId/.test(cutFnFrom(core, 'mdTryOffscreenDownload')),
            `F-09: ${tree} — the offscreen fetch must re-check ownership after its await`);
    }

    // F-11: 404/410 never fall through to a doomed browser download.
    const failed = cutFnFrom(core, 'handleRefererDownloadFailed');
    assert.ok(/httpStatus === 404 \|\| httpStatus === 410/.test(failed),
        `F-11: ${tree} — 404/410 must fail after candidate exhaustion`);

    // CLEAR-SCOPE: Clear Completed / Clear All are result-data actions only.
    // Execute the real handlers with live queues/session stubs and assert that
    // queues, pause, held albums, active work and the initiator stay untouched;
    // rows, outcome ledger, stats and the snapshot are what change.
    for (const clearTree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
        const clearCore = readNorm(clearTree, 'mass-download/service-core.js');
        const clearWorld = new Function(`
let sessionId = 7, scanInProgress = true, contentScanDone = false, userCanceled = false;
let mdPaused = true, mdHeldPending = true, mdHeldReady = false;
let filterQueue = [1], downloadQueue = [2];
let activeFilters = 1, activeDownloads = 1, activeRefererRetries = 0;
let downloadProgress = {
    done: { url: 'done', status: 'completed' },
    bad: { url: 'bad', status: 'failed' },
    live: { url: 'live', status: 'downloading' }
};
let downloadStats = { found: 9, prefiltered: 8, skipped: 7, downloaded: 4 };
const MD_OUTCOME_KEYS = ['completed', 'failed', 'skipped', 'canceled'];
let mdSessionOutcomes = { completed: 1, failed: 1, skipped: 0, canceled: 2 };
let mdOutcomeByUrl = new Map([['done', 'completed'], ['bad', 'failed'], ['old', 'canceled']]);
let mdCompletedDownloadIds = new Map([[11, 'done'], [12, 'live']]);
let downloadInitiatorTabId = 4;
const calls = [];
function mdFlushSession() { calls.push('flush'); }
function sendToProgressTab(m) { calls.push(m); }
function handleStopScanning() { calls.push('STOP'); throw new Error('must not stop'); }
function resetMassDownloadSession() { calls.push('RESET'); throw new Error('must not reset'); }
${cutFnFrom(clearCore, 'handleClearCompleted')}
${cutFnFrom(clearCore, 'handleClearAll')}
return {
    runCompleted: handleClearCompleted,
    runAll: handleClearAll,
    state: () => ({
        sessionId, scanInProgress, contentScanDone, userCanceled, mdPaused,
        mdHeldPending, mdHeldReady, filterQueue, downloadQueue,
        activeFilters, activeDownloads, activeRefererRetries,
        rows: Object.keys(downloadProgress), stats: downloadStats,
        outcomes: Object.assign({}, mdSessionOutcomes),
        ledger: Array.from(mdOutcomeByUrl.entries()),
        completedIds: Array.from(mdCompletedDownloadIds.entries()),
        initiator: downloadInitiatorTabId, calls
    })
};`)();
        clearWorld.runCompleted();
        let st = clearWorld.state();
        assert.deepStrictEqual(st.rows, ['bad', 'live'], `CLEAR-COMPLETED: ${clearTree} — only completed rows clear`);
        assert.strictEqual(st.stats.downloaded, 0, `CLEAR-COMPLETED: ${clearTree} — downloaded transition counter clears`);
        assert.strictEqual(st.stats.found, 9, `CLEAR-COMPLETED: ${clearTree} — scan counters stay`);
        assert.strictEqual(st.outcomes.completed, 0, `CLEAR-COMPLETED: ${clearTree} — completed ledger bucket clears`);
        assert.strictEqual(st.outcomes.failed, 1, `CLEAR-COMPLETED: ${clearTree} — failed bucket stays`);
        assert.deepStrictEqual(st.ledger, [['bad', 'failed'], ['old', 'canceled']],
            `CLEAR-COMPLETED: ${clearTree} - only completed outcomes leave the ledger`);
        assert.deepStrictEqual(st.completedIds, [[12, 'live']],
            `CLEAR-COMPLETED: ${clearTree} - completed download ids follow their cleared rows`);
        assert.strictEqual(st.sessionId, 7, `CLEAR-COMPLETED: ${clearTree} — session identity untouched`);
        assert.strictEqual(st.scanInProgress, true, `CLEAR-COMPLETED: ${clearTree} — running session untouched`);
        assert.strictEqual(st.mdPaused, true, `CLEAR-COMPLETED: ${clearTree} — pause untouched`);
        assert.strictEqual(st.mdHeldPending, true, `CLEAR-COMPLETED: ${clearTree} — held albums untouched`);
        assert.deepStrictEqual(st.filterQueue, [1], `CLEAR-COMPLETED: ${clearTree} — filter queue untouched`);
        assert.deepStrictEqual(st.downloadQueue, [2], `CLEAR-COMPLETED: ${clearTree} — download queue untouched`);
        assert.strictEqual(st.activeDownloads, 1, `CLEAR-COMPLETED: ${clearTree} — active work untouched`);
        assert.ok(st.calls.includes('flush'), `CLEAR-COMPLETED: ${clearTree} — snapshot must be refreshed`);
        assert.ok(st.calls.some(c => c && c.cmd === 'updateStats'), `CLEAR-COMPLETED: ${clearTree} — progress tab must get the cleared stats`);

        clearWorld.runAll();
        st = clearWorld.state();
        assert.deepStrictEqual(st.rows, [], `CLEAR-ALL: ${clearTree} — all rows clear`);
        assert.deepStrictEqual(st.stats, { found: 0, prefiltered: 0, skipped: 0, downloaded: 0 },
            `CLEAR-ALL: ${clearTree} — stats reset`);
        assert.deepStrictEqual(st.outcomes, { completed: 0, failed: 0, skipped: 0, canceled: 0 },
            `CLEAR-ALL: ${clearTree} — outcome buckets reset`);
        assert.deepStrictEqual(st.ledger, [], `CLEAR-ALL: ${clearTree} - outcome ledger clears`);
        assert.deepStrictEqual(st.completedIds, [], `CLEAR-ALL: ${clearTree} - completed download ids clear`);
        assert.strictEqual(st.sessionId, 7, `CLEAR-ALL: ${clearTree} — session identity untouched`);
        assert.strictEqual(st.scanInProgress, true, `CLEAR-ALL: ${clearTree} — running session untouched`);
        assert.strictEqual(st.contentScanDone, false, `CLEAR-ALL: ${clearTree} — scan phase untouched`);
        assert.strictEqual(st.userCanceled, false, `CLEAR-ALL: ${clearTree} — cancel flag untouched`);
        assert.strictEqual(st.mdPaused, true, `CLEAR-ALL: ${clearTree} — pause untouched`);
        assert.strictEqual(st.mdHeldPending, true, `CLEAR-ALL: ${clearTree} — held albums untouched`);
        assert.deepStrictEqual(st.filterQueue, [1], `CLEAR-ALL: ${clearTree} — filter queue untouched`);
        assert.deepStrictEqual(st.downloadQueue, [2], `CLEAR-ALL: ${clearTree} — download queue untouched`);
        assert.strictEqual(st.activeFilters, 1, `CLEAR-ALL: ${clearTree} — active filters untouched`);
        assert.strictEqual(st.activeDownloads, 1, `CLEAR-ALL: ${clearTree} — active downloads untouched`);
        assert.strictEqual(st.initiator, 4, `CLEAR-ALL: ${clearTree} — initiator tab untouched`);
        assert.strictEqual(st.calls.filter(c => c === 'STOP' || c === 'RESET').length, 0,
            `CLEAR-ALL: ${clearTree} — must not stop or reset the session`);
    }

    // F-15: sorted insertion is stable for equal orders. Start empty so the
    // queue is sorted after every call (the production invariant).
    const queue = [];
    const insert = new Function('downloadQueue', `${cutFnFrom(core, 'mdInsertDownload')}\nreturn mdInsertDownload;`)(queue);
    [3, 1, 2, 4, 0, 2].forEach(n => insert({ _order: n }));
    assert.deepStrictEqual(queue.map(t => t._order), [0, 1, 2, 2, 3, 4],
        `F-15: ${tree} — mdInsertDownload must sort stably`);
    assert.ok(!/downloadQueue\.push\(/.test(core), `F-15: ${tree} — no direct downloadQueue.push may remain`);
    for (const fnName of ['advanceToNextCandidate', 'requeueNextCandidateForFilter', 'mdRetryInterruptedDownload']) {
        assert.ok(/_order: task\._order/.test(cutFnFrom(core, fnName)),
            `F-15: ${tree} — ${fnName} clone must preserve page order`);
    }
    assert.ok(/order: t\._order \|\| 0/.test(core) && /_order: Number\(s\.order\) \|\| 0/.test(core),
        `F-15: ${tree} — snapshot/restore must carry page order`);

    // F-12: the snapshot fitter obeys a byte budget and strips the heavy fields
    // that count caps miss. Session identity must survive.
    const fitWorld = new Function(`
const MD_SNAPSHOT_MAX_BYTES = 7 * 1024 * 1024;
${cutFnFrom(core, 'mdSnapshotBytes')}
${cutFnFrom(core, 'mdStripSnapshotHeavy')}
${cutFnFrom(core, 'mdFitSnapshot')}
return { fit: mdFitSnapshot, bytes: mdSnapshotBytes };`)();
    const huge = {
        sessionId: 42, runOrigin: 1, initiatorTab: 9,
        rows: Array.from({ length: 1000 }, (_, i) => ({ url: 'u' + i, task: { url: 'u' + i } })),
        filterQueue: [], downloadQueue: [], processedUrls: [], processedHashes: []
    };
    const fitted = fitWorld.fit(huge, 256 * 1024);
    assert.ok(fitWorld.bytes(fitted) <= 256 * 1024, `F-12: ${tree} — fitted snapshot must fit the budget`);
    assert.strictEqual(fitted.sessionId, 42, `F-12: ${tree} — session identity must not be trimmed`);
    assert.strictEqual(fitted.rows[fitted.rows.length - 1].url, 'u999',
        `F-12: ${tree} — trimming must keep the newest row`);
    const heavy = {
        sessionId: 1, rows: [{ url: 'big', task: { url: 'big', elementInfo: 'x'.repeat(1024 * 1024) } }],
        filterQueue: [], downloadQueue: [], processedUrls: [], processedHashes: []
    };
    const shrunk = fitWorld.fit(heavy, 64 * 1024);
    assert.strictEqual(shrunk.rows[0].task.elementInfo, null,
        `F-12: ${tree} — a huge elementInfo must be stripped before dropping the snapshot`);
    assert.ok(/const write = function \(payload\) \{\s*return chrome\.storage\.session\.set\(\{ \[MD_SNAPSHOT_KEY\]: payload \}\)/.test(core)
        && /mdFitSnapshot\(mdBuildSnapshot\(\), 2 \* 1024 \* 1024\)/.test(core),
        `F-12: ${tree} — a quota failure must retry with a smaller payload`);

    // F-13: path case is identity; scheme/host/fragment normalize through URL.
    const key = new Function(`${cutFnFrom(core, 'mdWrittenUrlKey')}\nreturn mdWrittenUrlKey;`)();
    assert.notStrictEqual(key('https://Host/A.JPG#x'), key('https://host/a.jpg'),
        `F-13: ${tree} — A.JPG and a.jpg are distinct files`);
    assert.strictEqual(key('HTTPS://Host/A.JPG#x'), key('https://host/A.JPG'),
        `F-13: ${tree} — scheme/host case and fragment must normalize`);
    assert.strictEqual(key('//host/a.jpg'), 'https://host/a.jpg',
        `F-13: ${tree} — protocol-relative URLs must resolve`);

}// F-01/F-02/F-03: source-level locks for the transport, trust, and DOM boundaries.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const content = readNorm(tree, 'content/content.js');
    const app = readNorm(tree, 'common/app.js');
    const sw = readNorm(tree, 'background/service.js');
    assert.ok(!/cmd === ["']relay["']/.test(content), `F-01: ${tree} — no page postMessage relay branch`);
    assert.ok(!/vdfDpshPtdhhd|winOnMessage/.test(content) && !/vdfDpshPtdhhd/.test(app),
        `F-01: ${tree} — iframe messaging must not use the page-visible postMessage bridge`);
    assert.ok(/cmd: "from_frame"/.test(content) && /cmd: "to_frame"/.test(content)
        && /onIframeMessage: function/.test(content),
        `F-01: ${tree} — iframe messages travel over extension runtime messaging`);
    assert.ok(/case "from_frame":[\s\S]{0,260}sender\.frameId/.test(sw),
        `F-01: ${tree} — the worker routes from_frame by sender.frameId`);
    assert.ok(!/attachShadow\(\{ mode: "open" \}\)/.test(content), `F-03: ${tree} — the toolbar shadow root must be closed`);
    assert.ok(!/ROOT\.shadowRoot/.test(content), `F-03: ${tree} — no code may read host.shadowRoot`);
    assert.ok(/if \(!e\.isTrusted\) return;/.test(content), `F-03: ${tree} — toolbar clicks must be trusted`);
    assert.ok(/function eventTarget\(e\) \{[\s\S]{0,500}PVI\.ROOT_SHADOW\.elementFromPoint/.test(content),
        `F-03: ${tree} - closed-shadow mouse events resolve their inner target via ROOT_SHADOW`);
    assert.ok(/releaseFreeze = function \(e\) \{[\s\S]{0,400}const target = eventTarget\(e\);/.test(content)
        && /onMouseDown = function \(e\) \{[\s\S]{0,900}const target = eventTarget\(e\);/.test(content)
        && /fzClickAct: function \(e\) \{[\s\S]{0,500}const target = eventTarget\(e\);/.test(content),
        `F-03: ${tree} - global mouse handlers must use eventTarget() (toolbar clicks in closed shadow)`);
    assert.ok(/if \(!event\.isTrusted\) return;/.test(app), `F-03: ${tree} — keyboard input must be trusted`);
    // F-02 was reverted: a manual Update applies immediately (no trust/hash gate),
    // and the sieve keeps updating automatically. Only the invisible transport
    // guards (HTTPS, size cap) remain.
    assert.ok(!/sieveUpdatePending|sieveTrust(Hash|Repo)/.test(cutFnFrom(sw, 'updateSieve')),
        `F-02: ${tree} — updateSieve must apply the downloaded sieve without a consent gate`);
    assert.ok(/protocol !== "https:"/.test(cutFnFrom(sw, 'updateSieve')),
        `F-02: ${tree} — the HTTPS transport guard stays`);
    const defaults = JSON.parse(readNorm(tree, 'data/defaults.json'));
    assert.strictEqual(defaults.tls.autoUpdateSieve, true, `F-02: ${tree} — automatic sieve updates stay on by default`);
    assert.ok(!('sieveTrustRepo' in defaults) && !('sieveTrustHash' in defaults),
        `F-02: ${tree} — no trust defaults are stored`);
}

for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const service = readNorm(tree, 'background/service.js');
    assert.ok(/^chrome\.runtime\.onUserScriptConnect\?\.addListener\(mdRegisterContentPort\);$/m.test(service),
        `F-01: ${tree} — onUserScriptConnect is registered at top level`);
    const transportWorld = new Function('platform', `
const mdContentPorts = new Map();
${cutFnFrom(service, 'mdRegisterContentPort')}
${cutFnFrom(service, 'mdHasContentPort')}
${cutFnFrom(service, 'mdWaitForContentPort')}
${cutFnFrom(service, 'mdPostToContentPorts')}
${cutFnFrom(service, 'mdSendToContent')}
return { register: mdRegisterContentPort, send: mdSendToContent, ports: mdContentPorts };`)(tree.endsWith('firefox') ? 'firefox' : 'chrome');
    const sent = [];
    const fakePort = {
        sender: { tab: { id: 5 }, frameId: 0 },
        onDisconnect: { addListener: function (fn) { this.fn = fn; } },
        postMessage: function (m) { sent.push(m); }
    };
    transportWorld.register(fakePort);
    await transportWorld.send(5, { cmd: 'frame0' }, { frameId: 0 });
    assert.strictEqual(sent.length, 1, `F-01: ${tree} — mdSendToContent delivers to the matching frame`);
    await assert.rejects(transportWorld.send(5, { cmd: 'frame1' }, { frameId: 1 }), /No user-script port/,
        `F-01: ${tree} — mdSendToContent must reject when no matching frame has a port`);
    fakePort.onDisconnect.fn();
    assert.strictEqual(transportWorld.ports.size, 0, `F-01: ${tree} — a disconnected port must be forgotten`);
}
// Chrome normal path (no ports) still uses tabs.sendMessage and returns its answer.
{
    const service = readNorm('src-mv3-overlay', 'background/service.js');
    const calls = [];
    const world = new Function('platform', 'chrome', `
const mdContentPorts = new Map();
${cutFnFrom(service, 'mdRegisterContentPort')}
${cutFnFrom(service, 'mdHasContentPort')}
${cutFnFrom(service, 'mdWaitForContentPort')}
${cutFnFrom(service, 'mdPostToContentPorts')}
${cutFnFrom(service, 'mdSendToContent')}
return mdSendToContent;`)( 'chrome', {
        tabs: { sendMessage: function (tabId, message, options) { calls.push({ tabId, message, options }); return Promise.resolve({ ok: true }); } }
    });
    const answer = await world(7, { cmd: 'probe' }, { frameId: 2 });
    assert.deepStrictEqual(answer, { ok: true }, 'F-01: Chrome tabs.sendMessage answer is returned');
    assert.deepStrictEqual(calls, [{ tabId: 7, message: { cmd: 'probe' }, options: { frameId: 2 } }],
        'F-01: Chrome normal path targets the requested frame');
}
// Chrome fallback path: once a port exists for a tab, messages use the port (not tabs.sendMessage).
{
    const service = readNorm('src-mv3-overlay', 'background/service.js');
    const portSent = [];
    let tabsCalls = 0;
    const world = new Function('platform', 'chrome', `
const mdContentPorts = new Map();
${cutFnFrom(service, 'mdRegisterContentPort')}
${cutFnFrom(service, 'mdHasContentPort')}
${cutFnFrom(service, 'mdWaitForContentPort')}
${cutFnFrom(service, 'mdPostToContentPorts')}
${cutFnFrom(service, 'mdSendToContent')}
return { send: mdSendToContent, register: mdRegisterContentPort };`)( 'chrome', {
        tabs: { sendMessage: function () { tabsCalls++; return Promise.resolve('tabs'); } }
    });
    world.register({
        sender: { tab: { id: 9 }, frameId: 0 },
        onDisconnect: { addListener() {} },
        postMessage: (m) => portSent.push(m),
    });
    await world.send(9, { cmd: 'via-port' }, { frameId: 0 });
    assert.strictEqual(tabsCalls, 0, 'F-01: Chrome fallback uses the private port when present');
    assert.deepStrictEqual(portSent, [{ cmd: 'via-port' }], 'F-01: Chrome fallback port receives the message');
    // Another tab without a port still uses tabs.sendMessage.
    assert.strictEqual(await world.send(10, { cmd: 'other-tab' }, { frameId: 0 }), 'tabs',
        'F-01: a port in one tab must not reroute another tab');
    assert.strictEqual(tabsCalls, 1, 'F-01: tab without port keeps the normal Chrome transport');
}

// F-04: invalid stored regexes never throw in the shared matcher.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    assert.strictEqual(GrantsLib.matches('https://example.com/(x)', { op: '!~', url: '(' }), false,
        `F-04: ${tree} - a malformed direct grant returns false without throwing`);
}

// MENU-1 (2026-10-22): onInstalled and the boot-time updatePrefs both reconcile
// the ignore-element menu; two interleaved remove->create pairs produced
// "Cannot create item with duplicate id ignore-element" on every reload. The
// transaction must stay serialized and every create must consume lastError.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const sw = readNorm(tree, 'background/service.js');
    assert.ok(/let ignoreMenuSync = Promise\.resolve\(\);/.test(sw),
        `MENU-1: ${tree} — the menu transaction is serialized`);
    assert.ok(/ignoreMenuSync = ignoreMenuSync\.then\(\(\) => syncIgnoreElementMenu\(enabled\)\)/.test(sw),
        `MENU-1: ${tree} — every reconcile goes through the same chain`);
    assert.ok(/chrome\.contextMenus\.remove\("ignore-element", function \(\) \{/.test(sw),
        `MENU-1: ${tree} — remove completes before the next create (callback form)`);
    const re = /chrome\.contextMenus\.create\(\{[\s\S]{0,300}?id: "ignore-element"[\s\S]{0,300}?\}, function \(\) \{/;
    assert.ok(re.test(sw), `MENU-1: ${tree} — the ignore-element create callback consumes lastError`);
    assert.ok(!/chrome\.contextMenus\.create\(\{\s*id: "open-options"/.test(sw),
        `MENU-1: ${tree} — do not duplicate Chrome's built-in Options menu item (options_ui)`);
    assert.ok(/for \(const id of \["open-options", "edit-site-rule"\]\)/.test(sw),
        `MENU-1: ${tree} — stale open-options items from older builds are still removed`);
    assert.ok(/chrome\.contextMenus\.create\(\{\s*id: "edit-site-rule"/.test(sw),
        `MENU-1: ${tree} — the edit-site-rule toolbar item stays`);
}

// NAME-1 (2026-10-22): a single save whose resolved URL carries no extension
// must take the media-type hint instead of landing as an unopenable file.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const sw = readNorm(tree, 'background/service.js');
    assert.ok(/let filename = mdWithExtension\(msg\.filename, ext\) \|\| msg\.urlName;/.test(sw),
        `NAME-1: ${tree} — a supplied name never gains a second extension`);
    assert.ok(/const named = mdWithExtension\(base, ext\);\s*\n\s*if \(named && named !== base/.test(sw),
        `NAME-1: ${tree} — an extensionless name takes the type hint`);
}

// F-12: a quota rejection retries with a smaller payload, and a second failure
// is reported instead of being swallowed.
const makeFlushWorld = (failures) => new Function(`
let mdPersistBusy = false, mdSnapshotError = null;
let scanInProgress = true;
let mdSessionPrivate = false;
const manifest = { name: 'test' };
const MD_SNAPSHOT_KEY = 'k';
const MD_SNAPSHOT_MAX_BYTES = 7 * 1024 * 1024;
const sets = [];
const chrome = { storage: { session: { set: function (payload) {
    sets.push(payload);
    return sets.length <= ${failures} ? Promise.reject(new Error('quota')) : Promise.resolve();
} } } };
function mdSchedulePersist() {}
function mdDropSessionSnapshot() {}
function mdBuildSnapshot() {
    return {
        sessionId: 1, rows: Array.from({ length: 1200 }, function (_, i) {
            return { url: 'u' + i, task: { url: 'u' + i, blob: 'x'.repeat(2000) } };
        }), filterQueue: [], downloadQueue: [], processedUrls: [], processedHashes: []
    };
}
${cutFnFrom(readNorm('src-mv3-overlay', 'mass-download/service-core.js'), 'mdSnapshotBytes')}
${cutFnFrom(readNorm('src-mv3-overlay', 'mass-download/service-core.js'), 'mdStripSnapshotHeavy')}
${cutFnFrom(readNorm('src-mv3-overlay', 'mass-download/service-core.js'), 'mdFitSnapshot')}
${cutFnFrom(readNorm('src-mv3-overlay', 'mass-download/service-core.js'), 'mdFlushSession')}
return {
    run: mdFlushSession,
    state: function () { return { busy: mdPersistBusy, error: mdSnapshotError, sets: sets }; }
};`)();
const retryWorld = makeFlushWorld(1);
retryWorld.run();
await new Promise(resolve => setTimeout(resolve, 20));
let retryState = retryWorld.state();
assert.strictEqual(retryState.sets.length, 2, 'F-12: one quota rejection must trigger exactly one retry');
assert.ok(JSON.stringify(retryState.sets[1]).length < JSON.stringify(retryState.sets[0]).length,
    'F-12: the retry must use a genuinely smaller snapshot');
assert.strictEqual(retryState.error, null, 'F-12: a successful retry clears snapshotError');
assert.strictEqual(retryState.busy, false, 'F-12: mdPersistBusy must be released after the retry');
const failWorld = makeFlushWorld(2);
failWorld.run();
await new Promise(resolve => setTimeout(resolve, 20));
assert.ok(failWorld.state().error, 'F-12: two failures must surface snapshotError');
assert.strictEqual(failWorld.state().busy, false, 'F-12: mdPersistBusy must be released after failure');

// --- GRANTS-1 (2026-11-05, upstream #164): single-char grant ops are host-anchored.
// 12.25 moved the matcher into common/grants.js (Grants.matches / Grants.isBlocked);
// the overlay content and worker now share that one module instead of two parsers.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const matcher = GrantsLib.matches;
    assert.strictEqual(matcher('https://yandex.com/images/123', { op: '!', url: 'x.com/' }), false,
        `GRANTS-1: ${tree} - '!:x.com/' must not match yandex.com (suffix-host)`);
    assert.strictEqual(matcher('https://x.com/', { op: '!', url: 'x.com/' }), true,
        `GRANTS-1: ${tree} - '!:x.com/' must match x.com itself`);
    assert.strictEqual(matcher('https://sub.x.com/pic.jpg', { op: '!', url: 'x.com/' }), true,
        `GRANTS-1: ${tree} - subdomains of the rule host must match`);
    assert.strictEqual(matcher('https://notx.com/', { op: '!', url: 'x.com/' }), false,
        `GRANTS-1: ${tree} - a host merely ending in the rule text must not match`);
    assert.strictEqual(matcher('https://x.com/img/7', { op: '!', url: 'x.com/img' }), true,
        `GRANTS-1: ${tree} - a rule with a path matches that path`);
    assert.strictEqual(matcher('https://x.com/other', { op: '!', url: 'x.com/img' }), false,
        `GRANTS-1: ${tree} - a rule with a path must not match other paths`);
    assert.strictEqual(matcher('https://x.com/', { op: '!!', url: 'x\\.com/' }), true,
        `GRANTS-1: ${tree} - double-char ops stay user-authored regexes`);
    assert.strictEqual(matcher('https://anything.example/', { op: '!', url: '*' }), true,
        `GRANTS-1: ${tree} - the '*' wildcard keeps matching everything`);
    assert.strictEqual(matcher('http://localhost:8080/app', { op: '!', url: 'localhost:8080/' }), true,
        `GRANTS-PORT: ${tree} - a port rule matches its own port`);
    assert.strictEqual(matcher('http://localhost/app', { op: '!', url: 'localhost:8080/' }), false,
        `GRANTS-PORT: ${tree} - a port rule must not match the bare host`);
    assert.strictEqual(matcher('https://x.com:443/a', { op: '!', url: 'x.com/' }), true,
        `GRANTS-PORT: ${tree} - a no-port rule matches any port (default-port URLs included)`);
    assert.strictEqual(GrantsLib.isBlocked('https://x.com/a', [{ op: '!', url: 'x.com/' }]), true,
        `GRANTS-1: ${tree} - isBlocked agrees with the shared matcher`);
    assert.strictEqual(GrantsLib.isBlocked('https://x.com/a', [{ op: '!', url: 'x.com/' }, { op: '~', url: 'x.com/' }]), false,
        `GRANTS-1: ${tree} - a later allow rule unblocks the site`);
    const grantsContent = readNorm(tree, 'content/content.js');
    assert.ok(/if \(g\.op\[0\] === "!" && Grants\.matches\(url, g\)\)/.test(grantsContent),
        `GRANTS-1: ${tree} - isUrlIgnored must use the shared Grants.matches`);
    assert.ok(!/^\s*if \(g\.op\[0\] === "!" && \(typeof g\.url\.test === "function" \? g\.url\.test\(url\) : url\.includes\(g\.url\)\)\) \{\s*$/m.test(grantsContent),
        `GRANTS-1: ${tree} - the old unconditional substring condition must be gone from isUrlIgnored`);
    assert.ok(!/function mdGrantHostRule|function mdGrantMatches|function mdCompileGrants/.test(readNorm(tree, 'background/service.js')),
        `GRANTS-1: ${tree} - the old worker grant parsers must be gone (shared Grants module)`);
}

// --- TRIAGE C1 (2026-11-05): the resolve chain must not answer twice --------
// A content-type media resolve posts answer #1, returns null, and the next
// .then used to run body.slice(0, 4096) on it - the TypeError went to the
// catch, which posted answer #2 for the SAME id (TRIAGE_CIVITAI_PERF2_HOVER 4).
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const svc = readNorm(tree, 'background/service.js');
    const armed = /^[ 	]*if \(body === null\) return;[ 	]*$/m.test(svc);
    const stillCommented = /^[ 	]*\/\/ ?if \(body === null\) return;/m.test(svc);
    assert.ok(armed && !stillCommented,
        `TRIAGE C1: ${tree} - the resolve chain's null-body guard must be armed (not commented)`);
}

console.log('md-unit-smoke: remediation contracts (F-04..F-13) hold in both trees');

// ===========================================================================
// 2026-11-29 — locks for the post-11.14 audit fixes.
// Each block below pins a regression that a previous "green" lock did not see:
// the grants toggle wrote an origin no matcher could read, the single-save
// reply gained a callback that swallowed the page-fetch trigger, the poller
// key ignored the walk position, the resize mode lost its legacy format, and
// the toast was a child of the popup that reset() hides.
// ===========================================================================

// A `var name = function…` cutter that tolerates the no-space form
// (`function(url)`) used by isUrlIgnored.
const cutVarFnAny = (source, name) => {
    const start = source.indexOf(`var ${name} = function`);
    assert.ok(start >= 0, `var ${name} not found`);
    const end = source.indexOf('\n    }', start);
    assert.ok(end > start, `var ${name} has no closer`);
    return source.slice(start, end + 6);
};

// cutFnBalanced starts at "function name(", which drops a leading `async ` and
// turns an awaited body into a syntax error. Keep the keyword.
const cutAsyncFn = (source, name) => {
    const at = source.indexOf(`function ${name}(`);
    assert.ok(at >= 0, `function ${name} not found`);
    const start = source.slice(at - 6, at) === 'async ' ? at - 6 : at;
    let depth = 0;
    for (let j = source.indexOf('{', start); j < source.length; j++) {
        if (source[j] === '{') depth++;
        else if (source[j] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, j + 1);
        }
    }
    throw new Error(`unbalanced braces while extracting ${name}`);
};

// --- G1/N2/G9: ONE grant table, run against BOTH parsers -------------------
// The site toggle (worker: mdGrantMatches) and the element ignore list
// (content: isUrlIgnored) read the same user syntax, and they drifted: the port
// taught the worker about ports but neither side about the scheme, while the
// real toggle writes "https://x.com/". The old lock tested "localhost:8080/",
// an input the product could not produce, so it certified the bug.
const grantCases = [
    // what grantsAdd actually writes after upstream 11.14 (origin + "/")
    ['!', 'https://x.com/', 'https://x.com/a', true],
    ['!', 'https://x.com/', 'https://sub.x.com/a', true],
    ['!', 'https://x.com/', 'https://yandex.com/images', false],
    ['!', 'http://localhost:8080/', 'http://localhost:8080/app', true],
    ['!', 'http://localhost:8080/', 'http://localhost/app', false],
    // rules stored by older releases (host + "/") must keep working
    ['!', 'x.com/', 'https://x.com/a', true],
    ['!', 'x.com/', 'https://notx.com/', false],
    ['!', 'x.com:8080/', 'http://x.com:8080/a', true],
    ['!', 'x.com:8080/', 'http://x.com/a', false],
    ['!', 'x.com/img', 'https://x.com/img/7', true],
    ['!', 'x.com/img', 'https://x.com/other', false],
    // the wildcard must mean the same on both sides (content lacked it)
    ['!', '*', 'https://anything.example/', true],
    // double-char ops stay user-authored regexes on both sides
    ['!!', 'x\\.com/', 'https://x.com/', true],
];
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const sw = readNorm(tree, 'background/service.js');
    const contentSrc = readNorm(tree, 'content/content.js');
    const swMatcher = GrantsLib.matches;
    const contentMatcher = new Function('cfg', 'Grants', `
${cutVarFnAny(contentSrc, 'isUrlIgnored')}
return isUrlIgnored;`);

    for (const [op, rule, url, expected] of grantCases) {
        const swHit = swMatcher(url, { op, url: rule });
        assert.strictEqual(!!swHit, expected,
            `GRANT-PARITY: ${tree} - worker matcher: "${op}:${rule}" vs ${url} should be ${expected}`);
        const contentHit = contentMatcher({
            hz: { grantUrlsEnabled: true },
            grantUrls: [{ op, url: rule }],
        }, GrantsLib)(url);
        assert.strictEqual(!!contentHit, expected,
            `GRANT-PARITY: ${tree} - content matcher: "${op}:${rule}" vs ${url} should be ${expected}`);
    }
}
console.log('md-unit-smoke: grant matcher parity locked (both trees)');

// --- G2: the single save must not pass a reply callback --------------------
// `Port.send(msg)` without a callback routes the worker's answer into
// PVI.onMessage. That same answer is ALSO the fallback trigger
// ({cmd:"download", alterDownload:true}) for the page-context retry; a sender
// callback swallows it, and a 4xx host outside the DNR registry silently
// downloads nothing (2026-11-28 AUD-1). Execute the real call site.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const urlHostSrc = cutFnBalanced(contentSrc, 'urlHost');
    const urlHost = new Function(`${urlHostSrc}\nreturn urlHost;`)();
    const downloadSrc = cutAsyncFn(contentSrc, 'download');

    // wiring: the dispatcher must handle both terminal answers
    assert.ok(/d\.cmd === "download_done"/.test(contentSrc),
        `SINGLE-SAVE: ${tree} — PVI.onMessage must handle download_done`);
    assert.ok(/d\.cmd === "download_failed"/.test(contentSrc),
        `SINGLE-SAVE: ${tree} — PVI.onMessage must handle download_failed`);

    const calls = [];
    const PVI = {
        showMsg: () => {},
        galleryState: 0,
        stack: {},
        TRG: { href: 'https://page.example/p' },
        CNT: {}, VID: {}, IMG: {},
        isVideo: () => false,
    };
    const Port = { send: (...args) => { calls.push(args); return Promise.resolve(); } };
    const make = new Function('PVI', 'Port', '_', 'getSrc', 'win', 'platform', 'urlHost', 'cfg', `
${downloadSrc}
return download;`);
    const save = make(PVI, Port, (s) => s, () => null, { location: { hostname: 'page.example' } }, 'chrome', urlHost, {});
    await save({ url: 'https://cdn.example/a.jpg' });

    assert.strictEqual(calls.length, 1, `SINGLE-SAVE: ${tree} — one message per save`);
    const [sent, callback] = calls[0];
    assert.strictEqual(sent.cmd, 'download', `SINGLE-SAVE: ${tree} — the save sends cmd:download`);
    assert.strictEqual(sent.url, 'https://cdn.example/a.jpg', `SINGLE-SAVE: ${tree} — the media URL is sent`);
    assert.strictEqual(callback, undefined,
        `SINGLE-SAVE: ${tree} — a reply callback would swallow the alterDownload fallback trigger`);
}
console.log('md-unit-smoke: single-save reply routing locked (both trees)');

// --- G4: the poller key tracks the walk position ---------------------------
// Phase "scan" with standing counters is still a live scan: the walk publishes
// "Scanning X/Y" every 20 elements, and the poller's 5-minute give-up must see
// that as a change (the banner froze on slow sites otherwise).
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const keyFn = new Function(`
${cutVarFn(contentSrc, '_mdCount')}
${cutVarFn(contentSrc, '_mdStatusKey')}
return _mdStatusKey;`)();
    const outcomes = { completed: 1, failed: 0, skipped: 0, canceled: 0 };
    const pending = { filtering: 0, downloading: 1, queued: 3, retries: 0, idleSec: 1 };
    assert.notStrictEqual(
        keyFn('scan', outcomes, pending, 'Scanning 20/142 elements…'),
        keyFn('scan', outcomes, pending, 'Scanning 40/142 elements…'),
        `WALK-KEY: ${tree} — a moved walk position must count as a change`);
    assert.strictEqual(
        keyFn('scan', outcomes, pending, 'Scanning 20/142 elements…'),
        keyFn('scan', outcomes, pending, 'Scanning 20/142 elements…'),
        `WALK-KEY: ${tree} — an identical state must keep the same key`);
}
console.log('md-unit-smoke: session status key tracks walkStatus (both trees)');

// --- G5: the legacy memory format (a KEY) still resolves to a mode ---------
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const constStart = contentSrc.indexOf('const RESIZE_MODE = {');
    assert.ok(constStart >= 0, `RESIZE-MODE: ${tree} — RESIZE_MODE not found`);
    const constEnd = contentSrc.indexOf('\n    };', constStart);
    const constSrc = contentSrc.slice(constStart, constEnd + 6);
    const keys = { mOrig: 'o', mFit: 'f', mFitW: 'w', mFitH: 'h', mFitBoth: 'b', mZoomLock: 'z' };
    const toMode = new Function('cfg', `
${constSrc}
${cutFnBalanced(contentSrc, 'keyToResizeMode')}
return keyToResizeMode;`)({ keys });
    assert.strictEqual(toMode('f'), 'fit', `RESIZE-MODE: ${tree} — "f" (2026.11.05.1 storage) is fit`);
    assert.strictEqual(toMode('z'), 'zoomlock', `RESIZE-MODE: ${tree} — "z" is zoomlock`);
    assert.strictEqual(toMode('fit'), undefined, `RESIZE-MODE: ${tree} — a mode name is not a key`);
    assert.ok(/mode = keyToResizeMode\(cfg\.hz\.resizeMode\)/.test(contentSrc),
        `RESIZE-MODE: ${tree} — fzEnable must map the stored value through keyToResizeMode`);
}
console.log('md-unit-smoke: legacy resizeMode maps to a mode (both trees)');

// --- G10: a non-URL "link" must not abort the save -------------------------
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const urlHost = new Function(`${cutFnBalanced(contentSrc, 'urlHost')}\nreturn urlHost;`)();
    assert.strictEqual(urlHost(''), '', `URL-HOST: ${tree} — empty input yields an empty domain`);
    assert.strictEqual(urlHost('not a url at all'), '', `URL-HOST: ${tree} — junk yields an empty domain`);
    assert.strictEqual(urlHost(true), '', `URL-HOST: ${tree} — the IMGS_c death marker (true) yields ""`);
    assert.strictEqual(urlHost('https://x.com/a'), 'x.com', `URL-HOST: ${tree} — a real URL yields its host`);
    assert.strictEqual(urlHost('blob:chrome-extension://abc/1'), '', `URL-HOST: ${tree} — blob URLs have no host`);
    assert.ok(/urlHost\(link\)/.test(contentSrc) && /urlHost\(src\)/.test(contentSrc),
        `URL-HOST: ${tree} — download() must use urlHost instead of a bare new URL`);
}
console.log('md-unit-smoke: urlHost guards non-URL input (both trees)');

// --- G8/N4: 12.25 message-area toast lives in the shadow root ---------------
// The overlay now uses upstream's #imagus-message-area queue (.imagus-message)
// with the hz.displayMessages no-messages class, still appended to docEl.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const css = readNorm(tree, 'content/styles.css');
    assert.ok(/docEl\.appendChild\(PVI\.MSG\)/.test(contentSrc),
        `TOAST: ${tree} - the message area must be appended to the shadow root`);
    assert.ok(!/PVI\.DIV\.appendChild\(PVI\.MSG\)/.test(contentSrc),
        `TOAST: ${tree} - the message area must not be a child of the hidden popup`);
    assert.ok(/PVI\.MSG\.id = "imagus-message-area";/.test(contentSrc),
        `TOAST: ${tree} - upstream message-area id`);
    assert.ok(/PVI\.DIV\.classList\.add\("no-messages"\)/.test(contentSrc),
        `TOAST: ${tree} - displayMessages setting maps to no-messages`);
    const initAt = contentSrc.indexOf('init: function (e, deinit)');
    const initEnd = contentSrc.indexOf('capturedMoveEvent:', initAt);
    const initSrc = contentSrc.slice(initAt, initEnd);
    assert.ok(/PVI\.MSG[\s\S]{0,350}=\s*null;/.test(initSrc),
        `TOAST: ${tree} - deinit must null PVI.MSG`);
    assert.ok(/showMsg: function\(text\) \{[\s\S]{0,260}if \(!PVI\.MSG\) return;[\s\S]{0,300}msg\.classList\.add\("imagus-message"\)/.test(contentSrc),
        `TOAST: ${tree} - showMsg appends an .imagus-message node and guards a missing container`);
    assert.ok(!/#imagus-message\s*\{/.test(css),
        `TOAST: ${tree} - the old single #imagus-message toast CSS must be gone`);
    const areaAt = css.indexOf('#imagus-message-area {');
    assert.ok(areaAt >= 0, `TOAST: ${tree} - message-area CSS exists`);
    const areaEnd = css.indexOf('\n}', areaAt);
    const areaBlock = css.slice(areaAt, areaEnd + 2);
    assert.ok(/z-index: 2147483647;/.test(areaBlock),
        `TOAST: ${tree} - the message area needs the popup's stacking layer to stay on top`);
    assert.ok(/#imagus-popup\.no-messages ~ #imagus-message-area \{[\s\S]{0,80}display: none;/.test(css),
        `TOAST: ${tree} - no-messages hides the message area`);
    assert.ok(/\.imagus-message \{[\s\S]{0,400}animation:/.test(css),
        `TOAST: ${tree} - queued toast styling exists`);
}
console.log('md-unit-smoke: toast host is the shadow message area (both trees)');

// --- G3: the unreachable AUD-2 reply branch must stay deleted --------------
// downloadItems only ever holds a msg registered with alterDownload === false;
// a retry is registered as a new object or deliberately re-armed to false, so
// this condition could never be true. Control: the same pattern matches the
// pre-fix source (44abc07) and is recorded in Audit/AUDIT_STATUS_CURRENT.md.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const sw = readNorm(tree, 'background/service.js');
    assert.ok(!/msg\.alterDownload && typeof msg\.sendResponse === "function"/.test(sw),
        `AUD-2: ${tree} — the unreachable terminal-failure reply must not return`);
}
console.log('md-unit-smoke: dead AUD-2 reply branch removed (both trees)');

// --- N3: the walk line survives a worker restart ---------------------------
// The banner's scan text is the only user-visible state that dies with the
// worker; the page keeps publishing, but the next tick can be 20 elements away.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const core = readNorm(tree, 'mass-download/service-core.js');
    assert.ok(/walkStatus: mdLastWalkStatus,/.test(cutFnFrom(core, 'mdBuildSnapshot')),
        `WALK-SNAPSHOT: ${tree} — mdBuildSnapshot must carry walkStatus`);
    assert.ok(/mdLastWalkStatus = typeof snap\.walkStatus === 'string' \? snap\.walkStatus : '';/.test(cutFnFrom(core, 'mdApplySnapshot')),
        `WALK-SNAPSHOT: ${tree} — mdApplySnapshot must restore walkStatus (old snapshots -> '')`);
}
console.log('md-unit-smoke: walk status restored with the session (both trees)');

// --- N7: the copy toast follows the copy EVENT, not execCommand's return ----
// The copy handler cancels the event (preventDefault), and a cancelled event
// makes execCommand return false even though the data landed. Gating the toast
// on that value would hide it on success; gating it on the event is honest.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const copySrc = cutVarFnAny(contentSrc, 'copyToClipboard');
    const make = new Function('doc', 'PVI', '_', `${copySrc}\nreturn copyToClipboard;`);

    const run = (fires, text) => {
        const shown = [];
        const listeners = {};
        const doc = {
            addEventListener(type, fn) { listeners[type] = fn; },
            removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; },
            execCommand() {
                if (fires) {
                    listeners.copy.call(doc, {
                        type: 'copy',
                        clipboardData: { setData() {} },
                        preventDefault() {},
                    });
                }
                return false; // what a prevented copy event returns
            },
        };
        make(doc, { timers: {}, showMsg: (m) => shown.push(m) }, (s) => s)(text, 'COPY_URL_DONE');
        return { shown, listeners };
    };

    const hit = run(true, 'hello');
    assert.strictEqual(hit.shown.length, 1, `COPY-TOAST: ${tree} — a fired copy event must show the toast`);
    assert.strictEqual(hit.shown[0], 'COPY_URL_DONE', `COPY-TOAST: ${tree} — the message key travels through`);
    assert.strictEqual(Object.keys(hit.listeners).length, 0, `COPY-TOAST: ${tree} — the copy listener must be removed`);

    const miss = run(false, 'hello');
    assert.strictEqual(miss.shown.length, 0,
        `COPY-TOAST: ${tree} — no event means no toast (execCommand's false is not failure)`);

    const empty = run(true, '');
    assert.strictEqual(empty.shown.length, 0, `COPY-TOAST: ${tree} — nothing to copy, no toast`);
    assert.strictEqual(Object.keys(empty.listeners).length, 0, `COPY-TOAST: ${tree} — no listener for empty text`);
}
console.log('md-unit-smoke: copy toast follows the copy event (both trees)');

// --- e-hentai wrong album: the {loop} accumulator belongs to ONE element ---
// The rule keeps its album in `this.res` (= PVI.res) between pagination rounds.
// The hover debounce killed the previous chain's next round but left the
// accumulator in place, so the next gallery's album opened with the previous
// gallery's items. resolve() now resets it when the target element changes,
// and an orphaned {loop} round is dropped instead of re-entering resolve().
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const methodBody = (name) => {
        const cut = cutMethodFn(contentSrc, name);
        return cut.replace(new RegExp('^\\s*' + name + ':\\s*'), '') + '\n        }';
    };
    const makePVI = () => ({
        stack: {},
        timers: { resolver: null },
        resolving: [],
        state: 0,
        onMessage: () => {},
    });
    const makeResolve = (PVI) => new Function('PVI', 'cfg', 'Port', 'rgxHash', `
const resolve = (${methodBody('resolve')});
return resolve;`)(PVI, { sieve: { 1: { res: true } }, hz: { delay: 0 } }, { send: () => {} }, /#.*$/);
    const makeRule = () => ({ id: 1, $: ['https://e-hentai.org/g/1/aaaa/'] });

    const elA = { nodeType: 1 }, elB = { nodeType: 1 };
    {
        const PVI = makePVI();
        PVI.res = ['stale-gallery'];
        PVI.res_owner = 7;
        makeResolve(PVI)('https://e-hentai.org/g/1/aaaa/', makeRule(), elA);
        clearTimeout(PVI.timers.resolver);
        assert.strictEqual(PVI.res, undefined,
            `ALBUM-CHAIN: ${tree} — a resolve for another element must drop the previous gallery's accumulator`);
        assert.strictEqual(PVI.res_trg, elA, `ALBUM-CHAIN: ${tree} — the new chain owns the accumulator`);
        assert.strictEqual(elA.IMGS_album_src, 'https://e-hentai.org/g/1/aaaa/',
            `ALBUM-CHAIN: ${tree} — the chain records the LINK that started it (the album key)`);
    }
    {
        const PVI = makePVI();
        PVI.res = ['page-1-of-this-gallery'];
        PVI.res_trg = elA;
        elA.IMGS_album_src = undefined; // prove a continuation does not set it
        makeResolve(PVI)('https://e-hentai.org/g/1/aaaa/?p=2', makeRule(), elA);
        clearTimeout(PVI.timers.resolver);
        assert.deepStrictEqual(PVI.res, ['page-1-of-this-gallery'],
            `ALBUM-CHAIN: ${tree} — a {loop} continuation of the SAME element must keep the accumulator`);
        assert.strictEqual(elA.IMGS_album_src, undefined,
            `ALBUM-CHAIN: ${tree} — a continuation must not re-key the album to the fetched page`);
    }
    {
        const PVI = makePVI();
        PVI.res = ['page-1-of-this-gallery'];
        PVI.res_trg = elA;
        makeResolve(PVI)('https://e-hentai.org/g/2/bbbb/', makeRule(), elB);
        clearTimeout(PVI.timers.resolver);
        assert.strictEqual(PVI.res, undefined,
            `ALBUM-CHAIN: ${tree} — a second gallery must start from an empty accumulator`);
        assert.strictEqual(elB.IMGS_album_src, 'https://e-hentai.org/g/2/bbbb/',
            `ALBUM-CHAIN: ${tree} — the second gallery keys its own album, not the first one's fetched page`);
        const owns = new Function('PVI', `
const chainOwns = (${methodBody('chainOwns')});
return chainOwns;`)(PVI);
        assert.strictEqual(owns(elB), true, `ALBUM-CHAIN: ${tree} — the current element owns the chain`);
        assert.strictEqual(owns(elA), false, `ALBUM-CHAIN: ${tree} — the abandoned element does not`);
    }
    {
        // RuTracker {loop} calls this.find({src: thumbnail}); an img+res rule such as
        // FASTPIC_2 resolves with a synthetic {src} target. That nested lookup must
        // not take the active chain away from the real hover element.
        const PVI = makePVI();
        PVI.res = ['page-1-of-rutracker-album'];
        PVI.res_trg = elA;
        const thumbProbe = { src: 'https://i123.fastpic.org/thumb/2024/0101/ab/cd1234567890abcdef1234567890abcdef.jpg' };
        makeResolve(PVI)('https://i123.fastpic.org/big/2024/0101/ab/cd1234567890abcdef1234567890abcdef.jpg', makeRule(), thumbProbe);
        clearTimeout(PVI.timers.resolver);
        assert.deepStrictEqual(PVI.res, ['page-1-of-rutracker-album'],
            `ALBUM-CHAIN: ${tree} — a nested synthetic source lookup must keep the active accumulator`);
        assert.strictEqual(PVI.res_trg, elA,
            `ALBUM-CHAIN: ${tree} — a nested synthetic source lookup must not steal chain ownership`);
        assert.strictEqual(thumbProbe.IMGS_album_src, undefined,
            `ALBUM-CHAIN: ${tree} — the synthetic source probe is not an album chain`);
    }
    {
        // Gallery Save's synthetic target is top-level (sendNow) and still owns its chain.
        const PVI = makePVI();
        const fakeSave = { href: 'https://rutracker.org/forum/viewtopic.php?t=1' };
        makeResolve(PVI)('https://rutracker.org/forum/viewtopic.php?t=1', makeRule(), fakeSave, true, true);
        assert.strictEqual(PVI.res_trg, fakeSave,
            `ALBUM-CHAIN: ${tree} — a sendNow synthetic target (Gallery Save) owns its chain`);
        assert.strictEqual(fakeSave.IMGS_album_src, 'https://rutracker.org/forum/viewtopic.php?t=1',
            `ALBUM-CHAIN: ${tree} — Gallery Save keeps its own album key`);
    }
    assert.ok(/if \(!PVI\.chainOwns\(trg\)\) return;/.test(contentSrc),
        `ALBUM-CHAIN: ${tree} — an orphaned {loop} round must be dropped before it re-enters resolve()`);
    // The album handler must use the chain's link, never the fetched page: the
    // fetched URL can be shared by two galleries and used to collapse them into
    // one stack slot (the "completely different gallery" symptom).
    assert.ok(/const albumKey = trg\.IMGS_album_src \|\| d\.params\.url;/.test(contentSrc),
        `ALBUM-CHAIN: ${tree} — the album key must be the chain's start URL`);
    assert.ok(/PVI\.stack\[albumKey\] = d\.m;/.test(contentSrc) && /PVI\.stack\[albumKey\]/.test(contentSrc),
        `ALBUM-CHAIN: ${tree} — the stack must be stored and read by the same key`);
}
console.log('md-unit-smoke: album chain accumulator is per element (both trees)');

// --- e-hentai pagination: only a same-gallery page link continues the album --
// The rule used the FIRST `&gt;` link on the page. On current e-hentai that is
// the current page itself (`?p=1` on page 1) or gallery navigation
// (`?nw=session`), so a hover could repeat page 1 or append the NEXT gallery's
// images. The hardening accepts only `?p=N` with N above the current page.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const svc = readNorm(tree, 'background/service.js');
    const hardenSrc = cutFnFor(svc)('hardenEhentaiNextpage');
    const harden = new Function(`${hardenSrc}\nreturn hardenEhentaiNextpage;`)();
    const ruleText = JSON.parse(readNorm(tree, 'data/sieve.json'))['E-Hentai|Exhentai-x-q-p'].res;
    const patched = harden(ruleText);
    assert.ok(patched.includes('EH-NEXTPAGE'),
        `EH-PAGING: ${tree} — the rule's nextpage extraction must be hardened`);
    assert.ok(!/var nextpage = \$\._\.match\(/.test(patched),
        `EH-PAGING: ${tree} — the first '>' link extraction must be gone`);

    assert.ok(/\/\^E-Hentai\\\|Exhentai\/\.test\(ruleName\)/.test(svc),
        `EH-PAGING: ${tree} — the hardening must match the LIVE rule name (E-Hentai|Exhentai), not only the seed's -x-q-p`);

    const b0 = patched.indexOf('/* EH-NEXTPAGE */');
    const b1 = patched.indexOf('/* /EH-NEXTPAGE */');
    assert.ok(b0 >= 0 && b1 > b0, `EH-PAGING: ${tree} — hardening markers missing`);
    const block = patched.slice(b0, b1 + '/* /EH-NEXTPAGE */'.length);
    const run = (curPage, html) => {
        const $ = ['https://e-hentai.org/g/1/x/', 'e-hentai.org/g/1/x', 'g', 'x', 'x', '',
            curPage > 0 ? '/?p=' + curPage : '', curPage > 0 ? String(curPage) : ''];
        $._ = html;
        return new Function('$', `${block}\nreturn nextpage;`)($);
    };
    const html = [
        '<a href="https://e-hentai.org/g/1/x/?p=1" onclick="return false">&gt;</a>',
        '<a href="https://e-hentai.org/g/1/x/?p=2" onclick="return false">2</a>',
        '<a href="https://e-hentai.org/g/1/x/?p=3" onclick="return false">3</a>',
        '<a href="https://e-hentai.org/g/1/x/?nw=session" onclick="return false">&gt;</a>',
    ].join('\n');
    // e-hentai's `?p=N` is 0-based: the bare gallery URL is page 0.
    assert.strictEqual(run(0, html)?.[1], 'https://e-hentai.org/g/1/x/?p=1',
        `EH-PAGING: ${tree} — the bare gallery page (page 0) must continue to ?p=1`);
    assert.strictEqual(run(1, html)?.[1], 'https://e-hentai.org/g/1/x/?p=2',
        `EH-PAGING: ${tree} — page 1 must continue to page 2, not to ?nw=session`);
    assert.strictEqual(run(2, html)?.[1], 'https://e-hentai.org/g/1/x/?p=3',
        `EH-PAGING: ${tree} — page 2 must continue to page 3`);
    assert.strictEqual(run(3, html), null,
        `EH-PAGING: ${tree} — the last page must end the chain`);
    assert.strictEqual(run(0, '<a href="https://e-hentai.org/g/1/x/?nw=session" onclick="return false">&gt;</a>'), null,
        `EH-PAGING: ${tree} — gallery navigation (?nw=session) must never continue an album`);

    // The live rule accumulates in `this._eh_images` (a page-global). It must
    // become per-chain, like `this.res`, or the next gallery starts with the
    // previous gallery's pages.
    const chainSrc = cutFnFor(svc)('hardenEhentaiChainState');
    const hardenChain = new Function(`${chainSrc}\nreturn hardenEhentaiChainState;`)();
    const fixture = [
        'var pages = this._eh_images || [];',
        'delete this._eh_images;',
        "pages.push('page');",
        'this._eh_images = pages;',
        'return pages;'
    ].join('\n');
    const chainPatched = hardenChain(fixture);
    assert.ok(!chainPatched.includes('this._eh_images') && chainPatched.includes('__eh_chains'),
        `EH-CHAIN: ${tree} — the live rule's _eh_images accumulator must be chain-keyed`);
    const runChain = new Function(chainPatched);
    const ehA = {}, ehB = {};
    const ehState = { res_trg: ehA, __eh_chains: new WeakMap() };
    const ehA1 = runChain.call(ehState).length;
    const ehA2 = runChain.call(ehState).length;
    const ehBState = { res_trg: ehB, __eh_chains: ehState.__eh_chains };
    const ehB1 = runChain.call(ehBState).length;
    // A late answer for A arriving while B is the current chain must still key
    // by A (res_chain_trg), not by the current chain's element.
    const ehLate = runChain.call({ ...ehBState, res_chain_trg: ehA }).length;
    const ehB2 = runChain.call(ehBState).length;
    assert.strictEqual(ehA2, 2, `EH-CHAIN: ${tree} — the same element keeps accumulating`);
    assert.strictEqual(ehB1, 1, `EH-CHAIN: ${tree} — a new element must start from an empty accumulator`);
    assert.strictEqual(ehLate, 3, `EH-CHAIN: ${tree} — a stale answer must not pour into the current chain's album`);
    assert.strictEqual(ehB2, 2, `EH-CHAIN: ${tree} — and the current chain keeps its own pages`);
}
console.log('md-unit-smoke: e-hentai pagination stays in its gallery (both trees)');

// --- Gallery grid (A): the wheel outside it must not drive the album -------
// Owner report 2026-11-29: with the grid open, a wheel outside it fell through
// to the hover-album branch — PVI.album() flips the picture AND calls
// gallery(1), hiding the grid. The guard must sit BEFORE that branch.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const wheel = cutMethodFn(contentSrc, 'onWheel');
    const guard = 'else if (PVI.galleryState === 2) {';
    const album = 'else if (scroll === 1) {';
    assert.ok(wheel.includes(guard),
        `GALLERY-WHEEL: ${tree} — the grid needs its own wheel guard outside GLR`);
    assert.ok(wheel.includes(album) && wheel.indexOf(guard) < wheel.indexOf(album),
        `GALLERY-WHEEL: ${tree} — the grid guard must precede the hover-album branch`);
    assert.ok(/else if \(PVI\.galleryState === 2\) \{\s*\r?\n[^}]{0,400}?return;/.test(wheel),
        `GALLERY-WHEEL: ${tree} — outside the grid the wheel must be a no-op, not album navigation`);
}
console.log('md-unit-smoke: gallery wheel is inert outside the grid (both trees)');

// --- Gallery Save resolver: its request must not ride the hover debounce ----
// PVI.resolve()'s timer is SHARED with hover/scan: any of those resolving in
// between cleared the grid's pending send, and the grid waited out its whole
// timeout (the `[gallery-resolve] failed` reports). The grid now sends at once
// (sendNow), recognises an engine "no result" (null) as final, and retries once.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const cut = cutMethodFn(contentSrc, 'resolve');
    const resolveSrc = cut.replace(/^\s*resolve:\s*/, '') + '\n        }';
    const PVI = { stack: {}, timers: { resolver: null }, resolving: [], fireHide: false, state: 0 };
    const sent = [];
    const Port = { send: (m) => sent.push(m) };
    const resolve = new Function('PVI', 'cfg', 'Port', 'rgxHash', `
const resolve = (${resolveSrc});
return resolve;`)(PVI, { sieve: { 1: { res: 1 } }, hz: { delay: 300 } }, Port, /#.*$/);

    resolve('https://example.test/x', { id: 1, $: ['u'] }, {}, true, true);
    assert.strictEqual(sent.length, 1,
        `RESOLVER: ${tree} — sendNow must dispatch without waiting for the shared timer`);
    assert.strictEqual(PVI.timers.resolver, null,
        `RESOLVER: ${tree} — sendNow must not own (or clear) the hover timer slot`);
    resolve('https://example.test/y', { id: 1, $: ['u'] }, {}, true);
    assert.strictEqual(sent.length, 1,
        `RESOLVER: ${tree} — the default path still debounces`);
    assert.ok(PVI.timers.resolver, `RESOLVER: ${tree} — the default path schedules the send`);
    clearTimeout(PVI.timers.resolver);

    assert.ok(/\}, fake, true, true\);/.test(contentSrc),
        `RESOLVER: ${tree} — the grid must call resolve() with sendNow`);
    assert.ok(/PVI\.mdScanResolveFor = el;/.test(contentSrc),
        `RESOLVER: ${tree} — the walk must mark the element it waits for`);
    assert.ok(/PVI\.mdScanResolveFor = null;/.test(contentSrc),
        `RESOLVER: ${tree} — and clear the mark with the per-element cleanup`);

    // The walk's own target sends at once (a hover must not cancel it), while a
    // hover on ANOTHER element during the scan still coalesces.
    const scanEl = {}, hoverEl = {};
    PVI.mdScanResolveFor = scanEl;
    PVI.timers.resolver = null;
    const beforeScan = sent.length;
    resolve('https://example.test/scan', { id: 1, $: ['u'] }, scanEl);
    assert.strictEqual(sent.length, beforeScan + 1,
        `RESOLVER: ${tree} — the walk's element must not wait for the hover debounce`);
    assert.strictEqual(PVI.timers.resolver, null,
        `RESOLVER: ${tree} — the walk's send must not occupy the hover timer slot`);
    resolve('https://example.test/hover', { id: 1, $: ['u'] }, hoverEl);
    assert.strictEqual(sent.length, beforeScan + 1,
        `RESOLVER: ${tree} — a hover on another element still debounces during the scan`);
    if (PVI.timers.resolver) clearTimeout(PVI.timers.resolver);
    PVI.mdScanResolveFor = null;
    assert.ok(/fake\.IMGS_c_resolved === null/.test(contentSrc),
        `RESOLVER: ${tree} — an engine "no result" (null) must finish at once, not after the timeout`);
    assert.ok(/attempts < 2/.test(contentSrc),
        `RESOLVER: ${tree} — one retry for a request the worker never answered`);

    // The WALK shares the resolver, so it shares the same two failure modes:
    // the answer filed as "background" (PVI.TRG moved on) and the definitive
    // "nothing found" waiting out the cap. Both are read from the element now.
    assert.ok(/poll = setInterval\(\(\) => \{/.test(contentSrc) && /el\.IMGS_album/.test(contentSrc)
        && /else if \(v === null\) onResolved\(null\)/.test(contentSrc),
        `RESOLVER: ${tree} — the walk must read its own element, not only PVI.set`);
    assert.ok(/clearInterval\(poll\)/.test(contentSrc),
        `RESOLVER: ${tree} — the per-element poll must die with the element`);
    assert.ok(/if \(PVI\.TRG !== el\) return original_set\.call\(PVI, src\)/.test(contentSrc)
        && /if \(PVI\.TRG !== el\) return original_show\.call\(PVI, msg\)/.test(contentSrc),
        `RESOLVER: ${tree} — a hover's result must not be consumed by the walk`);
    assert.ok(/trg\.IMGS_c_resolved = null;/.test(contentSrc),
        `RESOLVER: ${tree} — a background "nothing found" answer must mark the element`);
    assert.ok(/if \(PVI\.downloadAllActive\) return;/.test(contentSrc),
        `RESOLVER: ${tree} — a hover must not run while the scan walks the page`);
}
console.log('md-unit-smoke: the gallery resolver bypasses the hover debounce (both trees)');
console.log('md-unit-smoke: the mass walk reads its own element and hovers stay off during a scan (both trees)');

// --- Lazy albums: a page link is a walk step, not a download -----------------
// e-hentai's live sieve returns album items as '/s/<key>/<gid>-<n>' PAGE
// links and resolves each only when viewed. The walk used to send them to the
// downloader, which saved the HTML page ("Server returned HTML page", 48/48
// measured 2026-11-29). Items that a sieve rule can resolve are now queued as
// ordinary walk steps; files (and data:/blob:) are left alone.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const c = readNorm(tree, 'content/content.js');
    const needs = new Function('cfg', `
${cutVarFn(c, '_mdAlbumItemNeedsResolve')}
return _mdAlbumItemNeedsResolve;`)({ sieve: [{ link: /^e-hentai\.org\/s\//, res: 1 }] });
    assert.strictEqual(needs('https://e-hentai.org/s/abc123/4366377-1'), true,
        `ALBUM: ${tree} — a lazy viewer page must be resolved, not downloaded`);
    assert.strictEqual(needs('https://e-hentai.org/s/abc123/4366377-1?p=1'), true,
        `ALBUM: ${tree} — a query on the viewer page does not make it a file`);
    assert.strictEqual(needs('https://hath.network/c/abc/1.webp'), false,
        `ALBUM: ${tree} — a real media file is never re-resolved`);
    assert.strictEqual(needs('https://hath.network/c/abc/1.webp?ts=1'), false,
        `ALBUM: ${tree} — a cache-buster still looks like a file`);
    assert.strictEqual(needs('data:image/png;base64,AAAA'), false,
        `ALBUM: ${tree} — data: urls are files`);
    assert.strictEqual(needs('https://other.example/page/1'), false,
        `ALBUM: ${tree} — no matching rule means no extra resolve`);
    assert.ok(/if \(_mdAlbumItemNeedsResolve\(aUrl\)\) \{/.test(c)
        && /PVI\.mdAlbumQueue\.push\(\{ href: aUrl, albumId: heldAlbumId \}\);/.test(c),
        `ALBUM: ${tree} - the album branch must queue the page for the album phase`);
    assert.ok(/PVI\.mdAlbumQueued = new Set\(\);/.test(c)
        && /PVI\.mdAlbumQueued\.has\(aUrl\)/.test(c),
        `ALBUM: ${tree} — a page shared by two album answers is queued once`);
    assert.ok(/if \(!synthetic\) PVI\.load\(src\);/.test(c),
        `ALBUM: ${tree} — a synthetic { href } has no box: the walk must not call load()`);
    assert.ok(/albumLazy\s*\?\s*`Scanning \$\{itemsScanned\}\/\$\{PVI\.downloadAllTotal\} elements…/.test(c),
        `ALBUM: ${tree} — a lazy album must not report its found count before the pages resolve`);

    // Variant pair: ['#hd', 'normal'] is ONE picture. Picking it here keeps an
    // album page out of the worker's group validation (~0.38 s per page).
    const pick = new Function(`
${cutVarFn(c, '_mdPickVariant')}
return _mdPickVariant;`)();
    assert.strictEqual(pick(['#https://h/1.png', 'https://h/2.jpg'], false), 'https://h/2.jpg',
        `ALBUM: ${tree} — the normal rendition is the default pick`);
    assert.strictEqual(pick(['#https://h/1.png', 'https://h/2.jpg'], true), '#https://h/1.png',
        `ALBUM: ${tree} — hiRes picks the #rendition`);
    assert.strictEqual(pick(['https://h/a.jpg', 'https://h/b.jpg'], true), 'https://h/a.jpg',
        `ALBUM: ${tree} — a real group keeps its first candidate (no #marker)`);
    assert.strictEqual(pick([], false), null,
        `ALBUM: ${tree} — an empty list has no pick`);

    assert.ok(/PVI\.mdQueuedHrefs = new Set\(\);/.test(c)
        && /PVI\.mdQueuedHrefs\.has\(_normalizeUrlKey\(aUrl\)\)/.test(c),
        `ALBUM: ${tree} — an album page already visible as a walk anchor must be skipped`);
    assert.ok(/synthetic && Array\.isArray\(result\)/.test(c)
        && /_mdPickVariant\(result, true\)/.test(c),
        `ALBUM: ${tree} — a synthetic album page's variant pair is one item, not a validation group`);
    assert.ok(/candidates: pCands/.test(c),
        `ALBUM: ${tree} — the other rendition must travel with the pick as a fallback`);

    const core = readNorm(tree, 'mass-download/service-core.js');
    const normCands = new Function(`
${cutFnFrom(core, 'mdNormalizeCandidates')}
return mdNormalizeCandidates;`)();
    assert.deepStrictEqual(
        normCands([{ url: '#https://a/1.png', isHd: true }, { url: 'https://a/2.jpg' }, 'https://a/2.jpg', 'javascript:x']),
        [{ url: 'https://a/1.png', isHd: true }, { url: 'https://a/2.jpg', isHd: false }],
        `ALBUM: ${tree} — the fallback payload is stripped, deduped and limited to http(s)`);
    assert.deepStrictEqual(normCands('nope'), [],
        `ALBUM: ${tree} — a non-array fallback is ignored`);
    assert.strictEqual(normCands(Array.from({ length: 12 }, (_, i) => ({ url: 'https://a/' + i }))).length, 8,
        `ALBUM: ${tree} — the fallback list is capped`);
    assert.ok(/_candidates: candidates/.test(core) && /_candidateCount: candidates\.length/.test(core),
        `ALBUM: ${tree} — handleDownloadMass must queue the fallback chain for the download stage`);
}
console.log('md-unit-smoke: lazy album page links become walk steps (both trees)');
console.log('md-unit-smoke: a lazy album pick carries its other rendition as a fallback (both trees)');

// --- Walk retry: an EMPTY page-link answer gets one more worker try ----------
// Measured on rule34: the old element set won because other elements retried
// the same post page; one explicit retry (200 ms) reproduces that (41-43 of
// ~42 posts, 0-1 failed), while the prefilter stays the release one.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const c = readNorm(tree, 'content/content.js');
    assert.ok(/PVI\.mdPageRetried = new WeakSet\(\);/.test(c),
        `RETRY: ${tree} — a per-scan WeakSet must bound the retries`);
    assert.ok(/PVI\.mdPageRetried\.has\(el\)/.test(c) && /PVI\.mdPageRetried\.add\(el\);/.test(c)
        && /PVI\.downloadAllQueue\.unshift\(el\);/.test(c),
        `RETRY: ${tree} — an empty page-link answer is retried once, not forever`);
    assert.ok(/setTimeout\(PVI\.processNextInQueue, 200\);/.test(c),
        `RETRY: ${tree} — the measured retry delay is 200 ms`);
}
console.log('md-unit-smoke: the mass walk retries an empty page link once (200 ms)');

// --- Album expansion mode: pref, predicate and both UI surfaces --------------
// da.albumMode (visible/current/all, default current) must exist in the
// defaults, in the options radios and in the popup select, and the content's
// predicate must implement the same-path "current gallery" contract.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const defs = JSON.parse(readFileSync(join(repoRoot, tree, 'data/defaults.json'), 'utf8'));
    assert.strictEqual(defs.da.albumMode, 'current',
        `ALBUM-MODE: ${tree} — the default is Current gallery`);
    const opts = readFileSync(join(repoRoot, tree, 'options/options.html'), 'utf8');
    for (const v of ['visible', 'current', 'all']) {
        assert.ok(opts.includes(`name="da_albumMode" value="${v}"`),
            `ALBUM-MODE: ${tree} — the options radio ${v} is missing`);
    }
    assert.ok(/DA_ALBUM_MODE_NOTE/.test(opts), `ALBUM-MODE: ${tree} — the hover/Save note is missing`);
    const pop = readFileSync(join(repoRoot, tree, 'options/popup.html'), 'utf8');
    assert.ok(/<select id="albumMode">/.test(pop) && pop.includes('value="visible"')
        && pop.includes('value="current"') && pop.includes('value="all"'),
        `ALBUM-MODE: ${tree} — the popup select must offer all three modes`);
    const c = readNorm(tree, 'content/content.js');
    const sameGallery = (c.match(/\/\/ >>> ALBUM-MODE-SAME-GALLERY[\s\S]*?\/\/ <<< ALBUM-MODE-SAME-GALLERY/) || [''])[0];
    assert.ok(sameGallery, `ALBUM-MODE: ${tree} — the same-gallery block is missing`);
    const albumFns = new Function(`
${sameGallery}
${cutVarFn(c, '_mdAlbumModeAllows')}
${cutVarFn(c, '_mdAlbumModePlan')}
return { allows: _mdAlbumModeAllows, plan: _mdAlbumModePlan };`)();
    const allows = albumFns.allows;
    const plan = albumFns.plan;
    const page = 'https://e-hentai.org/g/1/abc/';
    assert.strictEqual(allows('visible', 'https://e-hentai.org/g/1/abc/', page), false,
        `ALBUM-MODE: ${tree} — Visible only expands no album`);
    assert.strictEqual(allows('current', 'https://e-hentai.org/g/1/abc/?p=3', page), true,
        `ALBUM-MODE: ${tree} — Current gallery expands the page's own album (pagination ignored)`);
    assert.strictEqual(allows('current', 'https://e-hentai.org/g/2/def/', page), false,
        `ALBUM-MODE: ${tree} — Current gallery ignores another gallery's album`);
    assert.strictEqual(allows('current', 'https://rule34.xxx/index.php?page=post&s=view&id=1',
        'https://rule34.xxx/index.php?page=post&s=list&tags=x'), false,
        `ALBUM-MODE: ${tree} — a query-only sibling is not the page's own gallery`);
    assert.strictEqual(allows('current', 'https://e-hentai.org/g/1/abc/', 'https://e-hentai.org/'), false,
        `ALBUM-MODE: ${tree} — a front page does not expand linked galleries`);
    assert.strictEqual(allows('current', 'https://other.example/g/1/abc/', page), false,
        `ALBUM-MODE: ${tree} — a cross-origin album is not the page's own`);
    assert.strictEqual(allows('all', 'https://e-hentai.org/g/2/def/', page), true,
        `ALBUM-MODE: ${tree} — All albums expands everything`);
    assert.strictEqual(allows('nonsense', 'https://e-hentai.org/g/1/abc/', page), false,
        `ALBUM-MODE: ${tree} — an unknown mode fails closed`);
    assert.strictEqual(allows('current', null, page), false,
        `ALBUM-MODE: ${tree} — a missing album url fails closed`);
    // Pixiv rewrites the fetched URL to ajax/illust while the original link is
    // the artwork page: current must match through the original link.
    const pixArt = 'https://www.pixiv.net/en/artworks/88766386';
    const pixList = 'https://www.pixiv.net/en/users/212801/illustrations';
    assert.strictEqual(allows('current', 'https://www.pixiv.net/ajax/illust/88766386', pixArt, pixArt), true,
        `ALBUM-MODE: ${tree} — Current gallery matches an API-rewritten rule via its original link`);
    assert.strictEqual(allows('current', 'https://www.pixiv.net/ajax/illust/153006759', pixList, 'https://www.pixiv.net/en/artworks/153006759'), false,
        `ALBUM-MODE: ${tree} — a Pixiv listing does not expand linked works`);
    // Rejecting an album keeps its first item, never the whole list.
    assert.deepStrictEqual(plan('visible', 'https://www.pixiv.net/ajax/illust/153006759', pixList, 'https://www.pixiv.net/en/artworks/153006759', 5),
        { expand: false, count: 1 }, `ALBUM-MODE: ${tree} — Visible only keeps one item of a rejected album`);
    assert.deepStrictEqual(plan('current', 'https://www.pixiv.net/ajax/illust/153006759', pixList, 'https://www.pixiv.net/en/artworks/153006759', 5),
        { expand: false, count: 1 }, `ALBUM-MODE: ${tree} — Current on a listing keeps one item per work`);
    assert.deepStrictEqual(plan('current', 'https://www.pixiv.net/ajax/illust/88766386', pixArt, pixArt, 5),
        { expand: true, count: 5 }, `ALBUM-MODE: ${tree} — Current expands the open artwork`);
    assert.deepStrictEqual(plan('all', 'https://www.pixiv.net/ajax/illust/153006759', pixList, '', 5),
        { expand: true, count: 5 }, `ALBUM-MODE: ${tree} — All expands every album`);
    assert.ok(/PVI\.downloadAllActive && rule\.res/.test(c),
        `ALBUM-MODE: ${tree} — the mass walk must resolve a same-page album rule`);
    assert.ok(/el\.IMGS_album_href/.test(c) && /albumPlan = _mdAlbumModePlan/.test(c),
        `ALBUM-MODE: ${tree} — the album branch must plan the first item via the mode`);
}
console.log('md-unit-smoke: album expansion mode is wired end to end');

// --- Generic albums: opt-in, rules first, hover + capped scan -----------------
// A universal resolver behind a thumbnail is useful only as an experiment:
// it must be off by default, obey da.genericScanCap in the mass scan, and never
// run when the element's page already matches a sieve rule.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const defs = JSON.parse(readFileSync(join(repoRoot, tree, 'data/defaults.json'), 'utf8'));
    assert.strictEqual(defs.da.genericAlbums, false,
        `GENERIC: ${tree} — generic gallery detection must be off by default`);
    assert.strictEqual(defs.da.genericScanCap, 0,
        `GENERIC: ${tree} - the default scan cap is 0 (all pages; a cap is opt-in)`);
    const opts = readFileSync(join(repoRoot, tree, 'options/options.html'), 'utf8');
    assert.ok(opts.includes('id="da_genericAlbums"') && opts.includes('id="da_genericScanCap"'),
        `GENERIC: ${tree} — the options need the enable checkbox and the cap input`);
    assert.ok(!/id="da_genericAlbums"[^>]*checked/.test(opts),
        `GENERIC: ${tree} — the checkbox must start unchecked`);
    const c = readNorm(tree, 'content/content.js');
    assert.ok(/function mdGenericAlbumsOn\(\)/.test(c) && /function mdGenericScanCap\(\)/.test(c),
        `GENERIC: ${tree} — the pref gates must exist`);
    assert.ok(/genericHoverAlbum: function[\s\S]{0,240}mdGenericAlbumsOn\(\)/.test(c),
        `GENERIC: ${tree} — hover must be gated by the pref`);
    assert.ok(/genericScanAlbum: function[\s\S]{0,240}mdGenericAlbumsOn\(\)/.test(c),
        `GENERIC: ${tree} — the scan must be gated by the pref`);
    const hoverAlbum = cutMethodFn(c, 'genericHoverAlbum');
    assert.ok(/_genericHoverTimer/.test(hoverAlbum) && /cfg\.hz\.delay/.test(hoverAlbum),
        `GENERIC-DELAY: ${tree} — hover must defer its page fetch by hz.delay`);
    const scanAlbum = cutMethodFn(c, 'genericScanAlbum');
    assert.ok(!/_genericHoverTimer/.test(scanAlbum) && !/cfg\.hz\.delay/.test(scanAlbum),
        `GENERIC-DELAY: ${tree} — the mass scan must not inherit the hover intent delay`);
    // A generic page fetch that found no album falls back to PVI.find(). If a
    // site rule there is async, find() returns null; resetting the hover drops
    // that pending answer (nhentai album thumbnails went dead). Keep the
    // normal loader flow for null and let the rule engine finish.
    assert.ok(/var s = PVI\.find\(showTrg, x, y\);[\s\S]*?else if \(s === null\)[\s\S]*?PVI\.load\(null\);/.test(hoverAlbum),
        `GENERIC: ${tree} — generic hover fallback must keep a pending async rule resolve instead of resetting it`);
    assert.ok(/prevTrg && PVI\.state >= 2 && prevAnchor !== nextAnchor[\s\S]{0,160}PVI\.reset\(\)[\s\S]{0,160}PVI\.genericHoverAlbum\(trg/.test(c),
        `GENERIC-DELAY: ${tree} — a delayed generic hover closes the previously shown popup immediately`);
    assert.ok(/if \(!PVI\.genericScanAlbum \|\| !PVI\.genericScanAlbum\(el,/.test(c),
        `GENERIC: ${tree} — the walk must ask the generic resolver before find()`);
    assert.ok(/mdGenericStatusSuffix\(\)/.test(c),
        `GENERIC: ${tree} — the scan status must show the generic counter/cap`);
    assert.ok(/album\.kind === 'pages'/.test(c) && /const aPage = Array\.isArray\(aItem\)/.test(c),
        `GENERIC: ${tree} — page galleries must become lazy walk steps, not downloads`);
    assert.ok(/genericPageImage: function/.test(c) && /function genericPageImageFromHtml/.test(c),
        `GENERIC: ${tree} — a lazy page must resolve its full image without a site rule`);
}
console.log('md-unit-smoke: generic album resolver is opt-in and capped');

// --- Generic albums: cross-domain pages are read by the worker ---------------
// A thumbnail may link to another site; the content script cannot fetch it
// (CORS), the worker can (host permissions). Cookieless by design, bounded in
// time/size, http(s) only, and only the "all" mode may leave the site.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const s = readNorm(tree, 'background/service.js');
    assert.ok(/case 'genericFetch':/.test(s),
        `GENERIC-X: ${tree} — the worker needs the genericFetch case`);
    assert.ok(/function mdGenericFetch\(url, pageUrl\)/.test(s),
        `GENERIC-X: ${tree} — the worker fetch helper is missing`);
    assert.ok(/function mdIsPrivateHost\(host\)/.test(s),
        `GENERIC-X: ${tree} — a private-host guard is required for the worker fetch`);
    assert.ok(/if \(mdIsPrivateHost\(u\.hostname\)\)/.test(s),
        `GENERIC-X: ${tree} — the worker fetch must check its target host`);
    assert.ok(/credentials: "omit"/.test(s),
        `GENERIC-X: ${tree} — the worker fetch must stay cookieless`);
    assert.ok(/MD_GENERIC_FETCH_MS = 8000/.test(s) && /MD_GENERIC_FETCH_MAX = 8 \* 1024 \* 1024/.test(s),
        `GENERIC-X: ${tree} — the 8 s / 8 MB limits are missing`);
    assert.ok(/\/\^https\?:\$\/\.test\(u\.protocol\)/.test(s),
        `GENERIC-X: ${tree} — only http(s) targets are allowed`);
    const c = readNorm(tree, 'content/content.js');
    assert.ok(/function mdGenericPageText\(href\)/.test(c),
        `GENERIC-X: ${tree} — the page-text helper is missing`);
    assert.ok(/cmd: 'genericFetch'/.test(c),
        `GENERIC-X: ${tree} — the content must ask the worker for a cross-domain page`);
    assert.ok(/function mdGenericLinkAllowed\(href, mode\)/.test(c) && /\(mode \|\| PVI\.mdAlbumMode\) === 'all'/.test(c),
        `GENERIC-X: ${tree} — only the "all" mode may follow a cross-domain link (hover passes the live pref, the scan its snapshot)`);
    assert.ok(/href\.replace\(PVI\.rgxHTTPs, ''\)/.test(c),
        `GENERIC-X: ${tree} — the rules-first check must use the same www-stripping as find`);
    assert.ok(/typeof msg\.sieveRev === 'number' && \(msg\.sieveRev \| 0\) !== sieveRev/.test(s),
        `GENERIC-X: ${tree} — a page without sieveRev (old content script) must not be marked stale`);
    assert.ok(!/new URL\(href\)\.origin !== location\.origin\) return false/.test(c),
        `GENERIC-X: ${tree} — the old same-origin gate must be gone`);
}
console.log('md-unit-smoke: generic albums read cross-domain pages through the worker');

// --- Generic albums: inline JSON for JS-rendered galleries -------------------
// Next.js / Nuxt / JSON-LD ship the media as JSON instead of <img>. The DOM
// pass runs first; the JSON pass is a fallback and ranks gallery-like fields
// above recommendation/related lists, then by length.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const c = readNorm(tree, 'content/content.js');
    assert.ok(/application\/ld\+json/.test(c) && /t !== 'application\/json'/.test(c),
        `GENERIC-JSON: ${tree} — JSON and JSON-LD script blocks must be read`);
    assert.ok(/jsonArrays/.test(c) && /jsonFlat/.test(c),
        `GENERIC-JSON: ${tree} — the inline-JSON collector is missing`);
    assert.ok(/jsonArrays\.push\(\{ items: here, key: String\(key \|\| ''\)\.toLowerCase\(\) \}\)/.test(c),
        `GENERIC-JSON: ${tree} — each JSON array must keep its field name`);
    assert.ok(/jsonBadKeyRe/.test(c) && /jsonGoodKeyRe/.test(c)
        && /jsonBadKeyRe\.test\(a\.key\)/.test(c),
        `GENERIC-JSON: ${tree} — recommendation arrays must rank below gallery arrays`);
    assert.ok(/out\.group = \{ tag: 'JSON', cls: 'inline-json' \}/.test(c),
        `GENERIC-JSON: ${tree} — the JSON album must be a media fallback only`);
    assert.ok(c.includes('rsrc\\.php'),
        `GENERIC-JSON: ${tree} — site resource/icon bundles must not become an album`);
}
console.log('md-unit-smoke: generic albums read inline JSON when the DOM has no media');

// --- YouTube MSE rule is manual (README opt-in), never auto-installed -------
function readReadmeYoutubeRule(markerStart, markerEnd) {
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
    const i = readme.indexOf(markerStart);
    const j = readme.indexOf(markerEnd, i);
    assert.ok(i >= 0 && j > i, `YT-RULE: README markers missing: ${markerStart}`);
    const m = /~~~json\r?\n([\s\S]*?)\r?\n~~~/.exec(readme.slice(i, j));
    assert.ok(m, `YT-RULE: README JSON block missing: ${markerStart}`);
    return JSON.parse(m[1])._YOUTUBE;
}
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const svc = readNorm(tree, 'background/service.js');
    assert.ok(!svc.includes('mdEnsureYoutubeRule') && !svc.includes('mdIsGeneratedYoutubeRule'),
        `YT-RULE: ${tree} - no automatic _YOUTUBE rule installer in the background`);
    assert.ok(!svc.includes("importScripts('../data/youtube-rule.js')")
        && !svc.includes('youtube-rule.js'),
        `YT-RULE: ${tree} - no shipped youtube-rule.js load in service.js`);
    assert.ok(!existsSync(join(repoRoot, tree, 'data/youtube-rule.js')),
        `YT-RULE: ${tree} - data/youtube-rule.js must not be shipped inside the extension`);
    // Remote sieve updates still preserve manual `_` rules (including _YOUTUBE).
    assert.ok(/if \(key\.startsWith\("_"\)\) \{\s*\n\s*merged\[key\] = curSieve\[key\];/.test(svc),
        `YT-RULE: ${tree} - sieve update merge keeps _-prefixed manual rules`);
}
{
    const minimal = readReadmeYoutubeRule('<!-- YOUTUBE_MINIMAL_RULE_START -->', '<!-- YOUTUBE_MINIMAL_RULE_END -->');
    assert.ok(minimal.link && minimal.res.includes('IMAGUS_YT_MSE_RULE_V1') && minimal.res.includes('videojs-ytmse'),
        'YT-RULE: README minimal _YOUTUBE rule carries the MSE marker and link');
    const combined = readReadmeYoutubeRule('<!-- YOUTUBE_COMBINED_RULE_START -->', '<!-- YOUTUBE_COMBINED_RULE_END -->');
    assert.ok(combined.link && combined.res.includes('IMAGUS_YT_MSE_COMBINED_V1')
        && combined.res.includes('videojs-ytmse') && combined.res.includes("YouTube's made MP4 video with audio difficult to access"),
        'YT-RULE: README combined _YOUTUBE rule keeps the rich YouTube album + MSE item');
    assert.ok(combined.res.includes("if (ps && ['ERROR', 'LOGIN_REQUIRED'].indexOf(ps.status) != -1)")
        && combined.res.includes('if (!ps) return fallback(')
        && combined.res.includes('if (!o || !o.videoDetails || !mfr || !mfr.playerMicroformatRenderer) return fallback(')
        && combined.res.includes('ps = o && o.playabilityStatus')
        && combined.res.includes('return !!ps && ps.status === \'OK\''),
        'YT-RULE: README combined _YOUTUBE guards missing playabilityStatus before ps.status');
    assert.ok(combined.res.includes("if (ps.status !== 'OK') return fallback('Failed to get thumbnail and video. Error: [' + ps.status + ', ' + ps.reason + ']. Using embed player as backup')")
        && !combined.res.includes("if (ps.status !== 'OK') return prepResult([[thumbnail, '']]")
        && combined.res.includes("else if (typeof thumbnail === 'string' && thumbnail) {\n    items.push([thumbnail, typeof title === 'string' ? title : '']);\n  }"),
        'YT-RULE: README combined _YOUTUBE non-OK player status keeps the MSE item and thumbnail instead of discarding them');
    assert.ok(combined.res.includes('__ytMseThumb')
        && combined.res.includes('items.push(__ytMseItem)')
        && /fallback = \(error\) => \{[\s\S]{0,300}items\.push\(__ytMseItem\)/.test(combined.res),
        'YT-RULE: README combined _YOUTUBE fallback keeps the MSE item when the rich path is unavailable');
    assert.ok(!combined.res.includes('@@YOUTUBE_') && !minimal.res.includes('@@YOUTUBE_'),
        'YT-RULE: README rule blocks contain no unreplaced template markers');
    new (Object.getPrototypeOf(async function () {}).constructor)('$', combined.res.replace(/^:\n?/, ''));
    assert.ok(combined.url && combined.img && combined.useimg === 1,
        'YT-RULE: README combined _YOUTUBE keeps the rich rule match/url fields');
    const ruMinimal = readReadmeYoutubeRule('<!-- YOUTUBE_MINIMAL_RULE_START_RU -->', '<!-- YOUTUBE_MINIMAL_RULE_END_RU -->');
    const ruCombined = readReadmeYoutubeRule('<!-- YOUTUBE_COMBINED_RULE_START_RU -->', '<!-- YOUTUBE_COMBINED_RULE_END_RU -->');
    assert.deepStrictEqual(ruMinimal, minimal, 'YT-RULE: Russian README minimal _YOUTUBE matches the English one');
    assert.deepStrictEqual(ruCombined, combined, 'YT-RULE: Russian README combined _YOUTUBE matches the English one');
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
    const ruVersionAt = readme.indexOf('# Русская Версия');
    const enSectionAt = readme.indexOf('<a id="optional-youtube-rule"></a>');
    const ruSectionAt = readme.indexOf('<a id="optional-youtube-rule-ru"></a>');
    assert.ok(ruVersionAt > 0 && enSectionAt > 0 && enSectionAt < ruVersionAt && ruSectionAt > ruVersionAt,
        'YT-RULE: README keeps the English YouTube section before the Russian version and the Russian one inside it');
}
console.log('md-unit-smoke: YouTube rule is manual opt-in only and README blocks are valid');

// --- DNR wildcard: googlevideo redirects send Origin: null -----------------
// System Chrome/Edge fetched a cms_redirect from rr5-... to rr2-... ; the
// follow-up request had Origin: null while the rule set ACAO to the page origin,
// causing CORS AllowOriginMismatch and "YouTube MSE fallback: Failed to fetch".
// The tab-scoped rule must use "*" (requests are uncredentialed).
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const svc = readNorm(tree, 'background/service.js');
    const m = cutFnBalanced(svc, 'mdYtMseDnrMessage');
    assert.ok(/header: "Access-Control-Allow-Origin", operation: "set", value: "\*"/.test(m),
        `YT-DNR: ${tree} - googlevideo CORS rule must allow wildcard for redirect Origin: null`);
    assert.ok(!/header: "Access-Control-Allow-Origin", operation: "set", value: origin/.test(m),
        `YT-DNR: ${tree} - no page-origin-only ACAO (fails on redirect)`);
    const boot = cutFnBalanced(svc, 'mdYtDnrReady');
    assert.ok(/origin !== "\*"/.test(boot),
        `YT-DNR: ${tree} - stale origin-specific session rules are dropped on adoption`);
}
console.log('md-unit-smoke: YouTube MSE DNR rule uses wildcard ACAO for redirected requests');

// --- Manual YouTube rule audio selection: never silence when preferred language is absent ---
{
    const minimal = readReadmeYoutubeRule('<!-- YOUTUBE_MINIMAL_RULE_START -->', '<!-- YOUTUBE_MINIMAL_RULE_END -->');
    const mseMatch = /return \((async function mdYtMseRuleBody\(\$\) \{[\s\S]*\})\)\.call\(this, \$\);/.exec(minimal.res);
    assert.ok(mseMatch, 'YT-RULE: README minimal rule must carry mdYtMseRuleBody');
    const base = { url: 'https://rr1.googlevideo.com/videoplayback?x=1', initRange: { start: '0', end: '99' }, indexRange: { start: '100', end: '199' }, contentLength: '1000', approxDurationMs: '10000' };
    const aFmt = (itag, track, extra = {}) => ({ ...base, itag, mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130000, audioTrack: track, ...extra });
    const vFmt = (itag, h, w = Math.round(h * 16 / 9)) => ({ ...base, itag, mimeType: 'video/mp4; codecs="avc1.4D401F"', width: w, height: h, bitrate: 2500000, audioTrack: null });
    const tr = (id, name, def = false, auto = false) => ({ id, displayName: name, audioIsDefault: def, isAutoDubbed: auto });
    const player = (ad) => ({ playabilityStatus: { status: 'OK' }, videoDetails: { title: 'T', thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/t.jpg' }] } }, streamingData: { adaptiveFormats: ad } });
    const ctx = vm.createContext({ navigator: { languages: ['en-US'] }, MediaSource: undefined, btoa, atob, console });
    vm.runInContext('globalThis.mdYtMseRuleBody = (' + mseMatch[1] + ');', ctx);
    const runRule = async (pl, langs) => {
        vm.runInContext(`navigator.languages = ${JSON.stringify(langs)};`, ctx);
        const res = await ctx.mdYtMseRuleBody.call({ mdYtPlayer: async () => ({ ok: true, player: pl }) }, ['x', 'dQw4w9WgXcQ']);
        if (!res) return { res };
        const m = /data="([^"]+)"/.exec(res[1][1]);
        const meta = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
        return { res, meta };
    };
    const multi = player([
        aFmt(140, tr('ar.3', 'Arabic')), aFmt(140, tr('ru.3', 'Russian')), aFmt(140, tr('en.4', 'English original', true)),
        vFmt(298, 720), vFmt(299, 1080), vFmt(136, 720)
    ]);
    const ru = await runRule(multi, ['ru-RU', 'ru']);
    assert.equal(ru.meta.audio.audioTrack.id, 'ru.3', 'YT-RULE: Russian browser preference picks human Russian track');
    assert.equal(ru.meta.previewVideo.height, 720, 'YT-RULE: preview selects 720p');
    assert.equal(ru.meta.downloadVideo.height, 1080, 'YT-RULE: save carries separate 1080p target');
    assert.equal(ru.meta.canSave, true, 'YT-RULE: 720p+ AVC + AAC allows save');
    const en = await runRule(multi, ['en-US', 'en']);
    assert.equal(en.meta.audio.audioTrack.id, 'en.4', 'YT-RULE: English preference picks English original');
    const de = await runRule(multi, ['de-DE', 'de']);
    assert.equal(de.meta.audio.audioTrack.id, 'en.4', 'YT-RULE: missing preferred language falls to default original, never silence');

    const autoDub = player([
        aFmt(140, tr('en-US.10', 'English (US)', false, true)), aFmt(140, tr('es-US.10', 'Spanish (US)', false, true)),
        aFmt(140, tr('ru.4', 'Russian original', true)), vFmt(298, 720)
    ]);
    const autoEn = await runRule(autoDub, ['en-US', 'en']);
    assert.equal(autoEn.meta.audio.audioTrack.id, 'ru.4', 'YT-RULE: auto-dub is skipped in favour of original/default');
    assert.equal(autoEn.meta.downloadVideo, null, 'YT-RULE: 720p download target collapses to preview');
    assert.equal(autoEn.meta.canSave, true, 'YT-RULE: 720p AVC + AAC is a valid save target');

    const noEnglish = player([
        aFmt(140, tr('es-US.10', 'Spanish (US)', false, true)), aFmt(140, tr('ru.4', 'Russian original', true)), vFmt(136, 720)
    ]);
    const noEn = await runRule(noEnglish, ['en-US', 'en']);
    assert.equal(noEn.meta.audio.audioTrack.id, 'ru.4', 'YT-RULE: no English track -> Russian original, never silent');

    const noTrack = player([aFmt(140, null), vFmt(136, 720)]);
    const nt = await runRule(noTrack, ['en-US', 'en']);
    assert.equal(nt.meta.audio.itag, 140, 'YT-RULE: single no-track audio is selected');
    assert.equal((await runRule(player([vFmt(136, 720)]), ['en-US'])).res, '', 'YT-RULE: no audio -> no MSE result');

    const lowOnly = player([aFmt(140, tr('ru.4', 'Russian original', true)), vFmt(135, 480)]);
    const low = await runRule(lowOnly, ['ru-RU']);
    assert.equal(low.meta.canSave, false, 'YT-RULE: <720p is preview-only and cannot save');
    assert.ok(/720p/.test(low.meta.saveReason), 'YT-RULE: low-res save reason is explicit');
}
console.log('md-unit-smoke: YouTube audio selection fallback and save quality contract hold');

// --- MP4 sidx parser used by the MSE preview controller ---
{
    const helperSrc = readFileSync(join(repoRoot, 'src-mv3-overlay/content/youtube-mse.js'), 'utf8');
    const hctx = vm.createContext({ console, setTimeout, clearTimeout, AbortController, fetch: () => {} });
    vm.runInContext(helperSrc, hctx);
    const api = hctx.__ImagusYtMse;
    assert.ok(api && typeof api.parseSidx === 'function' && typeof api.createMseController === 'function' && typeof api.remuxYoutube === 'function',
        'YT-MSE: helper exposes parseSidx/createMseController/remuxYoutube');
    const buf = new Uint8Array(64);
    const dv = new DataView(buf.buffer);
    const wr32 = (o, v) => dv.setUint32(o, v >>> 0);
    wr32(0, 48); buf.set(Buffer.from('sidx'), 4);
    buf[8] = 0; // version
    wr32(12, 1); // reference_ID
    wr32(16, 1000); // timescale
    wr32(20, 0); // earliest_presentation_time
    wr32(24, 0); // first_offset
    dv.setUint16(28, 0); dv.setUint16(30, 2);
    wr32(32, 100); wr32(36, 2000); wr32(40, 0); // ref1: 0..2s, 100 bytes
    wr32(44, 50); wr32(48, 3000); wr32(52, 0); // ref2: 2..5s, 50 bytes
    const refs = api.parseSidx(buf, { indexRange: { start: '0', end: '999' } });
    assert.strictEqual(refs.length, 2, 'YT-MSE: sidx parses both references');
    assert.deepStrictEqual([refs[0].start, refs[0].end, refs[0].bs, refs[0].be], [0, 2, 1000, 1099], 'YT-MSE: first sidx reference bounds');
    assert.deepStrictEqual([refs[1].start, refs[1].end, refs[1].bs, refs[1].be], [2, 5, 1100, 1149], 'YT-MSE: second sidx reference bounds');
    assert.throws(() => api.parseSidx(new Uint8Array(8), { indexRange: { start: '0', end: '9' } }), /sidx/, 'YT-MSE: missing sidx throws');
}
console.log('md-unit-smoke: YouTube MSE parser helper contract holds');

// --- Walk pacing: answers that only push or skip must not idle the walk ------
// Why: the owner saw "Scanning ... 400/705" race for a few seconds and then
// crawl. Measured on a rule34 listing (431 walk items): 317 null answers at
// ~11 ms, then every album-shaped element paid a fixed 100 ms (skipped album)
// or 150 ms (expanded album) although that path does no work — ~11 s of the
// 26 s walk, always in the second half of the page. Only the found-item path
// (a real downloadMass handoff) keeps a deliberate 150 ms.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const c = readNorm(tree, 'content/content.js');
    const allowMatch = /_mdAlbumModePlan\(\s*PVI\.mdAlbumMode/.exec(c);
    assert.ok(allowMatch, `PACE: ${tree} — the mode plan gate is missing`);
    const allow = allowMatch.index;
    assert.ok(/processNextInQueue, 10\)/.test(c.slice(allow, allow + 9000)),
        `PACE: ${tree} — an album answer must not pause the walk`);
    assert.ok(!/processNextInQueue, 100\)/.test(c),
        `PACE: ${tree} — no fixed 100 ms walk pause on push/skip paths`);
    assert.strictEqual((c.match(/processNextInQueue, 150\)/g) || []).length, 1,
        `PACE: ${tree} — only the found-item handoff keeps its 150 ms pace`);
}
console.log('md-unit-smoke: skipped/pushed walk answers do not idle the walk');

// --- Bulk save takes the best rendition --------------------------------------
// Measured 2026-11-30 on a pixiv album (mode all, hiRes off): the album items
// were saved as *_master1200 while the single-image works saved originals and
// the single save kept the original. hz.hiRes is a hover/display pref; the
// direct walk path never consulted it. The album/variant branches now always
// pick the '#' rendition and pass the other one as the fallback candidate.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const c = readNorm(tree, 'content/content.js');
    assert.ok(!/_mdPickVariant\([^)]*cfg\.hz\.hiRes/.test(c),
        `ALBUM-QUALITY: ${tree} — bulk save must not follow the hover hiRes pref`);
    assert.ok(/_mdPickVariant\(_pair, true\)/.test(c),
        `ALBUM-QUALITY: ${tree} — album items take the best rendition`);
    assert.ok(/_mdPickVariant\(result, true\)/.test(c),
        `ALBUM-QUALITY: ${tree} — a lazy album page takes the best rendition`);
    assert.ok(/candidates: aCands \|\| undefined/.test(c),
        `ALBUM-QUALITY: ${tree} — the other rendition stays as the fallback`);
}
console.log('md-unit-smoke: bulk save takes the best rendition (album items + lazy pages)');

// --- The status panel belongs to its session ---------------------------------
// Reproduced 2026-11-30: a fade armed by the previous session read the LIVE
// PVI.downloadAllStatusEl and removed the NEW scan's panel ~4 s in, while the
// walk and the downloads kept running; polling was stopped by a stale terminal
// answer. The panel must only fade for the element its session created, the
// next render must cancel pending fades, and a terminal answer must not stop
// the poll while this page's walk is running.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const c = readNorm(tree, 'content/content.js');
    assert.ok(/PVI\.mdStatusFadeTimers\.forEach\(clearTimeout\)/.test(c),
        `PANEL: ${tree} — a new status render must cancel the previous session's fades`);
    assert.ok(/PVI\.downloadAllStatusEl !== panel/.test(c),
        `PANEL: ${tree} — a fade must only touch the panel it created`);
    assert.ok(/if \(PVI\.downloadAllActive\) return;/.test(c),
        `PANEL: ${tree} — a stale terminal answer must not stop the poll mid-walk`);
}
console.log('md-unit-smoke: the status panel is session-owned (fade + stale terminal answer)');

// --- Resolve WAF fallback + rate-limit guard ---------------------------------
// rule34 answers 403/429 to a bare worker fetch while the page itself loads
// (measured 2026-11-30). A 403 is retried through the initiating tab (same
// origin only); a 429/503 is NOT retried (the walk would turn one refusal into
// a burst). Repeated page bodies are memoised per URL for a short TTL.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const sw = readNorm(tree, 'background/service.js');
    assert.ok(/function mdFetchViaTab\(/.test(sw) && /target\.origin !== page\.origin/.test(sw),
        `RESOLVE-FALLBACK: ${tree} — the tab fallback must be same-origin only`);
    assert.ok(/mdFetchViaTab\(sender, msg\.url, postData\)/.test(sw) && /fetchResp\.status === 403/.test(sw),
        `RESOLVE-FALLBACK: ${tree} — only a 403 challenge goes through the tab`);
    assert.ok(/data\.rateLimited = true/.test(sw) && /mdResolveBodySet\(msg\.url, body\)/.test(sw),
        `RESOLVE-FALLBACK: ${tree} — 429/503 flagged and page bodies memoised`);
    assert.ok(/_cf_chl_opt\|cf-chl-\|Just a moment\|CAPTCHA/.test(sw),
        `RESOLVE-FALLBACK: ${tree} — a 200 challenge page must also be flagged`);
    const c = readNorm(tree, 'content/content.js');
    assert.ok(/d\.cmd === 'mdFetchPage'/.test(c) && /new URL\(url\)\.origin === location\.origin/.test(c),
        `RESOLVE-FALLBACK: ${tree} — the page handler is same-origin only`);
    assert.ok(/!el\.IMGS_rate_limited/.test(c),
        `RESOLVE-FALLBACK: ${tree} — the walk must not retry a rate-limited page`);
}
console.log('md-unit-smoke: resolve fallback (403 via tab), 429 guard and body memo');
console.log('md-unit-smoke: album expansion mode predicate holds');

// --- Album expansion is its own phase; the mode is one live pref ------------
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const c = readNorm(tree, 'content/content.js');
    assert.ok(/PVI\.downloadAllQueue = PVI\.mdAlbumQueue;/.test(c)
        && /PVI\.mdAlbumTotal = PVI\.downloadAllQueue\.length;/.test(c),
        `ALBUM-PHASE: ${tree} — the album queue becomes its own phase after the walk`);
    assert.ok(/Expanding albums 0\/\$\{PVI\.mdAlbumTotal\}…/.test(c)
        && /Expanding albums \$\{itemsScanned\}\/\$\{PVI\.mdAlbumTotal\}…/.test(c),
        `ALBUM-PHASE: ${tree} — the album phase has its own visible counter`);
    assert.ok(/PVI\.mdAlbumQueue = \[\];/.test(c) && /PVI\.mdAlbumPhase = false;/.test(c),
        `ALBUM-PHASE: ${tree} — the phase and its queue are reset per scan/cancel`);
    const optsJs = readFileSync(join(repoRoot, tree, 'options/options.js'), 'utf8');
    assert.ok(/chrome\.storage\.onChanged\.addListener/.test(optsJs) && /da_albumMode/.test(optsJs),
        `ALBUM-PHASE: ${tree} — options radios follow the shared pref live`);
    const popJs = readFileSync(join(repoRoot, tree, 'options/popup.js'), 'utf8');
    assert.ok(/albumMode/.test(popJs) && /savePrefs/.test(popJs),
        `ALBUM-PHASE: ${tree} — the popup select saves the same pref`);
    assert.ok(/typeof da === 'string'/.test(popJs) && /JSON\.parse\(da\)/.test(popJs),
        `ALBUM-PHASE: ${tree} — the popup parses the JSON-string prefs in chrome.storage.local`);
    assert.ok(/typeof next === "string"/.test(optsJs) && /JSON\.parse\(next\)/.test(optsJs),
        `ALBUM-PHASE: ${tree} — the options storage listener parses the JSON-string prefs`);
    assert.ok(/getDownloadStatus/.test(popJs) && /albumNextScan/.test(popJs),
        `ALBUM-PHASE: ${tree} — the popup says a change applies to the next scan`);
    assert.ok(/d\.cmd === ["']prefsChanged["']/.test(c),
        `ALBUM-PHASE: ${tree} — the content accepts a live pref change`);
}
console.log('md-unit-smoke: album expansion is its own phase and the mode is a live pref');

console.log('md-unit-smoke: post-11.14 fix locks hold (single-save routing, grants parity, walkStatus key, resizeMode, urlHost, toast host, dead-reply removal)');

// ===========================================================================
// 2026-12-08 - HELD ALBUMS: album images are parked, not downloaded, until the
// volume is confirmed. The gate must hold on its own: below the threshold the
// parked set releases by itself, above it stays parked, and the count shown to
// the user is the actual number of parked images.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const core = readNorm(tree, 'mass-download/service-core.js');
    const content = readNorm(tree, 'content/content.js');
    const tabText = readNorm(tree, 'options/download-progress.js');
    const svc = readNorm(tree, 'background/service.js');

    // All three album download sites carry the hold marker; nothing else does.
    assert.ok(/holdAlbum: true,\s*\n\s*albumId: heldAlbumId,/.test(content),
        `HELD: ${tree} - a direct album item must be held with its album id`);
    assert.ok((content.match(/\.\.\.\(typeof el\.albumId === 'string' && el\.albumId \? \{ holdAlbum: true, albumId: el\.albumId \} : \{\}\)/g) || []).length === 2,
        `HELD: ${tree} - both album-phase sends must be held, singles untouched`);
    assert.ok(!/holdAlbum/.test(content.slice(0, content.indexOf('// >>> MASS-DOWNLOAD'))),
        `HELD: ${tree} - the hold marker must not leak into the single-save path`);

    const heldFactory = new Function([
        'var mdHeldItems = [];',
        'var mdHeldKeys = new Set();',
        'var mdHeldAlbums = Object.create(null);',
        'var mdHeldPending = false;',
        'var mdHeldReady = false;',
        'var mdPageOrder = 0;',
        'var sessionId = 1;',
        'var downloadStats = { found: 0, prefiltered: 0, skipped: 0, downloaded: 0 };',
        'var filterQueue = [];',
        'var cachedPrefs = { da: { albumConfirmMin: 5 } };',
        'function processFilterQueue() {}',
        'function checkAllQueuesEmpty() {}',
        'function mdSchedulePersist() {}',
        'function sendToProgressTab() {}',
        'function ensureSessionKeepalive() {}',
        'function mdLogEvent() {}',
        'function mdEventFlush() {}',
        'function fileKey(u) { return String(u).toLowerCase(); }',
        cutFnFrom(core, 'ensureAbsoluteUrl'),
        cutFnFrom(core, 'mdNormalizeCandidates'),
        cutFnFrom(core, 'mdHeldCounts'),
        cutFnFrom(core, 'mdClearHeld'),
        cutFnFrom(core, 'handleDownloadMass'),
        
        cutFnFrom(core, 'releaseHeldAlbums'),
        cutFnFrom(core, 'discardHeldAlbums'),
        cutFnFrom(core, 'handleHeldReady'),
        `return {
            hold: (url, albumId) => handleDownloadMass(
                { url, albumId, holdAlbum: true, referer: 'https://site/p', candidates: [] },
                { tab: { incognito: false } }),
            
            ready: () => handleHeldReady(),
            release: () => releaseHeldAlbums(),
            discard: () => discardHeldAlbums(),
            counts: () => mdHeldCounts(),
            prefs: (min) => { cachedPrefs.da.albumConfirmMin = min; },
            clear: () => { filterQueue.length = 0; },
            queues: () => ({ filter: filterQueue.length, held: mdHeldItems.length })
        };`,
    ].join('\n'))();
    const reset = () => {
        heldFactory.release();
        heldFactory.discard();
        heldFactory.clear();
        heldFactory.prefs(5);
    };

    reset();
    heldFactory.hold('https://x/a.jpg', 'alb1');
    heldFactory.hold('https://x/a.jpg', 'alb1');
    heldFactory.hold('https://x/b.jpg', 'alb1');
    
    assert.deepStrictEqual(heldFactory.queues(), { filter: 0, held: 2 },
        `HELD: ${tree} - duplicate album urls hold once and nothing reaches the filter queue`);
    assert.strictEqual(heldFactory.counts().albums, 1,
        `HELD: ${tree} - the album count is unique album ids, not urls`);
    assert.strictEqual(heldFactory.counts().images, 2,
        `HELD: ${tree} - the warned volume is the held images, not the link count`);

    heldFactory.ready();
    assert.deepStrictEqual(heldFactory.queues(), { filter: 2, held: 0 },
        `HELD: ${tree} - a volume at/below the threshold releases without a question`);

    reset();
    heldFactory.hold('https://x/1.jpg', 'alb1');
    heldFactory.hold('https://x/2.jpg', 'alb1');
    heldFactory.hold('https://x/3.jpg', 'alb1');
    
    heldFactory.prefs(2);
    heldFactory.ready();
    assert.deepStrictEqual(heldFactory.queues(), { filter: 0, held: 3 },
        `HELD: ${tree} - above the threshold the set stays parked`);
    assert.strictEqual(heldFactory.counts().ready, true,
        `HELD: ${tree} - parked-but-asking is a distinct state (the UI timer needs it)`);
    heldFactory.release();
    assert.deepStrictEqual(heldFactory.queues(), { filter: 3, held: 0 },
        `HELD: ${tree} - confirming releases every parked image`);

    reset();
    heldFactory.hold('https://x/1.jpg', 'alb1');
    heldFactory.hold('https://x/2.jpg', 'alb1');
    heldFactory.prefs(1);
    heldFactory.ready();
    heldFactory.discard();
    assert.deepStrictEqual(heldFactory.queues(), { filter: 0, held: 0 },
        `HELD: ${tree} - Cancel discards the parked set (no resume UI exists)`);
    assert.strictEqual(heldFactory.counts().pending, false,
        `HELD: ${tree} - a discarded set is not work any more`);

    reset();
    heldFactory.hold('https://x/1.jpg', 'alb1');
    heldFactory.hold('https://x/2.jpg', 'alb1');
    heldFactory.prefs(0);
    heldFactory.ready();
    assert.deepStrictEqual(heldFactory.queues(), { filter: 2, held: 0 },
        `HELD: ${tree} - albumConfirmMin 0 downloads the albums without asking`);

    // The prompt is a visible-page timer: hiding the page drops it, the
    // progress tab must NOT keep a second timer (two clocks is what made a
    // fresh page prompt vanish after ~2 s — live report 2026-12-08).
    assert.ok(/if \(doc\.visibilityState !== 'visible' \|\| PVI\.mdPaused\s*\n\s*\|\| PVI\.mdHeldAutoCanceled \|\| PVI\.mdHeldReleased\) return;/.test(content)
        && /doc\.addEventListener\('visibilitychange'/.test(content),
        `HELD: ${tree} - the 10s confirm runs only while the page prompt is visible, unpaused and unreleased`);
    assert.ok(!/heldTimer|startHeldTimer/.test(tabText),
        `HELD: ${tree} - the progress tab must not keep a second auto-confirm timer`);
    const heldPrompt = content.slice(content.indexOf('mdRenderHeldPrompt: function'), content.indexOf('mdRenderSessionStatus: function'));
    const heldTab = cutFnFrom(tabText, 'renderHeld');
    assert.ok(/title: 'Albums found'/.test(heldPrompt)
        && /about to download ' \+ filesLabel/.test(heldPrompt)
        && /mdHeldResumeLabel\(\)/.test(heldPrompt)
        && /imagus-md-held-resume/.test(heldPrompt)
        && /label: 'Cancel'/.test(heldPrompt)
        && /alert: true/.test(heldPrompt),
        `HELD: ${tree} - the prompt is "Albums found" + the approved copy + Resume/Cancel`);
    assert.ok(/warning: ''/.test(heldPrompt)
        && !/Download ' \+ imagesText|Skip albums|countdown:|hint:/.test(heldPrompt),
        `HELD: ${tree} - no Download/Skip, no default warning and no explanatory rows`);
    assert.ok(/mdPauseHeldAuto: function/.test(content) && /mdHeldAutoCanceled/.test(content),
        `HELD: ${tree} - pause/hide turns the automatic decision off`);
    assert.ok(/PVI\.mdPaused \|\| PVI\.mdHeldAutoCanceled \|\| PVI\.mdHeldReleased/.test(content),
        `HELD: ${tree} - pause, cancel and release all prevent a re-armed countdown`);
    assert.ok(/PVI\.mdHeldReleased = true/.test(heldPrompt) && /mdSyncHeldDeadline/.test(content),
        `HELD: ${tree} - Resume/Cancel stops the countdown and clears the shared deadline`);
    assert.ok(/doc\.visibilityState !== 'hidden'/.test(content) && /mdHeldAutoCanceled = true/.test(content)
        && !/visibilitychange[\s\S]{0,500}mdStartHeldTimer/.test(content),
        `HELD: ${tree} - hiding cancels the countdown for good; returning does not restart it`);
    assert.ok(/setInterval\(function \(\) \{[\s\S]{0,400}\}, 250\)/.test(content) && /'Resume \(' \+ left/.test(tabText),
        `HELD: ${tree} - the countdown ticks on the Resume button without polling`);
    assert.ok(/deadline: mdHeldDeadline/.test(core) && /case 'heldDeadline'/.test(svc),
        `HELD: ${tree} - one shared deadline is mirrored to the tab`);
    assert.ok(/about to download ' \+ filesLabel/.test(heldTab)
        && /releaseHeldAlbums/.test(tabText) && /discardHeldAlbums/.test(tabText)
        && /pauseAllBtn\.style\.display = promptUp/.test(heldTab)
        && /cancelAllBtn\.style\.display = promptUp/.test(heldTab),
        `HELD: ${tree} - the tab mirrors the prompt and replaces the normal Pause/Cancel controls`);
    assert.ok(!/Auto-continue|Decide here|Download ' \+ imagesText|Skip albums/.test(heldTab),
        `HELD: ${tree} - the tab has no Download/Skip or explanatory copy`);
    assert.ok(/held: mdHeldCounts\(\)/.test(core)
        && /heldPending: mdHeldPending,/.test(core) && /held: \{/.test(core),
        `HELD: ${tree} - the count and the parked set ride the session status and snapshot`);
}
console.log('md-unit-smoke: held album images stay parked until confirmed (album volume gate)');

// ===========================================================================
// 2026-12-18 - safe upstream backports on the current architecture:
// #179 album CAP crash, #190 synchronous custom themes, hvr-hide fix (#412c6a4)
// and #182 filename sanitization. Locks execute the copied logic where it is
// pure and pin the wiring otherwise.
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const content = readNorm(tree, 'content/content.js');
    const sw = readNorm(tree, 'background/service.js');
    const core = readNorm(tree, 'mass-download/service-core.js');
    const optJs = readNorm(tree, 'options/options.js');
    const optHtml = readNorm(tree, 'options/options.html');
    const optInit = readNorm(tree, 'options/options-init.js');

    // #179: album() with both caption options off must create CAP instead of
    // throwing on PVI.CAP.style (generic albums take this path too).
    const albumCut = cutMethodFn(content, 'album').replace(/^\s*album:\s*/, '') + '\n        }';
    const albumFn = new Function('PVI', 'cfg', `return (${albumCut});`);
    const pvi = {
        TRG: { IMGS_album: 'key' },
        stack: { key: [1, ['u1', ''], ['u2', '']] },
        timers: {},
        fullZm: false,
        CAP: null,
        createCaps: 0,
        gallery() {},
        resetNode() {},
        prepareCaption() {},
        set() {},
        _preload() {},
        parseExtensionItem: (x) => x,
        createCAP() {
            pvi.createCaps++;
            pvi.CAP = { style: {}, firstChild: { textContent: '' } };
            pvi.CAP_TIME = { style: {} };
        },
    };
    assert.doesNotThrow(() => albumFn(pvi, { hz: { pileCycle: false, preload: 0 } })('1'),
        `SAFE-179: ${tree} - album() must not throw when both caption options are off`);
    assert.strictEqual(pvi.createCaps, 1, `SAFE-179: ${tree} - album() creates CAP on demand`);
    assert.strictEqual(pvi.CAP.firstChild.textContent, '1 / 2',
        `SAFE-179: ${tree} - the album counter still renders with captions off`);

    // 412c6a4: the hover mark must hide even when PVI.TRG is already null.
    assert.ok(/PVI\.HVR\?\.style\.opacity !== "0" && \(!target \|\| !PVI\.TRG \|\| target === PVI\.TRG \|\| PVI\.ROOT\.contains\(target\)\)/.test(content),
        `SAFE-HVR: ${tree} - showHVR(false, target) must not stick when TRG is null`);

    // #190: options-init injects the cached custom CSS before first paint;
    // applyCustomCssOptions keeps localStorage in sync; reset clears it.
    assert.strictEqual((optHtml.match(/options-init\.js/g) || []).length, 1,
        `SAFE-THEME: ${tree} - options-init.js is loaded exactly once`);
    assert.ok(optHtml.indexOf('options-init.js') < optHtml.indexOf('../common/app.js'),
        `SAFE-THEME: ${tree} - options-init.js runs before app/options scripts`);
    const runInit = (stored) => {
        const appended = [];
        const fakeDocument = {
            createElement(tag) { return { tag, id: '', textContent: '' }; },
            documentElement: { appendChild(el) { appended.push(el); } },
        };
        const fakeStorage = { getItem(key) { return key === 'customCssOptions' ? stored : null; } };
        new Function('localStorage', 'document', optInit)(fakeStorage, fakeDocument);
        return appended;
    };
    const themed = runInit('body { color: red }');
    assert.strictEqual(themed.length, 1, `SAFE-THEME: ${tree} - cached CSS is appended synchronously`);
    assert.strictEqual(themed[0].id, 'customCssOptions_style', `SAFE-THEME: ${tree} - style keeps its id`);
    assert.strictEqual(themed[0].textContent, 'body { color: red }', `SAFE-THEME: ${tree} - cached CSS is used`);
    assert.strictEqual(runInit(null).length, 0, `SAFE-THEME: ${tree} - empty cache appends nothing`);
    assert.ok(/localStorage\.setItem\("customCssOptions", css\)/.test(optJs)
        && /localStorage\.removeItem\("customCssOptions"\)/.test(optJs)
        && /document\.documentElement\.appendChild\(styleEl\)/.test(optJs),
        `SAFE-THEME: ${tree} - applyCustomCssOptions syncs the cache and root style element`);
    assert.ok(/prefs-reset[\s\S]{0,400}localStorage\.removeItem\("customCssOptions"\)/.test(optJs),
        `SAFE-THEME: ${tree} - preference reset clears the cached custom CSS`);

    // #182: browser download validation rejects invisible format chars,
    // C1/line separators, leading dots/spaces/tildes, and trailing tilde.
    const sanitize = new Function(`${cutFnFrom(sw, 'sanitizeFilename')}\nreturn sanitizeFilename;`)();
    assert.strictEqual(sanitize('a\u200Db'), 'ab', `SAFE-FILENAME: ${tree} - zero-width joiner removed`);
    assert.strictEqual(sanitize('a\u0085b'), 'a_b', `SAFE-FILENAME: ${tree} - C1 control replaced`);
    assert.strictEqual(sanitize('a\u2028b'), 'a_b', `SAFE-FILENAME: ${tree} - line separator replaced`);
    assert.strictEqual(sanitize('a\u00A0b'), 'a b', `SAFE-FILENAME: ${tree} - non-ASCII space normalized`);
    assert.strictEqual(sanitize('  .hidden.  '), 'hidden_', `SAFE-FILENAME: ${tree} - leading trim and trailing replacement`);
    assert.strictEqual(sanitize('~tilde~'), 'tilde_', `SAFE-FILENAME: ${tree} - leading/trailing tilde handled`);
    assert.strictEqual(sanitize('CON'), '_CON', `SAFE-FILENAME: ${tree} - reserved names still prefixed`);
    assert.strictEqual(sanitize('con.txt'), '_con.txt', `SAFE-FILENAME: ${tree} - reserved name with extension still prefixed`);
    assert.strictEqual(sanitize(''), '', `SAFE-FILENAME: ${tree} - empty name stays empty`);
    assert.strictEqual(sanitize('x'.repeat(300)).length, 255, `SAFE-FILENAME: ${tree} - component length still capped`);
    assert.ok(/if \(filename\) \{\s*\n\s*filename = sanitizeFilename\(filename\);\s*\n\s*if \(filename && dir\) filename = `\$\{dir\}\/\$\{filename\}`;\s*\n\s*\}/.test(sw),
        `SAFE-FILENAME: ${tree} - single save sanitizes before prefixing and never emits a bare dir/`);
    assert.ok(/const safeBaseName = baseName \? sanitizeFilename\(baseName\) : baseName;\s*\n\s*const dlFilename = dir && safeBaseName \? dir \+ '\/' \+ safeBaseName : safeBaseName;/.test(core)
        && /filename: dlFilename \|\| undefined,/.test(core),
        `SAFE-FILENAME: ${tree} - mass save sanitizes its base name and never emits a bare dir/`);
}
console.log('md-unit-smoke: safe upstream backports (album CAP, hover mark, synchronous themes, filename sanitization) hold');

// MAIN-world bridge: app.js getMainWorldVar reads page variables through
// content/main_world.js. Executed in isolated VM contexts (both trees).
{
    const vm = await import('node:vm');
    const plain = (value) => JSON.parse(JSON.stringify(value));
    for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
        const mainCode = readNorm(tree, 'content/main_world.js');
        const appCode = readNorm(tree, 'common/app.js');
        assert.strictEqual(mainCode, readNorm('src-mv3-overlay', 'content/main_world.js'),
            `MAIN-WORLD: ${tree} — main_world.js is mirrored`);
        assert.strictEqual(appCode, readNorm('src-mv3-overlay', 'common/app.js'),
            `MAIN-WORLD: ${tree} — app.js is mirrored`);
        assert.ok(/function getMainWorldVar\(path\)/.test(appCode),
            `MAIN-WORLD: ${tree} — getMainWorldVar is exposed`);
        const makeBridge = (mainVars = {}) => {
            const attrs = new Map();
            const listeners = new Map();
            const documentElement = {
                getAttribute: (name) => attrs.has(name) ? attrs.get(name) : null,
                setAttribute: (name, value) => attrs.set(name, String(value)),
                removeAttribute: (name) => attrs.delete(name),
            };
            const sharedDocument = {
                documentElement,
                addEventListener(type, fn) {
                    if (!listeners.has(type)) listeners.set(type, []);
                    listeners.get(type).push(fn);
                },
                dispatchEvent(event) {
                    for (const fn of listeners.get(event.type) ?? []) fn(event);
                    return true;
                },
            };
            const mainWindow = { ...mainVars };
            const mainContext = vm.createContext({ window: mainWindow, document: sharedDocument });
            vm.runInContext(mainCode, mainContext, { filename: `${tree}/content/main_world.js` });
            const userWindow = { addEventListener() {} };
            const userContext = vm.createContext({
                window: userWindow,
                document: sharedDocument,
                Event,
                navigator: { userAgent: 'Chrome' },
                location: { protocol: 'https:' },
                chrome: { runtime: {} },
            });
            vm.runInContext(appCode, userContext, { filename: `${tree}/common/app.js` });
            return { getMainWorldVar: userContext.getMainWorldVar, attrs, mainWindow, mainContext };
        };
        const bridge = makeBridge({
            strVal: 'hello',
            nested: { deep: { items: [{ id: 1 }, { id: 2 }], 'a.b.c': 10 } },
            'dotted.key': { 'inner.key': 'direct' },
        });
        assert.strictEqual(bridge.getMainWorldVar('strVal'), 'hello', `MAIN-WORLD: ${tree} — top-level read`);
        assert.deepStrictEqual(plain(bridge.getMainWorldVar('nested.deep.items.1')), { id: 2 },
            `MAIN-WORLD: ${tree} — nested path read`);
        assert.strictEqual(bridge.getMainWorldVar(['nested', 'deep', 'a.b.c']), 10,
            `MAIN-WORLD: ${tree} — array path read`);
        assert.strictEqual(bridge.getMainWorldVar(['dotted.key', 'inner.key']), 'direct',
            `MAIN-WORLD: ${tree} — dotted key array read`);
        assert.strictEqual(bridge.getMainWorldVar('missing.child'), undefined,
            `MAIN-WORLD: ${tree} — missing path is undefined`);
        assert.strictEqual(bridge.attrs.size, 0, `MAIN-WORLD: ${tree} — temporary attributes are cleaned`);
        const shared = { tag: 'ok' };
        const cyclic = { name: 'root', a: shared, b: shared, big: 9007199254740993n };
        cyclic.self = cyclic;
        const cyclicBridge = makeBridge({ cyclic });
        assert.deepStrictEqual(plain(cyclicBridge.getMainWorldVar('cyclic')), {
            name: 'root', a: { tag: 'ok' }, b: { tag: 'ok' }, big: '9007199254740993',
        }, `MAIN-WORLD: ${tree} — circular/shared/BigInt serialization`);
        let getterCalls = 0;
        const onceBridge = makeBridge();
        Object.defineProperty(onceBridge.mainWindow, 'counter', {
            enumerable: true,
            get() { getterCalls += 1; return getterCalls; },
        });
        vm.runInContext(mainCode, onceBridge.mainContext, { filename: `${tree}/content/main_world.js` });
        assert.strictEqual(onceBridge.getMainWorldVar('counter'), 1,
            `MAIN-WORLD: ${tree} — duplicate injection keeps one listener`);
    }
    console.log('md-unit-smoke: MAIN-world bridge reads page variables safely (both trees)');

// A2 async rule transform: the bundled sync-XHR rules must all transform and
// compile with the shipped acorn/async_transform; the content path must await
// rule.res and fall back on transform errors.
{
    const fsMod = await import('node:fs');
    const acornSrc = readNorm('src-mv3-overlay', 'lib/acorn.min.js');
    assert.strictEqual(acornSrc, readNorm('src-mv3-overlay-firefox', 'lib/acorn.min.js'),
        'A2: acorn is mirrored in both trees');
    const tfSrc = readNorm('src-mv3-overlay', 'background/async_transform.js');
    assert.strictEqual(tfSrc, readNorm('src-mv3-overlay-firefox', 'background/async_transform.js'),
        'A2: async_transform.js is mirrored in both trees');
    const acorn = {};
    new Function('exports', 'module', 'define', acornSrc)(acorn, { exports: acorn }, undefined);
    const transformToAsync = new Function('acorn', `${tfSrc}\nreturn transformToAsync;`)(acorn);
    const sieve = JSON.parse(fsMod.readFileSync(join(repoRoot, 'src-mv3-overlay/data/sieve.json'), 'utf8'));
    let xhrRules = 0, transformed = 0;
    for (const [name, rule] of Object.entries(sieve)) {
        if (!rule || typeof rule !== 'object' || typeof rule.res !== 'string' || !rule.res.startsWith(':')) continue;
        const code = rule.res.slice(1);
        if (!/\bXMLHttpRequest\b[\s\S]+\.open\(.+,.+,/.test(code)) continue;
        xhrRules++;
        const out = transformToAsync(code);
        assert.notStrictEqual(out, code, `A2: ${name} must be transformed`);
        new Function('return async function($){' + out + '}');
        transformed++;
    }
    assert.strictEqual(xhrRules, transformed, 'A2: every bundled sync-XHR rule is transformed and compiles');
    assert.ok(xhrRules >= 80, `A2: expected the full sync-XHR corpus (got ${xhrRules})`);

    for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
        const svc = readNorm(tree, 'background/service.js');
        const content = readNorm(tree, 'content/content.js');
        const defaults = JSON.parse(readNorm(tree, 'data/defaults.json'));
        const opts = readNorm(tree, 'options/options.html');
        const locales = JSON.parse(readNorm(tree, '_locales/en/messages.json'));
        assert.ok(/case "transform_to_async":/.test(svc) && /asyncRequestReady/.test(svc),
            `A2: ${tree} — worker answers transform_to_async after loading async_request.js`);
        assert.ok(/function transformToAsync\(code\)/.test(content)
            && /AsyncFunction\("\$", debug \+ code\)/.test(content)
            && /await fn\.call\(mdRuleContext\(PVI, trg\), d\.params\)/.test(content),
            `A2: ${tree} - content transforms and awaits async rules`);
        assert.ok(/if \(PVI\.CNT && PVI\.CNT\.filename && trg\) \{\s*trg\.IMGS_filename = PVI\.CNT\.filename;/.test(content),
            `A2: ${tree} — resolved filename is remembered on the element`);
        assert.strictEqual(defaults.hz.asyncRules, true, `A2: ${tree} — asyncRules defaults on`);
        assert.ok(/id="hz_asyncRules"/.test(opts), `A2: ${tree} — asyncRules option exists`);
        assert.ok(locales.ASYNC_RULES?.message, `A2: ${tree} — ASYNC_RULES locale key exists`);
    }
    const chromeWrapper = readNorm('src-mv3-overlay', 'background/bg_wrapper.js');
    assert.ok(chromeWrapper.includes('../lib/acorn.min.js') && chromeWrapper.includes('async_transform.js')
        && chromeWrapper.indexOf('../lib/acorn.min.js') < chromeWrapper.indexOf('async_transform.js')
        && chromeWrapper.indexOf('async_transform.js') < chromeWrapper.indexOf('service.js'),
        'A2: Chrome bg_wrapper imports acorn + async_transform before service.js');
    const ffManifest = JSON.parse(readNorm('src-mv3-overlay-firefox', 'manifest.json'));
    const ffScripts = ffManifest.background?.scripts || [];
    assert.ok(ffScripts.indexOf('lib/acorn.min.js') > -1
        && ffScripts.indexOf('lib/acorn.min.js') < ffScripts.indexOf('background/async_transform.js')
        && ffScripts.indexOf('background/async_transform.js') < ffScripts.indexOf('background/service.js'),
        'A2: Firefox background scripts load acorn + async_transform before service.js');
    console.log(`md-unit-smoke: async rule transform corpus (${transformed}/${xhrRules}) and wiring hold`);
}
}

// A3 verified fixes: find media/source detection, canceled resolve and title
// retention in key/mouse activation modes. Executed (getElementsFromPoint) +
// static locks, both trees.
{
    for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
        const content = readNorm(tree, 'content/content.js');
        const fnText = cutFnBalanced(content, 'getElementsFromPoint');
        const fakeDoc = { elementsFromPoint: () => [] };
        const getElementsFromPoint = new Function('doc', `${fnText}\nreturn getElementsFromPoint;`)(fakeDoc);
        const mk = (name) => ({ nodeName: name, localName: name.toLowerCase() });
        const els = [mk('DIV'), mk('SPAN'), mk('A'), mk('IMG'), mk('VIDEO'), mk('PLAYERBOX')];
        fakeDoc.elementsFromPoint = () => els.slice();
        const sorted = getElementsFromPoint(10, 10);
        assert.ok(sorted.length === els.length, `A3: ${tree} - all elements are kept`);
        const important = sorted.slice(0, 4).map((e) => e.nodeName);
        assert.deepStrictEqual(important.slice().sort(), ['A', 'IMG', 'PLAYERBOX', 'VIDEO'],
            `A3: ${tree} - VIDEO/IMG/A/PLAYER elements sort before the rest`);
        assert.deepStrictEqual(sorted.slice(4).map((e) => e.nodeName).sort(), ['DIV', 'SPAN'],
            `A3: ${tree} - non-media elements follow, original order preserved`);
        assert.deepStrictEqual(getElementsFromPoint(10, 10, false).map((e) => e.nodeName),
            els.map((e) => e.nodeName), `A3: ${tree} - importantFirst=false keeps document order`);

        const inner = mk('IMG');
        const host = mk('DIV');
        host.shadowRoot = { contains: (e) => e === inner, elementsFromPoint: () => [inner] };
        fakeDoc.elementsFromPoint = () => [host, mk('SPAN')];
        assert.strictEqual(getElementsFromPoint(10, 10)[0], inner,
            `A3: ${tree} - shadow-root elements are unshifted before sorting`);

        assert.ok(/if \(n\.nodeType !== undefined\) \{\s*if \(n\.nodeType !== 1 \|\| n === doc\.body\) break;\s*else if \(n\.localName !== "a"\) \{\s*if \(i < 4\) continue;\s*else n = trg;/.test(content),
            `A3: ${tree} - find falls back to the hovered element after non-anchor ancestors`);
        assert.ok(/tmp_el\[i\]\.href \|\|\s*tmp_el\[i\]\.currentSrc \|\|\s*tmp_el\[i\]\.src \|\|\s*tmp_el\[i\]\.attributes\?\.src\?\.value \|\|/.test(content)
            && /style\.backgroundImage\.startsWith\("url\("\)/.test(content)
            && /\/\^\(iframe\|object\|embed\)\$\/i\.test\(tmp_el\[i\]\.localName\)/.test(content),
            `A3: ${tree} - find reads href/src/attribute/background sources and stops at embeds`);
        assert.ok(/tmp_el = n && n\.href && n\.localName === 'a' \? \(n\.textContent \|\| ""\)\.trim\(\) : null;/.test(content),
            `A3: ${tree} - link caption text is only read from anchors`);
        assert.ok(/if \(i === 0 && \(isDisabled\(\) \|\| cfg\.hz\.actTrigger === "0"\)\) trg\.title = "";/.test(content),
            `A3: ${tree} - title is only cleared when no activation key/mouse is required`);
        assert.ok(/PVI\.DIV\.classList\.toggle\("album", !!PVI\.TRG\?\.IMGS_album\);/.test(content),
            `A3: ${tree} - show() tolerates a cleared target`);
        assert.ok(/var hoverCanceled = function \(\) \{\s*return !d\.return_url && trg === PVI\.TRG && !PVI\.downloadAllActive && PVI\.state !== 3;\s*\};\s*if \(hoverCanceled\(\)\) return 1;/.test(content),
            `A3: ${tree} - a canceled hover drops the resolved answer without touching scan/grid targets`);
        assert.ok(/if \(hoverCanceled\(\)\) return;\s*PVI\.node = trg;[\s\S]{0,200}var value = await fn\.call\(mdRuleContext\(PVI, trg\), d\.params\);\s*if \(hoverCanceled\(\)\) return;/.test(content),
            `A3: ${tree} - async rules re-check cancellation after the await`);
        // A rule running after its hover ended must keep its own target element:
        // the live PVI.TRG is nulled on mouseout, while `this.TRG` inside the
        // rule still means the element being resolved (YouTube rule 796 error).
        const ruleCtx = new Function(`${cutFnBalanced(content, 'mdRuleContext')}\nreturn mdRuleContext;`)();
        const ctxBase = { TRG: null, node: null, marker: 1, set(v) { this.marker = v; return this.TRG; } };
        const ctxEl = { tag: 'target' };
        const ctx = ruleCtx(ctxBase, ctxEl);
        assert.strictEqual(ctx.TRG, ctxEl, `RULE-CTX: ${tree} - rule context pins TRG`);
        assert.strictEqual(ctx.node, ctxEl, `RULE-CTX: ${tree} - rule context pins node`);
        ctx.TRG.IMGS_ext_data = ['a'];
        assert.deepStrictEqual(ctxEl.IMGS_ext_data, ['a'], `RULE-CTX: ${tree} - writes land on the target element`);
        ctx.marker = 5;
        assert.strictEqual(ctxBase.marker, 5, `RULE-CTX: ${tree} - other writes still land on PVI`);
        assert.strictEqual(ctx.set(6), ctxEl, `RULE-CTX: ${tree} - methods see the pinned TRG`);
        assert.strictEqual(ctxBase.marker, 6, `RULE-CTX: ${tree} - method writes still land on PVI`);
        ctxBase.TRG = null;
        assert.strictEqual(ctx.TRG, ctxEl, `RULE-CTX: ${tree} - clearing live TRG cannot null the rule target`);
        assert.strictEqual(ruleCtx(ctxBase, null), ctxBase, `RULE-CTX: ${tree} - no target falls back to PVI`);
        assert.ok(/var savedTrg = PVI\.TRG;\s*if \(trg\) PVI\.TRG = trg;\s*try \{\s*d\.m = PVI\.find\(\{ href: d\.m, IMGS_TRG: trg \}\);\s*\} finally \{\s*PVI\.TRG = savedTrg;\s*\}/.test(content),
            `RULE-CTX: ${tree} - nested loop lookup pins the target while [Extension] reads PVI.TRG`);
        assert.ok(/var savedTrg = PVI\.TRG;\s*if \(trg\) PVI\.TRG = trg;\s*try \{\s*d\.m = rule\.res\.call\(PVI, d\.params\);\s*\} finally \{\s*PVI\.TRG = savedTrg;\s*\}/.test(content)
            && !/rule\.res\.call\(mdRuleContext\(PVI, trg\)/.test(content),
            `RULE-CTX: ${tree} - sync background rules get the captured target without a persistent Proxy`);
        assert.ok(/else if \(d\.m === false\) \{\s*if \(!d\.return_url && trg === PVI\.TRG\) PVI\.show\("R_res"\);\s*return d\.m;\s*\}/.test(content),
            `RULE-CTX: ${tree} - no R_res show after the hover target is gone`);
        assert.ok(/oldValue &&\s*\(!bgImage \|\| oldValue\.indexOf/.test(content)
            && /e\.prevValue &&\s*\(!bgImg \|\| e\.prevValue\.indexOf/.test(content)
            && /if \(m\.oldValue && m\.oldValue\.indexOf\(bgImg\) !== -1\) continue;/.test(content),
            `ATTR-OBS: ${tree} - a null oldValue must not throw in attrObserver/onAttrChange/mutObserver`);
        assert.ok(/"mass\.downloadAll": function \(e\) \{\s*if \(e && e\.isTrusted === false\) return false;\s*PVI\.mdStartDownloadAll\(doc\);\s*\}/.test(content),
            `KEY: ${tree} - the mass-scan action is registered in shortcutActions`);
        assert.ok(!/cfg\.keys\.downloadAll/.test(content),
            `KEY: ${tree} - the old key_action hotkey branch is gone (keybindings registry owns it)`);
    }
    console.log('md-unit-smoke: A3 find logic, cancel guard and title retention hold (both trees)');
}

// Saved Log event timeline: every mass-download operation carries a real
// timestamp; chunks survive worker restarts and Save Log merges them.
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    for (const tree of trees) {
        const tab = readNorm(tree, 'options/download-progress.js');
        const core = readNorm(tree, 'mass-download/service-core.js');
        const sw = readNorm(tree, 'background/service.js');
        const content = readNorm(tree, 'content/content.js');
        const linesFn = new Function(
            `${cutFnBalanced(tab, 'fmtTsMs')}\n${cutFnBalanced(tab, 'mdEventLines')}\nreturn mdEventLines;`
        )();
        const lines = linesFn([
            [1000, 'sw', 'session_open', 'tab=1'],
            [2500, 'page', 'walk_timeout', 'n=1 ms=8000']
        ], 1000);
        assert.ok(lines.some(l => l.includes('+0.000s') && l.includes('[sw] session_open') && l.includes('tab=1')),
            `EVENTS: ${tree} - the timeline prints offset, wall clock, source, kind and detail`);
        assert.ok(lines.some(l => l.includes('+1.500s') && l.includes('[page] walk_timeout')),
            `EVENTS: ${tree} - page events use the same origin offset`);
        const fallbackLines = linesFn([
            [1000, 'sw', 'session_open', 'tab=1'],
            [2500, 'sw', 'session_drained', 'completed=1']
        ], 0);
        assert.ok(fallbackLines.some(l => l.includes('+0.000s') && l.includes('session_open'))
            && fallbackLines.some(l => l.includes('+1.500s') && l.includes('session_drained')),
            `EVENTS: ${tree} - without sessionStart the first event anchors the offsets`);
        assert.ok(/mdEventLines\(data\.events, eventOrigin\)/.test(tab),
            `EVENTS: ${tree} - formatLog must print the timeline`);
        assert.ok(/fmtTs\(data\.sessionStart \|\| firstEventTs\)/.test(tab),
            `EVENTS: ${tree} - a post-drain Saved Log derives Session start from the first event`);
        assert.ok(/if \(resp\.phase === 'none'\)/.test(cutFnBalanced(tab, 'mdPhaseTick')),
            `EVENTS: ${tree} - a fresh no-session worker must not zero the progress tiles`);
        assert.ok(/function mdLogEvent\(kind, detail, src\)/.test(core)
            && /function mdEventSnapshot\(\)/.test(core)
            && /mdEventSnapshot\(\)/.test(sw),
            `EVENTS: ${tree} - worker events must be recorded and shipped by getDownloadLog`);
        assert.ok(/events: PVI\.mdEventLog/.test(content),
            `EVENTS: ${tree} - the page must ship its walk/prefilter timeline with scanDiagnostics`);
    }
    console.log('md-unit-smoke: Saved Log event timeline holds (both trees)');
}

// UPSTREAM 2026-12-21: selected fixes from upstream commits Dec 15-20
// (#194 full-zoom toggle, #195 hover mark on scroll, #196 rotated video
// controls, #193 popup keep, #187 video control-bar guard, 375419e1 wheel
// modifiers). Static + executed contracts in both trees.
{
    for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
        const content = readNorm(tree, 'content/content.js');
        const css = readNorm(tree, 'content/styles.css');

        // 375419e1: modifier-wheel over video controls belongs to the page.
        assert.ok(/target\?\.closest\?\.\("\.vjs-progress-control, \.vjs-volume-panel"\) && !e\?\.shiftKey && !e\?\.altKey/.test(content),
            `UP-2026-12-21: ${tree} - shift/alt wheel over video controls must not seek/volume`);

        // #194: full-zoom action leaves full-zoom without closing the popup.
        assert.ok(/if \(PVI\.fullZm\)[\s\S]{0,180}else PVI\.reset\(true\);/.test(content) === false,
            `UP-2026-12-21: ${tree} - full-zoom action must not reset the popup`);
        assert.ok(/"view\.fullZoom": function \(\) \{\s*if \(PVI\.fullZm\) PVI\.fzDisable\(\);\s*else PVI\.fzEnable\(\{ shiftKey: false \}\);\s*\},/.test(content)
            && /"view\.fullZoomOtherMode": function \(\) \{\s*PVI\.fzEnable\(\{ shiftKey: true \}\);\s*\},/.test(content),
            `UP-2026-12-21: ${tree} - full-zoom actions call fzDisable/fzEnable (keybindings handlers)`);
        assert.ok(/fzDisable: function \(\) \{\s*if \(!PVI\.fullZm\) return;[\s\S]{0,1200}PVI\.fzDefaultSuspended = true;[\s\S]{0,800}PVI\.DIV\.classList\.remove\("fz", "fz1", "fz2", "dragging"\);[\s\S]{0,500}PVI\.show\(\);/.test(content),
            `UP-2026-12-21: ${tree} - fzDisable leaves full-zoom and re-shows the popup`);
        assert.ok(/if \(cfg\.hz\.fzDefault && !PVI\.fzDefaultSuspended && PVI\.state === 4\)/.test(content)
            && /PVI\.fzDefaultSuspended = false;/.test(content),
            `UP-2026-12-21: ${tree} - fzDefault stays suspended until the popup closes`);
        assert.ok(/else if \(d\.fullZm === false\) PVI\.fzDisable\(\);/.test(content),
            `UP-2026-12-21: ${tree} - iframe full-zoom state syncs back out`);

        // #195: hover mark follows its element while a page/container scrolls.
        assert.ok(/let hoverMarkFrame = null;\s*let hoverMarkScrollPointer = null;/.test(content),
            `UP-2026-12-21: ${tree} - hover scroll state exists`);
        assert.ok(/PVI\.placeHVR\(\);/.test(content) && /win\.addEventListener\("scroll", PVI\.followHVR, \{ capture: true, passive: true \}\);/.test(content),
            `UP-2026-12-21: ${tree} - showHVR starts following scrolls`);
        assert.ok(/placeHVR: function \(\) \{\s*if \(!PVI\.HVR\.TRG\?\.isConnected\) return;/.test(content)
            && /followHVR: function \(\) \{[\s\S]{0,1500}classList\.add\("scrolled"\)/.test(content)
            && /releaseHVR: function \(e\) \{[\s\S]{0,400}classList\.remove\("scrolled"\)/.test(content),
            `UP-2026-12-21: ${tree} - place/follow/release hover mark methods`);
        assert.ok(/win\.removeEventListener\("scrollend", PVI\.updateHVR/.test(content) === false
            && /win\.addEventListener\("scrollend", PVI\.updateHVR/.test(content) === false,
            `UP-2026-12-21: ${tree} - old scrollend-only hover mark listener is gone`);
        assert.ok(/#imagus-hover\.scrolled \{\s*\/\*[\s\S]*?\*\/\s*transition: opacity \.1s ease-in;\s*\}/.test(css),
            `UP-2026-12-21: ${tree} - scrolled hover mark jumps with the page`);

        // #196: a video rotates inside its player; controls stay upright.
        assert.ok(/var flip = function \(ori\) \{\s*const el = PVI\.CNT === PVI\.VIDEOJS \? PVI\.VID : PVI\.CNT;/.test(content),
            `UP-2026-12-21: ${tree} - flip targets the inner video for a video player`);
        assert.ok(/const popupDegrees = PVI\.popupRotation\(\);/.test(content)
            && /if \(PVI\.VIDEOJS\) PVI\.VIDEOJS\.dataset\.rotate = PVI\.CNT === PVI\.VIDEOJS \? PVI\.DIV\.curdeg : 0;/.test(content)
            && /if \(isVideo\) PVI\.setPlayerNaturalSize\(\);/.test(content)
            && /PVI\.m_move\(\[true, null, parseInt\(PVI\.DIV\.style\.height, 10\), parseInt\(PVI\.DIV\.style\.width, 10\)\]\)/.test(content),
            `UP-2026-12-21: ${tree} - rotate turns the video inside its player and reshapes it`);
        assert.ok(/setPlayerNaturalSize: function \(width, height\) \{[\s\S]{0,700}isQuarterTurn/.test(content)
            && /popupRotation: function \(\) \{\s*return PVI\.VIDEOJS && PVI\.CNT === PVI\.VIDEOJS \? 0 : PVI\.DIV\.curdeg;/.test(content),
            `UP-2026-12-21: ${tree} - player sizing uses the turned shape while popup rotation stays 0`);
        assert.ok(/rot = PVI\.popupRotation\(\) % 180 !== 0;/.test(content)
            && /var rot = PVI\.popupRotation\(\) % 180;/.test(content)
            && /const rot = PVI\.state === 4 && PVI\.popupRotation\(\) % 180;/.test(content)
            && /c\.style\.display = PVI\.popupRotation\(\) \? "none" : "block";/.test(content),
            `UP-2026-12-21: ${tree} - layout/caption decisions use popupRotation`);
        assert.ok(/clearInterval\(PVI\.timers\.onReady\);\s*PVI\.POSTVIEW\.classList\.remove\("show"\);\s*\/\/ an album step can switch between an image and a video, which turn differently\s*rotate\(0\);\s*PVI\.assign_src\(\);/.test(content),
            `UP-2026-12-21: ${tree} - an album step resets rotation when media kind changes`);
        assert.ok(/for \(const picture of \[PVI\.IMG, PVI\.VID\]\) \{\s*if \(!picture\.scale\) continue;\s*delete picture\.scale;\s*picture\.style\.transform = "";/.test(content)
            && /if \(PVI\.VIDEOJS\) PVI\.VIDEOJS\.dataset\.rotate = "";/.test(content),
            `UP-2026-12-21: ${tree} - reset clears both image and video scale/rotation state`);
        assert.ok(/\.video-js:is\(\[data-rotate="90"\], \[data-rotate="270"\]\) \{\s*container-type: size;/.test(css)
            && /\.video-js\[data-rotate="90"\] :is\(\.vjs-tech, \.vjs-poster\) \{\s*rotate: 90deg;/.test(css),
            `UP-2026-12-21: ${tree} - CSS turns the inner video/poster only`);

        // #193: a popup stays open on a same-pointer mouseover after an element change.
        assert.ok(/var isFrozen = PVI\.freeze && !isDisabled\(\) && !e\[cfg\._freezeTriggerEventKey\];/.test(content)
            && /const isFromPopup = e\.relatedTarget === PVI\.ROOT \|\| \(e\.relatedTarget \|\| e\)\.IMGS_;/.test(content)
            && /if \(PVI\.state > 2 && e\.type === "mouseover" && e\.clientX === PVI\.x && e\.clientY === PVI\.y\) return;/.test(content),
            `UP-2026-12-21: ${tree} - still-pointer mouseover keeps the popup; popup->other is a move`);
        assert.ok(/const markedElement = PVI\.TRG \?\? e\.relatedTarget;/.test(content)
            && /markedElement\.style\.outline = ls\.outline;/.test(content)
            && /markedElement\.style\.cursor = ls\.cursor;/.test(content),
            `UP-2026-12-21: ${tree} - hover marks are reset on the marked element, not relatedTarget`);

        // #187: Video.js control-bar clicks reach Video.js.
        const vjsGuards = (content.match(/PVI\.isVideo\(\) && target\?\.closest\?\.\("\.vjs-control-bar"\)/g) || []).length;
        assert.ok(vjsGuards >= 2,
            `UP-2026-12-21: ${tree} - Video.js control bar is excluded in mousedown and fzClickAct (${vjsGuards})`);
    }
    console.log('md-unit-smoke: upstream 2026-12-21 fixes lock (both trees)');
}

// Independent audit 2026-12-21 remediation (v2026.12.21.1 audit):
// executed contracts for the fixed save/resolve/transport/retry/DNR/search/
// defaults/async paths plus static UI/preload locks in both trees.
{
    const vm = await import('node:vm');
    for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
        const sw = readNorm(tree, 'background/service.js');
        const content = readNorm(tree, 'content/content.js');
        const block = readNorm(tree, 'mass-download/content-block.js');
        const core = readNorm(tree, 'mass-download/service-core.js');
        const dnr = readNorm(tree, 'mass-download/md-dnr.js');
        const opts = readNorm(tree, 'options/options.js');
        const sieveUi = readNorm(tree, 'options/SieveUI.js');
        const progress = readNorm(tree, 'options/download-progress.js');
        const asyncReq = readNorm(tree, 'content/async_request.js');
        const tfSrc = readNorm(tree, 'background/async_transform.js');
        const manifest = JSON.parse(readNorm(tree, 'manifest.json'));

        // B1/B2: invalid sieve save leaves storage/cache alone.
        assert.ok(/editorSieve = SieveUI\.prepareRules\(\);\s*if \(!editorSieve\) return false;/.test(opts),
            `AUDIT-B1: ${tree} - options save must stop on prepareRules() falsy`);
        const normalize = new Function(`${cutFnFrom(sw, 'mdNormalizeSieveInput')}\nreturn mdNormalizeSieveInput;`)();
        assert.deepStrictEqual(normalize({ a: { link: 'x' } }), { present: true, value: { a: { link: 'x' } } });
        assert.strictEqual(normalize('null').error.message, 'Invalid sieve format');
        assert.strictEqual(normalize('not json').error.message, 'Invalid sieve format');
        assert.strictEqual(normalize([]).error.message, 'Invalid sieve format');
        assert.strictEqual(normalize(null).present, false);
        assert.ok(/const sieveInput = mdNormalizeSieveInput\(prefs\.sieve\);/.test(sw));
        const updStart = sw.indexOf('async function updatePrefs');
        assert.ok(sw.indexOf('mdNormalizeSieveInput(prefs.sieve)', updStart) < sw.indexOf('prefsMutex = prefsMutex.then', updStart),
            `AUDIT-B1: ${tree} - validate before the mutex/cache swap`);
        let cbErr = null;
        const upd = new Function('manifest', 'mdNormalizeSieveInput',
            `async ${cutFnFrom(sw, 'updatePrefs')}\nreturn updatePrefs;`)({ name: 'test' }, normalize);
        const badSave = await upd({ sieve: 'null' }, e => { cbErr = e; });
        assert.ok(badSave instanceof Error && /Invalid sieve/.test(badSave.message) && cbErr instanceof Error,
            `AUDIT-B1: ${tree} - updatePrefs returns/callbacks an error for invalid sieve`);
        assert.ok(/if \(!hasIncomingSieve && !cachedPrefs\.sieve\)/.test(sw),
            `AUDIT-B1: ${tree} - fallback load checks the validated flag`);

        // G2: literal $ anchors survive; $n substitution keeps flags.
        const resPattern = new Function(`${cutFnFrom(sw, 'mdResPatternFor')}\nreturn mdResPatternFor;`)();
        const anchor = /https:\/\/example\.com\/([^"']+\.jpg)$/;
        assert.strictEqual(resPattern(anchor, ['a', 'b']), anchor,
            `AUDIT-G2: ${tree} - a literal $ regex must be returned untouched`);
        assert.ok(resPattern(anchor, ['a', 'b']).exec('https://example.com/a.jpg'),
            `AUDIT-G2: ${tree} - anchor pattern still matches the body`);
        const templ = new RegExp('href="([^"]+\\.jpg)\\?x=$1"', 'i');
        const templOut = resPattern(templ, ['zero', 'foo']);
        assert.ok(templOut instanceof RegExp && templOut.flags.includes('i') && templOut.test('HREF="img.jpg?x=foo"'),
            `AUDIT-G2: ${tree} - $1 substitution keeps the original flags`);
        assert.strictEqual(resPattern('a$1', ['zero', 'foo']), 'afoo',
            `AUDIT-G2: ${tree} - string pattern substitution stays compatible`);

        // C1: mdFetchViaTab origin guard + direct/port correlated reply.
        const fetchTab = new Function(`
let mdFetchPagePending = new Map();
let mdFetchPageSeq = 0;
const MD_FETCH_PAGE_ANSWER_MS = 100;
let mdSendToContent = null;
${cutFnFrom(sw, 'mdFetchViaTab')}
return {
    mdFetchViaTab,
    pending: mdFetchPagePending,
    setSend(fn) { mdSendToContent = fn; }
};`)();
        const sender = { tab: { id: 7, url: 'https://a.test/page' }, frameId: 0 };
        let sends = 0;
        fetchTab.setSend(() => { sends++; return Promise.resolve(null); });
        assert.strictEqual(await fetchTab.mdFetchViaTab(sender, 'https://b.test/x', null), null,
            `AUDIT-C1: ${tree} - cross-origin fallback refused before sending`);
        assert.strictEqual(sends, 0, `AUDIT-C1: ${tree} - refused origin must not call content`);
        fetchTab.setSend((tabId, msg, sendOpts) => {
            sends++;
            assert.strictEqual(tabId, 7);
            assert.strictEqual(sendOpts.frameId, 0);
            assert.ok(/^fp:/.test(msg.reqId));
            return Promise.resolve({ ok: true, body: 'DIRECT' });
        });
        assert.strictEqual(await fetchTab.mdFetchViaTab(sender, 'https://a.test/direct', null), 'DIRECT',
            `AUDIT-C1: ${tree} - direct runtime answer resolves`);
        let sentMsg = null;
        fetchTab.setSend((tabId, msg) => { sends++; sentMsg = msg; return Promise.resolve(); });
        const portPromise = fetchTab.mdFetchViaTab(sender, 'https://a.test/port', 'a=1');
        await Promise.resolve();
        const pending = fetchTab.pending.get(sentMsg.reqId);
        assert.ok(pending && pending.tabId === 7 && pending.frameId === 0,
            `AUDIT-C1: ${tree} - port request registers a pending answer`);
        pending.finish({ ok: true, body: 'PORT' });
        assert.strictEqual(await portPromise, 'PORT',
            `AUDIT-C1: ${tree} - correlated port answer resolves the request`);
        assert.ok(sw.includes('msg.cmd === "mdFetchPageResult"') && /sender\.tab\.id === pending\.tabId/.test(sw),
            `AUDIT-C1: ${tree} - background routes only tab/frame-matched replies`);
        assert.ok(/else if \(d\.reqId != null\) \{\s*Port\.send\(\{ cmd: 'mdFetchPageResult', reqId: d\.reqId, result: r \}\);\s*\}/.test(content),
            `AUDIT-C1: ${tree} - content replies by correlated message over the port path`);
        assert.strictEqual(content.slice(content.indexOf("d.cmd === 'mdFetchPage'"), content.indexOf("// <<< MASS-DOWNLOAD-MESSAGES")).replace(/\r\n/g, '\n'),
            block.slice(block.indexOf("d.cmd === 'mdFetchPage'"), block.indexOf("// <<< MASS-DOWNLOAD-MESSAGES")).replace(/\r\n/g, '\n'),
            `AUDIT-C1: ${tree} - mdFetchPage branch mirrored in content-block.js`);

        // E1/E2: background/synthetic failures terminate; scan false does not stall.
        assert.ok(content.includes('if (!trg) return 1;') && !content.includes('if (!PVI.TRG) return 1;'),
            `AUDIT-E1: ${tree} - res:1 execution must guard the resolved target, not live PVI.TRG`);
        assert.ok(/if \(PVI\.downloadAllActive\) trg\.IMGS_c_resolved = null;\s*else delete trg\.IMGS_c_resolved;/.test(content),
            `AUDIT-E2: ${tree} - scan false result leaves a null terminal marker`);
        assert.ok(/} else if \(trg\) \{[\s\S]{0,400}trg\.IMGS_c_resolved = null;\s*\}/.test(content) && !/else if \(trg\.nodeType === 1\)/.test(content),
            `AUDIT-E2: ${tree} - synthetic/background targets get the null terminal marker`);

        // G1/G3/G4/G6/G10/small fixes.
        const histBlock = sw.slice(sw.indexOf('case "history":'), sw.indexOf('case "options":'));
        assert.ok(/if \(typeof sendResponse === "function"\) sendResponse\(\{\}\);\s*return;/.test(histBlock) && !/return true;/.test(histBlock),
            `AUDIT-G1: ${tree} - history acks synchronously instead of holding the channel`);
        const sieveFn = sw.slice(sw.indexOf('async function updateSieve'), sw.indexOf('function isSafeRegex'));
        assert.ok(/let timeoutId = null;\s*try \{/.test(sieveFn) && /\} finally \{\s*if \(timeoutId\) clearTimeout\(timeoutId\);\s*\}/.test(sieveFn)
            && !/const response = await fetch\(url[\s\S]{0,120}clearTimeout\(timeoutId\)/.test(sieveFn),
            `AUDIT-G3: ${tree} - sieve abort timer covers response body reading`);
        assert.ok(content.includes('PVI.show("R_load")') && !content.includes('PVI.show("Rload")'),
            `AUDIT-G4: ${tree} - loader error palette key is R_load`);
        assert.ok(!content.includes('DOMNodeInserted') && /PVI\._preloadObserver = new win\.MutationObserver/.test(content)
            && /observe\(root, \{ childList: true, subtree: true \}\)/.test(content)
            && /PVI\._preloadObserver\.disconnect\(\)/.test(content)
            && /if \(PVI\.preloading\) PVI\.preload\(false\);/.test(content),
            `AUDIT-G6: ${tree} - preload uses a disconnectable MutationObserver`);
        assert.ok(!content.includes('return cfg.sieve[name] || {};')
            && /const rule = SieveUI\.sieve\[list\[i\]\.dataset\.origRule \|\| list\[i\]\.rule \|\| name\] \|\| cfg\.sieve\[name\] \|\| \{\};/.test(sieveUi)
            && !/const rule = cfg\.sieve\[name\] \|\| \{\};/.test(sieveUi),
            `AUDIT-G10: ${tree} - sieve search reads the live editor rule (with stored-rule fallback)`);
        assert.ok(!(manifest.permissions || []).includes('notifications'),
            `AUDIT-FF: ${tree} - unused notifications permission removed`);

        // G7: explicit retry clears stop marker and arms keepalive.
        const retry = new Function(`
let scanInProgress = false, userCanceled = true, completionNotified = true, mdPageOrder = 0, sessionId = 3;
let filterQueue = [];
const calls = [];
function mdLogEvent() {}
function ensureAbsoluteUrl(u) { return u; }
function mdClearStopped() { calls.push('clearStopped'); }
function ensureSessionKeepalive() { calls.push('keepalive'); }
function processFilterQueue() { calls.push('process'); }
${cutFnFrom(core, 'handleRetryDownload')}
handleRetryDownload({ url: 'https://x.test/a.jpg', referer: 'https://x.test/' }, { tab: { incognito: false } });
return { calls, queue: filterQueue, scanInProgress, userCanceled, completionNotified, sessionId };
`)();
        assert.deepStrictEqual(retry.calls, ['clearStopped', 'keepalive', 'process'],
            `AUDIT-G7: ${tree} - retry clears stop marker + arms keepalive before processing`);
        assert.strictEqual(retry.scanInProgress, true);
        assert.strictEqual(retry.queue.length, 1);
        assert.strictEqual(retry.queue[0]._session, 3);

        // G8: DNR follows task referer changes and serializes per host.
        const hostsMatch = /var MD_DNR_MEDIA_HOSTS = (\{[\s\S]*?\});/.exec(dnr);
        const typesMatch = /var MD_DNR_RESOURCE_TYPES = (\[[\s\S]*?\]);/.exec(dnr);
        assert.ok(hostsMatch && typesMatch, `AUDIT-G8: ${tree} - DNR constants present`);
        const dnrFns = ['mdDnrRuleReferer', 'mdDnrHostConfig', 'mdDnrRequestFor', 'mdRuleIdForHost', 'mdDnrBuildRule',
            'mdDnrInstallFailed', 'mdDnrApplyRule', 'mdDnrEnsureRule', 'mdDnrRuleActiveFor', 'mdDnrRearm']
            .map(n => cutFnFrom(dnr, n)).join('\n');
        const updateCalls = [];
        let liveRules = [];
        const chromeStub = {
            runtime: { getManifest: () => ({ name: 'test' }) },
            declarativeNetRequest: {
                updateSessionRules(opts) {
                    updateCalls.push(opts);
                    const ids = new Set(opts.removeRuleIds || []);
                    liveRules = liveRules.filter(r => !ids.has(r.id)).concat(opts.addRules || []);
                    return Promise.resolve();
                },
                getSessionRules() { return Promise.resolve(liveRules.slice()); }
            }
        };
        const dnrMod = new Function('chrome', `
var MD_DNR_MEDIA_HOSTS = ${hostsMatch[1]};
var MD_DNR_RESOURCE_TYPES = ${typesMatch[1]};
var mdDnrActive = Object.create(null);
var mdDnrHostSync = Object.create(null);
var mdDnrWarned = Object.create(null);
${dnrFns}
return { ensure: mdDnrEnsureRule, activeFor: mdDnrRuleActiveFor, rearm: mdDnrRearm, active: mdDnrActive, referer: mdDnrRuleReferer };`)(chromeStub);
        const refA = 'https://www.pixiv.net/artworks/1';
        const refB = 'https://www.pixiv.net/artworks/2';
        assert.strictEqual(await dnrMod.ensure('https://i.pximg.net/a.png', refA), true);
        assert.strictEqual(updateCalls.length, 1);
        assert.strictEqual(dnrMod.referer(liveRules[0]), refA);
        assert.ok(dnrMod.activeFor('https://i.pximg.net/a.png', refA),
            `AUDIT-G8: ${tree} - active rule matches its task referer`);
        assert.strictEqual(dnrMod.activeFor('https://i.pximg.net/a.png', refB), null,
            `AUDIT-G8: ${tree} - another referer is not reported active`);
        assert.strictEqual(await dnrMod.ensure('https://i.pximg.net/b.png', refB), true);
        assert.strictEqual(updateCalls.length, 2,
            `AUDIT-G8: ${tree} - a new page referer updates the host rule`);
        assert.strictEqual(dnrMod.referer(liveRules[0]), refB);
        assert.ok(dnrMod.activeFor('https://i.pximg.net/b.png', refB));
        assert.strictEqual(dnrMod.activeFor('https://i.pximg.net/a.png', refA), null);
        assert.strictEqual(await dnrMod.ensure('https://i.pximg.net/c.png', refB), true);
        assert.strictEqual(updateCalls.length, 2,
            `AUDIT-G8: ${tree} - same referer is a no-op`);
        dnrMod.active['i.pximg.net'] = false;
        dnrMod.rearm();
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.strictEqual(dnrMod.active['i.pximg.net'], refB,
            `AUDIT-G8: ${tree} - rearm reads the live rule's referer`);

        // F1: defaults cached once and cloned per caller; failure invalidates cache.
        let defFetches = 0;
        const defObj = { da: { x: 1 } };
        const getDefaults = new Function('fetch', `
let mdDefaultsCache = null, mdDefaultsLoading = null;
async ${cutFnFrom(sw, 'mdGetDefaults')}
return mdGetDefaults;`)(async () => {
            defFetches++;
            return { ok: true, json: async () => defObj };
        });
        const d1 = await getDefaults();
        d1.da.x = 99;
        const d2 = await getDefaults();
        assert.strictEqual(defFetches, 1, `AUDIT-F1: ${tree} - defaults fetched once per worker`);
        assert.strictEqual(d2.da.x, 1, `AUDIT-F1: ${tree} - callers get their own defaults copy`);
        let failDef = true, defTries = 0;
        const getDefaultsFail = new Function('fetch', `
let mdDefaultsCache = null, mdDefaultsLoading = null;
async ${cutFnFrom(sw, 'mdGetDefaults')}
return mdGetDefaults;`)(async () => {
            defTries++;
            if (failDef) return { ok: false, status: 503 };
            return { ok: true, json: async () => ({ ok: 1 }) };
        });
        await assert.rejects(getDefaultsFail(), `AUDIT-F1: ${tree} - failed defaults fetch rejects`);
        failDef = false;
        assert.deepStrictEqual(await getDefaultsFail(), { ok: 1 });
        assert.strictEqual(defTries, 2, `AUDIT-F1: ${tree} - failed fetch is retried next call`);
        assert.ok(!/fetch\("\/data\/defaults\.json"\)/.test(sw.slice(sw.indexOf('async function updatePrefs'))));

        // Async request helpers non-enumerable in an isolated realm.
        const vmCtx = { window: { XMLHttpRequest: function () {} }, console };
        vm.createContext(vmCtx);
        vm.runInContext(asyncReq, vmCtx);
        assert.strictEqual(vm.runInContext('Object.getOwnPropertyDescriptor(Array.prototype, "mapAsync").enumerable', vmCtx), false);
        assert.strictEqual(vm.runInContext('Object.getOwnPropertyDescriptor(Array.prototype, "forEachAsync").enumerable', vmCtx), false);
        assert.strictEqual(vm.runInContext('Object.keys([]).includes("mapAsync") || Object.keys([]).includes("forEachAsync")', vmCtx), false);
        const mapped = await vm.runInContext('(async () => await [1, 2].mapAsync(async x => x * 2))()', vmCtx);
        assert.deepStrictEqual(Array.from(mapped), [2, 4],
            `AUDIT-A2: ${tree} - non-enumerable mapAsync still works`);

        // Async transform: scope-aware helper calls and XHR-only send rewrite.
        const acornMod = {};
        new Function('exports', 'module', 'define', readNorm(tree, 'lib/acorn.min.js'))(acornMod, { exports: acornMod }, undefined);
        const transform = new Function('acorn', `${tfSrc}\nreturn transformToAsync;`)(acornMod);
        const sample = [
            'const ws = { send(v) { return v + 1; } };',
            'function local() { return ws.send(1); }',
            'function helper() { const x = new XMLHttpRequest(); x.open("GET", "/", false); x.send(); return 1; }',
            'function outer(helper) { return helper(); }',
            'const r = helper();',
            'const x = new XMLHttpRequest();',
            'if (true) { const x = { send() { return 2; } }; x.send(); }',
            'x.open("GET", "/x", false); x.send();'
        ].join('\n');
        const transformed = transform(sample);
        assert.ok(transformed.includes('await x.send();'), `AUDIT-A2: ${tree} - XHR send is awaited`);
        assert.ok(transformed.includes('ws.send(1)') && !transformed.includes('await ws.send'),
            `AUDIT-A2: ${tree} - non-XHR send is left synchronous`);
        assert.ok(/function outer\(helper\) \{\s*return helper\(\);/.test(transformed) && !/outer\(helper\)[^]*?await helper\(\)/.test(transformed.slice(transformed.indexOf('function outer'), transformed.indexOf('const r'))),
            `AUDIT-A2: ${tree} - local parameter shadowing is not awaited`);
        assert.ok(transformed.includes('async function helper') && transformed.includes('(await helper())'),
            `AUDIT-A2: ${tree} - transformed helper call is awaited`);
        assert.ok(/if \(true\) \{ const x = \{ send\(\) \{ return 2; \} \}; x\.send\(\); \}/.test(transformed),
            `AUDIT-A2: ${tree} - block shadowed non-XHR send is untouched`);
        new Function('$', `return async function(){ ${transformed} }`);

        // F2: row keyed rendering replaces full-table innerHTML rewrites.
        assert.ok(/const mdRenderedRows = new Map\(\)/.test(progress)
            && /if \(!entry \|\| entry\.sig !== sig\)/.test(progress)
            && /progressBody\.insertBefore\(entry\.row, at \|\| null\)/.test(progress)
            && !/progressBody\.innerHTML = items\.map/.test(progress),
            `AUDIT-F2: ${tree} - progress table updates rows by key`);
    }
    console.log('md-unit-smoke: audit 2026-12-21 remediation contracts hold (both trees)');
}

// --- F-20: Video.js Player errors must not loop the error handler ----------
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const contentSrc = readNorm(tree, 'content/content.js');
    const start = contentSrc.indexOf('content_onerror: function (e) {');
    assert.ok(start >= 0, `F-20: ${tree} - content_onerror not found`);
    const block = contentSrc.slice(start, contentSrc.indexOf('\n        content_onload:', start));
    const code = block.replace(/\/\/[^\r\n]*/g, '');
    assert.ok(/if \(this !== PVI\.PLAYER\) this\.removeAttribute\("src"\)/.test(code),
        `F-20: ${tree} - DOM errors still clear src; the Video.js Player does not`);
    assert.ok(!/PLAYER\.src\(\s*["']{2}\s*\)/.test(code),
        `F-20: ${tree} - content_onerror must not call PLAYER.src("") (Video.js error loop)`);
}
console.log('md-unit-smoke: F-20 Video.js error handler does not loop (both trees)');

// --- cursor action hints (upstream 12.14) ----------------------------------
for (const tree of ['src-mv3-overlay', 'src-mv3-overlay-firefox']) {
    const defs = JSON.parse(readNorm(tree, 'data/defaults.json'));
    assert.strictEqual(defs.hz.cursorHints, true,
        `CURSOR-HINTS: ${tree} - hz.cursorHints defaults to true`);
    const options = readNorm(tree, 'options/options.html');
    assert.ok(/<input[^>]*id="hz_cursorHints"[^>]*name="hz_cursorHints"[^>]*type="checkbox"/.test(options),
        `CURSOR-HINTS: ${tree} - Options must expose the hz_cursorHints checkbox`);
    const contentSrc = readNorm(tree, 'content/content.js');
    assert.ok(/PVI\.CUR = doc\.createElement\("div"\)/.test(contentSrc)
        && /PVI\.CUR\.id = "imagus-cursor"/.test(contentSrc)
        && /docEl\.appendChild\(PVI\.CUR\)/.test(contentSrc),
        `CURSOR-HINTS: ${tree} - the cursor hint element must be created in the shadow root`);
    assert.ok(/setCursorHint: function \(e, target, state\)/.test(contentSrc)
        && /PVI\.setCursorHint\(e, target\)/.test(contentSrc)
        && /PVI\.setCursorHint\(e, null, "hover"\)/.test(contentSrc)
        && /cursorHintsOnHovered \|\| cfg\?\.hz\?\.cursorHints/.test(contentSrc)
        && /if \(!cfg\?\.hz\?\.cursorHintsOnHovered\) return;/.test(contentSrc)
        && /if \(!cfg\?\.hz\?\.cursorHints\) return;/.test(contentSrc)
        && /PVI\.CUR\.style\.setProperty\("--imagus-hover-duration"/.test(contentSrc),
        `CURSOR-HINTS: ${tree} - full-zoom, hover and option-gated hints must be wired`);
    assert.ok(/if \(PVI\.TRG\?\.IMGS_SVG\) \{/.test(contentSrc),
        `CURSOR-HINTS: ${tree} - show() must guard a missing target before reading IMGS_SVG`);
    const css = readNorm(tree, 'content/styles.css');
    assert.ok(/#imagus-cursor\s*\{/.test(css)
        && /#imagus-cursor\.show/.test(css)
        && /#imagus-popup\.dragging ~ #imagus-cursor/.test(css)
        && /100% \{ rotate: -360deg; \}/.test(css)
        && /text-transform: capitalize;/.test(css),
        `CURSOR-HINTS: ${tree} - cursor hint styles must be present`);
    const en = JSON.parse(readNorm(tree, '_locales/en/messages.json'));
    assert.ok(en.HZ_CURSORHINTS && en.HZ_CURSORHINTS.message,
        `CURSOR-HINTS: ${tree} - the HZ_CURSORHINTS message must exist`);
}
console.log('md-unit-smoke: cursor action hints wired (both trees)');

// ===========================================================================
// 2026-12-26 - issue #27: save the whole active album directly (no Gallery
// Mode). Executes the shared core extracted from _mdGalleryInstall with stubs
// and locks the keybindings/toolbar wiring.
// ===========================================================================
{
    const trees = ['src-mv3-overlay', 'src-mv3-overlay-firefox'];
    const makeSaveHarness = (tree, options = {}) => {
        const content = readNorm(tree, 'content/content.js');
        const start = content.indexOf('        var _mdSaveAlbumItems = function (albumList, targets, mdByCell, opts) {');
        const end = content.indexOf('        var doSave = function (all) {', start);
        assert.ok(start > 0 && end > start, `ALBUM-SAVE: ${tree} - shared core not found`);
        const seg = content.slice(start, end);
        const sent = [];
        const shown = [];
        const PVI = {
            state: 4,
            LDR_msg: null,
            TRG: { IMGS_album: 'alb' },
            stack: {},
            downloadAllActive: false,
            galleryState: 0,
            GLR: null,
            showMsg: m => shown.push(m),
            _mdLogEvent: () => {},
        };
        const Port = { send: m => { sent.push(m); }, snapshot: () => ({ sent: 1, failed: 0, lastError: '' }) };
        const cfg = { app: { name: 'test' } };
        const resolveCandidates = options.resolveCandidates || (async () => ['https://cdn.test/resolved.jpg', '']);
        const factory = new Function('PVI', 'Port', 'cfg', 'window', '_mdResolveCandidates', 'albumState', `
let saving = false;
let albumRef = albumState.albumRef;
const _mdResolveCache = new Map();
let _mdChain = Promise.resolve();
const _mdSerialized = function (fn) {
    const run = _mdChain.then(fn, fn);
    _mdChain = run.catch(function () {});
    return run;
};
const _mdIsDirectMedia = function (u) {
    if (typeof u !== 'string') return true;
    if (u.slice(0, 5) === 'data:' || u.slice(0, 5) === 'blob:') return true;
    return /\.(?:jpe?g|png|gif|webp|bmp|avif|jfif|svg)(?:[?#]|$)/i.test(u)
        || /\.(?:mp4|webm|m4v|mov|ogv|mkv|mp3|wav|flac|ogg|m4a)(?:[?#]|$)/i.test(u);
};
const _mdFlattenCandidates = function (into, val) {
    if (Array.isArray(val)) {
        if (Array.isArray(val[0])) val = val[0];
        for (let i = 0; i < val.length; i++) _mdFlattenCandidates(into, val[i]);
        return;
    }
    if (typeof val === 'string' && val && into.indexOf(val) === -1) into.push(val);
};
const _normalizeUrlKey = function (u) { return String(u).toLowerCase(); };
const _resolveUrl = function (u) { try { return new URL(u, 'https://page.test/').href; } catch (e) { return u; } };
const mdTopDomain = function () { return 'example.test'; };
const CHUNK = 25;
const _ = function (s) { return s; };
${cutVarFn(content, '_mdPickVariant')}
${seg}
return { PVI, saveAlbum: PVI.saveAlbum, core: _mdSaveAlbumItems, isSaving: () => saving, setAlbumRef: v => { albumRef = v; } };
`);
        const api = factory(PVI, Port, cfg, { location: { href: 'https://page.test/p' } }, resolveCandidates, { albumRef: options.albumRef || null });
        return { api, PVI, Port, sent, shown };
    };
    const flush = () => new Promise(resolve => setTimeout(resolve, 40));

    for (const tree of trees) {
        const content = readNorm(tree, 'content/content.js');
        assert.ok(content.includes('PVI.saveAlbum = function ()'), `ALBUM-SAVE: ${tree} - PVI.saveAlbum missing`);
        assert.ok(content.includes('else if (d.cmd === "prefsChanged")'), `ALBUM-SAVE: ${tree} - prefsChanged handler missing`);
        assert.ok(/"save\.saveAlbum": function \(e\) \{\s*if \(!PVI\.saveAlbum\) return false;\s*return PVI\.saveAlbum\(\) === false \? false : undefined;\s*\}/.test(content),
            `ALBUM-SAVE: ${tree} - save.saveAlbum action handler`);

        // Direct save: dedup, best rendition + fallback candidates, direct/page-link handling, empty item[0] skipped.
        const list = [
            1,
            ['https://cdn.test/a.jpg', 'a'],
            [['#https://cdn.test/hd.jpg', 'https://cdn.test/sd.jpg'], 'b'],
            ['https://site.test/page', 'c'],
            [['https://cdn.test/x.jpg', 'https://cdn.test/y.jpg'], 'd'],
            ['', 'iframe-marker'],
        ];
        const h = makeSaveHarness(tree);
        h.PVI.stack.alb = list;
        assert.strictEqual(h.api.saveAlbum(), true, `ALBUM-SAVE: ${tree} - saveAlbum starts with an active album`);
        assert.strictEqual(h.api.isSaving(), true, `ALBUM-SAVE: ${tree} - saving lock held during chunk/resolve`);
        assert.deepStrictEqual(h.shown, ['ALBUM_SAVE_START'], `ALBUM-SAVE: ${tree} - start toast`);
        await flush();
        assert.strictEqual(h.api.isSaving(), false, `ALBUM-SAVE: ${tree} - saving lock released after status`);
        const downloads = h.sent.filter(m => m.cmd === 'downloadMass');
        assert.deepStrictEqual(downloads.map(m => m.url).sort(), [
            'https://cdn.test/a.jpg', 'https://cdn.test/hd.jpg', 'https://cdn.test/resolved.jpg', 'https://cdn.test/x.jpg',
        ].sort(), `ALBUM-SAVE: ${tree} - picks best rendition, resolves page links, skips empty item[0]`);
        const hdDownload = downloads.find(m => m.url === 'https://cdn.test/hd.jpg');
        assert.strictEqual(hdDownload && hdDownload.isHd, true, `ALBUM-SAVE: ${tree} - # HD rendition keeps isHd`);
        assert.deepStrictEqual(hdDownload && hdDownload.candidates,
            [{ url: 'https://cdn.test/sd.jpg', isHd: false }], `ALBUM-SAVE: ${tree} - other rendition travels as fallback candidate`);
        const xDownload = downloads.find(m => m.url === 'https://cdn.test/x.jpg');
        assert.deepStrictEqual(xDownload && xDownload.candidates,
            [{ url: 'https://cdn.test/y.jpg', isHd: false }], `ALBUM-SAVE: ${tree} - non-# pair keeps its fallback candidate`);
        assert.ok(content.match(/_mdPickVariant\(cands, true\)/g)?.length >= 3
            && !/cands\[[^\]]+\]\[0\] !== '#'/.test(content),
            `ALBUM-SAVE: ${tree} - every album candidate pick (direct/lazy/gallery) uses _mdPickVariant`);
        assert.ok(downloads.every(m => m.elementInfo && m.elementInfo.tag === 'album'), `ALBUM-SAVE: ${tree} - elementInfo.tag album`);
        assert.ok(downloads.every(m => m.pageDomain === 'example.test' && m.fileDomain === 'example.test'), `ALBUM-SAVE: ${tree} - domains filled`);
        const open = h.sent.find(m => m.cmd === 'openDownloadProgress');
        assert.ok(open, `ALBUM-SAVE: ${tree} - progress session opened for standalone save`);
        const done = h.sent.find(m => m.cmd === 'updateStatus' && m.done === true);
        assert.ok(done && done.status === 'Album save: 4 item(s) queued.', `ALBUM-SAVE: ${tree} - status Album save: N queued`);

        // Reversed variant order still takes the # HD rendition, not the first element.
        const hr = makeSaveHarness(tree);
        hr.PVI.stack.alb = [1, [['https://cdn.test/sd2.jpg', '#https://cdn.test/hd2.jpg'], 'rev']];
        assert.strictEqual(hr.api.saveAlbum(), true, `ALBUM-SAVE: ${tree} - reversed pair save starts`);
        await flush();
        const rd = hr.sent.filter(m => m.cmd === 'downloadMass');
        assert.deepStrictEqual(rd.map(m => m.url), ['https://cdn.test/hd2.jpg'],
            `ALBUM-SAVE: ${tree} - reversed pair picks the # rendition`);
        assert.strictEqual(rd[0] && rd[0].isHd, true, `ALBUM-SAVE: ${tree} - reversed pair marks isHd`);
        assert.deepStrictEqual(rd[0] && rd[0].candidates,
            [{ url: 'https://cdn.test/sd2.jpg', isHd: false }], `ALBUM-SAVE: ${tree} - reversed pair fallback candidate`);

        // A lazy page-link resolved to a variant pair also takes the best rendition + fallback.
        const hp = makeSaveHarness(tree, {
            resolveCandidates: async () => ['https://cdn.test/page-sd.jpg', '#https://cdn.test/page-hd.jpg'],
        });
        hp.PVI.stack.alb = [1, ['https://site.test/gallery-page', 'p']];
        assert.strictEqual(hp.api.saveAlbum(), true, `ALBUM-SAVE: ${tree} - page-link save starts`);
        await flush();
        const pd = hp.sent.filter(m => m.cmd === 'downloadMass');
        assert.deepStrictEqual(pd.map(m => m.url), ['https://cdn.test/page-hd.jpg'],
            `ALBUM-SAVE: ${tree} - resolved page link picks the # rendition`);
        assert.strictEqual(pd[0] && pd[0].isHd, true, `ALBUM-SAVE: ${tree} - resolved page link marks isHd`);
        assert.deepStrictEqual(pd[0] && pd[0].candidates,
            [{ url: 'https://cdn.test/page-sd.jpg', isHd: false }], `ALBUM-SAVE: ${tree} - resolved page link fallback candidate`);

        // No active popup / album / too-short stack / no valid targets -> false, no toast.
        for (const mut of [
            x => { x.PVI.state = 2; x.PVI.LDR_msg = null; },
            x => { x.PVI.TRG = {}; },
            x => { x.PVI.stack.alb = [1]; },
            x => { x.PVI.stack.alb = [1, ['', 'empty']]; },
        ]) {
            const hf = makeSaveHarness(tree);
            hf.PVI.stack.alb = list;
            mut(hf);
            assert.strictEqual(hf.api.saveAlbum(), false, `ALBUM-SAVE: ${tree} - invalid album returns false`);
            assert.strictEqual(hf.shown.length, 0, `ALBUM-SAVE: ${tree} - no toast when nothing starts`);
        }

        // Shared lock: a second call while a page-link resolve is pending does nothing.
        let release;
        const gate = new Promise(resolve => { release = () => resolve(['https://cdn.test/slow.jpg', '']); });
        const hl = makeSaveHarness(tree, { resolveCandidates: () => gate });
        hl.PVI.stack.alb = [1, ['https://site.test/slow', '']];
        assert.strictEqual(hl.api.saveAlbum(), true, `ALBUM-SAVE: ${tree} - first save starts`);
        assert.strictEqual(hl.api.saveAlbum(), false, `ALBUM-SAVE: ${tree} - saving lock refuses re-entry`);
        assert.strictEqual(hl.shown.length, 1, `ALBUM-SAVE: ${tree} - refused re-entry shows no second toast`);
        release();
        await flush();
        assert.strictEqual(hl.sent.filter(m => m.cmd === 'downloadMass').length, 1, `ALBUM-SAVE: ${tree} - single download after resolve`);

        // YouTube MSE items (caption marker or _ytm) are reported skipped, not downloaded.
        const mseList = [
            1,
            ['https://cdn.test/video.mp4', '<imagus-extension type="videojs-ytmse" data="e30="></imagus-extension>'],
        ];
        const mseList2 = [1, ['https://cdn.test/video2.mp4', 'caption']];
        mseList2[1]._ytm = { kind: 'youtube-mse-v1' };
        for (const l of [mseList, mseList2]) {
            const hm = makeSaveHarness(tree);
            hm.PVI.stack.alb = l;
            assert.strictEqual(hm.api.saveAlbum(), true, `ALBUM-SAVE: ${tree} - MSE-only album starts to report the skip`);
            await flush();
            assert.strictEqual(hm.sent.filter(m => m.cmd === 'downloadMass').length, 0, `ALBUM-SAVE: ${tree} - MSE item is not downloaded`);
            const skip = hm.sent.filter(m => m.cmd === 'reportSkippedItem');
            assert.strictEqual(skip.length, 1, `ALBUM-SAVE: ${tree} - MSE item reported once`);
            assert.strictEqual(skip[0].reason, 'YouTube: use Save (720p+ with sound)', `ALBUM-SAVE: ${tree} - MSE skip reason`);
            assert.strictEqual(hm.api.isSaving(), false, `ALBUM-SAVE: ${tree} - MSE-only save releases the lock`);
        }

        // Proven grid cell URL wins only when the Gallery grid is open for this same album.
        const gridList = [1, ['https://cdn.test/orig.jpg', 'x']];
        const hg = makeSaveHarness(tree, { albumRef: gridList });
        hg.PVI.stack.alb = gridList;
        hg.PVI.galleryState = 2;
        hg.PVI.GLR = {};
        hg.api.core(gridList, [1], { 1: 'https://proven.test/proven.jpg' }, { tag: 'gallery', statusPrefix: 'Gallery save', gridOpen: true });
        await flush();
        assert.deepStrictEqual(hg.sent.filter(m => m.cmd === 'downloadMass').map(m => m.url), ['https://proven.test/proven.jpg'],
            `ALBUM-SAVE: ${tree} - proven grid URL used when grid is open for the same album`);
        const hg2 = makeSaveHarness(tree, { albumRef: [1] });
        hg2.PVI.stack.alb = gridList;
        hg2.PVI.galleryState = 2;
        hg2.PVI.GLR = {};
        hg2.api.core(gridList, [1], { 1: 'https://proven.test/proven.jpg' }, { tag: 'gallery', statusPrefix: 'Gallery save', gridOpen: true });
        await flush();
        assert.deepStrictEqual(hg2.sent.filter(m => m.cmd === 'downloadMass').map(m => m.url), ['https://cdn.test/orig.jpg'],
            `ALBUM-SAVE: ${tree} - proven grid URL ignored for a different albumRef`);
    }
    console.log('md-unit-smoke: direct album save core, lock and skip contracts hold (both trees)');
}
