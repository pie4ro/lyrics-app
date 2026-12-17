const tabs = document.querySelectorAll(".tab");
const panels = document.querySelectorAll("[data-mode-panel]");
const statusEl = document.getElementById("status");
const matchCard = document.getElementById("match-card");
const matchTitle = document.getElementById("match-title");
const matchChannel = document.getElementById("match-channel");
const editArtist = document.getElementById("edit-artist");
const editTitle = document.getElementById("edit-title");
const refetchBtn = document.getElementById("refetch-lyrics");

const playerEmpty = document.getElementById("player-empty");
const player = document.getElementById("player");
const playerTrigger = document.getElementById("player-trigger");

const lyricsSong = document.getElementById("lyrics-song");
const lyricsBody = document.getElementById("lyrics-body");
const lyricsCredit = document.getElementById("lyrics-credit");

// Letra pendiente: se obtiene únicamente cuando el usuario pulsa el video.
let pendingLyrics = null;
let currentVideoId = null;
let youtubePlayer = null;
let youtubeApiReady = false;
let syncTimer = null;
let syncStarted = false;
let fallbackSyncStart = null;
let syncedWordNodes = [];
let syncedLines = [];
let lyricsIsSynced = false;
let lastAutoScrolledLine = -1;
let playerIsPlaying = false;
let playerIsPaused = false;
let lastPlayerTime = 0;
let lyricsDuration = null;

// Monotonically increasing id used to discard stale, out-of-order responses.
// Every user-initiated search (link, manual, or "volver a buscar letra")
// bumps this counter; any in-flight request that resolves after a newer
// one has started is ignored instead of overwriting the UI.
let requestSeq = 0;
let preloadedLyricsKey = null;
let preloadedLyricsPromise = null;

function lyricsKey(artist, title, altTitle) {
  return `${artist.trim().toLowerCase()}|${title.trim().toLowerCase()}|${(altTitle || "").trim().toLowerCase()}`;
}

async function getReadyVideoDuration() {
  for (let attempt = 0; attempt < 12; attempt++) {
    if (youtubePlayer && typeof youtubePlayer.getDuration === "function") {
      const duration = Math.round(Number(youtubePlayer.getDuration()) || 0);
      if (duration > 0) return duration;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return 0;
}

async function requestLyricsData(artist, title, altTitle) {
  const videoDuration = await getReadyVideoDuration();
  let url = `/api/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&duration=${videoDuration}`;
  if (altTitle) url += `&altTitle=${encodeURIComponent(altTitle)}`;
  return fetchJsonWithRetry(url, 3);
}

function preloadLyrics(song) {
  if (!song?.artist || !song?.title) return;
  preloadedLyricsKey = lyricsKey(song.artist, song.title, song.altTitle);
  preloadedLyricsPromise = requestLyricsData(song.artist, song.title, song.altTitle);
}

// --- Tabs ---------------------------------------------------------------

tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    tabs.forEach((t) => {
      t.classList.remove("is-active");
      t.setAttribute("aria-selected", "false");
    });
    tab.classList.add("is-active");
    tab.setAttribute("aria-selected", "true");

    const mode = tab.dataset.mode;
    panels.forEach((p) => p.classList.toggle("is-hidden", p.dataset.modePanel !== mode));
  });
});

// --- Helpers --------------------------------------------------------------

function setStatus(message, isError = false) {
  statusEl.textContent = message || "";
  statusEl.classList.toggle("is-error", isError);
}

function resetLyricsPanel() {
  stopWordSync();
  fallbackSyncStart = null;
  lastPlayerTime = 0;
  playerIsPlaying = false;
  playerIsPaused = false;
  preloadedLyricsKey = null;
  preloadedLyricsPromise = null;
  lastAutoScrolledLine = -1;
  lyricsDuration = null;
  syncedWordNodes = [];
  lyricsSong.textContent = "";
  lyricsBody.textContent = "Pulsa el video para reproducirlo y mostrar la letra.";
  lyricsCredit.textContent = "";
}

function loadVideo(videoId) {
  currentVideoId = videoId;

  if (youtubePlayer && typeof youtubePlayer.loadVideoById === "function") {
    youtubePlayer.loadVideoById(videoId);
  } else {
    player.src = `https://www.youtube.com/embed/${videoId}?enablejsapi=1&autoplay=0`;
  }

  player.classList.remove("is-hidden");
  playerEmpty.classList.add("is-hidden");
  playerTrigger.classList.remove("is-hidden");
  syncStarted = false;
  stopWordSync();
  setupYoutubePlayer();
}

function showMatch({ rawTitle, channel, guessedArtist, guessedTitle }) {
  setStatus("");
  matchTitle.textContent = rawTitle;
  matchChannel.textContent = channel ? `Canal: ${channel}` : "";
  editArtist.value = guessedArtist || "";
  editTitle.value = guessedTitle || "";
  matchCard.classList.remove("is-hidden");
}

// requestId ties this fetch to the search that triggered it. If a newer
// search has started by the time this resolves, we drop the result.
async function getLyrics(artist, title, altTitle, requestId) {
  lyricsSong.textContent = `${artist} — ${title}`;
  lyricsBody.textContent = preloadedLyricsKey === lyricsKey(artist, title, altTitle)
    ? "Preparando la letra..."
    : "Buscando letra...";
  lyricsCredit.textContent = "";

  try {
    const key = lyricsKey(artist, title, altTitle);
    const responsePromise = preloadedLyricsKey === key && preloadedLyricsPromise
      ? preloadedLyricsPromise
      : requestLyricsData(artist, title, altTitle);
    const { res, data } = await responsePromise;

    if (requestId !== requestSeq) return; // a newer search superseded this one

    if (!res.ok) {
      lyricsBody.textContent = data.error || "No se encontró la letra.";
      if (data.searchUrl) {
        const link = document.createElement("a");
        link.href = data.searchUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Buscarla en Genius →";
        lyricsBody.appendChild(document.createElement("br"));
        lyricsBody.appendChild(document.createElement("br"));
        lyricsBody.appendChild(link);
      }
      return;
    }

    lyricsDuration = Number(data.duration) || null;
    renderSyncedLyrics(data.lyrics, data.synced);
    lyricsCredit.textContent = `Letra obtenida de ${data.source}. Ajusta artista/título arriba si no coincide.`;
  } catch (err) {
    if (requestId !== requestSeq) return;
    lyricsBody.textContent = "Ocurrió un error al buscar la letra.";
  }
}

async function handleResult(data, requestId) {
  if (requestId !== requestSeq) return; // a newer search superseded this one
  setStatus("");
  loadVideo(data.videoId);
  showMatch(data);
  pendingLyrics = {
    artist: data.guessedArtist,
    title: data.guessedTitle,
    altTitle: data.altTitle,
  };
  resetLyricsPanel();
  preloadLyrics(pendingLyrics);
}

// Al pulsar el video se inicia la reproducción y se carga la letra pendiente.
playerTrigger.addEventListener("click", () => {
  if (!currentVideoId) return;

  playerTrigger.classList.add("is-hidden");
  syncStarted = true;
  fallbackSyncStart = Date.now();
  lastPlayerTime = 0;
  playerIsPaused = false;

  if (youtubePlayer && typeof youtubePlayer.playVideo === "function") {
    youtubePlayer.playVideo();
  } else {
    player.src = `https://www.youtube.com/embed/${currentVideoId}?enablejsapi=1&autoplay=1`;
  }

  if (pendingLyrics) {
    const requestId = ++requestSeq;
    getLyrics(pendingLyrics.artist, pendingLyrics.title, pendingLyrics.altTitle, requestId);
  }
});

// --- Form: link -------------------------------------------------------

document.getElementById("link-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = document.getElementById("link-input").value.trim();
  const requestId = ++requestSeq;
  pendingLyrics = null;
  setStatus("Resolviendo enlace...");
  matchCard.classList.add("is-hidden");

  try {
    const { res, data } = await fetchJsonWithRetry(`/api/resolve-link?url=${encodeURIComponent(url)}`, 3);

    if (requestId !== requestSeq) return; // superseded by a newer search

    if (!res.ok) {
      setStatus(data.error || "No se pudo procesar el enlace", true);
      return;
    }

    setStatus("");
    await handleResult(data, requestId);
  } catch (err) {
    if (requestId !== requestSeq) return;
    if (!matchCard.classList.contains("is-hidden")) {
      setStatus("");
      return;
    }
    setStatus("No se pudo resolver. Reintenta el enlace.", true);
  }
});

// --- Form: manual search -----------------------------------------------

document.getElementById("manual-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = document.getElementById("manual-input").value.trim();
  const requestId = ++requestSeq;
  pendingLyrics = null;
  setStatus("Buscando video...");
  matchCard.classList.add("is-hidden");

  try {
    const { res, data } = await fetchJsonWithRetry(`/api/search?q=${encodeURIComponent(q)}`, 3);

    if (requestId !== requestSeq) return; // superseded by a newer search

    if (!res.ok) {
      setStatus(data.error || "No se encontraron resultados", true);
      return;
    }

    setStatus("");
    await handleResult(data, requestId);
  } catch (err) {
    if (requestId !== requestSeq) return;
    if (!matchCard.classList.contains("is-hidden")) {
      setStatus("");
      return;
    }
    setStatus("No se pudo completar la búsqueda. Reintenta.", true);
  }
});

// --- Manual correction of artist/title ----------------------------------

refetchBtn.addEventListener("click", () => {
  const artist = editArtist.value.trim();
  const title = editTitle.value.trim();
  if (!artist || !title) return;

  pendingLyrics = { artist, title, altTitle: null };
  ++requestSeq;
  resetLyricsPanel();
  preloadLyrics(pendingLyrics);
  playerTrigger.classList.remove("is-hidden");
});

function setupYoutubePlayer() {
  if (!youtubeApiReady || !window.YT || youtubePlayer || !currentVideoId) return;

  youtubePlayer = new YT.Player("player", {
    playerVars: { autoplay: 0 },
    events: {
      onReady: (event) => {
        window.prompterDebugPlayer = event.target;
      },
      onStateChange: (event) => {
        const state = event.data;
        playerIsPlaying = state === YT.PlayerState.PLAYING;
        playerIsPaused = state !== YT.PlayerState.PLAYING;

        if (typeof event.target.getCurrentTime === "function") {
          const currentTime = Number(event.target.getCurrentTime()) || 0;
          if (currentTime > 0) lastPlayerTime = currentTime;
        }

        if (playerIsPlaying) {
          fallbackSyncStart = Date.now();
        }
      },
    },
  });
}

window.onYouTubeIframeAPIReady = () => {
  youtubeApiReady = true;
  setupYoutubePlayer();
};

function stopWordSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

function startWordSync() {
  stopWordSync();
  if (!lyricsIsSynced && !syncedWordNodes.length) return;
  if (lyricsIsSynced && !syncedLines.length) return;

  fallbackSyncStart ??= Date.now();

  const getCurrentTime = () => {
    if (youtubePlayer && typeof youtubePlayer.getCurrentTime === "function") {
      const playerTime = Number(youtubePlayer.getCurrentTime()) || 0;
      if (playerTime > 0) {
        lastPlayerTime = playerTime;
        return playerTime;
      }
    }

    if (playerIsPlaying && !playerIsPaused) {
      return lastPlayerTime + (Date.now() - fallbackSyncStart) / 1000;
    }

    return lastPlayerTime;
  };

  const refreshLyrics = () => {
    const currentTime = getCurrentTime();

    if (lyricsIsSynced) {
      let activeIndex = -1;

      syncedLines.forEach((line, index) => {
        const nextTime = syncedLines[index + 1]?.time ?? (line.time + 6);
        if (currentTime >= line.time && currentTime < nextTime) {
          activeIndex = index;
        }
      });

      syncedLines.forEach((line, index) => {
        const nextTime = syncedLines[index + 1]?.time ?? (line.time + 6);
        const isPast = currentTime >= nextTime;
        const isActive = index === activeIndex;
        const tailGrace = Math.min(2, 1.1 + line.words.length * 0.04);
        const isPhraseHeld = !isActive && index === activeIndex - 1 && currentTime < nextTime + tailGrace;

        line.element.classList.toggle("is-past", isPast && !isPhraseHeld);
        line.element.classList.toggle("is-active-line", isActive);
        line.element.classList.toggle("is-phrase-held", isPhraseHeld);

        line.words.forEach((wordNode) => {
          wordNode.classList.remove("is-current");
          wordNode.classList.remove("is-sustained");
          if (isPast && !isPhraseHeld) {
            wordNode.classList.remove("is-visible-unplayed");
            wordNode.classList.add("is-revealed");
          } else if (!isActive && !isPhraseHeld) {
            wordNode.classList.remove("is-revealed");
            wordNode.classList.add("is-visible-unplayed");
          } else {
            wordNode.classList.remove("is-visible-unplayed");
            wordNode.classList.add("is-revealed");
          }
        });
      });

      if (activeIndex >= 0) {
        const line = syncedLines[activeIndex];
        line.words.forEach((wordNode) => {
          wordNode.classList.remove("is-current", "is-sustained");
          wordNode.classList.add("is-revealed");
        });

        if (activeIndex !== lastAutoScrolledLine) {
          lastAutoScrolledLine = activeIndex;
          const bodyRect = lyricsBody.getBoundingClientRect();
          const lineRect = line.element.getBoundingClientRect();
          const targetTop = lyricsBody.scrollTop + lineRect.top - bodyRect.top - lyricsBody.clientHeight * 0.35;
          const maxTop = lyricsBody.scrollHeight - lyricsBody.clientHeight;
          const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

          lyricsBody.scrollTo({
            top: Math.max(0, Math.min(maxTop, targetTop)),
            behavior: prefersReducedMotion ? "auto" : "smooth",
          });
        }
      }
    } else {
      const currentLine = syncedWordNodes.find((node) => {
        const lineTime = Number(node.dataset.lineTime);
        return currentTime >= lineTime && currentTime < lineTime + 5;
      });

      syncedWordNodes.forEach((node) => {
        const lineTime = Number(node.dataset.lineTime);
        const isPast = currentTime >= lineTime + 5;
        const isActive = currentTime >= lineTime && currentTime < lineTime + 5;

        node.classList.toggle("is-past", isPast);
        node.classList.toggle("is-active", isActive);
      });

      if (currentLine) {
        const lineTime = Number(currentLine.dataset.lineTime);
        const lineDuration = Math.max(0.8, currentTime - lineTime);
        const progress = Math.min(1, (currentTime - lineTime) / lineDuration);

        const revealedCount = Math.floor(progress * currentLine.childElementCount);

        currentLine.childNodes.forEach((wordNode, index) => {
          if (index < revealedCount) wordNode.classList.add("is-revealed");
        });
      }
    }
  };

  syncTimer = setInterval(refreshLyrics, 1000 / 30);
}

function countSyllables(text) {
  const cleaned = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^aeiouyáéíóúüñ]/g, "");

  const groups = cleaned.match(/[aeiouyáéíóú]+/g);
  return Math.max(1, groups ? groups.length : 1);
}

function isVocalization(text) {
  const cleaned = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .replace(/-+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return false;
  const tokens = cleaned.split(/\s+/);

  if (tokens.length > 4) return false;

  return tokens.every((token) =>
    /^(?:oh+|ooh+|ah+|aah+|yeah?|yeh|eh+|hey|ha+|hm+|hmm+|mm+|mmm+|uh+|huh+|um+|wow|hoo+|woo+|na+|la+|da+|ba+|ay+|ou+|ey+|yo+|lo+|wo+)$/.test(token)
  );
}

function isSustainedWord(wordNode) {
  const text = wordNode.textContent.trim().toLowerCase();
  if (!text) return false;

  const repeatedVowel = /(a{3,}|e{3,}|i{3,}|o{3,}|u{3,}|y{3,})/i.test(text);
  const elongatedSuffix = /(?:ooo+|eee+|aaa+|iii+|uuu+|yyy+)$/i.test(text);
  const sungInterjection = isVocalization(text);

  return repeatedVowel || elongatedSuffix || sungInterjection;
}

function getWordTimingWeight(nodeOrText) {
  const text = typeof nodeOrText === "string" ? nodeOrText : nodeOrText.textContent;
  if (isVocalization(text)) return 0.28;

  const syllables = countSyllables(text);
  if (syllables <= 1) return 0.72;
  if (syllables === 2) return 1;
  if (syllables === 3) return 1.28;
  return 1.55;
}

function getWeightedRevealedCount(wordNodes, progress) {
  const weights = wordNodes.map((node) =>
    node.classList.contains("is-vocalization") ? 0 : getWordTimingWeight(node)
  );
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const targetWeight = Math.max(0, Math.min(1, progress)) * totalWeight;

  let accumulatedWeight = 0;
  for (let index = 0; index < weights.length; index++) {
    if (weights[index] === 0) continue;
    accumulatedWeight += weights[index];
    if (accumulatedWeight >= targetWeight) return index + 1;
  }

  return wordNodes.length;
}

function getNaturalRevealedCount(wordNodes, progress) {
  const normalNodes = wordNodes.filter((node) => !node.classList.contains("is-vocalization"));
  if (!normalNodes.length) return wordNodes.length;

  const lastNode = normalNodes[normalNodes.length - 1];
  const lastText = lastNode.textContent.trim();
  const elongated = lastText.length >= 8 || /([aeiouáéíóú])\1/i.test(lastText);

  if (elongated && progress >= 0.58) {
    const lastIndex = wordNodes.indexOf(lastNode);
    const beforeLast = normalNodes.length > 1
      ? normalNodes[normalNodes.length - 2]
      : null;

    if (beforeLast) {
      const beforeLastIndex = wordNodes.indexOf(beforeLast);
      if (progress < 0.82) return beforeLastIndex + 1;
    }

    return lastIndex;
  }

  return getWeightedRevealedCount(wordNodes, progress);
}

// --- Lyrics rendering ---------------------------------------------------

function parseLrc(text) {
  const lines = [];

  text.split(/\r?\n/).forEach((rawLine) => {
    const match = rawLine.match(/^\[(\d{1,3}):(\d{2})(?:[.:](\d{2,3}))?\]\s*(.*)$/);
    if (!match) return;

    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const fraction = match[3]
      ? Number(match[3]) / (match[3].length === 2 ? 100 : 1000)
      : 0;

    const lyric = match[4].trim();
    if (lyric) {
      lines.push({
        time: minutes * 60 + seconds + fraction,
        text: lyric,
      });
    }
  });

  return lines.sort((a, b) => a.time - b.time);
}

function createWordNode(text) {
  const word = document.createElement("span");
  word.className = "synced-word";
  word.textContent = text;

  if (isVocalization(text)) {
    word.classList.add("is-vocalization");
  }

  return word;
}

function renderSyncedLyrics(text, synced) {
  stopWordSync();
  lyricsBody.textContent = "";
  syncedLines = [];
  syncedWordNodes = [];
  lyricsIsSynced = Boolean(synced);

  if (lyricsIsSynced) {
    const parsedLines = parseLrc(text);

    parsedLines.forEach((line) => {
      const row = document.createElement("div");
      row.className = "synced-line";
      const words = [];

      line.text.split(/(\s+)/).forEach((part) => {
        if (!part) return;
        if (/^\s+$/.test(part)) {
          row.appendChild(document.createTextNode(part));
          return;
        }

        const word = createWordNode(part);
        row.appendChild(word);
        words.push(word);
        syncedWordNodes.push(word);
      });

      lyricsBody.appendChild(row);
      syncedLines.push({ time: line.time, element: row, words });
    });
  } else {
    text.split(/(\s+)/).forEach((part) => {
      if (!part) return;
      if (/^\s+$/.test(part)) {
        lyricsBody.appendChild(document.createTextNode(part));
        return;
      }

      const word = createWordNode(part);
      lyricsBody.appendChild(word);
      syncedWordNodes.push(word);
    });
  }

  if (syncStarted) startWordSync();
}

async function fetchJsonWithRetry(url, attempts = 3) {
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      const data = await res.json();
      return { res, data };
    } catch (error) {
      clearTimeout(timeoutId);
      lastError = error;

      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 350 * attempt));
      }
    }
  }

  throw lastError;
}
