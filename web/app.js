// Picos: qué montañas se ven desde aquí, sobre la cámara o en un panorama dibujado. Todo en el navegador.
'use strict';

const $ = (s) => document.querySelector(s);
const nf = (n, d = 0) => Number(n).toLocaleString('es-ES', { maximumFractionDigits: d, minimumFractionDigits: d });
const rad = (g) => (g * Math.PI) / 180, grd = (r) => (r * 180) / Math.PI;
const envolver = (g) => ((((g + 180) % 360) + 360) % 360) - 180;   // a [-180, 180)
const R = 6371000;

// ------------------------------------------------------------ estado
const guardado = JSON.parse(localStorage.getItem('picos') || '{}');
const cfg = Object.assign({ radioKm: 100, fovLargo: 67, crestas: true, ocultos: false, ajusteRumbo: 0, ajusteCabeceo: 0 }, guardado);
if (!cfg.version) { cfg.radioKm = Math.max(cfg.radioKm, 100); cfg.version = 2; }   // 60 km se quedaba corto (desde León no llegaba a la Cordillera)
const guardarCfg = () => localStorage.setItem('picos', JSON.stringify(cfg));

const params = new URLSearchParams(location.search);
if (params.has('ocultos')) cfg.ocultos = true;   // para probar (no se guarda)
const st = {
  modo: 'camara',            // 'camara' | 'panorama'
  ubic: null,                // { lat, lon, precision, manual }
  datos: null,               // resultado del trabajador
  segmentos: null,           // crestas unidas entre rayos vecinos
  calculando: false,
  sensor: { rumbo: null, cabeceo: 0, alabeo: 0, precision: null, hay: false },
  pano: { rumbo: Number(params.get('rumbo') ?? 0), cabeceo: 0, fov: innerWidth < 700 ? 70 : 60 },
  cajas: [],                 // etiquetas pintadas (para tocarlas)
};

const lienzo = $('#lienzo'), cx = lienzo.getContext('2d'), video = $('#video');
const trabajador = new Worker('horizonte.js');

// ------------------------------------------------------------ cálculo (en el trabajador)
function calcular(lat, lon) {
  if (st.calculando) return;
  st.calculando = true;
  $('#movido').hidden = true;
  barra(0, 'Preparando…');
  trabajador.postMessage({ tipo: 'calcular', lat, lon, radioKm: cfg.radioKm });
}
const FASES = { relieve: 'Relieve', picos: 'Picos', calculando: 'Calculando el horizonte', dibujando: 'Dibujando el relieve' };
trabajador.onmessage = (e) => {
  const m = e.data;
  if (m.tipo === 'progreso') barra(m.total ? m.hechas / m.total : 0, `${FASES[m.fase]} ${m.fase === 'calculando' || m.fase === 'dibujando' ? '' : `${m.hechas}/${m.total}`}`);
  else if (m.tipo === 'resultado') {
    st.calculando = false; st.datos = m; st.segmentos = unirCrestas(m); capa.clave = '';
    encuadrar();
    $('#progreso').hidden = true;
    avisoPicos(m.descargas.fallosPicos, m.descargas.caidas, m.descargas.pendiente);
    mostrarGuardado(m.guardado);
  } else if (m.tipo === 'picos' && st.datos) {   // Overpass llegó tarde: sus picos se añaden
    st.datos.picos = m.picos;
    avisoPicos(m.fallosPicos, m.caidas, false);
  } else if (m.tipo === 'error') {
    st.calculando = false; $('#progreso').hidden = true;
    aviso(`Error: ${m.mensaje}. Si no hay cobertura, esta zona no estaba descargada.`);
  } else if (m.tipo === 'estado') mostrarGuardado(m);
  else if (m.tipo === 'vaciado') { mostrarGuardado({ teselas: 0, celdasPicos: 0 }); }
};
function barra(frac, texto) {
  $('#progreso').hidden = false;
  $('#progreso i').style.width = `${Math.round(frac * 100)}%`;
  aviso(texto);
}
function avisoPicos(sinPicos, caidas, pendiente) {
  aviso(sinPicos ? `Sin picos en ${sinPicos} zonas (sin cobertura o servidores caídos). Vuelve a calcular con red.`
    : caidas.length ? `No respondió ${caidas.join(' ni ')}: puede faltar algún pico. Se reintentará en unas horas.`
      : pendiente ? 'OpenStreetMap va lento: sus picos se añadirán al llegar.' : '');
}
function aviso(t) { $('#linea-aviso').hidden = !t; $('#linea-aviso').textContent = t || ''; }
function mostrarGuardado(g) { $('#a-guardado').textContent = `Guardado en el móvil: ${nf(g.teselas)} teselas de relieve y ${nf(g.celdasPicos)} zonas de picos.`; }

// Une las crestas de rayos vecinos en segmentos (si están a distancia y altura parecidas): dan relieve al dibujo.
function unirCrestas(d) {
  const n = d.horizonte.length, k = d.maxCrestas, c = d.crestas, seg = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (let a = 0; a < k; a++) {
      const angA = c[(i * k + a) * 2], distA = c[(i * k + a) * 2 + 1];
      if (Number.isNaN(angA)) continue;
      let mejor = -1, err = Infinity;
      for (let b = 0; b < k; b++) {
        const angB = c[(j * k + b) * 2], distB = c[(j * k + b) * 2 + 1];
        if (Number.isNaN(angB)) continue;
        const e = Math.abs(distB - distA) / distA + Math.abs(angB - angA) * 40;
        if (e < err) { err = e; mejor = b; }
      }
      if (mejor >= 0 && err < 0.12) seg.push(i * d.pasoAz, grd(angA), j * d.pasoAz, grd(c[(j * k + mejor) * 2]), distA);
    }
  }
  return new Float32Array(seg);
}

// ------------------------------------------------------------ vista: hacia dónde se mira y cómo se proyecta
function vista() {
  const W = innerWidth, H = innerHeight;
  if (st.modo === 'panorama') {
    return { W, H, rumbo: st.pano.rumbo, cabeceo: st.pano.cabeceo, alabeo: 0, f: W / 2 / Math.tan(rad(st.pano.fov / 2)), plano: true };
  }
  const vw = video.videoWidth || 1080, vh = video.videoHeight || 1920;
  const fVideo = Math.max(vw, vh) / 2 / Math.tan(rad(cfg.fovLargo / 2));
  const escala = Math.max(W / vw, H / vh);   // object-fit: cover
  const s = st.sensor;
  return { W, H, rumbo: (s.rumbo ?? 0) + cfg.ajusteRumbo, cabeceo: s.cabeceo + cfg.ajusteCabeceo, alabeo: s.alabeo, f: fVideo * escala };
}
// (rumbo, elevación) en grados → punto de pantalla, o null si queda detrás.
function proyectar(v, az, el) {
  if (v.plano) {   // panorama: la cámara mira horizontal y el cabeceo desplaza la imagen (las verticales no convergen)
    const dA = rad(envolver(az - v.rumbo));
    if (Math.abs(dA) > rad(85)) return null;
    return [v.W / 2 + v.f * Math.tan(dA), v.H / 2 - (v.f * Math.tan(rad(el))) / Math.cos(dA) + v.f * Math.tan(rad(v.cabeceo))];
  }
  const dA = rad(envolver(az - v.rumbo)), e = rad(el), p = rad(v.cabeceo);
  const delante = Math.cos(e) * Math.cos(dA), derecha = Math.cos(e) * Math.sin(dA), arriba = Math.sin(e);
  const fw = delante * Math.cos(p) + arriba * Math.sin(p), up = arriba * Math.cos(p) - delante * Math.sin(p);
  if (fw <= 0.05) return null;
  let x = (v.f * derecha) / fw, y = (-v.f * up) / fw;
  if (v.alabeo) { const a = rad(v.alabeo), c = Math.cos(a), s = Math.sin(a); [x, y] = [x * c - y * s, x * s + y * c]; }
  return [v.W / 2 + x, v.H / 2 + y];
}
const mitadFov = (v) => grd(Math.atan(Math.hypot(v.W, v.H) / 2 / v.f)) + 2;

// ------------------------------------------------------------ dibujo
function ajustarLienzo() {
  const dpr = devicePixelRatio || 1;
  lienzo.width = Math.round(innerWidth * dpr); lienzo.height = Math.round(innerHeight * dpr);
}
addEventListener('resize', ajustarLienzo);
ajustarLienzo();

function dibujar(c = cx, escala = devicePixelRatio || 1, paraFoto = false) {
  const v = vista();
  c.setTransform(escala, 0, 0, escala, 0, 0);
  c.clearRect(0, 0, v.W, v.H);
  if (!paraFoto) st.cajas = [];
  const pano = st.modo === 'panorama';
  if (pano) {
    const g = c.createLinearGradient(0, 0, 0, v.H);
    g.addColorStop(0, '#1b3a5c'); g.addColorStop(0.55, '#7fa6c9'); g.addColorStop(1, '#c9d7e3');
    c.fillStyle = g; c.fillRect(0, 0, v.W, v.H);
  }
  const d = st.datos;
  if (!d) { if (pano) textoCentro(c, v, st.calculando ? 'Calculando…' : 'Sin datos todavía'); return; }
  const medio = mitadFov(v), paso = d.pasoAz, n = d.horizonte.length;

  // horizonte
  const puntos = [];
  const desde = Math.floor((v.rumbo - medio) / paso), hasta = Math.ceil((v.rumbo + medio) / paso);
  for (let i = desde; i <= hasta; i++) {
    const k = ((i % n) + n) % n;
    const p = proyectar(v, i * paso, grd(d.horizonte[k]));
    if (p) puntos.push(p);
  }
  const conRelieve = pano && d.relieve;
  if (conRelieve) pintarRelieve(c, v, d.relieve);
  else if (pano && puntos.length > 1) {
    c.beginPath(); c.moveTo(puntos[0][0], v.H + 10);
    for (const [x, y] of puntos) c.lineTo(x, y);
    c.lineTo(puntos[puntos.length - 1][0], v.H + 10); c.closePath();
    const g = c.createLinearGradient(0, v.H * 0.3, 0, v.H);
    g.addColorStop(0, '#5f6f7d'); g.addColorStop(1, '#1f2a33');
    c.fillStyle = g; c.fill();
  }
  // crestas: más claras cuanto más lejos (perspectiva aérea)
  if (cfg.crestas && st.segmentos && !conRelieve) {
    const s = st.segmentos, rmax = d.radioKm * 1000;
    c.lineWidth = pano ? 1.2 : 1;
    for (let i = 0; i < s.length; i += 5) {
      if (Math.abs(envolver(s[i] - v.rumbo)) > medio) continue;
      const a = proyectar(v, s[i], s[i + 1]), b = proyectar(v, s[i + 2], s[i + 3]);
      if (!a || !b || Math.abs(a[0] - b[0]) > 40) continue;
      const t = Math.min(1, Math.sqrt(s[i + 4] / rmax));
      c.strokeStyle = pano ? `rgba(${Math.round(20 + 150 * t)},${Math.round(30 + 150 * t)},${Math.round(40 + 160 * t)},.9)` : `rgba(255,255,255,${0.45 - 0.3 * t})`;
      c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
    }
  }
  // línea del horizonte encima
  if (puntos.length > 1) {
    c.lineJoin = 'round';
    if (!pano) { c.strokeStyle = 'rgba(0,0,0,.45)'; c.lineWidth = 4; trazo(c, puntos); }
    c.strokeStyle = pano ? 'rgba(14,24,32,.9)' : '#ffffff'; c.lineWidth = pano ? 1.3 : 2; trazo(c, puntos);
  }
  etiquetas(c, v, d, medio, paraFoto);
  // brújula de bolsillo arriba: N/E/S/O
  c.font = '600 12px -apple-system, system-ui, sans-serif'; c.textAlign = 'center';
  for (const [g, t] of [[0, 'N'], [45, 'NE'], [90, 'E'], [135, 'SE'], [180, 'S'], [225, 'SO'], [270, 'O'], [315, 'NO']]) {
    if (Math.abs(envolver(g - v.rumbo)) > medio) continue;
    const p = proyectar({ ...v, alabeo: 0, cabeceo: 0 }, g, 0);
    if (p) { c.fillStyle = 'rgba(255,255,255,.75)'; c.fillText(t, p[0], v.H - 92); }
  }
}
// El relieve en 3D (imagen de 360° del trabajador): una franja por columna de pantalla. Se guarda en una capa
// y solo se repinta si cambia la vista.
const capa = { lienzo: document.createElement('canvas'), clave: '' };
function pintarRelieve(c, v, r) {
  const dpr = devicePixelRatio || 1, clave = [v.W, v.H, v.rumbo.toFixed(2), v.cabeceo.toFixed(2), v.f.toFixed(1), dpr].join();
  if (capa.clave !== clave) {
    capa.clave = clave;
    const L = capa.lienzo; L.width = Math.round(v.W * dpr); L.height = Math.round(v.H * dpr);
    const k = L.getContext('2d'); k.setTransform(dpr, 0, 0, dpr, 0, 0); k.imageSmoothingEnabled = true;
    const desp = v.f * Math.tan(rad(v.cabeceo)), paso = 1;
    for (let x = 0; x < v.W; x += paso) {
      const dA = Math.atan((x + paso / 2 - v.W / 2) / v.f), esc = v.f / Math.cos(dA);
      const col = Math.floor((((v.rumbo + grd(dA)) % 360 + 360) % 360) / r.paso) % r.cols;
      const y0 = v.H / 2 - esc * r.tMax + desp, alto = esc * r.filas * r.dt;
      k.drawImage(r.img, col, 0, 1, r.filas, x, y0, paso, alto);
      if (y0 + alto < v.H) k.drawImage(r.img, col, r.filas - 1, 1, 1, x, y0 + alto - 1, paso, v.H - y0 - alto + 1);   // el suelo, a los pies: se alarga la última fila
    }
  }
  c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(capa.lienzo, 0, 0); c.restore();
}
// Al llegar un cálculo, el panorama se encuadra para que las cumbres queden en el tercio superior
function encuadrar() {
  const h = st.datos.horizonte, n = h.length, i0 = Math.round(st.pano.rumbo / st.datos.pasoAz), mitad = Math.round(st.pano.fov / 2 / st.datos.pasoAz);
  let max = -90;
  for (let i = i0 - mitad; i <= i0 + mitad; i++) max = Math.max(max, grd(h[((i % n) + n) % n]));
  // el punto más alto del horizonte, al 58 % de la altura: arriba queda sitio para las etiquetas
  const f = innerWidth / 2 / Math.tan(rad(st.pano.fov / 2));
  st.pano.cabeceo = Math.max(-10, Math.min(30, grd(Math.atan(Math.tan(rad(max)) + (0.08 * innerHeight) / f))));
}
function trazo(c, puntos) {
  c.beginPath();
  puntos.forEach(([x, y], i) => {
    if (i && Math.abs(x - puntos[i - 1][0]) > 60) c.moveTo(x, y); else if (i) c.lineTo(x, y); else c.moveTo(x, y);
  });
  c.stroke();
}
function textoCentro(c, v, t) { c.fillStyle = '#fff'; c.font = '16px system-ui'; c.textAlign = 'center'; c.fillText(t, v.W / 2, v.H / 2); }

// Etiquetas en filas arriba, sin solaparse; prioridad a los visibles, y entre ellos a los más altos y cercanos.
// Con «picos tapados», también los que quedan poco por debajo del horizonte (en gris).
const TAPADO_MAX = 0.5;   // grados por debajo del horizonte que aún se etiquetan como tapados
function margen(d, p) { return p.ang - grd(d.horizonte[Math.round(p.az / d.pasoAz) % d.horizonte.length]); }
function etiquetas(c, v, d, medio, paraFoto) {
  const lista = d.picos
    .filter((p) => (p.visible || (cfg.ocultos && margen(d, p) > -TAPADO_MAX)) && Math.abs(envolver(p.az - v.rumbo)) < medio)
    .map((p) => ({ p, xy: proyectar(v, p.az, p.ang) }))
    .filter((o) => o.xy && o.xy[0] >= 0 && o.xy[0] <= v.W && o.xy[1] <= v.H);
  const prioridad = (o) => (o.p.visible ? 1e6 : 0) + o.p.ele + 600 * Math.log10(1 + (o.p.aislamiento ?? 0) / 1000) - o.p.dist / 25;
  lista.sort((a, b) => prioridad(b) - prioridad(a));
  const FILAS = 7, ALTO = 34, ARRIBA = 92, ocupado = Array.from({ length: FILAS }, () => []);
  c.textAlign = 'left';
  for (const o of lista) {
    const tapado = !o.p.visible;
    const nombre = o.p.nombre, detalle = `${nf(o.p.ele)} m · ${nf(o.p.dist / 1000, o.p.dist < 10000 ? 1 : 0)} km${tapado ? ' · tapado' : ''}`;
    c.font = '600 13px -apple-system, system-ui, sans-serif';
    const w = Math.max(c.measureText(nombre).width, (c.font = '11px -apple-system, system-ui, sans-serif', c.measureText(detalle).width)) + 12;
    const x0 = Math.min(Math.max(4, o.xy[0] - 6), v.W - w - 4);
    const fila = ocupado.findIndex((f) => f.every(([a, b]) => x0 + w < a || x0 > b));
    if (fila < 0) continue;
    const y = ARRIBA + fila * ALTO;
    if (o.xy[1] < y + 28) continue;   // el pico está más arriba que su etiqueta: no cabe
    ocupado[fila].push([x0 - 4, x0 + w + 4]);
    c.globalAlpha = tapado ? 0.55 : 1;
    if (tapado) c.setLineDash([3, 3]);
    c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(o.xy[0], y + 28); c.lineTo(o.xy[0], o.xy[1]); c.stroke();
    c.setLineDash([]);
    c.fillStyle = tapado ? '#b8c2cc' : '#ffd166'; c.beginPath(); c.arc(o.xy[0], o.xy[1], 3, 0, 7); c.fill();
    c.fillStyle = 'rgba(10,14,18,.62)'; caja(c, x0, y, w, 28, 6); c.fill();
    c.fillStyle = '#fff'; c.font = '600 13px -apple-system, system-ui, sans-serif'; c.fillText(nombre, x0 + 6, y + 12.5);
    c.fillStyle = '#c8d1da'; c.font = '11px -apple-system, system-ui, sans-serif'; c.fillText(detalle, x0 + 6, y + 24);
    c.globalAlpha = 1;
    if (!paraFoto) st.cajas.push({ x: x0, y, w, h: 28, p: o.p });
  }
}
function caja(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

function bucle() {
  if (!document.hidden) { dibujar(); pintarEstado(); }
  requestAnimationFrame(bucle);
}

function pintarEstado() {
  const u = st.ubic, d = st.datos, v = vista(), partes = [], consejos = [];
  if (u) partes.push(u.manual ? '📍 punto manual' : `📍 ±${nf(u.precision)} m`);
  if (d) {
    const vis = d.picos.filter((p) => p.visible).length;
    partes.push(`<b>${nf(d.suelo ?? 0)} m</b>`, `${vis} picos a la vista de ${d.picos.length} en ${d.radioKm} km`);
    if (!vis && d.picos.length && !cfg.ocultos) consejos.push('<b>El terreno cercano tapa los picos.</b> Activa «picos tapados» en Ajustes o busca un sitio más despejado.');
  }
  partes.push(`rumbo <b>${nf(((v.rumbo % 360) + 360) % 360)}°</b>`);
  if (st.modo === 'camara') {
    if (!st.sensor.hay) partes.push('sin brújula');
    if (cfg.ajusteRumbo || cfg.ajusteCabeceo) partes.push(`ajuste ${cfg.ajusteRumbo >= 0 ? '+' : ''}${nf(cfg.ajusteRumbo, 1)}°`);
    if (st.sensor.precision != null && st.sensor.precision > 15) consejos.push(`<b>Brújula imprecisa (±${nf(st.sensor.precision)}°).</b> Mueve el móvil dibujando un ocho.`);
  }
  const html = partes.join(' · ') + consejos.map((c) => `<div class="consejo">${c}</div>`).join('');
  if (html !== pintarEstado.ultimo) { $('#linea-estado').innerHTML = html; pintarEstado.ultimo = html; }
}

// ------------------------------------------------------------ sensores
function suavizarAngulo(prev, nuevo, k) { return prev == null ? nuevo : (prev + envolver(nuevo - prev) * k + 360) % 360; }
function enOrientacion(e) {
  let rumbo = null;
  if (typeof e.webkitCompassHeading === 'number') rumbo = e.webkitCompassHeading;   // iOS: hacia donde mira la cámara con el móvil de pie
  else if (e.absolute && e.alpha != null) rumbo = (360 - e.alpha) % 360;           // Android (deviceorientationabsolute)
  if (e.beta == null) return;
  const b = rad(e.beta), g = rad(e.gamma);
  const cabeceo = grd(Math.asin(Math.max(-1, Math.min(1, -Math.cos(b) * Math.cos(g)))));   // elevación del eje de la cámara
  const alabeo = grd(Math.atan2(-Math.cos(b) * Math.sin(g), Math.sin(b)));               // giro de la pantalla respecto al horizonte
  const s = st.sensor;
  if (rumbo != null) { s.rumbo = suavizarAngulo(s.rumbo, rumbo, 0.15); s.hay = true; }
  s.cabeceo += (cabeceo - s.cabeceo) * 0.2;
  s.alabeo += (envolver(alabeo - s.alabeo)) * 0.2;
  if (typeof e.webkitCompassAccuracy === 'number' && e.webkitCompassAccuracy >= 0) s.precision = e.webkitCompassAccuracy;
}
async function pedirSensores() {
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    const r = await DeviceOrientationEvent.requestPermission().catch(() => 'denied');
    if (r !== 'granted') { aviso('Sin permiso para la brújula: usa el modo panorama o vuelve a abrir la app.'); return; }
  }
  addEventListener('deviceorientationabsolute', enOrientacion);
  addEventListener('deviceorientation', enOrientacion);
}

async function encenderCamara() {
  try {
    const flujo = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    video.srcObject = flujo;
    await video.play().catch(() => {});
    return true;
  } catch (e) {
    aviso(`Sin cámara (${e.name}). Sigue en modo panorama.`);
    return false;
  }
}
function apagarCamara() { video.srcObject?.getTracks().forEach((t) => t.stop()); video.srcObject = null; }

function vigilarUbicacion() {
  if (!navigator.geolocation) { aviso('Este navegador no da la ubicación: usa un punto manual en Ajustes.'); return; }
  navigator.geolocation.watchPosition((pos) => {
    if (st.ubic?.manual) return;
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    st.ubic = { lat, lon, precision: accuracy, manual: false };
    const d = st.datos;
    if (!d && !st.calculando) calcular(lat, lon);
    else if (d && !st.calculando) {
      const m = distancia(lat, lon, d.lat, d.lon);
      $('#movido').hidden = m < 300;
      $('#movido').textContent = `Te has movido ${m < 1000 ? `${nf(m)} m` : `${nf(m / 1000, 1)} km`} · recalcular`;
    }
  }, (err) => aviso(`Sin ubicación (${err.message}). Puedes poner un punto en Ajustes.`), { enableHighAccuracy: true, maximumAge: 10000 });
}
function distancia(a1, o1, a2, o2) {
  const dA = rad(a2 - a1), dO = rad(o2 - o1);
  const h = Math.sin(dA / 2) ** 2 + Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(dO / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

let cerrojo = null;
async function pantallaEncendida() { try { cerrojo = await navigator.wakeLock?.request('screen'); } catch { /* no pasa nada */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.modo === 'camara') pantallaEncendida(); });

// ------------------------------------------------------------ modos
async function ponerModo(m) {
  st.modo = m;
  document.body.classList.toggle('panorama', m === 'panorama');
  $('#b-modo').textContent = m === 'panorama' ? 'Cámara' : 'Panorama';
  $('#b-centrar').hidden = m !== 'panorama';
  if (m === 'camara') {
    if (!video.srcObject && !(await encenderCamara())) return ponerModo('panorama');
    pantallaEncendida();
  } else {
    if (st.sensor.rumbo != null) st.pano.rumbo = (st.sensor.rumbo + cfg.ajusteRumbo + 360) % 360;
    apagarCamara();
  }
}
$('#b-modo').onclick = () => ponerModo(st.modo === 'camara' ? 'panorama' : 'camara');
$('#b-centrar').onclick = () => { st.pano.rumbo = 0; st.pano.cabeceo = 0; };
$('#movido').onclick = () => st.ubic && calcular(st.ubic.lat, st.ubic.lon);

async function empezar(conCamara) {
  $('#inicio').hidden = true;
  if (conCamara) await pedirSensores();   // iOS: el permiso de la brújula tiene que pedirse dentro del toque
  bucle();
  vigilarUbicacion();
  await ponerModo(conCamara ? 'camara' : 'panorama');
  if ('serviceWorker' in navigator) navigator.storage?.persist?.();
}
$('#b-empezar').onclick = () => empezar(true);
$('#b-sin-camara').onclick = () => empezar(false);

// ------------------------------------------------------------ gestos: arrastrar (ajuste o giro), pellizcar (campo de visión), tocar (ficha)
const dedos = new Map();
let gesto = null, ultimoToque = 0;
lienzo.addEventListener('pointerdown', (e) => {
  lienzo.setPointerCapture(e.pointerId);
  dedos.set(e.pointerId, [e.clientX, e.clientY]);
  gesto = dedos.size === 2 ? { tipo: 'pellizco', dist: separacion(), fov: st.modo === 'panorama' ? st.pano.fov : cfg.fovLargo }
    : { tipo: 'arrastre', x: e.clientX, y: e.clientY, movido: false };
});
lienzo.addEventListener('pointermove', (e) => {
  if (!dedos.has(e.pointerId)) return;
  const [px, py] = dedos.get(e.pointerId);
  dedos.set(e.pointerId, [e.clientX, e.clientY]);
  if (gesto?.tipo === 'pellizco' && dedos.size === 2) {
    const fov = Math.min(120, Math.max(15, gesto.fov * (gesto.dist / separacion())));
    if (st.modo === 'panorama') st.pano.fov = fov; else { cfg.fovLargo = Math.round(fov * 2) / 2; guardarCfg(); }
  } else if (gesto?.tipo === 'arrastre') {
    const dx = e.clientX - px, dy = e.clientY - py;
    if (Math.hypot(e.clientX - gesto.x, e.clientY - gesto.y) > 6) gesto.movido = true;
    const f = vista().f;
    if (st.modo === 'panorama') {
      st.pano.rumbo = (st.pano.rumbo - grd(Math.atan(dx / f)) + 360) % 360;
      st.pano.cabeceo = Math.max(-30, Math.min(30, st.pano.cabeceo + grd(Math.atan(dy / f))));
    } else {   // en cámara, arrastrar corrige la brújula: el dibujo sigue al dedo
      cfg.ajusteRumbo = envolver(cfg.ajusteRumbo - grd(Math.atan(dx / f)));
      cfg.ajusteCabeceo = Math.max(-20, Math.min(20, cfg.ajusteCabeceo + grd(Math.atan(dy / f))));
    }
  }
});
const soltar = (e) => {
  if (!dedos.has(e.pointerId)) return;
  dedos.delete(e.pointerId);
  if (gesto?.tipo === 'arrastre' && !gesto.movido) tocar(e.clientX, e.clientY);
  if (gesto?.tipo === 'arrastre' && gesto.movido && st.modo === 'camara') guardarCfg();
  gesto = dedos.size ? { tipo: 'nada' } : null;
};
lienzo.addEventListener('pointerup', soltar);
lienzo.addEventListener('pointercancel', soltar);
function separacion() { const [a, b] = [...dedos.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; }

function tocar(x, y) {
  const ahora = Date.now();
  if (ahora - ultimoToque < 300) {   // doble toque: fuera el ajuste
    if (st.modo === 'camara') { cfg.ajusteRumbo = 0; cfg.ajusteCabeceo = 0; guardarCfg(); }
    ultimoToque = 0; return;
  }
  ultimoToque = ahora;
  const c = st.cajas.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  const ficha = $('#ficha');
  if (!c) { ficha.hidden = true; return; }
  const p = c.p;
  const rumbos = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
  const desnivel = p.ele - (st.datos.suelo ?? 0);
  ficha.innerHTML = `<h3>${esc(p.nombre)}</h3>
    <p>${nf(p.ele)} m${p.eleOsm == null ? ' (del relieve)' : ''} · ${desnivel >= 0 ? '+' : ''}${nf(desnivel)} m sobre ti</p>
    <p>a ${nf(p.dist / 1000, 1)} km · rumbo ${nf(p.az)}° (${rumbos[Math.round(p.az / 22.5) % 16]}) · ${nf(p.ang, 1)}° sobre la horizontal</p>
    <p class="nota">datos: ${p.fuente === 'wd' ? 'Wikidata' : 'OpenStreetMap'}</p>
    <p><a href="https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=14/${p.lat}/${p.lon}" target="_blank" rel="noopener">Ver en el mapa</a></p>`;
  ficha.hidden = false;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
$('#ficha').onclick = (e) => { if (e.target.tagName !== 'A') $('#ficha').hidden = true; };

// ------------------------------------------------------------ foto con las etiquetas
$('#b-foto').onclick = async () => {
  const W = innerWidth, H = innerHeight, escala = 2;
  const foto = document.createElement('canvas');
  foto.width = W * escala; foto.height = H * escala;
  const c = foto.getContext('2d');
  if (st.modo === 'camara' && video.videoWidth) {
    const s = Math.max(W / video.videoWidth, H / video.videoHeight);
    const w = video.videoWidth * s, h = video.videoHeight * s;
    c.setTransform(escala, 0, 0, escala, 0, 0);
    c.drawImage(video, (W - w) / 2, (H - h) / 2, w, h);
  }
  const capa = document.createElement('canvas');
  capa.width = foto.width; capa.height = foto.height;
  dibujar(capa.getContext('2d'), escala, true);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.drawImage(capa, 0, 0);
  const blob = await new Promise((ok) => foto.toBlob(ok, 'image/jpeg', 0.9));
  const nombre = `picos-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.jpg`;
  const fichero = new File([blob], nombre, { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [fichero] })) { try { await navigator.share({ files: [fichero] }); return; } catch { /* cancelado */ return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
};

// ------------------------------------------------------------ ajustes
const dlg = $('#ajustes');
$('#b-ajustes').onclick = () => {
  $('#a-radio').value = String(cfg.radioKm); $('#a-fov').value = cfg.fovLargo;
  $('#a-crestas').checked = cfg.crestas; $('#a-ocultos').checked = cfg.ocultos;
  if (st.ubic) $('#a-punto').value = `${st.ubic.lat.toFixed(5)}, ${st.ubic.lon.toFixed(5)}`;
  trabajador.postMessage({ tipo: 'estado' });
  dlg.showModal();
};
dlg.addEventListener('close', () => {
  const radio = Number($('#a-radio').value), antes = cfg.radioKm;
  cfg.radioKm = radio; cfg.fovLargo = Number($('#a-fov').value) || cfg.fovLargo;
  cfg.crestas = $('#a-crestas').checked; cfg.ocultos = $('#a-ocultos').checked;
  guardarCfg();
  if (radio !== antes && st.ubic) calcular(st.ubic.lat, st.ubic.lon);
});
$('#a-usar-punto').onclick = () => {
  const m = $('#a-punto').value.match(/(-?\d+(?:[.,]\d+)?)\s*[,; ]\s*(-?\d+(?:[.,]\d+)?)/);
  if (!m) { $('#a-punto').focus(); return; }
  const lat = parseFloat(m[1].replace(',', '.')), lon = parseFloat(m[2].replace(',', '.'));
  st.ubic = { lat, lon, precision: 0, manual: true };
  dlg.close(); calcular(lat, lon);
};
$('#a-gps').onclick = () => { if (st.ubic) st.ubic.manual = false; st.datos = null; dlg.close(); };
$('#a-vaciar').onclick = () => trabajador.postMessage({ tipo: 'vaciar' });
$('#a-ajuste-cero').onclick = () => { cfg.ajusteRumbo = 0; cfg.ajusteCabeceo = 0; guardarCfg(); };

// ------------------------------------------------------------ arranque
addEventListener('error', (e) => aviso(`Error: ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`));
addEventListener('unhandledrejection', (e) => aviso(`Error: ${e.reason?.message || e.reason}`));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
// Para probar sin GPS: ?lat=..&lon=..&rumbo=..&panorama
if (params.has('lat') && params.has('lon')) {
  const lat = Number(params.get('lat')), lon = Number(params.get('lon'));
  st.ubic = { lat, lon, precision: 0, manual: true };
  if (params.has('panorama')) { $('#inicio').hidden = true; ponerModo('panorama'); bucle(); }
  calcular(lat, lon);
}
