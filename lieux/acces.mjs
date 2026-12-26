// Parkings publics et entrées précises de France, extraits d'OpenStreetMap (© les contributeurs d'OpenStreetMap, ODbL).
// Une petite carte par carré de 0,2° : a/<lat*5>_<lon*5>.json = { P: [[lon, lat, hauteur, places, payant, genre, nom]], E: [[lon, lat, genre, nom, hauteur, fauteuil]] }
// genre parking : 0 surface, 1 souterrain, 2 à étages, 3 relais ; genre entrée : 0 principale, 1 livraisons, 2 urgences, 3 parking, 4 autre (nommée)
import fs from 'node:fs'; import readline from 'node:readline';
const T = {}, vu = new Set(); let np = 0, ne = 0;
const m = (v) => { const x = /^(\d+(?:[.,]\d+)?)\s*(?:m|meters?)?$/i.exec(String(v || '').trim()); return x ? +x[1].replace(',', '.') : 0; };
for await (const l0 of readline.createInterface({ input: fs.createReadStream('/tmp/a.geojsonseq') })) {
  const l = l0.replace(/^\x1e/, ''); if (!l) continue;
  const f = JSON.parse(l), p = f.properties || {}, pt = f.geometry.type === 'Point';
  if (/^(private|no|employees|permit|residents|military)$/.test(p.access || '')) continue;
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9; const w = (x) => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); c = Math.max(c, x[0]); b = Math.min(b, x[1]); d = Math.max(d, x[1]); } else x.forEach(w); }; w(f.geometry.coordinates);
  const o = +((a + c) / 2).toFixed(5), t = +((b + d) / 2).toFixed(5), k = Math.floor(t * 5) + '_' + Math.floor(o * 5), n = (p.name || '').slice(0, 60);
  const id = (p.amenity || p.entrance || p.barrier || '') + o.toFixed(4) + t.toFixed(4); if (vu.has(id)) continue;
  if (p.amenity === 'parking') {
    if (/^(street_side|lane|on_kerb|half_on_kerb)$/.test(p.parking || '')) continue;
    const g = /^(yes|train|bus|tram|metro|subway)/.test(p.park_ride || '') ? 3 : p.parking === 'underground' ? 1 : p.parking === 'multi-storey' ? 2 : 0, cap = parseInt(p.capacity, 10) || 0, h = m(p.maxheight), r = Math.hypot((c - a) * 78000, (d - b) * 111000);
    // un parking de surface sans nom ni taille connue n'aide personne ; celui réservé aux clients garde sa mention
    if (!g && !n && cap < 15 && r < 45) continue;
    vu.add(id); (T[k] ||= { P: [], E: [] }).P.push([o, t, h, cap, p.fee === 'no' ? 1 : p.fee ? 2 : 0, g, n, p.access === 'customers' ? 1 : 0]); np++;
  } else if (pt || p.amenity) {
    const e = p.entrance || '', nm = n || (p.ref && /[a-zA-Z]{4}/.test(p.ref) ? p.ref : '');
    const g = /emergency_ward_entrance/.test(p.emergency || '') ? 2 : p.amenity === 'loading_dock' || /^(delivery|service|goods)$/.test(e) ? 1 : p.amenity === 'parking_entrance' ? 3 : e === 'main' ? 0 : nm && (e || p.barrier) && !/^(exit|emergency|home|staircase|garage)$/.test(e) ? 4 : -1;
    if (g < 0) continue; vu.add(id); (T[k] ||= { P: [], E: [] }).E.push([o, t, g, nm, m(p.maxheight), p.wheelchair === 'yes' ? 1 : 0]); ne++;
  }
}
if (np < 20000) throw new Error('Trop peu de parkings : ' + np);
fs.mkdirSync('sortie/a', { recursive: true }); let s = 0, x = 0;
for (const k in T) { const j = JSON.stringify(T[k]); s += j.length; x = Math.max(x, j.length); fs.writeFileSync('sortie/a/' + k + '.json', j); }
console.log(np, 'parkings', ne, 'entrées', Object.keys(T).length, 'carrés', s, 'octets, le plus gros', x);
