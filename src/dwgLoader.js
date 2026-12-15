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
  const head = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(6, buffer.byteLength)));
  const info = isDxf ? { version: 'DXF' } : dwgVersion(head);
  if (!isDxf && !/^AC10\d\d$/.test(head)) {
    throw new Error('Questo file non sembra un DWG (intestazione non riconosciuta). Se è un DXF, rinominalo con estensione .dxf.');
  }
  let dwg;
  try { dwg = lib.dwg_read_data(buffer, isDxf ? Dwg_File_Type.DXF : Dwg_File_Type.DWG); } catch (e) { dwg = null; }
  if (dwg == null) {
    throw new Error('Impossibile leggere il file. Il formato DWG potrebbe essere troppo recente o il file danneggiato: prova a salvarlo in una versione precedente o come DXF.');
  }
  let db;
  try {
    db = lib.convert(dwg);
  } finally {
    try { lib.dwg_free(dwg); } catch { /* memory is reclaimed on reload anyway */ }
  }
  return extractPlan(db, info);
}

const VERSIONS = {
  AC1009: 'R12', AC1012: 'R13', AC1014: 'R14', AC1015: 'AutoCAD 2000', AC1018: 'AutoCAD 2004', AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013', AC1032: 'AutoCAD 2018 o successivo',
};
function dwgVersion(head) {
  const name = VERSIONS[head] ?? head;
  const old = head < 'AC1012';
  return { version: name, versionNote: old ? `Versione ${name}: molto vecchia, la lettura potrebbe essere incompleta.` : null };
}
