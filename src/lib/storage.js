// Storage chain: window.storage (Claude.ai host) → IndexedDB → localStorage → memory.
// Same async interface so the rest of the app never knows which backend won.
//
// IndexedDB is the default in a normal browser: localStorage stops at ~5 MB,
// which a few big playlists with timed transcripts fill up. Values written by
// older versions to localStorage are read once and moved over.
const _memStore = {};

function idbBackend() {
  const dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open('playlist-scope', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const run = (mode, fn) => dbp.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const r = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(r?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
  return {
    name: 'IndexedDB',
    async get(k) {
      const v = await run('readonly', s => s.get(k));
      if (v !== undefined) return v;
      const legacy = window.localStorage?.getItem(k);
      if (legacy != null) {
        await run('readwrite', s => s.put(legacy, k));
        try { window.localStorage.removeItem(k); } catch {}
        return legacy;
      }
      return null;
    },
    async set(k, v) { await run('readwrite', s => s.put(v, k)); },
    async del(k) {
      await run('readwrite', s => s.delete(k));
      try { window.localStorage?.removeItem(k); } catch {}
    },
  };
}

const _backend = (() => {
  if (typeof window !== 'undefined' && window.storage && typeof window.storage.set === 'function') {
    return {
      name: 'window.storage',
      async get(k) { const r = await window.storage.get(k); return r ? r.value : null; },
      async set(k, v) { await window.storage.set(k, v); },
      async del(k) { await window.storage.delete(k); },
    };
  }
  if (typeof window !== 'undefined' && window.indexedDB) {
    try { return idbBackend(); } catch { /* fall through */ }
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return {
      name: 'localStorage',
      async get(k) { return window.localStorage.getItem(k); },
      async set(k, v) { window.localStorage.setItem(k, v); },
      async del(k) { window.localStorage.removeItem(k); },
    };
  }
  return {
    name: 'memory',
    async get(k) { return _memStore[k] ?? null; },
    async set(k, v) { _memStore[k] = v; },
    async del(k) { delete _memStore[k]; },
  };
})();

export const Storage = {
  backend: _backend.name,
  async get(key) {
    try { const r = await _backend.get(key); return r ? JSON.parse(r) : null; }
    catch (e) { console.warn('Storage.get', key, e); return null; }
  },
  async set(key, value) {
    try { await _backend.set(key, JSON.stringify(value)); return true; }
    catch (e) { console.error('Storage.set', key, e); return false; }
  },
  async setRaw(key, raw) {
    try { await _backend.set(key, raw); return true; }
    catch (e) { console.error('Storage.setRaw', key, e); return false; }
  },
  async getRaw(key) {
    try { return await _backend.get(key); } catch { return null; }
  },
  async delete(key) {
    try { await _backend.del(key); return true; } catch { return false; }
  },
};
