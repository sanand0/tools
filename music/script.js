// @ts-check
import { bootstrapAlert } from "https://cdn.jsdelivr.net/npm/bootstrap-alert@1";
import {
  AUDIO_PATTERN,
  LIBRARY_COLUMNS,
  joinCatalog,
  searchTracks,
  sortTracks,
  resolveM3U,
  shuffled,
  localTimestamp,
  similarity,
  pickSimilarTracks,
  findIntros,
  introLabel,
} from "./library.js";

import { tsvParse, objectsToTsv } from "../common/csv.js";

const $ = (id) => document.getElementById(id);
const audio = $("audio");
// Shortcut reference shared by Help and button tooltips.
const GLOBAL_SHORTCUTS = [
  { keys: "Ctrl+Super+Space", description: "Global play/pause" },
  { keys: "Ctrl+Super+PageUp", description: "Previous track" },
  { keys: "Ctrl+Super+PageDown", description: "Next track; add similar songs when the Queue ends" },
  { keys: "Ctrl+Super+Left", description: "Seek backward 5 seconds" },
  { keys: "Ctrl+Super+Right", description: "Seek forward 5 seconds" },
  { keys: "Ctrl+Super+M", description: "Open and focus Music in the Main Edge window" },
];
const KEYBOARD_SHORTCUTS = [
  {
    keys: "/",
    description: "Focus search and select its text",
    action: "focus-search",
  },
  {
    keys: "P",
    description: "Focus and open the playlist selector",
    action: "focus-playlists",
  },
  { keys: "?", description: "Open Help", action: "help" },
  {
    keys: "Enter (in search)",
    description: "Focus the first search result",
    action: "focus-results",
  },
  {
    keys: "↑ / ↓",
    description: "Select a visible library song",
    action: "select",
  },
  {
    keys: "Enter",
    description: "Play the selected library song now",
    action: "play-track",
  },
  {
    keys: "Ctrl+Enter",
    description: "Queue the selected library song",
    action: "queue-track",
  },
  {
    keys: "Shift+Enter",
    description: "Play the selected library song next",
    action: "play-next",
  },
  {
    keys: "Space",
    description: "Play / pause (outside inputs and buttons)",
    action: "toggle",
  },
  { keys: "Alt+←", description: "Seek backward 5 seconds", action: "backward" },
  { keys: "Alt+→", description: "Seek forward 5 seconds", action: "forward" },
  { keys: "Alt+↑", description: "Previous track", action: "previous" },
  { keys: "Alt+↓", description: "Next track", action: "next" },
  { keys: "+ / =", description: "Increase volume by 5%", action: "volume-up" },
  { keys: "−", description: "Decrease volume by 5%", action: "volume-down" },
  {
    keys: "M",
    description: "Mute / unmute without changing volume",
    action: "mute",
  },
  { keys: "R", description: "Cycle repeat off → all → one", action: "repeat" },
  { keys: "N", description: "Toggle Intro mode: play each song's chosen intro first", action: "intro" },
  {
    keys: "I",
    description: "Show info for the selected library song",
    action: "show-info",
  },
  {
    keys: "Shift+F10 / Menu key",
    description: "Open the library or queue context menu",
    action: "context",
  },
  { keys: "↑ / ↓; Home / End", description: "Navigate an open context menu" },
  {
    keys: "Enter / Space",
    description: "Activate the focused button or menu item",
  },
  {
    keys: "Tab / Shift+Tab",
    description: "Move focus; leave an open context menu",
  },
  {
    keys: "Escape",
    description:
      "Close a menu or dialog; otherwise clear search and focus the library",
    action: "clear-search",
  },
];
const shortcutFor = (action) =>
  KEYBOARD_SHORTCUTS.find((shortcut) => shortcut.action === action)?.keys;
const speeds = [
  0.25, 0.33, 0.5, 0.75, 1, 1.25, 1.33, 1.5, 1.75, 2, 2.5, 3, 4, 5, 10,
];
const pageSize = () => matchMedia("(max-width: 600px)").matches ? 60 : 200;
let prefs = {};
try {
  prefs = JSON.parse(localStorage.getItem("music-preferences") || "{}");
} catch {
  /* Storage is optional. */
}
const state = {
  folder: null,
  tracks: [],
  playlists: [],
  queue: [],
  current: null,
  history: [],
  past: [],
  queueCurrent: null,
  muted: !!prefs.muted,
  selected: null,
  query: new URLSearchParams(location.hash.slice(1)).get("q") || "",
  playlist: "",
  sort: null,
  direction: "asc",
  repeat: ["off", "all", "one"].includes(prefs.repeat) ? prefs.repeat : "off",
  intro: !!prefs.intro,
  speed: speeds.includes(prefs.speed) ? prefs.speed : 1,
  volume: Number.isFinite(prefs.volume)
    ? Math.min(1, Math.max(0, prefs.volume))
    : 1,
  tab: "queue",
  limit: pageSize(),
};
const APP_VERSION = document.querySelector('meta[name="music-app-version"]')?.content || "dev";
const SESSION_STARTED_AT = performance.now();
// Reset after a folder permission prompt, so load time excludes waiting for a tap.
let loadStartedAt = SESSION_STARTED_AT;
const SESSION_WARM = (() => {
  try {
    const key = "music-session-seen";
    const warm = sessionStorage.getItem(key) === "1";
    sessionStorage.setItem(key, "1");
    return warm;
  } catch { return false; }
})();
let deviceName = (() => {
  try {
    const saved = localStorage.getItem("music-device-name");
    if (saved) return saved;
  } catch { /* Optional storage. */ }
  return /Android/i.test(navigator.userAgent) ? "phone" : "laptop";
})();
let eventRows = [], pendingEvents = new Map(), lastEventSave = { ms: null, events: null }, sessionEventLogged = false, lastSearchEvent = null, pendingSearch = null, searchTimer = 0, lastSearchResultIds = new Set(), reconnectNeeded = false, pauseCause = null, seekCause = null, visibleCacheSource = null, visibleCacheQuery = null, visibleCache = [];
let objectURL,
  playbackToken = 0,
  activeStart = null,
  logWrites = Promise.resolve(),
  eventWrites = Promise.resolve(),
  queueWrites = Promise.resolve(),
  queueDirty = false,
  commands = Promise.resolve(),
  pendingPlaylist,
  prefetched = null;
// Android serializes storage-provider reads, so a background scan's reads can
// delay a starting song by seconds. It pauses while a track loads (up to 5 s).
let trackLoadingSince = 0;
const settleTrackLoad = () => (trackLoadingSince = 0);
async function trackLoaded() {
  while (trackLoadingSince && Date.now() - trackLoadingSince < 5000)
    await new Promise((resolve) => setTimeout(resolve, 100));
}
let queueDrag,
  contextCommands = [],
  contextOrigin;
const publicTrack = (track) =>
  track &&
  Object.fromEntries(
    Object.entries(track).filter(
      ([key]) => !["handle", "search", "words"].includes(key),
    ),
  );
const queueIndex = () => state.queue.indexOf(state.queueCurrent);
// Intros (e.g. "Intro/Film.Song.Intro 2.mp3") belong to songs, not the library list.
let introsBySong = new Map(), introIds = new Set();
function indexIntros(tracks) {
  introsBySong = findIntros(tracks);
  introIds = new Set([...introsBySong.values()].flat().map((track) => track.id));
  for (const track of tracks) track.intros = introsBySong.get(track.id)?.length || "";
}
// Every queued song with intros has one chosen: the given path if still an intro, else a random one.
// Intro mode alone decides whether it plays, so intros found by a later scan apply to queued songs too.
const chooseIntro = (track, path) => {
  const intros = introsBySong.get(track.id) ?? [];
  return intros.find((intro) => intro.path === path) ?? intros[Math.floor(Math.random() * intros.length)] ?? null;
};
const queueEntry = (track, trigger = null) => ({ track, played: false, trigger, intro: chooseIntro(track) });
// Paths survive rescans; object identity does not.
const playingIntro = () =>
  !!state.queueCurrent && !!state.current && state.current.path !== state.queueCurrent.track.path;
const shownTrack = () => (playingIntro() ? state.queueCurrent.track : state.current);
const shownTitle = () => `${playingIntro() ? "Intro · " : ""}${shownTrack()?.title || ""}`;
// Starting a queue entry plays its chosen intro first in Intro mode.
const startEntry = (entry, options = {}) =>
  startTrack(state.intro && entry.intro ? entry.intro : entry.track, { ...options, entry });
// After a rescan, keep a playing intro current so its song still follows.
function syncCurrent(byPath) {
  for (const entry of state.queue)
    entry.intro = chooseIntro(entry.track, entry.intro?.path);
  if (state.queueCurrent)
    state.current = playingIntro()
      ? byPath.get(state.current.path) ?? state.current
      : state.queueCurrent.track;
}
const queueStatus = (entry) =>
  entry === state.queueCurrent ? "current" : entry.played ? "played" : "next";
const volumeToAudio = (value) => value ** 1.2;
// Session-only resume points: update on meaningful events, expire lazily at starts.
const resumePositions = new Map();
const RESUME_KEY = "music-resume";
function clearResume() {
  try { localStorage.removeItem(RESUME_KEY); } catch { /* Optional storage. */ }
}
function persistResume() {
  if (!state.folder || !state.current || !activeStart?.logged) return;
  try {
    const position = resumePositions.get(state.current.id)?.position || 0;
    if (position) {
      const value = JSON.stringify({
        folder: state.folder.name, path: state.current.path, position,
      });
      if (localStorage.getItem(RESUME_KEY) !== value)
        localStorage.setItem(RESUME_KEY, value);
    } else clearResume();
  } catch { /* Optional storage. */ }
}
function restoreResume() {
  if (!state.current || activeStart) return;
  try {
    const point = JSON.parse(localStorage.getItem(RESUME_KEY) || "null");
    if (point?.folder === state.folder.name && point.path === state.current.path &&
        Number.isFinite(point.position) && point.position > 0)
      resumePositions.set(state.current.id, { position: point.position, updated: Date.now() });
  } catch { /* Optional storage. */ }
}
function rememberPosition() {
  if (!state.current || !activeStart?.logged || playingIntro()) return;
  const position = audio.currentTime;
  const duration = Number.isFinite(audio.duration)
    ? audio.duration
    : Number(state.current.duration);
  if (
    activeStart.completed ||
    !position ||
    (duration > 0 && position >= duration - 15)
  )
    resumePositions.delete(state.current.id);
  else if (resumePositions.get(state.current.id)?.position !== position)
    resumePositions.set(state.current.id, { position, updated: Date.now() });
  persistResume();
}
const getState = () => ({
  current: state.current?.id ?? null,
  queue: state.queue.map(({ track }) => track.id),
  queueIndex: queueIndex(),
  muted: state.muted,
  selected: state.selected,
  playing: !audio.paused && !!state.current,
  repeat: state.repeat,
  speed: state.speed,
  volume: state.volume,
  position: audio.currentTime || 0,
  folder: state.folder?.name ?? null,
  filter: state.query,
  playlist: state.playlist,
  intro: state.intro,
  playingIntro: playingIntro(),
});
function notify() {
  window.dispatchEvent(new CustomEvent("music-state", { detail: getState() }));
}
function savePreferences() {
  try {
    localStorage.setItem(
      "music-preferences",
      JSON.stringify({
        speed: state.speed,
        volume: state.volume,
        muted: state.muted,
        repeat: state.repeat,
        intro: state.intro,
        theme: document.documentElement.dataset.bsTheme,
      }),
    );
  } catch {
    /* Playback still works with storage disabled. */
  }
}
function report(message) {
  // Escape file-derived text before passing it to bootstrap-alert’s HTML body.
  const content = document.createElement("span");
  content.textContent = message;
  bootstrapAlert({
    body: content.innerHTML,
    color: "warning",
    replace: true,
    autohide: false,
  });
  const container = document.querySelector(".toast-container");
  if (container) {
    container
      .querySelectorAll(".btn-close")
      .forEach((button) =>
        button.setAttribute("aria-label", "Dismiss message"),
      );
    for (const toast of container.querySelectorAll(".toast")) {
      const close = toast.querySelector(".btn-close");
      const body = toast.querySelector(".toast-body");
      if (body) {
        body.replaceChildren(content.cloneNode(true));
        if (/\breconnect\b/i.test(message)) {
          const button = make(
            "button",
            "Reconnect",
            "btn btn-sm toast-reconnect",
          );
          button.type = "button";
          button.dataset.action = "reconnect";
          body.append(button);
        }
        if (close) body.append(close);
      }
      toast.querySelector(".toast-header")?.remove();
      toast.addEventListener(
        "hidden.bs.toast",
        () => {
          toast.remove();
          if (
            !container.children.length &&
            container.parentElement === $("alerts")
          )
            $("alerts").replaceChildren();
        },
        { once: true },
      );
    }
    $("alerts").replaceChildren(container);
  }
}
const make = (tag, text, className = "") =>
  Object.assign(document.createElement(tag), { textContent: text, className });
function actionButton(action, label, icon, track) {
  const button = make("button", "", "btn btn-sm");
  button.type = "button";
  button.dataset.action = action;
  if (track) button.dataset.track = track.id;
  button.title = `${label}${shortcutFor(action) ? ` (${shortcutFor(action)})` : ""}`;
  button.setAttribute("aria-label", label);
  const glyph = make("i", "", `bi bi-${icon}`);
  glyph.setAttribute("aria-hidden", "true");
  button.append(glyph);
  return button;
}
const hue = (track) =>
  [...(track.album || track.title || track.path)].reduce(
    (hash, char) => (hash * 31 + char.charCodeAt(0)) % 360,
    0,
  );
function artwork(track) {
  const art = make("div", "", "track-art");
  art.style.setProperty("--hue", hue(track));
  art.append(make("i", "", "bi bi-music-note"));
  art.setAttribute("aria-hidden", "true");
  return art;
}
function visibleTracks() {
  const source = state.playlist
    ? state.playlists.find((playlist) => playlist.path === state.playlist)
        ?.tracks || []
    : state.tracks;
  if (source === visibleCacheSource && state.query === visibleCacheQuery)
    return state.sort ? sortTracks(visibleCache, state.sort, state.direction) : visibleCache;
  const found = searchTracks(source, state.query).filter((track) => !introIds.has(track.id));
  visibleCacheSource = source;
  visibleCacheQuery = state.query;
  visibleCache = found;
  return state.sort ? sortTracks(found, state.sort, state.direction) : found;
}
const durationLabel = (value) =>
  Number(value) > 0
    ? `${Math.floor(Number(value) / 60)}:${String(Math.floor(Number(value) % 60)).padStart(2, "0")}`
    : "";
function renderLibrary() {
  const focused = document.activeElement;
  const restore =
    $("library-scroll").contains(focused) &&
    (focused?.dataset.action || focused?.dataset.id)
      ? { ...focused.dataset }
      : null;
  const visible = visibleTracks();
  const columns = LIBRARY_COLUMNS.filter(
    (column) =>
      column.key === "path" ||
      visible.some(
        (track) => track[column.key] !== "" && track[column.key] != null,
      ),
  );
  const header = make("tr", "");
  for (const column of columns) {
    const cell = make("th", "");
    cell.scope = "col";
    if (state.sort === column.key)
      cell.setAttribute(
        "aria-sort",
        state.direction === "asc" ? "ascending" : "descending",
      );
    const arrow = state.sort === column.key ? (state.direction === "asc" ? " ↑" : " ↓") : "";
    const button = make("button", column.key === "intros" ? arrow : `${column.label}${arrow}`);
    if (column.key === "intros") {
      const icon = make("i", "", "bi bi-mic-fill");
      icon.setAttribute("aria-hidden", "true");
      button.prepend(icon);
      button.setAttribute("aria-label", `Sort by intros${arrow ? (arrow === " ↑" ? ", ascending" : ", descending") : ""}`);
      button.title = "Intros: number of intros for each song. Click to sort.";
      cell.classList.add("intros-column");
    }
    button.dataset.action = "sort";
    button.dataset.value = column.key;
    cell.append(button);
    header.append(cell);
  }
  header.append(make("th", "Actions", "visually-labeled"));
  $("library-head").replaceChildren(header);
  const rows = visible.slice(0, state.limit).map((track) => {
    const row = make("tr", "");
    row.tabIndex = -1;
    row.dataset.id = track.id;
    row.classList.toggle("selected", track.id === state.selected);
    row.classList.toggle("current", track.id === shownTrack()?.id);
    row.setAttribute("aria-selected", String(track.id === state.selected));
    for (const column of columns) {
      const value =
        column.key === "duration"
          ? durationLabel(track.duration)
          : track[column.key] || "";
      const cell = make("td", column.key === "intros" ? "" : value);
      cell.dataset.column = column.key;
      cell.title = `${track[column.key] || ""} — Double-click to play now; right-click for actions or filter`;
      if (column.key === "intros" && value) {
        cell.append(make("span", value, "intro-pill"));
        cell.title = `${value} intro${value > 1 ? "s" : ""} — Double-click to play now`;
      }
      row.append(cell);
    }
    const actions = make("td", "", "row-actions");
    actions.append(
      actionButton(
        "play-track",
        `Play now: ${track.title}`,
        "play-fill",
        track,
      ),
      actionButton("queue-track", `Queue: ${track.title}`, "plus", track),
      actionButton("play-next", `Play next: ${track.title}`, "skip-end", track),
      actionButton("show-info", `Info: ${track.title}`, "info-circle", track),
    );
    row.append(actions);
    return row;
  });
  $("library-body").replaceChildren(...rows);
  $("count").textContent =
    `${visible.length.toLocaleString()}${state.query || state.playlist ? ` / ${(state.tracks.length - introIds.size).toLocaleString()}` : ""} tracks`;
  $("welcome").hidden = !!state.folder;
  $("library-scroll").hidden = !state.folder;
  $("empty").hidden = visible.length > 0;
  $("empty").textContent = state.tracks.length
    ? "No matching tracks. Try fewer search terms."
    : "No audio files found. Change folder or refresh after adding files.";
  $("more").hidden = visible.length <= state.limit;
  $("more").textContent =
    `Show more (${visible.length - state.limit} remaining)`;
  if (restore)
    [...$("library-scroll").querySelectorAll("[data-action], [data-id]")]
      .find(
        (button) =>
          button.dataset.action === restore.action &&
          button.dataset.track === restore.track &&
          button.dataset.value === restore.value &&
          button.dataset.id === restore.id,
      )
      ?.focus({ preventScroll: true });
}
function renderLists() {
  closeContextMenu(false);
  $("queue-count").textContent = state.queue.length;
  $("queue-empty").hidden = !!state.queue.length;
  $("history-empty").hidden = !!state.history.length;
  $("queue-panel").hidden = state.tab !== "queue";
  $("history-panel").hidden = state.tab !== "history";
  for (const tab of ["queue", "history"])
    $(`${tab}-tab`).setAttribute("aria-selected", String(state.tab === tab));
  for (const [id, entries] of [
    [
      "queue-list",
      state.queue.map((entry, index) => ({
        ...entry,
        index,
        current: entry === state.queueCurrent,
      })),
    ],
    [
      "history-list",
      state.history
        .slice(-100)
        .reverse()
        .map((entry) => ({
          track: getTrack(entry.id) || {
            id: entry.id,
            title: entry.filename,
            path: entry.filename,
          },
          timestamp: entry.timestamp,
        })),
    ],
  ]) {
    const rows = entries.map(({ track, index, timestamp, current, played }) => {
      const row = make("li", "", "queue-row");
      if (index != null) {
        row.classList.toggle("current", !!current);
        row.classList.toggle("played", !!played && !current);
        if (current) row.setAttribute("aria-current", "true");
      }
      const label = make("button", "", "track-label");
      label.dataset.action = index != null ? "play-queue" : "play-track";
      label.dataset.track = track.id;
      label.title =
        index != null
          ? `${track.path} — Play now: Enter; right-click for queue actions; drag to reorder`
          : timestamp || track.path;
      label.disabled = !getTrack(track.id);
      label.append(
        make("strong", track.title),
        make("span", [track.album, track.year].filter(Boolean).join(" · ")),
        make(
          "span",
          timestamp
            ? new Date(timestamp).toLocaleString()
            : `${current ? "Current · " : played ? "Played · " : ""}${track.artist || track.album || track.path}`,
        ),
      );
      row.append(artwork(track), label);
      const intros = index != null ? introsBySong.get(track.id) : null;
      if (intros?.length) {
        const entry = state.queue[index];
        // One chip per intro: tap the label to choose it, ▶ to play it.
        const list = make("div", "", "queue-intros");
        list.setAttribute("role", "group");
        list.setAttribute("aria-label", `Intros for ${track.title}`);
        const mic = make("i", "", "bi bi-mic-fill");
        mic.setAttribute("aria-hidden", "true");
        list.append(mic);
        for (const intro of intros) {
          const name = introLabel(intro);
          const short = name.replace(/^intro\s*/i, "") || name;
          const chosen = entry.intro?.path === intro.path;
          const playing = !!current && state.current?.path === intro.path;
          const chip = make("span", "", "intro-chip");
          chip.classList.toggle("chosen", chosen);
          chip.classList.toggle("playing", playing);
          const play = make("button", "", "intro-play");
          const icon = make("i", "", `bi bi-${playing ? "soundwave" : "play-fill"}`);
          icon.setAttribute("aria-hidden", "true");
          play.append(icon);
          play.dataset.action = "play-intro";
          play.dataset.index = index;
          play.dataset.track = intro.id;
          play.setAttribute("aria-label", `Play ${name}, then ${track.title}`);
          play.title = `${intro.path} — Play this intro, then the song`;
          const pick = make("button", short, "intro-pick");
          pick.dataset.action = "choose-intro";
          pick.dataset.index = index;
          pick.dataset.track = intro.id;
          pick.setAttribute("aria-pressed", String(chosen));
          pick.setAttribute("aria-label", `${name} before ${track.title}`);
          pick.title = `${chosen ? "Chosen" : "Choose"}: ${name} plays first in Intro mode`;
          chip.append(play, pick);
          list.append(chip);
        }
        const main = make("div", "", "queue-main");
        label.replaceWith(main);
        main.append(label, list);
      }
      if (index != null) {
        row.dataset.index = index;
        row.draggable = true;
        row.title = "Drag to reorder; right-click for queue actions";
        label.dataset.index = index;
        const remove = actionButton(
          "remove-queue",
          `Remove ${track.title} from queue`,
          "x",
        );
        remove.dataset.index = index;
        const menu = actionButton(
          "queue-menu",
          `Actions for ${track.title}`,
          "three-dots-vertical",
        );
        menu.setAttribute("aria-haspopup", "menu");
        row.append(menu, remove);
      }
      return row;
    });
    $(id).replaceChildren(...rows);
  }
}
function renderPlayer() {
  const shown = shownTrack();
  if (shown) {
    $("now-title").textContent = shownTitle();
    $("now-title").title = state.current.path;
    $("now-album").textContent = [shown.album, shown.year]
      .filter(Boolean)
      .join(" · ");
    $("now-album").title = $("now-album").textContent;
    $("now-detail").textContent =
      [
        shown.artist,
        shown.composer && `Composer: ${shown.composer}`,
      ]
        .filter(Boolean)
        .join(" · ") || shown.path;
    $("now-detail").title = $("now-detail").textContent;
    $("artwork").style.setProperty("--hue", hue(shown));
  } else {
    $("now-title").textContent = "Choose something good";
    $("now-album").textContent = "";
    $("now-album").title = "";
    $("now-detail").title = "";
    $("now-detail").textContent = "Your next favorite is in your library.";
  }
  $("toggle").setAttribute("aria-label", audio.paused ? "Play" : "Pause");
  $("toggle").firstElementChild.className =
    `bi bi-${audio.paused ? "play-fill" : "pause-fill"}`;
  $("repeat-label").textContent = state.repeat;
  $("repeat").classList.toggle("active", state.repeat !== "off");
  $("repeat").setAttribute("aria-label", `Repeat: ${state.repeat}`);
  $("repeat").title = `Repeat: ${state.repeat} (R)`;
  $("intro").classList.toggle("active", state.intro);
  $("intro").setAttribute("aria-pressed", String(state.intro));
  $("intro").title = `Intro mode: ${state.intro ? "on — songs start with their chosen intro" : "off — intros play only when clicked"} (N)`;
  $("speed").value = state.speed;
  $("volume").value = state.volume;
  $("volume-label").textContent = `${Math.round(state.volume * 100)}%`;
  $("mute").setAttribute("aria-pressed", String(state.muted));
  $("mute").setAttribute("aria-label", state.muted ? "Unmute" : "Mute");
  $("mute").title = `${state.muted ? "Unmute" : "Mute"} (M)`;
  $("mute").firstElementChild.className =
    `bi bi-volume-${state.muted || !state.volume ? "mute" : "up"}`;
}
function render() {
  renderLibrary();
  renderLists();
  renderPlayer();
  notify();
  mediaPosition();
}
function getTrack(id) {
  return (
    state.tracks.find((track) => track.id === id) ||
    (state.current?.id === id ? state.current : null) ||
    state.queue.find(({ track }) => track.id === id)?.track
  );
}

// Store the root handle and a replaceable library snapshot, never audio bytes.
async function savedFolder(value, key = "root") {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("music-folder", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("handle");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("handle", value ? "readwrite" : "readonly");
      const request = value
        ? tx.objectStore("handle").put(value, key)
        : tx.objectStore("handle").get(key);
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
async function connect(change = false) {
  if (!window.showDirectoryPicker)
    throw new Error(
      "This browser cannot open a writable folder. Use current Edge or Chrome on desktop over HTTPS (or localhost).",
    );
  let folder = state.folder;
  const previousFolder = folder;
  if (!change && folder) {
    reconnectNeeded = (await folder.queryPermission({ mode: "readwrite" })) !== "granted";
    const permission = await folder.requestPermission({ mode: "readwrite" });
    if (permission !== "granted")
      throw new Error(
        "Folder permission was not granted. Click Reconnect or choose another folder.",
      );
  } else
    folder = await window.showDirectoryPicker({
      id: "music-library",
      mode: "readwrite",
      startIn: "music",
    });
  if (state.folder && folder !== state.folder) {
    state.queue = [];
    stopCurrent();
    state.past = [];
    resumePositions.clear();
    clearResume();
    state.playlist = "";
    state.history = [];
  }
  if (change || folder !== previousFolder) clearResume();
  state.folder = folder;
  try {
    if (folder !== previousFolder) await savedFolder(folder);
  } catch {
    /* Session-only access is sufficient. */
  }
  loadStartedAt = performance.now();
  await refresh({ cached: !change && !pendingPlaylist });
  if (pendingPlaylist) {
    const pending = pendingPlaylist;
    pendingPlaylist = null;
    await playM3U(pending);
  }
}
// Android exposes folders through its storage provider, where every name lookup
// lists the whole directory: ~1.7 s per getFileHandle in a 1,400-file root, but
// ~0.1 s to open a handle already in hand. So keep the handles a scan returns
// (in memory and in the snapshot) and look names up only as a fallback.
const rootHandles = new WeakMap();
const ROOT_FILES = new Set(["queue.tsv", "music-history.tsv", "errors.tsv"]);
ROOT_FILES.add("music-events.jsonl");
// Persist each event independently, even before folder permission is granted.
// Retain the last 2,000 exported events for getEvents(); never evict unsent ones.
const EVENT_PREFIX = "music-event:";
const eventKey = (id) => EVENT_PREFIX + id;
function storedEvents() {
  const rows = new Map();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(EVENT_PREFIX)) {
        const row = JSON.parse(localStorage.getItem(key));
        if (row?.event?.id) rows.set(row.event.id, row);
      }
    }
  } catch (error) { console.warn("Cannot read Music event outbox", error); }
  return rows;
}
function rememberEventRows(rows) {
  eventRows = [...new Map([...eventRows, ...rows].map(event => [event.id, event])).values()]
    .sort((a, b) => a.time.localeCompare(b.time)).slice(-2000);
}
rememberEventRows([...storedEvents().values()].map(row => row.event));

function recordEvent(type, fields = {}) {
  const event = {
    id: crypto.randomUUID?.() || Date.now() + "-" + Math.random().toString(36).slice(2),
    time: new Date().toISOString(), device: deviceName, version: APP_VERSION,
    type, ...fields,
  };
  eventRows.push(event);
  if (eventRows.length > 2000) eventRows = eventRows.slice(-2000);
  pendingEvents.set(event.id, event);
  try {
    localStorage.setItem(eventKey(event.id), JSON.stringify({ event, exported: false }));
  } catch (error) {
    report("Event outbox not saved: " + error.message + ". Will retry while Music stays open.");
  }
  return event;
}

// Export immutable batches, not a growing file. A retry uses the same first ID;
// if the previous close succeeded, acknowledge the existing batch instead.
async function saveEvents(folder) {
  const stored = storedEvents();
  for (const [id, row] of stored) {
    if (row.exported) pendingEvents.delete(id);
    else pendingEvents.set(id, row.event);
  }
  // Recover memory-only events if storage becomes writable again.
  for (const [id, event] of pendingEvents) {
    if (!stored.has(id)) {
      try { localStorage.setItem(eventKey(id), JSON.stringify({ event, exported: false })); }
      catch { /* Keep the event in memory until it can be exported. */ }
    }
  }
  if (!folder || folder !== state.folder || !pendingEvents.size) return;
  const directory = await folder.getDirectoryHandle("music-events", { create: true });
  while (pendingEvents.size && folder === state.folder) {
    const started = performance.now();
    const batch = [...pendingEvents.values()].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id)).slice(0, 100);
    const name = batch[0].time.slice(0, 10) + "-" + batch[0].id + ".jsonl";
    const handle = await directory.getFileHandle(name, { create: true });
    const file = await handle.getFile();
    let exported = batch;
    if (file.size) {
      exported = (await file.text()).trim().split("\n").map(JSON.parse);
      if (exported[0]?.id !== batch[0].id || exported.some(event => !event.id))
        throw new Error("Invalid existing event batch: " + name);
    } else {
      // The metadata is part of this immutable export, not a new event.
      Object.assign(batch[0], { log_bytes_before: 0, prev_save_ms: lastEventSave.ms, prev_save_events: lastEventSave.events });
      const writer = await handle.createWritable();
      try {
        await writer.write(batch.map(event => JSON.stringify(event) + "\n").join(""));
        await writer.close();
      } catch (error) { await writer.abort?.(); throw error; }
    }
    for (const event of exported) {
      pendingEvents.delete(event.id);
      // If acknowledgement fails, the stored event is still safe and can be retried.
      try { localStorage.setItem(eventKey(event.id), JSON.stringify({ event, exported: true })); }
      catch (error) { console.warn("Music event acknowledgement failed", error); }
    }
    lastEventSave = { ms: Math.round(performance.now() - started), events: exported.length };
  }
  const recent = [...storedEvents().values()].filter(row => row.exported)
    .sort((a, b) => b.event.time.localeCompare(a.event.time));
  for (const { event } of recent.slice(2000)) localStorage.removeItem(eventKey(event.id));
}
function flushEvents() {
  const folder = state.folder;
  eventWrites = eventWrites.then(() => navigator.locks
    ? navigator.locks.request("music-event-export", () => saveEvents(folder))
    : saveEvents(folder))
    .catch(error => report("Event log not exported: " + error.message + ". Will retry."));
  return eventWrites;
}
setInterval(flushEvents, 60_000);
function flushSearchEvent() {
  if (!pendingSearch) return lastSearchEvent;
  clearTimeout(searchTimer);
  searchTimer = 0;
  const { query, result_count } = pendingSearch;
  pendingSearch = null;
  lastSearchEvent = recordEvent("search", { query, result_count, played_result: false });
  return lastSearchEvent;
}
async function withRootFile(folder, name, use, create = false) {
  const cache = rootHandles.get(folder) ?? new Map();
  rootHandles.set(folder, cache);
  const cached = cache.get(name);
  if (cached) {
    try {
      return await use(cached);
    } catch (error) {
      // A deleted or replaced file: forget the handle and look it up again.
      if (error.name !== "NotFoundError") throw error;
      cache.delete(name);
    }
  }
  const handle = await folder.getFileHandle(name, { create });
  cache.set(name, handle);
  return use(handle);
}
function rememberRootFiles(folder, files = {}) {
  const cache = rootHandles.get(folder) ?? new Map();
  rootHandles.set(folder, cache);
  for (const [name, handle] of Object.entries(files)) cache.set(name, handle);
}
const isNativeHandle = (handle) =>
  !!globalThis.FileSystemFileHandle && handle instanceof FileSystemFileHandle;
// Prefer a stored native handle; fall back to a path lookup if it is missing
// or stale. Handles load separately so they never delay showing the library.
function storedHandle(handles, folder, path) {
  return {
    async getFile() {
      const handle = (await handles())?.get?.(path);
      if (isNativeHandle(handle)) {
        try {
          return await handle.getFile();
        } catch (error) {
          if (["NotAllowedError", "SecurityError"].includes(error.name)) throw error;
        }
      }
      return pathHandle(folder, path).getFile();
    },
  };
}
function pathHandle(folder, path) {
  return {
    async getFile() {
      const parts = path.split("/");
      const name = parts.pop();
      let directory = folder;
      for (const part of parts) directory = await directory.getDirectoryHandle(part);
      return (await directory.getFileHandle(name)).getFile();
    },
  };
}
let scanGeneration = 0;
let snapshotWrite = Promise.resolve();
let snapshotMemory;
async function loadSnapshot(folder) {
  try {
    const snapshot = snapshotMemory ?? await savedFolder(undefined, "catalog");
    if (snapshot?.version !== 2 || !(await folder.isSameEntry(snapshot.folder))) return;
    rememberRootFiles(folder, snapshot.rootFiles);
    // Decoding ~1,500 handles takes the main thread for a while: never during
    // reconnect. Load on first use, or warm up once the page is idle.
    let stored = snapshot.handles;
    const handles = () => (stored ??= savedFolder(undefined, "handles").catch(() => null));
    if (!stored) setTimeout(handles, 3000);
    const tracks = snapshot.tracks.map((track) => ({
      ...track, handle: storedHandle(handles, folder, track.path),
    }));
    const byPath = new Map(tracks.map((track) => [track.path, track]));
    return {
      tracks,
      playlists: snapshot.playlists.map((playlist) => ({
        ...playlist,
        handle: pathHandle(folder, playlist.path),
        tracks: playlist.tracks.map((path) => byPath.get(path)),
      })),
      catalog: snapshot.catalog,
      stamps: snapshot.stamps,
      rootFiles: snapshot.rootFiles,
      skipped: [],
    };
  } catch {
    // Unsupported/evicted IndexedDB or a different folder: use a live scan.
  }
}
function cacheLibrary(folder, { tracks, playlists, catalog, stamps, rootFiles }) {
  const snapshot = {
    version: 2,
    folder,
    catalog,
    stamps,
    // Native handles are structured-cloneable; path wrappers are not.
    rootFiles: Object.fromEntries(
      Object.entries(rootFiles ?? {}).filter(([, handle]) => isNativeHandle(handle)),
    ),
    tracks: tracks.map(({ handle, ...track }) => track),
    playlists: playlists.map(({ handle, tracks, ...playlist }) => ({
      ...playlist, tracks: tracks.map((track) => track.path),
    })),
  };
  // Keyed by path in a separate record: decoding ~1,500 handles costs more than
  // the rest of the snapshot, and a stale or missing entry just falls back.
  const handles = new Map(
    tracks.flatMap(({ path, handle }) => (isNativeHandle(handle) ? [[path, handle]] : [])),
  );
  snapshotMemory = { ...snapshot, handles };
  snapshotWrite = snapshotWrite
    .then(() => savedFolder(snapshot, "catalog"))
    // Encoding the handles also blocks the main thread: do it after the UI settles.
    .then(() => handles.size && new Promise((resolve) => setTimeout(resolve, 2000)))
    .then(() => handles.size && savedFolder(handles, "handles"))
    .catch(() => {});
}
async function readText(folder, path, skipped) {
  try {
    return await withRootFile(folder, path, async (handle) => (await handle.getFile()).text());
  } catch (error) {
    if (error.name !== "NotFoundError") skipped.push(path + ": " + error.message);
    return "";
  }
}
async function scanLibrary(folder, previous) {
  const files = [], playlists = [], sidecars = [], skipped = [];
  const rootFiles = {}, stamps = {};
  let catalog = "";
  async function walk(directory, parent = "") {
    for await (const [name, handle] of directory.entries()) {
      const path = parent ? parent + "/" + name : name;
      try {
        if (handle.kind === "directory") {
          if (path !== "music-events") await walk(handle, path);
        }
        else if (AUDIO_PATTERN.test(name))
          files.push({ id: path, path, name, handle });
        else if (/\.m3u8?$/i.test(name) || path === "musicdump.csv")
          sidecars.push({ path, handle });
        else if (!parent && ROOT_FILES.has(name)) rootFiles[name] = handle;
      } catch (error) {
        skipped.push(path + ": " + error.message);
      }
    }
  }
  await walk(folder);
  rememberRootFiles(folder, rootFiles);
  // Unchanged sidecars (same modified time and size) reuse the snapshot's text:
  // each read is a slow storage-provider round trip on Android.
  const oldPlaylists = new Map(previous?.playlists.map((playlist) => [playlist.path, playlist]));
  const oldText = (path) => path === "musicdump.csv" ? previous?.catalog : oldPlaylists.get(path)?.text;
  // Two readers suffice: Android serializes these reads anyway.
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(2, sidecars.length) }, async () => {
    while (next < sidecars.length) {
      const { path, handle } = sidecars[next++];
      try {
        // Only background reconciliation (with a previous library) yields.
        if (previous) await trackLoaded();
        const file = await handle.getFile();
        stamps[path] = `${file.lastModified}:${file.size}`;
        const text = previous?.stamps?.[path] === stamps[path] && oldText(path) != null
          ? oldText(path)
          : await file.text();
        if (path === "musicdump.csv") catalog = text;
        else playlists.push({ path, handle, modified: file.lastModified, text });
      } catch (error) {
        skipped.push(path + ": " + error.message);
      }
    }
  }));
  // Same paths and sidecars: skip all normalization, joins, and DOM work.
  if (previous && !skipped.length && catalog === previous.catalog &&
      files.length === previous.tracks.length &&
      files.every((file, index) => file.path === previous.tracks[index].path) &&
      playlists.length === previous.playlists.length) {
    const old = new Map(previous.playlists.map((playlist) => [playlist.path, playlist]));
    if (playlists.every(({ path, text, modified }) =>
      text === old.get(path)?.text && modified === old.get(path)?.modified))
      return null;
  }
  let tracks;
  try {
    tracks = joinCatalog(files, catalog, folder.name);
  } catch (error) {
    tracks = joinCatalog(files);
    skipped.push("musicdump.csv could not be read: " + error.message + ". Using filenames.");
  }
  return {
    catalog,
    tracks,
    playlists: playlists
      .sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path, undefined, { numeric: true }))
      .map((playlist) => ({
        ...playlist, ...resolveM3U(playlist.text, playlist.path, tracks, folder.name),
      })),
    stamps,
    rootFiles,
    skipped,
  };
}
function showLibrary(folder, { tracks, playlists, skipped }) {
  state.tracks = tracks;
  state.playlists = playlists;
  state.playlist = state.playlists.some(
    (playlist) => playlist.path === state.playlist,
  )
    ? state.playlist
    : "";
  $("playlist").replaceChildren(
    Object.assign(make("option", "All tracks"), { value: "" }),
    ...state.playlists.map((playlist) =>
      Object.assign(
        make("option", `${playlist.path} · ${playlist.tracks.length}`),
        { value: playlist.path },
      ),
    ),
  );
  $("playlist").value = state.playlist;
  $("folder-label").textContent = `${folder.name} / LOCAL MUSIC`;
  if (skipped.length)
    report(
      `Skipped ${skipped.length} unreadable items: ${skipped.slice(0, 6).join("; ")}${skipped.length > 6 ? "; see files and refresh after reconnecting" : ""}`,
    );
  render();
}
async function refresh({ cached = false } = {}) {
  if (!state.folder) throw new Error("Choose your Music folder first.");
  if ((await state.folder.queryPermission({ mode: "read" })) !== "granted")
    throw new Error("Music folder access expired. Click Reconnect Music Folder.");
  const folder = state.folder;
  const generation = ++scanGeneration;
  $("busy").hidden = false;
  try {
    const snapshot = cached ? await loadSnapshot(folder) : null;
    let library = snapshot ?? await scanLibrary(folder);
    if (generation !== scanGeneration || folder !== state.folder) return;
    await Promise.all([logWrites, queueWrites]);
    const readHistory = await readText(folder, "music-history.tsv", library.skipped);
    const readEvents = await readText(folder, "music-events.jsonl", library.skipped);
    const loadedEvents = readEvents.split(/\r?\n/).filter(Boolean).flatMap((line) => {
      try { const event = JSON.parse(line); return event?.id ? [event] : []; }
      catch { return []; }
    });
    rememberEventRows(loadedEvents);
    indexIntros(library.tracks);
    let byPath = new Map(library.tracks.map((track) => [track.path, track]));
    // An externally edited queue may reference newly added files.
    if (!(await readQueue(folder, byPath, library.skipped, !!snapshot))) {
      library = await scanLibrary(folder);
      indexIntros(library.tracks);
      byPath = new Map(library.tracks.map((track) => [track.path, track]));
      await readQueue(folder, byPath, library.skipped);
    }
    const { tracks } = library;
    const resolvedHistory = resolveM3U(
      readHistory
        .split(/\r?\n/)
        .map((line) => line.split("\t")[1] || "")
        .join("\n"),
      "",
      tracks,
      folder.name,
    );
    const historyByName = new Map(
      resolvedHistory.tracks.map((track) => [track.name, track]),
    );
    const logged = readHistory.split(/\r?\n/).flatMap((line) => {
      const [timestamp, filename] = line.split("\t");
      return filename && Number.isFinite(Date.parse(timestamp))
        ? [
            {
              timestamp,
              filename,
              id:
                byPath.get(filename)?.id ||
                historyByName.get(filename)?.id ||
                null,
            },
          ]
        : [];
    });
    // Unwritten session entries (e.g. denied write permission) remain visible without another store.
    state.history = [
      ...logged,
      ...state.history.filter((entry) => entry.unwritten),
    ];
    if (generation !== scanGeneration || folder !== state.folder) return;
    await saveQueue();
    restoreResume();
    state.limit = pageSize();
    showLibrary(folder, library);
    if (!sessionEventLogged) {
      sessionEventLogged = true;
      recordEvent("session-start", { warmth: SESSION_WARM ? "warm" : "cold", permission_reconnect_needed: reconnectNeeded, snapshot_used: !!snapshot, ms_to_ready: Math.round(performance.now() - SESSION_STARTED_AT), ms_to_load: Math.round(performance.now() - loadStartedAt) });
    }
    void flushEvents();
    if (library !== snapshot) cacheLibrary(folder, library);
    else {
      // Reconcile additions/deletions/metadata without blocking Play or
      // rereading a queue the user may have changed since reconnect. On
      // Android the folder walk stalls file opens for seconds, so wait until
      // the first song is playing (or a quiet 15 s) before walking.
      afterFirstPlay(async () => {
        if (generation !== scanGeneration || folder !== state.folder) return;
        try {
          const fresh = await scanLibrary(folder, snapshot);
          if (!fresh || generation !== scanGeneration || folder !== state.folder) return;
          const live = new Map(fresh.tracks.map((track) => [track.path, track]));
          // Preserve occurrence identity and a playing blob even if its file
          // disappears. Other removed files must not leave Play stuck.
          const removed = state.queue.filter(({ track }) =>
            !live.has(track.path) && !track.id.startsWith("launch:"));
          state.queue = state.queue.filter((entry) =>
            !removed.includes(entry) || (entry === state.queueCurrent && activeStart));
          if (state.queueCurrent && !state.queue.includes(state.queueCurrent))
            stopCurrent();
          indexIntros(fresh.tracks);
          for (const entry of state.queue)
            entry.track = live.get(entry.track.path) ?? entry.track;
          syncCurrent(live);
          state.past = state.past.filter((entry) => state.queue.includes(entry));
          showLibrary(folder, fresh);
          cacheLibrary(folder, fresh);
        } catch (error) {
          if (generation === scanGeneration && folder === state.folder)
            report("Library refresh failed: " + error.message);
        }
      });
    }
  } finally {
    if (generation === scanGeneration) $("busy").hidden = true;
  }
}
function afterFirstPlay(task) {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    clearTimeout(fallback);
    audio.removeEventListener("playing", onPlaying);
    task();
  };
  const onPlaying = () => setTimeout(run, 2000);
  const fallback = setTimeout(run, audio.paused ? 15000 : 2000);
  audio.addEventListener("playing", onPlaying);
}
// Android Edge stops its media foreground service whenever playback pauses,
// including the instant one song ends and the next starts. With the screen off
// Android refuses to restart it, and the next song is soon paused or the
// browser frozen. So while the page is hidden, a silent clip plays across each
// song change to keep the media session playing. It is at least 5 s long
// (Chrome ignores shorter media) and plays only in a song's last 3 s.
let bridge,
  bridgeSince = 0;
function silentWav(seconds = 6, rate = 8000) {
  const bytes = new Uint8Array(44 + seconds * rate).fill(128, 44);
  const view = new DataView(bytes.buffer);
  const text = (offset, value) =>
    [...value].forEach((char, i) => (bytes[offset + i] = char.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVEfmt ");
  for (const [offset, value, size] of [
    [16, 16, 4], [20, 1, 2], [22, 1, 2], [24, rate, 4], [28, rate, 4], [32, 1, 2], [34, 8, 2],
  ])
    view[size === 4 ? "setUint32" : "setUint16"](offset, value, true);
  text(36, "data");
  view.setUint32(40, seconds * rate, true);
  return new Blob([bytes], { type: "audio/wav" });
}
function startBridge() {
  if (!bridge) {
    bridge = Object.assign(new Audio(URL.createObjectURL(silentWav())), { loop: true });
    // Its own ticks enforce the time limit if the next song never starts.
    bridge.addEventListener("timeupdate", updateBridge);
  }
  if (bridgeSince) return;
  bridgeSince = Date.now();
  bridge.play()?.catch?.(() => (bridgeSince = 0));
}
function stopBridge() {
  if (!bridgeSince) return;
  bridgeSince = 0;
  bridge.pause();
}
function updateBridge() {
  const remaining = (audio.duration - audio.currentTime) / (audio.playbackRate || 1);
  const following = playingIntro() || state.repeat !== "off" || queueIndex() + 1 < state.queue.length;
  if (
    document.visibilityState === "hidden" &&
    !audio.paused &&
    following &&
    remaining < 3
  )
    startBridge();
  else if (bridgeSince && Date.now() - bridgeSince > 15000) stopBridge();
}
function stopCurrent() {
  stopBridge();
  rememberPosition();
  playbackToken++;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  if (objectURL) URL.revokeObjectURL(objectURL);
  objectURL = null;
  activeStart = null;
  state.current = null;
  state.queueCurrent = null;
  mediaPosition();
}
const QUEUE_COLUMNS = ["path", "status", "intro"];
async function readQueue(folder, byPath, skipped, checkSnapshot = false) {
  let text;
  try {
    text = await withRootFile(folder, "queue.tsv", async (handle) =>
      (await handle.getFile()).text());
  } catch (error) {
    if (error.name !== "NotFoundError")
      skipped.push(`queue.tsv: ${error.message}`);
    // A session started before folder access (e.g. an OS launch) remains usable.
    state.queue = state.queue.filter((entry) => {
      entry.track = byPath.get(entry.track.path) || entry.track;
      return (
        byPath.has(entry.track.path) || entry.track.id.startsWith("launch:")
      );
    });
    if (state.queueCurrent && !state.queue.includes(state.queueCurrent))
      stopCurrent();
    syncCurrent(byPath);
    if (error.name === "NotFoundError" && state.queue.length) queueDirty = true;
    return true;
  }
  const rows = tsvParse(text.replace(/^\uFEFF/, ""));
  // Columns are found by name. Unknown (newer) columns are ignored here and
  // written back unchanged, so older and newer versions can share one file.
  const extraColumns = rows.columns.filter((column) => !QUEUE_COLUMNS.includes(column));
  if (
    !rows.columns.includes("path") ||
    !rows.columns.includes("status") ||
    rows.some(
      (row) => !row.path || !["played", "current", "next"].includes(row.status),
    ) ||
    rows.filter((row) => row.status === "current").length > 1
  ) {
    skipped.push(
      "queue.tsv has invalid path/status columns. Existing contents were preserved; queue changes will replace it.",
    );
    return true;
  }
  if (checkSnapshot && rows.some((row) => !byPath.has(row.path))) return false;
  const sessionOnly = state.queue.flatMap((entry, index) =>
    entry.track.id.startsWith("launch:") ? [{ entry, index }] : [],
  );
  const previous = state.queue.filter(
      (entry) => !entry.track.id.startsWith("launch:"),
    ),
    oldCurrent = state.queueCurrent;
  state.queue = rows.flatMap((row, index) => {
    const track = byPath.get(row.path);
    if (!track) {
      skipped.push(`queue.tsv: missing ${row.path}`);
      return [];
    }
    // Keep occurrence identity across refreshes, including duplicate paths.
    const entry =
      previous[index]?.track.path === row.path
        ? previous[index]
        : queueEntry(track);
    entry.track = track;
    entry.extra = Object.fromEntries(extraColumns.map((column) => [column, row[column] ?? ""]));
    entry.intro = chooseIntro(track, row.intro || entry.intro?.path);
    entry.played =
      row.status === "played" ||
      (row.status === "current" && (entry.played || !activeStart));
    return [{ entry, status: row.status }];
  });
  const restored = oldCurrent?.track.id.startsWith("launch:")
    ? oldCurrent
    : state.queue.find((item) => item.status === "current")?.entry || null;
  state.queue = state.queue.map((item) => item.entry);
  for (const { entry, index } of sessionOnly)
    state.queue.splice(Math.min(index, state.queue.length), 0, entry);
  if (oldCurrent !== restored && activeStart) stopCurrent();
  const intro = restored && restored === oldCurrent && playingIntro() ? state.current : null;
  state.queueCurrent = restored;
  state.current = intro ? byPath.get(intro.path) ?? intro : restored?.track || null;
  state.past = state.past.filter((entry) => state.queue.includes(entry));
  queueDirty = false;
  return true;
}
function saveQueue() {
  if (!queueDirty) return queueWrites;
  queueDirty = false;
  const folder = state.folder;
  const persisted = state.queue.filter(
    ({ track }) => !track.id.startsWith("launch:"),
  );
  // The intro column appears only once queued songs have intros.
  const withIntros = persisted.some((entry) => entry.intro);
  const text = persisted.length
    ? objectsToTsv(
        persisted.map((entry) => ({
          path: entry.track.path,
          status: queueStatus(entry),
          ...(withIntros && { intro: entry.intro?.path ?? "" }),
          ...entry.extra,
        })),
      ) + "\n"
    : "path\tstatus\n";
  const outside = state.queue.length - persisted.length;
  queueWrites = queueWrites
    .then(async () => {
      if (!folder)
        throw new Error(
          "Choose/reconnect your Music folder to save this queue.",
        );
      await withRootFile(folder, "queue.tsv", async (handle) => {
        const writer = await handle.createWritable();
        try {
          await writer.write(text);
          await writer.close();
        } catch (error) {
          await writer.abort?.();
          throw error;
        }
      }, true);
      if (outside)
        report(
          `${outside} song(s) outside the Music folder remain in this session only; queue.tsv saves folder-relative paths.`,
        );
    })
    .catch((error) =>
      report(`Queue not saved: ${error.message}. Playback continues.`),
    );
  return queueWrites;
}
function logStart(start) {
  const entry = {
    timestamp: localTimestamp(),
    filename: start.track.name,
    id: start.track.id,
    unwritten: true,
  };
  state.history.push(entry);
  start.entry.played = true;
  renderLists();
  const folder = start.folder;
  logWrites = logWrites
    .then(async () => {
      if (!folder)
        throw new Error(
          "Choose/reconnect Music Folder to write music-history.tsv. This play remains in session history.",
        );
      await withRootFile(folder, "music-history.tsv", async (handle) => {
        const file = await handle.getFile();
        // Preserve the old bytes, including other tools' entries; position uses byte size, not string length.
        const writer = await handle.createWritable({ keepExistingData: true });
        try {
          const tail = file.size ? await file.slice(-1).text() : "\n";
          const filename = entry.filename.replace(/[\t\r\n]/g, " ");
          await writer.write({
            type: "write",
            position: file.size,
            data: `${tail === "\n" ? "" : "\n"}${entry.timestamp}\t${filename}\tmusic-tool\n`,
          });
          await writer.close();
          entry.unwritten = false;
        } catch (error) {
          await writer.abort?.();
          throw error;
        }
      }, true);
    })
    .catch((error) =>
      report(`History not saved: ${error.message}. Playback continues.`),
    );
}
async function startTrack(
  track,
  { remember = true, entry, restart = false, trigger = "click" } = {},
) {
  if (!track)
    throw new Error(
      "Track is unavailable. Refresh the library or reconnect your folder.",
    );
  const requestedAt = performance.now();
  const requestEvent = recordEvent("play-request", { track: track.name, track_id: track.id, trigger });
  const token = ++playbackToken;
  // A file opened while the previous song played shortens the silent gap,
  // which is when a locked phone may suspend background media.
  const fileStartedAt = performance.now();
  const ready = prefetched?.track === track ? await prefetched.file : null;
  prefetched = null;
  const file = ready ?? (await track.handle.getFile());
  const fileAccessMs = Math.round(performance.now() - fileStartedAt);
  if (token !== playbackToken) return;
  rememberPosition();
  for (const [id, point] of resumePositions)
    if (Date.now() - point.updated >= 24 * 60 * 60 * 1000)
      resumePositions.delete(id);
  if (restart) resumePositions.delete(track.id);
  const isIntro = !!entry && track.path !== entry.track.path;
  const position = isIntro ? 0 : resumePositions.get(track.id)?.position || 0;
  if (remember && state.current && activeStart?.logged)
    state.past.push(state.queueCurrent);
  audio.pause();
  if (objectURL) URL.revokeObjectURL(objectURL);
  objectURL = URL.createObjectURL(file);
  if (!entry) {
    entry = queueEntry(track);
    state.queue.splice(queueIndex() + 1, 0, entry);
  }
  state.queueCurrent = entry;
  state.current = track;
  activeStart = {
    track,
    entry,
    folder: state.folder,
    logged: false,
    resume: position,
    requestEvent,
    requestedAt,
    fileAccessMs,
  };
  queueDirty = true;
  trackLoadingSince = Date.now();
  audio.src = objectURL;
  if (position) seekCause = "resume";
  audio.currentTime = position;
  audio.preservesPitch = true;
  try {
    audio.playbackRate = state.speed;
  } catch {
    state.speed = 1;
    report("Requested playback speed is unsupported; using 1×.");
  }
  audio.volume = volumeToAudio(state.volume);
  audio.muted = state.muted;
  render();
  try {
    await audio.play();
  } catch (error) {
    settleTrackLoad();
    if (error.name === "NotSupportedError") recoverDecodeError(error.message);
    else
      report(
        `Cannot play ${track.name}: ${error.name === "NotAllowedError" ? "autoplay was blocked. Click Play to start." : error.message + ". This file may be missing or use an unsupported format."}`,
      );
  }
}
function prefetchNext() {
  const position = queueIndex() + 1;
  const entry =
    state.repeat === "one"
      ? null
      : (state.queue[position] ?? (state.repeat === "all" ? state.queue[0] : null));
  const track = playingIntro()
    ? state.queueCurrent.track
    : state.intro && entry?.intro ? entry.intro : entry?.track;
  prefetched = track?.handle
    ? { track, file: track.handle.getFile().catch(() => null) }
    : null;
}
function findSimilarTracks(seed, options) {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recent = new Set(
    state.history
      .slice(-200)
      .filter((entry) => Date.parse(entry.timestamp) >= cutoff)
      .map((entry) => entry.id),
  );
  return pickSimilarTracks(
    seed,
    state.tracks.filter((track) => !recent.has(track.id) && !introIds.has(track.id)),
    options,
  );
}
async function next(ended = false, failed = false, trigger = "next") {
  if (!ended && state.current && activeStart && !activeStart.completed && !activeStart.failed) {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const position = audio.currentTime || 0;
    recordEvent("skip", { track: state.current.name, track_id: state.current.id, position_seconds: position, percent_played: duration ? Math.round(position / duration * 1000) / 10 : null, queued_songs_left: Math.max(0, state.queue.length - queueIndex() - 1) });
  }
  // An intro (ended, skipped or broken) leads into its own song.
  if (playingIntro())
    return startTrack(state.queueCurrent.track, {
      entry: state.queueCurrent,
      remember: false,
      trigger: ended ? "intro" : trigger,
    });
  if (!failed && ended && state.repeat === "one" && state.current)
    return startTrack(state.current, {
      remember: false,
      entry: state.queueCurrent,
      restart: true,
    });
  let position = queueIndex() + 1;
  if (
    !ended &&
    position >= state.queue.length &&
    state.repeat !== "all" &&
    state.queue.length
  ) {
    const seed = state.queue.at(-1).track;
    const tracks = findSimilarTracks(seed);
    if (tracks.length) {
      state.queue.push(...tracks.map((item) => queueEntry(item, "similar")));
      queueDirty = true;
    } else
      report(`No similar songs found for ${seed.title || seed.name}. Queue unchanged.`);
  }
  const skipped = [];
  for (let attempt = 0; attempt < state.queue.length; attempt++, position++) {
    if (position >= state.queue.length) {
      if (state.repeat !== "all") break;
      position = 0;
    }
    const entry = state.queue[position];
    try {
      await startEntry(entry, { trigger: entry.trigger || trigger });
      entry.trigger = null;
      if (skipped.length)
        report(
          `Skipped ${skipped.length} unavailable tracks: ${skipped.join("; ")}. Refresh or reconnect your library.`,
        );
      return;
    } catch (error) {
      recordEvent("error", { action: "next", track: entry.track.name, message: String(error.message) });
      skipped.push(`${entry.track.name}: ${error.message}`);
    }
  }
  audio.pause();
  stopBridge();
  if (state.queue.length > queueIndex() + 1)
    recordEvent("unexpected-stop", { track: state.current?.name, queued_songs_left: state.queue.length - queueIndex() - 1, cause: "queued-files-unavailable" });
  if (skipped.length)
    report(
      `No queued files could be opened. Skipped ${skipped.length} tracks: ${skipped.slice(0, 3).join("; ")}. Refresh or reconnect your library.`,
    );
}

async function playM3U(path, options = {}) {
  const playlist =
    typeof path === "string"
      ? state.playlists.find((item) => item.path === path)
      : path;
  if (!playlist)
    throw new Error(
      `Playlist ${path} was not found. Choose your Music folder or refresh.`,
    );
  const text =
    playlist.text ?? (await (await playlist.handle.getFile()).text());
  const { tracks, missing } = resolveM3U(
    text,
    playlist.path,
    state.tracks,
    state.folder?.name,
  );
  if (missing.length)
    report(
      `${missing.length} playlist entries are inaccessible or ambiguous (${missing.slice(0, 3).join(", ")}). Select/reconnect the Music folder containing these tracks; then refresh. Accessible tracks will play.`,
    );
  if (!tracks.length) {
    if (playlist.handle) pendingPlaylist = playlist;
    throw new Error(
      "No accessible tracks in this playlist. Select/reconnect your Music folder, then refresh; the received playlist will be retried after reconnecting.",
    );
  }
  const repeat = options.repeat ?? "off";
  if (!["off", "all", "one"].includes(repeat))
    throw new Error("Repeat must be off, all or one.");
  const ordered = options.shuffle ? shuffled(tracks) : tracks;
  state.repeat = repeat;
  stopCurrent();
  state.queue = ordered.map((item) => queueEntry(item));
  queueDirty = true;
  state.past = [];
  savePreferences();
  await startEntry(state.queue[0], { remember: false, trigger: options.trigger || "M3U" });
  await saveQueue();
}
async function showInfo(track) {
  if (!track) throw new Error("Select a track first.");
  const file = await track.handle.getFile();
  const facts = {
    Path: track.path,
    Filename: file.name,
    Size: `${file.size.toLocaleString()} bytes`,
    Modified: new Date(file.lastModified).toLocaleString(),
    Type: file.type || "Unknown",
    ...track.metadata,
  };
  $("info-content").replaceChildren(
    ...Object.entries(facts)
      .filter(([, value]) => value !== "")
      .flatMap(([key, value]) => [make("dt", key), make("dd", String(value))]),
  );
  if (!$("info").open) $("info").showModal();
}
async function dispatch(command) {
  const {
    action,
    seconds = 5,
    value,
    track: trackId,
    id,
    query,
    path,
    index,
  } = command;
  // Index-based queue gestures carry a snapshot so changes during a drag/menu
  // cannot move, remove or play a different occurrence of a duplicate song.
  if (command.queueSnapshot && !sameQueue(command.queueSnapshot))
    return getState();
  const track = trackId?.handle
    ? trackId
    : getTrack(trackId ?? id ?? state.selected);
  switch (action) {
    case "play":
      if (state.current) {
        if (audio.ended) await next();
        else if (!activeStart)
          await startTrack(state.current, { entry: state.queueCurrent });
        else if (audio.paused) { recordEvent("resume", { track: state.current.name, position_seconds: audio.currentTime, cause: command.cause || "play" }); await audio.play(); }
      } else await next();
      break;
    case "pause":
      rememberPosition();
      pauseCause = command.cause || "control";
      audio.pause();
      break;
    case "toggle":
      return dispatch({ action: audio.paused ? "play" : "pause" });
    case "forward":
    case "backward":
    case "seek": {
      if (!Number.isFinite(Number(seconds)))
        throw new Error("Seek seconds must be a number.");
      const target =
        action === "seek"
          ? Number(seconds)
          : audio.currentTime +
            Number(seconds) * (action === "backward" ? -1 : 1);
      audio.currentTime = Math.max(
        0,
        Math.min(
          Number.isFinite(audio.duration) ? audio.duration : Infinity,
          target,
        ),
      );
      seekCause = action;
      break;
    }
    case "next":
      if (command.failedStart && activeStart !== command.failedStart) break;
      await next(command.ended, !!command.failedStart, command.trigger || (command.ended ? "queue" : "next"));
      break;
    case "previous": {
      if (state.current && audio.currentTime > 3) {
        await startTrack(state.current, {
          remember: false,
          entry: state.queueCurrent,
          restart: true,
          trigger: command.trigger || "click",
        });
      } else if (state.intro && !playingIntro() && state.queueCurrent?.intro) {
        // In Intro mode the chosen intro is the step before its song.
        await startTrack(state.queueCurrent.intro, {
          remember: false,
          entry: state.queueCurrent,
          trigger: command.trigger || "click",
        });
      } else {
        const previous = state.past.pop();
        if (previous)
          await startTrack(previous.track, {
            remember: false,
            entry: state.queue.includes(previous) ? previous : undefined,
          });
        else if (state.current)
          await startTrack(state.current, {
            remember: false,
            entry: state.queueCurrent,
            restart: true,
          });
      }
      break;
    }
    case "speed": {
      if (!speeds.includes(Number(value)))
        throw new Error("Choose a listed playback speed.");
      try {
        audio.playbackRate = Number(value);
        state.speed = audio.playbackRate;
      } catch {
        throw new Error(
          `This browser does not support ${value}× playback speed. Previous speed retained.`,
        );
      }
      audio.preservesPitch = true;
      savePreferences();
      break;
    }
    case "mute":
      state.muted = value == null ? !state.muted : !!value;
      audio.muted = state.muted;
      savePreferences();
      break;
    case "volume-up":
    case "volume-down":
      return dispatch({
        action: "volume",
        value:
          Math.round(
            (state.volume + (action === "volume-up" ? 0.05 : -0.05)) * 100,
          ) / 100,
      });
    case "volume": {
      if (!Number.isFinite(Number(value)))
        throw new Error("Volume must be 0–1.");
      state.volume = Math.max(0, Math.min(1, Number(value)));
      if (state.volume > 0) state.muted = false;
      audio.volume = volumeToAudio(state.volume);
      audio.muted = state.muted;
      savePreferences();
      break;
    }
    case "repeat": {
      const repeat =
        value ??
        ["off", "all", "one"][
          (["off", "all", "one"].indexOf(state.repeat) + 1) % 3
        ];
      if (!["off", "all", "one"].includes(repeat))
        throw new Error("Repeat must be off, all or one.");
      state.repeat = repeat;
      savePreferences();
      break;
    }
    case "play-track":
      if (track && track.id === shownTrack()?.id)
        return dispatch({ action: "play" });
      flushSearchEvent();
      if (!track) await startTrack(track);
      else {
        const entry = queueEntry(track);
        state.queue.splice(queueIndex() + 1, 0, entry);
        await startEntry(entry, { trigger: command.trigger || "click" });
      }
      if (lastSearchEvent && track && lastSearchResultIds.has(track.id))
        recordEvent("search-result-play", { search_event_id: lastSearchEvent.id, track_id: track.id });
      break;
    case "queue-track":
    case "play-next":
      if (!track) throw new Error("Track not found. Refresh your library.");
      if (action === "play-next")
        state.queue.splice(queueIndex() + 1, 0, queueEntry(track));
      else state.queue.push(queueEntry(track));
      queueDirty = true;
      break;
    case "move-queue": {
      const from = Number(index);
      if (!Number.isInteger(from) || from < 0 || from >= state.queue.length)
        break;
      const destinations = {
        up: from - 1,
        down: from + 1,
        top: 0,
        bottom: state.queue.length - 1,
      };
      const target = Number(destinations[command.to] ?? command.to);
      if (!Number.isInteger(target))
        throw new Error(
          "Queue destination must be an index, up, down, top or bottom.",
        );
      const to = Math.max(0, Math.min(state.queue.length - 1, target));
      state.queue.splice(to, 0, state.queue.splice(from, 1)[0]);
      queueDirty = true;
      break;
    }
    case "play-queue": {
      const position = Number(index);
      if (
        !Number.isInteger(position) ||
        position < 0 ||
        position >= state.queue.length
      )
        break;
      const queued = state.queue[position];
      if (queued === state.queueCurrent) return dispatch({ action: "play" });
      await startEntry(queued, { trigger: queued.trigger || "queue" });
      queued.trigger = null;
      break;
    }
    case "play-intro":
    case "choose-intro": {
      const entry = state.queue[Number(index)];
      const intro = entry && introsBySong.get(entry.track.id)?.find((item) => item.id === track?.id);
      if (!intro) throw new Error("Intro not found. Refresh your library.");
      entry.intro = intro;
      queueDirty = true;
      // Clicking an intro's ▶ chooses and plays it, then its song, in any mode.
      if (action === "play-intro")
        await startTrack(intro, { entry, remember: entry !== state.queueCurrent, trigger: "intro-click" });
      break;
    }
    case "intro":
      state.intro = value == null ? !state.intro : value === true || value === "true" || value === "on";
      savePreferences();
      break;
    case "remove-queue":
    case "remove-above":
    case "remove-below": {
      const position = Number(index);
      if (
        !Number.isInteger(position) ||
        position < 0 ||
        position >= state.queue.length
      )
        break;
      const removed =
        action === "remove-above"
          ? state.queue.splice(0, position)
          : action === "remove-below"
            ? state.queue.splice(position + 1)
            : state.queue.splice(position, 1);
      if (removed.includes(state.queueCurrent)) stopCurrent();
      state.past = state.past.filter((entry) => !removed.includes(entry));
      queueDirty = true;
      break;
    }
    case "clear-queue":
      state.queue = [];
      state.past = [];
      stopCurrent();
      queueDirty = true;
      break;
    case "shuffle-queue": {
      const position = queueIndex() + 1;
      state.queue.splice(
        position,
        state.queue.length - position,
        ...shuffled(state.queue.slice(position)),
      );
      queueDirty = true;
      break;
    }
    case "play-any": {
      const source = visibleTracks();
      if (!source.length)
        throw new Error(
          "No visible songs to play. Try another playlist or search.",
        );
      const batch = [];
      while (batch.length < 10)
        batch.push(...shuffled(source).slice(0, 10 - batch.length));
      const entries = batch.map((item) => queueEntry(item));
      state.queue.push(...entries);
      queueDirty = true;
      await startEntry(entries[0], { trigger: "play-any" });
      break;
    }
    case "shuffle-visible": {
      const tracks = shuffled(visibleTracks());
      if (!tracks.length) break;
      stopCurrent();
      state.queue = tracks.map((item) => queueEntry(item));
      state.past = [];
      queueDirty = true;
      await startEntry(state.queue[0], { remember: false, trigger: "shuffle" });
      break;
    }
    case "play-similar": {
      const seed = index == null ? track : state.queue[Number(index)]?.track;
      if (!seed) throw new Error("Track not found. Refresh your library.");
      const queued = new Set(state.queue.map(({ track }) => track.id));
      const tracks = findSimilarTracks(seed).filter(
        (track) => !queued.has(track.id),
      );
      if (!tracks.length)
        throw new Error(
          "No similar songs found in the available CSV metadata.",
        );
      state.queue.splice(
        (index == null ? queueIndex() : Number(index)) + 1,
        0,
        ...tracks.map((item) => queueEntry(item, "similar")),
      );
      queueDirty = true;
      break;
    }
    case "locate-track": {
      const located = index == null ? track : state.queue[Number(index)]?.track;
      if (!located || !state.tracks.some((item) => item.id === located.id))
        throw new Error(
          "This song is outside the selected library. Choose its Music folder to locate it.",
        );
      const playlist = state.playlists.find(
        (item) => item.path === state.playlist,
      );
      if (playlist && !playlist.tracks.some((item) => item.id === located.id))
        state.playlist = "";
      state.query = "";
      $("search").value = "";
      history.replaceState(null, "", location.pathname + location.search);
      $("playlist").value = state.playlist;
      state.selected = located.id;
      state.limit = Math.max(
        200,
        visibleTracks().findIndex((item) => item.id === located.id) + 1,
      );
      render();
      $("library-scroll").focus({ preventScroll: true });
      [...$("library-body").children]
        .find((row) => row.dataset.id === located.id)
        ?.scrollIntoView?.({ block: "center" });
      return getState();
    }
    case "focus-search":
      $("search").focus();
      $("search").select();
      return getState();
    case "focus-results":
      state.selected = visibleTracks()[0]?.id ?? null;
      renderLibrary();
      [...$("library-body").children]
        .find((row) => row.dataset.id === state.selected)
        ?.focus({ preventScroll: true });
      notify();
      return getState();
    case "focus-playlists":
      $("playlist").focus();
      try {
        $("playlist").showPicker?.();
      } catch {
        /* Focus remains useful without activation/support. */
      }
      return getState();
    case "clear-search":
      return dispatch({ action: "filter", query: "" });
    case "filter": {
      state.query = String(query ?? "");
      $("search").value = state.query;
      state.limit = pageSize();
      const matches = visibleTracks();
      lastSearchResultIds = new Set(matches.map(({ id }) => id));
      pendingSearch = { query: state.query, result_count: matches.length };
      clearTimeout(searchTimer);
      searchTimer = setTimeout(flushSearchEvent, 350);
      state.selected = matches[0]?.id ?? null;
      history.replaceState(
        null,
        "",
        `${location.pathname}${location.search}${state.query ? `#${new URLSearchParams({ q: state.query })}` : ""}`,
      );
      break;
    }
    case "select":
      state.selected = track?.id ?? null;
      // Preserve row nodes between clicks: replacing them breaks native double-clicks.
      if (
        state.selected &&
        ![...$("library-body").children].some(
          (row) => row.dataset.id === state.selected,
        )
      )
        renderLibrary();
      for (const row of $("library-body").children) {
        const selected = row.dataset.id === state.selected;
        row.classList.toggle("selected", selected);
        row.setAttribute("aria-selected", String(selected));
      }
      notify();
      return getState();
    case "show-info":
      await showInfo(track);
      break;
    case "current-info":
      await showInfo(state.current);
      break;
    case "play-m3u":
      await playM3U(path, { ...command, trigger: "M3U" });
      break;
    case "save-device-name":
      deviceName = String(value || "laptop").trim().slice(0, 60) || "laptop";
      try { localStorage.setItem("music-device-name", deviceName); } catch { /* Optional storage. */ }
      $("device-name-status").textContent = "Events will use: " + deviceName;
      break;
    case "refresh":
      await refresh();
      break;
    case "help":
      $("help").showModal();
      break;
    case "sort":
      state.direction =
        state.sort === value && state.direction === "asc" ? "desc" : "asc";
      state.sort = value;
      break;
    case "tab":
      state.tab = value;
      break;
    case "playlist":
      state.playlist = value ?? "";
      $("playlist").value = state.playlist;
      state.sort = null;
      state.selected = null;
      state.limit = pageSize();
      break;
    case "play-playlist":
      if (state.playlist) await playM3U(state.playlist);
      else throw new Error("Choose a playlist first.");
      break;
    case "queue-playlist": {
      const playlist = state.playlists.find(
        (item) => item.path === state.playlist,
      );
      if (!playlist) throw new Error("Choose a playlist first.");
      state.queue.push(...playlist.tracks.map((item) => queueEntry(item)));
      queueDirty = true;
      if (playlist.missing.length)
        report(
          `Skipped ${playlist.missing.length} inaccessible or ambiguous playlist entries. Reconnect or refresh to resolve them.`,
        );
      break;
    }
    case "theme":
      document.documentElement.dataset.bsTheme =
        document.documentElement.dataset.bsTheme === "dark" ? "light" : "dark";
      savePreferences();
      break;
    default:
      throw new Error(`Unknown music action: ${action}`);
  }
  await saveQueue();
  render();
  return getState();
}
function control(command) {
  // Picking must run directly inside the click, before any deferred dispatcher work.
  const immediate = [
    "reconnect",
    "change-folder",
    "focus-search",
    "focus-playlists",
  ].includes(command?.action);
  const operation = ["reconnect", "change-folder"].includes(command?.action)
    ? connect(command.action === "change-folder")
    : immediate
      ? dispatch(command)
      : (commands = commands.then(() => dispatch(command)));
  const handled = operation.catch(async (error) => {
    if (command?.action?.startsWith("play") || command?.action === "next")
      recordEvent("error", { action: command.action, message: String(error.message) });
    await saveQueue();
    if (error.name !== "AbortError")
      report(
        ["NotAllowedError", "SecurityError"].includes(error.name)
          ? `File access was denied. Reconnect Music Folder or choose it again. ${error.message}`
          : error.message,
      );
    render();
    return { ...getState(), error: error.message };
  });
  if (!immediate || ["reconnect", "change-folder"].includes(command?.action)) commands = handled;
  return handled;
}
window.music = {
  control,
  playM3U: (path, options = {}) =>
    control({ action: "play-m3u", path, ...options }),
  getState,
  similarity: (a, b) =>
    similarity(
      typeof a === "string" ? getTrack(a) : a,
      typeof b === "string" ? getTrack(b) : b,
    ),
  findSimilar: (id, options = {}) => {
    const track = getTrack(id);
    return track
      ? findSimilarTracks(track, options).map(publicTrack)
      : [];
  },
  getTrack: (id) => publicTrack(getTrack(id)),
  find: (query) => searchTracks(state.tracks, query).map(publicTrack),
  getQueue: () =>
    state.queue.map((entry) => ({
      ...publicTrack(entry.track),
      status: queueStatus(entry),
      current: entry === state.queueCurrent,
      intro: entry.intro?.path ?? null,
      intros: (introsBySong.get(entry.track.id) ?? []).map(({ path }) => path),
    })),
  getHistory: ({ limit = 20 } = {}) =>
    (limit > 0 ? state.history.slice(-limit) : [])
      .reverse()
      .map(({ unwritten, ...entry }) => ({ ...entry })),
  flushEvents,
  getEvents: ({ limit = 100 } = {}) => (limit > 0 ? eventRows.slice(-limit) : []).reverse().map((event) => ({ ...event })),
};
window.addEventListener("music-control", (event) => control({ ...event.detail, trigger: "CDP" }));
document.addEventListener("click", (event) => {
  const close = event.target.closest("[data-close]");
  if (close) {
    $(close.dataset.close).close();
    return;
  }
  const button = event.target.closest("[data-action]");
  if (button) {
    if (button.dataset.action === "queue-menu") {
      openContextMenu(event, button);
      return;
    }
    if (button.matches("#alerts [data-action='reconnect']"))
      button.closest(".toast")?.querySelector(".btn-close")?.click();
    control({
      action: button.dataset.action,
      value: button.dataset.action === "save-device-name" ? $("device-name").value : button.dataset.value,
      track: button.dataset.track,
      index: button.dataset.index,
    });
    $("menu").open = false;
  } else {
    const row = event.target.closest("#library-body tr");
    if (row) {
      $("library-scroll").focus({ preventScroll: true });
      control({ action: "select", id: row.dataset.id });
    }
  }
});

function sameQueue(snapshot) {
  return (
    snapshot.length === state.queue.length &&
    snapshot.every((track, index) => track === state.queue[index])
  );
}
function closeContextMenu(restore = true) {
  const menu = $("context-menu");
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  if (restore && contextOrigin?.isConnected)
    contextOrigin.focus({ preventScroll: true });
}
function openContextMenu(event, target) {
  const cell = target.closest?.("#library-body td");
  const row = target.closest?.("#library-body tr");
  const queued = target.closest?.("#queue-list .queue-row");
  if (!row && !queued) return false;
  const menu = $("context-menu");
  if (queued) {
    const index = Number(queued.dataset.index);
    const queueSnapshot = state.queue.slice();
    const command = (action, extra = {}) => ({
      action,
      index,
      queueSnapshot,
      ...extra,
    });
    contextOrigin = $("queue-list");
    menu.setAttribute("aria-label", "Queue actions");
    contextCommands = [
      { label: "Play now", command: command("play-queue") },
      {
        label: "Locate in playlist",
        command: command("locate-track"),
        disabled: !state.tracks.some(
          (track) => track.id === state.queue[index].track.id,
        ),
      },
      { label: "Add 10 similar here", command: command("play-similar") },
      {
        label: "Move up",
        command: command("move-queue", { to: "up" }),
        disabled: index === 0,
      },
      {
        label: "Move down",
        command: command("move-queue", { to: "down" }),
        disabled: index === state.queue.length - 1,
      },
      {
        label: "Move to top",
        command: command("move-queue", { to: "top" }),
        disabled: index === 0,
      },
      {
        label: "Move to bottom",
        command: command("move-queue", { to: "bottom" }),
        disabled: index === state.queue.length - 1,
      },
      { label: "Remove from queue", command: command("remove-queue") },
      {
        label: "Remove all above",
        command: command("remove-above"),
        disabled: index === 0,
      },
      {
        label: "Remove all below",
        command: command("remove-below"),
        disabled: index === state.queue.length - 1,
      },
    ];
  } else {
    const track = getTrack(row.dataset.id);
    const column =
      LIBRARY_COLUMNS.find((column) => column.key === cell?.dataset.column) ||
      LIBRARY_COLUMNS[0];
    const value = String(track?.[column.key] ?? "");
    const label =
      cell?.dataset.column === column.key ? cell.textContent : track.title;
    contextOrigin = $("library-scroll");
    menu.setAttribute("aria-label", "Library actions");
    contextCommands = [
      {
        label: `Filter ${column.label}: ${label || "(empty)"}`,
        command: { action: "filter", query: value },
        disabled: !value.trim(),
      },
      ...[
        { label: "Play now", action: "play-track" },
        { label: "Play next", action: "play-next" },
        { label: "Play at end", action: "queue-track" },
        { label: "Play 10 similar next", action: "play-similar" },
        { label: "Info", action: "show-info" },
      ].map(({ label, action }) => ({
        label,
        command: { action, track: track.id },
      })),
    ];
  }
  event.preventDefault();
  $("menu").open = false;
  menu.replaceChildren(
    ...contextCommands.map((option, index) => {
      const button = make("button", option.label);
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.tabIndex = -1;
      button.disabled = !!option.disabled;
      button.title = `${option.label} (Enter)`;
      button.dataset.contextOption = index;
      return button;
    }),
  );
  menu.hidden = false;
  const anchor = (cell || queued || row).getBoundingClientRect();
  const x = event.clientX || anchor.left;
  const y = event.clientY || anchor.bottom;
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - bounds.height - 8))}px`;
  const first = menu.querySelector("button:not(:disabled)");
  if (first) {
    first.tabIndex = 0;
    first.focus();
  } else {
    menu.tabIndex = -1;
    menu.focus();
  }
  return true;
}
document.addEventListener("contextmenu", (event) => {
  if (!openContextMenu(event, event.target)) closeContextMenu(false);
});
document.addEventListener("pointerdown", (event) => {
  if (!$("context-menu").contains(event.target)) closeContextMenu(false);
});
window.addEventListener("resize", () => closeContextMenu(false));
document.addEventListener(
  "scroll",
  (event) => {
    if (!$("context-menu").contains(event.target)) closeContextMenu(false);
  },
  true,
);
$("context-menu").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-context-option]");
  if (!button || button.disabled) return;
  const command = contextCommands[Number(button.dataset.contextOption)].command;
  closeContextMenu();
  control(command);
});
document.addEventListener(
  "keydown",
  (event) => {
    const menu = $("context-menu");
    if (!menu.hidden) {
      if (event.key === "Escape" || event.key === "Tab") {
        closeContextMenu();
        if (event.key === "Escape") event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      event.stopImmediatePropagation();
      const items = [...menu.querySelectorAll("button:not(:disabled)")];
      if (
        ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) &&
        items.length
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const current = items.indexOf(document.activeElement);
        const index =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (current +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  items.length) %
                items.length;
        items.forEach((item, i) => (item.tabIndex = i === index ? 0 : -1));
        items[index].focus();
      }
      return;
    }
    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      const focused = document.activeElement;
      const target =
        focused.closest?.("#queue-list .queue-row") ||
        (focused.id === "queue-list"
          ? $("queue-list").firstElementChild
          : focused.closest?.("#library-scroll")
            ? [...$("library-body").children].find(
                (row) => row.dataset.id === state.selected,
              )
            : null);
      if (
        target &&
        (focused.closest?.("#queue-list") ||
          focused.closest?.("#library-scroll"))
      ) {
        openContextMenu(event, target);
        event.stopImmediatePropagation();
      }
    }
  },
  true,
);
$("queue-list").addEventListener("dragstart", (event) => {
  const row = event.target.closest(".queue-row");
  if (!row || event.target.closest('button:not(.track-label)')) {
    event.preventDefault();
    return;
  }
  closeContextMenu(false);
  queueDrag = {
    index: Number(row.dataset.index),
    queueSnapshot: state.queue.slice(),
  };
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", row.dataset.index);
  row.classList.add("dragging");
});
function queueDropTarget(event) {
  const row = event.target.closest(".queue-row");
  return row
    ? Number(row.dataset.index) +
        (event.clientY >
        row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2
          ? 1
          : 0)
    : state.queue.length;
}
$("queue-list").addEventListener("dragover", (event) => {
  if (!queueDrag || !sameQueue(queueDrag.queueSnapshot)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  $("queue-list")
    .querySelectorAll(".drop-before,.drop-after")
    .forEach((row) => row.classList.remove("drop-before", "drop-after"));
  const row =
    event.target.closest(".queue-row") || $("queue-list").lastElementChild;
  row?.classList.add(
    queueDropTarget(event) > Number(row.dataset.index)
      ? "drop-after"
      : "drop-before",
  );
});
function endQueueDrag() {
  queueDrag = null;
  $("queue-list")
    .querySelectorAll(".dragging,.drop-before,.drop-after")
    .forEach((row) =>
      row.classList.remove("dragging", "drop-before", "drop-after"),
    );
}
$("queue-list").addEventListener("drop", (event) => {
  if (!queueDrag) return;
  event.preventDefault();
  const { index, queueSnapshot } = queueDrag;
  const insertion = queueDropTarget(event);
  const to = insertion > index ? insertion - 1 : insertion;
  endQueueDrag();
  control({ action: "move-queue", index, to, queueSnapshot });
});
$("queue-list").addEventListener("dragend", endQueueDrag);

$("library-body").addEventListener("dblclick", (event) => {
  if (event.target.closest("button")) return;
  const row = event.target.closest("tr");
  if (row) control({ action: "play-track", track: row.dataset.id });
});
$("search").addEventListener("input", () =>
  control({ action: "filter", query: $("search").value }),
);
$("playlist").addEventListener("change", () =>
  control({ action: "playlist", value: $("playlist").value }),
);
$("speed").addEventListener("change", () =>
  control({ action: "speed", value: Number($("speed").value) }),
);
$("position").addEventListener("input", () =>
  control({ action: "seek", seconds: Number($("position").value) }),
);
$("volume").addEventListener("input", () =>
  control({ action: "volume", value: Number($("volume").value) }),
);
// Routing is browser-local and session-only: never silently select a speaker
// on a later visit, or ask for microphone access without an explicit click.
const outputSelect = $("output-device");
const outputStatus = $("output-status");
const supportsOutput = () => typeof audio.setSinkId === "function";
const outputDevices = new Map();
let outputBusy = false;
function renderOutputs() {
  const current = audio.sinkId || "";
  const option = (label, value) => Object.assign(make("option", label), { value });
  outputSelect.replaceChildren(option("System default", ""));
  for (const [id, label] of outputDevices)
    outputSelect.append(option(label, id));
  if (current && !outputDevices.has(current))
    outputSelect.append(option("Selected device (not listed)", current));
  outputSelect.value = current;
  const label = outputSelect.options[outputSelect.selectedIndex]?.textContent || "System default";
  $("audio-output").title = "Audio output: " + label;
  $("audio-output").setAttribute("aria-label", $("audio-output").title);
  $("audio-output").classList.toggle("active", !!current);
}
async function refreshOutputs() {
  const devices = await navigator.mediaDevices?.enumerateDevices?.() || [];
  outputDevices.clear();
  for (const device of devices) {
    if (device.kind === "audiooutput" && device.deviceId && device.deviceId !== "default")
      outputDevices.set(device.deviceId, device.label || "Audio output " + (outputDevices.size + 1));
  }
  renderOutputs();
  outputStatus.textContent = outputDevices.size
    ? "Select a device, or use the system default."
    : "No additional outputs are exposed by this browser. Use system sound settings or allow more devices if offered.";
}
async function outputAction(task) {
  if (outputBusy) return;
  outputBusy = true;
  for (const id of ["output-device", "output-picker", "output-refresh", "output-permission"])
    $(id).disabled = true;
  outputStatus.textContent = "Working…";
  try {
    await task();
  } catch (error) {
    if (error.name === "NotFoundError" || error.name === "NotAllowedError" || error.name === "AbortError")
      outputStatus.textContent = "Output change not completed. " + error.message;
    else outputStatus.textContent = "Audio output: " + error.message;
  } finally {
    renderOutputs();
    outputBusy = false;
    for (const id of ["output-device", "output-picker", "output-refresh", "output-permission"])
      $(id).disabled = false;
  }
}
$("audio-output").addEventListener("click", () => {
  $("output-dialog").showModal();
  const supported = supportsOutput();
  const devices = navigator.mediaDevices;
  $("output-picker").hidden = !(supported && devices?.selectAudioOutput);
  $("output-refresh").hidden = !(supported && devices?.enumerateDevices);
  $("output-permission").hidden = $("output-permission-help").hidden =
    !(supported && !devices?.selectAudioOutput && devices?.getUserMedia);
  outputSelect.disabled = !supported;
  if (supported) outputAction(refreshOutputs);
  else outputStatus.textContent = "This browser uses the system audio output. Change the device using your system controls.";
});
outputSelect.addEventListener("change", () => {
  const id = outputSelect.value;
  outputAction(async () => {
    await audio.setSinkId(id);
    outputStatus.textContent = "Playing through " + (outputDevices.get(id) || "system default") + ".";
  });
});
$("output-picker").addEventListener("click", () => outputAction(async () => {
  const device = await navigator.mediaDevices.selectAudioOutput();
  await audio.setSinkId(device.deviceId === "default" ? "" : device.deviceId);
  if (device.deviceId && device.deviceId !== "default")
    outputDevices.set(device.deviceId, device.label || "Selected device");
  outputStatus.textContent = "Audio output changed.";
}));
$("output-refresh").addEventListener("click", () => outputAction(refreshOutputs));
$("output-permission").addEventListener("click", () => outputAction(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  try { await refreshOutputs(); }
  finally { stream.getTracks().forEach(track => track.stop()); }
}));
navigator.mediaDevices?.addEventListener?.("devicechange", () => {
  if ($("output-dialog").open && supportsOutput()) outputAction(refreshOutputs);
});
$("theme").addEventListener("click", () => control({ action: "theme" }));
$("more").addEventListener("click", () => {
  state.limit += pageSize();
  renderLibrary();
});
function focusShortcutSurface() {
  const library = $("library-scroll");
  if (!library.hidden) {
    library.focus({ preventScroll: true });
    return;
  }
  document.activeElement?.blur?.();
}
document.addEventListener("keydown", (event) => {
  const editable = event.target.matches?.(
    "input,textarea,select,[contenteditable]",
  );
  const dialog = document.querySelector("dialog[open]");
  if (dialog) {
    if (event.key === "Escape") {
      event.preventDefault();
      dialog.close();
      if (dialog.id === "output-dialog") $("audio-output").focus();
      else focusShortcutSurface();
    }
    return;
  }
  if (event.target === $("search") && event.key === "Enter") {
    event.preventDefault();
    control({ action: "focus-results" });
    return;
  }
  if (event.key === "Escape") {
    if ($("menu").open) {
      $("menu").open = false;
      event.preventDefault();
      focusShortcutSurface();
      return;
    }
    event.preventDefault();
    if (state.query || $("search").value)
      control({ action: "clear-search" }).then(() => focusShortcutSurface());
    else focusShortcutSurface();
    return;
  }
  if (event.key === "/" && (!editable || event.target === $("search"))) {
    event.preventDefault();
    control({ action: "focus-search" });
    return;
  }
  if (
    !editable &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    (event.key.toLowerCase() === "p" || event.key === "?")
  ) {
    event.preventDefault();
    control({ action: event.key === "?" ? "help" : "focus-playlists" });
    return;
  }
  if (
    !editable &&
    !event.target.closest?.("#menu, .player, a[href]") &&
    !event.target.matches?.("button") &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    const action = event.altKey
      ? {
          ArrowLeft: "backward",
          ArrowRight: "forward",
          ArrowUp: "previous",
          ArrowDown: "next",
        }[event.key]
      : {
          " ": "toggle",
          r: "repeat",
          n: "intro",
          i: "show-info",
          m: "mute",
          "+": "volume-up",
          "=": "volume-up",
          "-": "volume-down",
        }[event.key.toLowerCase()];
    if (action) {
      event.preventDefault();
      control({ action });
      return;
    }
  }
  if (
    editable ||
    event.target.closest?.("#menu, .player, .side-panel") ||
    event.target.matches?.("button")
  )
    return;
  const visible = visibleTracks();
  if (["ArrowUp", "ArrowDown"].includes(event.key)) {
    event.preventDefault();
    const position = visible.findIndex((track) => track.id === state.selected);
    const next =
      position < 0
        ? event.key === "ArrowDown"
          ? 0
          : visible.length - 1
        : Math.max(
            0,
            Math.min(
              visible.length - 1,
              position + (event.key === "ArrowDown" ? 1 : -1),
            ),
          );
    if (!visible[next]) return;
    state.limit = Math.max(state.limit, next + 1);
    control({ action: "select", id: visible[next].id }).then(() => {
      const row = [...$("library-body").children]
        .find((row) => row.dataset.id === state.selected);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: "nearest" });
    });
  } else if (event.key === "Enter" && state.selected) {
    event.preventDefault();
    control({
      action: event.shiftKey
        ? "play-next"
        : event.ctrlKey || event.metaKey
          ? "queue-track"
          : "play-track",
      track: state.selected,
    });
  }
});
window.addEventListener("hashchange", () =>
  control({
    action: "filter",
    query: new URLSearchParams(location.hash.slice(1)).get("q") || "",
  }),
);
audio.addEventListener("play", () => {
  if (activeStart?.completed) {
    // Native Play must also continue the Queue rather than replay a finished source.
    control({ action: "pause" });
    control({ action: "next" });
  } else mediaPosition();
});
audio.addEventListener("playing", () => {
  closeStall();
  settleTrackLoad();
  stopBridge();
  if (activeStart?.completed) return;
  if (activeStart && !activeStart.logged) {
    recordEvent("audible-start", { track: activeStart.track.name, track_id: activeStart.track.id, request_event_id: activeStart.requestEvent?.id, ms_file_access: activeStart.fileAccessMs, ms_from_request: Math.round(performance.now() - (activeStart.requestedAt ?? performance.now())) });
    activeStart.logged = true;
    logStart(activeStart);
    rememberPosition();
    prefetchNext();
  }
  renderPlayer();
  notify();
  mediaPosition();
});
audio.addEventListener("pause", () => {
  if (activeStart && !activeStart.completed && !audio.ended && !trackLoadingSince) {
    recordEvent("pause", { track: activeStart.track.name, position_seconds: audio.currentTime, cause: pauseCause || "native" });
  }
  pauseCause = null;
  if (!audio.ended) stopBridge();
  rememberPosition();
  renderPlayer();
  notify();
  mediaPosition();
});
audio.addEventListener("ended", () => {
  closeStall();
  if (activeStart) recordEvent("natural-end", { track: activeStart.track.name, track_id: activeStart.track.id, position_seconds: audio.currentTime });
  if (state.current) resumePositions.delete(state.current.id);
  if (activeStart) activeStart.completed = true;
  clearResume();
  mediaPosition();
  control({ action: "next", ended: true });
});
let stallStartedAt = 0;
function closeStall() {
  if (!stallStartedAt) return;
  recordEvent("stall", { track: state.current?.name, duration_ms: Math.round(performance.now() - stallStartedAt) });
  stallStartedAt = 0;
}
for (const eventName of ["waiting", "stalled"]) audio.addEventListener(eventName, () => {
  if (activeStart?.logged && !stallStartedAt) stallStartedAt = performance.now();
});
audio.addEventListener("seeked", () => {
  recordEvent("seek", { track: state.current?.name, position_seconds: audio.currentTime, cause: seekCause || "native" });
  seekCause = null;
});
function recoverDecodeError(
  message = audio.error?.message || `Media error ${audio.error?.code || "unknown"}`,
) {
  const start = activeStart;
  if (!start || start.failed) return;
  closeStall();
  start.failed = true;
  pauseCause = "error";
  recordEvent("error", { track: start.track.name, track_id: start.track.id, message: String(message), position_seconds: audio.currentTime });
  audio.pause();
  report(`Cannot decode ${start.track.name}: ${message}. Skipping in one second.`);
  const timestamp = localTimestamp();
  logWrites = logWrites
    .then(async () => {
      if (!start.folder)
        throw new Error("Choose/reconnect Music Folder to write errors.tsv.");
      await withRootFile(start.folder, "errors.tsv", async (handle) => {
        const file = await handle.getFile();
        const writer = await handle.createWritable({ keepExistingData: true });
        try {
          const tail = file.size ? await file.slice(-1).text() : "\n";
          const line = [timestamp, start.track.path, message]
            .map((value) => value.replace(/[\t\r\n]/g, " "))
            .join("\t");
          await writer.write({
            type: "write",
            position: file.size,
            data: `${tail === "\n" ? "" : "\n"}${line}\n`,
          });
          await writer.close();
        } catch (error) {
          await writer.abort?.();
          throw error;
        }
      }, true);
    })
    .catch((error) => report(`Error not saved: ${error.message}`));
  setTimeout(() => {
    if (activeStart === start)
      control({ action: "next", ended: true, failedStart: start });
  }, 1000);
}
audio.addEventListener("error", () => {
  settleTrackLoad();
  recoverDecodeError();
});
// The OS extrapolates Media Session position from rate; updating it on every
// timeupdate rebuilt Android's media notification twice a second.
audio.addEventListener("timeupdate", () => {
  mediaPosition(false);
  updateBridge();
});
audio.addEventListener("durationchange", mediaPosition);
audio.addEventListener("emptied", mediaPosition);
audio.addEventListener("seeked", () => {
  rememberPosition();
  mediaPosition();
  notify();
});
audio.addEventListener("loadedmetadata", () => {
  const position = activeStart?.resume;
  if (position) {
    const resume =
      Number.isFinite(audio.duration) && position >= audio.duration - 15
        ? 0
        : position;
    if (!resume && state.current) resumePositions.delete(state.current.id);
    audio.currentTime = resume;
  }
  if (activeStart) activeStart.resume = 0;
  mediaPosition();
});
audio.addEventListener("ratechange", () => {
  if (
    audio.playbackRate !== state.speed &&
    speeds.includes(audio.playbackRate)
  ) {
    state.speed = audio.playbackRate;
    savePreferences();
    renderPlayer();
    notify();
  }
  mediaPosition();
});
audio.addEventListener("volumechange", () => {
  // Native mute toggles retain the slider's level; invert the same gentle curve.
  const volume = audio.volume ** (1 / 1.2);
  if (Math.abs(volume - state.volume) > 0.005 || audio.muted !== state.muted) {
    state.volume = volume;
    state.muted = audio.muted;
    savePreferences();
    renderPlayer();
    notify();
  }
});

function mediaPosition(updateSession = true) {
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  $("position").max = duration;
  $("position").disabled = !duration || !state.current;
  $("position").value = audio.currentTime || 0;
  $("position-label").textContent = durationLabel(audio.currentTime) || "0:00";
  $("duration-label").textContent = durationLabel(duration) || "0:00";
  $("position").setAttribute(
    "aria-valuetext",
    `${$("position-label").textContent} of ${$("duration-label").textContent}`,
  );
  if (!navigator.mediaSession || !updateSession) return;
  const session = navigator.mediaSession;
  const metadata = state.current && {
    title: shownTitle(),
    artist: shownTrack().artist || "",
    album: shownTrack().album || "",
  };
  if (!metadata) session.metadata = null;
  else if (
    window.MediaMetadata &&
    Object.entries(metadata).some(([key, value]) => session.metadata?.[key] !== value)
  )
    session.metadata = new MediaMetadata(metadata);
  session.playbackState = state.current
    ? (audio.paused || audio.ended) && !bridgeSince
      ? "paused"
      : "playing"
    : "none";
  if (session.setPositionState) {
    try {
      if (state.current && Number.isFinite(audio.duration) && audio.duration > 0)
        session.setPositionState({
          duration: audio.duration,
          playbackRate: audio.playbackRate,
          position: Math.min(audio.duration, Math.max(0, audio.currentTime)),
        });
      else session.setPositionState();
    } catch {
      /* Some codecs expose transient invalid positions. */
    }
  }
}
if (navigator.mediaSession) {
  for (const [action, command] of Object.entries({
    play: "play",
    pause: "pause",
    nexttrack: "next",
    previoustrack: "previous",
    seekforward: "forward",
    seekbackward: "backward",
    seekto: "seek",
  })) {
    try {
      navigator.mediaSession.setActionHandler(action, (details) =>
        control({
          action: command,
          trigger: "media key",
          cause: "media key",
          seconds: details.seekTime ?? details.seekOffset ?? 5,
        }),
      );
    } catch {
      /* Optional browser action. */
    }
  }
}
let installPrompt;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  $("install").hidden = false;
});
$("install").addEventListener("click", async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  $("install").hidden = true;
});
window.addEventListener("appinstalled", () => {
  $("install").hidden = true;
});
$("speed").replaceChildren(
  ...speeds.map((value) =>
    Object.assign(make("option", `${value}×`), { value }),
  ),
);
$("search").value = state.query;
document.documentElement.dataset.bsTheme =
  prefs.theme ||
  (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
audio.preservesPitch = true;
try {
  audio.playbackRate = state.speed;
} catch {
  state.speed = 1;
}
audio.volume = volumeToAudio(state.volume);
audio.muted = state.muted;
for (const [id, shortcuts] of [
  ["global-shortcuts", GLOBAL_SHORTCUTS],
  ["keyboard-shortcuts", KEYBOARD_SHORTCUTS],
]) {
  $(id).replaceChildren(
    ...shortcuts.map((shortcut) => {
      const item = make("li", "");
      item.append(
        make("kbd", shortcut.keys),
        document.createTextNode(` — ${shortcut.description}`),
      );
      return item;
    }),
  );
}
for (const button of document.querySelectorAll("[data-action]")) {
  const keys = shortcutFor(button.dataset.action);
  if (keys && button.dataset.action !== "select")
    button.title = `${button.title || button.getAttribute("aria-label") || button.textContent.trim()} (${keys})`;
}
$("search").title = "Search library (/)";
$("volume").title = "Volume (+ / = to increase; − to decrease)";
render();
$("device-name").value = deviceName;
const ready = (async () => {
  try {
    const folder = await savedFolder();
    if (folder) {
      state.folder = folder;
      if ((await folder.queryPermission({ mode: "read" })) === "granted")
        await refresh({ cached: true });
      else
        report(
          "Your saved Music folder needs permission. Reconnect to load it.",
        );
    }
  } catch {
    /* Missing IndexedDB is harmless; ask for a folder on first use. */
  }
})();
async function launchedPath(handle) {
  try {
    return await state.folder?.resolve?.(handle);
  } catch {
    return null;
  } // A revoked library must not block a directly granted launch handle.
}
window.launchQueue?.setConsumer(async ({ files = [] }) => {
  await ready;
  for (const handle of files) {
    try {
      if (/\.m3u8?$/i.test(handle.name)) {
        const relative = await launchedPath(handle);
        await control({
          action: "play-m3u",
          path: { path: relative?.join("/") || handle.name, handle },
        });
      } else if (AUDIO_PATTERN.test(handle.name)) {
        const path = await launchedPath(handle);
        const known = path && getTrack(path.join("/"));
        const track = known
          ? { ...known, handle }
          : joinCatalog([
              {
                id: `launch:${handle.name}:${Date.now()}`,
                path: handle.name,
                name: handle.name,
                handle,
              },
            ])[0];
        // Received handles grant access even when the file is outside the library.
        await control({ action: "play-track", track });
        render();
      }
    } catch (error) {
      report(`Cannot open ${handle.name}: ${error.message}`);
    }
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushSearchEvent();
  recordEvent(document.visibilityState === "hidden" ? "page-hidden" : "page-visible");
  if (document.visibilityState === "hidden") { rememberPosition(); void flushEvents(); }
  else void flushEvents();
});
window.addEventListener("pagehide", (event) => {
  rememberPosition();
  if (objectURL && !event.persisted) URL.revokeObjectURL(objectURL);
});
