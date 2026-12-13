// Smoke test: builds a tiny DXF in memory, parses it with LibreDWG (WebAssembly) and runs the plan extraction.
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadPlan } from '../src/dwgLoader.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasmDir = resolve(root, 'node_modules/@mlightcad/libredwg-web/wasm');

const pairs = [];
const g = (code, value) => pairs.push(`${code}\n${value}`);
const line = (layer, x1, y1, x2, y2) => {
  g(0, 'LINE'); g(8, layer); g(10, x1); g(20, y1); g(30, 0); g(11, x2); g(21, y2); g(31, 0);
};

g(0, 'SECTION'); g(2, 'HEADER');
g(9, '$ACADVER'); g(1, 'AC1015');
g(9, '$INSUNITS'); g(70, 6);
g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'TABLES');
g(0, 'TABLE'); g(2, 'LAYER'); g(70, 3);
for (const name of ['A-WALL', 'A-GLAZ', 'A-DOOR']) {
  g(0, 'LAYER'); g(2, name); g(70, 0); g(62, 7); g(6, 'CONTINUOUS');
}
g(0, 'ENDTAB');
g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'ENTITIES');
line('A-WALL', 0, 0, 10, 0);
line('A-WALL', 10, 0, 10, 6);
line('A-WALL', 10, 6, 0, 6);
line('A-WALL', 0, 6, 0, 0);
line('A-GLAZ', 2, 0, 4, 0);
line('A-DOOR', 5, 6, 6, 6);
// closed LWPOLYLINE with a bulge
g(0, 'LWPOLYLINE'); g(8, 'A-WALL'); g(90, 3); g(70, 1);
g(10, 1); g(20, 1); g(10, 2); g(20, 1); g(42, 0.5); g(10, 2); g(20, 2);
g(0, 'ENDSEC');
g(0, 'EOF');

const dxf = new TextEncoder().encode(pairs.join('\n') + '\n');
const plan = await loadPlan(dxf, 'test.dxf', wasmDir);

console.log('segments:', plan.segments.length, '| outlines:', plan.outlines.length, '| inserts:', plan.inserts.length);
console.log('scale to metres:', plan.scale, '| guessed:', plan.unitsGuessed);
console.log('bbox:', JSON.stringify(plan.bbox));
console.log('layers:', plan.layers.map((l) => `${l.name}:${l.role}(${l.segs})`).join(', '));
const ok = plan.segments.length >= 6 && plan.layers.some((l) => l.role === 'wall') && plan.layers.some((l) => l.role === 'window');
console.log(ok ? 'OK' : 'FAIL');
process.exit(ok ? 0 : 1);
