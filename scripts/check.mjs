// Prüft vor jedem Merge und jeder Bereitstellung den Code in apps-script/.
// Aufruf: node scripts/check.mjs
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SRC = 'apps-script';
// Funktionen ohne _ am Ende kann jeder Besucher per google.script.run aufrufen (siehe apps-script/README.md › Sicherheit).
// Nur diese dürfen so heißen: Einstieg der Web-App, api() mit Schlüssel, Trigger und Editor-Funktionen mit nurBesitzer_().
const OEFFENTLICH = ['doGet', 'api', 'erinnerungTick', 'linkOhneBanner', 'schluesselErneuern', 'testeKI', 'einrichten'];

let failed = false;
const ok = (msg) => console.log('✔ ' + msg);
const fail = (msg, err) => { failed = true; console.error('✖ ' + msg + (err ? '\n' + (err.stderr?.toString() || err.message || '') : '')); };
const lies = (f) => readFileSync(join(SRC, f), 'utf8');

// Nur Dateien aus dem Repository: lokale Dateien wie Datenuebernahme.gs (in .gitignore) bleiben außen vor.
const dateien = execFileSync('git', ['ls-files', SRC], { encoding: 'utf8' }).split('\n').filter(Boolean).map((p) => p.slice(SRC.length + 1));
const GS = dateien.filter((f) => f.endsWith('.gs'));

// 1. .gs-Dateien einzeln und zusammen (Apps Script hat einen gemeinsamen Namensraum).
const gs = GS.map(lies).join('\n');
try {
  const dir = mkdtempSync(join(tmpdir(), 'kompass-'));
  for (const f of GS) {
    const file = join(dir, f.replace(/\.gs$/, '.js'));
    writeFileSync(file, lies(f));
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
  writeFileSync(join(dir, 'alle.js'), gs);
  execFileSync(process.execPath, ['--check', join(dir, 'alle.js')], { stdio: 'pipe' });
  ok(GS.join(', ') + ': Syntax OK');
} catch (e) { fail('.gs: Syntaxfehler oder doppelte const/let', e); }

const funktionen = [...gs.matchAll(/^function\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]);
const doppelt = [...new Set(funktionen.filter((n, i) => funktionen.indexOf(n) !== i))];
if (doppelt.length) fail('Doppelte Funktionen: ' + doppelt.join(', '));
else ok('Keine doppelten Funktionen');

// 2. Sicherheitsregel: Funktionen für die App enden auf _ und laufen nur über api().
const offen = funktionen.filter((n) => !n.endsWith('_') && !OEFFENTLICH.includes(n));
if (offen.length) fail('Ohne _ am Ende und damit von jedem Besucher aufrufbar: ' + offen.join(', ') + '\n  App-Funktionen auf _ enden lassen und in api() eintragen, Editor-Funktionen mit nurBesitzer_() schützen und in OEFFENTLICH aufnehmen.');
else ok('Alle übrigen Funktionen enden auf _');

const erlaubt = gs.match(/const ERLAUBT = \{([\s\S]*?)\};/);
if (!erlaubt) fail('api(): Liste ERLAUBT nicht gefunden');
else {
  const ziele = [...erlaubt[1].matchAll(/:\s*([A-Za-z0-9_$]+)/g)].map((m) => m[1]);
  const falsch = ziele.filter((n) => !n.endsWith('_') || !funktionen.includes(n));
  if (falsch.length) fail('api(): unbekannt oder ohne _ am Ende: ' + falsch.join(', '));
  else ok('api(): ' + ziele.length + ' Funktionen, alle vorhanden');
}

// 3. Oberfläche so zusammensetzen wie doGet() und das Skript prüfen.
try {
  let html = lies('Index.html');
  html = html.replace(/<\?!= include_\('(\w+)'\); \?>/g, (_, n) => {
    if (!existsSync(join(SRC, n + '.html'))) throw new Error('include_ findet ' + n + '.html nicht');
    const teil = lies(n + '.html');
    if (/<\/script/i.test(teil)) throw new Error(n + '.html enthält </script> und würde das Skript abbrechen');
    return teil;
  });
  html = html.replace('<?!= start ?>', '{}');
  if (/<\?/.test(html)) throw new Error('Unbekannter Platzhalter in Index.html');
  const skripte = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (!skripte.length) throw new Error('Kein <script> in Index.html gefunden');
  skripte.forEach((s) => new Function(s));
  ok('Index.html mit allen Teilen: Skript-Syntax OK');
} catch (e) { fail('Oberfläche: ' + e.message); }

// 4. Manifest
try {
  const m = JSON.parse(lies('appsscript.json'));
  if (m.runtimeVersion !== 'V8') throw new Error('runtimeVersion muss "V8" sein');
  ok('appsscript.json: gültig');
} catch (e) { fail('appsscript.json: ' + e.message); }

// 5. Keine Schlüssel im Repository
const geheim = /AIza[0-9A-Za-z_\-]{20,}|"refresh_token"\s*:|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const alle = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter((f) => f && !/\.(png|jpe?g|ico|webp)$/i.test(f));
const treffer = alle.filter((f) => geheim.test(readFileSync(f, 'utf8')));
if (treffer.length) fail('Enthält offenbar einen API-Schlüssel oder Token (gehört in die Skript-Eigenschaften oder GitHub-Secrets): ' + treffer.join(', '));
else ok('Keine Schlüssel im Repository gefunden');

process.exit(failed ? 1 : 0);
