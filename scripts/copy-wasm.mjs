// Copies the LibreDWG WebAssembly binary into public/wasm so the app can load it at runtime.
import { mkdirSync, copyFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm');
const dstDir = resolve(root, 'public/wasm');
mkdirSync(dstDir, { recursive: true });
copyFileSync(src, resolve(dstDir, 'libredwg-web.wasm'));
console.log('wasm copied to public/wasm');
