import { LibreDwg, Dwg_File_Type } from '@mlightcad/libredwg-web';
import { extractPlan } from './plan.js';

let libPromise = null;

// Loads the LibreDWG WebAssembly module once (the .wasm sits in <app>/wasm/).
export function getLib(wasmDir) {
  if (!libPromise) {
    libPromise = LibreDwg.create(wasmDir ?? `${import.meta.env.BASE_URL}wasm`);
  }
  return libPromise;
}

// Reads a .dwg (or .dxf) file and returns a 2D plan ready to be turned into 3D.
export async function loadPlan(bytes, fileName, wasmDir) {
  const lib = await getLib(wasmDir);
  const isDxf = /\.dxf$/i.test(fileName);
  const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const dwg = lib.dwg_read_data(buffer, isDxf ? Dwg_File_Type.DXF : Dwg_File_Type.DWG);
  if (dwg == null) {
    throw new Error('Impossibile leggere il file. Il formato DWG potrebbe essere troppo recente o il file danneggiato: prova a salvarlo in una versione precedente o come DXF.');
  }
  let db;
  try {
    db = lib.convert(dwg);
  } finally {
    try { lib.dwg_free(dwg); } catch { /* memory is reclaimed on reload anyway */ }
  }
  return extractPlan(db);
}
