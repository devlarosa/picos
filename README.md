# Picos

Webapp para el iPhone: apuntas con la cámara y dibuja el horizonte y el nombre de los picos que se ven desde donde estás.
Sin backend: todo se calcula en el navegador y basta con servir `web/` por HTTPS (la cámara y la brújula lo exigen).
Publicada en GitHub Pages: https://devlarosa.github.io/picos/ (cada push a `main` la actualiza).

- **Relieve**: teselas de elevación *terrarium* de AWS Open Data (mundiales), descargadas según haga falta.
- **Picos**: OpenStreetMap (Overpass) y Wikidata a la vez, combinados; con que responda uno basta.
- **Sin cobertura**: la app queda guardada (service worker) y lo descargado de cada zona, en IndexedDB.
  Para ir a un sitio sin red: Ajustes → punto manual → «Calcular aquí» antes de salir.
- **Panorama en 3D**: el relieve se dibuja con luz de ladera, neblina por la distancia y la silueta de cada cresta (referencia: PeakVisor).
  Las etiquetas priorizan los picos que dominan su zona (aislamiento: distancia al pico más alto más cercano).
- **Icono**: el macizo de Mampodre nevado.
- **Brújula**: falla unos grados; arrastra la imagen para alinear el dibujo con las montañas (se guarda).
  Pellizcar cambia el campo de visión; doble toque quita el ajuste.

Probar en el ordenador, sin GPS: `web/index.html?lat=43.0405&lon=-4.4527&rumbo=300&panorama` (Piedrasluengas, mirando a los Picos de Europa); con `&ocultos`, también los tapados.
`web/depurar.html?lat=..&lon=..&rumbo=..&ancho=..` lista cada pico con su margen sobre el horizonte (para entender por qué no sale).

| Fichero | Qué hace |
|---|---|
| `web/horizonte.js` | Web Worker: descarga y guarda relieve y picos, calcula horizonte, crestas, qué picos se ven y la imagen 3D del relieve (360°, con luz, neblina y siluetas) |
| `web/app.js` | Cámara, sensores, dibujo, gestos, foto y ajustes |
| `web/sw.js` | La app disponible sin conexión |
