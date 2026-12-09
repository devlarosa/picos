// Trabajador: descarga (y guarda) el relieve y los picos alrededor de un punto, y calcula lo que se ve desde él.
// Todo en el navegador: teselas de elevación públicas (terrarium, AWS Open Data) y picos de OpenStreetMap (Overpass).
'use strict';

const TESELAS = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const OVERPASS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const R = 6371000;               // radio terrestre (m)
const REFRACCION = 0.13;         // coeficiente de refracción atmosférica habitual
const ALTURA_OJOS = 1.7;         // sobre el suelo
const PASO_AZ = 0.2;             // grados entre rayos
const N_AZ = Math.round(360 / PASO_AZ);
const MAX_CRESTAS = 10;          // crestas guardadas por rayo (las más altas en pantalla)
const CELDA_PICOS = 0.5;         // grados: los picos se piden y se guardan por celdas
// Detalle según la distancia: cerca, teselas finas; lejos, gruesas (menos descarga).
const NIVELES = [{ z: 12, hasta: 10_000 }, { z: 11, hasta: 35_000 }, { z: 10, hasta: Infinity }];

const rad = (g) => (g * Math.PI) / 180, grd = (r) => (r * 180) / Math.PI;
const avisar = (m) => postMessage(m);

// ------------------------------------------------------------ IndexedDB (caché persistente)
let bd = null;
function abrirBd() {
  if (bd) return bd;
  bd = new Promise((ok, mal) => {
    const p = indexedDB.open('picos', 1);
    p.onupgradeneeded = () => { p.result.createObjectStore('teselas'); p.result.createObjectStore('picos'); };
    p.onsuccess = () => ok(p.result);
    p.onerror = () => mal(p.error);
  });
  return bd;
}
async function leer(almacen, clave) {
  const b = await abrirBd();
  return new Promise((ok, mal) => {
    const p = b.transaction(almacen).objectStore(almacen).get(clave);
    p.onsuccess = () => ok(p.result); p.onerror = () => mal(p.error);
  });
}
async function guardar(almacen, clave, valor) {
  const b = await abrirBd();
  return new Promise((ok, mal) => {
    const t = b.transaction(almacen, 'readwrite');
    t.objectStore(almacen).put(valor, clave);
    t.oncomplete = () => ok(); t.onerror = () => mal(t.error);
  });
}
async function contar(almacen) {
  const b = await abrirBd();
  return new Promise((ok) => { const p = b.transaction(almacen).objectStore(almacen).count(); p.onsuccess = () => ok(p.result); p.onerror = () => ok(0); });
}
async function vaciar() {
  const b = await abrirBd();
  return new Promise((ok) => { const t = b.transaction(['teselas', 'picos'], 'readwrite'); t.objectStore('teselas').clear(); t.objectStore('picos').clear(); t.oncomplete = ok; });
}

// ------------------------------------------------------------ teselas de elevación
const xTesela = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const yTesela = (lat, z) => { const f = rad(lat); return ((1 - Math.log(Math.tan(f) + 1 / Math.cos(f)) / Math.PI) / 2) * 2 ** z; };
const alturas = new Map();   // "z/x/y" → Float32Array(256*256)

async function descargar(url, intentos = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
      if (r.status === 404) return null;
      throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      if (i + 1 >= intentos) throw e;
      await new Promise((s) => setTimeout(s, 800 * (i + 1)));
    }
  }
}

async function decodificar(buf) {
  const img = await createImageBitmap(new Blob([buf], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const lienzo = new OffscreenCanvas(256, 256);
  const cx = lienzo.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, 0, 0);
  const px = cx.getImageData(0, 0, 256, 256).data;
  const h = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) h[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  return h;
}

async function tesela(z, x, y, estado) {
  const clave = `${z}/${x}/${y}`;
  if (alturas.has(clave)) return;
  let buf = await leer('teselas', clave);
  if (buf) estado.cache++;
  else {
    const r = await descargar(`${TESELAS}/${clave}.png`);
    buf = r ? await r.arrayBuffer() : new ArrayBuffer(0);
    await guardar('teselas', clave, buf);
    estado.red++;
  }
  alturas.set(clave, buf.byteLength ? await decodificar(buf) : null);
}

// Teselas que cubren un círculo de radio r (m) alrededor del punto, a nivel z.
function teselasNecesarias(lat, lon, r, z) {
  const dLat = grd(r / R), dLon = grd(r / (R * Math.cos(rad(lat))));
  const x0 = Math.floor(xTesela(lon - dLon, z)), x1 = Math.floor(xTesela(lon + dLon, z));
  const y0 = Math.floor(yTesela(Math.min(85, lat + dLat), z)), y1 = Math.floor(yTesela(Math.max(-85, lat - dLat), z));
  const lista = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) lista.push([z, ((x % 2 ** z) + 2 ** z) % 2 ** z, y]);
  return lista;
}

// Altura (m) en un punto, interpolada, al nivel z. NaN si falta la tesela.
function pixel(z, X, Y) {
  const n = 2 ** z * 256;
  X = ((X % n) + n) % n;
  const t = alturas.get(`${z}/${X >> 8}/${Y >> 8}`);
  return t ? t[(Y & 255) * 256 + (X & 255)] : NaN;
}
function altura(lat, lon, z) {
  const fx = xTesela(lon, z) * 256 - 0.5, fy = yTesela(lat, z) * 256 - 0.5;
  const X = Math.floor(fx), Y = Math.floor(fy), dx = fx - X, dy = fy - Y;
  const a = pixel(z, X, Y), b = pixel(z, X + 1, Y), c = pixel(z, X, Y + 1), d = pixel(z, X + 1, Y + 1);
  return (a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy;
}
const nivelPara = (d) => NIVELES.find((n) => d <= n.hasta).z;

// ------------------------------------------------------------ picos: OpenStreetMap (Overpass) y Wikidata, combinados
// Overpass tiene más picos pero sus servidores públicos fallan a menudo; Wikidata tiene los conocidos y responde bien.
// Se piden los dos a la vez; con uno basta. Lo que falte se vuelve a pedir al día siguiente (si hay red).
const WIKIDATA = 'https://query.wikidata.org/sparql';
const UN_DIA = 86_400_000;
const NO_ES_PICO = /^(sierra|cordillera|collad[oa]|puerto|macizo|montes? de|serran[ií]a|cadena|alto de la sierra|paso|portillo|valle)\b/i;
const claveCelda = (a, o) => `${a.toFixed(1)},${o.toFixed(1)}`;
const normal = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s*\(.*?\)\s*/g, ' ').trim().toLowerCase();
const limpio = (t) => t.replace(/\s*\((montaña|monte|pico|mountain|sierra)\)\s*$/i, '').trim();

function con(plazoMs, fn) {   // fetch con plazo
  const control = new AbortController(), t = setTimeout(() => control.abort(), plazoMs);
  return fn(control.signal).finally(() => clearTimeout(t));
}

async function desdeOverpass(caja) {
  const consulta = `[out:json][timeout:60];(node["natural"="peak"]["name"](${caja});node["natural"="volcano"]["name"](${caja}););out;`;
  let ultimoError;
  for (const url of OVERPASS) {
    try {
      return await con(40_000, async (signal) => {
        const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: consulta }), signal });
        if (!r.ok) throw new Error(`Overpass ${r.status}`);
        const j = JSON.parse(await r.text());   // los errores llegan a veces como HTML (no es JSON) o con «remark»
        if (!Array.isArray(j.elements) || (j.remark && /error|timeout|runtime/i.test(j.remark))) throw new Error(j.remark || 'respuesta rara');
        return j.elements.map((e) => ({ nombre: e.tags.name, lat: e.lat, lon: e.lon, ele: parseFloat(String(e.tags.ele || '').replace(',', '.')) || null, fuente: 'osm' }));
      });
    } catch (e) { ultimoError = e; }
  }
  throw ultimoError;
}

async function desdeWikidata(lat, lon, radioKm) {
  const q = `SELECT ?m ?nombre ?coord ?ele WHERE {
    SERVICE wikibase:around { ?m wdt:P625 ?coord. bd:serviceParam wikibase:center "Point(${lon} ${lat})"^^geo:wktLiteral. bd:serviceParam wikibase:radius "${Math.ceil(radioKm)}". }
    ?m wdt:P31/wdt:P279* wd:Q8502.
    OPTIONAL { ?m wdt:P2044 ?ele. }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "es,ast,gl,eu,ca,fr,pt,it,de,en". ?m rdfs:label ?nombre. } }`;
  return con(60_000, async (signal) => {
    const r = await fetch(`${WIKIDATA}?query=${encodeURIComponent(q)}`, { headers: { Accept: 'application/sparql-results+json' }, signal });
    if (!r.ok) throw new Error(`Wikidata ${r.status}`);
    const vistos = new Map();
    for (const b of (await r.json()).results.bindings) {
      const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord.value), nombre = limpio(b.nombre?.value || '');
      if (!m || !nombre || /^Q\d+$/.test(nombre) || NO_ES_PICO.test(nombre)) continue;
      const previo = vistos.get(b.m.value), ele = b.ele ? Number(b.ele.value) : null;
      if (!previo || (ele != null && previo.ele == null)) vistos.set(b.m.value, { nombre, lat: Number(m[2]), lon: Number(m[1]), ele, fuente: 'wd' });
    }
    return [...vistos.values()];
  });
}

// Lo de Wikidata que no esté ya en OSM (mismo nombre cerca, o cualquier pico muy cerca).
function combinar(osm, wd) {
  const lista = [...osm];
  const cerca = (a, b, m) => Math.hypot((a.lat - b.lat) * 111_000, (a.lon - b.lon) * 111_000 * Math.cos(rad(a.lat))) < m;
  for (const w of wd) {
    const n = normal(w.nombre);
    if (!osm.some((o) => cerca(o, w, 150) || (cerca(o, w, 2000) && normal(o.nombre) === n))) lista.push(w);
  }
  return lista;
}

// celdas: [[lat, lon, guardado|undefined]]. Devuelve los picos de todas y guarda lo nuevo.
async function pedirPicos(celdas) {
  const necesitan = (f) => celdas.filter(([, , g]) => !g || (!g.fuentes.includes(f) && Date.now() - g.cuando > UN_DIA));
  const paraOsm = necesitan('osm'), paraWd = necesitan('wd');
  const caja = (cs) => {
    const sur = Math.min(...cs.map((c) => c[0])), oeste = Math.min(...cs.map((c) => c[1]));
    return [sur, oeste, Math.max(...cs.map((c) => c[0])) + CELDA_PICOS, Math.max(...cs.map((c) => c[1])) + CELDA_PICOS];
  };
  const [rOsm, rWd] = await Promise.allSettled([
    paraOsm.length ? desdeOverpass(caja(paraOsm).join(',')) : Promise.resolve(null),
    paraWd.length ? (() => {
      const [s, o, n, e] = caja(paraWd), cLat = (s + n) / 2, cLon = (o + e) / 2;
      const radio = Math.hypot((n - s) * 111, (e - o) * 111 * Math.cos(rad(cLat))) / 2 + 1;
      return desdeWikidata(cLat, cLon, radio);
    })() : Promise.resolve(null),
  ]);
  const nuevosOsm = rOsm.status === 'fulfilled' ? rOsm.value : null, nuevosWd = rWd.status === 'fulfilled' ? rWd.value : null;
  const enCelda = (lista, a, o) => (lista || []).filter((p) => p.lat >= a && p.lat < a + CELDA_PICOS && p.lon >= o && p.lon < o + CELDA_PICOS);
  const todos = [];
  let fallidas = 0;
  for (const [a, o, g] of celdas) {
    const antes = g || { osm: [], wd: [], fuentes: [], cuando: 0 };
    const osm = nuevosOsm && paraOsm.some((c) => c[0] === a && c[1] === o) ? enCelda(nuevosOsm, a, o) : antes.osm;
    const wd = nuevosWd && paraWd.some((c) => c[0] === a && c[1] === o) ? enCelda(nuevosWd, a, o) : antes.wd;
    const fuentes = new Set(antes.fuentes);
    if (nuevosOsm && paraOsm.some((c) => c[0] === a && c[1] === o)) fuentes.add('osm');
    if (nuevosWd && paraWd.some((c) => c[0] === a && c[1] === o)) fuentes.add('wd');
    const nuevo = { osm, wd, fuentes: [...fuentes], cuando: Date.now() };
    if (!g || nuevo.fuentes.length !== antes.fuentes.length || (!fuentes.size)) await guardar('picos', claveCelda(a, o), nuevo);
    if (!fuentes.size) fallidas++;
    todos.push(...combinar(osm, wd));
  }
  return { picos: todos, fallidas, fallos: [rOsm, rWd].filter((r) => r.status === 'rejected').length, osm: !!nuevosOsm || null, wd: !!nuevosWd || null };
}

// ------------------------------------------------------------ cálculo
// Ángulo de elevación (rad) de un punto a distancia d con altura h, visto desde h0, con curvatura y refracción.
const angulo = (h, d, h0) => Math.atan2(h - h0 - (d * d) / (2 * R) * (1 - REFRACCION), d);
const pasoSiguiente = (d) => Math.max(15, d * 0.008);

async function calcular({ lat, lon, radioKm }) {
  const r = radioKm * 1000;
  const estado = { red: 0, cache: 0 };
  // 1. relieve
  const lista = NIVELES.flatMap((n, i) => teselasNecesarias(lat, lon, Math.min(r, n.hasta === Infinity ? r : n.hasta) + 2000, n.z));
  let hechas = 0;
  avisar({ tipo: 'progreso', fase: 'relieve', hechas, total: lista.length });
  const cola = [...lista];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (cola.length) {
      const [z, x, y] = cola.shift();
      await tesela(z, x, y, estado);
      avisar({ tipo: 'progreso', fase: 'relieve', hechas: ++hechas, total: lista.length });
    }
  }));
  // 2. picos (por celdas de medio grado, que se reutilizan entre zonas)
  avisar({ tipo: 'progreso', fase: 'picos', hechas: 0, total: 1 });
  const dLat = grd(r / R), dLon = grd(r / (R * Math.cos(rad(lat))));
  const celdas = [];
  for (let a = Math.floor((lat - dLat) / CELDA_PICOS) * CELDA_PICOS; a < lat + dLat; a += CELDA_PICOS)
    for (let o = Math.floor((lon - dLon) / CELDA_PICOS) * CELDA_PICOS; o < lon + dLon; o += CELDA_PICOS) celdas.push([+a.toFixed(4), +o.toFixed(4)]);
  const conGuardado = [];
  for (const [a, o] of celdas) {
    let g = await leer('picos', claveCelda(a, o));
    if (Array.isArray(g)) g = { osm: g, wd: [], fuentes: ['osm'], cuando: 0 };   // formato antiguo
    conGuardado.push([a, o, g]);
  }
  const resP = await pedirPicos(conGuardado);
  const picos = resP.picos, fallosPicos = resP.fallidas;
  avisar({ tipo: 'progreso', fase: 'picos', hechas: celdas.length, total: celdas.length });

  // 3. horizonte y crestas
  avisar({ tipo: 'progreso', fase: 'calculando', hechas: 0, total: 1 });
  const suelo = altura(lat, lon, NIVELES[0].z);
  const h0 = (Number.isFinite(suelo) ? suelo : 0) + ALTURA_OJOS;
  const cosLat = Math.cos(rad(lat));
  const horizonte = new Float32Array(N_AZ), distHorizonte = new Float32Array(N_AZ);
  const crestas = new Float32Array(N_AZ * MAX_CRESTAS * 2).fill(NaN);   // por rayo: [ángulo, distancia] × MAX_CRESTAS
  for (let i = 0; i < N_AZ; i++) {
    const az = rad(i * PASO_AZ), sa = Math.sin(az), ca = Math.cos(az);
    let max = -Math.PI / 2, dMax = 0, visible = false, n = 0;
    const propias = [];
    for (let d = 20; d <= r; d += pasoSiguiente(d)) {
      const la = lat + grd((d * ca) / R), lo = lon + grd((d * sa) / (R * cosLat));
      const h = altura(la, lo, nivelPara(d));
      if (!Number.isFinite(h)) continue;
      const ang = angulo(h, d, h0);
      if (ang >= max) { max = ang; dMax = d; visible = true; }
      else if (visible) {   // se acaba un tramo visible: ahí hay una cresta (el borde de una ladera)
        visible = false;
        if (ang < max - 0.0004) propias.push(max, dMax);
      }
    }
    horizonte[i] = max; distHorizonte[i] = dMax;
    // las crestas más lejanas son las más altas en pantalla: se guardan las últimas
    const desde = Math.max(0, propias.length / 2 - MAX_CRESTAS);
    for (let k = desde; k < propias.length / 2; k++, n++) {
      crestas[(i * MAX_CRESTAS + n) * 2] = propias[k * 2];
      crestas[(i * MAX_CRESTAS + n) * 2 + 1] = propias[k * 2 + 1];
    }
    if (i % 90 === 0) avisar({ tipo: 'progreso', fase: 'calculando', hechas: i, total: N_AZ });
  }

  // 4. qué picos se ven: rayo propio hasta cada uno
  const vistos = [];
  const unicos = new Map();
  for (const p of picos) unicos.set(`${p.nombre}|${p.lat.toFixed(4)}|${p.lon.toFixed(4)}`, p);
  for (const p of unicos.values()) {
    const dN = (p.lat - lat) * (Math.PI / 180) * R, dE = (p.lon - lon) * (Math.PI / 180) * R * cosLat;
    const d = Math.hypot(dN, dE);
    if (d > r || d < 50) continue;
    const az = (grd(Math.atan2(dE, dN)) + 360) % 360;
    const dem = altura(p.lat, p.lon, nivelPara(d));
    // la altura de OSM es más fiable que el relieve suavizado, salvo que sea un disparate
    const ele = p.ele != null && (!Number.isFinite(dem) || Math.abs(p.ele - dem) < 400) ? p.ele : dem;
    if (!Number.isFinite(ele)) continue;
    const ang = angulo(ele, d, h0);
    const hz = horizonte[Math.round(az / PASO_AZ) % N_AZ];
    let visible = false;
    if (ang >= hz - rad(1)) {   // candidato: comprobar el rayo hasta el pico
      const sa = dE / d, ca = dN / d, fin = d - Math.max(120, d * 0.015);
      let max = -Math.PI / 2;
      for (let s = 20; s < fin; s += pasoSiguiente(s)) {
        const h = altura(lat + grd((s * ca) / R), lon + grd((s * sa) / (R * cosLat)), nivelPara(s));
        if (Number.isFinite(h)) max = Math.max(max, angulo(h, s, h0));
      }
      visible = ang >= max - rad(0.05);
    }
    vistos.push({ nombre: p.nombre, fuente: p.fuente, ele: Math.round(ele), eleOsm: p.ele, lat: p.lat, lon: p.lon, az, ang: grd(ang), dist: d, visible });
  }

  const resultado = {
    tipo: 'resultado', lat, lon, radioKm, h0, suelo, pasoAz: PASO_AZ, maxCrestas: MAX_CRESTAS,
    horizonte, distHorizonte, crestas, picos: vistos,
    descargas: { teselasRed: estado.red, teselasCache: estado.cache, celdasPicos: celdas.length, fallosPicos, fuentesCaidas: resP.fallos },
    guardado: { teselas: await contar('teselas'), celdasPicos: await contar('picos') },
  };
  alturas.clear();   // libera memoria: lo descargado ya está en IndexedDB
  postMessage(resultado, [horizonte.buffer, distHorizonte.buffer, crestas.buffer]);
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === 'calcular') await calcular(m);
    else if (m.tipo === 'vaciar') { await vaciar(); avisar({ tipo: 'vaciado' }); }
    else if (m.tipo === 'estado') avisar({ tipo: 'estado', teselas: await contar('teselas'), celdasPicos: await contar('picos') });
  } catch (err) {
    avisar({ tipo: 'error', mensaje: String(err && err.message || err) });
  }
};
