// Reading regression suite: builds a DXF with known geometry and checks the extracted plan numerically.
// Run with: npm run test:suite
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadPlan } from '../src/dwgLoader.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasmDir = resolve(root, 'node_modules/@mlightcad/libredwg-web/wasm');

const P = [];
const g = (c, v) => P.push(`${c}\n${v}`);
const line = (layer, x1, y1, x2, y2) => { g(0, 'LINE'); g(8, layer); g(10, x1); g(20, y1); g(30, 0); g(11, x2); g(21, y2); g(31, 0); };
let hc = 100;
const insert = (layer, name, x, y, o = {}) => {
  g(0, 'INSERT'); g(5, 'E' + (hc++)); if (o.owner) g(330, o.owner); g(100, 'AcDbEntity'); g(8, layer); g(100, 'AcDbBlockReference'); g(2, name); g(10, x); g(20, y); g(30, 0);
  if (o.sx != null) g(41, o.sx); if (o.sy != null) g(42, o.sy); if (o.rot != null) g(50, o.rot);
  if (o.cols) { g(70, o.cols); g(71, o.rows); g(44, o.dx); g(45, o.dy); }
};

const layers = ['T_ROT', 'T_MIR', 'T_ARR', 'T_NEST', 'T_ELL', 'T_SPL', 'T_BEZ', 'T_FRZ', 'T_OCS', 'T_SOL', 'T_CIR', 'T_ARC', 'T_BUL', '0'];
g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, 4); g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'TABLES');
g(0, 'TABLE'); g(2, 'LAYER'); g(70, layers.length);
for (const n of layers) { g(0, 'LAYER'); g(2, n); g(70, n === 'T_FRZ' ? 1 : 0); g(62, 7); g(6, 'CONTINUOUS'); }
g(0, 'ENDTAB');
g(0, 'TABLE'); g(2, 'BLOCK_RECORD'); g(5, '1'); g(100, 'AcDbSymbolTable'); g(70, 3);
for (const [n, h] of [['*Model_Space', '1F'], ['B1', 'A1'], ['B2', 'A2']]) { g(0, 'BLOCK_RECORD'); g(5, h); g(100, 'AcDbSymbolTableRecord'); g(100, 'AcDbBlockTableRecord'); g(2, n); }
g(0, 'ENDTAB'); g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'BLOCKS');
g(0, 'BLOCK'); g(5, 'B01'); g(330, 'A1'); g(100, 'AcDbEntity'); g(8, '0'); g(100, 'AcDbBlockBegin'); g(2, 'B1'); g(70, 0); g(10, 1); g(20, 1); g(30, 0); g(3, 'B1');
g(0, 'LINE'); g(5, 'L1'); g(330, 'A1'); g(100, 'AcDbEntity'); g(8, '0'); g(100, 'AcDbLine'); g(10, 1); g(20, 1); g(30, 0); g(11, 3); g(21, 1); g(31, 0);
g(0, 'ENDBLK'); g(8, '0');
g(0, 'BLOCK'); g(5, 'B02'); g(330, 'A2'); g(100, 'AcDbEntity'); g(8, '0'); g(100, 'AcDbBlockBegin'); g(2, 'B2'); g(70, 0); g(10, 0); g(20, 0); g(30, 0); g(3, 'B2');
insert('0', 'B1', 10, 0, { rot: 90, owner: 'A2' });
g(0, 'ENDBLK'); g(8, '0');
g(0, 'ENDSEC');
g(0, 'SECTION'); g(2, 'ENTITIES');
insert('T_ROT', 'B1', 10, 10, { sx: 2, sy: 1, rot: 90 });
insert('T_MIR', 'B1', 20, 0, { sx: -1 });
insert('T_ARR', 'B1', 0, 50, { cols: 3, rows: 2, dx: 5, dy: 4 });
insert('T_NEST', 'B2', 100, 100, {});
// ellipse centre (30,30) major axis (4,0) ratio 0.5
g(0, 'ELLIPSE'); g(8, 'T_ELL'); g(10, 30); g(20, 30); g(30, 0); g(11, 4); g(21, 0); g(31, 0); g(40, 0.5); g(41, 0); g(42, 6.283185307179586);
// spline through fit points (cubic, fit only)
g(0, 'SPLINE'); g(8, 'T_SPL'); g(210, 0); g(220, 0); g(230, 1); g(70, 1064); g(71, 3); g(72, 0); g(73, 0); g(74, 3);
for (const [x, y] of [[0, 70], [5, 75], [10, 70]]) { g(11, x); g(21, y); g(31, 0); }
// quadratic bezier as NURBS: (0,80) (5,90) (10,80)
g(0, 'SPLINE'); g(8, 'T_BEZ'); g(210, 0); g(220, 0); g(230, 1); g(70, 8); g(71, 2); g(72, 6); g(73, 3); g(74, 0);
for (const k of [0, 0, 0, 1, 1, 1]) g(40, k);
for (const [x, y] of [[0, 80], [5, 90], [10, 80]]) { g(10, x); g(20, y); g(30, 0); }
line('T_FRZ', 0, 0, 100, 100);
// polyline in a mirrored coordinate system (extrusion -Z)
g(0, 'LWPOLYLINE'); g(8, 'T_OCS'); g(90, 2); g(70, 0); g(10, 1); g(20, 1); g(10, 3); g(20, 1); g(210, 0); g(220, 0); g(230, -1);
// SOLID (bow tie order)
g(0, 'SOLID'); g(8, 'T_SOL'); g(10, 0); g(20, 100); g(30, 0); g(11, 2); g(21, 100); g(31, 0); g(12, 0); g(22, 102); g(32, 0); g(13, 2); g(23, 102); g(33, 0);
g(0, 'CIRCLE'); g(8, 'T_CIR'); g(10, 50); g(20, 50); g(30, 0); g(40, 2);
g(0, 'ARC'); g(8, 'T_ARC'); g(10, 60); g(20, 60); g(30, 0); g(40, 3); g(50, 0); g(51, 90);
// bulge: half circle from (0,120) to (4,120), bulge 1 -> bulges below (CCW) to y = 118
g(0, 'LWPOLYLINE'); g(8, 'T_BUL'); g(90, 2); g(70, 0); g(10, 0); g(20, 120); g(42, 1); g(10, 4); g(20, 120);
g(0, 'ENDSEC'); g(0, 'EOF');

const plan = await loadPlan(new TextEncoder().encode(P.join('\n') + '\n'), 'suite.dxf', wasmDir);
const by = (layer) => plan.segments.filter((s) => s.layer === layer);
const box = (segs) => {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const s of segs) for (const [x, y] of [[s.x1, s.y1], [s.x2, s.y2]]) { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); }
  return b;
};
let fail = 0;
const near = (a, b, t = 0.02) => Math.abs(a - b) <= t;
const check = (name, ok, extra = '') => { if (!ok) fail++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${ok ? '' : extra}`); };
const expectBox = (name, layer, e, t) => {
  const b = box(by(layer));
  const ok = by(layer).length > 0 && near(b.x0, e[0], t) && near(b.y0, e[1], t) && near(b.x1, e[2], t) && near(b.y1, e[3], t);
  check(name, ok, JSON.stringify(b));
};

expectBox('INSERT ruotato 90° con scala 2×1 e punto base', 'T_ROT', [10, 10, 10, 14]);
expectBox('INSERT specchiato (scala X negativa)', 'T_MIR', [18, 0, 20, 0]);
{ const s = by('T_ARR'); const b = box(s); check('MINSERT 3×2 (6 copie)', s.length === 6 && near(b.x1, 12) && near(b.y1, 54) && near(b.x0, 0) && near(b.y0, 50), `${s.length} ${JSON.stringify(b)}`); }
expectBox('ELLIPSE completa', 'T_ELL', [26, 28, 34, 32], 0.05);
expectBox('SPLINE da punti di adattamento', 'T_SPL', [0, 70, 10, 75], 0.4);
{ const b = box(by('T_BEZ')); check('SPLINE NURBS (Bézier quadratica)', by('T_BEZ').length > 4 && near(b.y0, 80, 0.05) && near(b.y1, 85, 0.1) && near(b.x0, 0, 0.05) && near(b.x1, 10, 0.05), JSON.stringify(b)); }
check('Layer congelato non letto', by('T_FRZ').length === 0, `${by('T_FRZ').length}`);
expectBox('Polilinea con estrusione -Z (specchio X)', 'T_OCS', [-3, 1, -1, 1]);
expectBox('SOLID', 'T_SOL', [0, 100, 2, 102]);
expectBox('CIRCLE', 'T_CIR', [48, 48, 52, 52], 0.05);
expectBox('ARC 0–90°', 'T_ARC', [60, 60, 63, 63], 0.05);
expectBox('Polilinea con bulge (semicerchio)', 'T_BUL', [0, 118, 4, 120], 0.05);
check('Unità: INSUNITS=4 (mm) → scala 0.001', plan.scale === 0.001 && !plan.unitsGuessed, `${plan.scale}`);
check('Rapporto di lettura presente', Array.isArray(plan.report?.warnings) && plan.report.entities > 10, JSON.stringify(plan.report?.counts));

console.log(fail ? `\n${fail} controlli falliti` : '\nTutti i controlli superati');
process.exit(fail ? 1 : 0);
