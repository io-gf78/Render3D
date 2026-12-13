// Usage: node scripts/inspect-dwg.mjs <file.dwg>  — prints what the app would see in a drawing.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, basename } from 'node:path';
import { loadPlan } from '../src/dwgLoader.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasmDir = resolve(root, 'node_modules/@mlightcad/libredwg-web/wasm');
const file = process.argv[2];
const t0 = Date.now();
const plan = await loadPlan(new Uint8Array(readFileSync(file)), basename(file), wasmDir);
console.log(`letto in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log('segmenti:', plan.segments.length, '| contorni chiusi:', plan.outlines.length, '| blocchi:', plan.inserts.length);
console.log('unità header (INSUNITS):', plan.sourceUnits, '| scala→metri:', plan.scale, plan.unitsGuessed ? '(stimata)' : '');
const b = plan.bbox;
console.log('ingombro (unità disegno):', (b.maxX - b.minX).toFixed(0), 'x', (b.maxY - b.minY).toFixed(0), '→ in metri:', ((b.maxX - b.minX) * plan.scale).toFixed(1), 'x', ((b.maxY - b.minY) * plan.scale).toFixed(1));
console.log('layer (ruolo, linee, chiusi, blocchi):');
for (const l of plan.layers) console.log(`  ${l.role.padEnd(7)} ${String(l.segs).padStart(7)} ${String(l.closed).padStart(5)} ${String(l.inserts).padStart(5)}  ${l.name}`);
