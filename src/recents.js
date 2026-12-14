// Recently opened projects, kept in the browser (IndexedDB). Everything is best-effort: if storage is
// blocked (private window, quota) the app just works without the history.

const DB = 'passeggiata3d', V = 1, MAX = 8;
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      try {
        const rq = indexedDB.open(DB, V);
        rq.onupgradeneeded = () => {
          const db = rq.result;
          db.createObjectStore('meta', { keyPath: 'id' });
          db.createObjectStore('files');
        };
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => reject(rq.error);
      } catch (e) { reject(e); }
    });
  }
  return dbp;
}

const wrap = (rq) => new Promise((res, rej) => { rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });

export const projectId = (name, size) => `${name}|${size}`;

export async function listProjects() {
  try {
    const db = await open();
    const all = await wrap(db.transaction('meta').objectStore('meta').getAll());
    return all.sort((a, b) => b.openedAt - a.openedAt);
  } catch { return []; }
}

export async function saveProject({ id, name, bytes, thumb, stats, roles, settings }) {
  try {
    const db = await open();
    const tx = db.transaction(['meta', 'files'], 'readwrite');
    tx.objectStore('meta').put({ id, name, size: bytes.byteLength, thumb, stats, roles, settings, openedAt: Date.now() });
    tx.objectStore('files').put(bytes, id);
    await done(tx);
    // keep only the newest ones
    const list = await listProjects();
    const old = list.slice(MAX);
    if (old.length) {
      const tx2 = db.transaction(['meta', 'files'], 'readwrite');
      for (const o of old) { tx2.objectStore('meta').delete(o.id); tx2.objectStore('files').delete(o.id); }
      await done(tx2);
    }
    return true;
  } catch (e) { console.warn('Cronologia non salvata', e); return false; }
}

// Roles and settings changed by the user: update the record, not the file.
export async function updateProject(id, patch) {
  try {
    const db = await open();
    const tx = db.transaction('meta', 'readwrite');
    const st = tx.objectStore('meta');
    const cur = await wrap(st.get(id));
    if (cur) st.put({ ...cur, ...patch });
    await done(tx);
  } catch { /* ignore */ }
}

export async function loadProject(id) {
  try {
    const db = await open();
    const tx = db.transaction(['meta', 'files']);
    const meta = await wrap(tx.objectStore('meta').get(id));
    const bytes = await wrap(tx.objectStore('files').get(id));
    if (!meta || !bytes) return null;
    return { meta, bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) };
  } catch { return null; }
}

export async function deleteProject(id) {
  try {
    const db = await open();
    const tx = db.transaction(['meta', 'files'], 'readwrite');
    tx.objectStore('meta').delete(id); tx.objectStore('files').delete(id);
    await done(tx);
  } catch { /* ignore */ }
}

export async function clearProjects() {
  try {
    const db = await open();
    const tx = db.transaction(['meta', 'files'], 'readwrite');
    tx.objectStore('meta').clear(); tx.objectStore('files').clear();
    await done(tx);
  } catch { /* ignore */ }
}
