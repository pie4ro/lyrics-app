import express from "express";
import yts from "yt-search";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

// --- Helpers ---------------------------------------------------------

function extractVideoId(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes("youtu.be")) {
      return u.pathname.slice(1);
    }
    if (u.hostname.includes("youtube.com")) {
      if (u.pathname === "/watch") return u.searchParams.get("v");
      if (u.pathname.startsWith("/embed/")) return u.pathname.split("/")[2];
      if (u.pathname.startsWith("/shorts/")) return u.pathname.split("/")[2];
    }
  } catch {
    return null;
  }
  return null;
}

// Noise phrases that show up in YouTube titles but aren't part of the song name.
// Order matters: longer/more specific phrases go first.
const NOISE_PATTERNS = [
  /\(?official\s*music\s*video\)?/gi,
  /\(?official\s*lyric\s*video\)?/gi,
  /\(?official\s*video\)?/gi,
  /\(?official\s*audio\)?/gi,
  /\(?official\s*visualizer\)?/gi,
  /\(?official\s*m\s*\/?\s*v\)?/gi,
  /\(?video\s*oficial\)?/gi,
  /\(?lyrics?\s*video\)?/gi,
  /\(?visualizer\)?/gi,
  /\bm\s*\/\s*v\b/gi,
  /\bmv\b/gi,
  /\bhd\b/gi,
  /\b4k\b/gi,
  /\(?performance\s*ver\.?\)?/gi,
  /\(?dance\s*practice\)?/gi,
  /\(?official\)?/gi,
];

// Channel names that are labels/distributors, not the actual performing artist.
const GENERIC_CHANNEL_HINTS = /vevo|labels?|records?|music\b|entertainment|official|topic|tv\b/i;

// Turn a raw YouTube title into a best-guess {artist, title} pair.
// Handles common patterns like "Artist - Song", "Artist 'Song' Official MV",
// and titles with multiple " - " segments (e.g. "Movie - Cast - Song").
function guessArtistTitle(rawTitle, channelName) {
  let clean = rawTitle;
  for (const pattern of NOISE_PATTERNS) {
    clean = clean.replace(pattern, "");
  }
  clean = clean
    .replace(/\[.*?\]/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const stripParens = (s) => s.replace(/\(.*?\)/g, "").replace(/\s{2,}/g, " ").trim();
  const justTrim = (s) => s.replace(/\s{2,}/g, " ").trim();

  // Pattern 1: dash-separated segments, e.g. "Artist - Song" or "Movie - Artist - Song".
  // Checked first because a multi-segment dash title is a stronger signal than a
  // stray quote that might just be part of a parenthetical aside.
  const rawDashParts = clean.split(/\s+[-–—]\s+/).map((s) => justTrim(s)).filter(Boolean);
  const dashParts = rawDashParts.map((s) => stripParens(s));

  if (dashParts.length >= 2) {
    const channelClean = (channelName || "").replace(/\s*-\s*Topic$/i, "").trim();
    const channelStartsFeaturedSegment = dashParts[1]?.toLowerCase().includes(channelClean.toLowerCase()) && channelClean;

    if (channelStartsFeaturedSegment) {
      const rawTitle = dashParts[0];
      const title = rawTitle.replace(/\s*[-(]?\s*(rmx|remix)\s*[)]?$/i, "").trim();
      return {
        artist: channelClean,
        title,
        altTitle: rawTitle !== title ? rawTitle : undefined,
      };
    }

    const title = dashParts[dashParts.length - 1];
    const artist = dashParts[dashParts.length - 2];
    const altTitle = rawDashParts[rawDashParts.length - 1]; // keeps parenthetical subtitle, if any
    if (artist && title) return { artist, title, altTitle: altTitle !== title ? altTitle : undefined };
  }

  // Pattern 2: a quoted song title, e.g. ILLIT 'Magnetic' or ENHYPEN "XO"
  const quoteMatch = clean.match(/['"‘’“”]([^'"‘’“”]{1,80})['"‘’“”]/);
  if (quoteMatch) {
    const rawInner = justTrim(quoteMatch[1]); // e.g. "XO (Only If You Say Yes)"
    const title = stripParens(rawInner);
    const artist = stripParens(clean.slice(0, quoteMatch.index));
    if (artist && title) return { artist, title, altTitle: rawInner !== title ? rawInner : undefined };
  }

  // Fallback: strip any leftover parentheses, then decide whether the
  // channel name is trustworthy enough to use as the artist guess.
  const fallbackTitle = stripParens(clean);
  let channel = (channelName || "").replace(/\s*-\s*Topic$/i, "").trim();
  if (/Michael\s+Jackson/i.test(channel)) channel = "Michael Jackson";
  const channelLooksLikeLabel = GENERIC_CHANNEL_HINTS.test(channel);

  return {
    artist: channelLooksLikeLabel ? "" : channel,
    title: fallbackTitle,
  };
}

async function fetchLyrics(artist, title) {
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json();
  if (!data || !data.lyrics) return null;
  return data.lyrics.trim();
}

// When our lyrics source doesn't have the song, point the user to a
// licensed lyrics site instead of leaving them with a dead end.
function buildLyricsSearchLink(artist, title) {
  const query = encodeURIComponent(`${artist} ${title}`);
  return `https://genius.com/search?q=${query}`;
}

// --- Routes ------------------------------------------------------------

// Resolve a pasted YouTube link into video info + a guessed artist/title
app.get("/api/resolve-link", async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: "Falta el parámetro url" });

  const videoId = extractVideoId(url);
  if (!videoId) return res.status(400).json({ error: "No es un enlace válido de YouTube" });

  try {
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`
    );
    if (!oembedRes.ok) {
      return res.status(404).json({ error: "No se encontró el video (¿enlace privado o eliminado?)" });
    }
    const oembed = await oembedRes.json();
    const { artist, title, altTitle } = guessArtistTitle(oembed.title, oembed.author_name);

    res.json({
      videoId,
      rawTitle: oembed.title,
      channel: oembed.author_name,
      guessedArtist: artist,
      guessedTitle: title,
      altTitle: altTitle || null,
    });
  } catch (err) {
    res.status(500).json({ error: "Error al consultar YouTube" });
  }
});

// Manual search: find a matching YouTube video for an artist/song query
app.get("/api/search", async (req, res) => {
  const { q } = req.query;
  if (!q || !q.trim()) return res.status(400).json({ error: "Falta el parámetro q" });

  try {
    const result = await yts(q);
    const video = result.videos?.[0];
    if (!video) return res.status(404).json({ error: "No se encontraron videos" });

    const { artist, title, altTitle } = guessArtistTitle(video.title, video.author?.name);

    res.json({
      videoId: video.videoId,
      rawTitle: video.title,
      channel: video.author?.name,
      guessedArtist: artist,
      guessedTitle: title,
      altTitle: altTitle || null,
    });
  } catch (err) {
    res.status(500).json({ error: "Error al buscar en YouTube" });
  }
});

// Fetch lyrics for a given artist + title (from a third-party lyrics service)
app.get("/api/lyrics", async (req, res) => {
  const { artist, title, altTitle, duration } = req.query;
  const targetDuration = Number(duration) || null;
  if (!artist || !title) return res.status(400).json({ error: "Faltan artist y title" });

  try {
    let result = null;

    // Prefer an explicit remix/RMX variant before the clean title. This evita
    // pairing a remix's timing with a different studio recording.
    if (altTitle && altTitle !== title) {
      result = await fetchSyncedLyrics(artist, altTitle, targetDuration);
    }

    if (!result) {
      result = await fetchSyncedLyrics(artist, title, targetDuration);
    }

    if (result?.synced) {
      return res.json({ lyrics: result.lyrics, source: "LRCLIB sincronizado", synced: true, duration: result.duration });
    }

    let lyrics = null;

    if (altTitle && altTitle !== title) {
      lyrics = result?.lyrics || await fetchPlainLyrics(artist, altTitle);
    }

    if (!lyrics) {
      lyrics = await fetchPlainLyrics(artist, title);
    }

    if (!lyrics) {
      return res.status(404).json({
        error: "No se encontró la letra para esa combinación de artista/canción",
        searchUrl: buildLyricsSearchLink(artist, title),
      });
    }

    res.json({ lyrics, source: result ? "LRCLIB" : "lyrics.ovh", synced: false });
  } catch (err) {
    res.status(500).json({ error: "Error al consultar el servicio de letras" });
  }
});

async function fetchSyncedLyrics(artist, title, targetDuration = null) {
  const cleanTitle = title.replace(/\s*[-(]?\s*(rmx|remix|official|video|audio|lyrics)\s*[)]?$/i, "").trim();
  const searches = [
    `https://lrclib.net/api/search?${new URLSearchParams({ track_name: title, artist_name: artist })}`,
    `https://lrclib.net/api/search?${new URLSearchParams({ track_name: cleanTitle, artist_name: artist })}`,
    `https://lrclib.net/api/search?${new URLSearchParams({ q: `${cleanTitle} ${artist}` })}`,
  ];

  let matches = [];
  for (const url of searches) {
    const res = await fetch(url, { headers: { "User-Agent": "Prompter/1.0" } });
    if (!res.ok) continue;
    const items = await res.json();
    if (Array.isArray(items)) matches.push(...items);
  }

  if (!Array.isArray(matches) || matches.length === 0) return null;

  const normalizedArtist = artist.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const normalizedTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const titleWords = normalizedTitle.replace(/\b(rmx|remix|official|video|audio|lyrics)\b/g, " ").replace(/\s+/g, " ").trim();

  const deduped = new Map(matches.map((item) => [item.id, item]));
  const scored = [...deduped.values()].map((item) => {
    const itemArtist = `${item.artistName || ""}`.toLowerCase();
    const itemTitle = `${item.trackName || ""}`.toLowerCase();

    let score = item.syncedLyrics ? 3 : 0;
    if (itemArtist.includes(normalizedArtist) || normalizedArtist.includes(itemArtist)) score += 3;
    if (itemArtist.includes("seven kayne") && normalizedArtist.includes("seven kayne")) score += 3;

    if (itemTitle.includes(normalizedTitle)) score += 5;
    if (titleWords && itemTitle.includes(titleWords)) score += 4;

    const sameDurationArtist = itemArtist.includes(normalizedArtist.split(" ")[0]);
    if (sameDurationArtist) score += 1;

    if (targetDuration > 0 && Number(item.duration) > 0) {
      const durationDifference = Math.abs(Number(item.duration) - targetDuration);
      if (durationDifference <= 8) score += 8;
      else if (durationDifference <= 20) score += 5;
      else if (durationDifference <= 45) score += 2;
    }

    return { item, score };
  }).sort((a, b) => b.score - a.score);

  const result = scored[0]?.item;
  if (!result) return null;

  return {
    lyrics: (result.syncedLyrics || result.plainLyrics || "").trim(),
    synced: Boolean(result.syncedLyrics),
    duration: Number(result.duration) || null,
  };
}

async function fetchPlainLyrics(artist, title) {
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json();
  if (!data || !data.lyrics) return null;
  return data.lyrics.trim();
}

app.listen(PORT, () => {
  console.log(`Servidor escuchando en http://localhost:${PORT}`);
});
