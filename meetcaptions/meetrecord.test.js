import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Browser } from "happy-dom";

const script = await readFile(fileURLToPath(new URL("./meetrecord.js", import.meta.url)), "utf8");
const browser = new Browser({ console });
let page;
let window;
let document;

// ---------- An in-memory folder that behaves like Chrome's File System Access ----------
// createWritable() writes to "<name>.crswap" and only replaces <name> on close(), as Chrome does.

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) out.set(p, (off += p.length) - p.length);
  return out;
};

class MemFileHandle {
  constructor(dir, name) {
    Object.assign(this, { dir, name, kind: "file" });
  }
  async getFile() {
    return new File([this.dir.items.get(this.name)], this.name, {
      lastModified: this.dir.mtimes.get(this.name) ?? Date.now(),
    });
  }
  async createWritable() {
    const { dir, name } = this;
    const swap = `${name}.crswap`;
    let data = new Uint8Array();
    dir.items.set(swap, data);
    return {
      async write(chunk) {
        const bytes = ArrayBuffer.isView(chunk)
          ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
          : new Uint8Array(await chunk.arrayBuffer());
        data = concat(data, bytes);
        dir.items.set(swap, data);
      },
      async close() {
        dir.items.delete(swap);
        dir.items.set(name, data);
      },
    };
  }
}

class MemDir {
  constructor(name) {
    Object.assign(this, { name, kind: "directory", items: new Map(), mtimes: new Map() });
  }
  async queryPermission() {
    return "granted";
  }
  async requestPermission() {
    return "granted";
  }
  async getDirectoryHandle(name, { create } = {}) {
    if (!this.items.has(name) && create) this.items.set(name, new MemDir(name));
    return this.items.get(name);
  }
  async getFileHandle(name, { create } = {}) {
    if (!this.items.has(name) && create) this.items.set(name, new Uint8Array());
    return new MemFileHandle(this, name);
  }
  async removeEntry(name) {
    this.items.delete(name);
  }
  async *entries() {
    for (const [name, item] of [...this.items])
      yield [name, item instanceof MemDir ? item : new MemFileHandle(this, name)];
  }
}

// ---------- A synthetic fragmented MP4 stream ----------

const box = (type, payload) => {
  const bytes = new Uint8Array(8 + payload);
  new DataView(bytes.buffer).setUint32(0, bytes.length);
  bytes.set(
    [...type].map((c) => c.charCodeAt(0)),
    4,
  );
  bytes.fill(payload % 251, 8);
  return bytes;
};
const header = concat(box("ftyp", 24), box("moov", 300));
const fragments = [1, 2, 3, 4].map((i) => concat(box("moof", 40 + i), box("mdat", 900 + i * 37)));
const stream = concat(header, ...fragments);

// ---------- A Chrome-like MP4 with Opus audio (track 1) and video (track 2) ----------

const u32 = (...nums) => {
  const bytes = new Uint8Array(4 * nums.length);
  nums.forEach((n, i) => new DataView(bytes.buffer).setUint32(4 * i, n));
  return bytes;
};
const u64 = (n) => concat(u32(Math.floor(n / 2 ** 32)), u32(n % 2 ** 32));
const ascii = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
const mk = (type, ...parts) => {
  const body = concat(...parts);
  return concat(u32(8 + body.length), ascii(type), body);
};
const trak = (id, handler, timescale) =>
  mk(
    "trak",
    mk("tkhd", u32(0, 0, 0, id, 0)),
    mk("mdia", mk("mdhd", u32(0, 0, 0, timescale, 0)), mk("hdlr", u32(0, 0), ascii(handler), u32(0, 0, 0))),
  );
const opusHeader = concat(mk("ftyp", ascii("isom")), mk("moov", trak(1, "soun", 48000), trak(2, "vide", 30000)));

// One fragment: audio packets stamped with Chrome's capture-time durations, each really 3 × 20 ms of Opus (TOC
// 0x7b, frame count 3), then one video frame.
function opusFragment(tfdt, durations) {
  const traf = (id, start, samples, dataOffset) =>
    mk(
      "traf",
      mk("tfhd", u32(0x020000, id)),
      mk("tfdt", u32(0x01000000), u64(start)),
      mk("trun", u32(0x00000301, samples.length, dataOffset), ...samples.map(([d, size]) => u32(d, size))),
    );
  const audio = durations.map((d) => [d, 3]);
  const build = (offset) =>
    mk(
      "moof",
      mk("mfhd", u32(0, 1)),
      traf(1, tfdt, audio, offset),
      traf(2, tfdt / 1.6, [[1000, 4]], offset + 3 * audio.length),
    );
  const moof = build(build(0).length + 8);
  const mdat = mk("mdat", ...durations.map(() => new Uint8Array([0x7b, 0x03, 0])), new Uint8Array([0, 0, 0, 1]));
  return concat(moof, mdat);
}

// Each track's [tfdt, durations] for every fragment in an MP4
function timing(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = { 1: [], 2: [] };
  const walk = (start, end, visit) => {
    for (let off = start; off < end; off += view.getUint32(off))
      visit(String.fromCharCode(...bytes.subarray(off + 4, off + 8)), off + 8, off + view.getUint32(off));
  };
  walk(0, bytes.length, (type, body, end) => {
    if (type !== "moof") return;
    walk(body, end, (type, body, end) => {
      if (type !== "traf") return;
      let id, tfdt, durations;
      walk(body, end, (type, b) => {
        if (type === "tfhd") id = view.getUint32(b + 4);
        if (type === "tfdt") tfdt = Number(view.getBigUint64(b + 4));
        if (type === "trun")
          durations = Array.from({ length: view.getUint32(b + 4) }, (_, i) => view.getUint32(b + 12 + 8 * i));
      });
      out[id].push([tfdt, durations]);
    });
  });
  return out;
}

// ---------- Capture API stubs ----------

let trackIds = 0;
const track = (kind, label = "") => ({
  kind,
  label,
  id: `t${++trackIds}`,
  readyState: "live",
  muted: false,
  stop: vi.fn(),
  clone: () => track(kind, label),
  getSettings: () => ({ displaySurface: "browser", width: 640, height: 360 }),
  addEventListener: vi.fn(),
});

// Video pipeline stubs: the generator records what it's fed; processors never deliver frames.
const processed = [];
class FakeGenerator {
  constructor() {
    Object.assign(this, { kind: "video", stop: vi.fn(), writable: { getWriter: () => ({ write: async () => {} }) } });
  }
}
class FakeProcessor {
  constructor({ track }) {
    processed.push(track);
    this.readable = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };
  }
}
class FakeCanvas {
  getContext() {
    return { canvas: this, fillRect() {}, drawImage() {}, fillText() {} };
  }
}
class FakeFrame {
  close() {}
}

class FakeStream {
  constructor(tracks = []) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
}

class FakeRecorder {
  static isTypeSupported = (type) => type.startsWith("video/mp4");
  constructor(stream, options) {
    Object.assign(this, { stream, options, state: "inactive", listeners: {} });
    FakeRecorder.last = this;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  emit(bytes) {
    this.ondataavailable({ data: new window.Blob([bytes]) });
  }
  stop() {
    this.state = "inactive";
    this.emit(this.tail ?? new Uint8Array());
    for (const fn of this.listeners.stop ?? []) fn();
  }
}

const gains = [];
class FakeAudioContext {
  currentTime = 0;
  createMediaStreamDestination() {
    return { channelCount: 2, stream: new FakeStream([track("audio")]) };
  }
  createMediaStreamSource() {
    return { connect: (node) => node };
  }
  createGain() {
    const gain = { gain: { value: 1, setTargetAtTime: vi.fn((v) => (gain.gain.value = v)) }, connect: (node) => node };
    gains.push(gain);
    return gain;
  }
  createAnalyser() {
    return { fftSize: 0, getFloatTimeDomainData: (buf) => buf.fill(0.1) };
  }
  async resume() {}
  async close() {}
}

function installCaptureStubs({ tabAudio = true } = {}) {
  const folder = new MemDir("Meetings");
  window.showDirectoryPicker = vi.fn(async () => folder);
  window.MediaRecorder = FakeRecorder;
  window.MediaStream = FakeStream;
  window.AudioContext = FakeAudioContext;
  window.MediaStreamTrackGenerator = FakeGenerator;
  window.MediaStreamTrackProcessor = FakeProcessor;
  window.OffscreenCanvas = FakeCanvas;
  window.VideoFrame = FakeFrame;
  const mediaDevices = {
    getDisplayMedia: vi.fn(async () => new FakeStream([track("video"), ...(tabAudio ? [track("audio")] : [])])),
    getUserMedia: vi.fn(async () => new FakeStream([track("audio")])),
  };
  Object.defineProperty(window.navigator, "mediaDevices", { value: mediaDevices, configurable: true });
  return { folder, mediaDevices };
}

const panel = () => document.getElementById("meetrecord-panel").shadowRoot;

// Lay out an element (happy-dom has no layout) and optionally attach a media stream
function place(node, [x, y, w, h], stream) {
  const rect = { x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
  node.getBoundingClientRect = () => rect;
  node.getClientRects = () => [rect];
  if (stream) Object.defineProperty(node, "srcObject", { value: stream, configurable: true });
}

// A Meet-like call: Priya's big tile, your small self view, and Meet's hidden <audio> for remote sound
function meeting({ audio = true } = {}) {
  document.body.innerHTML = `
    <div data-tile-media-id="priya" id="priya">Priya<video></video></div>
    <div data-tile-media-id="me" id="me">You<video></video></div>
    ${audio ? "<audio></audio>" : ""}`;
  const remote = track("video", "remote video");
  place(document.getElementById("priya"), [10, 10, 640, 360]);
  place(document.querySelector("#priya video"), [10, 10, 640, 360], new FakeStream([remote]));
  place(document.getElementById("me"), [700, 300, 200, 120]);
  place(
    document.querySelector("#me video"),
    [700, 300, 200, 120],
    new FakeStream([track("video", "Integrated Camera")]),
  );
  if (audio) place(document.querySelector("audio"), [0, 0, 0, 0], new FakeStream([track("audio", "remote audio")]));
  return { remote };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  page = browser.newPage();
  ({ window, document } = page.mainFrame);
  Object.defineProperty(window.location, "hostname", { value: "meet.google.com", configurable: true });
  gains.length = 0;
  processed.length = 0;
});

afterEach(() => page.close());
afterAll(async () => browser.close());

describe("meeting recorder bookmarklet", () => {
  it("names files by meeting app and local start time", () => {
    window.eval(script);
    const at = new Date(2026, 11, 4, 9, 5, 7);
    const { fileBase } = window.meetrecord;
    expect(fileBase("meet.google.com", at)).toBe("gmeet-2026-12-04-09-05-07");
    expect(fileBase("teams.cloud.microsoft", at)).toBe("teams-2026-12-04-09-05-07");
    expect(fileBase("teams.microsoft.com", at)).toBe("teams-2026-12-04-09-05-07");
    expect(fileBase("teams.live.com", at)).toBe("teams-2026-12-04-09-05-07");
    expect(fileBase("us02web.zoom.us", at)).toBe("zoom-2026-12-04-09-05-07");
    expect(fileBase("app.whereby.com", at)).toBe("whereby-2026-12-04-09-05-07");
  });

  it("mounts one panel outside <body>, re-shows it on a second click, and closes cleanly", () => {
    window.eval(script);
    window.eval(script);
    const hosts = document.querySelectorAll("#meetrecord-panel");
    expect(hosts).toHaveLength(1);
    expect(document.body.contains(hosts[0])).toBe(false); // kept out of the Element Capture target
    const root = panel();
    expect(root.querySelector(".bar").dataset.state).toBe("idle");
    expect(root.querySelector(".rec").textContent).toBe("Record");
    expect(root.querySelector(".folder").textContent).toBe("Folder…");
    root.querySelector(".close").click();
    expect(document.getElementById("meetrecord-panel")).toBeNull();
    expect(window.meetrecord).toBeUndefined();
  });

  it("remembers whether to record your mic", () => {
    window.eval(script);
    const mic = panel().querySelector(".mic");
    expect(mic.getAttribute("aria-pressed")).toBe("true");
    mic.click();
    expect(mic.getAttribute("aria-pressed")).toBe("false");
    expect(window.localStorage.getItem("meetrecord-mic")).toBe("off");
  });

  it("writes the stream into playable parts and merges them back byte for byte", async () => {
    window.eval(script);
    const parts = new MemDir("gmeet-x.parts");
    const sink = window.meetrecord.createSink(parts, 0); // rotate at every fragment
    // Deliver the stream in awkward slices, splitting box headers too
    for (const [a, b] of [
      [0, 5],
      [5, 400],
      [400, 1500],
      [1500, 3000],
      [3000, stream.length],
    ])
      sink.push(new window.Blob([stream.slice(a, b)]));
    await sink.close();

    expect([...parts.items.keys()].sort()).toEqual([
      "part-0001.mp4",
      "part-0002.mp4",
      "part-0003.mp4",
      "part-0004.mp4",
    ]);
    // Every part is self-contained: the header, then one fragment
    fragments.forEach((fragment, i) =>
      expect(parts.items.get(`part-000${i + 1}.mp4`)).toEqual(concat(header, fragment)),
    );
    expect(sink.bytes).toBe(stream.length);

    const folder = new MemDir("Meetings");
    folder.items.set(parts.name, parts);
    const size = await window.meetrecord.mergeParts(folder, parts, "gmeet-x.mp4");
    expect(size).toBe(stream.length);
    expect(folder.items.get("gmeet-x.mp4")).toEqual(stream);
    expect(folder.items.has(parts.name)).toBe(false);
  });

  it("restates Opus packet lengths so the audio timeline has no gaps at fragment joints", async () => {
    window.eval(script);
    const input = concat(
      opusHeader,
      opusFragment(0, [3097, 2144, 1008]), // Chrome: jittery stamps, last packet ~21 ms
      opusFragment(8700, [3001, 2993, 1008]), // stamped 60 samples (1.25 ms) late: jitter
      opusFragment(17280 + 4800, [2880, 2880, 1008]), // stamped 100 ms late: drift
      opusFragment(25920 + 480 + 24000, [2880, 2880, 1008]), // a 500 ms gap: real
    );
    const parts = new MemDir("gmeet-x.parts");
    const sink = window.meetrecord.createSink(parts, 0);
    for (let i = 0; i < input.length; i += 97) sink.push(new window.Blob([input.slice(i, i + 97)]));
    await sink.close();
    const folder = new MemDir("Meetings");
    folder.items.set(parts.name, parts);
    const size = await window.meetrecord.mergeParts(folder, parts, "gmeet-x.mp4");
    const output = folder.items.get("gmeet-x.mp4");
    expect(size).toBe(input.length);

    const audio = timing(output)[1];
    for (const [, durations] of audio) expect(durations).toEqual([2880, 2880, 2880]);
    expect(audio.map(([tfdt]) => tfdt)).toEqual([
      0,
      8640, // continues seamlessly
      17280 + 480, // edges 10 ms towards the capture clock
      25920 + 480 + 24000, // follows the gap
    ]);
    expect(timing(output)[2]).toEqual(timing(input)[2]); // video untouched
  });

  it("recovers committed parts and the readable part of a leftover swap file", async () => {
    window.eval(script);
    const folder = new MemDir("Meetings");
    const parts = await folder.getDirectoryHandle("teams-x.parts", { create: true });
    parts.items.set("part-0001.mp4", concat(header, fragments[0], fragments[1]));
    parts.items.set("part-0002.mp4", new Uint8Array()); // created, never committed
    parts.items.set("part-0002.mp4.crswap", concat(header, fragments[2], fragments[3].slice(0, 30))); // cut mid-box
    const size = await window.meetrecord.mergeParts(folder, parts, "teams-x.mp4");
    expect(folder.items.get("teams-x.mp4")).toEqual(concat(header, ...fragments.slice(0, 3)));
    expect(size).toBe(header.length + fragments[0].length + fragments[1].length + fragments[2].length);
  });

  it("offers to recover an interrupted recording when the folder is reopened", async () => {
    const { folder } = installCaptureStubs();
    const parts = await folder.getDirectoryHandle("gmeet-old.parts", { create: true });
    parts.items.set("part-0001.mp4", concat(header, fragments[0]));
    window.eval(script);
    panel().querySelector(".folder").click();
    await vi.waitFor(() => expect(panel().querySelector(".msg").textContent).toContain("1 recording was interrupted"));
    panel().querySelector(".msg button").click();
    await vi.waitFor(() => expect(panel().querySelector(".msg").textContent).toBe("Recovered gmeet-old.mp4"));
    expect(folder.items.get("gmeet-old.mp4")).toEqual(concat(header, fragments[0]));
  });

  it("does not offer to recover a recording another tab is still writing", async () => {
    const { folder } = installCaptureStubs();
    const parts = await folder.getDirectoryHandle("gmeet-live.parts", { create: true });
    parts.items.set("part-0001.mp4.crswap", concat(header, fragments[0])); // fresh swap file
    window.eval(script);
    panel().querySelector(".folder").click();
    await vi.waitFor(() => expect(panel().querySelector(".folder").textContent).toBe("Meetings"));
    await settle();
    expect(panel().querySelector(".msg").textContent).toBe("");
  });

  it("records the whole tab when the page has no meeting video, then pauses, resumes and saves", async () => {
    const { folder, mediaDevices } = installCaptureStubs();
    document.body.innerHTML = '<button data-is-muted="true" aria-label="Turn on microphone"></button>';
    window.eval(script);
    const root = panel();
    root.querySelector(".rec").click();
    await vi.waitFor(() => expect(window.meetrecord.state()).toBe("recording"));

    expect(mediaDevices.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ preferCurrentTab: true }));
    const recorder = FakeRecorder.last;
    expect(recorder.options).toMatchObject({ mimeType: "video/mp4;codecs=avc1,opus", videoBitsPerSecond: 600_000 });
    expect(root.querySelector(".bar").dataset.state).toBe("recording");
    expect(root.querySelector(".folder").textContent).toBe("Meetings");

    // Muted in the meeting: the mic is in the mix but silenced
    const micGain = gains.at(-1); // the mic channel is created last
    expect(micGain.gain.value).toBe(0);
    expect(root.querySelector(".mic").classList.contains("held")).toBe(true);
    document.body.firstElementChild.setAttribute("data-is-muted", "false");
    await vi.waitFor(() => expect(micGain.gain.value).toBe(1), { timeout: 2000 });

    recorder.emit(concat(header, fragments[0]));
    root.querySelector(".pause").click();
    expect(recorder.state).toBe("paused");
    expect(root.querySelector(".bar").dataset.state).toBe("paused");
    expect(root.querySelector(".pause").title).toBe("Resume");
    root.querySelector(".pause").click();
    expect(recorder.state).toBe("recording");
    recorder.emit(fragments[1]);

    recorder.tail = fragments[2];
    root.querySelector(".stop").click();
    await vi.waitFor(() => expect(window.meetrecord.state()).toBe("idle"));

    const saved = [...folder.items.keys()];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^gmeet-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d\.mp4$/);
    expect(folder.items.get(saved[0])).toEqual(concat(header, ...fragments.slice(0, 3)));
    expect(root.querySelector(".msg").textContent).toContain(`Saved ${saved[0]}`);
    expect(mediaDevices.getUserMedia).toHaveBeenCalled();
  });

  it("lets you pick a meeting video box, but not your own camera", async () => {
    installCaptureStubs();
    meeting();
    window.eval(script);
    panel().querySelector(".rec").click();
    const cands = [...panel().querySelectorAll(".cand")];
    expect(cands.map((c) => c.textContent)).toEqual(["Priya · 640×360", "You"]);
    expect(cands[1].classList.contains("self")).toBe(true);
    expect(panel().querySelector(".layer").classList.contains("picking")).toBe(true);
    expect(panel().querySelector(".msg").textContent).toContain("Click the video to record");

    cands[1].click(); // your own camera: ignored
    expect(window.meetrecord.state()).toBe("idle");
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    expect(panel().querySelector(".cand")).toBeNull();
    expect(panel().querySelector(".layer").classList.contains("picking")).toBe(false);
  });

  it("records a Meet box from its incoming stream and page audio, without a share prompt", async () => {
    const { folder, mediaDevices } = installCaptureStubs();
    const { remote } = meeting();
    window.eval(script);
    panel().querySelector(".rec").click();
    panel().querySelector(".cand").click();
    await vi.waitFor(() => expect(window.meetrecord.state()).toBe("recording"));

    expect(mediaDevices.getDisplayMedia).not.toHaveBeenCalled();
    expect(window.meetrecord.stats()).toMatchObject({ source: "Priya", audio: 1 });
    expect(processed).toHaveLength(1);
    expect(processed[0]).not.toBe(remote); // reads a clone, never the meeting's own track
    expect(processed[0].label).toBe("remote video");
    expect(panel().querySelector(".frame").style.display).toBe("block");
    expect(panel().querySelector(".frame").style.width).toBe("640px");
    expect(panel().querySelector(".msg").textContent).toBe("");

    FakeRecorder.last.tail = concat(header, fragments[0]);
    await window.meetrecord.stop();
    expect([...folder.items.keys()][0]).toMatch(/^gmeet-.*\.mp4$/);
    expect(panel().querySelector(".frame").style.display).toBe("none");
  });

  it("follows the box when the meeting swaps in a different video", async () => {
    installCaptureStubs();
    meeting();
    window.eval(script);
    panel().querySelector(".rec").click();
    panel().querySelector(".cand").click();
    await vi.waitFor(() => expect(window.meetrecord.state()).toBe("recording"));

    // Priya's tile moves away; Ravi's tile now fills the box
    place(document.getElementById("priya"), [700, 450, 200, 120]);
    place(document.querySelector("#priya video"), [700, 450, 200, 120]);
    document.body.insertAdjacentHTML("beforeend", '<div data-tile-media-id="ravi" id="ravi">Ravi<video></video></div>');
    place(document.getElementById("ravi"), [10, 10, 640, 360]);
    place(document.querySelector("#ravi video"), [10, 10, 640, 360], new FakeStream([track("video", "remote video")]));
    await vi.waitFor(() => expect(window.meetrecord.stats().source).toBe("Ravi"), { timeout: 2000 });
    expect(processed).toHaveLength(2);
    await window.meetrecord.stop();
  });

  it("asks to share the tab only for sound when the page has no meeting audio (Teams)", async () => {
    const { mediaDevices } = installCaptureStubs();
    meeting({ audio: false });
    mediaDevices.getDisplayMedia.mockRejectedValueOnce(
      Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }),
    );
    window.eval(script);
    panel().querySelector(".rec").click();
    panel().querySelector(".cand").click();
    await vi.waitFor(() => expect(window.meetrecord.state()).toBe("recording"));
    expect(mediaDevices.getDisplayMedia).toHaveBeenCalledOnce();
    expect(window.meetrecord.stats()).toMatchObject({ source: "Priya", audio: 0 });
    expect(panel().querySelector(".msg").textContent).toContain("Recording without the meeting's sound");
    await window.meetrecord.stop();
  });

  it("warns when the tab's audio isn't shared", async () => {
    installCaptureStubs({ tabAudio: false });
    window.eval(script);
    panel().querySelector(".rec").click();
    await vi.waitFor(() => expect(window.meetrecord.state()).toBe("recording"));
    expect(panel().querySelector(".msg").textContent).toContain("Tab audio isn't shared");
    expect(panel().querySelector(".meter.them").classList.contains("none")).toBe(true);
    await window.meetrecord.stop();
  });

  it("stays idle and quiet when the share prompt is cancelled", async () => {
    const { mediaDevices } = installCaptureStubs();
    mediaDevices.getDisplayMedia.mockRejectedValueOnce(
      Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }),
    );
    window.eval(script);
    panel().querySelector(".rec").click();
    await vi.waitFor(() => expect(mediaDevices.getDisplayMedia).toHaveBeenCalled());
    await settle();
    expect(window.meetrecord.state()).toBe("idle");
    expect(panel().querySelector(".msg").textContent).toBe("");
  });
});
