// Voies ferrées d'Europe (OpenStreetMap, ODbL) rangées en carreaux d'un demi-degré : v/x_y.json.gz
// chaque morceau : [genre, [lon, lat, écart, écart, ...]] en cent-millièmes de degré. Genres : r train, l train léger, m métro, t tram
import { createReadStream, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
const D = process.argv[2], T = new Map(), G = { rail: 'r', narrow_gauge: 'r', light_rail: 'l', subway: 'm', tram: 't', funicular: 'm' };
let voies = 0;
for (const f of readdirSync(D)) for await (let l of createInterface({ input: createReadStream(D + '/' + f), crlfDelay: Infinity })) {
  l = l.replace(/^\u001e/, ''); if (!l) continue;
  let o; try { o = JSON.parse(l); } catch { continue; }
  const p = o.properties || {}, g = G[p.railway]; if (!g || !o.geometry || o.geometry.type !== 'LineString' || /^(yard|siding|spur)$/.test(p.service || '')) continue;
  const C = o.geometry.coordinates.map((c) => [Math.round(c[0] * 1e5), Math.round(c[1] * 1e5)]); voies++;
  let k0 = null, cur = null;
  for (let i = 1; i < C.length; i++) {
    const a = C[i - 1], b = C[i], k = Math.floor(a[0] / 5e4) + '_' + Math.floor(a[1] / 5e4);
    if (k !== k0) { cur = [g, [a[0], a[1]]]; (T.get(k) || T.set(k, []).get(k)).push(cur); k0 = k; }
    cur[1].push(b[0] - a[0], b[1] - a[1]);
  }
}
mkdirSync('sortie/v', { recursive: true }); let o = 0;
for (const [k, L] of T) { const z = gzipSync(JSON.stringify(L), { level: 9 }); o += z.length; writeFileSync(`sortie/v/${k}.json.gz`, z); }
console.log(voies, 'voies,', T.size, 'carreaux,', Math.round(o / 1e6), 'Mo');
