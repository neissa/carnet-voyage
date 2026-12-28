'use strict';
// A generic trip notebook: the page holds no trip at all. Everything (dates, legs, stays, programme, contacts,
// photos) comes from a trip file in JSON, imported once per phone and kept in IndexedDB (see depart.js); the notes
// and ticks typed on the phone stay in localStorage.
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  // false when the phone refuses to keep it (storage full or blocked). "muet": a cache or a caller that reports it itself.
  set(k, v, muet) { try { localStorage.setItem(k, v); return true; } catch { if (!muet) memoirePleine(); return false; } },
};
const PLEIN = 'la mémoire de l\'appli est pleine sur ce téléphone. Supprimez un voyage dont vous n\'avez plus besoin (bouton rond en haut à droite), puis recommencez.';
// An entry that could not be saved must never vanish silently: a red banner, until touched.
function memoirePleine() {
  if (document.getElementById('plein')) return;
  const b = Object.assign(document.createElement('button'), { id: 'plein', type: 'button', textContent: 'Non enregistré : ' + PLEIN + ' Touchez ce message pour le fermer.' });
  b.setAttribute('role', 'alert');
  b.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:98;padding:calc(env(safe-area-inset-top) + 16px) 16px 16px;border:0;background:#d70015;color:#fff;font:600 1rem/1.3 system-ui;text-align:left';
  b.onclick = () => b.remove();
  document.body.prepend(b);
}
// Release of the app, also in version.json (what is online) and in sw.js (the offline cache).
const APP = { version: 50, date: '2026-12-28T07:54:00+01:00' };
const URL_APPLI = location.origin + location.pathname.replace(/[^/]*$/, '');   // the app's own address, without trip, tab or query
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// The trip file may come from someone else: only plain web, phone, mail and in-page links, and same-site, web or embedded images.
const lienSur = u => /^(https?:|tel:|mailto:|#)/i.test(String(u ?? '')) ? String(u) : '#';
const imageSure = u => /^https:\/\//i.test(String(u ?? '')) || /^[\w][\w./-]*$/.test(String(u ?? '')) || /^data:image\/(jpeg|png|webp);base64,[\w+/]+=*$/.test(String(u ?? '')) ? String(u) : '';
console.assert(esc('<a "x">') === '&lt;a &quot;x&quot;&gt;' && lienSur('javascript:alert(1)') === '#' && lienSur('tel:+33') === 'tel:+33'
  && imageSure('photos/a.jpg') === 'photos/a.jpg' && imageSure('javascript:x') === '' && imageSure('data:image/jpeg;base64,/9j/4A==') !== ''
  && imageSure('data:image/svg+xml;base64,PHN2Zz4=') === '' && imageSure('data:text/html;base64,PGI+') === '', 'liens : filtrage');

// A trip file with a defect can stop this script while it starts. Whatever fails, offer to remove that trip,
// so a bad file never locks the app. "pret" is set on the last line.
let pret = false;
function secours() {
  if (pret || document.getElementById('secours')) return;
  let id = null;
  try { id = idVoyage(V); } catch {}
  const d = document.createElement('div'), b = document.createElement('button');
  d.id = 'secours'; d.setAttribute('role', 'alert');
  d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99;padding:16px;background:#d70015;color:#fff;font-weight:600';
  d.textContent = 'Ce voyage ne s\'affiche pas correctement : son fichier a un défaut. ';
  b.type = 'button'; b.textContent = id === null ? 'Recharger' : 'Supprimer ce voyage';
  b.style.cssText = 'display:block;margin-top:10px;min-height:44px;padding:0 16px;border:0;border-radius:12px;font:inherit;color:#d70015;background:#fff';
  b.onclick = async () => { if (id !== null) { await supprimerVoyage(id); localStorage.removeItem(ACTIF_KEY); } location.hash = ''; location.reload(); };
  d.append(b); document.body.prepend(d);
}
addEventListener('error', secours);
addEventListener('unhandledrejection', () => { if (!pret) secours(); });

// ---- Trip file ----
const TAILLE_MAX = 1e6;   // characters of a trip file; a real one is 20 to 40 thousand
function lireVoyage(texte) {
  if (texte.length > TAILLE_MAX) throw new Error('Fichier trop gros pour un voyage.');
  const v = JSON.parse(texte);
  const date = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  if (!v || typeof v !== 'object' || typeof v.titre !== 'string' || !date(v.debut) || !date(v.fin) || v.fin < v.debut
    || (v.depart != null && !date(v.depart)) || !Array.isArray(v.onglets) || !v.onglets.length)
    throw new Error('Il faut au moins "titre", "debut" et "fin" (AAAA-MM-JJ) et une liste "onglets".');
  ['fuseau', 'fuseauDepart'].forEach(k => { if (v[k] != null) try { new Intl.DateTimeFormat('fr', { timeZone: v[k] }); } catch { throw new Error(`"${k}" n'est pas un fuseau horaire connu.`); } });
  v.onglets.forEach(o => {
    if (!o || typeof o.id !== 'string' || !/^[a-z][\w-]*$/.test(o.id) || !Array.isArray(o.blocs)) throw new Error('Chaque onglet a un "id" (lettres minuscules) et des "blocs".');
  });
  return v;
}
// A partial update: { "miseAJour": "<trip id>", "racine": {…}, "remplacer": [objects with an id], "ajouter": [{ "dans", "avant", "element" }], "supprimer": [ids] }.
// It changes only what it names in the trip already on this phone; the result is checked like a whole file.
function majVoyage(base, m) {
  const v = JSON.parse(JSON.stringify(base)), liste = x => Array.isArray(x) ? x : [];
  const sup = new Set(liste(m.supprimer)), rem = new Map(liste(m.remplacer).filter(x => x && typeof x.id === 'string').map(x => [x.id, x])), vus = new Set();
  let trouve = null;
  const walk = (o, cherche) => {
    if (Array.isArray(o)) for (let i = o.length - 1; i >= 0; i--) {
      const x = o[i], id = x && typeof x === 'object' ? x.id : undefined;
      if (cherche !== undefined) { if (id === cherche) trouve = x; else walk(x, cherche); }
      else if (sup.has(id)) o.splice(i, 1);
      else if (rem.has(id)) { o[i] = rem.get(id); vus.add(id); }
      else walk(x);
    } else if (o && typeof o === 'object') Object.values(o).forEach(x => walk(x, cherche));
  };
  walk(v.onglets);
  for (const [k, x] of Object.entries(m.racine && typeof m.racine === 'object' ? m.racine : {}))
    if (!['id', 'onglets', '__proto__'].includes(k)) { if (x === null) delete v[k]; else v[k] = x; }
  // A replaced tab that is not there yet is added at the end; anything else must exist.
  rem.forEach((x, id) => { if (vus.has(id)) return; if (Array.isArray(x.blocs)) v.onglets.push(x); else throw new Error(`Mise à jour : rien ne porte l'id « ${id} » dans ce voyage.`); });
  for (const a of liste(m.ajouter)) {
    trouve = null; walk(v.onglets, a?.dans);
    const l = trouve && ['blocs', 'items', 'jours', 'etapes', 'groupes'].map(k => trouve[k]).find(Array.isArray);
    if (!l) throw new Error(`Mise à jour : « ${a?.dans} » n'est pas un onglet ou un bloc où ajouter.`);
    const i = l.findIndex(x => x && x.id === a.avant);
    l.splice(i < 0 ? l.length : i, 0, a.element);
  }
  return v;
}
// A whole trip, or a partial update of one: either way, the whole checked trip.
// What an import refuses, beyond the basic shape: the checklist of FORMAT.md that a program can verify.
// Not applied to trips already on the phone, so an older file never disappears.
const ID_PAGE = new Set(['phrase-dire', 'phrase-etat', 'applis-choisir', 'plein', 'secours', 'app', 'tabbar', 'sheet', 'sheet-titre', 'sheet-corps', 'sheet-fermer', 'count', 'status', 'clock', 'aujourdhui', 'meteo', 'meteo-titre', 'meteo-jours', 'meteo-ici', 'meteo-ici-res', 'aurores-titre', 'aurores-jours', 'carte-wrap', 'hero-pause', 'instructions-ia', 'mes-voyages', 'mes-liens', 'lien-gerer', 'maj', 'maj-etat', 'appli-partager', 'ordre', 'parametres', 'plus-menu']);
const ID_DEBUT = /^(qr|b|voyage|jour|debut|fin|titre|texte)-|^note-j/;
function problemes(v) {
  const ids = [], liens = [], pb = [];
  (function voir(o) {
    if (Array.isArray(o)) return o.forEach(voir);
    if (!o || typeof o !== 'object') return;
    if (typeof o.id === 'string') ids.push(o.id);
    if (typeof o.lien === 'string' && o.lien.length > 1 && o.lien[0] === '#') liens.push(o.lien.slice(1));
    Object.values(o).forEach(voir);
  })(v.onglets);
  const blocs = v.onglets.flatMap(o => o.blocs).filter(b => b && typeof b === 'object');
  const n = (Date.parse(v.fin) - Date.parse(v.debut)) / 864e5 + 1, progs = blocs.filter(b => b.type === 'programme');
  if (progs.length > 1) pb.push('il y a plusieurs blocs "programme", il en faut un seul');
  progs.forEach(p => { const j = Array.isArray(p.jours) ? p.jours.length : 0; if (j !== n) pb.push(`le programme a ${j} jour(s), il en faut ${n} (un par date de "debut" à "fin")`); });
  const liste = (t, l) => l.length && pb.push(t + [...new Set(l)].slice(0, 5).join(', ') + (new Set(l).size > 5 ? '…' : ''));
  liste('"id" en double : ', ids.filter((x, i) => ids.indexOf(x) !== i));
  liste('"id" au mauvais format ou réservés par la page : ', ids.filter(x => !/^[a-z][a-z0-9-]*$/.test(x) || ID_PAGE.has(x) || ID_DEBUT.test(x)));
  liste('liens vers un "id" qui n\'existe pas : #', liens.filter(x => !ids.includes(x) && !ID_PAGE.has(x)));
  const heure = s => typeof s === 'string' && /[+-]\d\d:\d\d$/.test(s) ? Date.parse(s) : NaN;
  liste('étapes de frise sans décalage horaire (+01:00) ou dont la fin précède le début : ',
    blocs.flatMap(b => Array.isArray(b.etapes) ? b.etapes : []).filter(e => !(heure(e?.fin) > heure(e?.debut))).map(e => `« ${e?.titre ?? '?'} »`));
  return pb;
}
const controler = v => { const pb = problemes(v); if (pb.length) throw new Error(pb.join(' ; ') + '. Voir FORMAT.md.'); return v; };
{
  const t = (blocs, fin = '2027-01-02') => problemes({ debut: '2027-01-01', fin, onglets: [{ id: 'a', blocs }] }).length;
  console.assert(t([{ type: 'programme', jours: [{}, {}] }, { id: 'c', lien: '#a' }, { etapes: [{ debut: '2027-01-01T08:00+01:00', fin: '2027-01-01T09:00+01:00' }] }]) === 0
    && t([{ type: 'programme', jours: [{}] }]) === 1 && t([{ id: 'a' }]) === 1 && t([{ id: 'qr-x' }]) === 1 && t([{ id: 'Meteo' }]) === 1 && t([{ lien: '#nulle-part' }]) === 1
    && t([{ etapes: [{ debut: '2027-01-01T08:00', fin: '2027-01-01T09:00' }] }]) === 1 && t([{ etapes: [{ debut: '2027-01-01T09:00+01:00', fin: '2027-01-01T08:00+01:00' }] }]) === 1, 'voyage : contrôle à l\'import');
}
function lireFichier(texte) {
  if (texte.length > TAILLE_MAX) throw new Error('Fichier trop gros pour un voyage.');
  const o = JSON.parse(texte);
  if (!o || typeof o.miseAJour !== 'string') return controler(lireVoyage(texte));
  const brut = texteVoyage(o.miseAJour);
  // Entries only (nothing of the trip changes): the trip already here is kept as it is, without a new check.
  if (brut && !o.racine && !['remplacer', 'supprimer', 'ajouter'].some(k => o[k]?.length)) return lireVoyage(brut);
  if (!brut && !o.racine?.titre) throw new Error(`cette mise à jour concerne le voyage « ${o.miseAJour} », qui n'est pas sur ce téléphone. Importez d'abord le voyage entier.`);
  return controler(lireVoyage(JSON.stringify(majVoyage(brut ? JSON.parse(brut) : { id: o.miseAJour, onglets: [] }, o))));
}
console.assert((v => v.titre === 'N' && v.id === 'x' && v.onglets.length === 2 && v.onglets[0].blocs.map(b => b.id).join() === 'n,b' && v.onglets[0].blocs[1].k === 2 && v.sousTitre === undefined)(
  majVoyage({ id: 'x', titre: 'T', sousTitre: 's', onglets: [{ id: 'a', blocs: [{ id: 'b', k: 1 }, { id: 'c' }] }] },
    { racine: { titre: 'N', sousTitre: null, id: 'pirate' }, remplacer: [{ id: 'b', k: 2 }, { id: 'z', blocs: [] }], supprimer: ['c'], ajouter: [{ dans: 'a', avant: 'b', element: { id: 'n' } }] })), 'mise à jour partielle');
console.assert(lireVoyage('{"titre":"T","debut":"2027-01-02","fin":"2027-01-03","onglets":[{"id":"a","blocs":[]}]}').titre === 'T'
  && (() => { try { lireVoyage('{"titre":"T","debut":"2027-01-03","fin":"2027-01-02","onglets":[]}'); return false; } catch { return true; } })(), 'voyage : contrôle du fichier');
// Several trips live on the phone, each under its own key, with its own entries (ticks, notes, times) and caches.
const VOYAGE = 'carnet-voyage:', ACTIF_KEY = 'carnet-actif';
const idVoyage = v => String(v.id || v.titre);
const prefixe = id => 'carnet:' + encodeURIComponent(id) + ':';        // entries; the QR codes copy these
const cache = id => 'carnet-cache:' + encodeURIComponent(id) + ':';    // last forecast, map framing; not copied
console.assert(!prefixe('a:b').startsWith(prefixe('a')), 'voyages : les saisies de deux voyages ne se mélangent pas');
const cles = debut => { try { return Object.keys(localStorage).filter(k => k.startsWith(debut)); } catch { return []; } };
// Trip files: in memory (id → text of the file), read from IndexedDB by depart.js before this script. Without a usable
// IndexedDB (or with an older page that has no depart.js), they stay in localStorage as before.
const DEPOT = window.CARNET || { db: null, voyages: new Map(cles(VOYAGE).map(k => [k.slice(VOYAGE.length), store.get(k)])) };
// depart.js has copied the trips of earlier versions into IndexedDB: their originals can go.
if (DEPOT.db) cles(VOYAGE).forEach(k => DEPOT.voyages.has(k.slice(VOYAGE.length)) && localStorage.removeItem(k));
const texteVoyage = id => DEPOT.voyages.get(id) ?? null;
// Resolves once the trip is really kept; if the phone refuses, what was there is untouched.
async function ecrireVoyage(id, texte) {
  if (!DEPOT.db) { if (!store.set(VOYAGE + id, texte, true)) throw new Error(PLEIN); }
  else try {
    const tx = DEPOT.db.transaction('voyages', 'readwrite');
    tx.objectStore('voyages').put(texte, id);
    await DEPOT.fini(tx);
  } catch { throw new Error(PLEIN); }
  DEPOT.voyages.set(id, texte);
}
try {
  // Earlier versions kept a single trip ("carnet-voyage", entries under "carnet:"): move it to the per-trip keys.
  const ancien = store.get('carnet-voyage');
  if (ancien !== null) {
    const id = idVoyage(lireVoyage(ancien));
    cles('carnet:').forEach(k => { store.set(prefixe(id) + k.slice(7), localStorage.getItem(k)); localStorage.removeItem(k); });
    store.set(VOYAGE + id, ancien); DEPOT.voyages.set(id, ancien); store.set(ACTIF_KEY, id);   // depart.js moves it to IndexedDB at the next start
    ['carnet-voyage', 'carnet-cache:ciel', 'carnet-cache:carte'].forEach(k => localStorage.removeItem(k));
  }
} catch {}
function voyages() {
  const l = [];
  DEPOT.voyages.forEach(t => { try { l.push(lireVoyage(t)); } catch {} });
  return l.sort((a, b) => a.debut < b.debut ? -1 : 1);
}
async function supprimerVoyage(id) {
  DEPOT.voyages.delete(id);
  [VOYAGE + id, ...cles(prefixe(id)), ...cles(cache(id))].forEach(k => localStorage.removeItem(k));
  if (DEPOT.db) try { const tx = DEPOT.db.transaction('voyages', 'readwrite'); tx.objectStore('voyages').delete(id); await DEPOT.fini(tx); } catch {}
}
// The trip on screen: the one last chosen, else the earliest.
const V = voyages().find(v => idVoyage(v) === store.get(ACTIF_KEY)) || voyages()[0] || null;
const P = prefixe(V ? idVoyage(V) : '');

// ---- Dates: whole days in the phone's calendar ----
const jourN = iso => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const aujourdhuiN = (now = new Date()) => Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 864e5;
// Before: days until leaving home (0 = today, below 0 = on the way). During: day number of the stay, 1 = "debut".
function tripState(now = new Date(), v = V) {
  const t = aujourdhuiN(now), a = jourN(v.debut);
  if (t < a) return { phase: 'before', days: jourN(v.depart || v.debut) - t };
  return t <= jourN(v.fin) ? { phase: 'during', day: t - a + 1 } : { phase: 'after' };
}
console.assert((v => tripState(new Date(2027, 1, 11, 23), v).days === 1 && tripState(new Date(2027, 1, 12), v).days === 0
  && tripState(new Date(2027, 1, 13, 0, 1), v).day === 1 && tripState(new Date(2027, 1, 20, 23), v).day === 8
  && tripState(new Date(2027, 1, 21), v).phase === 'after')({ debut: '2027-02-13', fin: '2027-02-20', depart: '2027-02-12' }), 'dates du voyage');
const nbJours = () => jourN(V.fin) - jourN(V.debut) + 1;
const dateJour = i => { const [y, m, d] = V.debut.split('-').map(Number); return new Date(y, m - 1, d + i); };

// ---- Building blocks of the page ----
const ICONES = {
  maison: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  calendrier: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  train: '<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 11h14M9 21l1.5-4M15 21l-1.5-4M9 14h.01M15 14h.01"/>',
  lit: '<path d="M3 19v-9M3 16h18M21 19v-5a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="12.5" r="1.6"/>',
  montagne: '<path d="M2 20l7-12 4 6 3-4 6 10z"/><path d="M7.2 11l1.8 1.5 1.6-1.4"/>',
  valise: '<rect x="4" y="7" width="16" height="13" rx="2.5"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M9 11v5M15 11v5"/>',
  carte: '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
  plage: '<circle cx="17" cy="6" r="2.5"/><path d="M3 20h18M5 20c2-3 5-4 8-4s5 1 6 4M9 16l3-9"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  plus: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  avion: '<path d="M10.5 3.5a1.5 1.5 0 0 1 3 0V9l7.5 4.5v2l-7.5-2.3V18l2.5 1.8V21L12 20l-4 1v-1.2L10.5 18v-4.8L3 15.5v-2L10.5 9z"/>',
  voiture: '<path d="M5 11l1.6-4.2A2 2 0 0 1 8.5 5.5h7a2 2 0 0 1 1.9 1.3L19 11M4 11h16a1 1 0 0 1 1 1v5H3v-5a1 1 0 0 1 1-1zM6 17v2M18 17v2M7 14h.01M17 14h.01"/>',
  bus: '<rect x="4.5" y="3.5" width="15" height="14" rx="2.5"/><path d="M4.5 11h15M8 17.5V20M16 17.5V20M8 14.2h.01M16 14.2h.01"/>',
  aller: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  retour: '<path d="M20 12H5M11 6l-6 6 6 6"/>',
  reglages: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
};
const svg = n => `<svg viewBox="0 0 24 24" aria-hidden="true">${Object.hasOwn(ICONES, n) ? ICONES[n] : ICONES.info}</svg>`;
const id = o => o && o.id ? ` id="${esc(o.id)}"` : '';
const kk = t => t ? `<span class="k">${esc(t)}</span>` : '';
const dd = t => t ? `<span class="d">${esc(t)}</span>` : '';
const chev = c => `<span class="chev" aria-hidden="true">${c}</span>`;
// Text lines: a string is a paragraph, {"d": "..."} a grey detail line.
const lignes = (l = []) => l.map(x => typeof x === 'string' ? `<p>${esc(x)}</p>` : `<p class="d">${esc(x.d)}</p>`).join('');
const champs = (l = []) => l.map((c, i) => `<label class="note"${i === 0 && c.haut ? ' style="margin-top:0"' : ''}>${esc(c.label)}<textarea id="${esc(c.id)}" rows="${+c.lignes || 1}" placeholder="${esc(c.placeholder || '')}"${c.brut ? ' autocapitalize="off" autocomplete="off" spellcheck="false"' : ''}></textarea></label>`).join('');
// A web page cannot set the phone's alarm clock (Chrome drops that intent), so "alarme" opens a prefilled
// Google Calendar reminder: "jour" (default: first day of the stay) at h:m, phone's local time.
const p2 = n => String(Math.trunc(+n) || 0).padStart(2, '0');
const alarme = ({ h, m = 0, message = '', jour } = {}) => {
  const t = `${(/^\d{4}-\d{2}-\d{2}$/.test(jour) ? jour : V.debut).replace(/-/g, '')}T${p2(h)}${p2(m)}00`;
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(message || 'Réveil')}&dates=${t}/${t}`;
};
const NOTE_ALARME = 'Ajoute un rappel à l\'agenda. Le réveil lui-même se règle à la main dans l\'appli Horloge.';
function attrsLien(x) {
  const href = x.qr ? '#' : x.alarme ? alarme(x.alarme) : x.tel ? 'tel:' + String(x.tel).replace(/[^+\d]/g, '') : x.lien || !x.app ? lienSur(x.lien) : boutique(x.app, x.ios) || '#';   // "app" alone: the app's page in this phone's store
  return `href="${esc(href)}"${x.lien && /^[a-z]\w*(\.\w+)+$/i.test(x.app) ? ` data-app="${esc(x.app)}"` : ''}${x.fenetre ? ` data-sheet="${esc(x.fenetre)}"` : ''}${x.qr ? ` data-qr="${esc(x.qr)}"` : ''}`;
}
const liens = (l = []) => l.map(x => `<p><a ${attrsLien(x)}>${esc(x.texte)}</a></p>${x.alarme ? `<p class="d">${NOTE_ALARME}</p>` : ''}`).join('');
// A list line may also carry a live clock ("fuseau": a time zone) and a currency converter ("monnaie"), so the practical
// facts of a trip (emergency numbers, time, money) sit together in one list.
function item(it) {
  const corps = kk(it.k) + esc(it.texte ?? it.tel ?? '');
  const vivant = (typeof it.fuseau === 'string' ? `<span class="d horloge" data-fuseau="${esc(it.fuseau)}"></span>` : '') + (it.monnaie ? convertisseur(it.monnaie) : '');
  const sesApplis = Array.isArray(it.applis) ? applis({ applis: it.applis }) : '';   // the booking site's app, on a lodging's line
  if (it.lien || it.tel || it.alarme || it.qr) {
    const c = it.k ? '' : chev(/^#/.test(it.lien || '#') || it.alarme || it.fenetre ? '›' : '↗');
    return `<li class="tap"${id(it)}><a ${attrsLien(it)}>${corps}${c}</a>${vivant}${dd(it.d || (it.alarme && NOTE_ALARME))}${sesApplis}${champs(it.champs)}</li>`;
  }
  return `<li${id(it)}>${corps}${vivant}${dd(it.d)}${sesApplis}${champs(it.champs)}</li>`;
}
// A page cannot read which apps a phone has: the user unticks the ones they do not have ("Choisir mes applis"), once
// per phone for all trips. Those are no longer offered, in the "applis" blocks and under the journeys.
const SANS_KEY = 'carnet-applis-sans', cleAppli = nom => String(nom ?? '').trim().toLowerCase();
const sansApplis = () => { try { const l = JSON.parse(store.get(SANS_KEY) || '[]'); return Array.isArray(l) ? l.filter(x => typeof x === 'string') : []; } catch { return []; } };
const aAppli = (nom, sans = sansApplis()) => !sans.includes(cleAppli(nom));
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
// Apps worth opening for a journey, a lodging, shared expenses or a travel diary: name, web address the app answers to (the website opens when the app is missing), Android package, App Store id.
const APPLIS = {
  // An app that answers to no web address ('') opens on its store page, which has an "Open" button: a page may not launch an app by name.
  wallet: IOS ? ['Apple Wallet', '', '', 1160481993] : ['Google Wallet', '', 'com.google.android.apps.walletnfcrel'],
  'sncf-connect': ['SNCF Connect', 'https://www.sncf-connect.com/app/trips', 'com.vsct.vsc.mobile.horaireetresa.android', 343889987],
  ouigo: ['OUIGO', 'https://www.ouigo.com/', 'com.sncf.ouigo', 621194412],
  trainline: ['Trainline', 'https://www.thetrainline.com/my-account/bookings', 'com.thetrainline', 334235181],
  eurostar: ['Eurostar', 'https://www.eurostar.com/', 'com.eurostar.androidapp', 453671246],
  freenow: ['FREENOW', 'https://www.free-now.com/', 'taxi.android.client', 357852748],
  uber: ['Uber', 'https://m.uber.com/ul/', 'com.ubercab', 368677368],
  bolt: ['Bolt', 'https://bolt.eu/', 'ee.mtakso.client', 675033630],
  heetch: ['Heetch', 'https://www.heetch.com/', 'com.heetch', 693137280],
  g7: ['G7', 'https://www.g7.fr/', 'fr.taxisg7.grandpublic', 402196027],
  flixbus: ['FlixBus', 'https://www.flixbus.fr/', 'de.flixbus.app', 778437357],
  blablacar: ['BlaBlaCar', 'https://www.blablacar.fr/', 'com.comuto', 341329033],
  'air-france': ['Air France', 'https://wwws.airfrance.fr/trip', 'com.airfrance.android.dinamoprd', 391968627],
  klm: ['KLM', 'https://www.klm.fr/trip', 'com.afklm.mobile.android.gomobile.klm', 391732065],
  delta: ['Delta', 'https://www.delta.com/mytrips/', 'com.delta.mobile.android', 388491656],
  transavia: ['Transavia', 'https://www.transavia.com/', 'com.transavia.android', 582302037],
  easyjet: ['easyJet', 'https://www.easyjet.com/', 'com.mttnow.droid.easyjet', 483568103],
  ryanair: ['Ryanair', 'https://www.ryanair.com/', 'com.ryanair.cheapflights', 504270602],
  lufthansa: ['Lufthansa', 'https://www.lufthansa.com/', 'com.lufthansa.android.lufthansa', 299219152],
  finnair: ['Finnair', 'https://www.finnair.com/', 'com.finnair', 933867978],
  flightaware: ['FlightAware', 'https://www.flightaware.com/', 'com.flightaware.android.liveFlightTracker', 316793974],
  flightradar24: ['Flightradar24', 'https://www.flightradar24.com/', 'com.flightradar24free', 382233851],
  airbnb: ['Airbnb', 'https://www.airbnb.fr/trips', 'com.airbnb.android', 401626263],
  booking: ['Booking.com', 'https://secure.booking.com/mytrips.html', 'com.booking', 367003839],
  hotels: ['Hotels.com', 'https://www.hotels.com/trips', 'com.hcom.android', 284971959],
  abritel: ['Abritel', 'https://www.abritel.fr/', 'com.vacationrentals.homeaway', 642441300],
  tricount: ['Tricount', 'https://tricount.com/', 'com.tribab.tricount.android', 349866256],
  splitwise: ['Splitwise', 'https://www.splitwise.com/', 'com.Splitwise.SplitwiseMobile', 458023433],
  'google-photos': ['Google Photos', 'https://photos.google.com/', 'com.google.android.apps.photos', 962194608],
  polarsteps: ['Polarsteps', 'https://www.polarsteps.com/', 'com.polarsteps', 947925763],
  findpenguins: ['FindPenguins', 'https://findpenguins.com/', 'com.findpenguins.app', 721334305],
  carnet: ['Mon Carnet de Voyage', '', 'com.ceag.app', 6444896088],
  turo: ['Turo', 'https://turo.com/fr/fr/trips', 'com.relayrides.android.relayrides', 555063314],
  discovercars: ['DiscoverCars', 'https://www.discovercars.com/fr', 'com.ni.discovercars', 1536550854],
  holafly: ['Holafly', 'https://esim.holafly.com/fr/', 'com.holafly.holafly', 1629600786],
  mpc: ['Mobile Passport Control', '', 'gov.dhs.cbp.pspd.mpc', 1520656722],
  'google-maps': ['Google Maps', 'https://www.google.com/maps', 'com.google.android.apps.maps', 585027354],
  'google-traduction': ['Google Traduction', 'https://translate.google.com/?sl=fr&op=translate', 'com.google.android.apps.translate', 414706506],
};
const CATEGORIES = {
  'Train et bus': ['sncf-connect', 'ouigo', 'trainline', 'eurostar', 'flixbus', 'blablacar'],
  'Taxi et VTC': ['freenow', 'uber', 'bolt', 'heetch', 'g7'],
  'Location de voiture': ['turo', 'discovercars'],
  'Compagnies aériennes': ['air-france', 'klm', 'delta', 'transavia', 'easyjet', 'ryanair', 'lufthansa', 'finnair'],
  'Suivi des vols': ['flightaware', 'flightradar24'],
  'Billets et formalités': ['wallet', 'mpc'],
  'Hébergement': ['airbnb', 'booking', 'hotels', 'abritel'],
  'Cartes et traduction': ['google-maps', 'google-traduction'],
  'Internet à l\'étranger': ['holafly'],
  'Dépenses partagées': ['tricount', 'splitwise'],
  'Carnet de route et photos': ['polarsteps', 'findpenguins', 'carnet', 'google-photos'],
};
console.assert(Object.values(CATEGORIES).flat().sort().join() === Object.keys(APPLIS).sort().join(), 'applis : chacune dans une catégorie, une seule fois');
const categorieDe = k => Object.keys(CATEGORIES).find(c => CATEGORIES[c].includes(k)) || '';
const cleParNom = nom => Object.keys(APPLIS).find(k => cleAppli(APPLIS[k][0]) === cleAppli(nom)) || '';
const storeIos = k => APPLIS[k][3] ? 'https://apps.apple.com/fr/app/id' + APPLIS[k][3] : '';
// The store of this phone: App Store on an iPhone, Play Store elsewhere; '' when the app has no known page there.
const NOM_BOUTIQUE = IOS ? 'App Store' : 'Play Store';
const boutique = (paquet, ios, iphone = IOS) => iphone ? (/^https:\/\/apps\.apple\.com\//.test(ios) ? ios : '') : /^[a-z]\w*(\.\w+)+$/i.test(paquet) ? 'https://play.google.com/store/apps/details?id=' + paquet : '';
console.assert(boutique('a.b', '', false).endsWith('?id=a.b') && boutique('a.b', '', true) === '' && boutique('', 'https://apps.apple.com/app/id1', true).endsWith('id1') && boutique('x y', '', false) === '', 'applis : boutique');
// Flight trackers, opened on the flight itself. Its number comes from "vol" ("DL221"), else from the journey's title.
// FlightAware only answers to the airline's three-letter code (DAL221; DL221 gives "Unknown Flight"), so an airline
// missing here gets Flightradar24 alone, which takes the usual number.
const OACI = { AF: 'AFR', KL: 'KLM', DL: 'DAL', TO: 'TVF', HV: 'TRA', U2: 'EZY', EC: 'EJU', FR: 'RYR', LH: 'DLH', AY: 'FIN', BA: 'BAW', IB: 'IBE', VY: 'VLG', TP: 'TAP', AA: 'AAL', UA: 'UAL', WN: 'SWA', B6: 'JBU', AC: 'ACA', SK: 'SAS', DY: 'NOZ', FI: 'ICE', LX: 'SWR', OS: 'AUA', SN: 'BEL', LO: 'LOT', EI: 'EIN', W6: 'WZZ', QS: 'TVS', EK: 'UAE', QR: 'QTR', TK: 'THY', AT: 'RAM', TU: 'TAR', AH: 'DAH', NH: 'ANA', JL: 'JAL' };
const numeroVol = b => (typeof b.vol === 'string' && b.vol.trim() ? /^([A-Z][A-Z\d]|\d[A-Z])\s?0*(\d{1,4})$/.exec(b.vol.trim().toUpperCase()) : /\b([A-Z][A-Z\d]|\d[A-Z])0*(\d{2,4})\b/.exec(`${b.k || ''} ${b.titre || ''}`))?.slice(1) || null;
const SUIVI = {
  flightaware: ([c, n]) => Object.hasOwn(OACI, c) ? `https://www.flightaware.com/live/flight/${OACI[c]}${n}` : '',
  flightradar24: ([c, n]) => `https://www.flightradar24.com/data/flights/${(c + n).toLowerCase()}`,
};
console.assert(numeroVol({ k: 'Vol · Delta DL221' }).join() === 'DL,221' && numeroVol({ vol: 'af 006' }).join() === 'AF,6' && numeroVol({ k: 'Vol aller · Transavia France' }) === null && numeroVol({ k: 'Vol DL221', vol: 'à confirmer' }) === null
  && SUIVI.flightaware(['DL', '221']).endsWith('/DAL221') && SUIVI.flightaware(['ZZ', '1']) === '' && SUIVI.flightradar24(['DL', '221']).endsWith('/dl221'), 'vol : numéro et suivi');
const PAR_MODE = { train: ['sncf-connect', 'ouigo', 'trainline', 'wallet'], avion: ['wallet', 'flightaware', 'flightradar24'], vtc: ['freenow', 'uber', 'bolt', 'heetch'], taxi: ['freenow', 'g7', 'uber'], bus: ['flixbus', 'blablacar', 'wallet'], voiture: ['turo', 'discovercars'] };
// Who travels: "voyageurs" in the file is a count, or a list of names (or of { "nom" }).
const voyageurs = (v = V) => { const l = v?.voyageurs; return Array.isArray(l) ? { n: l.length, noms: l.map(x => typeof x === 'string' ? x : x?.nom).filter(Boolean) } : { n: Math.max(0, Math.trunc(+l) || 0), noms: [] }; };
const VAN = 5;   // from this many travellers a standard car (4 seats) is too small
// "applis" in the file wins; else the list follows "mode", itself guessed from the journey's words when absent.
// An app named in those words (OUIGO, Delta...) comes first.
// Uber is the only ride service with a documented link that carries both ends of the ride (developer.uber.com, deep links).
// Needs "gps": [lat, lng] on "de" and "a"; without them, the plain link.
function uber(b) {
  const p = x => Array.isArray(x?.gps) && x.gps.length === 2 && x.gps.every(Number.isFinite) && Math.abs(x.gps[0]) <= 90 && Math.abs(x.gps[1]) <= 180
    ? encodeURIComponent(JSON.stringify({ latitude: x.gps[0], longitude: x.gps[1], addressLine1: String(x.lieu || '').slice(0, 80) })) : '';
  const d = p(b.de), a = p(b.a);
  return d && a ? `https://m.uber.com/looking?pickup=${d}&drop[0]=${a}` : '';
}
const motsDe = b => [b.k, b.titre, ...(Array.isArray(b.lignes) ? b.lignes : []).map(l => typeof l === 'string' ? l : l?.d)].join(' ').toLowerCase();
const modeDe = (b, mots = motsDe(b)) => b.mode || (b.vol ? 'avion' : /\b(train|tgv|ouigo|inoui|ter|intercités|eurostar)\b/.test(mots) ? 'train' : /\b(vol|avion)\b/.test(mots) ? 'avion' : /\b(vtc|uber|bolt|heetch|freenow)\b/.test(mots) ? 'vtc' : /\btaxi\b/.test(mots) ? 'taxi' : /\b(bus|autocar)\b/.test(mots) ? 'bus' : '');
// The journey's icon, in the colour its kind has on the timeline.
const ICONE_MODE = { train: 'train', avion: 'avion', vtc: 'voiture', taxi: 'voiture', voiture: 'voiture', bus: 'bus' };
const iconeMode = b => { const m = modeDe(b); return Object.hasOwn(ICONE_MODE, m) ? svg(ICONE_MODE[m]).replace('<svg ', `<svg style="color:${COLORS[m]}" `) : ''; };
function applis(b, sans = sansApplis()) {
  const mots = motsDe(b), mode = modeDe(b, mots);
  const nomme = k => mots.includes(APPLIS[k][0].toLowerCase());
  const vol = mode === 'avion' ? numeroVol(b) : null, suivi = k => vol && Object.hasOwn(SUIVI, k) ? SUIVI[k](vol) : '';
  const candidats = Array.isArray(b.applis) ? b.applis.filter(k => Object.hasOwn(APPLIS, k))
    : !Object.hasOwn(PAR_MODE, mode) ? [] : [...new Set([...Object.keys(APPLIS).filter(nomme), ...PAR_MODE[mode]])].sort((x, y) => nomme(y) - nomme(x));
  // Under a flight, a tracker is only worth a link when it opens that flight.
  const tous = candidats.filter(k => mode !== 'avion' || !Object.hasOwn(SUIVI, k) || suivi(k));
  const retenues = tous.filter(k => aAppli(APPLIS[k][0], sans)), l = retenues.filter(k => !suivi(k)), suivis = retenues.filter(suivi);
  const lienAppli = (k, lien) => `<a ${attrsLien({ lien, app: APPLIS[k][1] ? APPLIS[k][2] : '' })}>${esc(APPLIS[k][0])}</a>`;
  const n = voyageurs().n, van = (mode === 'vtc' || mode === 'taxi') && n >= VAN ? ` · ${n} voyageurs : commander un van` : '';
  // "Choisir" lists only this journey's candidates: one or two ticks settle every journey of that kind, in all trips.
  return tous.length ? `${suivis.length ? `<p>Suivre le vol ${vol.join('')} en direct : ${suivis.map(k => lienAppli(k, suivi(k))).join(' · ')}</p>` : ''}<p class="d">Applis : ${l.length ? '' : 'aucune retenue'}${l.map(k => lienAppli(k, (k === 'uber' && uber(b)) || APPLIS[k][1] || boutique(APPLIS[k][2], storeIos(k)))).join(' · ')}${van} · <a href="#" data-applis-choisir="${esc(tous.join(','))}">Choisir</a></p>` : '';
}
console.assert(/OUIGO.*SNCF Connect.*Trainline.*(Google|Apple) Wallet/.test(applis({ k: 'Train · OUIGO 7660' }, [])) && /^<p>Suivre le vol DL221 en direct : <a [^>]*DAL221[^>]*>FlightAware<\/a> · <a [^>]*dl221[^>]*>Flightradar24<\/a><\/p><p class="d">Applis : <a [^>]*>Delta<\/a> · <a [^>]*>(Google|Apple) Wallet/.test(applis({ k: 'Vol · Delta DL221' }, []))
  && !/FlightAware|Flightradar/.test(applis({ k: 'Vol aller' }, [])) && !/FlightAware/.test(applis({ k: 'Vol DL221' }, ['flightaware'])) && /Airbnb/.test(applis({ applis: ['airbnb'] }, []))
  && /^<p class="d">Applis : <a [^>]*>FREENOW/.test(applis({ k: 'VTC van' }, [])) && voyageurs({ voyageurs: ['A', { nom: 'B' }] }).n === 2 && voyageurs({ voyageurs: '5' }).n === 5 && voyageurs({}).n === 0
  && uber({ de: { gps: [48.7, 2.2], lieu: 'A' }, a: { gps: [48.8, 2.3] } }).startsWith('https://m.uber.com/looking?pickup=%7B%22latitude%22%3A48.7') && uber({ de: { gps: ['x', 2] }, a: { gps: [1, 2] } }) === ''
  && applis({ k: 'Navette' }, []) === '' && /Uber/.test(applis({ mode: 'vtc' }, [])) && applis({ k: 'Train', applis: [] }, []) === '' && !/Uber/.test(applis({ mode: 'vtc' }, ['uber'])) && /Bolt/.test(applis({ mode: 'vtc' }, ['uber'])) && /aucune retenue.*data-applis-choisir="freenow,uber,bolt,heetch"/.test(applis({ mode: 'vtc' }, ['freenow', 'uber', 'bolt', 'heetch'])), 'applis : choix selon le transport');
const carte = (b, inner, icone = '') => `<div class="card">${b.k ? `<p class="k">${icone}${esc(b.k)}</p>` : ''}${inner}</div>`;
// "applis": apps worth having for this trip. "lien" is the web address the app answers to, "app" its Android package
// (the link then opens the app itself), "ios" its App Store page. Without "lien", the line itself opens the store page of this phone.
function blocApplis(b, sans = sansApplis()) {
  // An app of APPLIS, given by "cle" or simply by its name, gets what the file leaves out: address, package, store page, category.
  const l = (Array.isArray(b.applis) ? b.applis : []).filter(a => a && typeof a === 'object').map(a => { const k = Object.hasOwn(APPLIS, a.cle) ? a.cle : cleParNom(a.nom); return k ? { nom: APPLIS[k][0], lien: APPLIS[k][1], app: APPLIS[k][2], ios: storeIos(k), categorie: categorieDe(k), ...a } : a; })
    .filter(a => typeof a.nom === 'string' && a.nom.trim()), vues = l.filter(a => aAppli(a.nom, sans)), n = l.length - vues.length;
  const ligne = a => {
    const store = boutique(a.app, a.ios), lien = a.lien || store;
    return `<li class="tap"><a ${attrsLien({ lien, app: a.lien ? a.app : '' })}>${kk(typeof a.categorie === 'string' ? a.categorie : '')}${esc(a.nom)}${chev('↗')}</a>${dd(a.pour)}${store ? `<a class="store" href="${esc(store)}">${NOM_BOUTIQUE}</a>` : ''}</li>`;
  };
  return (vues.length ? `<ul class="list">${vues.map(ligne).join('')}</ul>` : '')
    + `<p class="foot" style="margin-top:8px">${n ? `${n} appli${n > 1 ? 's' : ''} masquée${n > 1 ? 's' : ''}, car absente${n > 1 ? 's' : ''} de ce téléphone. ` : ''}<a href="#" data-applis-choisir style="display:inline-block;padding:13px 0">Choisir mes applis</a></p>`;
}
console.assert(/Traduction/.test(blocApplis({ applis: [{ nom: 'Traduction', app: 'a.b' }, { nom: 'Plans' }, { pour: 'sans nom' }] }, [])) && (IOS || /details\?id=a\.b/.test(blocApplis({ applis: [{ nom: 'T', app: 'a.b' }] }, [])))
  && /tricount\.com[^>]*data-app="com\.tribab[^>]*>.*Tricount/.test(blocApplis({ applis: [{ cle: 'tricount', pour: 'x' }] }, []))
  && !/>Plans</.test(blocApplis({ applis: [{ nom: 'Plans' }, { nom: 'T' }] }, ['plans'])) && /1 appli masquée/.test(blocApplis({ applis: [{ nom: 'Plans' }, { nom: 'T' }] }, ['plans'])), 'applis : bloc et applis masquées');
// The phone's voice for a language code: "fi" matches "fi-FI" (and Android's "fi_FI"), not "fil-PH".
const voixPour = (code, voix) => { const c = code.toLowerCase(), n = v => v.lang.replace('_', '-').toLowerCase(); return voix.find(v => n(v) === c) || voix.find(v => n(v).startsWith(c + '-')) || null; };
console.assert(voixPour('fi', [{ lang: 'fil-PH' }, { lang: 'fi_FI' }]).lang === 'fi_FI' && voixPour('fi', [{ lang: 'fil-PH' }]) === null && voixPour('en', [{ lang: 'en-GB' }, { lang: 'en' }]).lang === 'en', 'phrases : choix de la voix');
// "phrases": a few sentences in the country's language, readable offline; a touch shows one very large, to hold out to someone.
const CODE_LANGUE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
function blocPhrases(b) {
  const l = (Array.isArray(b.phrases) ? b.phrases : []).filter(p => p && typeof p.fr === 'string' && typeof p.local === 'string'), code = CODE_LANGUE.test(b.code) ? b.code : '';
  return `<ul class="list">${l.map(p => `<li class="tap"><a href="#" data-phrase="${esc(p.local)}" data-fr="${esc(p.fr)}" data-dit="${esc(p.dit || '')}"${code ? ` lang="${code}"` : ''}><span class="k" lang="fr">${esc(p.fr)}</span>${esc(p.local)}</a>${dd(p.dit)}</li>`).join('')}</ul>`
    + (code ? `<div class="card" style="margin-top:8px">${liens([{ texte: 'Traduire autre chose' + (typeof b.langue === 'string' ? ' en ' + b.langue : ''), lien: `https://translate.google.com/?sl=fr&tl=${code}&op=translate`, app: 'com.google.android.apps.translate' }])}<p class="d">Avant de partir, téléchargez cette langue dans l'appli de traduction pour qu'elle marche sans réseau.</p></div>` : '');
}
// "monnaie" on a list line: a two-way converter. The rate comes from the file ("taux"), then from the network when there is some (see below).
const DEVISE = /^[A-Z]{3}$/, nombre = t => parseFloat(String(t).replace(/\s/g, '').replace(',', '.'));
console.assert(nombre('1 234,5') === 1234.5 && nombre('12.5') === 12.5 && Number.isNaN(nombre('')), 'monnaie : lecture d\'un montant');
const convertisseur = m => {
  const de = DEVISE.test(m?.base) ? m.base : 'EUR', vers = DEVISE.test(m?.devise) ? m.devise : '';
  if (!vers || vers === de) return '';
  const champ = (d, sens) => `<label class="note" style="flex:1;margin-top:0">Montant en ${d}<input inputmode="decimal" autocomplete="off" data-monnaie="${sens}"></label>`;
  return `<div class="monnaie" data-de="${de}" data-vers="${vers}" data-taux="${+m.taux > 0 ? +m.taux : ''}"><div class="move">${champ(vers, 'vers')}${champ(de, 'de')}</div><p class="d taux" aria-live="polite"></p></div>`;
};
console.assert(/data-vers="USD" data-taux="1.07"/.test(convertisseur({ devise: 'USD', taux: 1.07 })) && convertisseur({ devise: 'EUR' }) === '' && convertisseur({ devise: 'dollars' }) === '', 'monnaie : convertisseur');
const BLOCS = {
  applis: blocApplis,
  phrases: blocPhrases,
  liste: b => `<ul class="list">${(b.items || []).map(item).join('')}</ul>`,
  // "groupes" splits one checklist into titled parts (a packing list by category).
  cases: b => (b.groupes || [b]).map(g => `${g !== b && g.titre ? `<h3 style="margin:14px 16px 6px">${esc(g.titre)}</h3>` : ''}<ul class="list checks">${(g.items || []).map(it => `<li><label class="check"><input type="checkbox" id="${esc(it.id)}"><span>${it.echeance ? `<span class="due">${esc(it.echeance)}</span>` : ''}${esc(it.texte)}</span></label></li>`).join('')}</ul>`).join(''),
  trajet: b => carte(b, `<p class="route"><span><b>${esc(b.de?.heure)}</b>${esc(b.de?.lieu)}</span><span class="dur">${esc(b.duree || '')} →</span><span><b>${esc(b.a?.heure)}</b>${esc(b.a?.lieu)}</span></p>${lignes(b.lignes)}${liens([...(b.qr ? [{ texte: 'Afficher le QR code du billet', qr: b.qr }] : []), ...(b.wallet ? [{ texte: 'Ouvrir le billet dans Wallet', lien: b.wallet }] : []), ...(b.liens || [])])}${applis(b)}${champs(b.champs)}`, iconeMode(b)),
  texte: b => carte(b, lignes(b.lignes) + liens(b.liens) + champs(b.champs)),
  bandeau: b => `<a class="sejour" href="${esc(lienSur(b.lien || '#'))}" style="display:block;text-decoration:none;color:inherit">${kk(b.k)}<b>${esc(b.texte)}</b>${dd(b.d)}</a>`,
  frise: b => frise(b.etapes || []),
  programme: b => programme(b.jours || []),
  image: b => {
    const src = imageSure(b.src), img = `<img class="webcam" data-src="${esc(src)}"${b.rafraichir ? ' data-rafraichir' : ''} alt="${esc(b.alt || '')}" loading="lazy">`;
    return carte(b, (b.lien ? `<a class="direct" ${attrsLien(b)} aria-label="${esc(b.alt || b.k || 'Ouvrir')}">${img}<span class="play" aria-hidden="true">▶</span></a>` : img)
      + (b.texte ? `<p class="d">${esc(b.texte)}</p>` : '') + liens(b.liens));
  },
  // "adaptee": the page already fits a phone (a map one moves with the fingers): shown as it is, without the wide drawing and its zoom buttons.
  'carte-zoom': b => b.adaptee ? carte(b, `<iframe class="carte-adaptee" sandbox="allow-scripts allow-same-origin allow-popups" referrerpolicy="no-referrer" title="${esc(b.alt || b.k || 'Carte')}" loading="lazy" src="${esc(/^https:/.test(b.src || '') ? b.src : 'about:blank')}"></iframe>${b.texte ? `<p class="d">${esc(b.texte)}</p>` : ''}${liens(b.liens)}`)
    : `<div class="card carte-zoom" data-centre="${esc(JSON.stringify(b.centre || [0, 0]))}">${b.k ? `<p class="k">${esc(b.k)}</p>` : ''}
    <div class="carte-wrap" id="carte-wrap"><div class="carte-taille"><iframe class="carte-ski" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" style="width:${+b.largeur || 1800}px;height:${+b.hauteur || 1100}px" title="${esc(b.alt || b.k || 'Carte')}" loading="lazy" src="${esc(/^https:/.test(b.src || '') ? b.src : 'about:blank')}"></iframe></div></div>
    <div class="move"><button type="button" data-zoom="-1" aria-label="Dézoomer la carte">−</button><button type="button" data-zoom="1" aria-label="Zoomer sur la carte">+</button></div>
    ${b.texte ? `<p class="d">${esc(b.texte)}</p>` : ''}${liens(b.liens)}</div>`,
};
// A block: optional title, the block itself, optional footnote. "pliable" makes it fold once the trip has started
// and counts its unticked boxes on the home screen (the "before you leave" list).
// "carte" on any block: a Google Maps preview at its top, about 5 km wide. Google only takes whole zoom levels, and what
// a level shows depends on the latitude and on the width of the screen, so "gps" sets the level (13 without it).
const gpsOk = g => Array.isArray(g) && g.length === 2 && g.every(Number.isFinite) && Math.abs(g[0]) <= 90 && Math.abs(g[1]) <= 180;
const zoomCarte = (lat, largeur, km = 5) => Math.max(3, Math.min(18, Math.round(Math.log2(156543.03 * Math.cos(lat * Math.PI / 180) * largeur / (km * 1000)))));
console.assert(zoomCarte(0, 343) === 13 && zoomCarte(48.7, 343) === 13 && zoomCarte(67.6, 343) === 12 && zoomCarte(89.99, 343) === 3, 'carte : niveau de zoom pour 5 km');
function apercu(c) {
  const lieu = typeof c?.lieu === 'string' ? c.lieu.trim().slice(0, 200) : '', g = gpsOk(c?.gps) ? c.gps : null;
  if (!lieu && !g) return '';
  const z = g ? zoomCarte(g[0], Math.min(innerWidth, 430) - 32) : 13;
  return `<div class="card plan"><iframe title="${esc('Carte : ' + (lieu || g.join(', ')))}" loading="lazy" referrerpolicy="no-referrer" src="https://www.google.com/maps?q=${encodeURIComponent(lieu || g.join(','))}&z=${z}&output=embed"></iframe><p class="hors">Carte indisponible hors connexion.</p></div>`;
}
const titreBloc = b => `<h2>${Object.hasOwn(ICONES, b.icone) ? svg(b.icone) : ''}${esc(b.titre)}</h2>`;
function bloc(b) {
  const corps = apercu(b.carte) + (Object.hasOwn(BLOCS, b.type) ? BLOCS[b.type] : BLOCS.texte)(b), pied = b.pied ? `<p class="foot">${esc(b.pied)}</p>` : '';
  if (b.pliable) return `<section${id(b)} data-avant><details open><summary>${titreBloc(b)}</summary>${corps}${pied}</details></section>`;
  return `<section${id(b)}>${b.titre ? titreBloc(b) : ''}${corps}${pied}</section>`;
}

// Programme: one card per day of the stay, dated from "debut". Days not marked "fixe" can swap activities.
function programme(jours) {
  const mobile = i => jours[i] && !jours[i].fixe;
  return `<ol class="days">${jours.map((j, i) => {
    const haut = mobile(i) && mobile(i - 1), bas = mobile(i) && mobile(i + 1);
    return `<li class="card" id="jour-${i + 1}" data-day="${i + 1}">
      <p class="k">J${i + 1} · ${esc(dateJour(i).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }))}</p>
      <div class="act${j.fixe ? ' fixe' : ''}" data-act="${esc(j.id || 'jour' + (i + 1))}"><h3>${esc(j.titre)}</h3>${lignes(j.lignes)}</div>
      <label class="note">Note<textarea id="note-j${i + 1}" rows="1"></textarea></label>
      <div class="move">${haut ? '<button type="button" data-dir="-1">↑ Veille</button>' : ''}${bas ? '<button type="button" data-dir="1">↓ Lendemain</button>' : ''}</div></li>`;
  }).join('')}</ol>`;
}

// Timeline of a travel day, height proportional to time (36 px an hour). Times carry their UTC offset.
const COLORS = { train: '#34c759', vtc: '#ff9500', taxi: '#ff9500', voiture: '#ff9500', hotel: '#5856d6', avion: '#0a84ff', bus: '#30b0c7', bateau: '#30b0c7', attente: '#8e8e93', pied: '#a2845e', reveil: '#ff2d55' };
function frise(etapes) {
  if (!etapes.length) return '';
  const t = s => Date.parse(s), t0 = Math.min(...etapes.map(e => t(e.debut))), t1 = Math.max(...etapes.map(e => t(e.fin)));
  const hours = ms => ms / 3600000, H = 36, MIN = 22;
  // A step shorter than one readable line is drawn MIN px tall; everything after it moves down by the extra.
  const grow = etapes.map(e => [t(e.debut), Math.max(0, MIN - hours(t(e.fin) - t(e.debut)) * H)]);
  const shift = at => grow.reduce((sum, [start, extra]) => sum + (start < at ? extra : 0), 0);
  const seg = e => {
    const h = Math.max(hours(t(e.fin) - t(e.debut)) * H, MIN), tag = e.lien ? `a href="${esc(lienSur(e.lien))}"` : 'div';
    return `<${tag} class="seg${h < 40 ? ' court' : ''}" style="--c:${Object.hasOwn(COLORS, e.type) ? COLORS[e.type] : '#8e8e93'};top:${hours(t(e.debut) - t0) * H + shift(t(e.debut))}px;height:${h}px"><b>${esc(e.titre)}</b>${h >= 40 ? esc(e.detail) : ''}</${tag.split(' ')[0]}>`;
  };
  return `<div class="tl" style="height:${hours(t1 - t0) * H + shift(Infinity) + 16}px;--h:${H}px"><div class="lane">${etapes.map(seg).join('')}</div></div>`;
}
console.assert((IOS ? /apps\.apple\.com\/fr\/app\/id1"/ : /details\?id=a\.b"/).test(attrsLien({ app: 'a.b', ios: 'https://apps.apple.com/fr/app/id1' })) && /href="https:\/\/a\.example" data-app="a\.b"/.test(attrsLien({ lien: 'https://a.example', app: 'a.b' })), 'lien vers la boutique');
console.assert(/^<svg style="color:#0a84ff"/.test(iconeMode({ k: 'Vol aller' })) && /^<svg style="color:#ff9500"/.test(iconeMode({ mode: 'taxi' })) && iconeMode({ k: 'Navette' }) === ''
  && /<h2><svg/.test(bloc({ titre: 'Aller', icone: 'aller' })) && /<h2>Aller/.test(bloc({ titre: 'Aller', icone: 'inconnue' }))
  && /carte-adaptee/.test(bloc({ type: 'carte-zoom', adaptee: true, src: 'https://a.example/' })) && !/data-zoom|carte-wrap/.test(bloc({ type: 'carte-zoom', adaptee: true, src: 'https://a.example/' })) && /about:blank/.test(bloc({ type: 'carte-zoom', adaptee: true, src: 'javascript:1' })), 'icônes des titres et carte adaptée');
console.assert(/height:72px/.test(frise([{ type: 'train', debut: '2027-02-12T17:08+01:00', fin: '2027-02-12T19:08+01:00', titre: 'x' }])), 'frise : 2 h devraient faire 72 px');

// Header of every page: the trip's photos and title.
function entete() {
  const photos = (V.photos || []).filter(p => imageSure(p.src));
  return `<header class="hero${photos.length ? '' : ' sans-photo'}">
    ${photos.map((p, i) => `<img${i ? '' : ' class="on"'} src="${esc(imageSure(p.src))}" alt="${esc(p.alt || '')}">`).join('')}
    <div class="hero-t"><h1>${esc(V.titre)}</h1>${V.sousTitre ? `<p class="sub">${esc(V.sousTitre)}</p>` : ''}</div>
    ${photos.length > 1 ? '<button type="button" id="hero-pause" aria-label="Mettre les photos en pause">❚❚</button>' : ''}
  </header>`;
}
// Home screen: countdown, today's activity, weather, then the first tab's own blocks.
function accueil() {
  const m = V.meteo;
  return `<div class="card"><p class="count" id="count"></p><p id="status"></p><p class="d" id="clock"></p>${(({ n, noms }) => n ? `<p class="d">${n} voyageur${n > 1 ? 's' : ''}${noms.length ? ' : ' + esc(noms.join(', ')) : ''}</p>` : '')(voyageurs())}</div>
  <div class="card" id="aujourdhui" hidden></div>
  ${m ? `<div class="card" id="meteo">
    <p class="k" id="meteo-titre"></p><div class="week" id="meteo-jours"></div>
    ${m.aurores ? `<p class="k" id="aurores-titre"></p><div class="week" id="aurores-jours"></div>
    <p class="d"><i class="mk ok">✓</i> plus de 80 % et nuit dégagée · <i class="mk moyen">✓</i> plus de 50 % et nuit dégagée · <i class="mk non">✕</i> nuit couverte. Nuit dégagée : moins de 40 % de nuages de 20 h à 2 h. Pas de repère tant que la nuit n'est pas prévue.</p>
    ${m.aurores.note ? `<p class="d">${esc(m.aurores.note)}</p>` : ''}` : ''}
    <button type="button" class="tint" id="meteo-ici">Météo à ma position</button>
    <p class="d" id="meteo-ici-res" aria-live="polite"></p>
    <p><a href="https://www.google.com/search?q=${encodeURIComponent('météo ' + (m.lieu || V.titre))}" data-sheet="meteo">Prévisions météo</a>${m.aurores ? ' · <a href="https://www.swpc.noaa.gov/products/aurora-30-minute-forecast" data-sheet="aurores">Prévision d\'aurores</a>' : ''}</p>
  </div>` : ''}`;
}
// Links the traveller adds on this phone (a photo album, a shared document...), kept with the trip's entries under "b-liens".
const mesLiens = () => { try { const l = JSON.parse(store.get(P + 'b-liens')); return Array.isArray(l) ? l.filter(x => x && typeof x.texte === 'string' && /^https:\/\//i.test(x.lien)).slice(0, 30) : []; } catch { return []; } };
// Links of the whole trip given by the file ("liens" at its root), shown before the traveller's own.
const liensFichier = () => (Array.isArray(V?.liens) ? V.liens : []).filter(x => x && typeof x.texte === 'string' && /^https:\/\//i.test(x.lien));
// Two links nearly every trip wants: asked for until one of the links above looks like it.
const LIENS_CONSEILLES = [
  { nom: 'Dépenses du voyage', ex: 'https://tricount.com/…', re: /tricount|splitwise|d[ée]penses?/i, applis: ['tricount', 'splitwise'], d: 'Qui a payé quoi : créez le groupe dans Tricount ou Splitwise, puis collez ici son lien de partage.' },
  { nom: 'Album photo du voyage', ex: 'https://photos.app.goo.gl/…', re: /photo|album/i, applis: ['google-photos'], d: 'Les photos de tous au même endroit : créez un album partagé, dans Google Photos par exemple, puis collez ici son lien.' },
];
const liensManquants = l => LIENS_CONSEILLES.filter(c => !l.some(x => c.re.test(x.texte + ' ' + x.lien)));
console.assert(liensManquants([]).length === 2 && liensManquants([{ texte: 'Comptes', lien: 'https://tricount.com/abc' }]).map(c => c.nom).join() === 'Album photo du voyage' && liensManquants([{ texte: 'Dépenses', lien: 'https://a.fr' }, { texte: 'x', lien: 'https://photos.app.goo.gl/a' }]).length === 0, 'liens conseillés');
const dateVersion = d => isNaN(Date.parse(d)) ? '?' : new Date(d).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
// The user's own links on the home tab; the trips on this phone, import, export, QR codes and the app on the settings tab (alone when there is no trip).
const jourFr = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }); };
const liensPerso = () => `<h2 id="mes-liens">Mes liens</h2>
  ${(m => m.length ? `<ul class="list" style="margin-bottom:8px">${m.map(c => `<li class="tap"><a href="#" data-lien-conseille="${esc(c.nom)}">${kk('À ajouter')}${esc(c.nom)}${chev('›')}</a>${dd(c.d)}${applis({ applis: c.applis })}</li>`).join('')}</ul>` : '')(liensManquants([...liensFichier(), ...mesLiens()]))}
  <div class="card">${liens([...liensFichier(), ...mesLiens()])}<button type="button" class="tint" id="lien-gerer">Ajouter ou retirer un lien</button>
    <p class="d">Un document partagé, une liste, un groupe de discussion… Le lien ajouté ici reste sur ce téléphone et part avec vos saisies quand vous partagez le voyage.</p></div>`;
// Not opened from the home screen yet: how to install it, which is also what keeps it working without network.
const installee = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const COMMENT_INSTALLER = `<p class="d">Android (Chrome) : menu ⋮, puis « Installer l'appli » ou « Ajouter à l'écran d'accueil ». iPhone (Safari) : bouton Partager, puis « Sur l'écran d'accueil ».</p>`;
const parametres = () => `${V ? `<h2 id="mes-voyages">Mes voyages</h2>
  <ul class="list">${voyages().map(v => `<li class="tap voyage"><a href="#" data-voyage="${esc(idVoyage(v))}"${v === V || idVoyage(v) === idVoyage(V) ? ' aria-current="true"' : ''}>${kk(`Du ${jourFr(v.debut)} au ${jourFr(v.fin)}` + (idVoyage(v) === idVoyage(V) ? ' · affiché' : ''))}${esc(v.titre)}</a><button type="button" data-supprimer="${esc(idVoyage(v))}" aria-label="Supprimer ${esc(v.titre)}">Supprimer</button></li>`).join('')}</ul>` : ''}
  <h2>${V ? 'Ajouter ou partager' : 'Ajouter un voyage'}</h2>
  <div class="card">
    <p class="d" style="margin-top:0">Chaque voyage (dates, trajets, hébergement, programme, contacts) vient d'un fichier JSON. Vous pouvez en garder plusieurs sur ce téléphone, chacun avec ses notes et ses cases cochées. Importer un voyage déjà présent le met à jour sans toucher à vos saisies.</p>
    <label class="tint" id="voyage-import" style="display:flex;align-items:center;justify-content:center;cursor:pointer">Importer un voyage (fichier JSON)<input type="file" accept="application/json,.json" hidden></label>
    ${V ? '' : '<button type="button" class="tint" id="qr-lire">Recevoir un voyage par QR code</button><button type="button" class="tint" id="voyage-exemple">Essayer avec un exemple</button>'}
    <p class="d" id="voyage-etat" aria-live="polite"></p>
    ${V ? `<p class="d">Pour donner « ${esc(V.titre)} » à quelqu'un, avec vos notes, cases cochées, horaires, chambres et Wi-Fi : affichez les QR codes ; sur l'autre téléphone, touchez « Lire un QR code ». Ce voyage s'y ajoute ; s'il y était déjà, il est remplacé, avec ses saisies. Ses autres voyages ne changent pas.</p>
    <div class="move"><button type="button" id="qr-montrer">Afficher les QR codes</button><button type="button" id="qr-lire">Lire un QR code</button></div>
    <button type="button" class="tint" id="voyage-export">Exporter « ${esc(V.titre)} » (fichier JSON)</button>
    <button type="button" class="tint" id="voyage-agenda">Mettre le voyage dans l'agenda</button>
    <p class="d">Crée un fichier d'agenda (.ics) avec chaque étape des trajets et chaque jour du programme. Ouvrez-le avec Google Agenda pour tout ajouter d'un coup.</p>` : ''}
  </div>
  <h2>Applis du téléphone</h2>
  <div class="card"><p class="d" style="margin-top:0">Indiquez les applis que vous n'avez pas : le carnet ne proposera que les autres, dans tous les voyages.</p>
    <button type="button" class="tint" id="applis-choisir">Choisir mes applis</button></div>
  <h2>Appli</h2>
  <div class="card"><p style="margin-top:0">Version ${APP.version} du ${esc(dateVersion(APP.date))}</p>
    ${installee ? '' : COMMENT_INSTALLER}
    <p class="d" id="maj-etat" aria-live="polite"></p>
    <button type="button" class="tint" id="maj">Chercher une mise à jour</button>
    <div class="move"><button type="button" id="appli-partager">Partager l'appli</button><button type="button" data-qr="${esc(URL_APPLI)}">QR code de l'appli</button></div>
    <p class="d">Pour l'installer sur un autre téléphone. Le lien ne contient aucun voyage : chacun importe ensuite son fichier.</p></div>`;

function rendre() {
  const app = document.getElementById('app'), nav = document.getElementById('tabbar');
  if (!V) {
    document.title = 'Carnet de voyage';
    app.innerHTML = `<section class="panel" id="resume"><h1>Carnet de voyage</h1><p class="sub">Aucun voyage sur ce téléphone pour l'instant. Le voyage vient de la personne qui l'organise : elle vous envoie son fichier (par message ou par mail), ou vous le transmet par QR code depuis son téléphone. Pour voir à quoi ça ressemble, essayez l'exemple.</p>
      ${installee ? '' : `<h2>D'abord, installer l'appli</h2><div class="card"><p style="margin-top:0">Ajoutez-la à l'écran d'accueil avant d'importer le voyage : elle s'ouvre alors comme une appli et marche sans réseau. Sur iPhone, un voyage importé dans Safari ne se retrouve pas dans l'appli installée.</p>${COMMENT_INSTALLER}</div>`}
      ${parametres()}</section>`;
    nav.hidden = true;
    return;
  }
  document.title = V.titre;
  // The "info" tab (contacts, useful numbers) opens from the top left of every page, the settings from the top right: neither is in the bar.
  // Five tabs at most in the bar; past that, the first four and "Plus", a small menu just above it with the others.
  // shortcut: counts the tabs hidden after departure (avantDepartSeulement) too; count only the visible ones if a trip needs it.
  const info = V.onglets.find(o => o !== V.onglets[0] && o.id === 'info'), bas = V.onglets.filter(o => o !== info);
  const plein = bas.length > 5, barre = plein ? bas.slice(0, 4) : bas, reste = plein ? bas.slice(4) : [];
  const avant = o => o.avantDepartSeulement ? ' data-avant-seulement' : '';
  app.innerHTML = `<div class="boutons-haut">${info ? `<a class="bouton-haut gauche" href="#info" aria-label="${esc(info.titre)}">${svg(info.icone)}</a>` : ''}<a class="bouton-haut droite" href="#parametres" aria-label="Paramètres">${svg('reglages')}</a></div>` + entete()
    + V.onglets.map((o, i) => `<section class="panel" id="${esc(o.id)}">
    ${i === 0 ? accueil() : `<h1>${esc(o.titre)}</h1>`}${o.sous ? `<p class="sub">${esc(o.sous)}</p>` : ''}
    ${o.blocs.map(bloc).join('')}${i === 0 ? liensPerso() : ''}</section>`).join('')
    + `<section class="panel" id="parametres"><h1>Paramètres</h1>${parametres()}</section>`
    + (V.source ? `<p class="foot" style="margin-top:20px">${esc(V.source)} Les cases cochées et les notes restent sur ce téléphone.</p>` : '');
  // data-aussi: the panels during which "Plus" is the current tab.
  nav.innerHTML = barre.map(o => `<a class="tab" href="#${esc(o.id)}"${avant(o)}>${svg(o.icone)}${esc(o.titre)}</a>`).join('')
    + (plein ? `<button type="button" class="tab" popovertarget="plus-menu" data-aussi="${reste.map(o => esc(o.id)).join(' ')}">${svg('plus')}Plus</button>
      <div class="plus-menu" id="plus-menu" popover><ul class="list liste-icones">${reste.map(o => `<li class="tap"${avant(o)}><a href="#${esc(o.id)}">${svg(o.icone)}${esc(o.titre)}</a></li>`).join('')}</ul></div>` : '');
  nav.hidden = false;
}
rendre();
const $ = s => document.querySelector(s);

// ---- Countdown, today, clock ----
function titreJour(d) {
  const li = document.getElementById('jour-' + d);
  if (!li) return 'Jour ' + d;
  const start = li.querySelector('[id^="debut-"]')?.value;
  return li.querySelector('h3').textContent + (start ? ` à ${start.replace(':', ' h ')}` : '');
}
function refresh() {
  if (!V) return;
  const s = tripState(), st = V.statut || {}, count = $('#count'), status = $('#status');
  document.querySelectorAll('.days > li').forEach(li => li.classList.toggle('today', s.phase === 'during' && +li.dataset.day === s.day));
  renderToday(s.phase === 'during' ? s.day : 0);
  // Tabs only useful before leaving (the packing list) go away once on the way.
  document.querySelectorAll('[data-avant-seulement]').forEach(t => t.hidden = s.phase !== 'before');
  if (s.phase === 'before') {
    const avant = $('[data-avant]'), left = avant ? avant.querySelectorAll('input:not(:checked)').length : 0;
    count.innerHTML = s.days > 0 ? `<strong>J-${s.days}</strong> avant le départ` : s.days === 0 ? '<strong>Jour J</strong> c\'est le départ' : '<strong>En route</strong>';
    status.innerHTML = esc((s.days <= 0 && st.jourDepart) || st.avant || '') + ' ' + (!avant ? '' : left
      ? `<a href="#${esc(avant.id)}">${left} chose${left > 1 ? 's' : ''} à faire avant</a>.` : 'Tout est prêt.');
  } else if (s.phase === 'during') {
    count.innerHTML = `<strong>Jour ${s.day}</strong> sur ${nbJours()}`;
    status.innerHTML = `<a href="#jour-${s.day}">${esc(titreJour(s.day))}</a>.` + (s.day < nbJours() ? ` Demain : ${esc(titreJour(s.day + 1))}.` : '');
  } else {
    count.innerHTML = `<strong>${esc(st.apres?.titre || 'Bon retour')}</strong>`;
    status.textContent = st.apres?.texte || 'Voyage terminé.';
  }
}
// Home screen during the trip: today's activity in full (date, title, hours, text, note). 0 hides it.
function renderToday(day) {
  const card = $('#aujourdhui'), li = document.getElementById('jour-' + day);
  card.hidden = !li;
  if (!li) return;
  const act = li.querySelector('.act');
  const start = act.querySelector('[id^="debut-"]')?.value, end = act.querySelector('[id^="fin-"]')?.value;
  const txt = act.querySelector('.txt') || act, note = li.querySelector('textarea')?.value.trim();
  const p = (cls, text) => { const e = document.createElement(cls === 'h3' ? 'h3' : 'p'); if (cls !== 'h3') e.className = cls; e.textContent = text; return e; };
  const go = document.createElement('p');
  go.innerHTML = `<a href="#jour-${day}">Voir dans le programme</a>`;
  card.replaceChildren(
    p('k', `Aujourd'hui · ${li.querySelector('.k').textContent}`),
    p('h3', act.querySelector('h3').textContent),
    ...(start || end ? [p('d', [start && `De ${start.replace(':', ' h ')}`, end && `jusqu'à ${end.replace(':', ' h ')}`].filter(Boolean).join(' '))] : []),
    p('txt', txt.innerText.trim()),
    ...(note ? [p('d', 'Note : ' + note)] : []),
    go);
}
// Minutes between the destination's clock and the phone's.
function decalage(tz, now = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(now);
  const g = t => +p.find(x => x.type === t).value;
  return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes())) / 60000);
}
console.assert(decalage('UTC') === new Date().getTimezoneOffset(), 'heure : décalage');
// The time in a zone, said from where the phone is. Once there (the phone is on that zone's time), the useful hour
// is the one at home: "fuseauDepart".
function direHeure(tz, now = new Date()) {
  const dm = decalage(tz, now), h = Math.abs(dm) / 60;
  const hm = z => new Intl.DateTimeFormat('fr-FR', { timeZone: z, hour: 'numeric', minute: '2-digit' }).format(now).replace(':', ' h ');
  if (dm === 0 && V.fuseauDepart && decalage(V.fuseauDepart, now) !== 0) return `Ici, il est ${hm(tz)}. À la maison, il est ${hm(V.fuseauDepart)}.`;
  return `Là-bas, il est ${hm(tz)}, ` + (dm === 0 ? 'la même heure qu\'ici.' : `${String(h).replace('.', ',')} heure${h > 1 ? 's' : ''} de ${dm > 0 ? 'plus' : 'moins'} qu'ici.`);
}
// A clock in a list line: the plain time there and the gap with the phone, so the home country and each visited
// country can sit side by side whatever side of the trip the phone is on.
function heureLigne(tz, now = new Date()) {
  const dm = decalage(tz, now), h = Math.abs(dm) / 60;
  return new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(now).replace(':', ' h ')
    + (dm === 0 ? ', l\'heure de ce téléphone.' : `, ${String(h).replace('.', ',')} heure${h > 1 ? 's' : ''} de ${dm > 0 ? 'plus' : 'moins'} qu'ici.`);
}
console.assert(/^\d{1,2} h \d\d, l'heure de ce téléphone\.$/.test(heureLigne(Intl.DateTimeFormat().resolvedOptions().timeZone)), 'heure : ligne d\'horloge');
function tick() {
  // An unknown zone in a list line hides that clock instead of stopping the page.
  document.querySelectorAll('.horloge').forEach(el => { try { el.textContent = heureLigne(el.dataset.fuseau); } catch { el.hidden = true; } });
  const el = $('#clock');
  if (!el) return;
  if (!V.fuseau) { el.hidden = true; return; }
  el.textContent = direHeure(V.fuseau);
}

// ---- Programme: editable titles and texts, start/end times, swapping days ----
document.querySelectorAll('.days .act').forEach(act => {
  const name = act.dataset.act, h = act.querySelector('h3'), txt = document.createElement('div');
  txt.className = 'txt';
  txt.append(...[...act.children].filter(c => c !== h));
  act.append(txt);
  h.insertAdjacentHTML('afterend', `<div class="hours"><label>Début<input type="time" id="debut-${esc(name)}"></label><label>Fin<input type="time" id="fin-${esc(name)}"></label></div>`);
  const t = store.get(P + 'titre-' + name), x = store.get(P + 'texte-' + name);
  if (t) h.textContent = t;
  if (x) txt.innerText = x;
  h.addEventListener('input', () => { store.set(P + 'titre-' + name, h.textContent.trim()); refresh(); });
  txt.addEventListener('input', () => store.set(P + 'texte-' + name, txt.innerText.trim()));
});
document.querySelectorAll('.days > li .move').forEach(row => row.insertAdjacentHTML('beforeend', '<button type="button" class="edit" aria-pressed="false">Modifier</button>'));
function setEdit(li, on) {
  const act = li.querySelector('.act'), btn = li.querySelector('.edit');
  act.querySelectorAll('h3, .txt').forEach(el => {
    el.contentEditable = on ? 'plaintext-only' : 'false';
    if (on && el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'; // shortcut: older browsers keep pasted formatting
  });
  btn.textContent = on ? 'Terminer' : 'Modifier';
  btn.setAttribute('aria-pressed', on);
  if (on) act.querySelector('h3').focus();
}
document.querySelector('.days')?.addEventListener('click', e => {
  const btn = e.target.closest('.edit');
  if (btn) setEdit(btn.closest('li'), btn.getAttribute('aria-pressed') !== 'true');
});

// Ticks, times and notes save as they change and come back on the next visit.
document.querySelectorAll('input[type=checkbox][id], input[type=time][id], textarea[id]').forEach(el => {
  const key = P + el.id, saved = store.get(key), box = el.type === 'checkbox';
  if (saved !== null) { if (box) el.checked = saved === '1'; else el.value = saved; }
  // Checkboxes save on 'change', which every Android browser fires; other fields on each keystroke.
  el.addEventListener(box ? 'change' : 'input', () => { store.set(key, box ? (el.checked ? '1' : '0') : el.value); refresh(); });
});

// Activities of the days not marked "fixe" can swap dates; the order is saved, dates and notes stay put.
const ORDER_KEY = P + 'ordre';
const slots = () => [...document.querySelectorAll('.days > li')].filter(li => !li.querySelector('.act.fixe'));
const acts = () => slots().map(li => li.querySelector('.act').dataset.act);
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const defaultOrder = acts();
try {
  const saved = JSON.parse(store.get(ORDER_KEY));
  if (Array.isArray(saved) && sameSet(saved, defaultOrder)) {
    const pris = saved.map(n => document.querySelector(`.days .act[data-act="${CSS.escape(n)}"]`));
    slots().forEach((li, i) => li.querySelector('.k').after(pris[i]));
  }
} catch {}
document.querySelector('.days')?.addEventListener('click', e => {
  const btn = e.target.closest('.move button[data-dir]');
  if (!btn) return;
  const li = btn.closest('li'), other = document.getElementById('jour-' + (+li.dataset.day + +btn.dataset.dir));
  setEdit(li, false); setEdit(other, false);
  const a = li.querySelector('.act'), b = other.querySelector('.act');
  li.querySelector('.k').after(b);
  other.querySelector('.k').after(a);
  [a, b].forEach(x => { x.classList.remove('moved'); void x.offsetWidth; x.classList.add('moved'); });
  store.set(ORDER_KEY, JSON.stringify(acts()));
  refresh();
  other.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});

// ---- Weather and auroras at the destination ("meteo" in the trip file), from Open-Meteo (free, no key) ----
// Until "joursAvant" days before the stay, the strips show the current week; then the first 7 days of the stay,
// with the usual temperatures ("normale", in grey) for days not forecast yet (the forecast reaches 16 days).
const minus = n => String(+n).replace('-', '−');   // +n: a value from the trip file is never trusted as text
const isoJour = d => d.toLocaleDateString('sv');   // YYYY-MM-DD in the phone's time zone
const enSejour = (now = new Date()) => aujourdhuiN(now) >= jourN(V.debut) - (V.meteo.joursAvant ?? 14);
function joursMeteo(now = new Date()) {
  const debut = enSejour(now) ? dateJour(0) : now;
  return Array.from({ length: 7 }, (_, i) => new Date(debut.getFullYear(), debut.getMonth(), debut.getDate() + i));
}
const court = d => `${d.toLocaleDateString('fr-FR', { weekday: 'short' })}<br>${d.getDate()}`;
function renderMeteo(daily, now = new Date()) {
  const jours = joursMeteo(now), sejour = enSejour(now), lieu = V.meteo.lieu || V.titre;
  $('#meteo-jours').innerHTML = jours.map(d => {
    const i = daily ? daily.time.indexOf(isoJour(d)) : -1, ok = i >= 0 && daily.temperature_2m_max[i] != null;
    const [max, min] = ok ? [daily.temperature_2m_max[i], daily.temperature_2m_min[i]].map(Math.round) : sejour && Array.isArray(V.meteo.normale) ? V.meteo.normale : [null, null];
    const t = v => v == null ? '–' : minus(v) + '°';
    return `<div${ok ? '' : ' class="normale"'}>${court(d)}<b>${t(max)}</b>${t(min)}</div>`;
  }).join('');
  $('#meteo-titre').textContent = sejour
    ? `Météo du séjour à ${lieu}, maximum et minimum` + ($('#meteo-jours .normale') ? ' (en gris : pas encore prévu)' : '')
    : `Météo à ${lieu} cette semaine, maximum et minimum. Celle du séjour à partir du ${dateJour(-(V.meteo.joursAvant ?? 14)).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}.`;
  markToday();
}
// Under each aurora %: green tick if > 80 % and a clear night, orange tick if > 50 % and clear, red cross if cloudy.
// A night counts as clear when mean cloud cover from 20:00 to 02:00 stays under NUIT_CLAIRE %.
const NUIT_CLAIRE = 40;
function marqueAurore(p, nuages) {
  if (nuages == null) return '';
  if (nuages >= NUIT_CLAIRE) return '<i class="mk non" title="Nuit couverte">✕</i>';
  if (p > 80) return '<i class="mk ok" title="Nuit dégagée, fortes chances">✓</i>';
  if (p > 50) return '<i class="mk moyen" title="Nuit dégagée, chances moyennes">✓</i>';
  return '';
}
console.assert(marqueAurore(90, 10).includes('ok') && marqueAurore(81, 39).includes('ok') && marqueAurore(80, 10).includes('moyen')
  && marqueAurore(60, 10).includes('moyen') && marqueAurore(50, 10) === '' && marqueAurore(95, 40).includes('non')
  && marqueAurore(95, null) === '', 'aurores : règle des repères');
// Mean cloud cover of the night starting on day `iso`, 20:00 to 02:00; null when not forecast yet.
function nuit(hourly, iso) {
  const soir = hourly ? hourly.time.indexOf(iso + 'T20:00') : -1;
  const h = soir < 0 ? [] : hourly.cloud_cover.slice(soir, soir + 7).filter(v => v != null);
  return h.length < 4 ? null : Math.round(h.reduce((a, b) => a + b, 0) / h.length);
}
console.assert(nuit({ time: Array.from({ length: 7 }, (_, i) => `2027-02-13T${20 + i}:00`), cloud_cover: [0, 10, 20, 30, 40, 50, 60] }, '2027-02-13') === 30
  && nuit({ time: ['2027-02-13T20:00'], cloud_cover: [5] }, '2027-02-13') === null && nuit(null, '2027-02-13') === null, 'aurores : moyenne de la nuit');
function renderAurores(hourly, now = new Date()) {
  const a = V.meteo.aurores, p = i => Array.isArray(a.pourcent) ? a.pourcent[i] ?? 0 : a.pourcent ?? 0;
  $('#aurores-jours').innerHTML = joursMeteo(now).map((d, i) => `<div>${court(d)}<b>${+p(i) || 0} %</b>${marqueAurore(p(i), nuit(hourly, isoJour(d)))}</div>`).join('');
  $('#aurores-titre').textContent = (enSejour(now) ? 'Aurores pendant le séjour' : 'Aurores cette semaine') + " : chance d'en voir par nuit dégagée";
}
const METEO_KEY = cache(V ? idVoyage(V) : '') + 'ciel';   // last forecast, shown offline; not copied by the QR code
async function meteoLieu() {
  const m = V.meteo, tz = encodeURIComponent(V.fuseau || 'auto');
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${+m.lat}&longitude=${+m.lon}&daily=temperature_2m_max,temperature_2m_min${m.aurores ? '&hourly=cloud_cover' : ''}&timezone=${tz}&forecast_days=16`);
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
function renderCiel(data, now = new Date()) {
  if (!V?.meteo) return;
  renderMeteo(data && data.daily, now);
  if (V.meteo.aurores) renderAurores(data && data.hourly, now);
}
// Weather where we stand: phone position -> Open-Meteo. Coordinates rounded to ~1 km.
const ciel = c => c === 0 ? 'ciel clair' : c <= 3 ? 'nuageux' : c <= 48 ? 'brouillard' : c <= 57 ? 'bruine' : c <= 67 ? 'pluie'
  : c <= 77 ? 'neige' : c <= 82 ? 'averses' : c <= 86 ? 'averses de neige' : 'orage';
console.assert(ciel(0) === 'ciel clair' && ciel(2) === 'nuageux' && ciel(73) === 'neige' && ciel(85) === 'averses de neige', 'météo : codes du ciel');
async function meteoAt(la, lo) {
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&current=temperature_2m,weather_code&daily=temperature_2m_min,temperature_2m_max&timezone=auto&forecast_days=1`);
  if (!r.ok) throw new Error(r.status);
  const d = await r.json(), t = v => minus(Math.round(v));
  return `Ici : ${t(d.current.temperature_2m)} °C, ${ciel(d.current.weather_code)}. Aujourd'hui de ${t(d.daily.temperature_2m_min[0])}° à ${t(d.daily.temperature_2m_max[0])}°.`;
}
$('#meteo-ici')?.addEventListener('click', () => {
  const out = $('#meteo-ici-res');
  if (!navigator.geolocation) { out.textContent = 'Ce navigateur ne donne pas la position.'; return; }
  out.textContent = 'Recherche de ta position…';
  navigator.geolocation.getCurrentPosition(async p => {
    const la = p.coords.latitude.toFixed(2), lo = p.coords.longitude.toFixed(2);
    try { out.textContent = await meteoAt(la, lo); }
    catch { out.innerHTML = `Météo en direct indisponible ici. <a href="https://www.windy.com/?${la},${lo},10">Ouvrir la météo à ta position</a>`; }
  }, () => { out.textContent = 'Position refusée ou introuvable : autorise la localisation pour cette appli dans Chrome.'; },
  { timeout: 15000, maximumAge: 600000 });
});
function markToday() {
  const s = V && tripState();
  document.querySelectorAll('.week').forEach(w => [...w.children].forEach((c, i) =>
    c.classList.toggle('today', s?.phase === 'during' && s.day === i + 1)));
}

// Header carousel: one photo every 6 s, paused by the button or by reduced motion.
const heroImgs = [...document.querySelectorAll('.hero img')], pauseBtn = $('#hero-pause');
let heroIdx = 0, heroTimer = null;
function heroPlay(on) {
  clearInterval(heroTimer);
  heroTimer = on ? setInterval(() => {
    heroImgs[heroIdx].classList.remove('on');
    heroIdx = (heroIdx + 1) % heroImgs.length;
    heroImgs[heroIdx].classList.add('on');
  }, 6000) : null;
  pauseBtn.textContent = on ? '❚❚' : '▶';
  pauseBtn.setAttribute('aria-label', on ? 'Mettre les photos en pause' : 'Faire défiler les photos');
}
if (pauseBtn) { pauseBtn.addEventListener('click', () => heroPlay(!heroTimer)); heroPlay(!matchMedia('(prefers-reduced-motion: reduce)').matches); }

// ---- Zoomable map ("carte-zoom" block): drawn wide, scaled with a CSS transform, reopens on the last framing ----
const ZOOMS = [0.2, 0.35, 0.6, 1], CADRAGE_KEY = cache(V ? idVoyage(V) : '') + 'carte', wrap = $('#carte-wrap');
let zi = 1;
function zoomer(i) {
  zi = Math.min(ZOOMS.length - 1, Math.max(0, i));
  // transform, not CSS zoom: under zoom, Chrome on Android tells the embedded page its frame is narrow, and the map draws tiny.
  const f = $('.carte-ski'), z = ZOOMS[zi];
  f.style.transform = `scale(${z})`;
  Object.assign(f.parentNode.style, { width: parseFloat(f.style.width) * z + 'px', height: parseFloat(f.style.height) * z + 'px' });
  document.querySelectorAll('[data-zoom]').forEach(x => x.disabled = (x.dataset.zoom < 0 && zi === 0) || (x.dataset.zoom > 0 && zi === ZOOMS.length - 1));
}
const centrerCarte = ([x, y]) => wrap.scrollTo(x * ZOOMS[zi] - wrap.clientWidth / 2, y * ZOOMS[zi] - wrap.clientHeight / 2);
const centreCarte = () => [Math.round((wrap.scrollLeft + wrap.clientWidth / 2) / ZOOMS[zi]), Math.round((wrap.scrollTop + wrap.clientHeight / 2) / ZOOMS[zi])];
const retenirCadrage = () => { if (wrap.clientWidth) store.set(CADRAGE_KEY, JSON.stringify({ zi, c: centreCarte() }), true); };
function cadrageInitial() {
  try { const s = JSON.parse(store.get(CADRAGE_KEY)); if (ZOOMS[s.zi] && s.c.length === 2) return s; } catch {}
  return { zi: 1, c: JSON.parse(wrap.closest('.carte-zoom').dataset.centre) };
}
if (wrap) {
  zoomer(zi);
  document.querySelectorAll('[data-zoom]').forEach(b => b.addEventListener('click', () => {
    const c = centreCarte(); zoomer(zi + +b.dataset.zoom); centrerCarte(c); retenirCadrage();
  }));
  let retenue;
  wrap.addEventListener('scroll', () => { clearTimeout(retenue); retenue = setTimeout(retenirCadrage, 300); });
}

// ---- Tabs: show the view that holds the link's target, then scroll to it ----
const panels = [...document.querySelectorAll('.panel')];
function show(hash) {
  const target = hash.length > 1 ? document.getElementById((h => { try { return decodeURIComponent(h); } catch { return h; } })(hash.slice(1))) : null;
  const panel = (target && target.closest('.panel')) || panels[0];
  panels.forEach(p => { p.hidden = p !== panel; });
  if (target) target.closest('details')?.setAttribute('open', '');
  // Images load when their tab opens; live ones (webcams) are asked fresh each time, past a long server cache.
  panel.querySelectorAll('img[data-src]').forEach(img => {
    if (img.dataset.src && (!img.getAttribute('src') || img.hasAttribute('data-rafraichir')))
      img.src = img.dataset.src + (img.hasAttribute('data-rafraichir') ? (img.dataset.src.includes('?') ? '&' : '?') + 't=' + Date.now() : '');
  });
  // A hidden box has no size: the map is framed once its tab is visible.
  if (wrap && panel.contains(wrap)) { const s = cadrageInitial(); zoomer(s.zi); centrerCarte(s.c); }
  document.querySelectorAll('.tab, .bouton-haut').forEach(t => {
    if (t.getAttribute('href') === '#' + panel.id || (t.dataset.aussi || '').split(' ').includes(panel.id)) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  if (target && target !== panel) target.scrollIntoView(); else scrollTo(0, 0);
}
addEventListener('hashchange', () => show(location.hash));
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]');
  if (a && a.getAttribute('href').length > 1) { show(a.getAttribute('href')); a.closest('[popover]')?.hidePopover(); }
});

// ---- Weather and aurora pages open in a sheet inside the app ----
const sheet = $('#sheet');
const SHEETS = () => {
  const m = V?.meteo || {}, pos = `lat=${+m.lat}&lon=${+m.lon}&detailLat=${+m.lat}&detailLon=${+m.lon}`;
  return {
    meteo: [`Météo à ${m.lieu || ''}`, `<iframe title="Prévisions météo" loading="lazy" src="https://embed.windy.com/embed2.html?${pos}&zoom=7&level=surface&overlay=temp&product=ecmwf&menu=&message=true&marker=true&calendar=now&type=map&location=coordinates&detail=true&metricWind=km%2Fh&metricTemp=%C2%B0C"></iframe>`],
    aurores: ['Prévision d\'aurores', `<img alt="Carte de l'ovale des aurores sur l'hémisphère nord, prévision NOAA des 30 prochaines minutes" src="https://services.swpc.noaa.gov/images/animations/ovation/north/latest.jpg?t=${Date.now()}">
      <p>Prévision NOAA pour les 30 prochaines minutes. Plus la zone verte ou rouge passe près de votre position, plus les chances sont fortes. Il faut aussi un ciel dégagé.</p>`],
  };
};
document.addEventListener('click', e => {
  const a = e.target.closest('[data-sheet]'), s = a && V?.meteo && SHEETS()[a.dataset.sheet];
  if (!s || !sheet.showModal) return; // shortcut: very old browsers, or no coordinates, just follow the link
  e.preventDefault();
  $('#sheet-titre').textContent = s[0];
  $('#sheet-corps').innerHTML = navigator.onLine === false ? '<p>Pas de réseau : la prévision s\'affichera une fois connecté.</p>' : s[1];
  sheet.showModal();
});
$('#sheet-fermer').addEventListener('click', () => sheet.close());
sheet.addEventListener('close', () => { $('#sheet-corps').replaceChildren(); camera?.getTracks().forEach(t => t.stop()); camera = null; ecranAllume?.release(); ecranAllume = null; });

// QR encoder (byte mode, level M then L), after Project Nayuki's public algorithm (ISO/IEC 18004).
const QR_ECC = { M: [0, [-1,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],
                       [-1,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49]],
                 L: [1, [-1,7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
                       [-1,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25]] };
const QR_ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
// Data bits before padding: alphanumeric mode (5.5 bits a character) when every character allows it, else byte mode.
function qrBits(bytes, ver) {
  const bits = [], put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  const c = bytes.map(b => QR_ALNUM.indexOf(String.fromCharCode(b)));
  if (bytes.length && c.every(x => x >= 0)) {
    put(2, 4); put(bytes.length, ver <= 9 ? 9 : ver <= 26 ? 11 : 13);
    for (let i = 0; i + 1 < c.length; i += 2) put(c[i] * 45 + c[i + 1], 11);
    if (c.length % 2) put(c[c.length - 1], 6);
  } else { put(4, 4); put(bytes.length, ver <= 9 ? 8 : 16); bytes.forEach(b => put(b, 8)); }
  return bits;
}
// The worked example of the standard: "HELLO WORLD" in alphanumeric mode.
console.assert(qrBits([...new TextEncoder().encode('HELLO WORLD')], 1).join('') === '0010' + '000001011' + '01100001011' + '01111000110' + '10001011100' + '10110111000' + '10011010100' + '001101'
  && qrBits([104, 105], 1).join('') === '0100' + '00000010' + '01101000' + '01101001', 'QR : modes alphanumérique et octets');
function qrEncode(bytes, niveaux = ['M', 'L']) {
  const rawModules = v => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; };
  const dataCw = (v, e) => Math.floor(rawModules(v) / 8) - QR_ECC[e][1][v] * QR_ECC[e][2][v];
  let ver, ecl;
  find: for (const e of niveaux) for (let v = 1; v <= 40; v++)
    if (qrBits(bytes, v).length <= dataCw(v, e) * 8) { ver = v; ecl = e; break find; }
  if (!ver) return null;
  // Data bits, terminator, then pad bytes.
  const bits = qrBits(bytes, ver), put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  const cap = dataCw(ver, ecl) * 8;
  put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
  for (let p = 0xEC; bits.length < cap; p ^= 0xEC ^ 0x11) put(p, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  // Reed-Solomon error correction, split into blocks and interleaved.
  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; };
  const nBlocks = QR_ECC[ecl][2][ver], eccLen = QR_ECC[ecl][1][ver], raw = Math.floor(rawModules(ver) / 8);
  const nShort = nBlocks - raw % nBlocks, shortLen = Math.floor(raw / nBlocks);
  const div = new Array(eccLen).fill(0); div[eccLen - 1] = 1;
  for (let i = 0, root = 1; i < eccLen; i++, root = mul(root, 2))
    for (let j = 0; j < eccLen; j++) { div[j] = mul(div[j], root); if (j + 1 < eccLen) div[j] ^= div[j + 1]; }
  const blocks = [];
  for (let i = 0, k = 0; i < nBlocks; i++) {
    const dat = data.slice(k, k += shortLen - eccLen + (i < nShort ? 0 : 1));
    const rem = new Array(eccLen).fill(0);
    dat.forEach(b => { const f = b ^ rem.shift(); rem.push(0); div.forEach((c, j) => rem[j] ^= mul(c, f)); });
    if (i < nShort) dat.push(0);
    blocks.push(dat.concat(rem));
  }
  const cw = [];
  for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - eccLen || j >= nShort) cw.push(b[i]); });
  // Module grid: function patterns first, then the codewords in the zigzag order.
  const size = ver * 4 + 17, mod = [], fn = [];
  for (let y = 0; y < size; y++) { mod.push(new Array(size).fill(false)); fn.push(new Array(size).fill(false)); }
  const set = (x, y, d) => { mod[y][x] = d; fn[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy;
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  const al = [];
  if (ver > 1) {
    const n = Math.floor(ver / 7) + 2, step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
    al.push(6); for (let p = size - 7; al.length < n; p -= step) al.splice(1, 0, p);
  }
  al.forEach((a, i) => al.forEach((b, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(a + dx, b + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const format = mask => {
    const d = QR_ECC[ecl][0] << 3 | mask; let r = d;
    for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const b = (d << 10 | r) ^ 0x5412, bit = i => ((b >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (ver >= 7) {
    let r = ver; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25);
    const b = ver << 12 | r;
    for (let i = 0; i < 18; i++) { const d = ((b >>> i) & 1) === 1, a = size - 11 + i % 3, c = Math.floor(i / 3); set(a, c, d); set(c, a, d); }
  }
  for (let right = size - 1, i = 0; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
      if (!fn[y][x] && i < cw.length * 8) { mod[y][x] = ((cw[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }
    }
  }
  // Masks: keep the one with the lowest penalty (runs, 2x2 blocks, dark balance).
  const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
  const applyMask = m => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[m](x, y)) mod[y][x] = !mod[y][x]; };
  const penalty = () => {
    let p = 0, dark = 0;
    for (let y = 0; y < size; y++) for (let pass = 0; pass < 2; pass++) {
      let run = 1;
      for (let x = 1; x <= size; x++) {
        const same = x < size && (pass ? mod[x][y] === mod[x - 1][y] : mod[y][x] === mod[y][x - 1]);
        if (same) run++; else { if (run >= 5) p += run - 2; run = 1; }
      }
    }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (mod[y][x]) dark++;
      if (x < size - 1 && y < size - 1 && mod[y][x] === mod[y][x + 1] && mod[y][x] === mod[y + 1][x] && mod[y][x] === mod[y + 1][x + 1]) p += 3;
    }
    return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  };
  let best = 0, bestP = Infinity;
  for (let m = 0; m < 8; m++) { applyMask(m); format(m); const p = penalty(); if (p < bestP) { best = m; bestP = p; } applyMask(m); }
  applyMask(best); format(best);
  return mod;
}
function qrSvg(mod) {
  const n = mod.length + 8; let d = '';
  mod.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x + 4} ${y + 4}h1v1h-1z`; }));
  return `<svg class="qr" viewBox="0 0 ${n} ${n}" role="img" aria-label="QR code du voyage" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
// Self-check: version 1-M for "HELLO" is 21 modules with the three finder patterns in place.
console.assert((m => m.length === 21 && m[0][0] && !m[1][1] && m[2][2] && m[0][20] && m[20][0] && !m[7][7])(qrEncode([...new TextEncoder().encode('HELLO')])), 'QR : motif de base faux');

// ---- Passing the trip to another phone with a stream of QR codes ----
// Payload: {voyage, saisies} as JSON, compressed (zlib format: its checksum refuses a payload rebuilt wrong), cut into
// blocks of BLOC bytes. The codes never repeat: each one carries about half of the blocks XORed together (a fountain
// code), so the other phone rebuilds the payload from about as many codes as there are blocks, whichever ones it
// catches. A missed code costs nothing.
// A code reads "CV3:<lot>:<s>/<L>:<base45>": s numbers the code, L is the length of the payload in bytes.
// 248 bytes a code: version 10, 57 modules, read from further away and faster than fewer, denser codes. base45 text
// (RFC 9285) fits the QR alphanumeric mode, and level L is enough from one screen to another.
// Both phones need this version of the app.
const BLOC = 248;
const b45 = {
  to: u8 => { let s = ''; for (let i = 0; i < u8.length; i += 2) { const d = i + 1 < u8.length, x = d ? u8[i] * 256 + u8[i + 1] : u8[i]; s += QR_ALNUM[x % 45] + QR_ALNUM[Math.floor(x / 45) % 45] + (d ? QR_ALNUM[Math.floor(x / 2025)] : ''); } return s; },
  from: s => {
    const o = [];
    for (let i = 0; i < s.length; i += 3) {
      const c = [...s.slice(i, i + 3)].map(ch => QR_ALNUM.indexOf(ch)), x = c[0] + c[1] * 45 + (c[2] || 0) * 2025;
      if (c.length < 2 || c.includes(-1) || x > (c.length === 3 ? 65535 : 255)) throw new Error('contenu inattendu');
      c.length === 3 ? o.push(x >> 8, x & 255) : o.push(x);
    }
    return new Uint8Array(o);
  },
};
console.assert(b45.to(new Uint8Array([65, 66])) === 'BB8' && b45.to(new TextEncoder().encode('Hello!!')) === '%69 VD92EX0' && String(b45.from(b45.to(new Uint8Array([0, 255, 7])))) === '0,255,7'
  && (() => { try { b45.from(':::'); return false; } catch { return true; } })(), 'QR : base45');
// "max" stops a small payload that inflates into something huge.
async function pipe(u8, stream, max = Infinity) {
  const r = new Blob([u8]).stream().pipeThrough(stream).getReader(), parts = [];
  for (let n = 0; ;) {
    const { done, value } = await r.read();
    if (done) return new Uint8Array(await new Blob(parts).arrayBuffer());
    if ((n += value.length) > max) { r.cancel(); throw new Error('contenu trop gros'); }
    parts.push(value);
  }
}
function saisies() {
  const all = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i), v = localStorage.getItem(k); if (k.startsWith(P) && v) all[k.slice(P.length)] = v; }
  return all;
}
// Images inside the file (data:) would need hundreds of codes: they are left out, and the other phone keeps its own photos.
const sansImages = (k, x) => typeof x === 'string' && x.startsWith('data:') ? undefined : x;
console.assert(JSON.stringify({ photos: [{ src: 'data:image/jpeg;base64,AA', alt: 'a' }], t: 'x' }, sansImages) === '{"photos":[{"alt":"a"}],"t":"x"}', 'QR : images intégrées retirées');
// Which of the k blocks code s mixes: block s % k, and each other one on a coin toss drawn from s (mulberry32, so
// both phones toss alike; a generator made of XORs and shifts only would give masks that never add up to k independent ones).
function melange(s, k) {
  const m = new Uint8Array(k);
  for (let j = 0, a = s, t; j < k; j++) {
    t = a = a + 0x6D2B79F5 | 0; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    m[j] = (t ^ t >>> 14) >>> 31;
  }
  m[s % k] = 1;
  return m;
}
function morceau(lot, u8, s) {
  const x = new Uint8Array(BLOC);
  melange(s, Math.ceil(u8.length / BLOC)).forEach((pris, j) => pris && u8.subarray(j * BLOC, (j + 1) * BLOC).forEach((b, i) => x[i] ^= b));
  return `CV3:${lot}:${s}/${u8.length}:${b45.to(x)}`;
}
// The digit counts bound what a code from anywhere can make this phone allocate.
const lireMorceau = t => {
  const m = /^CV3:(\w+):(\d{1,7})\/(\d{1,6}):(.*)$/s.exec(t);
  try { const data = m && +m[3] && b45.from(m[4]); return data?.length === BLOC ? { lot: m[1], s: +m[2], L: +m[3], data } : null; } catch { return null; }
};
// Receiving side: the codes are equations over the blocks, kept in echelon form (Gaussian elimination with XOR alone).
// Once k of them are independent, "rang" equals k and charge() solves them.
function reception(L) {
  const k = Math.ceil(L / BLOC), piv = new Array(k);
  let rang = 0;
  return {
    k, get rang() { return rang; },
    ajoute(s, data) {
      const l = new Uint8Array(k + BLOC);
      l.set(melange(s, k)); l.set(data, k);
      for (let c = 0; c < k; c++) if (l[c]) {
        if (!piv[c]) { piv[c] = l; rang++; return; }
        for (let j = c; j < l.length; j++) l[j] ^= piv[c][j];
      }
    },
    charge() {
      const u8 = new Uint8Array(k * BLOC);
      for (let c = k - 1; c >= 0; c--) {
        for (let d = c + 1; d < k; d++) if (piv[c][d]) for (let j = k; j < k + BLOC; j++) piv[c][j] ^= piv[d][j];
        u8.set(piv[c].subarray(k), c * BLOC);
      }
      return u8.subarray(0, L);
    },
  };
}
// Self-check: eight blocks rebuilt from the odd-numbered codes alone (the even blocks then come from the tosses only),
// and codes from elsewhere refused.
console.assert((() => {
  const u8 = Uint8Array.from({ length: 8 * BLOC - 9 }, (_, i) => i * i >> 3), r = reception(u8.length);
  for (let s = 1; r.rang < r.k && s < 99; s += 2) { const m = lireMorceau(morceau('AB1', u8, s)); if (m?.lot !== 'AB1' || m.s !== s || m.L !== u8.length) return false; r.ajoute(m.s, m.data); }
  return r.rang === 8 && String(r.charge()) === String(u8) && lireMorceau('autre') === null && lireMorceau('CV3:A:1/99999999:X') === null && lireMorceau('CV3:A:1/9:X') === null;
})(), 'QR : codes fontaine');
async function recevoir(u8) {
  const o = JSON.parse(new TextDecoder().decode(await pipe(u8, new DecompressionStream('deflate'), TAILLE_MAX)));
  const v = lireFichier(JSON.stringify(o.voyage)), premier = !DEPOT.voyages.size;
  if (!o.saisies || typeof o.saisies !== 'object') throw new Error('contenu inattendu');
  const id = idVoyage(v);
  // Photos come without their images (see sansImages): keep the ones already on this phone.
  const avant = JSON.parse(texteVoyage(id) || 'null');
  if (Array.isArray(avant?.photos) && Array.isArray(v.photos) && v.photos.every(p => !p?.src)) v.photos = avant.photos;
  // A whole trip replaces the one here with its entries; a partial one only adds to it.
  // The trip is written first: if the phone refuses it, what was here is untouched.
  await ecrireVoyage(id, JSON.stringify(v));
  if (typeof o.voyage.miseAJour !== 'string') [...cles(prefixe(id)), ...cles(cache(id))].forEach(k => localStorage.removeItem(k));
  Object.entries(o.saisies).forEach(([k, val]) => typeof val === 'string' && store.set(prefixe(id) + k, val));
  store.set(ACTIF_KEY, id);
  charge(v, premier);
}
// Safari 16 throws when asked to show a sheet that is already open (the choices, then the codes). Back to the top
// once shown: the sheet keeps the scroll of its previous content, which would cut the top off a QR code.
const ouvrir = (titre, html) => { $('#sheet-titre').textContent = titre; $('#sheet-corps').innerHTML = html; if (!sheet.open) sheet.showModal(); $('#sheet-corps').scrollTop = 0; };
let camera = null, ecranAllume = null;
// The screen must not dim or lock while codes are shown or read (an iPhone lets it, camera on or not); closing the
// sheet lets it sleep again. Asked right after the tap, as Safari refuses later, and again when the app comes back to the front.
const garderAllume = async () => { try { const v = await navigator.wakeLock?.request('screen'); if (sheet.open) { ecranAllume?.release(); ecranAllume = v; } else v?.release(); } catch {} };
document.addEventListener('visibilitychange', () => { if (ecranAllume && document.visibilityState === 'visible') garderAllume(); });
// What to pass on: everything, or the ticked tabs only (sent as a partial update, so the rest of the other phone's trip stays).
$('#qr-montrer')?.addEventListener('click', () => {
  ouvrir('Transmettre', `<p>Cochez ce que vous voulez transmettre.</p>
    <ul class="list checks">${V.onglets.map((o, i) => `<li><label class="check"><input type="checkbox" data-onglet="${i}" checked><span>${esc(o.titre || o.id)}</span></label></li>`).join('')}
    <li><label class="check"><input type="checkbox" data-saisies checked><span>Mes notes, cases cochées et horaires</span></label></li></ul>
    <p>Tout coché : le voyage entier remplace celui de l'autre téléphone, avec ses saisies. Sinon, seuls les onglets cochés y sont ajoutés ou remplacés, et le reste de son voyage ne change pas.</p>
    <button type="button" class="tint" id="qr-go">Afficher les QR codes</button>
    <div class="move"><button type="button" id="qr-saisies">N'envoyer que mes saisies</button></div>
    <p class="d">Mes saisies seules : notes, cases cochées, horaires et liens, sans rien du voyage. L'autre téléphone doit déjà avoir ce voyage ; il garde ses propres saisies, sauf celles que vous avez aussi remplies.</p>`);
  $('#qr-saisies').addEventListener('click', () => montrerQR({ voyage: { miseAJour: idVoyage(V) }, saisies: saisies() }));
  $('#qr-go').addEventListener('click', () => {
    const tabs = [...sheet.querySelectorAll('[data-onglet]')].filter(c => c.checked).map(c => V.onglets[+c.dataset.onglet]), avec = sheet.querySelector('[data-saisies]').checked;
    if (!tabs.length && !avec) return;
    if (!tabs.length) return montrerQR({ voyage: { miseAJour: idVoyage(V) }, saisies: saisies() });
    const { onglets, id, ...racine } = V;
    montrerQR(tabs.length === V.onglets.length && avec ? { voyage: V, saisies: saisies() } : { voyage: { miseAJour: idVoyage(V), racine, remplacer: tabs }, saisies: avec ? saisies() : {} });
  });
});
async function montrerQR(charge) {
  const u8 = await pipe(new TextEncoder().encode(JSON.stringify(charge, sansImages)), new CompressionStream('deflate'));
  if (u8.length > 999999) { ouvrir('QR codes', '<p>Ce voyage est trop gros pour passer par QR codes. Envoyez plutôt son fichier (bouton « Exporter »).</p>'); return; }
  const lot = Math.random().toString(36).slice(2, 6).toUpperCase(), plusieurs = u8.length > BLOC;
  let s = 0, lent = false;
  ouvrir('Transmettre le voyage', `<div id="qr-vue"></div>
    ${plusieurs ? '<div class="move" style="margin:10px 16px 0"><button type="button" data-lent aria-pressed="false">Défilement lent</button></div>' : ''}
    <p>Sur l'autre téléphone, ouvrez l'appli et touchez « Lire un QR code » (« Recevoir un voyage par QR code » si elle est vide), puis visez cet écran, à une vingtaine de centimètres.${plusieurs ? ' Les codes défilent tout seuls et il n\'a pas besoin de les lire tous : il affiche où il en est.' : ''} Il vous demande confirmation avant d'enregistrer.</p>
    <p class="d">${plusieurs ? 'Si la réception n\'avance pas, montez la luminosité de cet écran ou passez en défilement lent. ' : ''}Si rien ne se passe sur l'autre téléphone, mettez l'appli à jour sur les deux (bouton de mise à jour, tout en bas des Paramètres, ou de la page si l'appli est vide).</p>`);
  garderAllume();
  // A code stays 150 ms: long enough for a camera to catch it whole, and nothing flashes more than three times a second.
  // The chain ends by itself once the sheet has closed or shows something else.
  const vue = $('#qr-vue');
  const voir = () => { if (!vue.isConnected) return; vue.innerHTML = qrSvg(qrEncode([...new TextEncoder().encode(morceau(lot, u8, s++))], ['L'])); if (plusieurs) setTimeout(voir, lent ? 450 : 150); };
  voir();
  sheet.querySelector('[data-lent]')?.addEventListener('click', e => { lent = !lent; e.target.setAttribute('aria-pressed', lent); });
}
// Browsers without a built-in QR reader (every browser on iPhone): the jsQR library, fetched only there.
const QR_NATIF = 'BarcodeDetector' in window;
let jsqrPret = null;
const chargerJsQR = () => jsqrPret ||= new Promise((ok, ko) => {
  const s = document.createElement('script');
  // Something else served in its place (a filter's page) counts as a failed load: the next try fetches it again.
  s.src = 'jsqr.js'; s.onload = () => window.jsQR ? ok() : s.onerror(); s.onerror = () => { jsqrPret = null; s.remove(); ko(new Error('jsQR')); };
  document.head.append(s);
});
// shortcut: saved for offline use by a fetch a few seconds after opening, once the service worker is in charge; a first visit closed at once has no offline reader yet
if (!QR_NATIF) setTimeout(() => fetch('jsqr.js').catch(() => {}), 5000);
async function lireQR() {
  if (!navigator.mediaDevices?.getUserMedia) {
    ouvrir('Lire un QR code', '<p>Ce navigateur ne donne pas accès à l\'appareil photo. Ouvrez l\'appli dans Safari sur iPhone ou dans Chrome sur Android.</p>'); return;
  }
  ouvrir('Lire les QR codes', '<video class="scan" playsinline muted></video><p id="scan-etat">Visez le QR code affiché sur l\'autre téléphone : entier dans l\'image, à une vingtaine de centimètres.</p><progress id="scan-jauge" value="0" aria-label="Réception"></progress>');
  garderAllume();
  // Kept from the start: the sheet can be closed, and its content gone, while one of the steps below is waiting.
  const video = sheet.querySelector('video.scan'), etat = $('#scan-etat'), jauge = $('#scan-jauge');
  if (!QR_NATIF) try { await chargerJsQR(); } catch { etat.textContent = 'Le lecteur de QR codes n\'a pas pu être chargé. Vérifiez le réseau, puis réessayez.'; return; }
  if (!video.isConnected) return;   // closed while the reader loaded: the phone is not asked for its camera
  // Full HD rather than the default 640 x 480, which spreads a code over too few pixels to read it at arm's length.
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } }); }
  catch { etat.textContent = 'Pas d\'accès à l\'appareil photo. Autorisez-le pour cette appli, puis réessayez.'; return; }
  // The sheet was closed while the phone asked for the camera: it must not stay on behind it.
  if (!video.isConnected) { stream.getTracks().forEach(t => t.stop()); return; }
  camera = stream;
  const detector = QR_NATIF && new BarcodeDetector({ formats: ['qr_code'] });
  video.srcObject = stream; await video.play().catch(() => {});   // refused when the sheet closes meanwhile
  const toile = document.createElement('canvas'), ctx = toile.getContext('2d', { willReadFrequently: true });
  // The texts of the codes in view. jsQR reads one code per image: the centre square of the camera image, which is
  // what the preview shows, pixel for pixel up to 1080.
  const lire = async () => {
    if (detector) return (await detector.detect(video).catch(() => [])).map(c => c.rawValue);
    const w = video.videoWidth, h = video.videoHeight, c = Math.min(w, h), n = Math.min(c, 1080);
    if (!c) return [];
    if (toile.width !== n || toile.height !== n) toile.width = toile.height = n;   // a new canvas is 300 x 150
    ctx.drawImage(video, (w - c) / 2, (h - c) / 2, c, c, 0, 0, n, n);
    const r = window.jsQR(ctx.getImageData(0, 0, n, n).data, n, n, { inversionAttempts: 'dontInvert' });
    return r?.data ? [r.data] : [];
  };
  let envoi = '', r = null, vus = null;
  while (camera === stream) {
    for (const t of await lire()) {
      const m = lireMorceau(t);
      if (!m) { if (t.startsWith('CV2:')) etat.textContent = 'L\'autre téléphone a une ancienne version de l\'appli. Mettez-la à jour (bouton de mise à jour, tout en bas des Paramètres), puis réaffichez les QR codes.'; continue; }
      if (envoi !== m.lot + '/' + m.L) { envoi = m.lot + '/' + m.L; r = reception(m.L); vus = new Set(); }
      if (vus.has(m.s)) continue;
      vus.add(m.s); r.ajoute(m.s, m.data);
      etat.textContent = `Réception : ${Math.floor(100 * r.rang / r.k)} %. Continuez de viser l'écran.`;
      jauge.value = r.rang / r.k;
    }
    // Not once the sheet has been closed (the built-in detector can answer after that): nothing is asked any more.
    if (camera === stream && r && r.rang === r.k) {
      sheet.close();
      if (!confirm('Enregistrer ce qui a été reçu ? Un voyage entier remplace celui du même nom, avec ses notes et cases cochées. Un envoi partiel ne remplace que les onglets reçus.')) return;
      try { await recevoir(r.charge()); location.reload(); }
      catch (err) { alert(/^(cette mise à jour|la mémoire)/.test(err?.message) ? 'Impossible : ' + err.message : 'Les QR codes n\'ont pas pu être lus en entier. Réessayez.'); }
      return;
    }
    // One reading per camera image; the timer alone where the browser cannot tell, and as a net if images stop coming.
    await new Promise(ok => { video.requestVideoFrameCallback?.(ok); setTimeout(ok, video.requestVideoFrameCallback ? 100 : 40); });
  }
}
$('#qr-lire')?.addEventListener('click', lireQR);
// A ticket code from the trip file ("qr": its text), drawn large to show at a gate or a desk.
document.addEventListener('click', e => {
  const a = e.target.closest('[data-qr]');
  if (!a) return;
  e.preventDefault();
  const m = qrEncode([...new TextEncoder().encode(a.dataset.qr)]);
  ouvrir(a.textContent, m ? `<div id="qr-vue">${qrSvg(m)}</div><p>Montez la luminosité de l'écran pour le faire lire.</p>` : '<p>Ce code est trop long pour un QR code.</p>');
});

// ---- Trip file: import, export, example ----
// A short confirmation shown after the page reloads (an import reloads it): kept for the next load, then shown once.
const annoncer = m => { try { sessionStorage.setItem('toast', m); } catch {} };
// The first trip on this phone also says where the trips, import and sharing are.
const charge = (v, premier) => annoncer(`« ${v.titre} » est chargé.` + (premier ? ' Vos voyages, l\'import et le partage : bouton rond en haut à droite de l\'écran.' : ''));
function toast(m) {
  const t = Object.assign(document.createElement('div'), { className: 'toast', textContent: m });
  t.setAttribute('role', 'status');
  document.body.append(t);
  setTimeout(() => t.remove(), Math.max(4000, m.length * 60));
}
async function installer(texte) {
  const v = lireFichier(texte), premier = !DEPOT.voyages.size;
  // A trip already here (same id) is updated and keeps its entries; any other is added. Either way it is shown.
  const id = idVoyage(v);
  await ecrireVoyage(id, JSON.stringify(v));
  store.set(ACTIF_KEY, id);
  localStorage.removeItem(cache(id) + 'ciel');
  charge(v, premier);
  location.hash = ''; location.reload();
}
$('#voyage-import input').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (f.size > 4 * TAILLE_MAX) { $('#voyage-etat').textContent = 'Fichier refusé : trop gros pour un voyage.'; return; }
  try { await installer(await f.text()); }
  catch (err) { $('#voyage-etat').textContent = 'Fichier refusé : ' + (err instanceof SyntaxError ? 'ce n\'est pas du JSON valide.' : err.message); }
});
document.addEventListener('click', ev => {
  const conseil = ev.target.closest('[data-lien-conseille]');
  if (!conseil && !ev.target.closest('#lien-gerer')) return;
  ev.preventDefault();
  const c = LIENS_CONSEILLES.find(x => x.nom === conseil?.dataset.lienConseille);
  const voir = () => {
    const l = mesLiens();
    ouvrir('Mes liens', `${l.length ? `<ul class="list">${l.map((x, i) => `<li class="tap voyage"><a ${attrsLien(x)}>${esc(x.texte)}</a><button type="button" data-lien-retirer="${i}" aria-label="Retirer ${esc(x.texte)}">Retirer</button></li>`).join('')}</ul>` : ''}
      <label>Nom<textarea id="l-nom" rows="1" placeholder="Album photo du voyage">${esc(c?.nom || '')}</textarea></label>
      <label>Adresse<textarea id="l-url" rows="1" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="${esc(c?.ex || 'https://…')}"></textarea></label>
      ${c ? `<p class="d">${esc(c.d)}</p>` : ''}
      <p class="d" id="l-etat" aria-live="polite"></p>
      <button type="button" class="tint" id="l-ok">Ajouter ce lien</button>`);
  };
  voir();
  $('#sheet-corps').onclick = e => {
    const r = e.target.closest('[data-lien-retirer]'), l = mesLiens();
    if (r) { l.splice(+r.dataset.lienRetirer, 1); store.set(P + 'b-liens', JSON.stringify(l)); return afficher(); }
    if (!e.target.closest('#l-ok')) return;
    const lien = $('#l-url').value.trim(), texte = $('#l-nom').value.trim().slice(0, 80) || 'Lien';
    if (!/^https:\/\//i.test(lien) || !URL.canParse(lien)) { $('#l-etat').textContent = 'Adresse refusée : elle doit commencer par https://'; return; }
    store.set(P + 'b-liens', JSON.stringify([...l, { texte, lien }])); afficher();
  };
});
function telecharger(nom, type, texte) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([texte], { type }));
  a.download = nom;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#voyage-export')?.addEventListener('click', () => telecharger((V.id || 'voyage') + '.json', 'application/json', JSON.stringify(V, null, 2)));

// ---- Calendar file: every timeline step (exact instant) and every programme day (as shown, with edits and swaps) ----
// Events: { uid, titre, detail, debut, fin } with debut/fin already in iCalendar form (date, local time, or UTC "…Z").
// shortcut: lines are not folded at 75 bytes as RFC 5545 asks; Google Calendar reads them anyway. Fold if another agenda refuses the file.
const icsTexte = t => String(t || '').replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
const ics = (evts, stamp) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Carnet de voyage//FR', ...evts.flatMap(e => ['BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`,
  `DTSTART${e.debut.length === 8 ? ';VALUE=DATE' : ''}:${e.debut}`, `DTEND${e.fin.length === 8 ? ';VALUE=DATE' : ''}:${e.fin}`, `SUMMARY:${icsTexte(e.titre)}`, ...(e.detail ? [`DESCRIPTION:${icsTexte(e.detail)}`] : []), 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');
const icsUtc = s => new Date(s).toISOString().replace(/[-:]|\.\d{3}/g, '');
console.assert(icsUtc('2027-02-12T17:08+01:00') === '20270212T160800Z' && /DTSTART;VALUE=DATE:20270213\r\n.*\r\nSUMMARY:a\\, b\r\n/.test(ics([{ uid: 'u', titre: 'a, b', debut: '20270213', fin: '20270214' }], 'x')), 'agenda : fichier .ics');
function evenements() {
  const uid = n => `${encodeURIComponent(idVoyage(V))}-${n}@carnet-voyage`, ymd = d => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
  const etapes = V.onglets.flatMap(o => o.blocs || []).filter(b => b.type === 'frise').flatMap(b => b.etapes || []).filter(e => !isNaN(Date.parse(e.debut)) && !isNaN(Date.parse(e.fin)));
  return [
    ...etapes.map((e, i) => ({ uid: uid('etape' + i), titre: String(e.titre || '').replace(/^\d{1,2}:\d{2}\s+/, ''), detail: e.detail, debut: icsUtc(e.debut), fin: icsUtc(e.fin) })),
    ...[...document.querySelectorAll('.days > li')].map(li => {
      const i = +li.dataset.day - 1, j = ymd(dateJour(i)), h = s => s.replace(':', '') + '00';
      const de = li.querySelector('[id^="debut-"]')?.value, a = li.querySelector('[id^="fin-"]')?.value;
      return { uid: uid('jour' + (i + 1)), titre: li.querySelector('h3').textContent, detail: (t => t && (t.querySelector('p') ? [...t.querySelectorAll('p')].map(p => p.textContent).join('\n') : t.innerText.trim()))(li.querySelector('.txt')),
        debut: de ? `${j}T${h(de)}` : j, fin: de ? `${j}T${h(a && a > de ? a : de)}` : ymd(dateJour(i + 1)) };
    })];
}
$('#voyage-agenda')?.addEventListener('click', () => telecharger((V.id || 'voyage') + '.ics', 'text/calendar', ics(evenements(), icsUtc(Date.now()))));

const afficher = id => { if (id) store.set(ACTIF_KEY, id); location.hash = ''; location.reload(); };
document.addEventListener('click', e => {
  const a = e.target.closest('[data-voyage]');
  if (!a) return;
  e.preventDefault();
  if (a.dataset.voyage !== idVoyage(V)) afficher(a.dataset.voyage);
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-supprimer]'), id = b?.dataset.supprimer, v = b && voyages().find(x => idVoyage(x) === id);
  if (!v || !confirm(`Supprimer « ${v.titre} » de ce téléphone, avec ses notes et ses cases cochées ? Exportez-le d'abord si vous voulez le garder.`)) return;
  await supprimerVoyage(id);
  if (id === idVoyage(V)) localStorage.removeItem(ACTIF_KEY);
  afficher();
});
$('#voyage-exemple')?.addEventListener('click', async () => {
  try { await installer(await (await fetch('exemple.json')).text()); }
  catch { $('#voyage-etat').textContent = 'Exemple indisponible : il faut du réseau la première fois.'; }
});

// ---- App version: says when a newer one is online, and installs it (trips and entries stay, they are not in the cache) ----
async function chercherMaj(dire) {
  const etat = $('#maj-etat'), b = $('#maj');
  if (!b) return;
  try {
    const d = await (await fetch('version.json', { cache: 'no-store' })).json();
    if (+d.version > APP.version) { etat.textContent = `Version ${+d.version} du ${dateVersion(d.date)} disponible.`; b.textContent = 'Installer la mise à jour'; b.dataset.pret = '1'; }
    else if (dire) etat.textContent = 'Vous avez la dernière version.';
  } catch { if (dire) etat.textContent = 'Vérification impossible : pas de réseau.'; }
}
// The phone's own share sheet when it has one, else the clipboard, else the address to copy by hand.
$('#appli-partager')?.addEventListener('click', async () => {
  try {
    if (navigator.share) return await navigator.share({ title: 'Carnet de voyage', text: 'Carnet de voyage, une appli à installer sur le téléphone :', url: URL_APPLI });
    await navigator.clipboard.writeText(URL_APPLI); toast('Lien de l\'appli copié.');
  } catch (e) { if (e?.name !== 'AbortError') ouvrir('Partager l\'appli', `<p>Copiez cette adresse :</p><p style="word-break:break-all">${esc(URL_APPLI)}</p>`); }
});
$('#maj')?.addEventListener('click', async e => {
  const b = e.currentTarget, etat = $('#maj-etat');
  if (!b.dataset.pret) return chercherMaj(true);
  b.disabled = true; etat.textContent = 'Installation…';
  try {
    // Read the new script first: reloading before the server really has it would just show this version again.
    const [v, js] = await Promise.all([fetch('version.json', { cache: 'no-store' }).then(r => r.json()), fetch('app.js', { cache: 'reload' }).then(r => r.text())]);
    if (!js.includes(`const APP = { version: ${+v.version},`)) throw 0;
    await Promise.all(['./', 'index.html'].map(f => fetch(f, { cache: 'reload' })));
    (await navigator.serviceWorker?.getRegistration())?.update().catch(() => {});
    try { sessionStorage.setItem('maj-voulue', +v.version); } catch {}
    location.replace('./?maj=' + Date.now());
  } catch {
    b.disabled = false;
    etat.textContent = 'La nouvelle version n\'est pas encore arrivée sur ce téléphone. Vérifiez le réseau et réessayez dans quelques minutes.';
  }
});
// After an update that did not take: say so, with the way out, instead of looking like nothing happened.
try {
  const voulue = +sessionStorage.getItem('maj-voulue'); sessionStorage.removeItem('maj-voulue');
  if (voulue > APP.version && $('#maj-etat')) $('#maj-etat').textContent = `La version ${voulue} n'a pas pu s'installer. Fermez complètement l'appli puis rouvrez-la deux fois avec du réseau.`;
} catch {}
chercherMaj(false);

// On Android, route links open the Google Maps app, and links marked "app" open that app (train, hotel...).
// Without the app, Android shows the same page on the web.
if (/Android/i.test(navigator.userAgent)) document.querySelectorAll('a[href*="google.com/maps/dir"], a[data-app]').forEach(a => {
  const web = a.href, app = a.dataset.app || 'com.google.android.apps.maps';
  if (!/^https?:/.test(web) || !URL.canParse(web)) return;
  const u = new URL(web);
  a.href = `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=${app};S.browser_fallback_url=${encodeURIComponent(web)};end`;
});
// Other websites open in a new Chrome tab, so the app stays where it was.
document.querySelectorAll('a[href^="http"]:not([data-sheet])').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });

if (V) {
  refresh();
  tick();
  renderCiel(JSON.parse(store.get(METEO_KEY) || 'null'));
  if (V.meteo) meteoLieu().then(d => { store.set(METEO_KEY, JSON.stringify(d), true); renderCiel(d); }).catch(() => {});
  // The "before you leave" list stays open until the trip starts, then shows folded.
  document.querySelectorAll('[data-avant] details').forEach(d => d.open = tripState().phase === 'before');
  setInterval(() => { tick(); refresh(); markToday(); }, 30000);
}
show(location.hash);
pret = true;
try { const m = sessionStorage.getItem('toast'); sessionStorage.removeItem('toast'); if (m) toast(m); } catch {}

// ---- "Choisir mes applis": the apps of this trip first, then every app the page knows ----
function choisirApplis(cles = '') {
  const noms = new Map(), sans = sansApplis(), trajet = cles.split(',').filter(k => Object.hasOwn(APPLIS, k));
  const ajoute = (nom, categorie, store) => { if (typeof nom === 'string' && nom.trim() && !noms.has(cleAppli(nom))) noms.set(cleAppli(nom), { nom: nom.trim(), categorie, store }); };
  if (!trajet.length) (V?.onglets || []).flatMap(o => o.blocs).filter(b => b?.type === 'applis' && Array.isArray(b.applis)).flatMap(b => b.applis)
    .forEach(a => { if (a && !Object.hasOwn(APPLIS, a.cle) && !cleParNom(a.nom)) ajoute(a.nom, 'Pour ce voyage', boutique(a.app, a.ios)); });
  Object.entries(CATEGORIES).forEach(([c, ks]) => ks.forEach(k => { if (!trajet.length || trajet.includes(k)) ajoute(APPLIS[k][0], c, boutique(APPLIS[k][2], storeIos(k))); }));
  const groupes = [...new Set([...noms.values()].map(a => a.categorie))];
  ouvrir('Mes applis', `<p>${trajet.length ? 'Ne gardez cochées que les applis que vous utilisez : les autres' : 'Décochez les applis que vous n\'avez pas sur ce téléphone : elles'} ne seront plus proposées, dans aucun voyage. Une page web ne peut pas lire la liste des applis installées, c'est donc à vous de l'indiquer.</p>
    <div class="applis">${groupes.map(c => `<h3 style="margin:18px 16px 6px">${esc(c)}</h3><ul class="list checks">${[...noms].filter(([, a]) => a.categorie === c).map(([k, a]) => `<li><label class="check"><input type="checkbox" value="${esc(k)}"${sans.includes(k) ? '' : ' checked'}><span>${esc(a.nom)}</span></label>${a.store ? `<a class="store" href="${esc(a.store)}" target="_blank" rel="noopener" aria-label="${esc(a.nom)} sur ${NOM_BOUTIQUE}">${NOM_BOUTIQUE}</a>` : ''}</li>`).join('')}</ul>`).join('')}</div>`);
  let change = false;
  sheet.querySelector('.applis').addEventListener('change', e => {
    // Unticked here, plus what was unticked in other trips and is not listed in this one.
    store.set(SANS_KEY, JSON.stringify([...sans.filter(k => !noms.has(k)), ...[...e.currentTarget.querySelectorAll('input:not(:checked)')].map(i => i.value)]));
    change = true;
  });
  sheet.addEventListener('close', () => { if (change) location.reload(); }, { once: true });
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-applis-choisir], #applis-choisir');
  if (c) { e.preventDefault(); return choisirApplis(c.dataset.applisChoisir || ''); }
  const p = e.target.closest('[data-phrase]');
  if (!p) return;
  e.preventDefault();
  ouvrir(p.dataset.fr, `<p${p.lang ? ` lang="${esc(p.lang)}"` : ''} style="margin:24px 0;font-size:clamp(2rem,11vw,4rem);font-weight:700;line-height:1.15;text-align:center;overflow-wrap:anywhere">${esc(p.dataset.phrase)}</p>${p.dataset.dit ? `<p class="d" style="text-align:center">Se prononce : ${esc(p.dataset.dit)}</p>` : ''}`
    + (p.lang && 'speechSynthesis' in window ? '<button type="button" class="tint" id="phrase-dire">Écouter</button><p class="d" id="phrase-etat" aria-live="polite"></p>' : ''));
  // Read aloud by the phone's own speech engine, in the block's language ("code"); nothing is sent anywhere by the page.
  $('#phrase-dire')?.addEventListener('click', () => {
    const u = new SpeechSynthesisUtterance(p.dataset.phrase.replace(/\s·\s/g, ', ')), voix = voixPour(p.lang, speechSynthesis.getVoices());
    u.lang = p.lang; u.rate = .85;
    if (voix) u.voice = voix;
    u.onerror = e => { if (e.error !== 'interrupted' && e.error !== 'canceled' && $('#phrase-etat')) $('#phrase-etat').textContent = 'Ce téléphone n\'a pas de voix pour cette langue. Ajoutez-la dans ses réglages de synthèse vocale.'; };
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  });
  sheet.addEventListener('close', () => window.speechSynthesis?.cancel(), { once: true });
});
// ---- Currency converter: last rate kept on the phone, refreshed from Frankfurter (European Central Bank rates, free, no key) ----
document.querySelectorAll('.monnaie').forEach(async el => {
  const { de, vers } = el.dataset, K = cache(idVoyage(V)) + 'taux-' + de + vers, [a, b] = el.querySelectorAll('input'), fmt = n => Number.isFinite(n) ? n.toFixed(2).replace('.', ',') : '';
  let t = null;
  try { t = JSON.parse(store.get(K)); } catch {}
  if (!(t?.taux > 0)) t = +el.dataset.taux > 0 ? { taux: +el.dataset.taux } : null;
  const dire = () => { el.querySelector('.taux').textContent = t ? `1 ${de} = ${String(+t.taux.toFixed(4)).replace('.', ',')} ${vers}, ` + (t.date ? `taux du ${jourFr(t.date)}.` : 'taux indicatif du fichier de voyage.') : 'Taux indisponible : il arrivera à la prochaine ouverture avec du réseau.'; };
  a.addEventListener('input', () => { b.value = t ? fmt(nombre(a.value) / t.taux) : ''; });
  b.addEventListener('input', () => { a.value = t ? fmt(nombre(b.value) * t.taux) : ''; });
  dire();
  try {
    const r = await (await fetch(`https://api.frankfurter.dev/v1/latest?base=${de}&symbols=${vers}`)).json();
    if (r?.rates?.[vers] > 0) { t = { taux: r.rates[vers], date: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : '' }; store.set(K, JSON.stringify(t), true); dire(); }
  } catch {}   // offline, or a currency this source does not follow: the last known rate stays
});
// Map previews need the network: without it, a line of text instead of an empty frame; back online, the frames load again.
// shortcut: navigator.onLine only sees "no network at all", not a Wi-Fi without internet (the frame then shows the browser's own error); probe a request if that matters
const reseau = () => document.body.classList.toggle('hl', navigator.onLine === false);
addEventListener('offline', reseau);
addEventListener('online', () => { reseau(); document.querySelectorAll('.plan iframe').forEach(f => { f.src = f.src; }); });
reseau();
// Installable app with offline cache where the host allows it (not in a Claude page).
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
// Ask the browser not to evict saved ticks and notes when space runs low.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
