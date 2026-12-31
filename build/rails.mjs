// Recolle les trains, métros et trams sans tracé officiel sur les vraies voies d'OpenStreetMap (carreaux fabriqués par rails/carreaux.mjs)
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const DIR = process.env.RAIL_EU || '';
export const railsPrets = () => !!DIR && existsSync(DIR);
const hav = (a, b) => { const la = (a[1] + b[1]) / 2 * Math.PI / 180; return Math.hypot((a[0] - b[0]) * 1.1132 * Math.cos(la), (a[1] - b[1]) * 1.1054); }; // mètres, coordonnées en cent-millièmes
const cle = (x, y) => (x + 18e6) * 2 ** 25 + (y + 9e6);
// poids des voies selon le véhicule : un métro reste sur les voies de métro, un train sur les voies de train
const POIDS = { train: { r: 1, l: 1.15 }, metro: { m: 1, l: 1.1, r: 1.7 }, tram: { t: 1, l: 1.1, m: 1.6, r: 2 } };
const genre = (t) => (t === 0 || t === 5 || (t >= 900 && t < 1000) ? 'tram' : t === 1 || t === 7 || t === 12 || (t >= 400 && t < 700) ? 'metro' : t === 2 || (t >= 100 && t < 200) ? 'train' : '');
let N = new Map(), A = new Map(), Q = new Map(), TU = new Set();
const vide = () => { N = new Map(); A = new Map(); Q = new Map(); TU = new Set(); };
function carreau(x, y) {
  const k = x + '_' + y; if (TU.has(k)) return; TU.add(k);
  const f = `${DIR}/v/${k}.json.gz`; if (!existsSync(f)) return;
  for (const [g, c] of JSON.parse(gunzipSync(readFileSync(f)))) {
    let lo = c[0], la = c[1], prev = null;
    for (let i = 0; i < c.length; i += 2) {
      if (i) { lo += c[i]; la += c[i + 1]; }
      const id = cle(lo, la);
      if (!N.has(id)) { N.set(id, [lo, la]); const q = Math.floor(lo / 500) * 1e5 + Math.floor(la / 500); (Q.get(q) || Q.set(q, []).get(q)).push(id); }
      if (prev !== null && prev !== id) { (A.get(prev) || A.set(prev, []).get(prev)).push(id, g); (A.get(id) || A.set(id, []).get(id)).push(prev, g); }
      prev = id;
    }
  }
}
function charge(a, b) {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / 25000)), m = n > 2 ? 30000 : 8000;
  for (let i = 0; i <= n; i++) { const x = a[0] + (b[0] - a[0]) * i / n, y = a[1] + (b[1] - a[1]) * i / n; for (const dx of [-m, 0, m]) for (const dy of [-m, 0, m]) carreau(Math.floor((x + dx) / 5e4), Math.floor((y + dy) / 5e4)); }
}
// les voies proches de l'arrêt, les bonnes d'abord
function proches(p, W, max) {
  const L = [], gx = Math.floor(p[0] / 500), gy = Math.floor(p[1] / 500), r = max > 300 ? 2 : 1;
  for (let x = gx - r; x <= gx + r; x++) for (let y = gy - r; y <= gy + r; y++) for (const id of Q.get(x * 1e5 + y) || []) {
    const d = hav(N.get(id), p); if (d > max) continue;
    const e = A.get(id) || []; let w = 9; for (let i = 1; i < e.length; i += 2) w = Math.min(w, W[e[i]] || 9);
    if (w < 9) L.push([d * w + (w - 1) * 150, id]);
  }
  return L.sort((a, b) => a[0] - b[0]);
}
function push(h, x) { h.push(x); let i = h.length - 1; while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function pop(h) { const t = h[0], l = h.pop(); if (h.length) { h[0] = l; let i = 0; for (;;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < h.length && h[a][0] < h[m][0]) m = a; if (b < h.length && h[b][0] < h[m][0]) m = b; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } } return t; }
// du départ (une voie) vers n'importe quelle voie proche de l'arrivée ; un train ne fait pas demi-tour sur un aiguillage
function chemin(a, buts, W, limite) {
  const but = new Map(buts.map((x) => [x[1], x[0]])), g = N.get(buts[0][1]), dist = new Map([[a, 0]]), prev = new Map(), fait = new Set(), h = [[hav(N.get(a), g), a]]; let fin = null, meil = Infinity, n = 0;
  while (h.length) {
    const [f, u] = pop(h); if (f > meil) break; if (fait.has(u)) continue; fait.add(u); if (++n > 2.5e6) return null;
    const du = dist.get(u), cu = N.get(u), pu = prev.get(u), cp = pu !== undefined ? N.get(pu) : null;
    if (but.has(u) && du + but.get(u) < meil) { meil = du + but.get(u); fin = u; }
    const e = A.get(u) || [];
    for (let i = 0; i < e.length; i += 2) {
      const v = e[i], w = W[e[i + 1]]; if (!w || v === pu) continue; const cv = N.get(v);
      if (cp) { const k = Math.cos(cu[1] / 1e5 * Math.PI / 180), x1 = (cu[0] - cp[0]) * k, y1 = cu[1] - cp[1], x2 = (cv[0] - cu[0]) * k, y2 = cv[1] - cu[1]; if (x1 * x2 + y1 * y2 < 0) continue; }
      const nd = du + hav(cu, cv) * w; if (nd > limite) continue;
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); prev.set(v, u); push(h, [nd + hav(cv, g), v]); }
    }
  }
  if (fin === null) return null;
  const p = [fin]; let x = fin; while (x !== a) { x = prev.get(x); p.push(x); } return p.reverse();
}
export function recolle(pats, routes, stops, segs, simplify, log, key, seulement) {
  if (!railsPrets()) return 0;
  vide(); const cache = new Map(), segIdx = new Map(); let ok = 0, tot = 0, vus = 0;
  const segId = (k, pts) => { let i = segIdx.get(k); if (i === undefined) { i = segs.length; segIdx.set(k, i); segs.push(simplify(pts.map((c) => [+(c[0] / 1e5).toFixed(5), +(c[1] / 1e5).toFixed(5)]), 3)); } return i; };
  for (const p of pats) {
    if (p[3] !== undefined && p[3] !== null && p[3] >= 0 || p[3] === -2) continue;
    const g = genre(routes[p[0]][4]); if (!g || seulement && !seulement.includes(g)) continue; tot++;
    const W = POIDS[g], S = p[1].map((i) => [Math.round(stops[i][3] * 1e5), Math.round(stops[i][2] * 1e5)]);
    if (++vus % 400 === 0 && N.size > 9e6) vide();
    const line = [], sd = [0], sl = []; let total = 0, bons = 0, ou = null;
    for (let i = 1; i < S.length; i++) {
      const a = S[i - 1], b = S[i], k = g + a + '>' + b + (g === 'train' ? '' : ''); let c = cache.get(k);
      if (c === undefined) {
        charge(a, b); const d = hav(a, b), P = proches(a, W, 600), B = proches(b, W, 600); c = null;
        // la voie où le véhicule est déjà arrivé d'abord, puis les voisines
        const essais = [...(ou !== null && N.has(ou) && hav(N.get(ou), a) < 700 ? [ou] : []), ...P.slice(0, 6).map((x) => x[1])];
        if (B.length) for (const s of essais) { const r = chemin(s, B.slice(0, 40), W, d * 2.2 + 1500); if (r && r.length > 1) { let m = 0; for (let j = 1; j < r.length; j++) m += hav(N.get(r[j - 1]), N.get(r[j])); if (!c || m < c.m * .9) c = { m, id: r[r.length - 1], pts: r.map((x) => N.get(x)) }; if (m < d * 1.35 + 300) break; } }
        cache.set(k, c);
      }
      if (c) { bons++; ou = c.id; sl.push(segId(k, c.pts)); total += c.m; } else { ou = null; sl.push(segId('L' + k, [a, b])); total += hav(a, b); }
      sd.push(Math.round(total));
    }
    if (S.length < 2 || bons < Math.max(1, (S.length - 1) * .6)) continue;
    p[3] = -2; p[4] = sd; p[5] = sl; ok++;
  }
  if (tot) log('voies OSM', key, ':', ok, '/', tot, 'parcours recollés,', segs.length, 'tronçons,', Math.round(process.memoryUsage().heapUsed / 1e6), 'Mo');
  vide(); return ok;
}
