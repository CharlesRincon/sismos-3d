# Sismos en tiempo real · Globo 3D

**[Ver en vivo →](https://charlesrincon.github.io/sismos-3d/)**

Globo interactivo con los sismos del mundo según los feeds públicos del [USGS](https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php), hecho con **three.js** y TypeScript, sin framework.

- Fronteras dibujadas a partir de Natural Earth (`world-atlas`) y atmósfera con un shader de Fresnel.
- Marcadores `InstancedMesh` con color y tamaño según la magnitud; las ondas se animan por completo en la GPU (shader con fase por instancia).
- Selección en espacio de pantalla, pensada para dedos en el móvil, y vuelo de la cámara hasta el sismo elegido.
- Línea de tiempo: reproduce el periodo en 20 s (los sismos aparecen con una onda en su momento). El filtrado por tiempo ocurre en la GPU con un atributo por instancia, así que va fluido incluso con 10 000 sismos.
- Filtros por periodo y magnitud, lista de los más fuertes (accesible con teclado) y actualización automática cada 5 minutos.
- Respeta `prefers-reduced-motion`.

```bash
npm install
npm run dev     # servidor de desarrollo
npm test        # pruebas (vitest)
npm run build   # versión estática en dist/
```
