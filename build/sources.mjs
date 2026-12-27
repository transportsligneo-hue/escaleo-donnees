// Sources qui ne sont pas en GTFS : converties en fichiers GTFS en mémoire, puis traitées comme les autres.
const csv = (h, L) => ({ method: 0, data: Buffer.from(h + '\n' + L.join('\n') + '\n') });
const q = (s) => '"' + String(s || '').replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, '’').replace(/&quot;/g, '').replace(/"/g, '') + '"';

// NeTEx (profil italien niveau 1) publié par Trenitalia et Italo sur le portail officiel CCISS
export function netex(xml, o = {}) {
  const un = (s, t) => { const a = s.indexOf('<' + t + '>'); if (a < 0) return ''; const b = s.indexOf('</' + t + '>', a); return s.slice(a + t.length + 2, b).trim(); };
  const ref = (s, t) => { const a = s.indexOf('<' + t + ' '); if (a < 0) return ''; const i = s.indexOf('ref="', a) + 5; return s.slice(i, s.indexOf('"', i)); };
  function* blocs(t) { const A = '<' + t + ' ', Z = '</' + t + '>'; let i = 0; while ((i = xml.indexOf(A, i)) >= 0) { const e = xml.indexOf(Z, i); if (e < 0) return; const b = xml.slice(i, e), k = b.indexOf(' id="') + 5; yield [b.slice(k, b.indexOf('"', k)), b]; i = e + Z.length; } }
  const stops = [], lignes = new Map(), pat = new Map(), per = new Map(), jours = new Map();
  for (const [id, b] of blocs('ScheduledStopPoint')) stops.push([q(id), q(un(b, 'Name')), un(b, 'Latitude'), un(b, 'Longitude')].join(','));
  for (const [id, b] of blocs('Line')) lignes.set(id, [o.ligne || un(b, 'ShortName') || un(b, 'PublicCode') || un(b, 'Name'), un(b, 'Name'), /bus|coach/.test(un(b, 'TransportMode')) ? 3 : 2]);
  for (const [id, b] of blocs('ServiceJourneyPattern')) {
    const P = new Map(); let n = 0;
    for (const x of b.split('<StopPointInJourneyPattern ').slice(1)) { const t = x.slice(0, x.indexOf('>')), i = (/(?:^|\s)id="([^"]+)"/.exec(t) || [])[1], o = +(/order="(\d+)"/.exec(t) || [])[1] || ++n; P.set(i, [o, ref(x, 'ScheduledStopPointRef')]); }
    pat.set(id, [ref(b, 'LineRef'), P]);
  }
  for (const [id, b] of blocs('UicOperatingPeriod')) per.set(id, [un(b, 'FromDate').slice(0, 10), un(b, 'ValidDayBits')]);
  for (const [, b] of blocs('DayTypeAssignment')) { const d = ref(b, 'DayTypeRef'); (jours.get(d) || jours.set(d, []).get(d)).push(ref(b, 'OperatingPeriodRef')); }
  const trips = [], times = [], cal = [], vus = new Set(), t0 = Date.now() - 3 * 864e5, t1 = Date.now() + 76 * 864e5;
  for (const [id, b] of blocs('ServiceJourney')) {
    const p = pat.get(ref(b, 'ServiceJourneyPatternRef')), svc = ref(b, 'DayTypeRef'); if (!p) continue;
    if (!vus.has(svc)) { vus.add(svc); const S = new Set(); for (const k of jours.get(svc) || []) { const [d, bits] = per.get(k) || []; if (!d) continue; const D = Date.parse(d + 'T12:00:00Z'); for (let i = 0; i < bits.length; i++) if (bits[i] === '1') { const x = D + i * 864e5; if (x > t0 && x < t1) S.add(new Date(x).toISOString().slice(0, 10).replace(/-/g, '')); } } for (const d of S) cal.push(q(svc) + ',' + d + ',1'); }
    const H = (x, t) => { const h = un(x, t); if (!h) return ''; const j = +un(x, t.replace('Time', 'DayOffset')) || 0; return (+h.slice(0, 2) + 24 * j) + h.slice(2); };
    // chaque horaire est relié à son arrêt par sa référence, puis remis dans l'ordre du parcours
    const T = b.split('<TimetabledPassingTime ').slice(1).map((x) => { const P = p[1].get(ref(x, 'StopPointInJourneyPatternRef')), a = H(x, 'ArrivalTime'), d = H(x, 'DepartureTime'); return P && (a || d) ? [P[0], P[1], a || d, d || a] : null; }).filter(Boolean).sort((x, y) => x[0] - y[0]);
    if (T.length < 2) continue;
    T.forEach((x, n) => times.push([q(id), x[2], x[3], q(x[1]), n + 1].join(',')));
    trips.push([q(id), q(p[0]), q(svc), q(un(b, 'Name'))].join(','));
  }
  return {
    'agency.txt': csv('agency_id,agency_name,agency_timezone', ['1,' + q(o.nom) + ',Europe/Rome']), 'stops.txt': csv('stop_id,stop_name,stop_lat,stop_lon', stops),
    'routes.txt': csv('route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color', [...lignes].map(([k, l]) => [q(k), 1, q(l[0]), q(l[1]), l[2], o.couleur || '', o.couleur ? 'FFFFFF' : ''].join(','))),
    'trips.txt': csv('trip_id,route_id,service_id,trip_short_name', trips), 'stop_times.txt': csv('trip_id,arrival_time,departure_time,stop_id,stop_sequence', times), 'calendar_dates.txt': csv('service_id,date,exception_type', cal),
  };
}

// Métro de Londres, DLR, Elizabeth line, Overground, tram : horaires officiels de l'API ouverte de Transport for London
const COUL = { bakerloo: 'B36305', central: 'E32017', circle: 'FFD300', district: '00782A', 'hammersmith-city': 'F3A9BB', jubilee: '868F98', metropolitan: '9B0056', northern: '111111', piccadilly: '003688', victoria: '0098D4', 'waterloo-city': '95CDBA', dlr: '00A4A7', elizabeth: '6950A1', lioness: 'E8A000', mildmay: '006FE6', windrush: 'DC241F', weaver: '893B67', suffragette: '18A95D', liberty: '676767', tram: '5FB526' };
export async function tfl(log) {
  let dern = 0;
  const get = async (p) => { for (let i = 0; i < 4; i++) { const w = dern + 1350 - Date.now(); if (w > 0) await new Promise((r) => setTimeout(r, w)); dern = Date.now(); try { const r = await fetch('https://api.tfl.gov.uk' + p, { headers: { 'User-Agent': 'Escaleo/0.2' }, signal: AbortSignal.timeout(60000) }); if (r.ok) return await r.json(); if (r.status === 404) return null; if (r.status === 429) await new Promise((z) => setTimeout(z, 30000)); } catch {} } return null; };
  const L = await get('/Line/Mode/tube,dlr,tram'); if (!L || L.length < 11) throw new Error('TfL indisponible');
  const nom = (n) => String(n).replace(/ (Underground|DLR|Rail|Tram) (Station|Stop)$|( Underground| DLR| Rail)? Station$| Tram Stop$|\s*\((London|Berks)\)/g, '').trim();
  const stops = new Map(), routes = [], trips = [], times = [], svc = new Map();
  const jours = (n) => { const J = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], b = [0, 0, 0, 0, 0, 0, 0], t = n.toLowerCase().replace(/\(.*?\)/g, ''); const m = /(mon|tue|wed|thu|fri|sat|sun)\w*\s*(?:-|–|to)\s*(mon|tue|wed|thu|fri|sat|sun)/.exec(t); if (m) for (let i = J.indexOf(m[1]); i <= J.indexOf(m[2]); i++) b[i] = 1; J.forEach((j, i) => { if (t.includes(j)) b[i] = 1; }); if (/daily|every day/.test(t)) b.fill(1); return b.join(''); };
  const hms = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0') + ':00';
  for (const l of L) {
    let n = 0; routes.push([l.id, 1, q(l.modeName === 'dlr' ? 'DLR' : l.name.replace(/ line$/i, '')), q(l.name), l.modeName === 'tram' ? 0 : /tube|dlr/.test(l.modeName) ? 1 : 2, COUL[l.id] || '', /circle|hammersmith-city|waterloo-city/.test(l.id) ? '111111' : 'FFFFFF'].join(','));
    for (const dir of ['inbound', 'outbound']) {
      const s = await get(`/Line/${l.id}/Route/Sequence/${dir}`); if (!s) continue;
      for (const x of s.stations || []) stops.set(x.id, [nom(x.name), x.lat, x.lon]);
      for (const z of s.stopPointSequences || []) for (const x of z.stopPoint || []) if (!stops.has(x.id)) stops.set(x.id, [nom(x.name), x.lat, x.lon]);
      const deps = [...new Set((s.orderedLineRoutes || []).map((r) => r.naptanIds[0]))], vus = new Set();
      // d'abord les départs les plus en amont, pour ne pas compter deux fois un train déjà vu plus haut
      const rang = (id) => Math.min(...(s.orderedLineRoutes || []).map((r) => { const i = r.naptanIds.indexOf(id); return i < 0 ? 99 : -i; })); deps.sort((a, b) => rang(b) - rang(a));
      for (const d of deps) {
        const t = await get(`/Line/${l.id}/Timetable/${d}?direction=${dir}`); if (!t || !t.timetable) continue;
        for (const r of t.timetable.routes || []) for (const sc of r.schedules || []) {
          const b = jours(sc.name || ''); if (!/1/.test(b)) continue; svc.set(b, 1);
          for (const j of sc.knownJourneys || []) {
            const iv = (r.stationIntervals || []).find((x) => String(x.id) === String(j.intervalId)); if (!iv) continue;
            const t0 = +j.hour * 60 + +j.minute, k = b + d + t0; if (vus.has(k)) continue;
            const id = `${l.id}-${dir[0]}-${trips.length}`, S = [[d, t0], ...iv.intervals.map((x) => [x.stopId, t0 + Math.round(+x.timeToArrival)])].filter((x) => stops.has(x[0])); if (S.length < 2) continue;
            S.forEach(([st, m], i) => { times.push([id, hms(m), hms(m), st, i + 1].join(',')); if (i) vus.add(b + st + m); });
            trips.push([id, l.id, b, q(stops.get(S[S.length - 1][0])[0])].join(',')); n++;
          }
        }
      }
    }
    log('TfL', l.id, n, 'courses');
  }
  const j = (x) => new Date(Date.now() + x * 864e5).toISOString().slice(0, 10).replace(/-/g, '');
  return {
    'agency.txt': csv('agency_id,agency_name,agency_timezone', ['1,Transport for London,Europe/London']), 'stops.txt': csv('stop_id,stop_name,stop_lat,stop_lon', [...stops].map(([k, s]) => [k, q(s[0]), s[1], s[2]].join(','))),
    'routes.txt': csv('route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color', routes), 'trips.txt': csv('trip_id,route_id,service_id,trip_headsign', trips),
    'stop_times.txt': csv('trip_id,arrival_time,departure_time,stop_id,stop_sequence', times), 'calendar.txt': csv('service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date', [...svc.keys()].map((b) => [b, ...b, j(-2), j(70)].join(','))),
  };
}
