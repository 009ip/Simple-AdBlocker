/*
 * build.mjs — packages the extension for Chrome and Firefox into dist/.
 *
 *   node build.mjs          # build both targets
 *   node build.mjs --zip    # build, then also emit installable .zip files
 *
 * No dependencies. Chrome gets manifest.json, Firefox gets
 * manifest.firefox.json renamed to manifest.json (Firefox MV3 needs
 * background.scripts, not a service_worker).
 *
 * The zip writer is hand-rolled on purpose: .NET Framework / PowerShell 5.1
 * write entry names with backslashes, which Firefox rejects as a corrupt
 * archive. Here every entry name is guaranteed to use forward slashes.
 */
import { cp, mkdir, rm, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const wantZip = process.argv.includes('--zip');

const SHARED = [
    'background.js',
    'content.js',
    'license.js',
    'not.js',
    'popup.html',
    'popup.js',
    'debug-shift-s.js',
    'icons'
];

const TARGETS = [
    { name: 'chrome', manifest: 'manifest.json' },
    { name: 'firefox', manifest: 'manifest.firefox.json' }
];

// --- minimal zip writer ---------------------------------------------------

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function dosStamp(d) {
    return {
        time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
        date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
}

async function collect(dir, prefix = '') {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const name = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...await collect(full, name));
        else out.push({ full, name });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function zipDir(dir, outFile) {
    const files = await collect(dir);
    const chunks = [];
    const central = [];
    let offset = 0;

    for (const file of files) {
        if (file.name.includes('\\')) {
            throw new Error(`Refusing to zip backslash path: ${file.name}`);
        }

        const data = await readFile(file.full);
        const comp = deflateRawSync(data, { level: 9 });
        const crc = crc32(data);
        const { time, date } = dosStamp((await stat(file.full)).mtime);
        const nameBuf = Buffer.from(file.name, 'utf8');

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);   // local file header
        local.writeUInt16LE(20, 4);           // version needed
        local.writeUInt16LE(0, 6);            // flags
        local.writeUInt16LE(8, 8);            // method: deflate
        local.writeUInt16LE(time, 10);
        local.writeUInt16LE(date, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);           // extra length

        chunks.push(local, nameBuf, comp);

        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);      // central directory header
        cd.writeUInt16LE(20, 4);              // version made by
        cd.writeUInt16LE(20, 6);              // version needed
        cd.writeUInt16LE(0, 8);               // flags
        cd.writeUInt16LE(8, 10);              // method: deflate
        cd.writeUInt16LE(time, 12);
        cd.writeUInt16LE(date, 14);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(data.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt16LE(0, 30);              // extra
        cd.writeUInt16LE(0, 32);              // comment
        cd.writeUInt16LE(0, 34);              // disk number
        cd.writeUInt16LE(0, 36);              // internal attrs
        cd.writeUInt32LE(0, 38);              // external attrs
        cd.writeUInt32LE(offset, 42);         // local header offset
        central.push(cd, nameBuf);

        offset += local.length + nameBuf.length + comp.length;
    }

    const centralBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);        // end of central directory
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    await writeFile(outFile, Buffer.concat([...chunks, centralBuf, eocd]));
    return files.map((f) => f.name);
}

// --- build ----------------------------------------------------------------

async function build({ name, manifest }) {
    const out = path.join(dist, name);
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });

    for (const item of SHARED) {
        const src = path.join(root, item);
        if (!existsSync(src)) {
            throw new Error(`Missing file required by the build: ${item}`);
        }
        await cp(src, path.join(out, item), { recursive: true });
    }

    const manifestJson = await readFile(path.join(root, manifest), 'utf8');
    await writeFile(path.join(out, 'manifest.json'), manifestJson, 'utf8');

    // Sanity check: every file the manifest references must exist.
    const parsed = JSON.parse(manifestJson);
    const refs = new Set();

    for (const cs of parsed.content_scripts ?? []) {
        for (const js of cs.js ?? []) refs.add(js);
        for (const css of cs.css ?? []) refs.add(css);
    }
    if (parsed.background?.service_worker) refs.add(parsed.background.service_worker);
    for (const s of parsed.background?.scripts ?? []) refs.add(s);
    if (parsed.action?.default_popup) refs.add(parsed.action.default_popup);
    for (const icon of Object.values(parsed.icons ?? {})) refs.add(icon);

    const missing = [...refs].filter((r) => !existsSync(path.join(out, r)));
    if (missing.length) {
        throw new Error(`[${name}] manifest references missing files: ${missing.join(', ')}`);
    }

    // A manifest at the wrong depth is the #1 cause of "corrupt" on install.
    if (!existsSync(path.join(out, 'manifest.json'))) {
        throw new Error(`[${name}] manifest.json is not at the archive root`);
    }

    console.log(`[${name}] ok -> dist/${name} (${refs.size} manifest refs verified)`);

    if (wantZip) {
        const zipPath = path.join(dist, `simple-adblocker-${name}.zip`);
        const entries = await zipDir(out, zipPath);
        const bytes = (await stat(zipPath)).size;
        console.log(`[${name}] zip -> dist/simple-adblocker-${name}.zip (${entries.length} entries, ${bytes.toLocaleString()} bytes)`);
    }
}

await mkdir(dist, { recursive: true });
for (const target of TARGETS) await build(target);

const entries = await readdir(dist);
console.log(`\nBuilt: ${entries.join(', ')}`);
console.log('Chrome : chrome://extensions -> Developer mode -> Load unpacked -> dist/chrome');
console.log('Firefox: about:debugging -> This Firefox -> Load Temporary Add-on -> dist/firefox/manifest.json');
