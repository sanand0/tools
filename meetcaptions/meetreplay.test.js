import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Browser } from "happy-dom";

const script = await readFile(fileURLToPath(new URL("./meetreplay.js", import.meta.url)), "utf8");
const browser = new Browser({ console });
let page;
let window;
let document;

// ---------- A synthetic MediaRecorder MP4: video track 1 (90 kHz), audio track 2 (48 kHz) ----------

const concat = (...parts) => new Uint8Array(parts.flatMap((p) => [...p]));
const u32 = (...nums) => concat(...nums.map((n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]));
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const mk = (type, ...parts) => {
  const body = concat(...parts);
  return concat(u32(8 + body.length), ascii(type), body);
};
const trak = (id, scale, ...extra) =>
  mk("trak", mk("tkhd", u32(0, 0, 0, id)), mk("mdia", mk("mdhd", u32(0, 0, 0, scale)), ...extra));
const avcC = mk("avcC", [1, 0x42, 0xc0, 0x20]);
const header = concat(mk("ftyp", ascii("isom")), mk("moov", trak(1, 90000, avcC), trak(2, 48000)));
const traf = (id, start) => mk("traf", mk("tfhd", u32(0, id)), mk("tfdt", u32(0x01000000, 0, start)));
const fragment = (seconds) =>
  concat(
    mk("moof", mk("mfhd", u32(0, 1)), traf(1, seconds * 90000), traf(2, (seconds + 0.01) * 48000)),
    mk("mdat", [seconds, 1, 2, 3]),
  );

// ---------- Capture and playback stubs ----------

const track = (kind, label) => ({
  kind,
  label,
  id: label + Math.random(),
  readyState: "live",
  muted: false,
  stop: vi.fn(),
  clone: () => track(kind, label),
});
const stream = (...tracks) => ({
  getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
  getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
});

let recorder;
let processed;
function installStubs() {
  processed = [];
  window.MediaStream = class {};
  window.MediaRecorder = class {
    static isTypeSupported = () => true;
    state = "inactive";
    constructor() {
      recorder = this;
    }
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
    }
    emit(bytes) {
      this.ondataavailable({ data: new window.Blob([bytes]) });
    }
  };
  window.MediaStreamTrackGenerator = class {
    stop() {}
    writable = { getWriter: () => ({ write: async () => {} }) };
  };
  window.MediaStreamTrackProcessor = class {
    constructor({ track }) {
      processed.push(track);
    }
    readable = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };
  };
  window.OffscreenCanvas = class {
    getContext() {
      return { canvas: this, fillRect() {}, drawImage() {}, fillText() {} };
    }
  };
  window.VideoFrame = class {
    close() {}
  };
  window.MediaSource = class {};
  window.AudioContext = class {
    resume() {}
    close() {}
    createMediaStreamDestination = () => ({ stream: stream(track("audio", "mix")) });
    createMediaStreamSource = () => ({ connect() {} });
  };
}

// The replay window: a second document with a MediaSource that records what's appended
function installPopup() {
  const other = browser.newPage();
  const win = other.mainFrame.window;
  const appended = [];
  const source = {
    appendBuffer(bytes) {
      appended.push(new Uint8Array(bytes));
      setTimeout(() => this.onupdateend());
    },
  };
  win.MediaSource = class {
    duration = NaN;
    addEventListener(type, fn) {
      setTimeout(fn);
    }
    addSourceBuffer = vi.fn(() => source);
  };
  win.URL.createObjectURL = () => "blob:replay";
  win.URL.revokeObjectURL = vi.fn();
  win.HTMLMediaElement.prototype.play = async () => {};
  const popup = {
    document: win.document,
    MediaSource: win.MediaSource,
    URL: win.URL,
    closed: false,
    focus: vi.fn(),
    close: vi.fn(() => (popup.closed = true)),
    addEventListener: (type, fn) => (popup[type] = fn),
  };
  window.open = vi.fn(() => popup);
  return { popup, appended };
}

function place(node, [x, y, w, h], srcObject) {
  const rect = { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
  node.getBoundingClientRect = () => rect;
  node.getClientRects = () => [rect];
  Object.defineProperty(node, "srcObject", { value: srcObject, configurable: true });
}
function meeting(...videos) {
  document.body.innerHTML = videos.map(() => "<div data-tile-media-id='x'><video></video></div>").join("") + "<audio></audio>";
  document.querySelectorAll("video").forEach((v, i) => place(v, videos[i].rect, stream(track("video", videos[i].label))));
  place(document.querySelector("audio"), [0, 0, 0, 0], stream(track("audio", "remote audio")));
}
const panel = () => document.getElementById("meetreplay-panel").shadowRoot;
const ready = (n) => vi.waitFor(() => expect(window.meetreplay.stats().fragments).toBe(n));

beforeEach(() => {
  page = browser.newPage();
  ({ window, document } = page.mainFrame);
  installStubs();
});
afterEach(() => {
  window.meetreplay?.close();
  return page.close();
});
afterAll(() => browser.close());

describe("Google Meet replay bookmarklet", () => {
  it("splits the recording into timed fragments, however its bytes arrive", async () => {
    window.eval(script);
    const buffer = window.meetreplay.createBuffer();
    const bytes = concat(header, fragment(0), fragment(2), fragment(4));
    for (let i = 0; i < bytes.length; i += 37) buffer.push(new window.Blob([bytes.slice(i, i + 37)]));
    await buffer.push(new window.Blob([]));
    expect(buffer.mime).toBe('video/mp4;codecs="avc1.42c020,opus"');
    expect(new Uint8Array(await buffer.init.arrayBuffer())).toEqual(header);
    expect(buffer.fragments.map((f) => f.start)).toEqual([0, 2, 4]);
    expect(new Uint8Array(await buffer.fragments[1].blob.arrayBuffer())).toEqual(fragment(2));
    expect([-1, 0, 1.9, 2, 99].map(buffer.at)).toEqual([0, 0, 0, 1, 2]);
  });

  it("captures the main incoming video only, but a grid whole, and never your own camera", () => {
    const self = { rect: [900, 0, 800, 600], label: "Integrated Camera" };
    meeting({ rect: [0, 0, 800, 450], label: "remote video" }, { rect: [0, 500, 160, 90], label: "remote video" }, self);
    window.eval(script);
    expect(window.meetreplay.stats()).toMatchObject({ videos: 1, audio: 1 });
    window.meetreplay.close();
    meeting({ rect: [0, 0, 400, 225], label: "remote video" }, { rect: [400, 0, 400, 225], label: "remote video" }, self);
    window.eval(script);
    expect(window.meetreplay.stats().videos).toBe(2);
    expect(processed.every((t) => t.label === "remote video")).toBe(true);
  });

  it("replays in one window, lets you choose the sound, and restores the meeting's sound on close", async () => {
    meeting({ rect: [0, 0, 800, 450], label: "remote video" });
    const { popup, appended } = installPopup();
    window.eval(script);
    const open = panel().querySelector(".open");
    expect(open.disabled).toBe(true); // nothing to replay yet
    recorder.emit(concat(header, fragment(0), fragment(2)));
    await ready(2);
    expect(open.disabled).toBe(false);

    open.click();
    open.click();
    expect(window.open).toHaveBeenCalledOnce();
    expect(window.open.mock.calls[0][2]).toContain("popup");
    expect(popup.focus).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(appended).toEqual([header, fragment(0), fragment(2)]));

    const live = document.querySelector("audio");
    const video = popup.document.querySelector("video");
    const hear = (value) => popup.document.querySelector(`input[value=${value}]`).click();
    expect([live.muted, video.muted]).toEqual([true, false]); // starts on the replay's sound
    hear("live");
    expect([live.muted, video.muted]).toEqual([false, true]);
    hear("both");
    expect([live.muted, video.muted]).toEqual([false, false]);
    hear("replay");
    expect([live.muted, video.muted]).toEqual([true, false]);

    popup.pagehide(); // the user closes the window
    expect(live.muted).toBe(false);
    panel().querySelector(".tab").click();
    expect(window.open.mock.calls[1][2]).toBe("");
  });

  it("leaves audio the meeting itself muted alone", async () => {
    meeting({ rect: [0, 0, 800, 450], label: "remote video" });
    document.querySelector("audio").muted = true;
    const { popup } = installPopup();
    window.eval(script);
    recorder.emit(concat(header, fragment(0)));
    await ready(1);
    panel().querySelector(".open").click();
    popup.pagehide();
    expect(document.querySelector("audio").muted).toBe(true);
  });

  it("says so when pop-ups are blocked", async () => {
    window.open = () => null;
    window.eval(script);
    recorder.emit(concat(header, fragment(0)));
    await ready(1);
    panel().querySelector(".open").click();
    expect(panel().querySelector(".msg").textContent).toContain("Allow pop-ups");
  });

  it("mounts once, and confirms before discarding more than a minute", async () => {
    window.eval(script);
    window.eval(script);
    expect(document.querySelectorAll("#meetreplay-panel")).toHaveLength(1);
    recorder.emit(concat(header, fragment(0), fragment(75)));
    await ready(2);
    panel().querySelector(".close").click();
    expect(panel().querySelector(".msg").textContent).toContain("Discard 1:15 of replay?");
    panel().querySelector(".msg button").click();
    expect(document.getElementById("meetreplay-panel")).toBeNull();
    expect(recorder.state).toBe("inactive");
  });
});
