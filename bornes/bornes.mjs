// Bornes de recharge et stations-service des pays voisins, rangées en carreaux de 0,5°.
// Sources : OpenStreetMap (ODbL), NDW Pays-Bas (CC0), Office fédéral de l'énergie Suisse.
// borne   = [lon, lat, kWmax, nbPoints, prises, paiements, réservé, nom, enseigne, adresse, 24/7, pays]  (même ordre que data/chargers.json de l'appli)
// station = [id, lon, lat, enseigne, nom, adresse, ville, code postal, 24/7, carburants, pays]
import { readFileSync, writeFileSync, mkdirSync, existsSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { gunzipSync } from 'node:zlib';
const RESTE = { NL: [], CH: [], DE: [] }; // OpenStreetMap, gardé de côté si le registre officiel ne répond pas
const OUT = 'sortie-bornes', B = new Map(), F = new Map(), log = (...a) => console.log(...a);
const r5 = (x) => Math.round(x * 1e5) / 1e5, cle = (lo, la) => Math.floor(la * 2) + '_' + Math.floor(lo * 2);
const mets = (M, lo, la, v) => { const k = cle(lo, la); (M.get(k) || M.set(k, []).get(k)).push(v); };
const centre = (g) => { let c = g.coordinates; while (Array.isArray(c[0]) && Array.isArray(c[0][0])) c = c[0]; if (!Array.isArray(c[0])) return c; let x = 0, y = 0; for (const p of c) { x += p[0]; y += p[1]; } return [x / c.length, y / c.length]; };
const kwDe = (v) => { let kw = 0; for (const x of String(v).replace(/,/g, '.').matchAll(/([\d.]+)\s*(kw|kva|w)?/gi)) { let n = parseFloat(x[1]); if (/^w$/i.test(x[2] || '') || (!x[2] && n > 1000)) n /= 1000; if (n <= 1200) kw = Math.max(kw, n); } return kw; };
async function osm(cc, f) {
  let b = 0, s = 0;
  for await (const l of createInterface({ input: createReadStream(f) })) {
    let e; try { e = JSON.parse(l.replace(/^\x1e/, '')); } catch { continue; }
    const t = e.properties || {}, [lo, la] = centre(e.geometry), ad = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ').slice(0, 80), h24 = /24\/7/.test(t.opening_hours || '') ? 1 : 0;
    if (/^(private|no|employees|residents|permit)$/.test(t.access || '')) continue;
    if (t.amenity === 'fuel') {
      if (t['fuel:diesel'] === 'no' && t['fuel:octane_95'] === 'no') continue;
      const c = (/^yes$/.test(t['fuel:diesel'] || '') ? 1 : 0) | (/yes/.test(t['fuel:octane_95'] || '') ? 2 : 0) | (/yes/.test((t['fuel:e10'] || '')) ? 4 : 0) | (/yes/.test(t['fuel:octane_98'] || '') ? 8 : 0) | (/yes/.test(t['fuel:e85'] || '') ? 16 : 0) | (/yes/.test(t['fuel:lpg'] || '') ? 32 : 0);
      mets(F, lo, la, [e.id || cc + s, r5(lo), r5(la), (t.brand || t.operator || '').slice(0, 40), (t.name || '').slice(0, 60), ad, (t['addr:city'] || '').slice(0, 40), t['addr:postcode'] || '', h24, c, cc]); s++; continue;
    }
    if (t.motorcar === 'no' || (t.bicycle === 'yes' && !t.motorcar && !Object.keys(t).some((k) => /^socket:type2/.test(k)))) continue;
    let kw = 0, n = 0; for (const k in t) { if (/output|maxpower|power_output/.test(k)) kw = Math.max(kw, kwDe(t[k])); if (/^socket:(type2|type2_cable|type2_combo|chademo|tesla_supercharger|tesla_supercharger_ccs)$/.test(k)) n += parseInt(t[k]) || 0; }
    const pr = (t['socket:type2'] || t['socket:type2_cable'] ? 1 : 0) | (t['socket:type2_combo'] || t['socket:tesla_supercharger_ccs'] ? 2 : 0) | (t['socket:chademo'] ? 4 : 0) | (t['socket:schuko'] || t['socket:typee'] ? 8 : 0);
    const pay = (t['payment:credit_cards'] === 'yes' || t['payment:contactless'] === 'yes' || t['payment:visa'] === 'yes' ? 1 : 0) | (t.fee === 'no' ? 4 : 0) | (t['payment:app'] === 'yes' || t['payment:membership_card'] === 'yes' ? 8 : 0);
    const M = RESTE[cc] ? { push: (v) => RESTE[cc].push([lo, la, v]) } : null, pose = (v) => (M ? M.push(v) : mets(B, lo, la, v));
    pose([r5(lo), r5(la), Math.round(kw), parseInt(t.capacity) || n || 1, pr, pay, /customers/.test(t.access || '') ? 1 : 0, (t.name || '').slice(0, 80), (t.brand || t.network || t.operator || '').slice(0, 50), [ad, t['addr:city']].filter(Boolean).join(', ').slice(0, 100), h24, cc]); b++;
  }
  log(cc, b, 'bornes', s, 'stations');
}
const UA = { 'User-Agent': 'Escaleo/0.2' };
async function pull(u) { const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(300000) }); if (!r.ok) throw new Error('HTTP ' + r.status); let b = Buffer.from(await r.arrayBuffer()); if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b); return JSON.parse(b.toString('utf8').replace(/^\ufeff/, '')); }
async function ndw() {
  const j = await pull('https://opendata.ndw.nu/charging_point_locations_ocpi.json.gz'); let n = 0;
  const L = Array.isArray(j) ? j : j.data || [];
  for (const s of L) {
    if (s.publish === false) continue; const lo = +s.coordinates.longitude, la = +s.coordinates.latitude; if (!lo || !la) continue;
    let kw = 0, pr = 0, pay = 0; for (const e of s.evses || []) { for (const c of e.connectors || []) { kw = Math.max(kw, (c.max_electric_power || (c.max_voltage || 0) * (c.max_amperage || 0) * (c.power_type === 'AC_3_PHASE' ? (c.max_voltage > 300 ? 1.732 : 3) : 1)) / 1000); pr |= /T2_COMBO/.test(c.standard) ? 2 : /CHADEMO/.test(c.standard) ? 4 : /T2/.test(c.standard) ? 1 : /DOMESTIC/.test(c.standard) ? 8 : 0; } if ((e.capabilities || []).some((x) => /CREDIT|DEBIT|CONTACTLESS/.test(x))) pay |= 1; if ((e.capabilities || []).some((x) => /RFID|REMOTE/.test(x))) pay |= 8; }
    mets(B, lo, la, [r5(lo), r5(la), Math.min(1000, Math.round(kw)), (s.evses || []).length || 1, pr, pay, 0, String(s.name || '').slice(0, 80), String((s.operator || {}).name || '').slice(0, 50), [s.address, s.city].filter(Boolean).join(', ').slice(0, 100), (s.opening_times || {}).twentyfourseven ? 1 : 0, 'NL']); n++;
  }
  log('NL', n, 'bornes officielles'); if (n < 1000) throw new Error('trop peu');
}
async function suisse() {
  const j = await pull('https://data.geo.admin.ch/ch.bfe.ladestellen-elektromobilitaet/data/oicp/ch.bfe.ladestellen-elektromobilitaet.json'); log('CH clés', Object.keys(j).join(), JSON.stringify(j).slice(0, 900)); const S = new Map();
  for (const o of j.EVSEData || []) for (const r of o.EVSEDataRecord || []) {
    const [la, lo] = String((r.GeoCoordinates || {}).Google || '').split(/[ ,]+/).map(Number); if (!la || !lo) continue; const k = lo.toFixed(4) + ',' + la.toFixed(4);
    let s = S.get(k); if (!s) { const nm = (r.ChargingStationNames || [])[0]; S.set(k, (s = [r5(lo), r5(la), 0, 0, 0, 0, 0, String((nm && nm.value) || r.ChargingStationName || '').slice(0, 80), String(o.OperatorName || '').slice(0, 50), [r.Address && [r.Address.Street, r.Address.HouseNum].filter(Boolean).join(' '), r.Address && r.Address.City].filter(Boolean).join(', ').slice(0, 100), r.IsOpen24Hours ? 1 : 0, 'CH'])); }
    s[3]++; for (const c of r.ChargingFacilities || []) s[2] = Math.max(s[2], Math.round(+c.power || 0)); const p = JSON.stringify(r.Plugs || ''); s[4] |= (/CCS/.test(p) ? 2 : 0) | (/Type 2/.test(p) ? 1 : 0) | (/CHAdeMO/.test(p) ? 4 : 0);
    const a = JSON.stringify(r.AuthenticationModes || ''); s[5] |= (/Direct Payment/i.test(a) ? 1 : 0) | (/REMOTE|RFID/i.test(a) ? 8 : 0);
  }
  for (const s of S.values()) mets(B, s[0], s[1], s); log('CH', S.size, 'bornes officielles'); if (S.size < 1000) throw new Error('trop peu');
}
// Allemagne : registre de la Bundesnetzagentur (CC BY 4.0)
async function allemagne() {
  const h = await (await fetch('https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/start.html', { headers: UA })).text(), u = (/https:\/\/[^"]+Ladesaeulenregister[^"]+\.csv/.exec(h) || [])[0]; if (!u) throw new Error('lien introuvable');
  const b = Buffer.from(await (await fetch(u, { headers: UA })).arrayBuffer()); let t = b.toString('utf8'); if (t.includes('\ufffd')) t = b.toString('latin1');
  const L = t.split(/\r?\n/), i = L.findIndex((x) => /Betreiber;/.test(x) && /Breitengrad/.test(x)); if (i < 0) throw new Error('en-tête : ' + L.slice(0, 14).join(' / ').slice(0, 500));
  const H = L[i].split(';').map((x) => x.replace(/"/g, '').trim()), ix = (re) => H.findIndex((x) => re.test(x)), num = (x) => parseFloat(String(x || '').replace(/"/g, '').replace(',', '.')), S = new Map();
  const c = { op: ix(/^Betreiber/), nm: ix(/Anzeigename/), st: ix(/^Status/), n: ix(/Anzahl Ladepunkte/), kw: ix(/Nennleistung/), rue: ix(/^Stra/), no: ix(/Hausnummer/), cp: ix(/Postleitzahl/), v: ix(/^Ort$/), la: ix(/Breitengrad/), lo: ix(/L.{1,3}ngengrad/), pay: ix(/Bezahl/), h: ix(/ffnungszeiten$/) }, pr = H.map((x, k) => (/^Stecker/.test(x) ? k : -1)).filter((k) => k >= 0);
  for (const l of L.slice(i + 1)) { const r = l.split(';'); if (r.length < H.length - 3) continue; const g = (k) => (k < 0 ? '' : String(r[k] || '').replace(/"/g, '').trim()), la = num(g(c.la)), lo = num(g(c.lo)); if (!la || !lo || la > 90 || /au(ß|ss)er Betrieb/i.test(g(c.st))) continue;
    const k = lo.toFixed(4) + ',' + la.toFixed(4) + g(c.op); let s = S.get(k); if (!s) S.set(k, (s = [r5(lo), r5(la), 0, 0, 0, 0, 0, '', (g(c.nm) || g(c.op)).slice(0, 50), [[g(c.rue), g(c.no)].filter(Boolean).join(' '), g(c.v)].filter(Boolean).join(', ').slice(0, 100), /24\/7|247|24 ?h/i.test(g(c.h)) ? 1 : 0, 'DE']));
    s[2] = Math.max(s[2], Math.round(num(g(c.kw)) || 0)); s[3] += num(g(c.n)) || 1; const p = pr.map((z) => r[z]).join(' '); s[4] |= (/Combo|CCS/i.test(p) ? 2 : 0) | (/Typ 2/i.test(p) ? 1 : 0) | (/CHAdeMO/i.test(p) ? 4 : 0) | (/Schuko/i.test(p) ? 8 : 0); const y = g(c.pay); s[5] |= (/Kredit|Debit|Karten/i.test(y) ? 1 : 0) | (/RFID|App|Online/i.test(y) ? 8 : 0) | (/Kostenlos/i.test(y) ? 4 : 0);
  }
  log('DE', S.size, 'bornes officielles', JSON.stringify([...S.values()].slice(0, 2))); if (S.size < 20000) throw new Error('trop peu'); for (const s of S.values()) mets(B, s[0], s[1], s);
}
for (const a of process.argv.slice(2)) { const [cc, f] = a.split('='); if (existsSync(f)) await osm(cc, f).catch((e) => log('KO', cc, e.message)); }
for (const [cc, g] of [['NL', ndw], ['CH', suisse], ['DE', allemagne]]) await g().catch((e) => { log('KO', cc, e.message, '→ OpenStreetMap', RESTE[cc].length); for (const [lo, la, v] of RESTE[cc]) mets(B, lo, la, v); });
for (const [d, M, i] of [['b', B, 0], ['f', F, 1]]) { mkdirSync(`${OUT}/${d}`, { recursive: true }); let n = 0; for (const [k, L] of M) { writeFileSync(`${OUT}/${d}/${k}.json`, JSON.stringify(L)); n += L.length; } log(d, n, 'en', M.size, 'carreaux'); }
