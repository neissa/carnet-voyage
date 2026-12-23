'use strict';
// Runs before app.js. Trip files live in IndexedDB, which has far more room than localStorage (about 5 MB, kept for
// the notes and ticks). This reads every trip into memory, so app.js starts with them at hand, then loads app.js.
(async () => {
  const VOYAGE = 'carnet-voyage:';
  const fini = tx => new Promise((ok, ko) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => ko(tx.error); });
  const demande = r => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  try {
    const db = await Promise.race([
      new Promise((ok, ko) => {
        const r = indexedDB.open('carnet', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('voyages');
        r.onsuccess = () => ok(r.result); r.onerror = r.onblocked = () => ko(r.error);
      }),
      // shortcut: a database that does not answer in 4 s is given up for this visit (app.js then works from localStorage alone, without the trips stored here); retry if this ever shows on a real phone
      new Promise((_, ko) => setTimeout(ko, 4000, new Error('IndexedDB muet'))),
    ]);
    // Trips written by an earlier version (localStorage) are copied here; app.js removes the originals once it runs,
    // so an older app.js still in the offline cache keeps finding them.
    const anciens = Object.keys(localStorage).filter(k => k.startsWith(VOYAGE));
    if (anciens.length) {
      const tx = db.transaction('voyages', 'readwrite');
      anciens.forEach(k => tx.objectStore('voyages').put(localStorage.getItem(k), k.slice(VOYAGE.length)));
      await fini(tx);
    }
    const s = db.transaction('voyages').objectStore('voyages'), [ids, textes] = await Promise.all([demande(s.getAllKeys()), demande(s.getAll())]);
    window.CARNET = { db, fini, voyages: new Map(ids.map((id, i) => [String(id), textes[i]])) };
  } catch {}   // no usable IndexedDB (blocked, private browsing): app.js falls back to localStorage
  document.body.append(Object.assign(document.createElement('script'), { src: 'app.js' }));
})();
