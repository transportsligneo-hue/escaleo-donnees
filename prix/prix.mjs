// Fourchettes de prix officielles de la SNCF (open data, licence ODbL) : TGV INOUI, OUIGO et Intercités.
// Sortie : sortie/prix.json — { maj, tgv: { "87…>87…": [min, max] }, ouigo: {…}, ic: {…}, nuit: {…} } (2de classe, plein tarif, adulte)
import fs from 'node:fs';
const API = 'https://www.data.gouv.fr/api/1/datasets/';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function prends(u) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(u, { headers: { 'User-Agent': 'Escaleo (donnees ouvertes)' }, signal: AbortSignal.timeout(90000) }); if (!r.ok) throw new Error(r.status + ' ' + u); return r; }
    catch (e) { if (i >= 3) throw e; await pause(4000 * (i + 1)); }
  }
}
async function csv(slug) {
  const d = await (await prends(API + slug + '/')).json();
  const L = (d.resources || []).filter((r) => /csv/i.test(r.format || '') || /\.csv/i.test(r.url || '')).sort((a, b) => String(b.last_modified).localeCompare(String(a.last_modified)));
  if (!L.length) throw new Error('pas de CSV : ' + slug);
  console.log(slug, '→', L[0].title, L[0].last_modified, L[0].url);
  return (await (await prends(L[0].url)).text()).replace(/^\uFEFF/, '');
}
function lignes(t) {
  const sep = (t.split('\n', 1)[0].match(/;/g) || []).length >= 3 ? ';' : ',', out = []; let c = '', L = [], q = false;
  for (let i = 0; i < t.length; i++) { const x = t[i]; if (q) { if (x === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += x; } else if (x === '"') q = true; else if (x === sep) { L.push(c); c = ''; } else if (x === '\n') { L.push(c.replace(/\r$/, '')); out.push(L); L = []; c = ''; } else c += x; }
  if (c || L.length) { L.push(c); out.push(L); } return out;
}
const sans = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const R = { maj: new Date().toISOString().slice(0, 10), tgv: {}, ouigo: {}, cla: {}, ic: {}, nuit: {} };
async function lit(slug, range) {
  const L = lignes(await csv(slug)), H = L[0].map(sans); console.log('colonnes :', H.join(' | ')); for (const l of L.slice(1, 4)) console.log('  ', l.join(' | '));
  const col = (re, non) => H.findIndex((h) => re.test(h) && !(non && non.test(h)));
  const u = H.map((h, i) => (/uic|code/.test(h) ? i : -1)).filter((i) => i >= 0), o = u[0], d = u[1], cl = col(/classe/), pr = col(/profil|tarif/, /classe|prix/), mi = col(/min/), ma = col(/max/), ty = col(/transporteur|type|offre|train|produit/, /profil|tarif/), pl = col(/place|confort|assise/);
  console.log({ o, d, cl, pr, mi, ma, ty, pl }); if ([o, d, cl, mi, ma].some((i) => i === undefined || i < 0)) throw new Error('colonnes non reconnues : ' + slug);
  const vus = { cl: {}, pr: {}, ty: {}, pl: {} }, plus = (k, v) => { vus[k][v] = (vus[k][v] || 0) + 1; }; let n = 0;
  for (const l of L.slice(1)) {
    if (l.length < 5) continue; if (pr >= 0) plus('pr', l[pr]); plus('cl', l[cl]); if (ty >= 0) plus('ty', l[ty]); if (pl >= 0) plus('pl', l[pl]);
    if (/^1/.test(sans(l[cl]))) continue; if (pr >= 0 && !/normal|plein|adulte|standard|loisir/.test(sans(l[pr]))) continue; if (pl >= 0 && /couch/.test(sans(l[pl]))) continue;
    const a = l[o].replace(/\D/g, '').slice(0, 8), b = l[d].replace(/\D/g, '').slice(0, 8), x = parseFloat(l[mi].replace(',', '.')), y = parseFloat(l[ma].replace(',', '.'));
    if (a.length !== 8 || b.length !== 8 || !(x > 0) || !(y >= x)) continue;
    const g = R[range(sans(l[ty] || ''))], k = a + '>' + b, z = g[k]; g[k] = z ? [Math.min(z[0], x), Math.max(z[1], y)] : [x, y]; n++;
  }
  console.log(slug, n, 'prix retenus', JSON.stringify(vus)); if (n < 200) throw new Error('trop peu de prix : ' + slug);
}
await lit('tarifs-tgv-inoui-et-ouigo', (t) => (/classique/.test(t) ? 'cla' : /ouigo/.test(t) ? 'ouigo' : 'tgv'));
await lit('tarifs-intercites', (t) => (/nuit/.test(t) ? 'nuit' : 'ic'));
{ const S = {}; for (const q of ['tarifs ter', 'tarif ter region', 'tarification ter']) for (let p = 1; p < 4; p++) { const d = await (await prends(API + '?q=' + encodeURIComponent(q) + '&page_size=50&page=' + p)).json().catch(() => ({})); for (const x of d.data || []) if (/tarif/i.test(x.title) && /ter|train|car|region/i.test(x.title)) S[x.slug] = x; if (!d.next_page) break; }
  for (const x of Object.values(S)) { console.log('##', x.slug, '|', x.title, '|', (x.organization || {}).name, '|', x.last_modified, '|', x.license, '|', x.archived); console.log('   ', String(x.description).replace(/\s+/g, ' ').slice(0, 260)); 
    if (!/ter/i.test(x.title)) continue; for (const r of (x.resources || []).filter((r) => /csv/i.test(r.format || ''))) { try { const L = lignes((await (await prends(r.url)).text()).replace(/^\uFEFF/, '')); console.log('   csv', r.last_modified, r.url, L.length); for (const l of L.slice(0, 4)) console.log('     ', l.join(' | ').slice(0, 400)); const H = L[0]; H.forEach((h, c) => { const v = {}; for (const l of L.slice(1)) v[l[c]] = (v[l[c]] || 0) + 1; const k = Object.keys(v); if (k.length < 14) console.log('      =', h, JSON.stringify(v).slice(0, 700)); }); } catch (e) { console.log('   raté', e.message); } } } }
fs.mkdirSync('sortie', { recursive: true }); fs.writeFileSync('sortie/prix.json', JSON.stringify(R));
console.log(Object.fromEntries(Object.entries(R).map(([k, v]) => [k, typeof v === 'string' ? v : Object.keys(v).length])));
