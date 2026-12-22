// @ts-check
import { bootstrapAlert } from "https://cdn.jsdelivr.net/npm/bootstrap-alert@1";

/**
 * Official Genymobile/scrcpy v3.3 server binary (SHA-256 351cb2ed...) served with CORS.
 * Pushed to /data/local/tmp/scrcpy-server.jar over WebUSB ADB on connect.
 */
const SCRCPY_SERVER_URL = "https://unpkg.com/@tapflowio/android-agent@0.36.0/bin/scrcpy-server.jar";
const SCRCPY_SERVER_PATH = "/data/local/tmp/scrcpy-server.jar";
const AUDIO_SAMPLE_RATE = 48000;
const AUDIO_CHANNELS = 2;
const USB_LOCK_NAME = "phonetab-usb";
const USB_CHANNEL_NAME = "phonetab-usb";
const STUCK_AUTH_TIMEOUT_MS = 2500;
const USER_AUTH_TIMEOUT_MS = 25_000;
const REENUM_WAIT_MS = 4500;
const MAX_CONNECT_ATTEMPTS = 7;
const BUSY_BACKOFF_MS = [300, 500, 800, 1200, 1600, 2000];

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Race a cleanup promise against a short timeout so disconnect() never hangs.
 * @param {Promise<unknown> | undefined} promise
 * @param {number} [ms]
 */
function settleWithin(promise, ms = 800) {
  if (!promise) return Promise.resolve();
  return Promise.race([promise.catch(() => {}), sleep(ms)]);
}

/** @param {unknown} err */
function errorParts(err) {
  const obj = typeof err === "object" && err !== null ? /** @type {{ name?: unknown, message?: unknown }} */ (err) : null;
  return {
    name: obj?.name ? String(obj.name) : "",
    message: obj?.message != null ? String(obj.message) : String(err ?? ""),
  };
}

/** @param {unknown} err */
function isBusyError(err) {
  const { name, message } = errorParts(err);
  const msg = message.toLowerCase();
  return (
    name === "DeviceBusyError" ||
    msg.includes("unable to claim interface") ||
    msg.includes("interface is already claimed") ||
    msg.includes("already in use") ||
    msg.includes("device busy") ||
    msg.includes("libusb_error_busy")
  );
}

/** @param {unknown} err */
function isTransientUsbError(err) {
  const { name, message } = errorParts(err);
  const msg = message.toLowerCase();
  return (
    name === "NetworkError" ||
    name === "AbortError" ||
    msg.includes("connection closed unexpectedly") ||
    msg.includes("transfer error") ||
    msg.includes("transferin") ||
    msg.includes("transferout") ||
    msg.includes("device was disconnected")
  );
}

/**
 * Safely close a raw WebUSB device handle.
 * Calling close() directly atomically aborts pending transfers and releases claimed interfaces.
 * @param {any} rawDevice
 */
async function safeCloseUsb(rawDevice) {
  if (!rawDevice) return;
  try {
    if (rawDevice.opened) await rawDevice.close();
  } catch {
    /* ignore */
  }
}

/**
 * Reset a WebUSB device to unstick a wedged Android adbd transport without replugging the cable.
 * @param {any} rawDevice
 */
async function resetUsbDevice(rawDevice) {
  if (!rawDevice) return;
  try {
    if (!rawDevice.opened) await rawDevice.open();
    if (typeof rawDevice.reset === "function") await rawDevice.reset();
  } catch {
    /* reset may throw on some platforms or trigger re-enumeration */
  } finally {
    await safeCloseUsb(rawDevice);
  }
}

const BYTES_PER_SAMPLE = 2; // Signed 16-bit little-endian PCM
const BYTES_PER_FRAME = BYTES_PER_SAMPLE * AUDIO_CHANNELS;

/**
 * Classify WebUSB / ADB / scrcpy / WebCodecs errors into clear, actionable guidance.
 * @param {unknown} err
 * @param {{ stage?: string, isLinux?: boolean, isSecureContext?: boolean }} [ctx]
 */
function diagnoseError(err, ctx = {}) {
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err ?? "Unknown error");
  const extraOutput = Array.isArray(/** @type {any} */ (err)?.output)
    ? /** @type {any} */ (err).output.join("\n")
    : "";
  const combined = `${name} ${message} ${extraOutput}`.toLowerCase();
  const stage = ctx.stage ?? "";

  if (stage === "webusb-unsupported" || combined.includes("webusb is not supported")) {
    const insecure = ctx.isSecureContext === false;
    return {
      title: insecure ? "Secure context required for WebUSB" : "WebUSB is not supported in this browser",
      detail: insecure
        ? "Browsers only expose WebUSB on HTTPS pages or localhost."
        : "This browser does not support the WebUSB API needed to talk to Android over USB.",
      command: "",
      steps: insecure
        ? ["Open this page over https:// or http://localhost.", "Avoid opening it over plain http:// on a LAN IP."]
        : [
            "Open this page in Chrome, Microsoft Edge, or Brave on desktop (or Android).",
            "Firefox and Safari do not support WebUSB.",
          ],
      raw: message,
    };
  }

  if (stage === "webcodecs-unsupported" || combined.includes("videodecoder")) {
    return {
      title: "WebCodecs video decoding is unavailable",
      detail: "Your browser cannot hardware-decode the phone's H.264 stream.",
      command: "",
      steps: [
        "Update Chrome, Edge, or Brave to a recent version.",
        "Ensure you are on HTTPS or localhost (WebCodecs requires a secure context).",
      ],
      raw: message,
    };
  }

  if (
    name === "NotFoundError" ||
    combined.includes("no device selected") ||
    combined.includes("user cancelled") ||
    combined.includes("cancelled the requestdevice")
  ) {
    return {
      title: "No phone selected",
      detail: "The browser USB picker closed without selecting an Android device.",
      command: "",
      steps: [
        "Plug in your phone using a data-capable USB cable (some cables are charge-only).",
        "Enable Developer Options → USB debugging on the phone.",
        "Click Connect Phone again and select your device in the browser dialog.",
      ],
      raw: message,
    };
  }

  if (
    combined.includes("unable to claim interface") ||
    combined.includes("interface is already claimed") ||
    combined.includes("already in use") ||
    combined.includes("device busy") ||
    combined.includes("libusb_error_busy") ||
    (name === "NetworkError" && stage === "usb-connect")
  ) {
    return {
      title: "ADB interface is busy",
      detail: "Another process (usually the local adb server or another browser tab) is currently holding your phone's USB debugging interface.",
      command: "adb kill-server",
      steps: [
        "Run `adb kill-server` in a terminal to release the USB device.",
        "Close any other browser tab, scrcpy window, or Android Studio session using the phone.",
        "Click Connect Phone again.",
      ],
      raw: message,
    };
  }

  if (
    name === "SecurityError" ||
    combined.includes("access denied") ||
    combined.includes("insufficient permissions") ||
    combined.includes("open failed")
  ) {
    return {
      title: "USB permission denied",
      detail: ctx.isLinux
        ? "Linux blocked Chrome/Edge from opening the USB device (missing udev permissions or another process owns it)."
        : "The operating system blocked the browser from accessing the USB device.",
      command: ctx.isLinux ? "adb kill-server" : "",
      steps: ctx.isLinux
        ? [
            "First run `adb kill-server` in case adb holds the device.",
            "Install Android udev rules (e.g. `sudo apt install android-sdk-platform-tools-common` or add your vendor ID to `/etc/udev/rules.d/51-android.rules`) and replug the phone.",
            "Make sure your user is in the `plugdev` group.",
          ]
        : [
            "Run `adb kill-server` and close any other ADB/scrcpy tools.",
            "On Windows, ensure the WinUSB / Google USB driver is installed for the ADB interface.",
            "Unplug and replug the USB cable, then try again.",
          ],
      raw: message,
    };
  }

  if (
    stage === "auth-timeout" ||
    combined.includes("auth-timeout") ||
    combined.includes("offline")
  ) {
    return {
      title: "Phone did not respond to ADB authentication",
      detail: "Timed out waiting for USB debugging authorization or an ADB response from the phone.",
      command: "",
      steps: [
        "Unlock your phone screen and tap 'Allow' on the 'Allow USB debugging?' prompt if shown.",
        "If no prompt appeared, the phone's ADB daemon may be stuck offline — unplug and replug the USB cable (or toggle USB debugging off and back on).",
        "Click Connect Phone to try again.",
      ],
      raw: message,
    };
  }

  if (
    stage === "auth" ||
    combined.includes("unauthorized") ||
    combined.includes("authentication") ||
    combined.includes("auth") ||
    combined.includes("rejected") ||
    combined.includes("public key")
  ) {
    return {
      title: "USB debugging authorization failed",
      detail: "The phone did not authorize this browser's ADB key (rejected, locked, or timed out).",
      command: "",
      steps: [
        "Unlock your phone screen and keep it awake.",
        "Click Connect Phone, then tap 'Allow' on the 'Allow USB debugging?' prompt on the phone.",
        "If no prompt appears, toggle USB debugging off and back on (or tap 'Revoke USB debugging authorizations') in Developer Options.",
      ],
      raw: message,
    };
  }

  if (stage === "fetch-server" || combined.includes("failed to fetch") || combined.includes("scrcpy-server")) {
    return {
      title: "Could not download scrcpy server",
      detail: "The browser could not fetch the scrcpy server binary needed on the phone.",
      command: "",
      steps: [
        "Check your internet connection and ensure unpkg.com is not blocked by a firewall or ad blocker.",
        "Click Connect Phone to retry.",
      ],
      raw: message,
    };
  }

  if (
    combined.includes("device was disconnected") ||
    combined.includes("connection closed unexpectedly") ||
    combined.includes("transfer error") ||
    combined.includes("transferout") ||
    combined.includes("transferin") ||
    combined.includes("disconnected")
  ) {
    return {
      title: "Phone disconnected",
      detail: "The USB connection to your phone dropped.",
      command: "",
      steps: [
        "Check that the USB cable is firmly connected on both ends.",
        "Switch USB mode on the phone to 'File Transfer' or 'Charging' (avoid modes that reset USB).",
        "Click Connect Phone to reconnect.",
      ],
      raw: message,
    };
  }

  if (extraOutput || stage === "scrcpy-start") {
    return {
      title: "Phone mirroring server stopped",
      detail: "scrcpy-server exited on the phone before streaming could start.",
      command: "",
      steps: [
        "Unlock your phone screen and try connecting again.",
        "If touch/control fails on Xiaomi/MIUI/HyperOS, enable 'USB debugging (Security settings)' in Developer Options.",
        "Check the technical details below for the exact Android error.",
      ],
      raw: extraOutput ? `${message}\n${extraOutput}` : message,
    };
  }

  return {
    title: "Connection failed",
    detail: message || "An unexpected error occurred while connecting to the phone.",
    command: "adb kill-server",
    steps: [
      "Run `adb kill-server` if a local ADB daemon is running.",
      "Unlock your phone, verify USB debugging is enabled, and replug the USB cable.",
      "Click Connect Phone to try again.",
    ],
    raw: extraOutput ? `${message}\n${extraOutput}` : message,
  };
}

/**
 * Convert raw 16-bit signed little-endian interleaved stereo PCM into planar Float32 channels.
 * Preserves any trailing partial frame (< 4 bytes) for the next packet.
 * @param {Uint8Array} chunk
 * @param {Uint8Array} [carry]
 */
function decodePcm16Stereo(chunk, carry = new Uint8Array(0)) {
  const totalLen = carry.byteLength + chunk.byteLength;
  const combined = carry.byteLength ? new Uint8Array(totalLen) : chunk;
  if (carry.byteLength) {
    combined.set(carry, 0);
    combined.set(chunk, carry.byteLength);
  }

  const usableBytes = Math.floor(totalLen / BYTES_PER_FRAME) * BYTES_PER_FRAME;
  const frameCount = usableBytes / BYTES_PER_FRAME;
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  const view = new DataView(combined.buffer, combined.byteOffset, usableBytes);

  for (let i = 0; i < frameCount; i++) {
    const off = i * BYTES_PER_FRAME;
    left[i] = view.getInt16(off, true) / 32768;
    right[i] = view.getInt16(off + 2, true) / 32768;
  }

  const nextCarry = usableBytes < totalLen ? combined.slice(usableBytes) : new Uint8Array(0);
  return { left, right, frameCount, carry: nextCarry };
}

/**
 * Map a pointer's client coordinates onto Android video pixel coordinates.
 * @param {number} clientX
 * @param {number} clientY
 * @param {{ left: number, top: number, width: number, height: number }} rect
 * @param {number} videoWidth
 * @param {number} videoHeight
 */
function mapClientToVideo(clientX, clientY, rect, videoWidth, videoHeight) {
  if (!rect.width || !rect.height || !videoWidth || !videoHeight) return null;
  const nx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const ny = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  return {
    x: Math.min(videoWidth - 1, Math.max(0, Math.round(nx * videoWidth))),
    y: Math.min(videoHeight - 1, Math.max(0, Math.round(ny * videoHeight))),
  };
}

/**
 * WebAudio PCM player using AudioContext + GainNode so Chrome's "Share this tab" captures audio cleanly.
 */
class PcmAudioPlayer {
  constructor() {
    /** @type {AudioContext | null} */
    this.ctx = null;
    /** @type {GainNode | null} */
    this.gain = null;
    this.muted = false;
    this.nextPlayTime = 0;
    this.carry = new Uint8Array(0);
  }

  /** Must be called inside a user gesture (e.g., Connect Phone click). */
  async init() {
    const AudioCtx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new AudioCtx({ sampleRate: AUDIO_SAMPLE_RATE, latencyHint: "interactive" });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.muted ? 0 : 1;
      this.gain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.nextPlayTime = 0;
    this.carry = new Uint8Array(0);
  }

  /** @param {boolean} muted */
  setMuted(muted) {
    this.muted = muted;
    if (this.gain && this.ctx) {
      this.gain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.01);
    }
  }

  /** @param {Uint8Array} pcmBytes */
  enqueue(pcmBytes) {
    if (!this.ctx || !this.gain || this.ctx.state === "closed") return;
    const { left, right, frameCount, carry } = decodePcm16Stereo(pcmBytes, this.carry);
    this.carry = carry;
    if (frameCount === 0) return;

    const buffer = this.ctx.createBuffer(AUDIO_CHANNELS, frameCount, AUDIO_SAMPLE_RATE);
    buffer.copyToChannel(left, 0);
    buffer.copyToChannel(right, 1);

    const now = this.ctx.currentTime;
    // Clamp drift so audio stays low-latency (<250ms) and recovers cleanly from underruns
    if (this.nextPlayTime < now || this.nextPlayTime > now + 0.25) {
      this.nextPlayTime = now + 0.02;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    src.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;
  }

  async close() {
    this.carry = new Uint8Array(0);
    this.nextPlayTime = 0;
    if (this.ctx && this.ctx.state !== "closed") {
      await this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.gain = null;
  }
}

/**
 * Custom VideoFrameRenderer drawing directly to our full-viewport <canvas> with instant blackout support.
 */
class BlackoutCanvasRenderer {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.blackedOut = false;
    this.width = 0;
    this.height = 0;
  }

  /** @param {number} width @param {number} height */
  setSize(width, height) {
    this.width = width;
    this.height = height;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      if (this.blackedOut) this.clearBlack();
    }
  }

  clearBlack() {
    if (!this.ctx || !this.canvas.width || !this.canvas.height) return;
    this.ctx.fillStyle = "#000000";
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** @param {boolean} blackedOut */
  setBlackedOut(blackedOut) {
    this.blackedOut = blackedOut;
    if (blackedOut) this.clearBlack();
  }

  /** @param {VideoFrame} frame */
  draw(frame) {
    try {
      if (!this.blackedOut && this.ctx) {
        if (this.canvas.width !== frame.displayWidth || this.canvas.height !== frame.displayHeight) {
          this.setSize(frame.displayWidth, frame.displayHeight);
        }
        this.ctx.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
      }
    } finally {
      frame.close();
    }
  }
}

/** @type {Promise<any> | null} */
let libsPromise = null;
function loadAdbLibs() {
  if (!libsPromise) {
    libsPromise = Promise.all([
      import("@yume-chan/adb"),
      import("@yume-chan/adb-daemon-webusb"),
      import("@yume-chan/adb-credential-web"),
      import("@yume-chan/adb-scrcpy"),
      import("@yume-chan/scrcpy"),
      import("@yume-chan/scrcpy-decoder-webcodecs"),
    ]).then(([adb, webusb, cred, adbScrcpy, scrcpy, decoder]) => ({
      ...adb,
      ...webusb,
      AdbWebCredentialStore: cred.default,
      ...adbScrcpy,
      ...scrcpy,
      ...decoder,
    }));
  }
  return libsPromise;
}

/** @type {Promise<Uint8Array> | null} */
let serverBinaryPromise = null;
async function fetchScrcpyServer() {
  if (!serverBinaryPromise) {
    serverBinaryPromise = fetch(SCRCPY_SERVER_URL).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching scrcpy-server`);
      return new Uint8Array(await res.arrayBuffer());
    });
    serverBinaryPromise.catch(() => {
      serverBinaryPromise = null;
    });
  }
  return serverBinaryPromise;
}

function initApp() {
  const canvas = /** @type {HTMLCanvasElement | null} */ (document.getElementById("screen-canvas"));
  const setupOverlay = document.getElementById("setup-overlay");
  const connectBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("connect-btn"));
  const connectSpinner = document.getElementById("connect-spinner");
  const connectIcon = document.getElementById("connect-icon");
  const connectLabel = document.getElementById("connect-label");
  const statusPanel = document.getElementById("status-panel");
  const statusText = document.getElementById("status-text");
  const errorPanel = document.getElementById("error-panel");
  const errorTitle = document.getElementById("error-title");
  const errorDetail = document.getElementById("error-detail");
  const errorCommandWrap = document.getElementById("error-command-wrap");
  const errorCommand = document.getElementById("error-command");
  const copyCommandBtn = document.getElementById("copy-command-btn");
  const errorSteps = document.getElementById("error-steps");
  const errorRawWrap = document.getElementById("error-raw-wrap");
  const errorRaw = document.getElementById("error-raw");
  const controlsDock = document.getElementById("controls-dock");
  const revealZone = document.getElementById("reveal-zone");
  const revealBtn = document.getElementById("reveal-btn");
  const blackoutBadge = document.getElementById("blackout-badge");
  const deviceName = document.getElementById("device-name");
  const toggleVideoBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("toggle-video-btn"));
  const toggleAudioBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("toggle-audio-btn"));
  const toggleTouchBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("toggle-touch-btn"));
  const navHomeBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("nav-home-btn"));
  const navBackBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("nav-back-btn"));
  const navRecentsBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("nav-recents-btn"));
  const navNotificationsBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("nav-notifications-btn"));
  const hideControlsBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("hide-controls-btn"));
  const disconnectBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("disconnect-btn"));

  if (!canvas || !connectBtn) return;

  const renderer = new BlackoutCanvasRenderer(canvas);
  const audioPlayer = new PcmAudioPlayer();

  const state = {
    connected: false,
    connecting: false,
    videoPaused: false,
    audioMuted: false,
    audioAvailable: true,
    touchEnabled: true,
    controlsHidden: false,
    videoWidth: 0,
    videoHeight: 0,
    /** @type {any} */
    adb: null,
    /** @type {any} */
    usbDevice: null,
    /** @type {any} */
    client: null,
    /** @type {any} */
    videoDecoder: null,
    /** @type {any} */
    libs: null,
    /** @type {(() => void) | null} */
    releaseLock: null,
  };

  const tabId = typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : String(Math.random());
  const usbChannel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(USB_CHANNEL_NAME) : null;

  /** Acquire exclusive cross-tab WebUSB lock; asks any other phonetab tab to yield cleanly. */
  async function acquireUsbLock() {
    releaseUsbLock();
    if (!navigator.locks) return;
    try {
      const snapshot = await navigator.locks.query();
      const heldByOther = snapshot.held?.some((l) => l.name === USB_LOCK_NAME);
      if (heldByOther) {
        setStatus("Releasing phone from another tab...");
        usbChannel?.postMessage({ type: "release-usb", senderId: tabId });
      }
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve(undefined);
        };
        const timer = setTimeout(done, 2500);
        navigator.locks
          .request(USB_LOCK_NAME, () => {
            clearTimeout(timer);
            return new Promise((release) => {
              state.releaseLock = () => {
                state.releaseLock = null;
                release(undefined);
              };
              done();
            });
          })
          .catch(done);
      });
    } catch {
      /* proceed without cross-tab lock if unavailable */
    }
  }

  function releaseUsbLock() {
    const fn = state.releaseLock;
    state.releaseLock = null;
    fn?.();
  }

  /** Wait for an authorized ADB device to appear (e.g. after USB re-enumeration). */
  async function waitForUsbDevice(manager, preferredSerial = "", timeoutMs = REENUM_WAIT_MS) {
    const pick = async () => {
      const devs = await manager.getDevices();
      if (!devs.length) return null;
      if (preferredSerial) {
        const match = devs.find((d) => d.serial === preferredSerial);
        if (match) return match;
      }
      return devs[0];
    };
    const existing = await pick();
    if (existing) return existing;

    return new Promise((resolve) => {
      let finished = false;
      const finish = async () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        navigator.usb.removeEventListener("connect", onConnect);
        resolve(await pick());
      };
      const onConnect = () => {
        // Give the OS/Chromium a brief beat after USB connect before claiming
        setTimeout(finish, 150);
      };
      const timer = setTimeout(finish, timeoutMs);
      navigator.usb.addEventListener("connect", onConnect);
    });
  }

  const isLinux = /linux/i.test(navigator.userAgent || "");

  /** @param {string | null} text */
  function setStatus(text) {
    if (!statusPanel || !statusText) return;
    if (!text) {
      statusPanel.classList.add("d-none");
      return;
    }
    statusText.textContent = text;
    statusPanel.classList.remove("d-none");
  }

  /** @param {boolean} busy */
  function setConnecting(busy) {
    state.connecting = busy;
    connectBtn.disabled = busy;
    connectSpinner?.classList.toggle("d-none", !busy);
    connectIcon?.classList.toggle("d-none", busy);
    if (connectLabel) connectLabel.textContent = busy ? "Connecting..." : "Connect Phone";
  }

  function clearError() {
    errorPanel?.classList.add("d-none");
  }

  /** @param {unknown} err @param {string} [stage] */
  function showError(err, stage = "") {
    const info = diagnoseError(err, { stage, isLinux, isSecureContext: window.isSecureContext });
    if (errorTitle) errorTitle.textContent = info.title;
    if (errorDetail) errorDetail.textContent = info.detail;
    if (errorCommandWrap && errorCommand) {
      errorCommand.textContent = info.command;
      errorCommandWrap.classList.toggle("d-none", !info.command);
    }
    if (errorSteps) {
      errorSteps.replaceChildren(
        ...info.steps.map((step) => {
          const li = document.createElement("li");
          li.textContent = step;
          return li;
        }),
      );
    }
    if (errorRawWrap && errorRaw) {
      errorRaw.textContent = info.raw;
      errorRawWrap.classList.toggle("d-none", !info.raw || info.raw === info.detail);
    }
    errorPanel?.classList.remove("d-none");
    bootstrapAlert({ title: info.title, body: info.detail, color: "danger" });
  }

  function syncControlsUI() {
    // Video blackout button
    if (toggleVideoBtn) {
      toggleVideoBtn.setAttribute("aria-pressed", String(state.videoPaused));
      toggleVideoBtn.classList.toggle("btn-warning", state.videoPaused);
      toggleVideoBtn.classList.toggle("btn-outline-light", !state.videoPaused);
      const icon = toggleVideoBtn.querySelector("i");
      const label = toggleVideoBtn.querySelector("span");
      if (icon) icon.className = state.videoPaused ? "bi bi-camera-video-off" : "bi bi-camera-video";
      if (label) label.textContent = state.videoPaused ? "Blacked out" : "Video";
    }
    blackoutBadge?.classList.toggle("d-none", !state.connected || !state.videoPaused);

    // Audio mute button
    if (toggleAudioBtn) {
      const muted = state.audioMuted || !state.audioAvailable;
      toggleAudioBtn.setAttribute("aria-pressed", String(muted));
      toggleAudioBtn.disabled = !state.audioAvailable;
      toggleAudioBtn.classList.toggle("btn-warning", state.audioMuted && state.audioAvailable);
      toggleAudioBtn.classList.toggle("btn-outline-light", !state.audioMuted || !state.audioAvailable);
      const icon = toggleAudioBtn.querySelector("i");
      const label = toggleAudioBtn.querySelector("span");
      if (icon) icon.className = muted ? "bi bi-volume-mute" : "bi bi-volume-up";
      if (label) label.textContent = !state.audioAvailable ? "No Audio" : state.audioMuted ? "Muted" : "Audio";
    }

    // Touch / mouse forwarding button
    if (toggleTouchBtn) {
      toggleTouchBtn.setAttribute("aria-pressed", String(state.touchEnabled));
      toggleTouchBtn.classList.toggle("btn-info", state.touchEnabled);
      toggleTouchBtn.classList.toggle("btn-outline-light", !state.touchEnabled);
      const icon = toggleTouchBtn.querySelector("i");
      const label = toggleTouchBtn.querySelector("span");
      if (icon) icon.className = state.touchEnabled ? "bi bi-hand-index-thumb" : "bi bi-slash-circle";
      if (label) label.textContent = state.touchEnabled ? "Control On" : "Control Off";
    }
    canvas.classList.toggle("control-active", state.connected && state.touchEnabled && !state.videoPaused);

    // Controls container visibility
    if (controlsDock && revealZone) {
      controlsDock.classList.toggle("d-none", !state.connected);
      controlsDock.classList.toggle("controls-hidden", state.controlsHidden);
      revealZone.classList.toggle("d-none", !state.connected || !state.controlsHidden);
    }
  }

  function setVideoPaused(paused) {
    state.videoPaused = paused;
    renderer.setBlackedOut(paused);
    syncControlsUI();
  }

  function setAudioMuted(muted) {
    state.audioMuted = muted;
    audioPlayer.setMuted(muted);
    syncControlsUI();
  }

  function setTouchEnabled(enabled) {
    state.touchEnabled = enabled;
    syncControlsUI();
  }

  function setControlsHidden(hidden) {
    state.controlsHidden = hidden;
    syncControlsUI();
  }

  async function disconnect(reasonError = null, stage = "", { silent = false, notice = "" } = {}) {
    const wasConnected = state.connected;
    state.connected = false;
    state.videoWidth = 0;
    state.videoHeight = 0;

    try {
      state.videoDecoder?.dispose?.();
    } catch {
      /* ignore cleanup errors */
    }
    state.videoDecoder = null;

    try {
      await settleWithin(state.client?.close?.(), 800);
    } catch {
      /* ignore cleanup errors */
    }
    state.client = null;

    try {
      await settleWithin(state.adb?.close?.(), 800);
    } catch {
      /* ignore cleanup errors */
    }
    state.adb = null;

    const rawUsb = state.usbDevice;
    state.usbDevice = null;
    await safeCloseUsb(rawUsb);
    releaseUsbLock();

    await audioPlayer.close();
    renderer.clearBlack();
    state.controlsHidden = false;
    setupOverlay?.classList.remove("d-none");
    setStatus(null);
    setConnecting(false);
    syncControlsUI();

    if (reasonError) {
      showError(reasonError, stage);
    } else if (notice) {
      bootstrapAlert({ title: "Disconnected", body: notice, color: "info" });
    } else if (wasConnected && !silent) {
      bootstrapAlert({ title: "Disconnected", body: "Phone mirroring stopped.", color: "secondary" });
    }
  }

  /**
   * Authenticate ADB with two-tier timeout:
   * - If adbd sends no response within STUCK_AUTH_TIMEOUT_MS, treat it as stuck (caller can USB-reset & retry).
   * - Once adbd responds with AUTH (phone is alive and may show "Allow USB debugging?"), allow USER_AUTH_TIMEOUT_MS.
   */
  async function authenticateAdb(libs, device, connection) {
    const rawStore = new libs.AdbWebCredentialStore("WebUSB Phone Mirror");
    let phoneResponded = false;
    const trackedStore = {
      generateKey: () => {
        phoneResponded = true;
        return rawStore.generateKey();
      },
      iterateKeys: () => {
        phoneResponded = true;
        return rawStore.iterateKeys();
      },
    };

    let timerId = null;
    let settled = false;

    const timeoutPromise = new Promise((_, reject) => {
      const checkStuck = () => {
        if (settled) return;
        if (!phoneResponded) {
          safeCloseUsb(device.raw).catch(() => {});
          reject(Object.assign(new Error("Phone ADB daemon did not respond; resetting USB."), { code: "STUCK_AUTH" }));
          return;
        }
        timerId = setTimeout(() => {
          if (settled) return;
          safeCloseUsb(device.raw).catch(() => {});
          reject(
            Object.assign(new Error("Timed out waiting for ADB authentication (phone may be locked or offline)."), {
              code: "AUTH_TIMEOUT",
            }),
          );
        }, USER_AUTH_TIMEOUT_MS - STUCK_AUTH_TIMEOUT_MS);
      };
      timerId = setTimeout(checkStuck, STUCK_AUTH_TIMEOUT_MS);
    });

    try {
      const transport = await Promise.race([
        libs.AdbDaemonTransport.authenticate({
          serial: device.serial,
          connection,
          credentialStore: trackedStore,
        }),
        timeoutPromise,
      ]);
      settled = true;
      if (timerId) clearTimeout(timerId);
      return transport;
    } catch (err) {
      settled = true;
      if (timerId) clearTimeout(timerId);
      await safeCloseUsb(device.raw);
      throw err;
    }
  }

  async function connectPhone() {
    if (state.connecting) return;
    clearError();

    if (!("usb" in navigator)) {
      showError(new Error("WebUSB is not supported in this browser."), "webusb-unsupported");
      return;
    }
    if (typeof window.VideoDecoder === "undefined") {
      showError(new Error("WebCodecs VideoDecoder is not supported."), "webcodecs-unsupported");
      return;
    }

    if (state.connected) {
      await disconnect(null, "", { silent: true });
    }

    setConnecting(true);
    let stage = "init";

    try {
      // Initialize AudioContext inside the user click gesture so autoplay never blocks audio
      await audioPlayer.init();

      setStatus("Loading WebUSB ADB modules...");
      // Start fetching scrcpy-server in parallel with module load to minimize connect latency
      const serverFetch = fetchScrcpyServer().catch(() => null);
      const libs = await loadAdbLibs();
      state.libs = libs;

      const manager = libs.AdbDaemonWebUsbDeviceManager.BROWSER;
      if (!manager) {
        throw new Error("WebUSB is not supported in this browser.");
      }

      // First try already-authorized devices (one-click reconnect without browser picker!).
      // Fall back to requestDevice() immediately while user activation is fresh if 0 or >1 devices.
      stage = "request-device";
      let knownDevices = await manager.getDevices();
      let device = knownDevices.length === 1 ? knownDevices[0] : null;
      if (!device) {
        setStatus("Select your Android phone in the browser USB prompt...");
        device = await manager.requestDevice();
      }
      if (!device) {
        throw Object.assign(new Error("No device selected."), { name: "NotFoundError" });
      }
      const preferredSerial = device.serial;

      // Ask any other open phonetab tab to release USB cleanly before we claim it
      await acquireUsbLock();

      let adb = null;
      let client = null;
      let didUsbReset = false;
      let stuckAttempts = 0;

      for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt++) {
        // Re-fetch fresh USBDevice on retries (e.g. after USB re-enumeration or reset)
        if (attempt > 1) {
          setStatus(`Reconnecting to phone (attempt ${attempt}/${MAX_CONNECT_ATTEMPTS})...`);
          device = await waitForUsbDevice(manager, preferredSerial, REENUM_WAIT_MS);
          if (!device) {
            throw new Error("The phone disconnected while reconnecting.");
          }
        }
        state.usbDevice = device.raw;

        try {
          stage = "usb-connect";
          setStatus(
            attempt === 1
              ? "Claiming USB debugging interface..."
              : `Claiming USB interface (attempt ${attempt}/${MAX_CONNECT_ATTEMPTS})...`,
          );
          const connection = await device.connect();

          stage = "auth";
          setStatus("Authenticating ADB... Check your phone and tap 'Allow USB debugging' if prompted.");
          const transport = await authenticateAdb(libs, device, connection);
          adb = new libs.Adb(transport);
          state.adb = adb;

          stage = "fetch-server";
          setStatus("Fetching scrcpy server binary...");
          const serverBytes = (await serverFetch) ?? (await fetchScrcpyServer());

          stage = "push-server";
          setStatus("Uploading scrcpy server to phone...");
          const pushStream = new ReadableStream({
            start(controller) {
              controller.enqueue(serverBytes);
              controller.close();
            },
          });
          await libs.AdbScrcpyClient.pushServer(adb, pushStream, SCRCPY_SERVER_PATH);

          stage = "scrcpy-start";
          setStatus("Starting screen & audio stream...");
          const options = new libs.AdbScrcpyOptions3_3({
            video: true,
            videoCodec: "h264",
            audio: true,
            audioCodec: "raw",
            control: true,
            clipboardAutosync: false,
            cleanup: true,
          });

          client = await libs.AdbScrcpyClient.start(adb, SCRCPY_SERVER_PATH, options);
          state.client = client;
          break;
        } catch (err) {
          // Clean up any partial resources from this attempt before deciding whether to retry
          try {
            await settleWithin(client?.close?.(), 500);
          } catch {
            /* ignore */
          }
          client = null;
          state.client = null;
          try {
            await settleWithin(adb?.close?.(), 500);
          } catch {
            /* ignore */
          }
          adb = null;
          state.adb = null;

          const errCode = /** @type {any} */ (err)?.code;
          if (errCode === "AUTH_TIMEOUT") {
            stage = "auth-timeout";
            throw err;
          }

          const isLastAttempt = attempt >= MAX_CONNECT_ATTEMPTS;
          if (errCode === "STUCK_AUTH" && !isLastAttempt && stuckAttempts < 2) {
            stuckAttempts++;
            // Allow pending WebUSB transferIn error handlers (~100ms) to unwind before resetting
            await safeCloseUsb(device.raw);
            await sleep(200);
            if (!didUsbReset) {
              didUsbReset = true;
              setStatus("Phone ADB did not respond — resetting USB connection...");
              await resetUsbDevice(device.raw);
              await sleep(1000);
            } else {
              setStatus("Waiting for phone ADB to become ready...");
              await sleep(1000);
            }
            continue;
          }

          if (isBusyError(err) && !isLastAttempt) {
            const delay = BUSY_BACKOFF_MS[Math.min(attempt - 1, BUSY_BACKOFF_MS.length - 1)];
            setStatus(`USB interface is busy — retrying (${attempt}/${MAX_CONNECT_ATTEMPTS - 1})...`);
            await safeCloseUsb(device.raw);
            await sleep(delay);
            continue;
          }

          if (isTransientUsbError(err) && !isLastAttempt) {
            setStatus("Phone USB reset — waiting to reconnect...");
            if (!didUsbReset && attempt >= 2) {
              didUsbReset = true;
              await resetUsbDevice(device.raw);
            } else {
              await safeCloseUsb(device.raw);
            }
            await sleep(400);
            continue;
          }

          await safeCloseUsb(device.raw);
          if (errCode === "STUCK_AUTH") stage = "auth-timeout";
          throw err;
        }
      }

      if (!client || !device) {
        throw new Error("Could not establish connection to phone.");
      }

      // Consume server stdout so the process never blocks, and surface input permission errors
      let warnedInjectEvents = false;
      client.output
        .pipeTo(
          new WritableStream({
            write(line) {
              console.debug("[scrcpy]", line);
              if (!warnedInjectEvents && /inject_events|securityexception/i.test(line)) {
                warnedInjectEvents = true;
                bootstrapAlert({
                  title: "Touch control blocked by phone",
                  body: "Android denied INJECT_EVENTS. On Xiaomi/MIUI/HyperOS, enable 'USB debugging (Security settings)' in Developer Options, then reconnect.",
                  color: "warning",
                });
              }
            },
          }),
        )
        .catch(() => {});

      // Drain clipboard stream if active so the control socket never stalls
      client.clipboard?.pipeTo(new WritableStream({ write() {} })).catch(() => {});

      const videoStream = await client.videoStream;
      const decoder = new libs.WebCodecsVideoDecoder({
        codec: videoStream.metadata.codec,
        renderer,
      });
      state.videoDecoder = decoder;

      const updateSize = ({ width, height }) => {
        state.videoWidth = width;
        state.videoHeight = height;
        renderer.setSize(width, height);
      };
      if (videoStream.metadata.width && videoStream.metadata.height) {
        updateSize({ width: videoStream.metadata.width, height: videoStream.metadata.height });
      }
      videoStream.sizeChanged(updateSize);
      decoder.sizeChanged(updateSize);

      videoStream.stream.pipeTo(decoder.writable).catch((err) => {
        if (state.connected) disconnect(err, "stream");
      });

      // Audio stream (Android 11+); degrade gracefully if disabled or errored
      state.audioAvailable = false;
      if (client.audioStream) {
        const audioMeta = await client.audioStream;
        if (audioMeta.type === "success") {
          state.audioAvailable = true;
          audioMeta.stream
            .pipeTo(
              new WritableStream({
                write(packet) {
                  if (packet.type === "data") audioPlayer.enqueue(packet.data);
                },
              }),
            )
            .catch(() => {});
        } else {
          bootstrapAlert({
            title: "Audio unavailable",
            body: "Video is live, but phone audio could not be captured (requires Android 11+ and an app that allows audio capture).",
            color: "warning",
          });
        }
      }

      // Handle unexpected disconnection
      client.exited.then(() => {
        if (state.connected) {
          disconnect(new Error("The phone disconnected or stopped mirroring."), "disconnected");
        }
      });

      if (deviceName) {
        deviceName.textContent = device.name || device.serial || "Android Phone";
      }

      state.connected = true;
      state.videoPaused = false;
      renderer.setBlackedOut(false);
      setupOverlay?.classList.add("d-none");
      setStatus(null);
      setConnecting(false);
      syncControlsUI();
    } catch (err) {
      await disconnect(err, stage);
    }
  }

  // --- Touch & Mouse Control Forwarding ---
  function getVideoSize() {
    return {
      width: state.videoWidth || renderer.width || canvas.width,
      height: state.videoHeight || renderer.height || canvas.height,
    };
  }

  /** @param {PointerEvent} e @param {number} action */
  function sendPointer(e, action) {
    if (!state.connected || !state.touchEnabled || state.videoPaused) return;
    const controller = state.client?.controller;
    const libs = state.libs;
    if (!controller || !libs) return;

    const { width: videoWidth, height: videoHeight } = getVideoSize();
    const pos = mapClientToVideo(e.clientX, e.clientY, canvas.getBoundingClientRect(), videoWidth, videoHeight);
    if (!pos) return;

    const { AndroidMotionEventButton, ScrcpyPointerId } = libs;
    const buttonMap = [
      AndroidMotionEventButton.Primary,
      AndroidMotionEventButton.Tertiary,
      AndroidMotionEventButton.Secondary,
      AndroidMotionEventButton.Back,
      AndroidMotionEventButton.Forward,
    ];
    const actionButton = buttonMap[e.button] ?? AndroidMotionEventButton.Primary;
    const buttons =
      ((e.buttons & 1) ? AndroidMotionEventButton.Primary : 0) |
      ((e.buttons & 2) ? AndroidMotionEventButton.Secondary : 0) |
      ((e.buttons & 4) ? AndroidMotionEventButton.Tertiary : 0);

    const isUp = action === libs.AndroidMotionEventAction.Up || action === libs.AndroidMotionEventAction.Cancel;
    const pointerId = e.pointerType === "mouse" ? ScrcpyPointerId.Mouse : BigInt(e.pointerId);

    controller
      .injectTouch({
        action,
        pointerId,
        pointerX: pos.x,
        pointerY: pos.y,
        videoWidth,
        videoHeight,
        pressure: isUp ? 0 : e.pressure || 1,
        actionButton,
        buttons,
      })
      .catch((err) => console.error("[phonetab] injectTouch failed:", err));
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (!state.connected || !state.touchEnabled || state.videoPaused || !state.libs) return;
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    sendPointer(e, state.libs.AndroidMotionEventAction.Down);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!state.connected || !state.touchEnabled || state.videoPaused || !state.libs) return;
    if (e.pointerType === "mouse" && e.buttons === 0) return;
    e.preventDefault();
    sendPointer(e, state.libs.AndroidMotionEventAction.Move);
  });

  const handlePointerEnd = (e) => {
    if (!state.connected || !state.touchEnabled || state.videoPaused || !state.libs) return;
    e.preventDefault();
    sendPointer(e, state.libs.AndroidMotionEventAction.Up);
    if (canvas.hasPointerCapture?.(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
  };
  canvas.addEventListener("pointerup", handlePointerEnd);
  canvas.addEventListener("pointercancel", handlePointerEnd);

  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!state.connected || !state.touchEnabled || state.videoPaused || !state.client?.controller) return;
      e.preventDefault();
      const { width: videoWidth, height: videoHeight } = getVideoSize();
      const pos = mapClientToVideo(e.clientX, e.clientY, canvas.getBoundingClientRect(), videoWidth, videoHeight);
      if (!pos) return;
      const scrollX = Math.max(-1, Math.min(1, -e.deltaX / 120));
      const scrollY = Math.max(-1, Math.min(1, -e.deltaY / 120));
      state.client.controller
        .injectScroll({
          pointerX: pos.x,
          pointerY: pos.y,
          videoWidth,
          videoHeight,
          scrollX,
          scrollY,
          buttons: 0,
        })
        .catch((err) => console.error("[phonetab] injectScroll failed:", err));
    },
    { passive: false },
  );

  canvas.addEventListener("contextmenu", (e) => {
    if (state.connected && state.touchEnabled) e.preventDefault();
  });

  // --- Wire UI Controls ---
  async function sendKeyCode(keyCode) {
    if (!state.connected || !state.client?.controller || !state.libs) return;
    const { AndroidKeyEventAction, AndroidKeyEventMeta } = state.libs;
    const controller = state.client.controller;
    try {
      await controller.injectKeyCode({
        action: AndroidKeyEventAction.Down,
        keyCode,
        repeat: 0,
        metaState: AndroidKeyEventMeta.None,
      });
      await controller.injectKeyCode({
        action: AndroidKeyEventAction.Up,
        keyCode,
        repeat: 0,
        metaState: AndroidKeyEventMeta.None,
      });
    } catch (err) {
      console.error("[phonetab] injectKeyCode failed:", err);
    }
  }

  function triggerHome() {
    if (state.libs) sendKeyCode(state.libs.AndroidKeyCode.AndroidHome);
  }

  function triggerBack() {
    if (state.libs) sendKeyCode(state.libs.AndroidKeyCode.AndroidBack);
  }

  function triggerRecents() {
    if (state.libs) sendKeyCode(state.libs.AndroidKeyCode.AndroidAppSwitch);
  }

  function triggerNotifications() {
    if (!state.connected || !state.client?.controller) return;
    state.client.controller.expandNotificationPanel().catch((err) => console.error("[phonetab] expandNotificationPanel failed:", err));
  }

  connectBtn.addEventListener("click", connectPhone);
  toggleVideoBtn?.addEventListener("click", () => setVideoPaused(!state.videoPaused));
  toggleAudioBtn?.addEventListener("click", () => setAudioMuted(!state.audioMuted));
  toggleTouchBtn?.addEventListener("click", () => setTouchEnabled(!state.touchEnabled));
  navHomeBtn?.addEventListener("click", triggerHome);
  navBackBtn?.addEventListener("click", triggerBack);
  navRecentsBtn?.addEventListener("click", triggerRecents);
  navNotificationsBtn?.addEventListener("click", triggerNotifications);
  hideControlsBtn?.addEventListener("click", () => setControlsHidden(true));
  revealBtn?.addEventListener("click", () => setControlsHidden(false));
  disconnectBtn?.addEventListener("click", () => disconnect());

  copyCommandBtn?.addEventListener("click", async () => {
    const cmd = errorCommand?.textContent?.trim();
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      bootstrapAlert({ title: "Copied", body: `Copied "${cmd}" to clipboard.`, color: "success" });
    } catch {
      bootstrapAlert({ title: "Copy failed", body: `Run manually: ${cmd}`, color: "warning" });
    }
  });

  // Keyboard shortcuts for controls (work even when controls are hidden)
  document.addEventListener("keydown", (e) => {
    if (!state.connected) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = /** @type {HTMLElement | null} */ (e.target)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    const key = e.key.toLowerCase();
    if (key === "v") {
      e.preventDefault();
      setVideoPaused(!state.videoPaused);
    } else if (key === "m") {
      e.preventDefault();
      if (state.audioAvailable) setAudioMuted(!state.audioMuted);
    } else if (key === "t") {
      e.preventDefault();
      setTouchEnabled(!state.touchEnabled);
    } else if (key === "o" || e.key === "Home") {
      e.preventDefault();
      triggerHome();
    } else if (key === "b" || e.key === "Escape") {
      e.preventDefault();
      triggerBack();
    } else if (key === "r") {
      e.preventDefault();
      triggerRecents();
    } else if (key === "n") {
      e.preventDefault();
      triggerNotifications();
    } else if (key === "h") {
      e.preventDefault();
      setControlsHidden(!state.controlsHidden);
    }
  });

  // Release USB cleanly if another phonetab tab asks to take over
  usbChannel?.addEventListener("message", (event) => {
    if (event.data?.type === "release-usb" && event.data?.senderId !== tabId) {
      if (state.connected || state.usbDevice) {
        disconnect(null, "", { notice: "Phone connection was moved to another tab." });
      }
    }
  });

  // React immediately when the active phone is physically unplugged
  if ("usb" in navigator && typeof navigator.usb.addEventListener === "function") {
    navigator.usb.addEventListener("disconnect", (event) => {
      if (state.connected && state.usbDevice && event.device === state.usbDevice) {
        disconnect(new Error("The phone was disconnected."), "disconnected");
      }
    });
  }

  // Best-effort USB cleanup on tab close or reload so the next tab connects cleanly
  window.addEventListener("pagehide", () => {
    if (state.connected || state.usbDevice) {
      state.videoDecoder?.dispose?.();
      state.client?.close?.().catch?.(() => {});
      state.adb?.close?.().catch?.(() => {});
      safeCloseUsb(state.usbDevice).catch(() => {});
      releaseUsbLock();
    }
  });

  // Proactive check on page load if WebUSB is unavailable
  if (!("usb" in navigator)) {
    showError(new Error("WebUSB is not supported in this browser."), "webusb-unsupported");
  } else if (typeof window.VideoDecoder === "undefined") {
    showError(new Error("WebCodecs VideoDecoder is not supported."), "webcodecs-unsupported");
  }

  syncControlsUI();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initApp, { once: true });
} else {
  initApp();
}

/** @type {any} */ (window).__phonetab = {
  diagnoseError,
  decodePcm16Stereo,
  mapClientToVideo,
  isBusyError,
  isTransientUsbError,
};

export {
  SCRCPY_SERVER_URL,
  SCRCPY_SERVER_PATH,
  AUDIO_SAMPLE_RATE,
  AUDIO_CHANNELS,
  diagnoseError,
  decodePcm16Stereo,
  mapClientToVideo,
  isBusyError,
  isTransientUsbError,
};
