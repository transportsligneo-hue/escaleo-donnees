// Toilettes publiques et aires de France, extraites d'OpenStreetMap (© les contributeurs d'OpenStreetMap, ODbL).
// Sortie compacte : L = [lon, lat, genre, gratuit, fauteuil, nom] ; genre 0 toilettes, 1 aire de services, 2 aire de repos.
import fs from 'node:fs'; import readline from 'node:readline';
const L = [], vu = new Set();
for await (const l0 of readline.createInterface({ input: fs.createReadStream('/tmp/t.geojsonseq') })) {
  const l = l0.replace(/^\x1e/, ''); if (!l) continue;
  const f = JSON.parse(l), p = f.properties || {}, k = p.amenity === 'toilets' ? 0 : p.highway === 'services' ? 1 : p.highway === 'rest_area' ? 2 : -1;
  if (k < 0 || /^(private|customers|no|employees|permit)$/.test(p.access || '') || /^(no|closed)$/.test(p.opening_hours || '')) continue;
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9; const w = (x) => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); c = Math.max(c, x[0]); b = Math.min(b, x[1]); d = Math.max(d, x[1]); } else x.forEach(w); }; w(f.geometry.coordinates);
  const o = +((a + c) / 2).toFixed(5), t = +((b + d) / 2).toFixed(5), id = k + ',' + o.toFixed(4) + ',' + t.toFixed(4); if (vu.has(id)) continue; vu.add(id);
  L.push([o, t, k, p.fee === 'no' ? 1 : p.fee && p.fee !== 'no' ? 2 : 0, p.wheelchair === 'yes' ? 1 : 0, (p.name || '').slice(0, 60)]);
}
if (L.length < 5000) throw new Error('Trop peu de lieux : ' + L.length);
L.sort((x, y) => x[1] - y[1]);
fs.mkdirSync('sortie', { recursive: true });
fs.writeFileSync('sortie/toilettes.json', JSON.stringify({ le: new Date().toISOString().slice(0, 10), source: '© les contributeurs d’OpenStreetMap, ODbL', L }));
console.log(L.length, 'lieux', [0, 1, 2].map((k) => L.filter((x) => x[2] === k).length), fs.statSync('sortie/toilettes.json').size, 'octets');
