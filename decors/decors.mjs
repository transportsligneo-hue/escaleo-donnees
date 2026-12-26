// Pour chaque arrêt de France : quel décor montrer derrière le bus ?
// Trois indices, du plus sûr au plus faible : le nom de l'arrêt, un lieu voisin qui porte le même nom
// (« Heure Tranquille » → centre commercial L'Heure Tranquille), puis ce qu'il y a vraiment autour.
import fs from 'node:fs';import readline from 'node:readline';import path from 'node:path';
const DATA=process.argv[2],FILES=process.argv.slice(3),OUT='sortie-decors';
const nz=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/œ/g,'oe').replace(/\s+(\d+[a-z]?|quai\s+\S+)$/,'').replace(/[^a-z0-9]+/g,' ').trim();
// ---- les arrêts, sans doublon (même nom à moins de 150 m)
const S=[],G=new Map(),cle=(a,o)=>Math.floor(a*100)+'_'+Math.floor(o*100);
const m=(a,o,b,p)=>{const x=(p-o)*111320*Math.cos(a*Math.PI/180),y=(b-a)*110540;return Math.hypot(x,y)};
for(const f of fs.readdirSync(path.join(DATA,'g')))for(const [,,nom,la,lo] of JSON.parse(fs.readFileSync(path.join(DATA,'g',f)))){
  if(!(la>41&&la<51.6&&lo>-5.6&&lo<9.8))continue; // outre-mer : absent de cette carte, l'appli se fie au nom
  const n=nz(nom),k=cle(la,lo);let c=G.get(k);if(!c)G.set(k,c=[]);
  if(c.some(s=>s.n===n&&m(la,lo,s.la,s.lo)<150))continue;
  const s={n,nom,la,lo,b:null,p:0,sh:0,ap:0,hab:false,ville:0,q:null};c.push(s);S.push(s)}
console.log('arrêts',S.length);
// ---- 1. le nom
const NOM=[['hopital',/\b(chu|chr|chru|hopital|hopitaux|clinique|polyclinique|hospitalier)\b/],['aeroport',/\b(aeroport|aerogare)\b/],['gare',/^(?!.*\b(ancienne|vieille|routiere)\b).*\b(gare|sncf|tgv)\b/],
['piscine',/\b(piscine|centre aquatique)\b/],['sports',/\b(palais des sports|gymnase|complexe sportif|patinoire|sports)\b/],['stade',/\b(stade|stades|velodrome|hippodrome)\b/],['campus',/\b(universite|universites|universitaire|campus|fac|faculte|facultes|iut|insa)\b/],
['lycee',/\blycees?\b/],['college',/\bcolleges?\b/],['ecole',/\b(ecole|ecoles|groupe scolaire|cite scolaire|maternelle)\b/],['commerce',/\b(centre commercial|zone commerciale|centre leclerc|e leclerc|auchan|intermarche|super u|hyper u|ikea|galeries? marchandes?|supermarche|hypermarche)\b/],
['activite',/\b(zi|za|zac|zae|zone industrielle|zone artisanale|zone d activites?|parc d activites?|technopole|usine)\b/],['mairie',/\b(mairie|hotel de ville|sous prefecture|prefecture)\b/],['theatre',/\b(theatre|musee|mediatheque|opera|zenith|palais des congres|salle des fetes|salle polyvalente|centre culturel|cinema)\b/],
['village',/\b(eglise|chapelle|basilique|abbaye)\b/],['ville',/\bcathedrale\b/],['chateau',/\bchateau(?! d eau)\b/],['port',/\b(plage|plages|marina|port de plaisance|le port|vieux port)\b/],['lac',/\b(lac|etang|plan d eau|base de loisirs)\b/],['place',/^(place|square|esplanade|parvis)\b/]];
const RUE=/^(rue|avenue|av|boulevard|bd|route|rte|chemin|che|allee|allees|impasse|quai|cours|square|rond point|carrefour|face|croisement|crois)\b/;
const VIDE=new Set('le la les l de du des d et a au aux en sur sous rue place avenue route chemin saint sainte st ste arret bus centre grand grande petit petite nord sud est ouest ville'.split(' '));
const mots=s=>s.split(' ').filter(w=>w.length>2&&!VIDE.has(w));
for(const s of S){s.w=mots(s.n);for(const [c,r] of NOM)if(r.test(s.n)){s.q=c;if(!RUE.test(s.n))pose(s,c,100,'nom');break}
  if(!s.b&&/^(le )?(bourg|village|centre bourg)$/.test(s.n))pose(s,'village',60,'nom')}
function pose(s,c,p,o){if(p>s.p){s.p=p;s.b=c;s.o=o}}
// ---- 2 et 3. les lieux d'OpenStreetMap
// [décor, poids, portée en mètres]
function lieu(t,aire,g){const a=t.amenity,l=t.leisure,u=t.landuse;
  if(t.aeroway==='terminal')return['aeroport',85,350];
  if(t.railway==='station'&&!/subway|light_rail|tram|funicular|monorail/.test((t.station||'')+(t.subway==='yes'?'subway':''))||t.building==='train_station')return['gare',80,150];
  if(a==='hospital')return['hopital',80,130];if(t.shop==='mall')return aire>6000||!aire?['commerce',78,170]:['commerce',46,30];
  if(l==='stadium'||t.building==='stadium')return['stade',72,140];if(a==='university'||a==='college'&&/univ|iut|facult|campus|ecole sup/i.test(t.name||''))return['campus',70,110];
  if(u==='winter_sports'||t.landuse==='winter_sports')return['montagne',70,400];if(a==='townhall')return/annexe|quartier/i.test(t.name||'')?['mairie',52,40]:/h[oô]tel de ville/i.test(t.name||'')?['mairie',86,140]:['mairie',70,90];if(l==='marina')return['port',62,140];
  if(t.historic==='castle'&&(aire>300||!aire&&t.name))return['chateau',58,80];if(a==='school'||a==='college')return[/lyc[ée]e/i.test((t.name||'')+(t['school:FR']||''))?'lycee':/coll[èe]ge/i.test((t.name||'')+(t['school:FR']||''))?'college':'ecole',60,75];if(t.natural==='beach')return['port',60,180];
  if(a==='clinic')return['hopital',52,40];if(a==='theatre'||a==='arts_centre'||t.tourism==='museum'&&aire>300)return['theatre',55,50];
  if(a==='place_of_worship'&&(t.religion==='christian'||!t.religion)&&(aire>180||/eglise|église|cath|basil|abb/i.test(t.name||'')))return['village',54,55];
  if((l==='sports_centre'||l==='swimming_pool'&&t.access!=='private')&&aire>900)return[/piscine|aquatique|nautique/i.test(t.name||'')||l==='swimming_pool'?'piscine':'sports',50,50];
  if(t.shop==='supermarket'&&aire>1500||t.shop==='department_store'||t.shop==='furniture'&&aire>3000)return['commerce',47,80];
  if(t.natural==='water'&&/^(river|canal)$/.test(t.water||'')||t.waterway==='riverbank')return aire>8000?['fleuve',46,55]:null;
  if(t.natural==='water'&&aire>30000)return['lac',50,100];if(t.natural==='coastline')return['port',44,150];
  if(l==='park'&&aire>9000||l==='garden'&&aire>9000)return['parc',43,25];if(u==='industrial'&&aire>15000)return['activite',42,8];if(u==='retail'&&aire>9000)return['commerce',44,12];if(u==='commercial'&&aire>12000)return['activite',38,6];
  if((t.place==='square'||t.highway||a==='parking')&&/^(place|square|esplanade|parvis|mail|carrefour|rond.point)\b/i.test(t.name||''))return['place',43,30];if(t.highway||a==='parking')return null;
  if(u==='vineyard')return['vignes',34,25];if((u==='forest'||t.natural==='wood')&&aire>20000)return['foret',30,12];return null}
const COM=t=>t.shop&&t.shop!=='vacant'||/^(restaurant|cafe|bar|bank|pharmacy|fast_food|post_office|cinema)$/.test(t.amenity||'');
function aireDe(r){let s=0;const c=Math.cos(r[0][1]*Math.PI/180);for(let i=0,j=r.length-1;i<r.length;j=i++)s+=(r[j][0]*r[i][1]-r[i][0]*r[j][1]);return Math.abs(s/2)*111320*110540*c}
function dedans(o,a,r){let d=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const [x,y]=r[i],[X,Y]=r[j];if(y>a!==Y>a&&o<(X-x)*(a-y)/(Y-y)+x)d=!d}return d}
function bord(la,lo,r){const kx=111320*Math.cos(la*Math.PI/180),ky=110540;let b=1e9;for(let i=1;i<r.length;i++){const x=(r[i-1][0]-lo)*kx,y=(r[i-1][1]-la)*ky,X=(r[i][0]-lo)*kx,Y=(r[i][1]-la)*ky,dx=X-x,dy=Y-y,l=dx*dx+dy*dy,t=l?Math.max(0,Math.min(1,-(x*dx+y*dy)/l)):0,d=Math.hypot(x+t*dx,y+t*dy);if(d<b)b=d}return b}
function dist(s,P){if(P.pt)return m(s.la,s.lo,P.pt[1],P.pt[0]);let b=1e9;for(const pol of P.pol){if(P.surf&&dedans(s.lo,s.la,pol[0])&&!pol.slice(1).some(h=>dedans(s.lo,s.la,h)))return 0;b=Math.min(b,bord(s.la,s.lo,pol[0]))}return b}
let vus=0;const LOIN={commerce:350,hopital:350,gare:300,campus:350,lac:350,aeroport:450,stade:300,sports:220,chateau:250,place:260,parc:200,port:300,activite:250,montagne:450};const GEN=/^(ecole|college|lycee|sports|palais|complexe|parc|jardin|eglise|mairie|gare|hopital|stade|gymnase|chateau|musee|theatre)$/;
for(const f of FILES)for await(let ligne of readline.createInterface({input:fs.createReadStream(f)})){
  ligne=ligne.replace(/^\x1e/,'');if(!ligne)continue;const o=JSON.parse(ligne),t=o.properties||{},g=o.geometry;if(!g)continue;vus++;
  const P={};if(g.type==='Point')P.pt=g.coordinates;else if(g.type==='LineString'){if(t.natural!=='coastline'&&!t.highway)continue;P.pol=[[g.coordinates]]}else if(g.type==='Polygon'){P.pol=[g.coordinates];P.surf=1}else if(g.type==='MultiPolygon'){P.pol=g.coordinates;P.surf=1}else continue;
  let aire=0;if(P.surf)for(const p of P.pol)aire+=aireDe(p[0]);
  const L=lieu(t,aire),com=COM(t),apt=t.building==='apartments'||t.building==='residential'&&+t['building:levels']>3,hab=t.landuse==='residential',place=t.place;if(!L&&!com&&!apt&&!hab&&!place)continue;
  const nom=nz(t.name||''),nw=L&&L[1]>42&&nom?new Set(mots(nom)):null,R=Math.max(L?L[2]:0,nw?450:0,com?130:0,apt?140:0,hab?40:0,place?300:0);
  let a0=1e9,a1=-1e9,o0=1e9,o1=-1e9;if(P.pt){a0=a1=P.pt[1];o0=o1=P.pt[0]}else for(const p of P.pol)for(const [x,y] of p[0]){if(y<a0)a0=y;if(y>a1)a1=y;if(x<o0)o0=x;if(x>o1)o1=x}
  const da=R/110540,dlo=R/(111320*Math.cos(a0*Math.PI/180));a0-=da;a1+=da;o0-=dlo;o1+=dlo;
  for(let i=Math.floor(a0*100);i<=Math.floor(a1*100);i++)for(let j=Math.floor(o0*100);j<=Math.floor(o1*100);j++){const c=G.get(i+'_'+j);if(!c)continue;for(const s of c){
    if(s.la<a0||s.la>a1||s.lo<o0||s.lo>o1)continue;const d=dist(s,P);if(d>R)continue;
    if(com&&d<130)s.sh++;if(apt&&d<140)s.ap++;if(hab&&d<40)s.hab=true;if(place&&d<300){if(/^(village|hamlet)$/.test(place))s.vil=1}
    if(!L)continue;
    if(s.q===L[0]&&d<350)pose(s,L[0],98,'nom et lieu');
    if(nw&&s.w.length&&s.w.every(w=>nw.has(w))&&s.w.some(w=>w.length>3&&!GEN.test(w))&&!RUE.test(s.n)&&d<=(LOIN[L[0]]||130))pose(s,L[0],L[0]==='place'?57-d/60:90-d/50,'même nom');
    if(d<=L[2])pose(s,L[0],L[1]*(1-.45*d/L[2]),t.name||L[0])}}}
console.log('objets lus',vus);
for(const s of S){if(s.sh>=8)pose(s,s.vil&&s.sh<14?'village':'ville',34+Math.min(22,s.sh*.7),'commerces '+s.sh);if(s.ap>=3)pose(s,'residence',28,'immeubles '+s.ap);if(s.vil&&s.hab&&s.sh>2)pose(s,'village',26,'village');if(s.hab)pose(s,'maisons',11,'habitations');pose(s,'campagne',5,'hors habitations')}
// ---- écriture : un petit fichier par carreau de 0,1°, comme les arrêts
fs.mkdirSync(OUT+'/d',{recursive:true});const T=new Map(),N={},O={};
for(const s of S){const k=Math.floor(s.la*10)+'_'+Math.floor(s.lo*10);let t=T.get(k);if(!t)T.set(k,t={});(t[s.b]=t[s.b]||[]).push(+s.la.toFixed(4),+s.lo.toFixed(4));N[s.b]=(N[s.b]||0)+1;const o=/^(nom|nom et lieu|même nom)$/.test(s.o)?s.o:'autour';O[o]=(O[o]||0)+1}
for(const [k,t] of T)fs.writeFileSync(`${OUT}/d/${k}.json`,JSON.stringify(t));
const ex=S.filter(s=>m(s.la,s.lo,47.385,.69)<9000).map(s=>[s.nom,s.b,Math.round(s.p),s.o]);
const al=[];for(let i=0;i<400;i++){const s=S[Math.floor(i*S.length/400)];al.push([s.nom,s.la,s.lo,s.b,Math.round(s.p),s.o])}
fs.writeFileSync(OUT+'/bilan.json',JSON.stringify({fait:new Date().toISOString(),arrets:S.length,decors:N,indices:O,tours:ex,hasard:al}));console.log(N,O);
