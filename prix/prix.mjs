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
{ const { execSync } = await import('node:child_process'); execSync('sudo apt-get update -qq && sudo apt-get install -y -qq poppler-utils', { stdio: 'ignore' });
  const B = 'https://mmt.vsct.fr/sites/default/files/swt/', D = { cvl: 'CCVL/2026-07/V2026-07-06_CGV%20et%20transport%20TER%20CVDL_V33%20Groupes%20V%20DEF.pdf', naq: 'CNAQ/2026-10/23_10_2026_CGV%20et%20transport%20TER%20Nouvelle%20Aquitaine_%20(002)-1.pdf', ara: 'CARA/2026-09/V202603_CGV_Transporteur_TER_AURA.pdf', pdl: 'CPDL/2026-06/Juillet%202026_CGV%20et%20transport%20TER%20PDLL_V3%20avec%20SVLO.pdf', bre: 'CBRE/2026-04/20260428_CGV_TER%20Bretagne.pdf', hdf: 'CHDF/2025-08/TER%20HdFR%20-%20V2025_06082025_CGV%20et%20transport.pdf', ges: 'CGRE/2026-08/V38_Template%20national%20-%2011082026_CGV%20et%20transport%20TER%20GE.pdf', nor: 'CNOR/2026-12/V20261109_CGV%20SNCF%20Lignes%20Normandes_V0_Droit%20de%20r%C3%A9tractation.pdf', occ: 'COCT/2026-05/Conditions%20G%C3%A9n%C3%A9rales%20de%20Vente%20et%20de%20Transport%20au%2012052026.pdf', pac: 'CPAC/2026-07/CGV%20ZOU%20-%20V4.2.5%2016%20juillet.pdf', bfc: 'CBFC/2026-07/CGV_CGU_Conditions_generales_de_vente_et_transport_TRAIN_MOBIGO_juillet_2026_V1.pdf' };
  for (const [k, u] of Object.entries(D)) { try { const r = await fetch(B + u, { headers: { 'User-Agent': 'Escaleo (donnees ouvertes)' } }); console.log('@@' + k, r.status); if (!r.ok) continue; fs.writeFileSync('/tmp/a.pdf', Buffer.from(await r.arrayBuffer())); execSync('pdftotext -layout /tmp/a.pdf /tmp/a.txt'); const L = fs.readFileSync('/tmp/a.txt', 'utf8').split('\n').filter((l) => l.trim()); 
    const keep = new Set(); L.forEach((l, n) => { if (/Prix de base (pour|r[ée]gional|g[ée]n)|D[ée]finition du prix de base|P = ?a ?\+ ?bd|Tarifs? .{0,60}en vigueur au|PRIX DE BASE|paliers? kilom/i.test(l)) for (let q = n - 2; q < n + 34; q++) keep.add(q); }); L.forEach((l, n) => { if (keep.has(n)) console.log('@@' + k + ' ' + n + ': ' + l.replace(/\s{3,}/g, '   ').slice(0, 190)); }); } catch (e) { console.log('@@' + k, 'raté', e.message); } }
  for (let o = 0; o < 300; o += 100) { const d = await (await fetch('https://ressources.data.sncf.com/api/explore/v2.1/catalog/datasets?limit=100&offset=' + o)).json(); for (const x of d.results) if (/gare|ligne|pk|vitesse/i.test(x.dataset_id)) console.log('@@DS', x.dataset_id, '|', x.metas.default.records_count, '|', x.fields.map((f) => f.name).join(',').slice(0, 200)); if (d.results.length < 100) break; } }
fs.mkdirSync('sortie', { recursive: true }); fs.writeFileSync('sortie/prix.json', JSON.stringify(R));
console.log(Object.fromEntries(Object.entries(R).map(([k, v]) => [k, typeof v === 'string' ? v : Object.keys(v).length])));
