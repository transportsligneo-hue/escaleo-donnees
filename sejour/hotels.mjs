// Hébergements d'Europe extraits d'OpenStreetMap (© les contributeurs d'OpenStreetMap, ODbL).
// Une carte par carré de 0,2° : <lat*5>_<lon*5>.json = [[lon, lat, genre, nom, étoiles, site, téléphone, rue, ville, équipements, chambres]]
// genre : 0 hôtel, 1 motel, 2 auberge, 3 chambre d'hôtes, 4 appartement, 5 chalet ; équipements : bits petit-déjeuner, wifi, piscine, clim, bar, restaurant, parking, fauteuil, animaux
import fs from 'node:fs'; import readline from 'node:readline';
const G = ['hotel', 'motel', 'hostel', 'guest_house', 'apartment', 'chalet'], T = {}, vu = new Set(); let n = 0;
const oui = (v) => v && v !== 'no';
for (const f0 of fs.readdirSync('/tmp/s')) for await (const l0 of readline.createInterface({ input: fs.createReadStream('/tmp/s/' + f0) })) {
  const l = l0.replace(/^\x1e/, ''); if (!l) continue;
  const f = JSON.parse(l), p = f.properties || {}, k = G.indexOf(p.tourism); if (k < 0 || !p.name || p.disused === 'yes' || p.abandoned === 'yes') continue;
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9; const w = (x) => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); c = Math.max(c, x[0]); b = Math.min(b, x[1]); d = Math.max(d, x[1]); } else x.forEach(w); }; w(f.geometry.coordinates);
  const o = +((a + c) / 2).toFixed(5), t = +((b + d) / 2).toFixed(5), id = p.name.toLowerCase() + o.toFixed(2) + t.toFixed(2); if (vu.has(id)) continue; vu.add(id);
  const et = parseInt(p.stars, 10), u = String(p.website || p['contact:website'] || p.url || '').split(';')[0].trim();
  const eq = [p.breakfast, p.internet_access, p.swimming_pool, p.air_conditioning, p.bar, p.restaurant, p.parking, p.wheelchair === 'yes' && 'yes', (p.pets === 'yes' || p.dog === 'yes') && 'yes'].reduce((s, v, i) => s + (oui(v) ? 1 << i : 0), 0);
  (T[Math.floor(t * 5) + '_' + Math.floor(o * 5)] ||= []).push([o, t, k, p.name.slice(0, 80), et >= 1 && et <= 5 ? et : 0, u.length < 160 ? u : '', String(p.phone || p['contact:phone'] || '').split(';')[0].trim().slice(0, 24), [p['addr:housenumber'], p['addr:street']].filter(Boolean).join(' ').slice(0, 70), (p['addr:city'] || '').slice(0, 40), eq, parseInt(p.rooms, 10) || 0]); n++;
}
if (n < 100000) throw new Error('Trop peu : ' + n);
fs.mkdirSync('sortie/h', { recursive: true }); let s = 0, x = 0; for (const k in T) { const j = JSON.stringify(T[k]); s += j.length; x = Math.max(x, j.length); fs.writeFileSync('sortie/h/' + k + '.json', j); }
console.log(n, 'hébergements', Object.keys(T).length, 'carrés', s, 'octets, le plus gros', x); fs.writeFileSync('sortie/bilan.txt', [n, Object.keys(T).length, s, x].join(' '));
