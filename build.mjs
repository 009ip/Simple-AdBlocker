/*
 * build.mjs — packages the extension for Chrome and Firefox into dist/.
 *
 *   node build.mjs
 *
 * No dependencies. Chrome gets manifest.json, Firefox gets manifest.firefox.json
 * renamed to manifest.json (Firefox MV3 needs background.scripts, not a
 * service_worker).
 */
import { cp, mkdir, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');

const SHARED = [
    'background.js',
    'license.js',
    'content.js',
    'not.js',
    'popup.html',
    'popup.js',
    'icons'
];

const TARGETS = [
    { name: 'chrome', manifest: 'manifest.json' },
    { name: 'firefox', manifest: 'manifest.firefox.json' }
];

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

    console.log(`[${name}] ok -> dist/${name} (${refs.size} manifest refs verified)`);
}

await mkdir(dist, { recursive: true });
for (const target of TARGETS) await build(target);

const entries = await readdir(dist);
console.log(`\nBuilt: ${entries.join(', ')}`);
console.log('Chrome : chrome://extensions -> Developer mode -> Load unpacked -> dist/chrome');
console.log('Firefox: about:debugging -> This Firefox -> Load Temporary Add-on -> dist/firefox/manifest.json');
