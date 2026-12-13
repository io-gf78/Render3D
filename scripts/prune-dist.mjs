// The bundler also emits a copy of the wasm into dist/assets; the app loads the one in dist/wasm, so drop the duplicate.
import { readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
const dir = resolve('dist/assets');
for (const f of readdirSync(dir)) if (/^libredwg-web-.*\.wasm$/.test(f)) { rmSync(resolve(dir, f)); console.log('removed duplicate', f); }
