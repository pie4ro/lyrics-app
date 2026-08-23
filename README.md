# Prompter — letra en vivo, video en vivo

Aplicación Node.js/Express que busca la letra real de una canción a partir de un **enlace de YouTube** o de una **búsqueda manual** (artista + canción), y muestra el video incrustado junto a la letra.

## Requisitos

- Node.js 18 o superior (usa `fetch` nativo).
- Conexión a internet (consulta YouTube y el servicio de letras en tiempo de ejecución).

## Instalación

```bash
npm install
npm start
```

Abre `http://localhost:3000`.

## Cómo funciona

1. **Por enlace de YouTube**: se extrae el `videoId` del URL y se consulta el `oEmbed` público de YouTube (sin API key) para obtener el título del video y el nombre del canal.
2. **Búsqueda manual**: se usa el paquete [`yt-search`](https://www.npmjs.com/package/yt-search) (sin API key) para encontrar el video más relevante a partir de tu texto.
3. Con el título del video, el servidor **adivina el artista y la canción** (`guessArtistTitle` en `server.js`) usando varias heurísticas, en este orden:
   - Si el título tiene varios segmentos separados por guion (`Artista - Canción`, o `Película - Artista - Canción`), toma los **dos últimos** segmentos.
   - Si hay un título entre comillas (común en K-pop: `ILLIT 'Magnetic' Official MV`), usa eso como canción y el resto como artista.
   - Si nada de lo anterior aplica, usa el nombre del canal como artista — salvo que el canal parezca un sello discográfico o distribuidora (VEVO, Labels, Records, etc.), en cuyo caso deja el campo vacío en lugar de mostrar un dato probablemente erróneo.
   - Antes de todo esto se limpia "ruido" típico de títulos de YouTube: *Official Video*, *Official MV*, *M/V*, *Lyric Video*, *Visualizer*, *HD*, *4K*, *Performance ver.*, etc.
4. La letra se obtiene de [lyrics.ovh](https://lyrics.ovh/), una API pública y gratuita. **La app no genera ni almacena letras propias**: simplemente muestra lo que devuelve ese servicio en tiempo real.
5. Si `lyrics.ovh` no tiene la canción, la app intenta una segunda variante del título (por ejemplo, con el subtítulo entre paréntesis) y, si sigue sin encontrarla, te ofrece un enlace directo de búsqueda en [Genius](https://genius.com) en lugar de dejarte sin nada.
6. Los campos de **Artista** y **Título** son editables: si la heurística se equivoca, puedes corregirlos a mano y volver a buscar la letra con el botón "Volver a buscar letra con estos datos".

## Endpoints

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/api/resolve-link?url=` | Resuelve un enlace de YouTube a `{ videoId, rawTitle, channel, guessedArtist, guessedTitle, altTitle }` |
| `GET` | `/api/search?q=` | Busca un video de YouTube por texto libre y devuelve la misma forma que arriba |
| `GET` | `/api/lyrics?artist=&title=&altTitle=` | Devuelve `{ lyrics, source }` o, si no se encuentra, `{ error, searchUrl }` |

## Estructura

```
lyrics-app/
├── server.js          # Express: resolución de enlaces, búsqueda y letras
├── package.json
└── public/
    ├── index.html
    ├── style.css       # tema "prompter" (ámbar sobre negro)
    └── app.js           # UI: pestañas, llamadas a la API, control de peticiones
```

## Notas y limitaciones conocidas

- **Cobertura de letras**: `lyrics.ovh` es una base comunitaria gratuita, fuerte en pop/rock occidental clásico pero floja en lanzamientos recientes, K-pop y música en otros idiomas. Cuando falla, la app enlaza a Genius como alternativa.
- **La detección de artista/canción es una heurística**, no perfecta: títulos con múltiples artistas separados por comas, remixes, o formatos poco comunes pueden necesitar corrección manual en los campos editables.
- **Control de condiciones de carrera**: cada búsqueda tiene un número de secuencia; si lanzas una búsqueda nueva antes de que la anterior responda, la respuesta vieja se descarta automáticamente en vez de sobrescribir la pantalla con datos de otra canción.
- Si quieres mejorar la cobertura de letras, la opción natural es sumar [Musixmatch](https://developer.musixmatch.com/) como fuente adicional (requiere una API key gratuita de desarrollador).
