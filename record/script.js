// @ts-check

import {
  STUDIO_ASPECTS,
  STUDIO_LAYOUTS,
  attachStudioHandles,
  createCompositor,
  normalizePlace,
  studioCameraMode,
  studioSize,
} from "./studio.js";

const DB_NAME = "record-audio";
const STORE_NAME = "settings";
const DIRECTORY_KEY = "recordings-directory";
const HISTORY_MS = 5000;
const SAMPLE_MS = 50;
const HISTORY_POINTS = HISTORY_MS / SAMPLE_MS;
const MIN_DB = -60;
const SILENT_DB = -50;
const SILENT_MS = 3000;
const AUDIO_MIME_TYPE = "audio/webm;codecs=opus";
// AV1 compresses best at very low bitrates; Chromium supports it in MediaRecorder from M113+. VP9/VP8 are fallbacks.
const VIDEO_MIME_TYPES = ["video/webm;codecs=av01,opus", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus"];
const LIST_LIMIT = 10;

/**
 * Capture settings per mode. Video is deliberately tiny: the goal is the smallest file that still shows
 * a face (camera) or legible text (screen, which needs more pixels but very few frames).
 */
const MODES = {
  audio: { icon: "mic-fill", countdown: 0 },
  camera: {
    icon: "camera-video-fill",
    // No countdown: the live preview already lets you frame the shot.
    countdown: 0,
    // The preview holds the camera in a native mode (see CAMERA_SIZES); the recording is scaled from it.
    frameRate: { ideal: 30 },
    // Only if native sizes can't be detected: 16:9, which Chrome scales down from a native mode without cropping
    // (asking for 4:3 made Chrome pick 640×360 and cut off its sides).
    video: {
      width: { ideal: 426 },
      height: { ideal: 240 },
      aspectRatio: { ideal: 16 / 9 },
      frameRate: { ideal: 15, max: 15 },
    },
  },
  screen: {
    icon: "display",
    countdown: 3,
    // "detail" tells the encoder to keep text sharp and drop frames instead of resolution.
    contentHint: "detail",
  },
  // Screen and camera in one video, in layouts you can change while recording (see studio.js).
  studio: {
    icon: "person-video3",
    // Time to switch to the window you're presenting.
    countdown: 3,
  },
};

const CODEC_NAMES = { av01: "AV1", vp9: "VP9", vp8: "VP8", opus: "Opus" };

/** @param {string} title */
export function slugify(title) {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Returns YYYY-MM-DD-HH-MM-SS[-camera|-screen][-title].webm. Audio keeps the original bare-timestamp name.
 * @param {Date} date
 * @param {{kind?: string, title?: string}} options
 */
export function formatFilename(date = new Date(), { kind = "audio", title = "" } = {}) {
  const parts = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0"),
  ];
  if (kind !== "audio") parts.push(kind);
  const slug = slugify(title);
  if (slug) parts.push(slug);
  return parts.join("-") + ".webm";
}

/** Infers the recording mode from a filename written by formatFilename. @param {string} name */
export function recordingKind(name) {
  return name.match(/^\d{4}(?:-\d\d){5}-(camera|screen|studio)(?:-|\.)/)?.[1] ?? "audio";
}

/** @param {(type: string) => boolean} isSupported @param {boolean} video */
export function pickMimeType(isSupported, video) {
  if (!video) return AUDIO_MIME_TYPE;
  return VIDEO_MIME_TYPES.find(isSupported) ?? "video/webm";
}

/** @param {string} mimeType */
export function codecLabel(mimeType) {
  const codecs = mimeType.match(/codecs=(.+)$/)?.[1].split(",") ?? [];
  return codecs.map((codec) => CODEC_NAMES[codec] ?? codec).join(" + ");
}

/** @param {number} bytes */
export function formatBytes(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

/** "Today", "Yesterday", or a short date, for grouping the library. @param {Date} date @param {Date} now */
export function dayLabel(date, now = new Date()) {
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const options = { weekday: "short", day: "numeric", month: "short" };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleDateString(undefined, options);
}

/** @param {Float32Array} samples */
export function peakDb(samples) {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return Math.max(MIN_DB, 20 * Math.log10(Math.max(peak, 0.001)));
}

/** @param {number} db */
export function classifyLevel(db) {
  if (db >= -1) return { label: "Clipping", color: "danger" };
  if (db > -6) return { label: "Hot", color: "warning" };
  if (db >= -18) return { label: "Good", color: "success" };
  if (db >= -30) return { label: "Soft", color: "info" };
  return { label: "Quiet", color: "secondary" };
}

/**
 * Common camera capture sizes, smallest first. Cameras report only their largest size, so these are tried one by one
 * to find the native modes (the ones the camera delivers without the browser scaling or cropping).
 */
export const CAMERA_SIZES = [
  [160, 120],
  [176, 144],
  [320, 180],
  [320, 240],
  [352, 288],
  [424, 240],
  [640, 360],
  [640, 480],
  [800, 448],
  [800, 600],
  [848, 480],
  [960, 540],
  [1024, 576],
  [1024, 768],
  [1280, 720],
  [1280, 800],
  [1280, 960],
  [1600, 900],
  [1920, 1080],
  [2560, 1440],
  [2592, 1944],
  [3840, 2160],
];

const ASPECTS = [
  [16 / 9, "16:9"],
  [16 / 10, "16:10"],
  [4 / 3, "4:3"],
  [5 / 4, "5:4"],
  [3 / 2, "3:2"],
  [11 / 9, "11:9"],
  [1, "1:1"],
  [21 / 9, "21:9"],
];

/** "16:9", "4:3", etc. Sizes like 848×480 are within 1% of 16:9 and labelled so. @param {number} width @param {number} height */
export function aspectLabel(width, height) {
  const ratio = width / height;
  const known = ASPECTS.find(([aspect]) => Math.abs(ratio - aspect) / aspect < 0.01);
  if (known) return known[1];
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const divisor = gcd(width, height);
  return width / divisor + ":" + height / divisor;
}

/**
 * The size, frame rate and quality choices for video, smallest first (the order of the sliders).
 * Camera sizes are fractions of the chosen native mode; screen sizes are a maximum height.
 */
export const VIDEO_CHOICES = {
  camera: { size: [1 / 4, 1 / 3, 1 / 2, 3 / 4, 1], fps: [5, 10, 15, 30] },
  screen: { size: [360, 540, 720, 1080], fps: [2, 5, 10, 15] },
  // Studio sizes are the video's short side, so 1080 is 1920×1080 landscape or 1080×1920 vertical.
  studio: { size: [720, 1080, 1440], fps: [15, 24, 30] },
};

export const QUALITIES = [
  { label: "Low", factor: 0.5 },
  { label: "Medium", factor: 1 },
  { label: "High", factor: 2 },
];

/** The defaults: camera at ½ native size and 15 fps; screen at 720p and 5 fps (text stays legible); medium quality. */
export const VIDEO_DEFAULTS = {
  camera: { size: 1 / 2, fps: 15, quality: 1 },
  screen: { size: 720, fps: 5, quality: 1 },
  // Studio is for videos you publish, so it defaults to smooth, sharp 1080p rather than the smallest file.
  studio: { size: 1080, fps: 30, quality: 1 },
};

// Medium quality's bits per pixel per frame: the original 48 kbps at 426×240, 15 fps for the camera, and
// 96 kbps at 1280×720, 5 fps for the screen (which changes little between frames). Studio: 2.5 Mbps at 1080p 30 fps
// (about a third of YouTube's H.264 upload guidance, since AV1 needs far fewer bits; High doubles it).
const BITS_PER_PIXEL = {
  camera: 48_000 / (426 * 240 * 15),
  screen: 96_000 / (1280 * 720 * 5),
  studio: 2_500_000 / (1920 * 1080 * 30),
};

/**
 * Video bitrate for a size, frame rate and quality (index into QUALITIES). Proportional to pixels × frames, so a
 * smaller size or lower frame rate saves space at the same per-pixel quality.
 * @param {"camera"|"screen"|"studio"} kind @param {number} width @param {number} height @param {number} fps @param {number} quality
 */
export function videoBitrate(kind, width, height, fps, quality) {
  const bits = BITS_PER_PIXEL[kind] * width * height * fps * QUALITIES[quality].factor;
  return Math.max(16_000, Math.round(bits / 1000) * 1000);
}

/** A native size scaled down, keeping its shape, with the even dimensions encoders want. @param {number[]} size @param {number} scale */
export function scaledSize([width, height], scale) {
  const even = (value) => Math.max(2, 2 * Math.round((value * scale) / 2));
  return [even(width), even(height)];
}

/** File size per minute at a bitrate, e.g. "0.09 MB/min" or "1.2 MB/min". @param {number} bitsPerSecond */
export function formatPerMinute(bitsPerSecond) {
  const megabytes = (bitsPerSecond * 60) / 8 / 1_000_000;
  const digits = megabytes < 0.1 ? 2 : megabytes < 10 ? 1 : 0;
  return megabytes.toFixed(digits) + " MB/min";
}

/** Native modes for the picker: wider shapes first, then smallest first, without duplicates. @param {number[][]} modes */
export function sortCameraModes(modes) {
  const unique = [...new Map(modes.map(([w, h]) => [w + "x" + h, [w, h]])).values()];
  // Group by the labelled shape, not the exact ratio, so 848×480 sits with the other 16:9 sizes.
  const shape = ([w, h]) => ASPECTS.find(([aspect]) => Math.abs(w / h - aspect) / aspect < 0.01)?.[0] ?? w / h;
  return unique.sort((a, b) => shape(b) - shape(a) || a[0] * a[1] - b[0] * b[1]);
}

/** The mode used until the user picks one: the smallest 16:9 mode (most video is 16:9), else the smallest. @param {number[][]} modes */
export function defaultCameraMode(modes) {
  const bySize = [...modes].sort((a, b) => a[0] * a[1] - b[0] * b[1]);
  return bySize.find(([w, h]) => aspectLabel(w, h) === "16:9") ?? bySize[0] ?? null;
}

/**
 * Microphone modes. Mics capture at one native rate (usually 48 kHz, which Opus uses anyway), so the real choices are
 * the browser's voice processing and, with processing off, mono or stereo.
 */
export const MIC_MODES = {
  voice: {
    label: "Voice · mono",
    title: "Echo cancellation and noise suppression, mono, 12 kbps. Best for speech.",
    processing: true,
    channels: 1,
    bitrate: 12_000,
  },
  raw: {
    label: "Raw · mono",
    title: "The mic's own sound with no processing, mono, 24 kbps. For music or ambient sound.",
    processing: false,
    channels: 1,
    bitrate: 24_000,
  },
  stereo: {
    label: "Raw · stereo",
    title: "The mic's own sound with no processing, stereo, 48 kbps. Needs a stereo mic.",
    processing: false,
    channels: 2,
    bitrate: 48_000,
  },
};

/** The MIC_MODES a mic supports, from MediaStreamTrack.getCapabilities(). @param {any} capabilities */
export function micModesFor(capabilities) {
  if (!capabilities) return ["voice"];
  const canDisable = (key) => !Array.isArray(capabilities[key]) || capabilities[key].includes(false);
  if (!canDisable("echoCancellation") || !canDisable("noiseSuppression")) return ["voice"];
  // Chrome only delivers stereo with processing off, so stereo is a raw mode.
  return (capabilities.channelCount?.max ?? 1) >= 2 ? ["voice", "raw", "stereo"] : ["voice", "raw"];
}

/**
 * Groups getUserMedia errors into what the user can do about them.
 * "busy" (another app or browser holds the device) is worth retrying; the others need the user to act.
 * @param {unknown} error
 */
export function mediaErrorKind(error) {
  const name = error instanceof Error ? error.name : "";
  if (["NotReadableError", "AbortError", "TrackStartError"].includes(name)) return "busy";
  if (["NotAllowedError", "SecurityError", "PermissionDeniedError"].includes(name)) return "blocked";
  if (["NotFoundError", "OverconstrainedError", "DevicesNotFoundError"].includes(name)) return "missing";
  return "error";
}

/**
 * Keeps a live camera or mic stream open while it's wanted, and only then, so the device is free for other apps otherwise.
 * If the device is busy, it retries every `retryMs` until it's free or no longer wanted.
 * If the stream dies (unplugged, taken by the OS), it reopens it.
 * @param {{open: () => Promise<MediaStream>, onState: (state: string, stream: MediaStream|null, error?: unknown) => void, retryMs?: number}} options
 */
export function createLivePreview({ open, onState, retryMs = 2000 }) {
  /** @type {MediaStream|null} */
  let stream = null;
  let wanted = false;
  // Bumped whenever the desired state changes, so a slow getUserMedia from an older request is discarded.
  let generation = 0;
  let retryTimer = 0;
  let promptTimer = 0;

  /** @param {MediaStream|null} s */
  const stopTracks = (s) => s?.getTracks().forEach((track) => track.stop());

  /** @type {Promise<void>} The latest acquire, so callers can wait for a restart to finish. */
  let current = Promise.resolve();
  const acquire = () => (current = acquireNow());
  const acquireNow = async () => {
    const gen = ++generation;
    clearTimeout(retryTimer);
    onState("starting", null);
    promptTimer = setTimeout(() => onState("waiting", null), 5000);
    try {
      const opened = await open();
      if (gen !== generation || !wanted) return stopTracks(opened);
      stream = opened;
      for (const track of opened.getTracks())
        track.addEventListener("ended", () => {
          if (stream !== opened) return;
          stream = null;
          if (wanted) acquire();
        });
      onState("live", opened);
    } catch (error) {
      if (gen !== generation || !wanted) return;
      const kind = mediaErrorKind(error);
      onState(kind, null, error);
      if (kind === "busy") retryTimer = setTimeout(acquire, retryMs);
    } finally {
      if (gen === generation) clearTimeout(promptTimer);
    }
  };

  const release = () => {
    generation++;
    clearTimeout(retryTimer);
    clearTimeout(promptTimer);
    stopTracks(stream);
    stream = null;
  };

  return {
    /** Turns the preview on or off. Idempotent. @param {boolean} on */
    set(on) {
      if (on === wanted) return;
      wanted = on;
      if (on) acquire();
      else {
        release();
        onState("off", null);
      }
    },
    /** Reopens the device, e.g. after picking another one or pressing "Try again". */
    restart() {
      if (!wanted) return;
      release();
      acquire();
    },
    /** Resolves once a pending (re)start has finished, live or not. */
    settled() {
      return current;
    },
  };
}

const PREVIEW_CODECS = ["av01.0.08M.08", "vp09.00.41.08", "vp8"];

/** The first codec this browser can both encode and decode at these settings, for the preview. */
async function pickPreviewCodec(config) {
  if (!window.VideoEncoder || !window.VideoDecoder) return null;
  for (const codec of PREVIEW_CODECS) {
    const encodable = await VideoEncoder.isConfigSupported({ ...config, codec }).catch(() => ({}));
    const decodable = await VideoDecoder.isConfigSupported({ codec }).catch(() => ({}));
    if (encodable.supported && decodable.supported) return codec;
  }
  return null;
}

/**
 * Where to draw a source in a frame of another shape: as large as fits, centred (letterboxed), never cropped.
 * @param {number} sourceWidth @param {number} sourceHeight @param {number} width @param {number} height
 */
export function containRect(sourceWidth, sourceHeight, width, height) {
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const w = Math.round(sourceWidth * scale);
  const h = Math.round(sourceHeight * scale);
  return { x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), width: w, height: h };
}

/**
 * Turns a camera or screen track into the video that gets recorded, and a preview of how it will look.
 *
 * Chrome's "scaled" tracks still carry full-size frames (only labelled with a smaller display size), and MediaRecorder
 * encodes the full size. So each frame is drawn onto a canvas at the chosen size, at most `fps` times a second. That
 * `output` track is what's recorded. The `previewStream` is the same frames encoded at the recording's bitrate and
 * decoded again, so it shows the recording's size, frame rate and compression. Without WebCodecs, it's `output`.
 *
 * `setSource` swaps the input while `output` stays the same track, so a recording can change camera or screen
 * mid-way (MediaRecorder can't change tracks). A source of another shape is letterboxed.
 * Returns null without MediaStreamTrackProcessor/Generator; callers then use the source as is.
 * @param {MediaStreamTrack} source @param {{width: number, height: number, fps: number, bitrate: number}} options
 */
async function createVideoPipeline(source, { width, height, fps, bitrate }) {
  if (!window.MediaStreamTrackProcessor || !window.MediaStreamTrackGenerator || !window.OffscreenCanvas) return null;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { alpha: false });
  const output = new MediaStreamTrackGenerator({ kind: "video" });
  const outputWriter = output.writable.getWriter();

  const codec = await pickPreviewCodec({ width, height, bitrate, framerate: fps, latencyMode: "realtime" });
  if (source.readyState !== "live") return null;
  /** @type {any} */
  let preview = null;
  let encoder = null;
  let decoder = null;
  let config = null;
  if (codec) {
    preview = new MediaStreamTrackGenerator({ kind: "video" });
    const previewWriter = preview.writable.getWriter();
    decoder = new VideoDecoder({
      output: (frame) => previewWriter.write(frame).catch(() => frame.close()),
      error: (error) => console.warn("Preview decoder", error),
    });
    decoder.configure({ codec });
    config = { codec, width, height, bitrate, framerate: fps, latencyMode: "realtime" };
    encoder = new VideoEncoder({
      output: (chunk) => decoder.state === "configured" && decoder.decode(chunk),
      error: (error) => console.warn("Preview encoder", error),
    });
    encoder.configure(config);
  }

  const interval = 1_000_000 / fps;
  let last = -Infinity;
  let stopped = false;
  let keyFrame = true;
  let count = 0;
  /** @type {ReadableStreamDefaultReader<VideoFrame>|null} */
  let reader = null;

  /** Reads one source until it ends or is swapped out. */
  const pump = async (current) => {
    while (!stopped && current === reader) {
      const { value: frame, done } = await current.read();
      if (done) break;
      // Keep at most `fps` frames a second (timestamps are in microseconds; a new source may restart them).
      if (stopped || current !== reader || (frame.timestamp >= last && frame.timestamp - last < interval * 0.9)) {
        frame.close();
        continue;
      }
      last = frame.timestamp;
      const box = containRect(frame.displayWidth, frame.displayHeight, width, height);
      if (box.width !== width || box.height !== height) context.fillRect(0, 0, width, height);
      context.drawImage(frame, box.x, box.y, box.width, box.height);
      // Timestamps must keep rising across sources, so number frames by the pipeline's own clock.
      const scaled = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
      frame.close();
      // The preview skips frames rather than fall behind; the recording gets every one.
      if (encoder?.state === "configured" && encoder.encodeQueueSize <= 1 && decoder.decodeQueueSize <= 2) {
        encoder.encode(scaled, { keyFrame: keyFrame || count % 300 === 0 });
        keyFrame = false;
        count++;
      }
      await outputWriter.write(scaled);
    }
  };

  /** @param {MediaStreamTrack} track */
  const setSource = (track) => {
    const previous = reader;
    reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    last = -Infinity;
    previous?.cancel().catch(() => {});
    pump(reader).catch((error) => console.warn("Video pipeline source stopped", error));
  };
  setSource(source);

  const pipeline = {
    source,
    width,
    height,
    fps,
    output,
    previewStream: new MediaStream([preview ?? output]),
    /** Feeds another camera or screen into the same output. @param {MediaStreamTrack} track */
    setSource(track) {
      pipeline.source = track;
      setSource(track);
    },
    /** @param {number} bitsPerSecond */
    setBitrate(bitsPerSecond) {
      if (encoder?.state !== "configured") return;
      config = { ...config, bitrate: bitsPerSecond };
      encoder.configure(config);
      keyFrame = true;
    },
    stop() {
      stopped = true;
      reader?.cancel().catch(() => {});
      for (const codecs of [encoder, decoder]) if (codecs && codecs.state !== "closed") codecs.close();
      preview?.stop();
      output.stop();
    },
  };
  return pipeline;
}

/** @param {number} ms */
function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) {
    return (
      String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0")
    );
  }
  return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function loadDirectoryHandle() {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME).objectStore(STORE_NAME).get(DIRECTORY_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

/** @param {FileSystemDirectoryHandle} handle */
async function storeDirectoryHandle(handle) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(handle, DIRECTORY_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** @param {string} text */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    return copied;
  }
}

/** @param {string} title @param {unknown} error */
async function showError(title, error) {
  console.error(title, error);
  const { bootstrapAlert } = await import("https://cdn.jsdelivr.net/npm/bootstrap-alert@1");
  bootstrapAlert({
    title,
    body: error instanceof Error ? error.message : String(error),
    color: "danger",
  });
}

/** @param {string} key */
function loadSetting(key) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/** @param {string} key @param {string} value */
function saveSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Device choice is a convenience; ignore storage failures.
  }
}

async function init() {
  const $ = (selector) => document.querySelector(selector);
  const folderName = $("#folder-name");
  const folderButton = $("#folder-button");
  const modeInputs = [...document.querySelectorAll('input[name="mode"]')];
  const device = $("#device");
  const stagePlaceholder = $("#stage-placeholder");
  const stageHint = $("#stage-hint");
  const cameraRetry = $("#camera-retry");
  const shareStart = $("#share-start");
  const shareControls = $("#share-controls");
  const shareButton = $("#share-button");
  const shareLabel = $("#share-label");
  const shareStop = $("#share-stop");
  const preview = $("#preview");
  const countdown = $("#countdown");
  const canvas = $("#waveform");
  const ctx = canvas.getContext("2d");
  const recordButton = $("#record-button");
  const recordButtonText = recordButton.querySelector(".legend span");
  const recordButtonKey = recordButton.querySelector(".legend kbd");
  const pauseButton = $("#pause-button");
  const pauseButtonText = pauseButton.querySelector(".legend span");
  const pauseIcon = pauseButton.querySelector("i");
  const floatButton = $("#float-button");
  const audioInputs = $("#audio-inputs");
  const micLevel = $("#mic-level");
  const shareLevel = $("#share-level");
  const micLevelLabel = $("#mic-level-label");
  const shareLevelLabel = $("#share-level-label");
  const meterNote = $("#meter-note");
  const timer = $("#timer");
  const recordingStatus = $("#recording-status");
  const peakLabel = $("#peak-db");
  const levelBadge = $("#level-badge");
  const titleInput = $("#title-input");
  const micSelect = $("#mic-select");
  const cameraSelect = $("#camera-select");
  const cameraSelectColumn = $("#camera-select-column");
  const formatSelect = $("#format-select");
  const videoSettingsRow = $("#video-settings");
  const formatSelectColumn = $("#format-select-column");
  const sizeRange = $("#size-range");
  const sizeValue = $("#size-value");
  const fpsRange = $("#fps-range");
  const fpsValue = $("#fps-value");
  const qualityRange = $("#quality-range");
  const qualityValue = $("#quality-value");
  const estimate = $("#estimate");
  const estimateValue = $("#estimate-value");
  const micModeSelect = $("#mic-mode-select");
  const saveFallback = $("#save-fallback");
  const saveFallbackText = $("#save-fallback-text");
  const saveRetry = $("#save-retry");
  const downloadFallback = $("#download-fallback");
  const recordingsList = $("#recordings-list");
  const recordingsEmpty = $("#recordings-empty");
  const recordingsSummary = $("#recordings-summary");
  const refreshButton = $("#refresh-button");
  const reconnectButton = $("#reconnect-button");
  const showAllButton = $("#show-all-button");
  const stage = $(".lcd-stage");
  const confirmDialog = $("#confirm-dialog");
  const confirmMessage = $("#confirm-message");
  const confirmOk = $("#confirm-ok");

  if (!window.showDirectoryPicker || !window.MediaRecorder || !window.AudioContext) {
    recordButton.disabled = true;
    folderButton.disabled = true;
    recordingStatus.textContent = "This tool needs a recent desktop Chrome or Edge browser.";
    recordingStatus.classList.add("warn");
    return;
  }

  /** @type {FileSystemDirectoryHandle|null} */
  let directoryHandle = null;
  /** @type {MediaRecorder|null} */
  let recorder = null;
  /** @type {MediaStream|null} The shared screen, window, or tab. Kept across takes until the user stops sharing. */
  let screenStream = null;
  /** @type {MediaStreamAudioDestinationNode|null} The take's audio: the mic (and shared tab audio), whichever is live. */
  let recordMix = null;
  let micGain = null;
  let shareGain = null;
  /** @type {MediaStreamAudioSourceNode|null} */
  let screenAudioSource = null;
  let sharedTrack = null;
  let shareTrackEvents = null;
  let micTrackEvents = null;
  let shareAnalyser = null;
  let sharedPeak = MIN_DB;
  let micPeak = MIN_DB;
  let lastAudibleAt = 0;
  let floating = null;
  /** The mode the take started in (it names the file); sources can change mid-take. */
  let takeKind = "audio";
  /** @type {AudioContext|null} */
  let audioContext = null;
  /** @type {AnalyserNode|null} */
  let analyser = null;
  /** @type {Float32Array|null} */
  let samples = null;
  /** @type {Blob[]} */
  let chunks = [];
  let recordedBytes = 0;
  /** @type {number[]} */
  let history = [];
  /** @type {string[]} */
  let listUrls = [];
  /** "idle" | "starting" | "countdown" | "recording" | "saving" */
  let phase = "idle";
  let mode = "audio";
  let mimeType = AUDIO_MIME_TYPE;
  let statusLabel = "";
  let showAll = false;
  /** @type {(() => void)|null} */
  let cancelCountdown = null;
  let animationFrame = 0;
  let lastSampleAt = 0;
  let startedAt = 0;
  let startedDate = new Date();
  let pausedAt = 0;
  let totalPaused = 0;
  let stoppedAt = 0;
  let fallbackUrl = "";
  /** @type {{blob: Blob, filename: string, downloadStarted?: boolean}|null} A take awaiting a folder or download. */
  let pendingSave = null;
  /** @type {Promise<any>|null} The WebM duration fixer, loaded when a recording starts so stopping is quick. */
  let durationFixer = null;
  /** @type {MediaStream|null} The camera, owned by cameraPreview. Recording reads from it; it isn't handed over. */
  let cameraStream = null;
  let cameraState = "off";
  /** @type {MediaStream|null} The mic, owned by micPreview. Recording reads from it via the audio graph. */
  let micStream = null;
  /** @type {MediaStreamAudioSourceNode|null} */
  let micSource = null;
  let micState = "off";
  let micMode = MIC_MODES[loadSetting("record-mic-mode")] ? loadSetting("record-mic-mode") : "voice";
  /** @type {number[][]|null} Native sizes of the current camera, or null while unknown. */
  let cameraModes = null;
  /** Size, frame rate and quality per video mode, remembered across visits. */
  const videoSettings = (() => {
    let saved = {};
    try {
      saved = JSON.parse(loadSetting("record-video-settings") || "{}");
    } catch {
      // Ignore a corrupt setting; the defaults apply.
    }
    const valid = (kind, key, value) =>
      key === "quality" ? QUALITIES[value] !== undefined : VIDEO_CHOICES[kind][key].includes(value);
    return Object.fromEntries(
      ["camera", "screen", "studio"].map((kind) => [
        kind,
        Object.fromEntries(
          Object.entries(VIDEO_DEFAULTS[kind]).map(([key, value]) => [
            key,
            valid(kind, key, saved[kind]?.[key]) ? saved[kind][key] : value,
          ]),
        ),
      ]),
    );
  })();
  /** Studio's layout, video shape, and where the bubble and screen window sit, remembered across visits. */
  const studioState = (() => {
    let saved = {};
    try {
      saved = JSON.parse(loadSetting("record-studio") || "{}");
    } catch {
      // Ignore a corrupt setting; the defaults apply.
    }
    return {
      layout: STUDIO_LAYOUTS.some(({ id }) => id === saved.layout) ? saved.layout : "bubble",
      aspect: STUDIO_ASPECTS[saved.aspect] ? saved.aspect : "16:9",
      place: normalizePlace(saved.place),
    };
  })();
  const saveStudio = () => saveSetting("record-studio", JSON.stringify(studioState));
  /** @type {ReturnType<typeof createCompositor>|null} Studio's live composite of screen and camera. */
  let studio = null;
  /** Modes that show the shared screen, and modes that use the camera. */
  const sharesScreen = () => mode === "screen" || mode === "studio";
  const usesCamera = () => mode === "camera" || mode === "studio";

  const idleTitle = () => "Record · " + mode[0].toUpperCase() + mode.slice(1);

  // Shape the stage like the video (camera or shared screen) once its size is known.
  preview.addEventListener("resize", () => {
    if (preview.videoWidth && preview.videoHeight)
      stage.style.setProperty("--aspect", (preview.videoWidth / preview.videoHeight).toFixed(4));
  });

  /** Shows a stream on the stage, or the placeholder when there's none. @param {MediaStream|null} stream */
  const showVideo = (stream) => {
    // Re-assigning the same stream restarts playback, which flickers.
    if (preview.srcObject !== stream) preview.srcObject = stream;
    preview.classList.toggle("d-none", !stream);
    stagePlaceholder.classList.toggle("d-none", !!stream);
  };

  const CAMERA_HINTS = {
    live: "",
    off: "The camera turns off while this tab is hidden.",
    starting: "Turning on the camera… Allow access if the browser asks.",
    busy: "The camera could not start. It may be in use by another app. Retrying automatically.",
    blocked: "Camera access needs your permission.",
    waiting: "Still waiting for camera access.",
    missing: "No camera found. Connect one or pick another camera below.",
  };

  /** Updates the stage placeholder to explain what's (not) on screen. @param {unknown} [error] */
  const renderStageHint = (error) => {
    const camera = mode === "camera";
    stagePlaceholder.querySelector("i").className = "bi bi-" + ({ camera: "camera-video", studio: "person-video3" }[mode] ?? "display");
    stageHint.textContent = camera
      ? (CAMERA_HINTS[cameraState] ??
        "Could not start the camera: " + (error instanceof Error ? error.message : String(error)))
      : mode === "studio"
        ? "Choose a screen, window, or tab. Your camera joins it in the layout you pick below."
        : "Choose a screen, window, or tab to preview it here before you record.";
    stagePlaceholder.dataset.tone = camera && !["off", "starting", "live"].includes(cameraState) ? "warn" : "";
    cameraRetry.classList.toggle("d-none", !camera || ["off", "starting", "live", "blocked", "waiting"].includes(cameraState));
    shareStart.classList.toggle("d-none", !sharesScreen() || !!screenStream);
  };

  /** True if a remembered device ID no longer works, so the default device should be used instead. */
  const isStaleDevice = (error) =>
    error instanceof DOMException && ["OverconstrainedError", "NotFoundError"].includes(error.name);

  const cameraKey = () => cameraSelect.value || "default";

  /** Remembered native sizes per camera, since detecting them takes a couple of seconds. */
  const loadCameraModes = (key) => {
    try {
      const modes = JSON.parse(loadSetting("record-camera-modes:" + key) || "null");
      return Array.isArray(modes) && modes.length ? modes : null;
    } catch {
      return null;
    }
  };

  /** Finds the camera's native sizes by asking for each common size with browser scaling turned off. */
  const detectCameraModes = async (deviceId) => {
    if (!navigator.mediaDevices.getSupportedConstraints?.().resizeMode) return [];
    const modes = [];
    for (const [width, height] of CAMERA_SIZES) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
            width: { exact: width },
            height: { exact: height },
            resizeMode: { exact: "none" },
          },
        });
        stream.getTracks().forEach((track) => track.stop());
        modes.push([width, height]);
      } catch (error) {
        // A size the camera lacks is "overconstrained". Anything else (busy, blocked) means we can't detect now.
        if (error?.name !== "OverconstrainedError") throw error;
      }
    }
    return modes;
  };

  /** Fills the format picker with the camera's native sizes and selects the remembered (or default) one. */
  const renderFormats = () => {
    if (!cameraModes) {
      formatSelect.replaceChildren(new Option("Detecting formats…", ""));
      return;
    }
    const options = sortCameraModes(cameraModes).map(
      ([width, height]) => new Option(`${width}×${height} · ${aspectLabel(width, height)}`, width + "x" + height),
    );
    if (!options.length) options.push(new Option("Auto · 426×240 · 16:9", ""));
    options.push(new Option("Detect formats again", "redetect"));
    formatSelect.replaceChildren(...options);
    const saved = loadSetting("record-camera-format:" + cameraKey());
    const fallback = defaultCameraMode(cameraModes);
    formatSelect.value = options.some((option) => option.value === saved && saved)
      ? saved
      : fallback
        ? fallback.join("x")
        : "";
    renderVideoSettings();
  };

  /** The native size the camera is held at (the chosen format), or Auto's 426×240. */
  const nativeCameraSize = () => {
    // The size the camera actually opened at wins: if another tab holds the camera in another mode, that's the mode.
    const held = cameraStream?.getVideoTracks()[0]?.getSettings();
    if (held?.width && held?.height) return [held.width, held.height];
    const [width, height] = formatSelect.value.split("x").map(Number);
    return width && height ? [width, height] : [426, 240];
  };

  /**
   * The size a recording will be: camera scaled from its native size; screen as a 16:9 screen at the chosen height;
   * studio in the chosen shape, with the chosen short side.
   */
  const recordingSize = (kind) => {
    const { size } = videoSettings[kind];
    if (kind === "studio") return studioSize(studioState.aspect, size);
    const shared = kind === "screen" && screenStream?.getVideoTracks()[0];
    if (shared) return targetFor("screen", shared).size;
    return kind === "camera" ? scaledSize(nativeCameraSize(), size) : [2 * Math.round((size * 16) / 9 / 2), size];
  };

  /** Shows the sliders for the current video mode, and the file size per minute for every mode. */
  const renderVideoSettings = () => {
    const audioBitrate = MIC_MODES[micMode].bitrate;
    const kind = mode === "audio" ? null : mode;
    let videoBitrateEstimate = 0;
    if (kind) {
      const choices = VIDEO_CHOICES[kind];
      const settings = videoSettings[kind];
      const [width, height] = recordingSize(kind);
      sizeRange.max = String(choices.size.length - 1);
      sizeRange.value = String(choices.size.indexOf(settings.size));
      sizeValue.textContent = kind === "camera" ? width + "×" + height : settings.size + "p";
      sizeRange.setAttribute("aria-valuetext", sizeValue.textContent);
      fpsRange.max = String(choices.fps.length - 1);
      fpsRange.value = String(choices.fps.indexOf(settings.fps));
      fpsValue.textContent = settings.fps + " fps";
      fpsRange.setAttribute("aria-valuetext", fpsValue.textContent);
      qualityRange.value = String(settings.quality);
      qualityValue.textContent = QUALITIES[settings.quality].label;
      qualityRange.setAttribute("aria-valuetext", qualityValue.textContent);
      videoBitrateEstimate = videoBitrate(kind, width, height, settings.fps, settings.quality);
    }
    const total = audioBitrate + videoBitrateEstimate;
    estimateValue.textContent = "≈ " + formatPerMinute(total);
    estimate.title =
      (kind ? "Video up to " + videoBitrateEstimate / 1000 + " kbps + audio " : "Audio ") +
      audioBitrate / 1000 +
      " kbps" +
      (kind === "screen" ? ", for a 16:9 screen" : "") +
      ". Real files are often smaller: little motion needs fewer bits.";
  };

  /** Moves a slider and remembers the choice. @param {"size"|"fps"|"quality"} key @param {HTMLInputElement} range */
  const onVideoSlider = (key, range) => {
    if (mode === "audio") return;
    const index = Number(range.value);
    videoSettings[mode][key] = key === "quality" ? index : VIDEO_CHOICES[mode][key][index];
    saveSetting("record-video-settings", JSON.stringify(videoSettings));
    renderVideoSettings();
    // Update the preview so it shows the recording at the new settings.
    if (key === "quality" && stagePipeline)
      stagePipeline.setBitrate(
        videoBitrate(mode, stagePipeline.width, stagePipeline.height, stagePipeline.fps, videoSettings[mode].quality),
      );
    else if (key !== "quality") refreshStage();
  };

  /**
   * Opens the chosen camera at the chosen native size. (The recording is resized from this by createVideoPipeline.)
   * Falls back to the default camera if the remembered one is gone, and to Auto if the size is no longer offered.
   */
  const openCamera = async () => {
    const deviceId = cameraSelect.value;
    // Let Chrome finish releasing a camera this page just stopped, so it can switch to the chosen mode.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const key = cameraKey();
    const idConstraint = deviceId ? { deviceId: { exact: deviceId } } : {};
    cameraModes = loadCameraModes(key);
    if (!cameraModes) {
      renderFormats();
      if (phase === "idle" && mode === "camera") stageHint.textContent = "Finding this camera's native formats…";
      // Let Chrome finish releasing a camera we just stopped, or detection only finds the mode it was in.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const found = await detectCameraModes(deviceId);
      // A camera another tab is using only offers the size it's using, so don't remember a list of one.
      if (found.length > 1) saveSetting("record-camera-modes:" + key, JSON.stringify(found));
      cameraModes = found;
    }
    renderFormats();
    // Studio shows the camera large, so it takes the camera's best mode up to 1080p rather than the chosen format.
    const studioMode = mode === "studio";
    const [width, height] = (studioMode ? studioCameraMode(cameraModes) : formatSelect.value.split("x").map(Number)) ?? [];
    const video =
      width && height
        ? { width: { exact: width }, height: { exact: height }, frameRate: MODES.camera.frameRate }
        : MODES.camera.video;
    let held;
    // Chrome releases a stopped camera asynchronously. Until it has, the camera stays in its old mode and a
    // different size is "overconstrained", so retry a few times before treating the size as unavailable.
    for (const wait of [0, 200, 500, 1000]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        held = await navigator.mediaDevices.getUserMedia({ video: { ...video, ...idConstraint } });
        break;
      } catch (error) {
        const constraint = error?.name === "OverconstrainedError" ? error.constraint : "";
        if (deviceId && (constraint === "deviceId" || error?.name === "NotFoundError")) {
          // The remembered camera is gone: use the default one.
          cameraSelect.value = "";
          saveSetting("record-camera", "");
          return openCamera();
        }
        if (!constraint) throw error;
      }
    }
    // The size isn't available: most likely another tab or app is using the camera in another mode (or a different
    // camera is now the default). Take the camera in whatever native mode it's in, and say so in the format list.
    if (!held)
      held = await navigator.mediaDevices.getUserMedia({
        video: { ...idConstraint, resizeMode: { ideal: "none" }, frameRate: MODES.camera.frameRate },
      });
    const [heldTrack] = held.getVideoTracks();
    const actual = heldTrack.getSettings();
    if (!studioMode && actual.width && actual.height && formatSelect.value !== actual.width + "x" + actual.height) {
      const value = actual.width + "x" + actual.height;
      let option = [...formatSelect.options].find((item) => item.value === value);
      if (!option) {
        option = new Option(`${actual.width}×${actual.height} · ${aspectLabel(actual.width, actual.height)}`, value);
        formatSelect.prepend(option);
      }
      option.textContent += " · in use elsewhere";
      option.title = "The camera is in this mode, probably because another tab or app is using it.";
      formatSelect.value = value;
    }
    return held;
  };

  /** @type {Awaited<ReturnType<typeof createVideoPipeline>>} The video being previewed (and recorded, if recording). */
  let stagePipeline = null;
  let stageSource = null;
  let stageToken = 0;

  /** The recording's size and frame rate for a source track: camera scaled from its native size; screen as shared. */
  const targetFor = (kind, source) => {
    const fps = videoSettings[kind].fps;
    const { width = 1280, height = 720 } = source.getSettings();
    // Camera: a fraction of the size it opened at. Screen: no taller than the chosen height (getDisplayMedia is asked
    // for that too, but its frames may still be full size). Both keep their shape.
    const scale = kind === "camera" ? videoSettings.camera.size : Math.min(1, videoSettings.screen.size / height);
    return { size: scaledSize([width, height], scale), fps };
  };

  /**
   * Shows a camera or screen track on the stage as it will be recorded (see createVideoPipeline), rebuilding the
   * pipeline when the source, size or frame rate changed. Passing null clears the stage.
   * @param {MediaStreamTrack|null} source @param {"camera"|"screen"} kind
   */
  const setStage = async (source, kind) => {
    const target = source ? targetFor(kind, source) : null;
    const same =
      stagePipeline &&
      stageSource === source &&
      stagePipeline.width === target?.size[0] &&
      stagePipeline.height === target?.size[1] &&
      stagePipeline.fps === target?.fps;
    if (same || (!stagePipeline && !source && stageSource === null)) return;
    const token = ++stageToken;
    stagePipeline?.stop();
    stagePipeline = null;
    stageSource = source;
    if (!source) return showVideo(null);
    const [width, height] = target.size;
    const bitrate = videoBitrate(kind, width, height, target.fps, videoSettings[kind].quality);
    const pipeline = await createVideoPipeline(source, { width, height, fps: target.fps, bitrate }).catch((error) => {
      console.warn("Showing the video without resizing", error);
      return null;
    });
    if (token !== stageToken) return pipeline?.stop();
    stagePipeline = pipeline;
    showVideo(pipeline ? pipeline.previewStream : new MediaStream([source]));
  };

  /** The current mode's video source: the camera, or the shared screen. */
  const currentVideoTrack = () =>
    mode === "camera"
      ? (cameraStream?.getVideoTracks()[0] ?? null)
      : mode === "screen"
        ? (screenStream?.getVideoTracks()[0] ?? null)
        : null;

  /**
   * Points the stage at the current mode's source. Mid-take, the recording's size is fixed, so a new source (another
   * camera, screen, or mode) is fed into the same pipeline instead, letterboxed if its shape differs.
   */
  const refreshStage = () => {
    if (mode === "studio") return refreshStudio();
    // Leaving Studio (only possible between takes) ends its composite.
    if (studio) stopStudio();
    const track = currentVideoTrack();
    if (phase === "idle" || !stagePipeline) return setStage(track, mode === "screen" ? "screen" : "camera");
    if (track && stagePipeline.source !== track) stagePipeline.setSource(track);
  };

  const studioSurface = $("#studio-surface");
  const studioControls = $("#studio-controls");
  const aspectSelect = $("#aspect-select");
  const layoutInputs = [...document.querySelectorAll('input[name="studio-layout"]')];

  /**
   * Shows Studio's composite on the stage, feeding it the current screen and camera. The preview is the recording
   * itself (not re-encoded like the camera and screen previews): at Studio's bitrates, compression isn't the worry.
   * Between takes, a new size or frame rate rebuilds the composite; mid-take, sources come and go in the same one.
   */
  const refreshStudio = () => {
    const [width, height] = recordingSize("studio");
    const { fps } = videoSettings.studio;
    if (phase === "idle" && studio && (studio.width !== width || studio.height !== height || studio.fps !== fps))
      stopStudio();
    if (!studio) {
      setStage(null, "screen");
      studio = createCompositor({ width, height, fps, layout: studioState.layout, place: studioState.place });
      stage.style.setProperty("--aspect", (width / height).toFixed(4));
    }
    const screen = screenStream?.getVideoTracks()[0] ?? null;
    // A share started in Screen mode runs at 15 fps; Studio wants smooth pointer movement.
    if (screen && (screen.getSettings().frameRate ?? fps) < fps)
      screen.applyConstraints({ frameRate: { ideal: fps, max: fps } }).catch(() => {});
    studio.setSource("screen", screen);
    studio.setSource("camera", cameraStream?.getVideoTracks()[0] ?? null);
    const empty = !screen && !cameraStream;
    showVideo(empty ? null : studio.stream);
    studioSurface.hidden = empty;
    studioHandles.render();
  };

  const stopStudio = () => {
    studio?.stop();
    studio = null;
    studioSurface.hidden = true;
  };

  const studioHandles = attachStudioHandles({
    surface: studioSurface,
    box: $("#studio-box"),
    frameSize: () => (studio ? [studio.width, studio.height] : recordingSize("studio")),
    getRects: () => studio?.targets() ?? null,
    getPlace: () => studioState.place,
    onPlace: (place, done) => {
      studioState.place = place;
      studio?.setPlace(place);
      if (done) saveStudio();
    },
  });

  /** Switches Studio's layout, now or mid-take. @param {string} id */
  const setStudioLayout = (id) => {
    if (!STUDIO_LAYOUTS.some((layout) => layout.id === id)) return;
    studioState.layout = id;
    saveStudio();
    studio?.setLayout(id);
    layoutInputs.forEach((input) => (input.checked = input.value === id));
    studioHandles.render();
    updateFloating();
  };

  /** Steps through the layouts, e.g. from the next/previous-track media keys. @param {number} step */
  const cycleLayout = (step) => {
    const index = STUDIO_LAYOUTS.findIndex(({ id }) => id === studioState.layout);
    setStudioLayout(STUDIO_LAYOUTS[(index + step + STUDIO_LAYOUTS.length) % STUDIO_LAYOUTS.length].id);
  };

  const trackIsAudible = (track) => track?.readyState === "live" && track.enabled && !track.muted;

  const updateMixGains = () => {
    if (!recordMix) return;
    const both = trackIsAudible(micStream?.getAudioTracks()[0]) && trackIsAudible(sharedTrack);
    // Two in-phase full-scale inputs can sum to +6 dBFS. Leave that headroom only while both are live.
    const gain = both ? 0.5 : 1;
    micGain.gain.value = gain;
    shareGain.gain.value = gain;
  };

  const watchAudioTrack = (track, onChange) => {
    const events = new AbortController();
    for (const event of ["mute", "unmute", "ended"])
      track?.addEventListener(event, onChange, { signal: events.signal });
    return events;
  };

  /** Follow actual tracks, including changes that the native tab switcher makes without a new picker call. */
  const connectScreenAudio = () => {
    const track = sharesScreen() ? screenStream?.getAudioTracks().find((item) => item.readyState === "live") : null;
    if ((track ?? null) === sharedTrack) return;
    screenAudioSource?.disconnect();
    shareTrackEvents?.abort();
    screenAudioSource = null;
    sharedTrack = track ?? null;
    sharedPeak = MIN_DB;
    if (sharedTrack) {
      shareTrackEvents = watchAudioTrack(sharedTrack, () => {
        sharedPeak = MIN_DB;
        connectScreenAudio();
        updateMixGains();
        renderAudioInputs();
      });
      ensureAudioContext();
      screenAudioSource = audioContext.createMediaStreamSource(new MediaStream([sharedTrack]));
      screenAudioSource.connect(shareAnalyser);
      if (shareGain) screenAudioSource.connect(shareGain);
      startAnimation();
    }
    updateMixGains();
    renderAudioInputs();
  };

  const SURFACES = { monitor: "Screen", window: "Window", browser: "Tab" };

  const renderShare = () => {
    const surface = screenStream?.getVideoTracks()[0]?.getSettings().displaySurface;
    shareLabel.textContent = screenStream ? (SURFACES[surface] ?? "Screen") + " · Change…" : "Choose what to share…";
    shareStop.hidden = !screenStream || phase !== "idle";
    renderStageHint();
  };

  /** Shows the screen picker and makes the choice the screen source, replacing any earlier share. */
  const shareScreen = async () => {
    // Studio records at up to 30 fps, so a moving pointer looks smooth; Screen mode records at most 15.
    const rate = mode === "studio" ? videoSettings.studio.fps : 15;
    const stream = await navigator.mediaDevices.getDisplayMedia({
      // Full resolution: the pipeline scales to the chosen size, so the size can change without sharing again.
      video: { frameRate: { ideal: rate, max: rate } },
      audio: true,
      systemAudio: "include",
      windowAudio: "window",
      audioSelection: "preferred",
      selfBrowserSurface: "exclude",
      // Lets Chrome offer "Share this tab instead" while sharing.
      surfaceSwitching: "include",
    });
    const [track] = stream.getVideoTracks();
    track.contentHint = MODES.screen.contentHint;
    track.addEventListener("ended", () => onScreenEnded(stream));
    const previous = screenStream;
    screenStream = stream;
    for (const event of ["addtrack", "removetrack"]) stream.addEventListener(event, connectScreenAudio);
    previous?.getTracks().forEach((item) => item.stop());
    connectScreenAudio();
    renderShare();
    renderVideoSettings();
    refreshStage();
  };

  const stopScreenShare = () => {
    if (!screenStream) return;
    screenStream.getTracks().forEach((track) => track.stop());
    screenStream = null;
    connectScreenAudio();
    renderShare();
    if (sharesScreen()) refreshStage();
  };

  /** The browser's "Stop sharing" bar: ends a take that's showing the screen, as it always has. */
  const onScreenEnded = (stream) => {
    if (stream !== screenStream) return;
    if (sharesScreen() && phase === "countdown") cancelCountdown?.();
    else if (sharesScreen() && phase === "recording") stopRecording();
    stopScreenShare();
  };

  /** Shares, reporting anything but a cancelled picker. */
  const shareScreenFromClick = () =>
    shareScreen().catch((error) => {
      if (!(error instanceof DOMException && ["NotAllowedError", "AbortError"].includes(error.name)))
        showError("Could not share the screen", error);
    });

  const cameraPreview = createLivePreview({
    open: openCamera,
    onState: (state, stream, error) => {
      cameraState = state;
      cameraStream = stream;
      if (state === "live") populateDevices().catch((error) => console.warn("Could not list devices", error));
      // Mid-take, a camera that's restarting leaves the recording on its last frame until it's back.
      // In Studio, a camera that drops out leaves the layout (screen only) until it's back.
      if (mode === "studio" || (mode === "camera" && (stream || phase === "idle"))) refreshStage();
      renderStageHint(error);
      cameraRecovery(state);
    },
  });

  const ensureAudioContext = () => {
    if (!audioContext || audioContext.state === "closed") {
      audioContext = new AudioContext();
      // Chrome may keep page audio suspended until the first click or key press after a reload.
      audioContext.addEventListener("statechange", updateMeterNote);
      analyser = audioContext.createAnalyser();
      // 4096 samples ≈85 ms at 48 kHz. Sampling every 50 ms overlaps windows,
      // making short clipping peaks much less likely to fall between measurements.
      analyser.fftSize = 4096;
      shareAnalyser = audioContext.createAnalyser();
      shareAnalyser.fftSize = analyser.fftSize;
      samples = new Float32Array(analyser.fftSize);
    }
    // Chrome lets a capturing page start audio without a click, but resume() just in case.
    audioContext.resume().catch(() => {});
    updateMeterNote();
  };

  /** Connects the mic meter and, during a take, the mic's input to the stable audio mix. */
  const attachMeter = (stream) => {
    if (stream === micStream) return;
    micSource?.disconnect();
    micTrackEvents?.abort();
    micSource = null;
    micStream = stream;
    history = [];
    micPeak = MIN_DB;
    updateMixGains();
    renderAudioInputs();
    if (!stream) return;
    micTrackEvents = watchAudioTrack(stream.getAudioTracks()[0], () => {
      micPeak = MIN_DB;
      history = [];
      updateMixGains();
      renderAudioInputs();
      updateLevel();
    });
    ensureAudioContext();
    micSource = audioContext.createMediaStreamSource(stream);
    micSource.connect(analyser);
    // Mid-take, a newly chosen mic goes straight into the recording.
    if (micGain) micSource.connect(micGain);
    startAnimation();
  };

  const MIC_BADGES = {
    off: ["Mic off", "The microphone turns off while this tab is hidden."],
    starting: ["Mic…", "Turning on the microphone. Allow access if the browser asks."],
    busy: ["Mic busy", "The microphone could not start. It may be in use by another app. Retrying."],
    blocked: ["Mic access needed", "See the microphone permission controls below."],
    waiting: ["Mic waiting", "Still waiting for microphone access."],
    missing: ["No mic", "No microphone found."],
    error: ["Mic error", "Could not start the microphone."],
  };

  /** Lists the mic modes this mic supports. @param {string[]} available */
  const renderMicModes = (available) => {
    micModeSelect.replaceChildren(
      ...available.map((id) => Object.assign(new Option(MIC_MODES[id].label, id), { title: MIC_MODES[id].title })),
    );
    micModeSelect.value = micMode;
    micModeSelect.title = MIC_MODES[micMode].title;
  };

  // The mic stays open while the tab is visible so the meter shows your level before you record.
  const micPreview = createLivePreview({
    open: () => getMicrophone(micSelect.value),
    onState: (state, stream) => {
      micState = state;
      if (stream) {
        const available = micModesFor(stream.getAudioTracks()[0]?.getCapabilities?.());
        if (!available.includes(micMode)) {
          // This mic can't do the remembered mode (e.g. stereo on a mono mic): use voice.
          micMode = "voice";
          setTimeout(() => micPreview.restart());
        }
        renderMicModes(available);
      }
      attachMeter(stream);
      updateLevel();
      micRecovery(state);
    },
  });

  /** Native elements recover a previous denial. Reopen through the existing path to keep the selected format. */
  const permissionRecovery = (row, kind, preview) => {
    const tag = document.createElement(kind);
    const native = typeof tag.setConstraints === "function" ? tag : document.createElement("usermedia");
    const supported = typeof native.setConstraints === "function";
    if (supported) {
      if (native !== tag) native.setConstraints({ [kind === "camera" ? "video" : "audio"]: true });
      else native.setConstraints({});
      native.addEventListener("stream", () => {
        native.stream?.getTracks().forEach((track) => track.stop());
        preview.restart();
      });
      native.addEventListener("cancel", () => {
        row.firstElementChild.textContent = "Permission prompt dismissed. Try again when ready.";
      });
      native.addEventListener("error", () => {
        if (["busy", "missing"].includes(mediaErrorKind(native.error))) preview.restart();
      });
    }
    const retry = document.createElement("button");
    retry.className = "chip-button";
    retry.type = "button";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => preview.restart());
    return (state) => {
      row.hidden =
        (kind === "camera" && !usesCamera()) ||
        !["blocked", "waiting", ...(kind === "microphone" ? ["busy", "missing", "error"] : [])].includes(state);
      if (row.hidden) return;
      const permission = state === "blocked" || state === "waiting";
      row.lastElementChild.replaceChildren(permission && supported ? native : retry);
      row.firstElementChild.textContent = permission
        ? (kind === "camera" ? "Camera" : "Microphone") + (state === "waiting" ? " access is still pending. " : " access needs permission. ") +
          (supported ? "Use the browser control below. If it stays blocked, check site settings." : "Check site settings in the address bar, then try again.")
        : { busy: "The microphone may be in use. Retrying automatically.", missing: "No microphone found. Connect one or pick another.", error: "Could not start the microphone." }[state];
    };
  };
  const micRecovery = permissionRecovery($("#mic-recovery"), "microphone", micPreview);
  const cameraRecovery = permissionRecovery($("#camera-recovery"), "camera", cameraPreview);

  // Hold the camera and mic while this tab is visible, even if another window is in front, and always during a take.
  // A hidden, idle tab releases them for other apps; showing it again reopens them, retrying until they're free.
  const syncPreview = () => {
    const active = document.visibilityState === "visible" || phase !== "idle";
    micPreview.set(active);
    cameraPreview.set(usesCamera() && active);
  };

  /** Asks for confirmation in an in-page dialog. Resolves true only if the user picks the confirm button. */
  const confirmAction = (message, okLabel) =>
    new Promise((resolve) => {
      confirmMessage.textContent = message;
      confirmOk.textContent = okLabel;
      confirmDialog.returnValue = "";
      confirmDialog.addEventListener("close", () => resolve(confirmDialog.returnValue === "ok"), { once: true });
      confirmDialog.showModal();
    });

  const setMode = (value) => {
    const previous = mode;
    mode = MODES[value] ? value : "audio";
    modeInputs.forEach((input) => (input.checked = input.value === mode));
    device.dataset.mode = mode;
    cameraSelectColumn.hidden = !usesCamera();
    formatSelectColumn.hidden = mode !== "camera";
    videoSettingsRow.hidden = mode === "audio";
    studioControls.hidden = mode !== "studio";
    renderVideoSettings();
    shareControls.hidden = !sharesScreen();
    if (phase === "idle") document.title = idleTitle();
    window.history.replaceState(null, "", "#?mode=" + mode);
    // Leaving the screen modes while idle ends the share, so the browser's "sharing" bar doesn't linger.
    if (!sharesScreen() && phase === "idle") stopScreenShare();
    syncPreview();
    // Camera mode holds the camera at the chosen format, Studio at its best mode: switching reopens it.
    if (previous !== mode && [previous, mode].every((item) => item === "camera" || item === "studio"))
      cameraPreview.restart();
    cameraRecovery(cameraState);
    connectScreenAudio();
    renderAudioInputs();
    refreshStage();
    renderShare();
  };

  const updateFolderUi = async () => {
    if (!directoryHandle) {
      folderName.textContent = "Choose folder";
      folderButton.dataset.tone = "off";
      folderButton.title = "Choose the folder recordings are saved in. If you don't, you'll be asked when you stop.";
      return;
    }
    const name = directoryHandle.name || "Selected folder";
    folderName.textContent = name;
    const granted = (await directoryHandle.queryPermission({ mode: "readwrite" })) === "granted";
    folderButton.dataset.tone = granted ? "ready" : "warn";
    folderButton.title = granted
      ? "Recordings are saved in “" + name + "”. Click to change."
      : "The browser will ask you to allow saving to “" + name + "” again when you stop a recording. Click to change.";
  };

  const chooseDirectory = async () => {
    const handle = await window.showDirectoryPicker({ id: "recordings", mode: "readwrite" });
    await storeDirectoryHandle(handle);
    directoryHandle = handle;
    await updateFolderUi();
    await renderRecordings();
    return handle;
  };

  /**
   * Returns a folder we may write to, asking for permission (or a folder) if needed.
   * Both prompts need a recent click or key press, so this is called the moment the user stops a recording.
   */
  const writableDirectory = async () => {
    if (!directoryHandle) return chooseDirectory();
    let permission = await directoryHandle.queryPermission({ mode: "readwrite" });
    if (permission === "prompt") {
      recordingStatus.textContent = "Allow saving to “" + directoryHandle.name + "” in the browser's prompt…";
      permission = await directoryHandle.requestPermission({ mode: "readwrite" });
    }
    if (permission !== "granted") throw new DOMException("Folder permission was not granted.", "NotAllowedError");
    return directoryHandle;
  };

  /** Shows the unsaved take with ways to save it: pick a folder, or download it. @param {string} message */
  const showPendingSave = (message) => {
    if (!pendingSave) return;
    if (fallbackUrl) URL.revokeObjectURL(fallbackUrl);
    fallbackUrl = URL.createObjectURL(pendingSave.blob);
    downloadFallback.href = fallbackUrl;
    downloadFallback.download = pendingSave.filename;
    saveFallbackText.textContent = message;
    saveFallback.classList.remove("d-none");
    if (phase === "idle") recordingStatus.textContent = "Not saved yet: " + pendingSave.filename;
    updateFloating();
  };

  /**
   * Writes a finished take to the folder. If that can't happen (no folder, permission refused, prompt never shown),
   * the take is kept in memory and the user can save it to a folder or download it.
   * @param {Blob} blob @param {string} filename @param {Promise<FileSystemDirectoryHandle>} directory
   */
  const saveRecording = async (blob, filename, directory) => {
    const take = (pendingSave = { blob, filename });
    recordButton.disabled = true;
    updateFloating();
    // If no browser prompt appears (or the user misses it), don't leave them stuck on "Saving…".
    const slow = setTimeout(
      () => showPendingSave("Still waiting to save. If no browser prompt appeared, save it here instead:"),
      4000,
    );
    try {
      const folder = await directory;
      // A later "Save to folder…" may have saved this take already.
      if (pendingSave !== take) return;
      const file = await folder.getFileHandle(filename, { create: true });
      const writable = await file.createWritable();
      await writable.write(blob);
      await writable.close();
      if (pendingSave !== take) return;
      pendingSave = null;
      saveFallback.classList.add("d-none");
      recordButton.disabled = false;
      await updateFolderUi();
      if (phase === "idle") recordingStatus.textContent = "Saved " + filename + " · " + formatBytes(blob.size);
      updateFloating();
      await renderRecordings(filename);
    } catch (error) {
      if (pendingSave !== take) return;
      console.warn("Could not save recording", error);
      // Cancelled picker, refused permission, or no recent click (e.g. stopped from the browser's "Stop sharing" bar).
      const cancelled =
        error instanceof DOMException && ["AbortError", "NotAllowedError", "SecurityError"].includes(error.name);
      showPendingSave(
        cancelled
          ? "Not saved yet. Choose a folder to save it in, or download it."
          : "Couldn't save to the folder (" + (error instanceof Error ? error.message : String(error)) + ").",
      );
    } finally {
      clearTimeout(slow);
    }
  };

  const resizeCanvas = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  };

  const drawWaveform = () => {
    resizeCanvas();
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.width;
    const height = canvas.height;
    const mid = height / 2;
    const maxHalfHeight = height * 0.44;
    const gap = 2 * dpr;
    const barWidth = Math.max(1 * dpr, width / HISTORY_POINTS - gap);
    // Read colours from the canvas so the display can override them for its dark background.
    const style = getComputedStyle(canvas);
    const colors = {
      secondary: style.getPropertyValue("--bs-secondary-color").trim() || "#6c757d",
      info: style.getPropertyValue("--bs-info").trim() || "#0dcaf0",
      success: style.getPropertyValue("--bs-success").trim() || "#198754",
      warning: style.getPropertyValue("--bs-warning").trim() || "#ffc107",
      danger: style.getPropertyValue("--bs-danger").trim() || "#dc3545",
    };

    ctx.clearRect(0, 0, width, height);
    // Full colour only while the take is recording; dimmed while idle or paused, when the meter is just a mic check.
    ctx.globalAlpha = recorder?.state === "recording" ? 1 : 0.35;
    const start = Math.max(0, HISTORY_POINTS - history.length);
    history.forEach((db, index) => {
      const level = classifyLevel(db);
      const normalized = Math.max(0.025, Math.min(1, (db - MIN_DB) / -MIN_DB));
      const barHeight = normalized * maxHalfHeight;
      const x = (start + index) * (width / HISTORY_POINTS) + gap / 2;
      ctx.fillStyle = colors[level.color];
      ctx.beginPath();
      ctx.roundRect(x, mid - barHeight, barWidth, barHeight * 2, barWidth / 2);
      ctx.fill();
    });
  };

  const updateLevel = () => {
    if (!history.length) {
      const [label, hint] = (micState !== "live" && MIC_BADGES[micState]) || ["Ready", ""];
      peakLabel.textContent = "— dBFS";
      levelBadge.textContent = label;
      levelBadge.dataset.level = ["busy", "blocked", "missing", "error"].includes(micState) ? "warning" : "secondary";
      levelBadge.title = hint || "Target −18 to −6 dBFS";
      return;
    }
    levelBadge.title = "Target −18 to −6 dBFS";
    const recent = history.slice(-Math.round(1000 / SAMPLE_MS));
    const db = Math.max(...recent);
    const level = classifyLevel(db);
    peakLabel.textContent = Math.round(db) + " dBFS";
    levelBadge.textContent = level.label;
    levelBadge.dataset.level = level.color;
  };

  /** Keep the controls truthful even when an attached track is temporarily muted. */
  const renderAudioInputs = () => {
    const micTrack = micStream?.getAudioTracks()[0];
    const share = sharesScreen();
    const surface = screenStream?.getVideoTracks()[0]?.getSettings().displaySurface;
    // Older pickers can return system audio with window video. Avoid inferring the audio scope from video alone.
    const sharedLabel = surface === "browser" ? "Tab audio" : "Shared audio";
    const render = (label, meter, name, track, peak, off) => {
      const live = trackIsAudible(track);
      const text = name + (live ? " on" : track?.readyState === "live" ? " muted" : off);
      if (label.textContent !== text) label.textContent = text;
      meter.value = live ? peak : MIN_DB;
    };
    audioInputs.hidden = !share;
    render(micLevelLabel, micLevel, "Mic", micTrack, micPeak, " off");
    render(shareLevelLabel, shareLevel, sharedLabel, sharedTrack, sharedPeak, " off");
    if (floating) {
      render(floating.micLabel, floating.mic, "Mic", micTrack, micPeak, " off");
      render(floating.shareLabel, floating.share, sharedLabel, sharedTrack, sharedPeak, " off");
      floating.sharedRow.hidden = !share;
    }
  };

  const elapsedMs = (now = performance.now()) => {
    if (!startedAt) return 0;
    const end = stoppedAt || pausedAt || now;
    return end - startedAt - totalPaused;
  };

  const updateStatus = (now = performance.now()) => {
    if (!recorder) return;
    const paused = recorder.state === "paused";
    const silent = !paused && now - lastAudibleAt >= SILENT_MS;
    recordingStatus.classList.toggle("warn", silent);
    recordingStatus.textContent = paused
      ? "Paused · " + formatBytes(recordedBytes)
      : silent
        ? "No audio signal for 3s. Check the input levels."
        : statusLabel + " · " + formatBytes(recordedBytes);
  };

  const updateMeters = (now) => {
    if (now - lastSampleAt < SAMPLE_MS) return;
    lastSampleAt = now;
    connectScreenAudio();
    updateMixGains();
    // Keep metering while idle or paused, so you can check your level before (re)starting.
    const sample = (node, track) => {
      if (!trackIsAudible(track) || audioContext?.state !== "running") return MIN_DB;
      node.getFloatTimeDomainData(samples);
      return peakDb(samples);
    };
    micPeak = sample(analyser, micStream?.getAudioTracks()[0]);
    sharedPeak = sample(shareAnalyser, sharedTrack);
    if (micSource) {
      history.push(micPeak);
      if (history.length > HISTORY_POINTS) history.shift();
      updateLevel();
    }
    if (Math.max(micPeak, sharedPeak) >= SILENT_DB || recorder?.state === "paused") lastAudibleAt = now;
    renderAudioInputs();
    if (phase === "recording") updateStatus(now);
  };

  const animate = (now) => {
    if (!micStream && !screenStream && !recorder) {
      animationFrame = 0;
      drawWaveform();
      return;
    }
    updateMeters(now);
    // The bubble's outline follows the composite once the screen's shape is known.
    if (studio) studioHandles.render();
    if (recorder) {
      const time = formatDuration(elapsedMs(now));
      timer.textContent = time;
      // Show state in the tab title so a recording running in a background tab isn't forgotten.
      const title = (recorder.state === "paused" ? "❚❚ " : "● ") + time + " · Record";
      if (document.title !== title) document.title = title;
    }
    drawWaveform();
    animationFrame = requestAnimationFrame(animate);
  };

  const startAnimation = () => {
    if (!animationFrame) animationFrame = requestAnimationFrame(animate);
  };

  /** Ends the take's audio mix. The camera, mic, and screen stay on for the preview. */
  const cleanupMedia = async () => {
    countdown.classList.add("d-none");
    if (micSource && micGain) micSource.disconnect(micGain);
    if (screenAudioSource && shareGain) screenAudioSource.disconnect(shareGain);
    micGain?.disconnect();
    shareGain?.disconnect();
    micGain = shareGain = null;
    recordMix?.stream.getTracks().forEach((track) => track.stop());
    recordMix = null;
  };

  const resetRecorderUi = (status = "Ready to record.") => {
    history = [];
    startedAt = 0;
    pausedAt = 0;
    totalPaused = 0;
    stoppedAt = 0;
    recordedBytes = 0;
    timer.textContent = "00:00";
    document.title = idleTitle();
    recordingStatus.classList.remove("warn");
    updateLevel();
    drawWaveform();
    recordingStatus.textContent = status;
  };

  /** Says plainly whether the meter is showing a take or just the mic, and if it's waiting for a click to start. */
  const updateMeterNote = () => {
    const state = device.dataset.state;
    meterNote.textContent =
      state === "idle" && (micStream || sharedTrack) && audioContext?.state === "suspended"
        ? "Not recording · click to show level"
        : ({
            idle: "Not recording",
            starting: "Starting…",
            countdown: "Get ready",
            paused: "Paused",
            saving: "Saving…",
          }[state] ?? "");
  };

  /** Derives every control's enabled state, and the device's data-state (which drives the CSS), from `phase`. */
  const syncUi = () => {
    const state = phase === "recording" && recorder?.state === "paused" ? "paused" : phase;
    device.dataset.state = state;
    // One key starts, stops, or (during the countdown) cancels, like most recorders.
    const [label, key, title] =
      phase === "recording"
        ? ["Stop", "S", "Stop and save (S)"]
        : phase === "countdown"
          ? ["Cancel", "Esc", "Cancel before recording starts (Esc)"]
          : ["Record", "R", "Start recording (R)"];
    recordButtonText.textContent = label;
    recordButtonKey.textContent = key;
    recordButton.title = title;
    recordButton.disabled = (pendingSave && !pendingSave.downloadStarted) || !["idle", "recording", "countdown"].includes(phase);
    pauseButton.hidden = phase !== "recording";
    // Open the floating controls before recording, so you needn't come back to this tab to reach them.
    floatButton.hidden = !["idle", "recording"].includes(phase) || !window.documentPictureInPicture;
    updateFloating();
    // Says plainly whether the meter is showing a take or just the mic.
    updateMeterNote();
    // Size, frame rate, quality and mic mode set up the encoder, so they're fixed for a take. Sources aren't:
    // the mic, camera, format, shared screen, and camera ↔ screen can change while recording or paused.
    // Studio's layout isn't: that's the point of it.
    for (const control of [folderButton, micModeSelect, sizeRange, fpsRange, qualityRange, aspectSelect])
      control.disabled = phase !== "idle";
    const changeable = phase === "idle" || phase === "recording";
    for (const control of [micSelect, cameraSelect, formatSelect, shareButton]) control.disabled = !changeable;
    const videoTake = takeKind !== "audio";
    // Mid-take, camera and screen takes can swap sources. Studio has its own composite, so it can't swap with them.
    for (const input of modeInputs)
      input.disabled =
        phase === "idle"
          ? false
          : phase !== "recording" ||
            !videoTake ||
            input.value === "audio" ||
            (input.value === "studio") !== (takeKind === "studio");
    syncPreview();
    renderShare();
    if (phase === "idle") refreshStage();
  };

  const updateFloating = (now = performance.now()) => {
    if (!floating) return;
    const { status, controls, record, pause, stop, layouts, recovery, download } = floating;
    const paused = recorder?.state === "paused";
    const recording = phase === "recording";
    const waiting = !saveFallback.classList.contains("d-none");
    const text = recording
      ? (paused ? "Paused" : "Recording") + " · " + formatDuration(elapsedMs(now))
      : phase === "countdown" ? "Starting in " + countdown.textContent + "…"
        : waiting ? "Take ready to save" : phase === "saving" || pendingSave ? "Saving…"
        : recordingStatus.textContent.startsWith("Saved ") ? "Saved" : "Ready";
    if (status.textContent !== text) status.textContent = text;
    if (pause.textContent !== (paused ? "Resume" : "Pause")) pause.textContent = paused ? "Resume" : "Pause";
    controls.hidden = !recording && phase !== "idle";
    record.hidden = recording;
    record.disabled = recordButton.disabled;
    pause.hidden = stop.hidden = !recording;
    layouts.hidden = mode !== "studio";
    for (const button of layouts.children) button.setAttribute("aria-pressed", String(button.dataset.layout === studioState.layout));
    recovery.hidden = !waiting;
    if (waiting && download.href !== downloadFallback.href) {
      download.href = downloadFallback.href;
      download.download = downloadFallback.download;
    }
  };

  const openFloating = async () => {
    if (floating) return;
    // Room for Studio's layout buttons when they're shown.
    const win = await window.documentPictureInPicture.requestWindow({ width: 300, height: mode === "studio" ? 220 : 170 });
    const doc = win.document;
    doc.title = "Record controls";
    doc.documentElement.dataset.bsTheme = document.documentElement.dataset.bsTheme || "light";
    const sheet = doc.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = new URL("style.css", location.href).href;
    doc.head.append(sheet);
    doc.body.className = "floating-recorder";
    doc.body.append(doc.importNode($("#float-template").content, true));
    const el = (selector) => doc.querySelector(selector);
    const controller = {
      status: el("output"), controls: el(".float-controls"), pause: el("#float-pause"),
      record: el("#float-record"), stop: el("#float-stop"), layouts: el(".float-layouts"),
      recovery: el(".float-save"), download: el("#float-download"),
      mic: el("#float-mic"), share: el("#float-share"),
      micLabel: el("#float-mic-label"), shareLabel: el("#float-share-label"), sharedRow: el("#float-shared-row"),
    };
    floating = controller;
    controller.pause.addEventListener("click", togglePause);
    // A real PiP click propagates activation to the opener. Don't call window.focus() first: it consumes it.
    el("#float-stop").addEventListener("click", stopRecording);
    controller.record.addEventListener("click", startRecording);
    controller.layouts.replaceChildren(
      ...STUDIO_LAYOUTS.map(({ id, label, title }, index) => {
        const button = Object.assign(doc.createElement("button"), { type: "button", textContent: label, title: `${title} (${index + 1})` });
        button.dataset.layout = id;
        return button;
      }),
    );
    controller.layouts.addEventListener("click", (event) => {
      const button = /** @type {HTMLElement} */ (event.target).closest("button");
      if (button) setStudioLayout(button.dataset.layout);
    });
    // Number keys switch layouts here too, when this window has focus.
    doc.addEventListener("keydown", (event) => {
      const layout = STUDIO_LAYOUTS[Number(event.key) - 1];
      if (layout && mode === "studio") setStudioLayout(layout.id);
    });
    el("#float-save").addEventListener("click", retrySave);
    controller.download.addEventListener("click", finishDownload);
    win.addEventListener("pagehide", () => {
      if (floating === controller) floating = null;
    }, { once: true });
    const tick = () => {
      if (floating !== controller || win.closed) return;
      // The opener's animation frames stop when its tab is hidden. Sample from the visible controller.
      const now = performance.now();
      updateMeters(now);
      updateFloating(now);
      win.requestAnimationFrame(tick);
    };
    renderAudioInputs();
    tick();
  };

  const populateDevices = async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    for (const [select, kind, label, key] of [
      [micSelect, "audioinput", "Microphone", "record-mic"],
      [cameraSelect, "videoinput", "Camera", "record-camera"],
    ]) {
      const options = devices
        .filter((device) => device.kind === kind && device.deviceId)
        .map((device, index) => new Option(device.label || label + " " + (index + 1), device.deviceId));
      select.replaceChildren(new Option("Default " + label.toLowerCase(), ""), ...options);
      const saved = loadSetting(key);
      select.value = options.some((option) => option.value === saved) ? saved : "";
    }
  };

  /** Opens the mic in the chosen mode (see MIC_MODES). @param {string} deviceId */
  const getMicrophone = async (deviceId) => {
    const { processing, channels } = MIC_MODES[micMode];
    const constraints = {
      echoCancellation: processing,
      noiseSuppression: processing,
      // Off even for voice, so the level meter shows what's actually recorded.
      autoGainControl: false,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    };
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...constraints, channelCount: { exact: channels } },
      });
    } catch (error) {
      if (error?.name !== "OverconstrainedError") throw error;
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...constraints, channelCount: { ideal: channels } },
        });
      } catch (retryError) {
        // The remembered mic is gone: fall back to the default one.
        if (!deviceId || !isStaleDevice(retryError)) throw retryError;
        micSelect.value = "";
        saveSetting("record-mic", "");
        return getMicrophone("");
      }
    }
  };

  /** Turns a source that isn't live into the error startRecording reports. @param {string} state @param {string} what */
  const unavailable = (state, what) =>
    new DOMException(
      "The " + what + " isn't available.",
      { blocked: "NotAllowedError", waiting: "TimeoutError", missing: "NotFoundError" }[state] ?? "NotReadableError",
    );

  const waitForPreview = async (preview) => {
    let timeout;
    try {
      await Promise.race([preview.settled(), new Promise((resolve) => (timeout = setTimeout(resolve, 5000)))]);
    } finally {
      clearTimeout(timeout);
    }
  };

  /**
   * Returns the stream to record: the video pipeline's output (whatever source feeds it) and the take's audio mix.
   * These two tracks stay the same for the whole take, which is what lets sources change mid-way.
   */
  const captureStream = async () => {
    if (sharesScreen() && !screenStream) {
      recordingStatus.textContent = "Choose a screen, window, or tab in the browser's sharing dialog…";
      await shareScreen();
    }
    if (usesCamera()) {
      // If the camera is (re)starting, e.g. after a format change, wait for it.
      await waitForPreview(cameraPreview);
      // Studio can record the screen alone if the camera won't start; it joins the layout when it does.
      if (!cameraStream && mode === "camera") throw unavailable(cameraState, "camera");
    }
    await waitForPreview(micPreview);
    if (!micStream && !sharesScreen()) throw unavailable(micState, "microphone");
    ensureAudioContext();
    await audioContext.resume();

    // Keep a single output track so the inputs can change without stopping MediaRecorder.
    recordMix = audioContext.createMediaStreamDestination();
    recordMix.channelCount = MIC_MODES[micMode].channels;
    micGain = audioContext.createGain();
    shareGain = audioContext.createGain();
    micGain.connect(recordMix);
    shareGain.connect(recordMix);
    micSource?.connect(micGain);
    screenAudioSource?.connect(shareGain);
    updateMixGains();
    const [audioTrack] = recordMix.stream.getAudioTracks();
    if (mode === "audio") return new MediaStream([audioTrack]);
    if (mode === "studio") {
      refreshStudio();
      return new MediaStream([studio.output, audioTrack]);
    }

    const source = currentVideoTrack();
    if (!source || source.readyState !== "live") throw new DOMException("The video source ended.", "AbortError");
    // Record the resized frames the preview shows (its pipeline is usually already running).
    await setStage(source, mode);
    if (stagePipeline) stagePipeline.output.contentHint = source.contentHint;
    return new MediaStream([stagePipeline?.output ?? source, audioTrack]);
  };

  /** Resolves true after the countdown, or false if cancelled. @param {number} seconds */
  const runCountdown = (seconds) =>
    new Promise((resolve) => {
      if (!seconds) return resolve(true);
      let left = seconds;
      countdown.textContent = String(left);
      countdown.classList.remove("d-none");
      recordingStatus.textContent = "Starting in " + left + "… Press Esc to cancel.";
      const tick = setInterval(() => {
        left -= 1;
        if (left > 0) {
          countdown.textContent = String(left);
          recordingStatus.textContent = "Starting in " + left + "… Press Esc to cancel.";
          return;
        }
        finish(true);
      }, 1000);
      const finish = (ok) => {
        clearInterval(tick);
        cancelCountdown = null;
        countdown.classList.add("d-none");
        resolve(ok);
      };
      cancelCountdown = () => finish(false);
    });

  const startRecording = async () => {
    if (phase !== "idle" || (pendingSave && !pendingSave.downloadStarted)) return;
    pendingSave = null;
    phase = "starting";
    syncUi();
    saveFallback.classList.add("d-none");
    takeKind = mode;
    const waiting = micState !== "live" || (usesCamera() && cameraState !== "live");
    recordingStatus.textContent = waiting
      ? "Starting… Allow " + (usesCamera() ? "camera and microphone" : "microphone") + " access if asked."
      : "Starting…";
    // Load this now so that stopping (when the folder prompt needs the user's fresh click) is quick.
    durationFixer ??= import("https://cdn.jsdelivr.net/npm/@fix-webm-duration/fix@1.0.1/+esm").catch((error) => {
      durationFixer = null;
      throw error;
    });
    try {
      // The folder isn't needed until the take is saved. Asking for it here used the click that the screen picker
      // needs, and a folder prompt that never appeared left recording stuck.
      const stream = await captureStream();
      populateDevices().catch((error) => console.warn("Could not list devices", error));

      if (MODES[mode].countdown) {
        phase = "countdown";
        syncUi();
        if (!(await runCountdown(MODES[mode].countdown))) {
          await cleanupMedia();
          phase = "idle";
          syncUi();
          resetRecorderUi("Cancelled.");
          return;
        }
      }

      chunks = [];
      recordedBytes = 0;
      startedAt = performance.now();
      lastAudibleAt = startedAt;
      startedDate = new Date();
      pausedAt = 0;
      totalPaused = 0;
      stoppedAt = 0;
      timer.textContent = "00:00";
      pauseButtonText.textContent = "Pause";
      pauseIcon.className = "bi bi-pause-fill";

      const video = takeKind !== "audio";
      const audioBitrate = MIC_MODES[micMode].bitrate;
      // The size and frame rate the pipeline (or Studio's composite) delivers, and the bitrate its preview encodes at.
      const pipeline = mode === "studio" ? studio : stagePipeline;
      const size = pipeline
        ? { width: pipeline.width, height: pipeline.height }
        : (stream.getVideoTracks()[0]?.getSettings() ?? {});
      const fps = video ? (pipeline?.fps ?? videoSettings[mode].fps) : 0;
      const bitrate = video
        ? videoBitrate(mode, size.width || 426, size.height || 240, fps, videoSettings[mode].quality)
        : 0;
      mimeType = pickMimeType((type) => MediaRecorder.isTypeSupported(type), video);
      recorder = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: audioBitrate,
        audioBitrateMode: "variable",
        ...(video ? { videoBitsPerSecond: bitrate } : {}),
      });
      recorder.addEventListener("dataavailable", (event) => {
        if (!event.data.size) return;
        chunks.push(event.data);
        recordedBytes += event.data.size;
      });
      // 1s slices let the status line show the file size growing.
      recorder.start(1000);

      phase = "recording";
      syncUi();
      setMediaKeys(true);
      const kbps = (audioBitrate + bitrate) / 1000;
      const dimensions = video && size.width ? ` · ${size.width}×${size.height} · ${fps} fps` : "";
      statusLabel = "Recording · " + codecLabel(mimeType) + dimensions + " · ≤" + kbps + " kbps";
      updateStatus();
      updateLevel();
      startAnimation();
    } catch (error) {
      await cleanupMedia();
      phase = "idle";
      recorder = null;
      syncUi();
      // Chrome reports a cancelled screen picker as NotAllowedError.
      if (error instanceof DOMException && error.name === "AbortError") resetRecorderUi("Cancelled.");
      else if (error instanceof DOMException && ["NotAllowedError", "TimeoutError"].includes(error.name))
        resetRecorderUi(
          sharesScreen() ? "Screen sharing cancelled." : "Check the camera or microphone access controls below.",
        );
      else if (mediaErrorKind(error) === "busy") {
        resetRecorderUi("A recording device could not start. It may be in use by another app.");
        recordingStatus.classList.add("warn");
      } else {
        recordingStatus.textContent = "Could not start recording.";
        await showError("Could not start recording", error);
      }
    }
  };

  const togglePause = () => {
    if (!recorder) return;
    if (recorder.state === "recording") {
      recorder.pause();
      pausedAt = performance.now();
      pauseButtonText.textContent = "Resume";
      pauseIcon.className = "bi bi-play-fill";
    } else if (recorder.state === "paused") {
      recorder.resume();
      totalPaused += performance.now() - pausedAt;
      pausedAt = 0;
      pauseButtonText.textContent = "Pause";
      pauseIcon.className = "bi bi-pause-fill";
    }
    // The play/pause key sends "play" while paused and "pause" while recording, so tell the browser which it is.
    if (navigator.mediaSession) navigator.mediaSession.playbackState = recorder.state === "paused" ? "paused" : "playing";
    syncUi();
    lastAudibleAt = performance.now();
    updateStatus();
  };

  /** A 10-second silent WAV, looped while recording. See setMediaKeys. */
  const silentAudioUrl = () => {
    const rate = 8000;
    const samples = rate * 10;
    const view = new DataView(new ArrayBuffer(44 + samples));
    const text = (offset, value) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
    text(0, "RIFF");
    view.setUint32(4, 36 + samples, true);
    text(8, "WAVEfmt ");
    // PCM, mono, 8 kHz, 8-bit (whose silence is 128).
    [[16, 16, 4], [20, 1, 2], [22, 1, 2], [24, rate, 4], [28, rate, 4], [32, 1, 2], [34, 8, 2]].forEach(([offset, value, bytes]) =>
      bytes === 4 ? view.setUint32(offset, value, true) : view.setUint16(offset, value, true),
    );
    text(36, "data");
    view.setUint32(40, samples, true);
    new Uint8Array(view.buffer, 44).fill(128);
    return URL.createObjectURL(new Blob([view.buffer], { type: "audio/wav" }));
  };
  /** @type {HTMLAudioElement|null} */
  let mediaKeysAudio = null;

  /**
   * Lets the keyboard's play/pause key pause and resume a take from any app, without this tab in front or on screen,
   * and next/previous track step through Studio layouts. Headset buttons and the system's media controls do the same.
   * Browsers route media keys only to a page that's playing media, so a silent clip loops during the take.
   * @param {boolean} on
   */
  const setMediaKeys = (on) => {
    const session = navigator.mediaSession;
    if (!session) return;
    const handlers = {
      play: () => recorder?.state === "paused" && togglePause(),
      pause: () => recorder?.state === "recording" && togglePause(),
      nexttrack: () => takeKind === "studio" && cycleLayout(1),
      previoustrack: () => takeKind === "studio" && cycleLayout(-1),
    };
    for (const [action, handler] of Object.entries(handlers)) {
      try {
        session.setActionHandler(/** @type {MediaSessionAction} */ (action), on ? handler : null);
      } catch {
        // The browser doesn't support this action. The others still work.
      }
    }
    if (on) {
      mediaKeysAudio ??= Object.assign(new Audio(silentAudioUrl()), { loop: true });
      mediaKeysAudio.play().catch((error) => console.warn("Media keys unavailable", error));
      session.metadata = new MediaMetadata({ title: "Recording", artist: "Record · play/pause key pauses" });
    } else mediaKeysAudio?.pause();
    session.playbackState = on ? "playing" : "none";
  };

  /** Stops the recorder and resolves once the final chunk has arrived. */
  const stopRecorder = () => {
    const stopped = new Promise((resolve, reject) => {
      recorder.addEventListener("stop", resolve, { once: true });
      recorder.addEventListener("error", (event) => reject(event.error), {
        once: true,
      });
    });
    recorder.stop();
    return stopped;
  };

  /** Adds duration metadata so players can seek. Never blocks a save if the helper is unavailable. */
  const withDuration = async (blob, duration) => {
    try {
      const { fixWebmDuration } = await (durationFixer ?? Promise.reject(new Error("not loaded")));
      return await fixWebmDuration(blob, duration, { logger: false });
    } catch (error) {
      console.warn("Could not add WebM duration metadata", error);
      return blob;
    }
  };

  const stopRecording = async () => {
    if (phase !== "recording" || !recorder || recorder.state === "inactive") return;
    // Ask for the folder first, while this click or key press still lets the browser show a prompt.
    const directory = writableDirectory();
    directory.catch(() => {});
    setMediaKeys(false);
    phase = "saving";
    syncUi();
    recordingStatus.textContent = "Saving…";
    stoppedAt = performance.now();
    if (pausedAt) {
      totalPaused += stoppedAt - pausedAt;
      pausedAt = 0;
    }
    const filename = formatFilename(startedDate, { kind: takeKind, title: titleInput.value });
    titleInput.value = "";
    let blob;
    try {
      await stopRecorder();
      blob = await withDuration(new Blob(chunks, { type: mimeType }), elapsedMs(stoppedAt));
    } catch (error) {
      // Keep whatever was recorded rather than losing the take.
      console.warn("Recorder stopped with an error", error);
      blob = new Blob(chunks, { type: mimeType });
    }
    await cleanupMedia();
    recorder = null;
    chunks = [];
    phase = "idle";
    syncUi();
    resetRecorderUi("Saving " + filename + "…");
    await saveRecording(blob, filename, directory);
  };

  /** Swaps the button's icon for a second. @param {HTMLButtonElement} button @param {string} iconName */
  const flashButton = (button, iconName) => {
    const icon = button.querySelector("i");
    // Remember the resting icon once, so a double-click can't make the flash icon stick.
    icon.dataset.icon ??= icon.className;
    icon.className = "bi bi-" + iconName;
    clearTimeout(Number(icon.dataset.timer));
    icon.dataset.timer = String(setTimeout(() => (icon.className = icon.dataset.icon), 1000));
  };

  /** @param {string} title @param {string} iconName @param {string} className */
  const actionButton = (title, iconName, className = "") => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.insertAdjacentHTML("beforeend", `<i class="bi bi-${iconName}"></i>`);
    return button;
  };

  /** @param {FileSystemFileHandle} handle @param {File} file */
  const recordingRow = (handle, file) => {
    const { name } = file;
    const kind = recordingKind(name);
    const url = URL.createObjectURL(file);
    listUrls.push(url);

    const row = document.createElement("article");
    row.className = "take";
    row.dataset.name = name;

    const head = document.createElement("div");
    head.className = "take-head";
    head.insertAdjacentHTML("beforeend", `<span class="take-kind"><i class="bi bi-${MODES[kind].icon}"></i></span>`);
    const info = document.createElement("div");
    info.className = "take-text";
    const nameLabel = document.createElement("span");
    nameLabel.className = "take-name";
    nameLabel.textContent = name;
    const meta = document.createElement("div");
    meta.className = "take-meta";
    const time = new Date(file.lastModified).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    meta.textContent = time + " · " + formatBytes(file.size);

    const media = document.createElement(kind === "audio" ? "audio" : "video");
    media.controls = true;
    media.preload = "metadata";
    media.src = url;
    media.setAttribute("aria-label", "Play " + name);
    if (media instanceof HTMLVideoElement) media.playsInline = true;

    const actions = document.createElement("div");
    actions.className = "take-actions";

    const copyButton = actionButton("Copy filename " + name, "copy");
    copyButton.addEventListener("click", async () => {
      if (await copyText(name)) flashButton(copyButton, "check-lg");
      else await showError("Could not copy filename", "Clipboard access was denied.");
    });
    actions.append(copyButton);

    // FileSystemHandle.move() renames in place (Chromium). Hide rename where it's missing.
    if ("move" in handle) {
      const renameButton = actionButton("Rename " + name, "pencil");
      renameButton.addEventListener("click", () => {
        const input = document.createElement("input");
        input.className = "take-name-input";
        input.value = name.replace(/\.webm$/, "");
        input.setAttribute("aria-label", "New name for " + name);
        nameLabel.replaceWith(input);
        input.focus();
        input.select();
        let done = false;
        const commit = async (save) => {
          if (done) return;
          done = true;
          const newName = slugify(input.value) ? input.value.trim().replace(/[\\/:*?"<>|]+/g, "-") + ".webm" : name;
          input.replaceWith(nameLabel);
          if (!save || newName === name) return;
          try {
            const exists = await directoryHandle.getFileHandle(newName).then(
              () => true,
              () => false,
            );
            if (exists) throw new Error(newName + " already exists.");
            await handle.move(newName);
            await renderRecordings(newName);
          } catch (error) {
            await showError("Could not rename recording", error);
          }
        };
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") commit(true);
          if (event.key === "Escape") commit(false);
        });
        input.addEventListener("blur", () => commit(true));
      });
      actions.append(renameButton);
    }

    const deleteButton = actionButton("Delete " + name, "trash3", "danger");
    deleteButton.addEventListener("click", async () => {
      if (!(await confirmAction("Delete " + name + " from your computer? This can't be undone.", "Delete"))) return;
      deleteButton.disabled = true;
      try {
        await directoryHandle.removeEntry(name);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "NotFoundError")) {
          deleteButton.disabled = false;
          await showError("Could not delete recording", error);
          return;
        }
      }
      await renderRecordings();
    });
    actions.append(deleteButton);

    const foot = document.createElement("div");
    foot.className = "take-foot";
    foot.append(meta, actions);
    info.append(nameLabel, foot);
    head.append(info);
    // Video gets a thumbnail-sized player on top; audio a slim player under the name.
    if (kind === "audio") row.append(head, media);
    else row.append(media, head);
    return row;
  };

  /** Lists .webm files in the folder, newest first. @param {string} [highlight] filename to flash */
  const renderRecordings = async (highlight) => {
    listUrls.forEach((url) => URL.revokeObjectURL(url));
    listUrls = [];
    reconnectButton.classList.add("d-none");
    showAllButton.classList.add("d-none");
    refreshButton.classList.add("d-none");
    recordingsSummary.textContent = "";
    if (!directoryHandle) {
      recordingsList.replaceChildren();
      recordingsEmpty.textContent = "Choose a folder. Your recordings will appear here.";
      recordingsEmpty.classList.remove("d-none");
      return;
    }
    // Reading the folder on page load needs a click to re-grant access; don't prompt unprompted.
    if ((await directoryHandle.queryPermission({ mode: "readwrite" })) !== "granted") {
      recordingsList.replaceChildren();
      recordingsEmpty.classList.add("d-none");
      reconnectButton.classList.remove("d-none");
      return;
    }
    refreshButton.classList.remove("d-none");
    recordingsEmpty.textContent = "Loading…";
    const entries = [];
    for await (const handle of directoryHandle.values()) {
      if (handle.kind === "file" && handle.name.endsWith(".webm")) entries.push(handle);
    }
    const files = await Promise.all(entries.map(async (handle) => ({ handle, file: await handle.getFile() })));
    files.sort((a, b) => b.file.lastModified - a.file.lastModified || b.file.name.localeCompare(a.file.name));
    const shown = showAll ? files : files.slice(0, LIST_LIMIT);
    const items = [];
    let lastDay = "";
    for (const { handle, file } of shown) {
      const day = dayLabel(new Date(file.lastModified));
      if (day !== lastDay) {
        const heading = document.createElement("h3");
        heading.className = "day";
        heading.textContent = lastDay = day;
        items.push(heading);
      }
      items.push(recordingRow(handle, file));
    }
    recordingsList.replaceChildren(...items);
    recordingsEmpty.textContent = "No takes yet. Press R to record your first.";
    recordingsEmpty.classList.toggle("d-none", files.length > 0);
    const total = files.reduce((sum, { file }) => sum + file.size, 0);
    if (files.length) {
      recordingsSummary.textContent =
        files.length + " recording" + (files.length === 1 ? "" : "s") + " · " + formatBytes(total);
    }
    if (files.length > shown.length) {
      showAllButton.textContent = "Show all " + files.length;
      showAllButton.classList.remove("d-none");
    }
    if (highlight) recordingsList.querySelector(`[data-name="${CSS.escape(highlight)}"]`)?.classList.add("just-saved");
  };

  /** @param {unknown} error */
  const reportListError = (error) => showError("Could not list recordings", error);

  folderButton.addEventListener("click", async () => {
    folderButton.disabled = true;
    try {
      await chooseDirectory();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        await showError("Could not choose folder", error);
      }
    } finally {
      folderButton.disabled = false;
    }
  });
  modeInputs.forEach((input) =>
    input.addEventListener("change", async () => {
      const previous = mode;
      // Switching to the screen mid-take needs something shared: ask now (this click lets the picker open).
      if (input.value === "screen" && phase === "recording" && !screenStream) {
        try {
          await shareScreen();
        } catch {
          return setMode(previous);
        }
      }
      setMode(input.value);
    }),
  );
  layoutInputs.forEach((input) => input.addEventListener("change", () => setStudioLayout(input.value)));
  aspectSelect.addEventListener("change", () => {
    studioState.aspect = aspectSelect.value;
    saveStudio();
    renderVideoSettings();
    refreshStage();
  });
  shareStart.addEventListener("click", shareScreenFromClick);
  shareButton.addEventListener("click", shareScreenFromClick);
  shareStop.addEventListener("click", stopScreenShare);
  micSelect.addEventListener("change", () => {
    saveSetting("record-mic", micSelect.value);
    micPreview.restart();
  });
  cameraSelect.addEventListener("change", () => {
    saveSetting("record-camera", cameraSelect.value);
    cameraPreview.restart();
  });
  sizeRange.addEventListener("input", () => onVideoSlider("size", sizeRange));
  fpsRange.addEventListener("input", () => onVideoSlider("fps", fpsRange));
  qualityRange.addEventListener("input", () => onVideoSlider("quality", qualityRange));
  formatSelect.addEventListener("change", () => {
    if (formatSelect.value === "redetect") saveSetting("record-camera-modes:" + cameraKey(), "");
    else saveSetting("record-camera-format:" + cameraKey(), formatSelect.value);
    cameraPreview.restart();
  });
  micModeSelect.addEventListener("change", () => {
    micMode = micModeSelect.value;
    saveSetting("record-mic-mode", micMode);
    micModeSelect.title = MIC_MODES[micMode].title;
    renderVideoSettings();
    micPreview.restart();
  });
  cameraRetry.addEventListener("click", () => cameraPreview.restart());
  document.addEventListener("visibilitychange", syncPreview);
  // If the browser kept the meter's audio suspended until a user gesture, the first click or key starts it.
  for (const type of ["pointerdown", "keydown"])
    document.addEventListener(type, () => audioContext?.state === "suspended" && audioContext.resume(), true);
  recordButton.addEventListener("click", () => {
    if (phase === "idle") startRecording();
    else if (phase === "recording") stopRecording();
    else if (phase === "countdown") cancelCountdown?.();
  });
  pauseButton.addEventListener("click", togglePause);
  floatButton.addEventListener("click", () => openFloating().catch((error) => showError("Could not open floating controls", error)));
  // A click here can open the folder picker (the browser needs a click for that).
  const retrySave = () => {
    if (pendingSave) saveRecording(pendingSave.blob, pendingSave.filename, chooseDirectory());
  };
  const finishDownload = () => {
    if (!pendingSave) return;
    // The browser may show a Save dialog after this click. Keep both recovery options until the next take.
    pendingSave.downloadStarted = true;
    recordButton.disabled = false;
    recordingStatus.textContent = "Download started.";
  };
  saveRetry.addEventListener("click", retrySave);
  downloadFallback.addEventListener("click", finishDownload);
  refreshButton.addEventListener("click", () => renderRecordings().catch(reportListError));
  showAllButton.addEventListener("click", () => {
    showAll = true;
    renderRecordings().catch(reportListError);
  });
  reconnectButton.addEventListener("click", async () => {
    try {
      if ((await directoryHandle.requestPermission({ mode: "readwrite" })) === "granted") await updateFolderUi();
      await renderRecordings();
    } catch (error) {
      await reportListError(error);
    }
  });
  titleInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") titleInput.blur();
  });

  document.addEventListener("keydown", (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    // Leave keys to the dialog and text fields. Keep shortcuts available on mode buttons and sliders.
    const typing = target.closest('input:not([type="radio"]):not([type="range"]), textarea, select, [contenteditable]');
    if (confirmDialog.open || typing) return;
    const key = event.key.toLowerCase();
    if (key === "r" && phase === "idle") startRecording();
    // Let a focused button handle its own Space press so it doesn't toggle twice.
    else if (key === " " && phase === "recording" && target.tagName !== "BUTTON") {
      event.preventDefault();
      togglePause();
    } else if (key === "s" && phase === "recording") stopRecording();
    else if (key === "escape" && phase === "countdown") {
      event.preventDefault();
      cancelCountdown?.();
    } else if (mode === "studio" && STUDIO_LAYOUTS[Number(key) - 1]) setStudioLayout(STUDIO_LAYOUTS[Number(key) - 1].id);
  });

  window.addEventListener("beforeunload", (event) => {
    if (phase !== "idle" || (pendingSave && !pendingSave.downloadStarted)) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  navigator.mediaDevices.addEventListener?.("devicechange", () => {
    populateDevices().catch(console.warn);
    // A camera that just appeared may be the one we were waiting for.
    if (cameraState !== "live") cameraPreview.restart();
    if (micState !== "live") micPreview.restart();
  });
  for (const [name, preview, state] of [
    ["camera", cameraPreview, () => cameraState],
    ["microphone", micPreview, () => micState],
  ]) {
    navigator.permissions?.query({ name }).then((permission) => {
      permission.addEventListener("change", () => {
        if ((permission.state !== "granted" && state() === "live") ||
            (permission.state === "granted" && ["blocked", "waiting"].includes(state()))) preview.restart();
      });
    }).catch(() => {});
  }

  renderMicModes([micMode]);
  setStudioLayout(studioState.layout);
  aspectSelect.value = studioState.aspect;
  setMode(new URLSearchParams(location.hash.replace(/^#\??/, "")).get("mode") ?? "audio");
  syncUi();
  new ResizeObserver(drawWaveform).observe(canvas);
  drawWaveform();
  populateDevices().catch((error) => console.warn("Could not list devices", error));

  try {
    directoryHandle = await loadDirectoryHandle();
    await updateFolderUi();
    await renderRecordings();
  } catch (error) {
    recordingStatus.textContent = "Could not restore the saved folder.";
    await showError("Could not restore saved folder", error);
  }
}

if (typeof document !== "undefined" && document.querySelector("#record-button")) init();
