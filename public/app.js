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

const lyricsSong = document.getElementById("lyrics-song");
const lyricsBody = document.getElementById("lyrics-body");
const lyricsCredit = document.getElementById("lyrics-credit");

// Monotonically increasing id used to discard stale, out-of-order responses.
// Every user-initiated search (link, manual, or "volver a buscar letra")
// bumps this counter; any in-flight request that resolves after a newer
// one has started is ignored instead of overwriting the UI.
let requestSeq = 0;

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

function loadVideo(videoId) {
  player.src = `https://www.youtube.com/embed/${videoId}?autoplay=0`;
  player.classList.remove("is-hidden");
  playerEmpty.classList.add("is-hidden");
}

function showMatch({ rawTitle, channel, guessedArtist, guessedTitle }) {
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
  lyricsBody.textContent = "Buscando letra...";
  lyricsCredit.textContent = "";

  try {
    let url = `/api/lyrics?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`;
    if (altTitle) url += `&altTitle=${encodeURIComponent(altTitle)}`;

    const res = await fetch(url);
    const data = await res.json();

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

    lyricsBody.textContent = data.lyrics;
    lyricsCredit.textContent = `Letra obtenida de ${data.source}. Ajusta artista/título arriba si no coincide.`;
  } catch (err) {
    if (requestId !== requestSeq) return;
    lyricsBody.textContent = "Ocurrió un error al buscar la letra.";
  }
}

async function handleResult(data, requestId) {
  if (requestId !== requestSeq) return; // a newer search superseded this one
  loadVideo(data.videoId);
  showMatch(data);
  await getLyrics(data.guessedArtist, data.guessedTitle, data.altTitle, requestId);
}

// --- Form: link -------------------------------------------------------

document.getElementById("link-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = document.getElementById("link-input").value.trim();
  const requestId = ++requestSeq;
  setStatus("Resolviendo enlace...");
  matchCard.classList.add("is-hidden");

  try {
    const res = await fetch(`/api/resolve-link?url=${encodeURIComponent(url)}`);
    const data = await res.json();

    if (requestId !== requestSeq) return; // superseded by a newer search

    if (!res.ok) {
      setStatus(data.error || "No se pudo procesar el enlace", true);
      return;
    }

    setStatus("");
    await handleResult(data, requestId);
  } catch (err) {
    if (requestId !== requestSeq) return;
    setStatus("Error de conexión con el servidor", true);
  }
});

// --- Form: manual search -----------------------------------------------

document.getElementById("manual-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = document.getElementById("manual-input").value.trim();
  const requestId = ++requestSeq;
  setStatus("Buscando video...");
  matchCard.classList.add("is-hidden");

  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();

    if (requestId !== requestSeq) return; // superseded by a newer search

    if (!res.ok) {
      setStatus(data.error || "No se encontraron resultados", true);
      return;
    }

    setStatus("");
    await handleResult(data, requestId);
  } catch (err) {
    if (requestId !== requestSeq) return;
    setStatus("Error de conexión con el servidor", true);
  }
});

// --- Manual correction of artist/title ----------------------------------

refetchBtn.addEventListener("click", () => {
  const artist = editArtist.value.trim();
  const title = editTitle.value.trim();
  if (!artist || !title) return;
  const requestId = ++requestSeq;
  getLyrics(artist, title, null, requestId);
});
