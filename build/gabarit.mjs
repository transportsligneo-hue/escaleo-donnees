// Limites de hauteur, poids, largeur, longueur et matières dangereuses, route par route (BD TOPO de l'IGN, licence ouverte Etalab 2.0).
// Préparées ici chaque nuit : la mise en ligne du site ne dépend plus du serveur de l'IGN. En cas de panne, on garde la dernière version complète.
import { writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
const UA = { 'User-Agent': 'Escaleo-donnees/1.0 (+https://github.com/transportsligneo-hue/escaleo-donnees)' };
const HIER = 'https://raw.githubusercontent.com/transportsligneo-hue/escaleo-donnees/data/gabarit.json.gz';
const F = "(restriction_de_hauteur<4.6 OR restriction_de_poids_total<44 OR restriction_de_poids_par_essieu<12.9 OR restriction_de_largeur<2.7 OR restriction_de_longueur<19 OR matieres_dangereuses_interdites=true) AND nature IN ('Route à 1 chaussée','Route à 2 chaussées','Bretelle','Rond-point','Type autoroutier')";
const base = 'https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:troncon_de_route&CQL_FILTER=' + encodeURIComponent(F);
export async function lireGabarit(log, { fin = Date.now() + 40 * 60e3 } = {}) {
  const get = async (u) => { for (let i = 0; ; i++) { try { const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(90000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.text(); } catch (e) { if (Date.now() > fin) throw e; await new Promise((k) => setTimeout(k, Math.min(60000, 3000 * (i + 1)))); } } };
  const total = Number(((await get(base + '&RESULTTYPE=hits')).match(/numberMatched="(\d+)"/) || [])[1] || 0);
  if (!total) throw new Error('aucun tronçon');
  const N = 5000, props = 'geometrie,restriction_de_hauteur,restriction_de_poids_total,restriction_de_poids_par_essieu,restriction_de_largeur,restriction_de_longueur,matieres_dangereuses_interdites';
  const pages = Array.from({ length: Math.ceil(total / N) }, (_, i) => i * N), out = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (pages.length) {
      const at = pages.shift(), j = JSON.parse(await get(base + `&OUTPUTFORMAT=application/json&SORTBY=cleabs&COUNT=${N}&STARTINDEX=${at}&PROPERTYNAME=${props}`));
      for (const f of j.features || []) {
        const p = f.properties, m = {}, num = (x) => (x == null || x === '' ? 0 : Number(x));
        const h = num(p.restriction_de_hauteur), t = num(p.restriction_de_poids_total), e = num(p.restriction_de_poids_par_essieu), w = num(p.restriction_de_largeur), l = num(p.restriction_de_longueur);
        if (h > 1.4 && h < 4.6) m.haut = h; if (t >= 1 && t < 44) m.poids = t; if (e >= 1 && e < 12.9) m.essieu = e; if (w > 1.4 && w < 2.7) m.larg = w; if (l > 3 && l < 19) m.long = l; if (p.matieres_dangereuses_interdites === true || p.matieres_dangereuses_interdites === 'true') m.adr = 1;
        if (!Object.keys(m).length || !f.geometry) continue;
        for (const L of f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates]) out.push([m, L.flatMap((c) => [Math.round(c[0] * 1e5), Math.round(c[1] * 1e5)])]);
      }
    }
  }));
  if (out.length < total * 0.95) throw new Error('incomplet : ' + out.length + ' sur ' + total);
  log('OK gabarit', out.length, 'tronçons');
  return out;
}
export async function gabarit(OUT, log) {
  let z;
  try { z = gzipSync(JSON.stringify(await lireGabarit(log)), { level: 9 }); }
  catch (e) {
    log('KO gabarit ·', e.message, '· dernière version connue');
    const r = await fetch(HIER, { headers: UA }); if (!r.ok) { log('KO gabarit · pas de version précédente'); return; }
    z = Buffer.from(await r.arrayBuffer()); JSON.parse(gunzipSync(z));
  }
  writeFileSync(OUT + '/gabarit.json.gz', z); log('gabarit.json.gz', (z.length / 1e6).toFixed(1), 'Mo');
}
