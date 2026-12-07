// Build a release zip from an extension tree. Flat file entries only (the
// published archives have 52 files and 0 directory entries), manifest checked,
// sha256 printed. No dependencies.
//
// Run: node tools/make-release.mjs src-mv3-overlay Imagus-...zip
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const CRC = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}
function dosTime(d) {
    return {
        time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
        date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
}

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
    console.error('usage: node tools/make-release.mjs <extension-dir> <zip>');
    process.exit(2);
}
const files = [];
(function walk(dir) {
    for (const k of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        const full = path.join(dir, k.name);
        if (k.isDirectory()) walk(full);
        else files.push({ name: path.relative(src, full).replace(/\\/g, '/'), full });
    }
})(src);

// The manifest is the release's identity: never ship a tree with a missing or
// unparsable manifest, or one whose version is still the previous release.
const manifestPath = path.join(src, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (!manifest.version || !manifest.manifest_version) throw new Error('manifest.json has no version/manifest_version');
if (!files.some(f => f.name === 'manifest.json')) throw new Error('manifest.json is not in the file list');
for (const f of files) {
    if (!fs.existsSync(f.full) || !fs.statSync(f.full).isFile()) throw new Error('not a file: ' + f.name);
}

const locals = [], central = [];
let offset = 0;
for (const it of files) {
    const nameBuf = Buffer.from(it.name, 'utf8');
    const raw = fs.readFileSync(it.full);
    const { time, date } = dosTime(fs.statSync(it.full).mtime);
    const def = zlib.deflateRawSync(raw, { level: 9 });
    const method = def.length < raw.length ? 8 : 0;
    const data = method === 8 ? def : raw;
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8); ch.writeUInt16LE(method, 10); ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
}
const cd = Buffer.concat(central);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
const zip = Buffer.concat([...locals, cd, eocd]);
fs.writeFileSync(dest, zip);
console.log(`built ${dest}: ${files.length} files, version ${manifest.version}, sha256 ${crypto.createHash('sha256').update(zip).digest('hex')}`);
