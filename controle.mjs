// Checks to run before publishing: node controle.mjs
import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import assert from 'node:assert/strict';

const lire = f => readFileSync(new URL(f, import.meta.url), 'utf8');
const app = lire('app.js'), sw = lire('sw.js');

new Function(app); new Function(lire('depart.js'));   // syntax only: the script needs a browser to run

// The release number is written in three places.
const v = +app.match(/const APP = \{ version: (\d+)/)[1];
assert.equal(JSON.parse(lire('version.json')).version, v, 'version.json');
assert.equal(+sw.match(/carnet-v(\d+)/)[1], v, 'sw.js');

// Every file of the offline cache exists.
for (const f of JSON.parse(sw.match(/const FILES = (\[.*?\]);/)[1].replaceAll("'", '"')))
  assert.ok(f === './' || existsSync(new URL(f, import.meta.url)), 'fichier absent : ' + f);

// The example passes the app's own import checks, and a broken copy does not.
const debut = app.indexOf('const ID_PAGE'), fin = app.indexOf('const controler');
assert.ok(debut > 0 && fin > debut, 'contrôles d\'import introuvables dans app.js');
const problemes = new Function(app.slice(debut, fin) + 'return problemes;')();
const exemple = JSON.parse(lire('exemple.json'));
assert.deepEqual(problemes(exemple), [], 'exemple.json');
const casse = structuredClone(exemple);
casse.onglets[0].blocs.push({ id: 'Pas Bon' });
assert.equal(problemes(casse).length, 1, 'un id incorrect doit être refusé');

// Nothing private in the published files. The words stay in a local file that is not published, one per line.
const mots = new URL('.claude/mots-prives.txt', import.meta.url);
if (existsSync(mots)) {
  const liste = readFileSync(mots, 'utf8').split(/\r?\n/).map(m => m.trim().toLowerCase()).filter(Boolean);
  for (const f of execSync('git ls-files -co --exclude-standard', { cwd: new URL('.', import.meta.url), encoding: 'utf8' }).split('\n').filter(f => /\.(js|mjs|json|html|md|txt|webmanifest)$/.test(f))) {
    const t = lire(f).toLowerCase();
    for (const m of liste) assert.ok(!t.includes(m), `${f} contient « ${m} »`);
  }
} else console.log('Mots privés non contrôlés : .claude/mots-prives.txt absent.');

console.log(`Contrôles réussis, version ${v}.`);
