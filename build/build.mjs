// Escaleo – préparation nationale des horaires de transport (GTFS), exécutée chaque nuit par GitHub Actions.
// Source : Point d'accès national transport.data.gouv.fr (tous les réseaux urbains, interurbains, régionaux et ferroviaires).
// Sortie (dossier out/) :
//   networks.json             liste des réseaux (nom, zone, temps réel, licence, éditeur)
//   n/<réseau>/net.json.gz    lignes, arrêts, parcours (arrêts + temps), courses, calendrier
//   g/<lat>_<lon>.json        arrêts de France par carreau de 0,1° pour retrouver les arrêts proches
import { inflateRawSync, createInflateRaw, gzipSync, gunzipSync } from 'node:zlib';
import { netex, tfl } from './sources.mjs';
import { gabarit } from './gabarit.mjs';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { Readable } from 'node:stream';

const ETE = () => { const d = new Date(), h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(d)); return (h - d.getUTCHours() + 24) % 24 === 2; }; // l'Islande ne change pas d'heure
const OUT = process.env.OUT || 'out';
const MAX_ZIP = Number(process.env.MAX_ZIP_MB || 200) * 1e6;
import { recolle } from './rails.mjs';
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null; // pour tester un seul réseau
const UA = { 'User-Agent': 'Escaleo-donnees/1.0 (+https://github.com/transportsligneo-hue/escaleo-donnees)' };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- zip ----------
function entries(buf) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('zip invalide');
  let count = buf.readUInt16LE(eocd + 10), p = buf.readUInt32LE(eocd + 16);
  // zip64 : on lit tout de même le répertoire central si présent
  const out = {};
  for (let i = 0; i < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen).split('/').pop().toLowerCase();
    const lnl = buf.readUInt16LE(local + 26), lel = buf.readUInt16LE(local + 28);
    out[name] = { method, data: buf.subarray(local + 30 + lnl + lel, local + 30 + lnl + lel + csize) };
    p += 46 + nlen + elen + clen;
  }
  return out;
}
const text = (e) => (e ? (e.method === 8 ? inflateRawSync(e.data) : e.data).toString('utf8').replace(/^﻿/, '') : '');

// ---------- CSV ----------
function splitRow(line) {
  if (line.indexOf('"') < 0) return line.split(',');
  const r = []; let f = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { r.push(f); f = ''; } else f += c;
  }
  r.push(f); return r;
}
function table(str, cb) {
  let head = null;
  for (let line of str.split('\n')) {
    line = line.replace(/\r$/, '');
    if (!line) continue;
    const r = splitRow(line);
    if (!head) { head = {}; r.forEach((h, i) => (head[h.trim().replace(/^﻿/, '')] = i)); continue; }
    cb((k) => (head[k] !== undefined && r[head[k]] !== undefined ? r[head[k]].trim() : ''));
  }
}
// grand fichier (stop_times) lu en flux, sans tout décompresser en mémoire
async function tableStream(e, cb) {
  if (!e) return;
  const src = e.method === 8 ? Readable.from([e.data]).pipe(createInflateRaw()) : Readable.from([e.data]);
  let rest = '', head = null;
  const handle = (line) => {
    line = line.replace(/\r$/, '');
    if (!line) return;
    const r = splitRow(line);
    if (!head) { head = {}; r.forEach((h, i) => (head[h.trim().replace(/^﻿/, '')] = i)); return; }
    cb(r, head);
  };
  for await (const chunk of src) {
    const s = rest + chunk.toString('utf8');
    const lines = s.split('\n');
    rest = lines.pop();
    for (const l of lines) handle(l);
  }
  if (rest) handle(rest);
}
const sec = (t) => { if (!t) return null; const [h, m, s] = t.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };

// Douglas-Peucker (tolérance en mètres) pour alléger les tracés
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const la0 = pts[0][1], X = (p) => [p[0] * 111320 * Math.cos(la0 * Math.PI / 180), p[1] * 110540];
  const P = pts.map(X), keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    const [ax, ay] = P[a], [bx, by] = P[b], L = Math.hypot(bx - ax, by - ay) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((bx - ax) * (ay - P[i][1]) - (ax - P[i][0]) * (by - ay)) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---------- rails OpenStreetMap : pour les lignes de tram, métro et train sans tracé officiel ----------
const RAIL_TILE = 0.5, railTiles = new Map();
async function railTile(tx, ty) {
  const k = tx + '_' + ty;
  if (railTiles.has(k)) return railTiles.get(k);
  const s = ty * RAIL_TILE, w = tx * RAIL_TILE, n = s + RAIL_TILE, e = w + RAIL_TILE;
  const q = `[out:json][timeout:180];way["railway"~"^(rail|tram|light_rail|subway|narrow_gauge)$"](${s},${w},${n},${e});out body geom;`;
  let data = null;
  for (const ep of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']) {
    for (let t = 0; t < 3 && !data; t++) {
      try {
        const r = await fetch(ep, { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(200000) });
        if (r.status === 429 || r.status === 504) { await new Promise((ok) => setTimeout(ok, 15000)); continue; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!Array.isArray(j.elements) || (j.remark && /error|runtime/i.test(j.remark))) throw new Error('réponse Overpass invalide');
        data = j;
      } catch (er) { await new Promise((ok) => setTimeout(ok, 5000)); }
    }
    if (data) break;
  }
  const tile = { nodes: new Map(), adj: new Map() };
  for (const wy of (data && data.elements) || []) {
    if (!wy.nodes || !wy.geometry) continue;
    for (let i = 0; i < wy.nodes.length; i++) {
      const id = wy.nodes[i], g = wy.geometry[i]; if (!g) continue;
      tile.nodes.set(id, [g.lon, g.lat]);
      if (i) {
        const a = wy.nodes[i - 1];
        (tile.adj.get(a) || tile.adj.set(a, []).get(a)).push(id);
        (tile.adj.get(id) || tile.adj.set(id, []).get(id)).push(a);
      }
    }
  }
  railTiles.set(k, tile);
  if (!data) log('rails : carreau', k, 'indisponible');
  return tile;
}
const hav = (a, b) => { const la = (a[1] + b[1]) / 2 * Math.PI / 180; return Math.hypot((a[0] - b[0]) * 111320 * Math.cos(la), (a[1] - b[1]) * 110540); };
const RG = { nodes: new Map(), adj: new Map(), grid: new Map(), tiles: new Set() };
// rails de toute la France, extraits d'OpenStreetMap (Geofabrik) par le workflow : plus besoin d'Overpass
let RAIL_LOADED = false;
async function loadRailFile() {
  const f = process.env.RAIL_FILE; if (!f || RAIL_LOADED) return RAIL_LOADED;
  const { readFileSync, existsSync } = await import('node:fs');
  if (!existsSync(f)) return false;
  let fc; try { fc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { log('rails : fichier illisible', e.message); return false; }
  const feats = Array.isArray(fc) ? fc : (fc.features || []);
  const key = (c) => c[0].toFixed(5) + ',' + c[1].toFixed(5);
  const addNode = (c) => { const id = key(c); if (!RG.nodes.has(id)) { RG.nodes.set(id, [c[0], c[1]]); const gk = Math.floor(c[0] * 200) + ':' + Math.floor(c[1] * 200); (RG.grid.get(gk) || RG.grid.set(gk, []).get(gk)).push(id); } return id; };
  const link = (a, b) => { if (a === b) return; (RG.adj.get(a) || RG.adj.set(a, []).get(a)).push(b); (RG.adj.get(b) || RG.adj.set(b, []).get(b)).push(a); };
  const ends = []; let lines = 0;
  for (const ft of feats) {
    const g = ft.geometry || ft.geo_shape || (ft.fields && ft.fields.geo_shape); if (!g) continue;
    const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const co of parts) { let prev = null; for (const c of co) { const id = addNode(c); if (prev) link(prev, id); prev = id; } if (co.length > 1) { ends.push(key(co[0]), key(co[co.length - 1])); lines++; } }
  }
  // raccorde les bouts de lignes aux voies voisines (aiguillages, gares) à moins de 120 m
  for (const id of ends) { const c = RG.nodes.get(id), gx = Math.floor(c[0] * 200), gy = Math.floor(c[1] * 200);
    for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) for (const o of RG.grid.get(x + ':' + y) || []) if (o !== id && hav(c, RG.nodes.get(o)) < 120 && !(RG.adj.get(id) || []).includes(o)) link(id, o); }
  RAIL_LOADED = true;
  log('rails (SNCF Réseau, lignes du RFN) :', lines, 'tronçons,', RG.nodes.size, 'points');
  return true;
}
async function railGraph(points0) {
  if (await loadRailFile()) return RG;
  // les gares d'une ligne de train sont loin les unes des autres : on charge aussi les carreaux entre deux gares
  const points = [];
  points0.forEach((p, i) => { points.push(p); const q = points0[i + 1]; if (!q) return; const n = Math.ceil(Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1])) / (RAIL_TILE / 2)); for (let j = 1; j < n; j++) points.push([p[0] + (q[0] - p[0]) * j / n, p[1] + (q[1] - p[1]) * j / n]); });
  for (const [lo, la] of points) for (const dx of [-0.05, 0.05]) for (const dy of [-0.05, 0.05]) {
    const x = Math.floor((lo + dx) / RAIL_TILE), y = Math.floor((la + dy) / RAIL_TILE), k = x + '_' + y;
    if (RG.tiles.has(k)) continue;
    RG.tiles.add(k);
    const t = await railTile(x, y);
    for (const [id, c] of t.nodes) {
      if (!RG.nodes.has(id)) { RG.nodes.set(id, c); const gk = Math.floor(c[0] * 200) + ':' + Math.floor(c[1] * 200); (RG.grid.get(gk) || RG.grid.set(gk, []).get(gk)).push(id); }
    }
    for (const [id, l] of t.adj) { const cur = RG.adj.get(id); if (cur) { for (const v of l) if (!cur.includes(v)) cur.push(v); } else RG.adj.set(id, l.slice()); }
    railTiles.delete(k);
  }
  return RG;
}
function nearestNode(G, p, maxM) {
  let best = null, bd = maxM; const gx = Math.floor(p[0] * 200), gy = Math.floor(p[1] * 200);
  for (let x = gx - 2; x <= gx + 2; x++) for (let y = gy - 2; y <= gy + 2; y++) for (const id of G.grid.get(x + ':' + y) || []) { const d = hav(G.nodes.get(id), p); if (d < bd) { bd = d; best = id; } }
  return best;
}
function hpush(h, x) { h.push(x); let i = h.length - 1; while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function hpop(h) { const top = h[0], last = h.pop(); if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } } return top; }
function astar(G, a, b, limitM) {
  const goal = G.nodes.get(b), dist = new Map([[a, 0]]), prev = new Map(), open = [[hav(G.nodes.get(a), goal), a]], done = new Set();
  while (open.length) {
    const [, u] = hpop(open);
    if (u === b) break;
    if (done.has(u)) continue; done.add(u);
    if (done.size > 3000000) return null;
    const du = dist.get(u), cu = G.nodes.get(u);
    for (const v of G.adj.get(u) || []) {
      const cv = G.nodes.get(v); if (!cv) continue;
      const nd = du + hav(cu, cv);
      if (nd > limitM) continue;
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); prev.set(v, u); hpush(open, [nd + hav(cv, goal), v]); }
    }
  }
  if (!dist.has(b)) return null;
  const path = [b]; let x = b; while (x !== a) { x = prev.get(x); if (x === undefined) return null; path.push(x); }
  return path.reverse().map((id) => G.nodes.get(id));
}
const pairCache = new Map();
const SNAP_END = Date.now() + 150 * 60e3; // au-delà, on garde les lignes droites pour ne pas dépasser le temps du workflow
async function snapRail(pats, routes, stops, shapes, segs) {
  // tronçons entre deux gares partagés par tous les trains qui y passent (évite de répéter le même tracé des milliers de fois)
  const segIdx = new Map();
  const segId = (key, pts) => { let i = segIdx.get(key); if (i === undefined) { i = segs.length; segIdx.set(key, i); segs.push(simplify(pts.map((c) => [+c[0].toFixed(5), +c[1].toFixed(5)]), 4)); } return i; };
  const todo = pats.map((p, i) => i).filter((i) => { if (pats[i][3] === -2 || !(pats[i][3] === undefined || pats[i][3] < 0)) return false; const t = routes[pats[i][0]][4]; return [0, 1, 2, 5, 7, 12].includes(t) || (t >= 100 && t <= 117) || (t >= 400 && t <= 405) || (t >= 900 && t <= 906); });
  if (!todo.length) return;
  let ok = 0;
  for (const pi of todo) {
    if (Date.now() > SNAP_END) break;
    const ids = pats[pi][1], pts = ids.map((i) => [stops[i][3], stops[i][2]]);
    const G = await railGraph(pts);
    if (!G.nodes.size) continue;
    const snap = pts.map((p) => nearestNode(G, p, 600));
    // gare hors du réseau ferré français (étranger, gare privée) : on garde ce tronçon en ligne droite,
    // mais le parcours n'est gardé que si la majorité est sur les vrais rails
    const P = (i) => (snap[i] === null ? pts[i] : G.nodes.get(snap[i]));
    const line = [], sd = [], sl = []; let total = 0, onRail = 0;
    for (let i = 0; i < ids.length; i++) {
      if (i === 0) { line.push(P(0)); sd.push(0); continue; }
      let seg = null;
      if (snap[i - 1] !== null && snap[i] !== null) {
        const key = snap[i - 1] + '>' + snap[i];
        seg = pairCache.get(key);
        if (seg === undefined) { const crow = hav(G.nodes.get(snap[i - 1]), G.nodes.get(snap[i])); seg = snap[i - 1] === snap[i] ? [G.nodes.get(snap[i])] : astar(G, snap[i - 1], snap[i], crow * 3 + 2000); pairCache.set(key, seg); }
      }
      let k;
      if (seg) { onRail++; k = snap[i - 1] + '>' + snap[i]; } else { seg = [P(i - 1), P(i)]; k = 'L' + P(i - 1).join(',') + '>' + P(i).join(','); }
      sl.push(segId(k, seg.length > 1 ? seg : [seg[0], seg[0]]));
      for (let j = 1; j < seg.length; j++) { total += hav(line[line.length - 1], seg[j]); line.push(seg[j]); }
      sd.push(Math.round(total));
    }
    if (line.length < 2 || onRail < Math.max(1, (ids.length - 1) * 0.6)) continue;
    // pats[3] = -2 : le tracé est la suite des tronçons pats[5] (distances pats[4] mesurées sur le tracé complet)
    pats[pi][3] = -2; pats[pi][4] = sd; pats[pi][5] = sl; ok++;
  }
  log('rails OSM :', ok, '/', todo.length, 'parcours recollés');
}

// ---------- un réseau ----------
const TYPE = (t) => t < 100 ? t : t < 200 ? 2 : t < 300 ? 3 : t < 400 ? 2 : t < 700 ? 1 : t < 900 ? 3 : t < 1000 ? 0 : t < 1300 ? 4 : t < 1400 ? 6 : t < 1500 ? 7 : 3; // types détaillés -> tram, métro, train, bus, bateau…
async function buildNetwork(key, buf, info, grid, opts = {}) {
  const f = opts.fichiers || entries(buf);
  if (!f['stops.txt'] || !f['stop_times.txt'] || !f['trips.txt']) throw new Error('GTFS incomplet');
  let tz = 'Europe/Paris';
  const AG = new Map(); table(text(f['agency.txt']), (g) => { if (g('agency_timezone')) tz = g('agency_timezone'); AG.set(g('agency_id'), g('agency_name')); });
  if (opts.decale) tz = 'Europe/Paris'; // heures ramenées à l'heure française

  const stopIdx = new Map(), stops = [];
  table(text(f['stops.txt']), (g) => {
    const lt = g('location_type') || '0';
    if (lt !== '0') return;
    const la = +g('stop_lat'), lo = +g('stop_lon');
    if (!la || !lo) return;
    stopIdx.set(g('stop_id'), stops.length);
    stops.push([g('stop_id'), g('stop_name'), +la.toFixed(5), +lo.toFixed(5)]);
  });
  const routeIdx = new Map(), routes = [];
  table(text(f['routes.txt']), (g) => {
    if (opts.types && !opts.types.has(g('route_type') === '' ? 3 : +g('route_type'))) return; // ex. IDF : métro, RER, Transilien, tram seulement
    if (opts.sauf && opts.sauf.test(AG.get(g('agency_id')) || '')) return; // déjà dans un autre jeu de données
    if (opts.sansLigne && opts.sansLigne[g('route_short_name')] > +new Date().toISOString().slice(0, 10).replace(/-/g, '')) return; // ligne coupée pour travaux
    routeIdx.set(g('route_id'), routes.length);
    const c = (g('route_color') || '').replace('#', ''), t = (g('route_text_color') || '').replace('#', '');
    routes.push([g('route_short_name') || g('route_long_name') || '?', g('route_long_name'), /^[0-9a-f]{6}$/i.test(c) ? c : '', /^[0-9a-f]{6}$/i.test(t) ? t : '', g('route_type') === '' ? 3 : opts.op ? (/Greater Anglia/.test(AG.get(g('agency_id')) || '') && g('route_type') === '4' ? 2 : TYPE(+g('route_type'))) : +g('route_type'), ...(opts.op ? [AG.get(g('agency_id')) || (AG.size === 1 ? [...AG.values()][0] : '')] : [])]);
  });
  const hsIdx = new Map(), hs = [];
  const H = (s) => { let i = hsIdx.get(s); if (i === undefined) { i = hs.length; hsIdx.set(s, i); hs.push(s); } return i; };
  const svcIdx = new Map(), svcs = [];
  const S = (s) => { let i = svcIdx.get(s); if (i === undefined) { i = svcs.length; svcIdx.set(s, i); svcs.push(s); } return i; };
  const tripIdx = new Map(), trips = [];
  table(text(f['trips.txt']), (g) => {
    const r = routeIdx.get(g('route_id'));
    if (r === undefined) return;
    tripIdx.set(g('trip_id'), trips.length);
    trips.push({ r, h: H(g('trip_headsign')), s: S(g('service_id')), id: g('trip_id'), sh: g('shape_id'), st: [] });
  });

  // calendrier : on ne garde que la fenêtre utile (J-2 à J+75)
  const now = new Date(), ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
  const lo = ymd(new Date(now - 2 * 864e5)), hi = ymd(new Date(+now + 75 * 864e5));
  const week = {}, dates = {};
  table(text(f['calendar.txt']), (g) => {
    const i = svcIdx.get(g('service_id')); if (i === undefined) return;
    const finC = opts.prolonge && g('end_date') < hi ? hi : g('end_date'); // semaine type d'un fichier officiel échu, gardée telle quelle
    if (finC < lo || g('start_date') > hi) return;
    week[i] = [['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => +g(d)).join(''), g('start_date'), finC];
  });
  table(text(f['calendar_dates.txt']), (g) => {
    const i = svcIdx.get(g('service_id')), d = g('date'); if (i === undefined || d < lo || d > hi) return;
    (dates[d] = dates[d] || {})[i] = +g('exception_type');
  });

  // jours ouvrés sans aucun métro dans le fichier officiel (TMB : les vendredis de janvier 2027) : on reprend l'horaire de la veille
  if (opts.comble) {
    const met = new Set(); for (const t of trips) if (+routes[t.r][4] === 1) met.add(t.s);
    const vie = (d) => [...met].filter((i) => { const e = (dates[d] || {})[i]; if (e) return e === 1; const w = week[i]; return !!w && d >= w[1] && d <= w[2] && w[0][(new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6))).getUTCDay() + 6) % 7] === '1'; });
    let veille = []; for (let k = -2; k <= 75; k++) { const D = new Date(+now + k * 864e5), d = ymd(D), v = vie(d); if (!v.length && veille.length && D.getUTCDay() % 6) { dates[d] = dates[d] || {}; for (const i of veille) dates[d][i] = 1; console.log('comblé', d); } else if (v.length) veille = v; }
  }

  // métros à fréquence (frequencies.txt) : une course type répétée toutes les n secondes
  const freq = new Map(); table(text(f['frequencies.txt']), (g) => { const a = sec(g('start_time')), b = sec(g('end_time')), h = +g('headway_secs'); if (a !== null && b > a && h >= 30) (freq.get(g('trip_id')) || freq.set(g('trip_id'), []).get(g('trip_id'))).push([a, b, h]); });

  // horaires : regroupés par course
  let rows = 0;
  await tableStream(f['stop_times.txt'], (r, h) => {
    const t = tripIdx.get(r[h.trip_id]); if (t === undefined) return;
    const si = stopIdx.get(r[h.stop_id]); if (si === undefined) return;
    const dep = sec(r[h.departure_time]) ?? sec(r[h.arrival_time]);
    const seq = +r[h.stop_sequence];
    // 1 = pas de montée, 2 = pas de descente, 4 = montée à réserver, 8 = descente à réserver
    const pu = r[h.pickup_type], dr = r[h.drop_off_type], fl = (pu === '1' ? 1 : pu === '2' ? 4 : 0) | (dr === '1' ? 2 : dr === '2' ? 8 : 0); // « 3 » = faire signe au conducteur : rien à réserver
    if (fl) (trips[t].fl = trips[t].fl || new Map()).set(seq, fl);
    trips[t].st.push(seq, si, dep === null ? -1 : dep);
    rows++;
  });

  // parcours : même suite d'arrêts et mêmes temps de parcours (relatifs au départ)
  let faux = 0, resa = 0, sens = 0;
  const patKey = new Map(), pats = [], tout = [], used = new Set(), patShape = [];
  for (const tr of trips) {
    const a = tr.st; if (a.length < 6) continue;
    const n = a.length / 3, ord = [...Array(n).keys()].sort((x, y) => a[x * 3] - a[y * 3]);
    const ids = ord.map((i) => a[i * 3 + 1]);
    let times = ord.map((i) => a[i * 3 + 2]);
    // heures manquantes : interpolées
    for (let i = 0; i < times.length; i++) if (times[i] < 0) {
      let p = i - 1; while (p >= 0 && times[p] < 0) p--;
      let q = i + 1; while (q < times.length && times[q] < 0) q++;
      times[i] = p >= 0 && q < times.length ? Math.round(times[p] + (times[q] - times[p]) * (i - p) / (q - p)) : p >= 0 ? times[p] : q < times.length ? times[q] : 0;
    }
    if (times.some((x, i) => i && x < times[i - 1])) { faux++; continue; } // horaire incohérent dans la source
    const t0 = times[0] + (opts.decale || 0), off = times.map((x) => x - times[0]);
    let fl = '';
    if (tr.fl) {
      const F = ord.map((i) => tr.fl.get(a[i * 3]) || 0); F[F.length - 1] &= ~5; F[0] &= ~10;
      if (F.some((x) => x & 12)) resa++; if (F.some((x) => x & 3)) sens++;
      if (F.slice(0, -1).every((x) => x & 1)) continue; // course sans aucune montée possible
      if (F.some((x) => x)) fl = F.map((x) => x.toString(16)).join('');
    }
    const k = tr.r + '|' + ids.join(',') + '|' + off.join(',') + (fl ? '|' + fl : '');
    let pi = patKey.get(k);
    if (pi === undefined) { pi = pats.length; patKey.set(k, pi); pats.push([tr.r, ids, off]); if (fl) pats[pi][6] = fl; patShape.push(tr.sh); }
    if (freq.has(tr.id)) for (const [a, b, h] of freq.get(tr.id)) for (let t = a; t < b; t += h) tout.push([pi, t + (opts.decale || 0), tr.s, tr.h, tr.id]);
    else tout.push([pi, t0, tr.s, tr.h, tr.id]);
    ids.forEach((i) => used.add(i));
    tr.st = null;
  }
  if (faux || resa || sens) log('  ', key, '· horaires incohérents écartés', faux, '· courses à réserver', resa, '· arrêts à sens unique', sens);
  if (!tout.length) throw new Error('aucune course');
  // on ne garde que les arrêts desservis, renumérotés
  const remap = new Map(), keptStops = [];
  stops.forEach((s, i) => { if (used.has(i)) { remap.set(i, keptStops.length); keptStops.push(s); } });
  // tracés réels (shapes.txt) : simplifiés, avec la position de chaque arrêt le long du tracé
  const wanted = new Set(patShape.filter(Boolean)), raw = new Map();
  if (wanted.size && f['shapes.txt']) await tableStream(f['shapes.txt'], (r, h) => {
    const id = r[h.shape_id]; if (!wanted.has(id)) return;
    let a = raw.get(id); if (!a) raw.set(id, (a = []));
    a.push([+r[h.shape_pt_sequence], +(+r[h.shape_pt_lon]).toFixed(5), +(+r[h.shape_pt_lat]).toFixed(5)]);
  });
  const shapes = [], shIdx = new Map();
  const mx = (lo, la0) => lo * 111320 * Math.cos(la0 * Math.PI / 180);
  for (let pi = 0; pi < pats.length; pi++) {
    const id = patShape[pi], a = id && raw.get(id);
    if (!a || a.length < 2) { pats[pi][3] = -1; continue; }
    let si = shIdx.get(id);
    if (si === undefined) {
      a.sort((x, y) => x[0] - y[0]);
      const pts = simplify(a.map((x) => [x[1], x[2]]), 4);
      si = shapes.length; shIdx.set(id, si); shapes.push(pts);
    }
    // distance (m) de chaque arrêt le long du tracé, en avançant toujours
    const pts = shapes[si], la0 = pts[0][1], cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(mx(pts[i][0] - pts[i - 1][0], la0), (pts[i][1] - pts[i - 1][1]) * 110540));
    let seg = 0; const sd = [];
    for (const st of pats[pi][1]) {
      const s = stops[st]; let best = Infinity, bd = cum[seg];
      for (let i = seg; i < pts.length - 1 && i < seg + 400; i++) {
        const ax = mx(pts[i][0], la0), ay = pts[i][1] * 110540, bx = mx(pts[i + 1][0], la0), by = pts[i + 1][1] * 110540, px = mx(s[3], la0), py = s[2] * 110540;
        const L = (bx - ax) ** 2 + (by - ay) ** 2, t = L ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L)) : 0;
        const d = Math.hypot(ax + t * (bx - ax) - px, ay + t * (by - ay) - py);
        if (d < best) { best = d; bd = cum[i] + t * Math.sqrt(L); if (d < 15) { seg = i; } }
      }
      if (best > 300) { sd.length = 0; break; } // tracé incohérent : on l'ignore
      sd.push(Math.round(bd)); seg = Math.max(seg, cum.findIndex((c) => c >= bd) - 1, 0);
    }
    if (sd.length !== pats[pi][1].length) { pats[pi][3] = -1; continue; }
    pats[pi][3] = si; pats[pi][4] = sd;
  }
  const segs = [];
  // les métros et trams partout, et les trains hors de France, sur les voies d'OpenStreetMap
  try { recolle(pats, routes, stops, segs, simplify, log, key, opts.sansRails ? null : ['metro', 'tram']); } catch (e) { log('voies', key, e.message); }
  if (!opts.sansRails) try { await snapRail(pats, routes, stops, shapes, segs); } catch (e) { log('rails', key, e.message); }
  for (const p of pats) p[1] = p[1].map((i) => remap.get(i));
  tout.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  // « Hauptbahnhof » tout court : on reprend le nom de la même gare écrit en entier (Nürnberg Hbf…)
  if (opts.op) { const G = keptStops.filter((s) => /.{3,} (Hbf|Hauptbahnhof)/.test(s[1])); for (const s of keptStops) if (/^(Hauptbahnhof|Hbf)$/.test(s[1])) { const q = G.find((x) => Math.abs(x[2] - s[2]) < 0.006 && Math.abs(x[3] - s[3]) < 0.009); if (q) s[1] = q[1]; } }
  if (opts.op && !Object.keys(week).length && !Object.keys(dates).length) throw new Error('fichier périmé : plus aucun jour de service');
  const net = { v: 2, tz, routes, stops: keptStops, pats, shapes, segs, trips: tout, hs, cal: { w: week, d: dates } };
  if (opts.decoupe) return decouper(key, net, grid, rows, opts.decoupe);
  return ecrire(key, net, grid, rows);
}
// un pays entier est trop lourd à charger pour un seul trajet : les trains d'un côté, le reste par zone d'environ 60 km
function decouper(base, net, grid, rows, f = 1) {
  const G = new Map(), rail = (t) => t === 2 || (t >= 100 && t <= 117);
  net.pats.forEach((p, pi) => {
    let z = 'rail';
    if (!rail(net.routes[p[0]][4])) { let la = 0, lo = 0; for (const i of p[1]) { la += net.stops[i][2]; lo += net.stops[i][3]; } z = Math.floor(la / p[1].length / 0.55 / f) + '_' + Math.floor(lo / p[1].length / 0.85 / f); }
    (G.get(z) || G.set(z, []).get(z)).push(pi);
  });
  const par = new Map(); net.trips.forEach((t) => { (par.get(t[0]) || par.set(t[0], []).get(t[0])).push(t); });
  const out = [];
  for (const [z, L] of G) {
    const idx = () => { const m = new Map(), l = []; return { l, get: (i, f) => { let k = m.get(i); if (k === undefined) { k = l.length; m.set(i, k); l.push(f(i)); } return k; } }; };
    const S = idx(), R = idx(), H = idx(), C = idx(), X = idx(), SG = idx(), pats = [], trips = [];
    for (const pi of L) {
      const p = net.pats[pi], n = pats.length;
      pats.push([R.get(p[0], (i) => net.routes[i]), p[1].map((i) => S.get(i, (k) => net.stops[k])), p[2], p[3] >= 0 ? X.get(p[3], (i) => net.shapes[i]) : p[3] === -2 ? -2 : -1, ...(p[3] >= 0 ? [p[4]] : p[3] === -2 ? [p[4], p[5].map((i) => SG.get(i, (k) => net.segs[k]))] : [])]);
      if (p[6]) pats[n][6] = p[6];
      for (const t of par.get(pi) || []) trips.push([n, t[1], C.get(t[2], (i) => i), H.get(t[3], (i) => net.hs[i]), t[4]]);
    }
    if (trips.length < 20) continue;
    const w = {}, d = {}; C.l.forEach((o, i) => { if (net.cal.w[o]) w[i] = net.cal.w[o]; });
    const inv = new Map(C.l.map((o, i) => [o, i])); for (const [day, m] of Object.entries(net.cal.d)) for (const [o, v] of Object.entries(m)) { const i = inv.get(+o); if (i !== undefined) (d[day] = d[day] || {})[i] = v; }
    const cp = {}; for (const r of R.l) cp[r[5] || ''] = (cp[r[5] || ''] || 0) + 1;
    out.push({ key: base + '-' + z, rail: z === 'rail', op: (Object.entries(cp).sort((a, b) => b[1] - a[1])[0] || [''])[0], ...ecrire(base + '-' + z, { v: 2, tz: net.tz, routes: R.l, stops: S.l, pats, shapes: X.l, segs: SG.l, trips, hs: H.l, cal: { w, d } }, grid, 0) });
  }
  return { parts: out, trips: net.trips.length, stops: net.stops.length, rows };
}
const CREE = new Date().toISOString(); // numéro de la nuit : l'appli ne mélange jamais les horaires de deux nuits
function ecrire(key, net, grid, rows) {
  net.v = 3; net.id = CREE;
  // les longs tracés sont rangés à part, par petits paquets : on ne les lit que pour les trajets affichés
  for (const [nom, lot, f, n] of [['shapes', 40, 's', 'gs'], ['segs', 250, 't', 'gt']]) {
    const L = net[nom]; delete net[n]; if (!L || !L.length || JSON.stringify(L).length < 4e5) continue;
    mkdirSync(`${OUT}/n/${key}`, { recursive: true });
    for (let i = 0; i < L.length; i += lot) writeFileSync(`${OUT}/n/${key}/${f}${i / lot}.json.gz`, gzipSync(JSON.stringify({ id: CREE, l: L.slice(i, i + lot) }), { level: 9 }));
    net[n] = [lot, L.length]; net[nom] = [];
  }
  const { routes, stops: keptStops, pats, trips: tout, tz } = net;
  mkdirSync(`${OUT}/n/${key}`, { recursive: true });
  const gz = gzipSync(JSON.stringify(net), { level: 9 });
  if (gz.length > 95e6) throw new Error(`données trop grosses pour GitHub (${Math.round(gz.length / 1e6)} Mo compressés)`);
  writeFileSync(`${OUT}/n/${key}/net.json.gz`, gz);
  let la0 = 90, la1 = -90, lo0 = 180, lo1 = -180;
  keptStops.forEach((s, i) => {
    const k = Math.floor(s[2] * 10) + '_' + Math.floor(s[3] * 10);
    (grid[k] = grid[k] || []).push([key, i, s[1], s[2], s[3]]);
    la0 = Math.min(la0, s[2]); la1 = Math.max(la1, s[2]); lo0 = Math.min(lo0, s[3]); lo1 = Math.max(lo1, s[3]);
  });
  return { stops: keptStops.length, routes: routes.length, trips: tout.length, pats: pats.length, rows, bbox: [lo0, la0, lo1, la1], tz };
}

// ---------- Île-de-France : arrêts et lignes (le temps réel vient de l'API PRIM) ----------
function csvAuto(str) {
  const first = str.slice(0, str.indexOf('\n'));
  const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let head = null;
  for (let line of str.split('\n')) {
    line = line.replace(/\r$/, '');
    if (!line) continue;
    const r = sep === ',' ? splitRow(line) : (() => { const o = []; let f = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"') { if (line[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; } else if (c === '"') q = true; else if (c === ';') { o.push(f); f = ''; } else f += c; } o.push(f); return o; })();
    if (!head) { head = r.map((h) => h.trim().replace(/^﻿/, '').toLowerCase()); continue; }
    const o = {}; head.forEach((h, i) => (o[h] = (r[i] || '').trim())); rows.push(o);
  }
  log('colonnes :', head && head.join(' | '));
  return rows;
}
const pick = (o, ...names) => { for (const n of names) if (o[n] !== undefined && o[n] !== '') return o[n]; return ''; };
async function buildIdfm(grid) {
  const base = 'https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/';
  const get = async (ds) => { const r = await fetch(base + ds + '/exports/csv?delimiter=%3B', { headers: UA, signal: AbortSignal.timeout(300000) }); if (!r.ok) throw new Error(ds + ' HTTP ' + r.status); return csvAuto(await r.text()); };
  const lines = {};
  for (const l of await get('referentiel-des-lignes')) {
    const id = pick(l, 'id_line', 'idline'); if (!id) continue;
    const m = (pick(l, 'transportmode') || '').toLowerCase();
    lines[id] = [pick(l, 'shortname_line', 'name_line') || id, (pick(l, 'colourweb_hexa') || '').replace('#', ''), (pick(l, 'textcolourweb_hexa') || '').replace('#', ''),
      { metro: 1, rail: 2, tram: 0, bus: 3, funicular: 7, cableway: 6, water: 4 }[m] ?? 3, pick(l, 'name_line')];
  }
  const stops = new Map();
  for (const a of await get('arrets-lignes')) {
    const sid = pick(a, 'stop_id'), lat = +pick(a, 'stop_lat'), lon = +(pick(a, 'stop_lon', 'stop_long'));
    let la = lat, lo = lon;
    if ((!la || !lo) && a.pointgeo) { const [x, y] = a.pointgeo.split(',').map(Number); la = x; lo = y; }
    if (!sid || !la || !lo) continue;
    const s = stops.get(sid) || { name: pick(a, 'stop_name'), la, lo, l: new Set() };
    const rid = pick(a, 'route_id', 'id').replace(/^IDFM:/, ''); if (rid) s.l.add(rid);
    stops.set(sid, s);
  }
  if (!stops.size) throw new Error('aucun arrêt lu');
  const list = [];
  for (const [sid, s] of stops) {
    const k = Math.floor(s.la * 10) + '_' + Math.floor(s.lo * 10);
    (grid[k] = grid[k] || []).push(['idfm', sid.replace(/^IDFM:/, ''), s.name, +s.la.toFixed(5), +s.lo.toFixed(5)]);
    list.push([sid.replace(/^IDFM:/, ''), [...s.l]]);
  }
  mkdirSync(`${OUT}/n/idfm`, { recursive: true });
  writeFileSync(`${OUT}/n/idfm/lines.json.gz`, gzipSync(JSON.stringify({ lines, stops: list })));
  return { key: 'idfm', name: 'Île-de-France Mobilités', area: 'Île-de-France', publisher: 'Île-de-France Mobilités', licence: 'odc-odbl', rt: [], prim: true, stops: stops.size, routes: Object.keys(lines).length };
}

// ---------- une source en panne cette nuit : on garde ses derniers horaires connus (dix jours au plus) ----------
const VEILLE = ['https://raw.githubusercontent.com/transportsligneo-hue/escaleo-donnees/data/', 'https://raw.githubusercontent.com/transportsligneo-hue/escaleo-donnees/06c48a227ca88add62b1cf2a06b78895664f081d/']; // la seconde : données complètes du 27/12/2026
async function reprendre(nets, grid, pays, faits, vides) {
  const la = new Set(nets.map((n) => n.key)), auj = new Date().toISOString().slice(0, 10), jeu = (k) => k.replace(/-\d+$/, ''), J = new Set([...faits].map(jeu));
  const base = (k) => pays.filter((p) => k === p || new RegExp('^' + p + '-(-?\\d+_-?\\d+|rail)$').test(k)).sort((a, b) => b.length - a.length)[0];
  for (const U of VEILLE) {
    let L; try { const r = await fetch(U + 'networks.json', { headers: UA, signal: AbortSignal.timeout(60000) }); if (!r.ok) continue; L = (await r.json()).networks; } catch { continue; }
    for (const n of L) {
      if (la.has(n.key) || vides.has(n.key) || n.key === 'idfm' || n.key === 'it-turin') continue;
      const b = base(n.key), idf = /^idfm-(ferre|bus)/.exec(n.key); if (b ? faits.has(b) : idf ? nets.some((x) => x.key.startsWith(idf[0])) : J.has(jeu(n.key))) continue;
      const depuis = n.repris || auj; if (new Date(auj) - new Date(depuis) > 10 * 864e5) continue;
      try {
        const r = await fetch(`${U}n/${n.key}/net.json.gz`, { headers: UA, signal: AbortSignal.timeout(120000) }); if (!r.ok) throw new Error('HTTP ' + r.status);
        const net = JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8')), z = [1, 2, 3].map((i) => new Date(Date.now() + i * 864e5).toISOString().slice(0, 10).replace(/-/g, ''));
        if (!Object.values(net.cal.w).some((w) => w[1] <= z[2] && w[2] >= z[0]) && !z.some((d) => Object.values(net.cal.d[d] || {}).includes(1))) continue; // plus de service prévu : rien à garder
        for (const [nom, f, g] of [['shapes', 's', 'gs'], ['segs', 't', 'gt']]) if (net[g]) { const [lot, nb] = net[g], P = []; for (let i = 0; i < nb; i += lot) P.push(fetch(`${U}n/${n.key}/${f}${i / lot}.json.gz`, { headers: UA, signal: AbortSignal.timeout(60000) }).then(async (q) => { if (!q.ok) throw new Error('tracé ' + q.status); return JSON.parse(gunzipSync(Buffer.from(await q.arrayBuffer())).toString('utf8')).l; })); net[nom] = (await Promise.all(P)).flat(); }
        const st = ecrire(n.key, net, grid, 0); nets.push({ ...n, ...st, rows: n.rows, repris: depuis }); la.add(n.key); log('REPRIS', n.key, n.name, '· depuis', depuis);
      } catch (e) { log('reprise impossible', n.key, e.message); }
    }
  }
}

// ---------- programme ----------
const main = async () => {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(`${OUT}/g`, { recursive: true });
  if (process.env.TEST_ZIP) { // essai local sur un fichier GTFS
    const grid = {}; const { readFileSync } = await import('node:fs');
    const st = await buildNetwork('test-0', readFileSync(process.env.TEST_ZIP), {}, grid); log(st);
    for (const [k, v] of Object.entries(grid)) writeFileSync(`${OUT}/g/${k}.json`, JSON.stringify(v));
    writeFileSync(`${OUT}/networks.json`, JSON.stringify({ networks: [{ key: 'test-0', name: 'Réseau urbain Essai', publisher: 'Essai', rt: [], ...st }] })); return;
  }
  log('Liste des jeux de données…');
  const all = await (await fetch('https://transport.data.gouv.fr/api/datasets', { headers: UA })).json();
  // noms commerciaux des réseaux (Fil Bleu, TCL, Rémi…) et repérage des agrégats et lignes scolaires
  const OFFRES = new Map();
  try {
    const { readFileSync } = await import('node:fs');
    const txt = readFileSync(new URL('./offres.csv', import.meta.url), 'utf8');
    table(txt, (g) => OFFRES.set(g('dataset_id'), { offer: g('offer_names'), agg: g('is_agregat') === 'true', sco: g('is_scolaire') === 'true' }));
    log(OFFRES.size, 'noms commerciaux');
  } catch (e) { log('noms commerciaux indisponibles', e.message); }
  const isIdfm = (d) => /le-de-france mobilit|IDFM/i.test((d.publisher && d.publisher.name || '') + ' ' + (d.title || ''));
  const transit = all.filter((d) => d.type === 'public-transit' && !/agr[ée]gat|aggregat/i.test(d.title || '') && !isIdfm(d) && !(OFFRES.get(d.id) || {}).agg);
  log(transit.length, 'jeux de transport public');
  const grid = {}, nets = [], faits = new Set(), vides = new Set(); // faits : jeux lus cette nuit ; vides : lus, mais sans aucune course à venir
  let ok = 0, ko = 0, total = 0;
  for (const d of transit) {
    if (ONLY && !ONLY.test(d.title + ' ' + d.slug)) continue;
    const gtfs = (d.resources || []).filter((r) => (r.format || '').toUpperCase() === 'GTFS' && r.is_available !== false && r.type !== 'documentation');
    const rt = (d.resources || []).filter((r) => (r.format || '').toLowerCase() === 'gtfs-rt' && r.is_available !== false).map((r) => ({ url: r.url || r.original_url, title: r.title || '' }));
    for (let i = 0; i < gtfs.length; i++) {
      const r = gtfs[i], key = `${d.id}-${i}`;
      try {
        const res = await fetch(r.url || r.original_url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(180000) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const len = +res.headers.get('content-length') || 0;
        if (len > MAX_ZIP) throw new Error(`trop gros (${Math.round(len / 1e6)} Mo)`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > MAX_ZIP) throw new Error(`trop gros (${Math.round(buf.length / 1e6)} Mo)`);
        const st = await buildNetwork(key, buf, d, grid);
        total += st.rows; ok++; faits.add(key);
        nets.push({
          key, name: d.title, offer: ((OFFRES.get(d.id) || {}).offer || '').includes(',') ? '' : (OFFRES.get(d.id) || {}).offer || '', scolaire: !!(OFFRES.get(d.id) || {}).sco, area: d.covered_area && (d.covered_area.name || d.covered_area.type) || '', publisher: d.publisher && d.publisher.name || '',
          licence: d.licence || '', page: d.page_url || '', resource: r.title || '', rt: rt.map((x) => x.url), rtTitles: rt.map((x) => x.title),
          ...st,
        });
        log('OK', key, d.title, '·', st.stops, 'arrêts', st.trips, 'courses', st.rows, 'horaires');
      } catch (e) {
        ko++; if (/aucune course|incomplet/.test(e.message)) vides.add(key);
        log('KO', key, d.title, '·', e.message);
      }
    }
  }
  // Belgique : les quatre opérateurs, données ouvertes (CC BY 4.0, TEC en CC0), avec une adresse de secours pour chacun
  // retards en direct (GTFS-RT ouverts, sans clé) : numéros de course vérifiés contre nos horaires le 27/12/2026
  const DIRECT = {
    'nl': ['https://gtfs.ovapi.nl/nl/tripUpdates.pb', 'https://gtfs.ovapi.nl/nl/trainUpdates.pb'],
    'de': ['https://realtime.gtfs.de/realtime-free.pb'],
    'de-fv': ['https://realtime.gtfs.de/realtime-free.pb'],
    'de-rv': ['https://realtime.gtfs.de/realtime-free.pb'],
    'es-cercanias': ['https://gtfsrt.renfe.com/trip_updates.pb'],
    'es-renfe': ['https://gtfsrt.renfe.com/trip_updates_LD.pb'],
    'es-malaga': ['https://gtfs.emtmalaga.es/GTFSRTapi/api/tripupdate'],
    'es-amb': ['https://www.ambmobilitat.cat/transit/trips-updates/trips.bin'],
    'es-bilbao': ['https://ctb-gtfs-rt.s3.eu-south-2.amazonaws.com/metro-bilbao-trip-updates.pb'],
    'it-rome': ['https://romamobilita.it/sites/default/files/rome_rtgtfs_trip_updates_feed.pb'],
    'it-venisebus': ['https://tpl.actv.it/aut/GTFSRT/tripUpdates'],
    'no': ['https://api.entur.io/realtime/v1/gtfs-rt/trip-updates'],
    'fi-hsl': ['https://realtime.hsl.fi/realtime/trip-updates/v2/hsl'],
    'fi-trains': ['https://rata.digitraffic.fi/api/v1/trains/gtfs-rt-updates'],
    'cz-prague': ['https://api.golemio.cz/v2/vehiclepositions/gtfsrt/trip_updates.pb'],
    'pl-cracovietram': ['https://gtfs.ztp.krakow.pl/TripUpdates_T.pb'],
    'pl-cracoviebus': ['https://gtfs.ztp.krakow.pl/TripUpdates_A.pb'],
    'pl-poznan': ['https://www.ztm.poznan.pl/pl/dla-deweloperow/getGtfsRtFile/?file=trip_updates.pb'],
    'pl-szczecin': ['https://www.zditm.szczecin.pl/storage/gtfs/gtfs-rt-trips.pb'],
    'ro-bucarest': ['https://gtfs.tpbi.ro/api/gtfs-rt/tripUpdates'],
    'bg-sofia': ['https://gtfs.sofiatraffic.bg/api/v1/trip-updates'],
  };
  const VOISINS = [
    { key: 'be-sncb', name: 'SNCB · trains de Belgique', offer: 'SNCB', pays: 'BE', licence: 'cc-by-4.0', urls: ['https://data.gtfs.be/sncb/gtfs/be-sncb-gtfs.zip', 'https://gtfs.irail.be/nmbs/gtfs/latest.zip'] },
    { key: 'be-stib', name: 'STIB · Bruxelles', offer: 'STIB', pays: 'BE', licence: 'cc-by-4.0', urls: ['https://data.gtfs.be/stib/gtfs/be-stib-gtfs.zip', 'https://gtfs.irail.be/mivb/gtfs/latest.zip'] },
    { key: 'be-tec', name: 'TEC · Wallonie', offer: 'TEC', pays: 'BE', licence: 'cc0', decoupe: 1, urls: ['https://opendata.tec-wl.be/Current%20GTFS/TEC-GTFS.zip', 'https://data.gtfs.be/tec/gtfs/be-tec-gtfs.zip'] },
    { key: 'be-delijn', name: 'De Lijn · Flandre', offer: 'De Lijn', pays: 'BE', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://data.gtfs.be/delijn/gtfs/be-delijn-gtfs.zip', 'https://gtfs.irail.be/de-lijn/gtfs/latest.zip'] },
    { key: 'nl', name: 'Pays-Bas', pays: 'NL', sauf: /De Lijn|NMBS|Eurostar/i, licence: 'cc0', decoupe: 1, urls: ['https://gtfs.ovapi.nl/nl/gtfs-nl.zip', 'http://gtfs.ovapi.nl/nl/gtfs-nl.zip'] },
    { key: 'lu', name: 'Luxembourg', pays: 'LU', licence: 'cc0', decoupe: 1, ckan: 'https://data.public.lu/api/1/datasets/horaires-et-arrets-des-transport-publics-gtfs/' },
    { key: 'ch', name: 'Suisse', pays: 'CH', sauf: /Chemins de fer Français/i, licence: 'opendata.swiss terms_by', decoupe: 1, urls: ['https://data.opentransportdata.swiss/en/dataset/timetable-2027-gtfs2020/permalink', 'https://data.opentransportdata.swiss/dataset/timetable-2027-gtfs2020/permalink', 'https://data.opentransportdata.swiss/en/dataset/timetable-2026-gtfs2020/permalink'] },
    { key: 'de-fv', name: 'Allemagne · trains longue distance', offer: 'Deutsche Bahn', pays: 'DE', licence: 'cc-by-4.0', urls: ['https://download.gtfs.de/germany/fv_free/latest.zip'] },
    { key: 'de-rv', name: 'Allemagne · trains régionaux', offer: 'DB Regio', pays: 'DE', licence: 'cc-by-4.0', urls: ['https://download.gtfs.de/germany/rv_free/latest.zip'] },
    { key: 'de', name: 'Allemagne', pays: 'DE', sauf: /Flixbus|BlaBla/i, licence: 'cc-by-4.0', decoupe: 1, urls: ['https://download.gtfs.de/germany/nv_free/latest.zip'] },
    { key: 'es-renfe', name: 'Renfe · trains d’Espagne', offer: 'Renfe', pays: 'ES', licence: 'cc-by-4.0', urls: ['https://ssl.renfe.com/gtransit/Fichero_AV_LD/google_transit.zip'] },
    { key: 'es-cercanias', name: 'Renfe Cercanías · trains de banlieue', offer: 'Renfe Cercanías', pays: 'ES', licence: 'cc-by-4.0', urls: ['https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip'] },
    { key: 'es-emtmad', name: 'EMT Madrid', offer: 'EMT Madrid', pays: 'ES', licence: 'Powered by CRTM', urls: ['https://crtm.maps.arcgis.com/sharing/rest/content/items/868df0e58fca47e79b942902dffd7da0/data'] },
    { key: 'it-milan', name: 'ATM Milan', offer: 'ATM', pays: 'IT', licence: 'cc-by-4.0', urls: ['https://dati.comune.milano.it/gtfs.zip'] },
    { key: 'it-rome', name: 'ATAC Rome', offer: 'ATAC', pays: 'IT', licence: 'cc-by', urls: ['https://romamobilita.it/sites/default/files/rome_static_gtfs.zip', 'https://romamobilita.it/wp-content/uploads/drupal/rome_static_gtfs.zip'] },
    { key: 'at-vienne', name: 'Wiener Linien · Vienne', offer: 'Wiener Linien', pays: 'AT', licence: 'cc-by-4.0', urls: ['http://www.wienerlinien.at/ogd_realtime/doku/ogd/gtfs/gtfs.zip', 'https://www.wienerlinien.at/ogd_realtime/doku/ogd/gtfs/gtfs.zip'] },
    { key: 'pt-carris', name: 'Carris · Lisbonne', offer: 'Carris', pays: 'PT', licence: 'cc0', decale: 3600, urls: ['https://gateway.carris.pt/gateway/gtfs/api/v2.8/GTFS'] },
    { key: 'it-trenitalia', name: 'Trenitalia · trains d’Italie', offer: 'Trenitalia', pays: 'IT', licence: 'NAP Italia (CCISS)', source: 'netex', netex: { nom: 'Trenitalia' }, urls: ['https://www.cciss.it/nap/mmtis/public/api/v1/download/blob/Asset/1080596/checkedResource'] },
    { key: 'it-italo', name: 'Italo · trains à grande vitesse', offer: 'Italo', pays: 'IT', licence: 'NAP Italia (CCISS)', source: 'netex', netex: { nom: 'Italo', ligne: 'Italo', couleur: '9E1B32' }, urls: ['https://www.cciss.it/nap/mmtis/public/api/v1/download/blob/Asset/1814124/checkedResource'] },
    { key: 'gb-tfl', name: 'Transport for London', offer: 'TfL', pays: 'GB', licence: 'TfL open data', source: 'tfl', decale: 3600, urls: ['https://api.tfl.gov.uk'] },
    // clés gratuites, rangées dans les secrets GitHub (jamais écrites dans les fichiers publiés) ; sans clé, la ligne est sautée
    { key: 'es-tmb', name: 'TMB · métro et bus de Barcelone', offer: 'TMB', pays: 'ES', licence: 'TMB open data', comble: 1, urls: ['https://files.mobilitydatabase.org/mdb-2359/latest.zip'] },
    { key: 'se', name: 'Suède', offer: '', pays: 'SE', licence: 'cc0 Trafiklab', decoupe: 1, sauf: /flixbus/i, urls: ['https://api.transitous.org/gtfs/se_Trafiklab.gtfs.zip'] },
    { key: 'es-bilbobus', name: 'Bilbobus', offer: 'Bilbobus', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1460'] : [] },
    { key: 'es-dbus', name: 'dBus', offer: 'dBus', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1196'] : [] },
    { key: 'es-euskotren', name: 'Euskotren', offer: 'Euskotren', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1263'] : [] },
    { key: 'es-pamplona', name: 'TCC Pamplona', offer: 'TCC Pamplona', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1177'] : [] },
    { key: 'es-cordoue', name: 'AUCORSA', offer: 'AUCORSA', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1573'] : [] },
    { key: 'es-andalousie', name: 'Consorcios de Andalucía', offer: 'Consorcios de Andalucía', pays: 'ES', licence: 'NAP España', cle: 1, decoupe: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1562'] : [] },
    { key: 'es-grenade', name: 'Rober Granada', offer: 'Rober Granada', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1564'] : [] },
    { key: 'es-metrograna', name: 'Metro de Granada', offer: 'Metro de Granada', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1568'] : [] },
    { key: 'es-seville', name: 'TUSSAM', offer: 'TUSSAM', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1567'] : [] },
    { key: 'es-metrosev', name: 'Metro de Sevilla', offer: 'Metro de Sevilla', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1583'] : [] },
    { key: 'es-zaragoza', name: 'Avanza Zaragoza', offer: 'Avanza Zaragoza', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1176'] : [] },
    { key: 'es-tramzgz', name: 'Tranvía de Zaragoza', offer: 'Tranvía de Zaragoza', pays: 'ES', licence: 'NAP España', cle: 1, urls: process.env.NAP_ES_KEY ? ['https://nap.transportes.gob.es/api/Fichero/download/1687'] : [] },
    { key: 'es-madinter', name: 'Autobuses interurbanos · Madrid', offer: 'Interurbanos Madrid', pays: 'ES', licence: 'Powered by CRTM', urls: ['https://www.arcgis.com/sharing/rest/content/items/885399f83408473c8d815e40c5e702b7/data'] },
    { key: 'es-madurb', name: 'Autobuses urbanos · Madrid', offer: 'Urbanos Madrid', pays: 'ES', licence: 'Powered by CRTM', urls: ['https://www.arcgis.com/sharing/rest/content/items/357e63c2904f43aeb5d8a267a64346d8/data'] },
    { key: 'es-metromad', name: 'Metro de Madrid', offer: 'Metro de Madrid', pays: 'ES', licence: 'Powered by CRTM', prolonge: 1, lib: 'Fréquence habituelle', sansLigne: { 6: 20270104 }, urls: ['https://files.mobilitydatabase.org/mdb-794/latest.zip'] }, // fichier officiel de mai 2025, le plus récent publié ; ligne 6 coupée du 26/12 au 4/1
    { key: 'gr-athenes', name: 'OASA · bus et trolleys d’Athènes', offer: 'OASA', pays: 'GR', licence: 'cc-by-4.0 data.gov.gr', decale: -3600, decoupe: 1, prolonge: 1, lib: 'Horaire habituel', urls: ['https://data.gov.gr/dataset/fb049bb1-aea6-4443-95fa-8b941dd6a057/resource/119db488-16ea-4c76-b560-41c472872390/download/osy_gtfs.rar'] },
    { key: 'gr-thess', name: 'OSETH · Thessalonique', offer: 'OSETH', pays: 'GR', licence: 'cc-by-4.0 data.gov.gr', decale: -3600, ckan: 'https://data.gov.gr/api/3/action/package_show?id=dedomena-astikon-sygkoinonion-p-e-thessalonikis', urls: ['https://data.gov.gr/dataset/42c9a7da-c86c-48b1-914c-f340e8bef00d/resource/86693f64-4ae7-4476-814e-9cddfda3024a/download/20261215_gtfs.zip'] },
    { key: 'gr-metroath', name: 'STASY · métro et tram d’Athènes', offer: 'STASY', pays: 'GR', licence: 'cc-by-4.0', decale: -3600, urls: ['https://gtfs.sorunome.de/athensmetro.zip'] },
    { key: 'gr-metrothess', name: 'Métro de Thessalonique', offer: 'Thessaloniki Metro', pays: 'GR', licence: 'cc-by-4.0', decale: -3600, urls: ['https://gtfs.sorunome.de/thessmetro.zip'] },
    { key: 'es-madleger', name: 'Metro Ligero · Madrid', offer: 'Metro Ligero', pays: 'ES', licence: 'Powered by CRTM', urls: ['https://www.arcgis.com/sharing/rest/content/items/aaed26cc0ff64b0c947ac0bc3e033196/data'] },
    { key: 'es-amb', name: 'AMB · bus de Barcelone', offer: 'AMB', pays: 'ES', licence: 'AMB dades obertes', urls: ['https://www.ambmobilitat.cat/OpenData/google_transit.zip'] },
    { key: 'es-trambaix', name: 'TRAM Barcelona · Trambaix', offer: 'TRAM Barcelona', pays: 'ES', licence: 'TRAM open data', urls: ['https://opendata.tram.cat/GTFS/zip/TBX.zip'] },
    { key: 'es-trambesos', name: 'TRAM Barcelona · Trambesòs', offer: 'TRAM Barcelona', pays: 'ES', licence: 'TRAM open data', urls: ['https://opendata.tram.cat/GTFS/zip/TBS.zip'] },
    { key: 'es-fgc', name: 'FGC · trains et métro de Catalogne', offer: 'FGC', pays: 'ES', licence: 'cc-by-4.0', urls: ['https://www.fgc.cat/google/google_transit.zip'] },
    { key: 'es-catbus', name: 'Autobusos interurbans · Catalogne', offer: '', pays: 'ES', licence: 'Generalitat de Catalunya', decoupe: 1, urls: ['https://territori.gencat.cat/web/.content/home/serveis/visors-cartografia/bases-cartografiques/infraestructures-mobilitat/autobusos-interurbans/busos-interurbans-GTFS.zip'] },
    { key: 'es-emtval', name: 'EMT Valencia', offer: 'EMT Valencia', pays: 'ES', licence: 'cc-by-4.0', urls: ['https://opendata.vlci.valencia.es/dataset/ab058cf8-ad3e-4d9c-ac89-0c6367ecf351/resource/c81b69e6-c082-44dc-acc6-66fc417b4e66/download/google_transit.zip'] },
    { key: 'es-metroval', name: 'Metrovalencia', offer: 'Metrovalencia', pays: 'ES', licence: 'FGV datos abiertos', urls: ['https://www.metrovalencia.es/google_transit_feed/google_transit.zip'] },
    { key: 'es-tramalic', name: 'TRAM Alicante', offer: 'TRAM Alicante', pays: 'ES', licence: 'FGV datos abiertos', urls: ['https://www.tramalicante.es/google_transit_feed/google_transit.zip'] },
    { key: 'es-valinter', name: 'Autobuses · Comunitat Valenciana', offer: '', pays: 'ES', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://gvinterbus.gva.es/estatico/gtfs.zip'] },
    { key: 'es-bilbao', name: 'Metro Bilbao', offer: 'Metro Bilbao', pays: 'ES', licence: 'cc-by-4.0', urls: ['https://ctb-gtfs.s3.eu-south-2.amazonaws.com/metrobilbao.zip'] },
    { key: 'es-malaga', name: 'EMT Málaga', offer: 'EMT Málaga', pays: 'ES', licence: 'cc-by-4.0', urls: ['https://gtfs.emtmalaga.es/GTFS/google_transit.zip'] },
    { key: 'es-metromalaga', name: 'Metro de Málaga', offer: 'Metro de Málaga', pays: 'ES', licence: 'open data', urls: ['https://metromalaga.es/GTFS/GTFS_METRO_MALAGA.zip'] },
    { key: 'es-palma', name: 'EMT Palma', offer: 'EMT Palma', pays: 'ES', licence: 'open data', urls: ['https://github.com/emtpalma/Open-Data/raw/master/lineas-paradas-horarios-gtfs.zip'] },
    { key: 'es-mallorca', name: 'TIB Mallorca', offer: 'TIB', pays: 'ES', licence: 'open data', urls: ['https://www.tib.org/documents/20124/478141/ctm-mallorca-es.zip'] },
    { key: 'es-vitoria', name: 'TUVISA Vitoria', offer: 'TUVISA', pays: 'ES', licence: 'cc-by-3.0', urls: ['https://www.vitoria-gasteiz.org/we001/http/vgTransit/google_transit.zip'] },
    { key: 'es-vigo', name: 'Vitrasa · Vigo', offer: 'Vitrasa', pays: 'ES', licence: 'open data', urls: ['https://datos.vigo.org/data/transporte/gtfs_vigo.zip'] },
    { key: 'es-tenerife', name: 'TITSA Tenerife', offer: 'TITSA', pays: 'ES', licence: 'open data', decale: 3600, urls: ['https://www.titsa.com/Google_transit.zip'] },
    { key: 'it-trenord', name: 'Trenord · Lombardie', offer: 'Trenord', pays: 'IT', licence: 'cc0', urls: ['https://www.dati.lombardia.it/download/3z4k-mxz9/application%2Fzip'] },
    { key: 'it-gest', name: 'Tramvia di Firenze', offer: 'GEST', pays: 'IT', licence: 'cc-by-4.0', urls: ['https://dati.toscana.it/dataset/8bb8f8fe-fe7d-41d0-90dc-49f2456180d1/resource/1f62d551-65f4-49f8-9a99-e19b02077be3/download/gest.gtfs'] },
    { key: 'it-toscane', name: 'Autolinee Toscane', offer: 'Autolinee Toscane', pays: 'IT', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://regionetoscana.smartregion.toscana.it/mobility/artifacts/gtfs'] },
    { key: 'it-naples', name: 'ANM · Naples', offer: 'ANM', pays: 'IT', licence: 'open data', urls: ['https://www.anm.it/google/google-transit.zip'] },
    { key: 'it-venisebus', name: 'ACTV · Venise bus et tram', offer: 'ACTV', pays: 'IT', licence: 'cc-by', urls: ['https://actv.avmspa.it/sites/default/files/attachments/opendata/automobilistico/actv_aut.zip'] },
    { key: 'it-venisenav', name: 'ACTV · Venise vaporetto', offer: 'ACTV', pays: 'IT', licence: 'cc-by', urls: ['https://actv.avmspa.it/sites/default/files/attachments/opendata/navigazione/actv_nav.zip'] },
    { key: 'it-genes', name: 'AMT · Gênes', offer: 'AMT Genova', pays: 'IT', licence: 'cc-by', urls: ['http://opendatagoogletransit.comune.genova.it/downloads/google_transit.zip'] },
    { key: 'it-palerme', name: 'AMAT · Palerme', offer: 'AMAT', pays: 'IT', licence: 'cc-by-4.0', urls: ['https://opendata.comune.palermo.it/js/server/uploads/dataset/gtfs/amat_gtfs.zip'] },
    { key: 'it-cagliari', name: 'CTM · Cagliari', offer: 'CTM', pays: 'IT', licence: 'open data', urls: ['https://www.ctmcagliari.it/open_data/GTFS.zip'] },
    { key: 'it-trente', name: 'Trentino Trasporti', offer: 'Trentino Trasporti', pays: 'IT', licence: 'cc-by', urls: ['https://www.trentinotrasporti.it/opendata/google_transit_urbano_tte.zip'] },
    { key: 'it-calabre', name: 'Bus de Calabre', offer: '', pays: 'IT', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://mobilita.regione.calabria.it/gtfs/otp_gtfs.zip'] },
    { key: 'at', name: 'Autriche', offer: '', pays: 'AT', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://static.web.oebb.at/open-data/soll-fahrplan-gtfs/GTFS_Fahrplan_2027.zip', 'https://static.web.oebb.at/open-data/soll-fahrplan-gtfs/GTFS_Fahrplan_2026.zip'] },
    { key: 'pt-lisbonne', name: 'Carris Metropolitana', offer: 'Carris Metropolitana', pays: 'PT', licence: 'open data TML', decale: 3600, decoupe: 1, urls: ['https://api.carrismetropolitana.pt/gtfs'] },
    { key: 'pt-metro', name: 'Metropolitano de Lisboa', offer: 'Metro de Lisboa', pays: 'PT', licence: 'GTFS public de l’exploitant', decale: 3600, urls: ['https://www.metrolisboa.pt/google_transit/googleTransit.zip'] },
    { key: 'pt-cp', name: 'CP · trains du Portugal', offer: 'CP', pays: 'PT', licence: 'GTFS public de l’exploitant', decale: 3600, urls: ['https://publico.cp.pt/gtfs/gtfs.zip'] },
    { key: 'gb-rail', name: 'National Rail · trains de Grande-Bretagne', offer: 'National Rail', pays: 'GB', licence: 'cc-by-2.0-uk', decale: 3600, sauf: /London Underground|Bus|Travel$/i, urls: ['https://planarnetwork.github.io/gb-transit/gtfs.zip'] },
    { key: 'pt-braga', name: 'TUB Braga', offer: 'TUB', pays: 'PT', licence: 'open data', decale: 3600, urls: ['https://www.tub.pt/developer/gtfs/feed/tub.zip'] },
    { key: 'gb-londres', name: 'Londres', offer: '', pays: 'GB', licence: 'ogl-3.0', decale: 3600, decoupe: .25, sauf: /London Underground|DLR/i, urls: ['https://data.bus-data.dft.gov.uk/timetable/download/gtfs-file/london/'] },
    { key: 'gb-manchester', name: 'Manchester', offer: '', pays: 'GB', licence: 'ogl-3.0', decale: 3600, decoupe: 1, urls: ['https://odata.tfgm.com/opendata/downloads/TfGMgtfsnew.zip'] },
    { key: 'ie', name: 'Irlande', offer: '', pays: 'IE', licence: 'cc-by-4.0', decale: 3600, decoupe: 1, urls: ['https://www.transportforireland.ie/transitData/Data/GTFS_All.zip'] },
    { key: 'dk', name: 'Danemark', offer: '', pays: 'DK', licence: 'Rejseplanen', decoupe: 1, urls: ['https://www.rejseplanen.info/labs/GTFS.zip'] },
    { key: 'no', name: 'Norvège', offer: '', pays: 'NO', licence: 'nlod-2.0', decoupe: 1, urls: ['https://storage.googleapis.com/marduk-production/outbound/gtfs/rb_norway-aggregated-gtfs.zip'] },
    { key: 'fi-hsl', name: 'HSL · Helsinki', offer: 'HSL', pays: 'FI', licence: 'cc-by-4.0', decale: -3600, decoupe: 1, urls: ['https://dev.hsl.fi/gtfs/hsl.zip', 'https://infopalvelut.storage.hsldev.com/gtfs/hsl.zip'] },
    { key: 'fi-trains', name: 'Trains de Finlande', offer: 'VR', pays: 'FI', licence: 'cc-by-4.0', decale: -3600, urls: ['https://rata.digitraffic.fi/api/v1/trains/gtfs-passenger.zip'] },
    { key: 'fi-turku', name: 'Föli · Turku', offer: 'Föli', pays: 'FI', licence: 'cc-by-4.0', decale: -3600, urls: ['https://data.foli.fi/gtfs/gtfs.zip'] },
    { key: 'ee', name: 'Estonie', offer: '', pays: 'EE', licence: 'cc-by', decale: -3600, decoupe: 1, urls: ['https://eu-gtfs.remix.com/estonia_unified_gtfs.zip'] },
    { key: 'lt', name: 'Lituanie', offer: '', pays: 'LT', licence: 'open data', decale: -3600, decoupe: 1, urls: ['https://www.visimarsrutai.lt/gtfs/gtfs_all.zip'] },
    { key: 'lv', name: 'Lettonie', offer: '', pays: 'LV', licence: 'cc0', decale: -3600, decoupe: 1, urls: ['https://www.atd.lv/sites/default/files/GTFS/gtfs-latvia-lv.zip'] },
    // trains d'Europe centrale : tout le pays, avec les liaisons internationales
    { key: 'cz-trains', name: 'Trains de Tchéquie', offer: '', pays: 'CZ', licence: 'cc0', types: 'rail', urls: ['https://motis.obehy.cz/get-feeds/cz-czptt-gtfs.zip'] },
    { key: 'pl-trains', name: 'Trains de Pologne', offer: '', pays: 'PL', licence: 'cc-by-4.0', types: 'rail', urls: ['https://gtfs.kasznia.net/static/polish-trains.zip'] },
    { key: 'hu-trains', name: 'MÁV · trains de Hongrie', offer: 'MÁV', pays: 'HU', licence: 'cc0', types: 'rail', urls: ['https://jbb.ghsq.de/gtfs/hu-m%C3%A1v_szem%C3%A9lysz%C3%A1ll%C3%ADt%C3%A1si_zrt..gtfs.zip'] },
    { key: 'ro-trains', name: 'Trains de Roumanie', offer: '', pays: 'RO', licence: 'OGL-ROU', types: 'rail', decale: -3600, urls: ['https://files.mobilitydatabase.org/mdb-3236/latest.zip'] },
    { key: 'bg-trains', name: 'BDŽ · trains de Bulgarie', offer: 'BDŽ', pays: 'BG', licence: 'cc-by-4.0', types: 'rail', decale: -3600, urls: ['https://gtfs.livetransport.eu/gtfs/bdz.zip'] },
    // villes et trains ajoutés le 28/12/2026
    { key: 'sk-trains', name: 'Trains de Slovaquie', offer: '', pays: 'SK', licence: 'cc-by', types: 'rail', slovaque: 1, urls: [] },
    { key: 'cz-bus', name: 'Bus et tramways de Tchéquie', offer: '', pays: 'CZ', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://motis.obehy.cz/get-feeds/cz-jdf-filtered-gtfs.zip'] },
    { key: 'pl-gdansk', name: 'ZTM · Gdańsk', offer: 'ZTM Gdańsk', pays: 'PL', licence: 'cc-by-4.0', urls: ['https://ckan.multimediagdansk.pl/dataset/c24aa637-3619-4dc2-a171-a23eec8f2172/resource/30e783e4-2bec-4a7d-bb22-ee3e3b26ca96/download/gtfsgoogle.zip'] },
    { key: 'pl-gdynia', name: 'ZKM · Gdynia', offer: 'ZKM Gdynia', pays: 'PL', licence: 'cc-by-4.0', urls: ['https://api.zdiz.gdynia.pl/pt/gtfs.zip'] },
    { key: 'pl-lublin', name: 'ZTM · Lublin', offer: 'ZTM Lublin', pays: 'PL', licence: 'cc0', urls: ['https://mkuran.pl/gtfs/lublin.zip'] },
    { key: 'pl-bydgoszcz', name: 'ZDMiKP · Bydgoszcz', offer: 'ZDMiKP Bydgoszcz', pays: 'PL', licence: 'cc0', urls: ['https://mkuran.pl/gtfs/bydgoszcz.zip'] },
    { key: 'pl-radom', name: 'MZDiK · Radom', offer: 'MZDiK Radom', pays: 'PL', licence: 'cc0', urls: ['https://mkuran.pl/gtfs/radom.zip'] },
    { key: 'pl-elblag', name: 'ZKM · Elbląg', offer: 'ZKM Elbląg', pays: 'PL', licence: 'cc0', urls: ['https://mkuran.pl/gtfs/elblag.zip'] },
    { key: 'pl-katowice', name: 'ZTM · Katowice et Silésie', offer: 'ZTM', pays: 'PL', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://data.odt.org.pl/gtfs/gzm-extend-gtfs.zip'] },
    { key: 'pl-wroclaw', name: 'MPK · Wrocław', offer: 'MPK Wrocław', pays: 'PL', licence: 'open data', urls: ['https://data.odt.org.pl/gtfs/wroclaw-gtfs.zip'] },
    { key: 'pl-lodz', name: 'MPK · Łódź', offer: 'MPK Łódź', pays: 'PL', licence: 'open data', urls: ['https://otwarte.miasto.lodz.pl/wp-content/uploads/2025/06/GTFS.zip'] },
    { key: 'pl-rzeszow', name: 'ZTM · Rzeszów', offer: 'ZTM Rzeszów', pays: 'PL', licence: 'cc-by-4.0', urls: ['https://www.mpkrzeszow.pl/gtfs/latest.zip'] },
    { key: 'pl-kielce', name: 'ZTM · Kielce', offer: 'ZTM Kielce', pays: 'PL', licence: 'open data', urls: ['https://ztm.kielce.pl/GTFS/GTFS.zip'] },
    { key: 'bg-varna', name: 'Varna', offer: 'Gradski transport', pays: 'BG', licence: 'cc-by-4.0', decale: -3600, urls: ['https://gtfs.livetransport.eu/gtfs/varna.zip'] },
    { key: 'bg-plovdiv', name: 'Plovdiv', offer: 'Transport Plovdiv', pays: 'BG', licence: 'cc-by-4.0', decale: -3600, urls: ['https://gtfs.livetransport.eu/gtfs/plovdiv.zip'] },
    { key: 'ro-cluj', name: 'CTP · Cluj-Napoca', offer: 'CTP Cluj', pays: 'RO', licence: 'cc-by-sa-4.0', decale: -3600, urls: ['https://files.mobilitydatabase.org/mdb-2121/latest.zip'] },
    { key: 'ro-iasi', name: 'CTP · Iași', offer: 'CTP Iași', pays: 'RO', licence: 'cc-by-sa-4.0', decale: -3600, urls: ['https://files.mobilitydatabase.org/mdb-2116/latest.zip'] },
    { key: 'ro-brasov', name: 'RATBV · Brașov', offer: 'RATBV', pays: 'RO', licence: 'odbl-1.0', decale: -3600, urls: ['https://files.mobilitydatabase.org/mdb-2143/latest.zip'] },
    { key: 'ro-sibiu', name: 'Tursib · Sibiu', offer: 'Tursib', pays: 'RO', licence: 'cc-by-sa-4.0', decale: -3600, urls: ['https://files.mobilitydatabase.org/mdb-2099/latest.zip'] },
    { key: 'rs-belgrade', name: 'GSP · Belgrade', offer: 'GSP Beograd', pays: 'RS', licence: 'open data', decoupe: 1, urls: ['https://data.gov.rs/sr/datasets/r/729be9a1-7ed9-453d-9a3d-68fa30f07529'] },
    { key: 'me-trains', name: 'Trains du Monténégro', offer: 'ŽPCG', pays: 'ME', licence: 'odbl-1.0', types: 'rail', urls: ['https://files.mobilitydatabase.org/mdb-2377/latest.zip'] },
    { key: 'al-tirana', name: 'Tirana', offer: 'Tirana Public Transport', pays: 'AL', licence: 'cc-by-sa-4.0', urls: ['https://files.mobilitydatabase.org/mdb-2345/latest.zip'] },
    { key: 'is-straeto', name: 'Strætó · Islande', offer: 'Strætó', pays: 'IS', licence: 'cc-by-4.0', decale: ETE() ? 7200 : 3600, urls: ['https://opendata.straeto.is/data/gtfs/gtfs.zip'] },
    { key: 'hr-rijeka', name: 'Autotrolej · Rijeka', offer: 'Autotrolej', pays: 'HR', licence: 'cc-by-4.0', urls: ['https://gitlab.com/api/v4/projects/vekejsn%2Fgtfs-generators/packages/generic/rijeka-gtfs/latest/autotrolej_gtfs.zip'] },
    { key: 'it-catane', name: 'AMTS · Catane', offer: 'AMTS', pays: 'IT', licence: 'iodl-2.0', urls: ['https://www.amts.ct.it/GTFS/AMTCT.zip'] },
    { key: 'it-messine', name: 'ATM · Messine', offer: 'ATM Messina', pays: 'IT', licence: 'cc-by-4.0', urls: ['https://www.atmmessinaspa.it/GTFS/GTFS_ATM_SPA.zip'] },
    { key: 'cy-6', name: 'Limassol', offer: '', pays: 'CY', licence: 'cc-by', decale: -3600, urls: ['https://www.motionbuscard.org.cy/opendata/downloadfile?file=GTFS%5C6_google_transit.zip&rel=True'] },
    { key: 'cy-5', name: 'Chypre · interurbain', offer: '', pays: 'CY', licence: 'cc-by', decale: -3600, urls: ['https://www.motionbuscard.org.cy/opendata/downloadfile?file=GTFS%5C5_google_transit.zip&rel=True'] },
    { key: 'cy-2', name: 'Paphos', offer: '', pays: 'CY', licence: 'cc-by', decale: -3600, urls: ['https://www.motionbuscard.org.cy/opendata/downloadfile?file=GTFS%5C2_google_transit.zip&rel=True'] },
    { key: 'cy-4', name: 'Famagouste', offer: '', pays: 'CY', licence: 'cc-by', decale: -3600, urls: ['https://www.motionbuscard.org.cy/opendata/downloadfile?file=GTFS%5C4_google_transit.zip&rel=True'] },
    { key: 'cy-9', name: 'Nicosie', offer: '', pays: 'CY', licence: 'cc-by', decale: -3600, urls: ['https://www.motionbuscard.org.cy/opendata/downloadfile?file=GTFS%5C9_google_transit.zip&rel=True'] },
    { key: 'cy-10', name: 'Larnaca', offer: '', pays: 'CY', licence: 'cc-by', decale: -3600, urls: ['https://www.motionbuscard.org.cy/opendata/downloadfile?file=GTFS%5C10_google_transit.zip&rel=True'] },
    { key: 'cy-11', name: 'Aéroports de Chypre', offer: '', pays: 'CY', licence: 'cc-by', decale: -3600, urls: ['https://www.motionbuscard.org.cy/opendata/downloadfile?file=GTFS%5C11_google_transit.zip&rel=True'] },
    { key: 'cz-prague', name: 'PID · Prague', offer: 'PID', pays: 'CZ', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://data.pid.cz/PID_GTFS.zip'] },
    { key: 'cz-brno', name: 'IDS JMK · Brno', offer: 'IDS JMK', pays: 'CZ', licence: 'cc-by-4.0', decoupe: 1, urls: ['https://www.arcgis.com/sharing/rest/content/items/379d2e9a7907460c8ca7fda1f3e84328/data'] },
    { key: 'sk-bratislava', name: 'DPB · Bratislava', offer: 'DPB', pays: 'SK', licence: 'cc-by-4.0', urls: ['https://www.arcgis.com/sharing/rest/content/items/aba12fd2cbac4843bc7406151bc66106/data'] },
    { key: 'hu-budapest', name: 'BKK · Budapest', offer: 'BKK', pays: 'HU', licence: 'BKK open data', decoupe: 1, urls: ['https://go.bkk.hu/api/static/v1/public-gtfs/budapest_gtfs.zip'] },
    { key: 'pl-varsovie', name: 'WTP · Varsovie', offer: 'WTP', pays: 'PL', licence: 'cc0', decoupe: 1, urls: ['https://mkuran.pl/gtfs/warsaw.zip'] },
    { key: 'pl-cracovietram', name: 'Cracovie · tram', offer: 'MPK Kraków', pays: 'PL', licence: 'open data', urls: ['https://gtfs.ztp.krakow.pl/GTFS_KRK_T.zip'] },
    { key: 'pl-cracoviebus', name: 'Cracovie · bus', offer: 'MPK Kraków', pays: 'PL', licence: 'open data', urls: ['https://gtfs.ztp.krakow.pl/GTFS_KRK_A.zip'] },
    { key: 'pl-poznan', name: 'ZTM · Poznań', offer: 'ZTM Poznań', pays: 'PL', licence: 'open data', urls: ['https://www.ztm.poznan.pl/pl/dla-deweloperow/getGTFSFile'] },
    { key: 'pl-szczecin', name: 'ZDiTM · Szczecin', offer: 'ZDiTM', pays: 'PL', licence: 'cc0', urls: ['https://www.zditm.szczecin.pl/storage/gtfs/gtfs.zip'] },
    { key: 'si', name: 'Bus de Slovénie', offer: '', pays: 'SI', licence: 'cc-by-sa-4.0 DUJPP', decoupe: 1, sauf: /ljubljanski potni/i, urls: ['https://dujpp.si/gtfs/dujpp-ijpp.zip'] },
    { key: 'it-bologne', name: 'TPER · Bologne', offer: 'TPER', pays: 'IT', licence: 'cc-by-3.0', tper: 'gommagtfsbo', version: '20261201' },
    { key: 'it-bolognemex', name: 'Marconi Express · Bologne', offer: 'TPER', pays: 'IT', licence: 'cc-by-3.0', tper: 'gtfsmex', version: '20260421' },
    { key: 'it-ferrare', name: 'TPER · Ferrare', offer: 'TPER', pays: 'IT', licence: 'cc-by-3.0', tper: 'gommagtfsfe', version: '20261105' },
    { key: 'si-ljubljana', name: 'LPP · Ljubljana', offer: 'LPP', pays: 'SI', licence: 'open data', urls: ['https://data.lpp.si/api/gtfs/feed.zip'] },
    { key: 'hr-zagreb', name: 'ZET · Zagreb', offer: 'ZET', pays: 'HR', licence: 'open data', urls: ['https://zet.hr/gtfs-scheduled/latest'] },
    { key: 'hr-trains', name: 'HŽ · trains de Croatie', offer: 'HŽ', pays: 'HR', licence: 'open data', urls: ['https://www.hzpp.hr/GTFS_files.zip'] },
    { key: 'ro-bucarest', name: 'STB · Bucarest', offer: 'STB', pays: 'RO', licence: 'open data', decale: -3600, decoupe: 1, urls: ['https://gtfs.tpbi.ro/regional/BUCHAREST-REGION.zip'] },
    { key: 'bg-sofia', name: 'Sofia', offer: '', pays: 'BG', licence: 'open data', decale: -3600, urls: ['https://gtfs.sofiatraffic.bg/api/v1/static'] },
  ];
  for (const v of VOISINS) {
    if (ONLY && !ONLY.test('pays ' + v.key)) continue;
    if (v.cle && !v.urls.length) { log('sans clé', v.key); continue; }
    let fait = false, passager = 0;
    if (v.ckan) try { const j = await (await fetch(v.ckan, { headers: UA })).json(); v.urls = ((j.result || j).resources || []).filter((r) => /gtfs[^/]*\.zip|\.zip/i.test(r.url || '') && (!j.result || /^GTFS/i.test(r.name || ''))).sort((a, b) => String(b.created_at || b.created).localeCompare(String(a.created_at || a.created))).slice(0, 3).map((r) => r.url); } catch (e) { v.urls = []; log('KO', v.key, e.message); }
    if (v.tper) {
      // la page de TPER répond parfois vide : trois essais, puis la dernière version connue (un fichier périmé est refusé plus loin)
      const u = 'https://solweb.tper.it/web/tools/open-data/open-data'; let n = '';
      for (let i = 0; i < 3 && !n; i++) try {
        if (i) await new Promise((r) => setTimeout(r, 30000));
        const r = await fetch(u + '-detail.aspx?source=tper.it&filename=' + v.tper, { headers: UA, signal: AbortSignal.timeout(60000) }), h = await r.text();
        n = [...h.matchAll(/version=(\d{8})/g)].map((m) => m[1]).sort().pop() || ''; if (!n) log('TPER', v.key, 'HTTP', r.status, h.length, 'caractères', h.replace(/<[^>]*>|\s+/g, ' ').trim().slice(0, 120));
      } catch (e) { log('TPER', v.key, e.message); }
      v.urls = [u + '-download.aspx?source=solweb.tper.it&filename=' + v.tper + '&version=' + (n || v.version) + '&format=zip'];
    }
    if (v.slovaque) try { const j = await (await fetch('https://data.slovensko.sk/datasets/search', { method: 'POST', headers: { ...UA, 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'sk', page: 1, pageSize: 1, filters: { id: ['ebeeedf1-aca2-451a-bdc0-35d536714888'] }, requiredFacets: [] }) })).json(); v.urls = [j.items[0].distributions[0].downloadUrl]; } catch (e) { log('KO', v.key, 'catalogue slovaque', e.message); }
    if (v.source) try {
      let fichiers;
      if (v.source === 'tfl') fichiers = await tfl(log);
      else { const r = await fetch(v.urls[0], { headers: UA, signal: AbortSignal.timeout(900000) }); if (!r.ok) throw new Error('HTTP ' + r.status); fichiers = netex(gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8'), v.netex); }
      const st = await buildNetwork(v.key, null, v, grid, { sansRails: true, op: true, decale: v.decale, fichiers });
      total += st.rows; ok++; fait = true;
      nets.push({ key: v.key, name: v.name, offer: v.offer, scolaire: false, area: v.name, publisher: v.offer, licence: v.licence, page: '', resource: v.urls[0], ...(v.lib ? { lib: v.lib } : {}), rt: DIRECT[v.key] || [], rtTitles: [], pays: v.pays, ...st });
      log('OK', v.key, st.stops, 'arrêts', st.trips, 'courses');
    } catch (e) { log('KO', v.key, e.stack); }
    // un serveur qui répond mal une fois : deuxième essai une minute plus tard
    else for (const [tour, u] of [...v.urls.map((x) => [0, x]), ...v.urls.map((x) => [1, x])]) try {
      if (tour) { if (!passager) break; if (passager === 1) { await new Promise((r) => setTimeout(r, 60000)); passager = 2; } }
      const res = await fetch(u, { headers: /nap\.transportes/.test(u) ? { ...UA, ApiKey: process.env.NAP_ES_KEY } : /tramalicante/.test(u) ? { 'User-Agent': 'Mozilla/5.0' } : UA, redirect: 'follow', signal: AbortSignal.timeout(900000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      const st = await buildNetwork(v.key, buf, v, grid, { sansRails: true, op: true, decoupe: v.decoupe, decale: v.decale, sauf: v.sauf, prolonge: v.prolonge, sansLigne: v.sansLigne, comble: v.comble });
      if (!st.trips) throw new Error('aucune course à venir');
      total += st.rows; ok++; fait = true;
      const fiche = (key, name, offer, x) => nets.push({ key, name, offer, scolaire: false, area: v.name, publisher: offer || v.name, licence: v.licence, page: '', resource: v.cle ? u.split('?')[0] : u, ...(v.lib ? { lib: v.lib } : {}), rt: DIRECT[v.key] || [], rtTitles: [], pays: v.pays, ...x });
      if (st.parts) for (const { key, rail, op, ...x } of st.parts) fiche(key, rail ? v.name + ' · trains' : op || v.name, rail ? '' : op || v.offer || '', x); else fiche(v.key, v.name, v.offer, st);
      log('OK', v.key, Math.round(buf.length / 1e6), 'Mo ·', st.stops, 'arrêts', st.trips, 'courses', st.rows, 'horaires', st.parts ? '· ' + st.parts.length + ' zones' : '', '·', v.cle ? '' : u);
      break;
    } catch (e) { if (!passager && /zip invalide|fetch failed|HTTP (5|429)|timeout|aborted|terminated/i.test(e.message)) passager = 1; log('KO', v.key, v.cle ? '' : u, '·', v.cle ? String(e.message).replace(/https?:\S+/g, '') : e.message); }
    if (fait) faits.add(v.key); else ko++;
  }
  if (!ONLY || ONLY.test('idfm')) try { const n = await buildIdfm(grid); nets.push(n); log('OK idfm', n.stops, 'arrêts'); } catch (e) { log('KO idfm ·', e.message); }
  // Île-de-France : horaires du métro, du RER, du Transilien et du tram (les bus restent servis en direct par PRIM)
  if (!ONLY || ONLY.test('idfm metro rer')) try {
    const d = all.find((x) => isIdfm(x) && (x.resources || []).some((r) => (r.format || '').toUpperCase() === 'GTFS')) || { title: 'Île-de-France Mobilités', resources: [] };
    const r = d.resources.find((q) => (q.format || '').toUpperCase() === 'GTFS' && q.is_available !== false) || {};
    const urls = [r.url || r.original_url, 'https://eu.ftp.opendatasoft.com/stif/GTFS/IDFM-gtfs.zip'].filter(Boolean);
    let res = null;
    for (const u of urls) { try { res = await fetch(u, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(600000) }); if (res.ok) { log('GTFS IDFM :', u); break; } } catch (e) { log('IDFM', u, e.message); } res = null; }
    if (!res) throw new Error('GTFS IDFM injoignable');
    const buf = Buffer.from(await res.arrayBuffer());
    const st = await buildNetwork('idfm-ferre', buf, d, grid, { types: new Set([0, 1, 2, 7]) });
    total += st.rows; ok++;
    nets.push({ key: 'idfm-ferre', name: 'Île-de-France Mobilités · métro, RER, Transilien, tram', offer: 'Île-de-France Mobilités', scolaire: false, area: 'Île-de-France', publisher: 'Île-de-France Mobilités', licence: d.licence || 'odc-odbl', page: d.page_url || '', resource: r.title || '', rt: [], rtTitles: [], ...st });
    log('OK idfm-ferre', st.stops, 'arrêts', st.trips, 'courses', st.rows, 'horaires');
    // les bus d'Île-de-France, par zone d'une quinzaine de kilomètres : pour le trajet de porte à porte
    try {
      const sb = await buildNetwork('idfm-bus', buf, d, grid, { types: new Set([3, 6]), decoupe: .25, sansRails: 1 });
      for (const { key, rail, op, ...x } of sb.parts) nets.push({ key, name: 'Île-de-France Mobilités · bus', offer: 'Île-de-France Mobilités', scolaire: false, area: 'Île-de-France', publisher: 'Île-de-France Mobilités', licence: d.licence || 'odc-odbl', page: d.page_url || '', resource: r.title || '', rt: [], rtTitles: [], ...x });
      total += sb.rows; log('OK idfm-bus', sb.stops, 'arrêts', sb.trips, 'courses', sb.rows, 'horaires ·', sb.parts.length, 'zones');
    } catch (e) { log('KO idfm-bus ·', e.message); }
  } catch (e) { ko++; log('KO idfm-ferre ·', e.message); }
  if (!ONLY) await reprendre(nets, grid, VOISINS.map((v) => v.key), faits, vides);
  if (!ONLY || ONLY.test('gabarit')) await gabarit(OUT, log).catch((e) => log('KO gabarit ·', e.message));
  for (const [k, v] of Object.entries(grid)) writeFileSync(`${OUT}/g/${k}.json`, JSON.stringify(v));
  writeFileSync(`${OUT}/networks.json`, JSON.stringify({ built: new Date().toISOString(), id: CREE, source: 'transport.data.gouv.fr', networks: nets }));
  log(`Terminé : ${ok} réseaux, ${ko} en échec, ${total} horaires, ${Object.keys(grid).length} carreaux`);
};
main().catch((e) => { console.error(e); process.exit(1); });
