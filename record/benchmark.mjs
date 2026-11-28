// Run from the repository root. See BENCHMARKS.md for inputs and interpretation.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const out = process.env.RECORD_BENCH_OUT || mkdtempSync(join(tmpdir(), "record-bench-"));
mkdirSync(out, { recursive: true });
const speech = "The recorder saves small files. Check the microphone before you start. Watch the green meter while sharing a video. Pause when you need a break.";
const second = "This is the sound from another tab. The weather is clear and the train arrives at a quarter past three.";
const run = (exe, args, options = {}) => execFileSync(exe, args, { maxBuffer: 32 * 1024 * 1024, ...options });
const ffmpeg = (...args) => {
  const options = typeof args.at(-1) === "object" ? args.pop() : {};
  return run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], options);
};
const raw = (name) => join(out, name + ".f32");
const renderSpeech = (sample, voice) => {
  // eSpeak NG synchronous PCM callback. Uses the shared library on Linux.
  const script = `
import ctypes as c
import sys
lib = c.CDLL("libespeak-ng.so.1")
rate = lib.espeak_Initialize(2, 0, None, 0)
if rate <= 0: raise RuntimeError("eSpeak initialization failed")
@c.CFUNCTYPE(c.c_int, c.POINTER(c.c_short), c.c_int, c.c_void_p)
def capture(samples, count, events):
    if samples: sys.stdout.buffer.write(c.string_at(samples, count * 2))
    return 0
lib.espeak_SetSynthCallback(capture)
lib.espeak_SetVoiceByName(sys.argv[1].encode())
text = sys.argv[2].encode()
lib.espeak_Synth(text, len(text) + 1, 0, 1, 0, 1, None, None)
if rate != 22050: raise RuntimeError("Unexpected eSpeak sample rate " + str(rate))
`;
  return run("uv", ["run", "--no-project", "python", "-c", script, voice, sample]);
};

const cases = ["speech", "silence", "noisy", "mixed"];
const mode = process.argv[2];
const portraitPath = process.env.RECORD_BENCH_PORTRAIT;
if (mode === "portrait" && !portraitPath) throw new Error("Set RECORD_BENCH_PORTRAIT to a local talking-head clip.");
if (mode !== "audio" && portraitPath) {
  ffmpeg("-stream_loop", "-1", "-i", portraitPath, "-an", "-t", "8",
    "-vf", "fps=15,scale=426:240:force_original_aspect_ratio=decrease,pad=426:240:(ow-iw)/2:(oh-ih)/2",
    "-pix_fmt", "yuv420p", "-f", "rawvideo", join(out, "portrait.yuv"));
}
if (!mode || mode === "audio") {
  if (process.env.RECORD_BENCH_SPEECH) {
    ffmpeg("-i", process.env.RECORD_BENCH_SPEECH, "-af", "apad", "-t", "12", "-ar", "48000", "-ac", "1", "-f", "f32le", raw("speech"));
  } else {
    writeFileSync(join(out, "tts.s16"), renderSpeech(speech, "en-us"));
    ffmpeg("-f", "s16le", "-ar", "22050", "-ac", "1", "-i", join(out, "tts.s16"),
      "-af", "volume=0.65,apad", "-t", "12", "-ar", "48000", "-f", "f32le", raw("speech"));
    writeFileSync(join(out, "reference.txt"), speech + "\n");
  }
  writeFileSync(join(out, "tab.s16"), renderSpeech(second, "en-gb"));
  ffmpeg("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "12", "-f", "f32le", raw("silence"));
  ffmpeg("-f", "f32le", "-ar", "48000", "-ac", "1", "-i", raw("speech"),
    "-f", "lavfi", "-i", "anoisesrc=r=48000:a=0.045:c=pink:s=7", "-filter_complex",
    "amix=duration=first:normalize=0", "-f", "f32le", raw("noisy"));
  ffmpeg("-f", "f32le", "-ar", "48000", "-ac", "1", "-i", raw("speech"), "-f", "s16le",
    "-ar", "22050", "-ac", "1", "-i", join(out, "tab.s16"), "-filter_complex",
    "[1:a]adelay=1800,volume=0.65,aresample=48000[tab];[0:a][tab]amix=duration=first:normalize=0,volume=0.5",
    "-f", "f32le", raw("mixed"));
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/portrait" && portraitPath) return res.end(readFileSync(join(out, "portrait.yuv")));
  const name = url.searchParams.get("pcm");
  res.end(cases.includes(name) ? readFileSync(raw(name)) : "<!doctype html><title>Recorder benchmark</title>");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: process.env.RECORD_BENCH_BROWSER || "/usr/bin/google-chrome",
  env: { ...process.env, XDG_CONFIG_HOME: out, XDG_CACHE_HOME: out },
  args: ["--autoplay-policy=no-user-gesture-required"],
});

const session = await browser.newBrowserCDPSession();
const processes = async () => (await session.send("SystemInfo.getProcessInfo")).processInfo;
const measure = async (fn, arg) => {
  const before = await processes();
  const start = performance.now();
  const result = await page.evaluate(fn, arg);
  const after = await processes();
  const clock = new Map(before.map(({ id, cpuTime }) => [id, cpuTime]));
  const cpuMs = after.reduce((sum, { id, cpuTime }) => sum + 1000 * (cpuTime - (clock.get(id) ?? cpuTime)), 0);
  return { ...result, wallMs: Math.round(performance.now() - start), cpuMs: Math.round(cpuMs) };
};
const page = await browser.newPage();
await page.goto("http://127.0.0.1:" + server.address().port);
console.log(JSON.stringify({ browser: browser.version(), out }));

async function measureAudio({ name, method, rates }) {
  const streamBytes = async (blob) => Array.from(new Uint8Array(await blob.arrayBuffer()));
  const pcm = new Float32Array(await (await fetch("?pcm=" + name)).arrayBuffer());
  if (method === "mediarecorder") {
    const context = new AudioContext({ sampleRate: 48000 });
    const source = context.createBufferSource();
    source.buffer = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate: 48000 });
    source.buffer.copyToChannel(pcm, 0);
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 1;
    source.connect(destination);
    const recorders = rates.map(bitrate => new MediaRecorder(destination.stream, {
      mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: bitrate, audioBitrateMode: "variable",
    }));
    const done = recorders.map(recorder => new Promise(resolve => {
      const parts = [];
      recorder.ondataavailable = event => parts.push(event.data);
      recorder.onstop = async () => resolve(await streamBytes(new Blob(parts)));
      recorder.start();
    }));
    await context.resume();
    source.start();
    await new Promise(resolve => { source.onended = resolve; });
    recorders.forEach(recorder => recorder.stop());
    const files = await Promise.all(done);
    await context.close();
    return { files };
  }
  const files = [];
  for (const bitrate of rates) {
    const config = {
      codec: "opus", sampleRate: 48000, numberOfChannels: 1, bitrate, bitrateMode: "variable",
      opus: { application: "voip", signal: "voice", complexity: 10, usedtx: method === "dtx", format: "opus" },
    };
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) throw new Error(JSON.stringify(support));
    let head;
    let error;
    const packets = [];
    const encoder = new AudioEncoder({
      output(chunk, metadata) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        packets.push({ timestamp: chunk.timestamp, bytes: Array.from(bytes) });
        if (metadata.decoderConfig?.description) head = Array.from(new Uint8Array(metadata.decoderConfig.description));
      },
      error: e => { error = e; },
    });
    encoder.configure(config);
    for (let offset = 0; offset < pcm.length; offset += 960) {
      const data = pcm.subarray(offset, offset + 960);
      const frame = new AudioData({
        data, format: "f32", sampleRate: 48000, numberOfChannels: 1, numberOfFrames: data.length,
        timestamp: offset * 1_000_000 / 48000,
      });
      encoder.encode(frame);
      frame.close();
    }
    await encoder.flush();
    encoder.close();
    if (error) throw error;
    files.push({ head, packets, config: support.config });
  }
  return { files };
}

// Benchmark-only Ogg wrapper. One second of packets per page, with granules in 48 kHz samples.
function ogg({ head, packets }, inputSamples) {
  const tag = Buffer.from("OpusTags\x05\0\0\0bench\0\0\0\0");
  const pages = [];
  let granule = 0;
  if (!head) {
    head = Buffer.alloc(19);
    head.write("OpusHead");
    head[8] = 1;
    head[9] = 1;
    head.writeUInt16LE(312, 10); // libopus VOIP lookahead at 48 kHz.
    head.writeUInt32LE(48000, 12);
  }
  const preskip = Buffer.from(head).readUInt16LE(10);
  const page = (items, flag, samples) => {
    const laces = items.flatMap(bytes => [...Array(Math.floor(bytes.length / 255)).fill(255), bytes.length % 255]);
    const header = Buffer.alloc(27);
    header.write("OggS");
    header[5] = flag;
    header.writeBigUInt64LE(BigInt(samples), 6);
    header.writeUInt32LE(1, 14);
    header.writeUInt32LE(pages.length, 18);
    header[26] = laces.length;
    const buffer = Buffer.concat([header, Buffer.from(laces), ...items.map(bytes => Buffer.from(bytes))]);
    let crc = 0;
    for (const byte of buffer) {
      crc ^= byte << 24;
      for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
    buffer.writeUInt32LE(crc >>> 0, 22);
    pages.push(buffer);
  };
  page([head], 2, 0);
  page([tag], 0, 0);
  // Ogg packets advance the decoder clock. Reinsert 20 ms silence packets for DTX gaps so the
  // speech remains at the right time and the file keeps its original length.
  const silent = [0xf8, 0xff, 0xfe];
  const timed = new Map(packets.map(({ timestamp, bytes }) => [Math.round(timestamp / 20000), bytes]));
  packets = Array.from({ length: Math.ceil((inputSamples + preskip) / 960) }, (_, index) => timed.get(index) ?? silent);
  for (let index = 0; index < packets.length; index += 50) {
    const group = packets.slice(index, index + 50);
    const last = index + group.length === packets.length;
    granule += group.length * 960;
    page(group, last ? 4 : 0, last ? Math.min(granule, inputSamples + preskip) : granule);
  }
  return Buffer.concat(pages);
}

async function audio() {
  for (const name of cases) {
    for (const method of ["mediarecorder", "webcodecs", "dtx"]) {
      const rates = name === "mixed" && method === "mediarecorder" ? [6000, 8000, 10000, 12000, 24000] : [6000, 8000, 10000, 12000];
      const { files, ...timing } = await measure(measureAudio, { name, method, rates });
      const results = files.map((file, i) => {
        const webCodecs = method !== "mediarecorder";
        const bytes = webCodecs ? ogg(file, readFileSync(raw(name)).length / 4) : Buffer.from(file);
        const path = join(out, [name, method, rates[i]].join("-") + (webCodecs ? ".opus" : ".webm"));
        writeFileSync(path, bytes);
        // Decode the complete result, so a malformed or truncated stream fails the benchmark.
        const decoded = ffmpeg("-i", path, "-ar", "48000", "-ac", "1", "-f", "f32le", "pipe:1");
        return { rate: rates[i], bytes: bytes.length, seconds: decoded.length / (4 * 48000), packets: file.packets?.length, opus: file.config?.opus };
      });
      console.log(JSON.stringify({ name, method, ...timing, results }));
    }
    const path = join(out, name + "-ffmpeg-12000.opus");
    const start = performance.now();
    ffmpeg("-f", "f32le", "-ar", "48000", "-ac", "1", "-i", raw(name),
      "-c:a", "libopus", "-b:a", "12k", "-ac", "1", "-application", "voip", "-vbr", "on", "-compression_level", "10", path);
    console.log(JSON.stringify({ name, method: "ffmpeg", rate: 12000, bytes: readFileSync(path).length, wallMs: Math.round(performance.now() - start) }));
  }
}


async function measureVideo({ codec, architecture, accelerated, kind }) {
  // Self-contained so exactly the same encoder/decoder loop also runs in a dedicated worker.
  function makeEncoder(config) {
    const packets = [];
    let decoded = 0;
    let queue = 0;
    let dropped = 0;
    const decoder = new VideoDecoder({ output: frame => { decoded++; frame.close(); }, error: e => { throw e; } });
    const encoder = new VideoEncoder({
      output(chunk) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        packets.push({ bytes: Array.from(bytes), timestamp: chunk.timestamp });
        decoder.decode(chunk);
      },
      error: e => { throw e; },
    });
    decoder.configure({ codec: config.codec });
    encoder.configure(config);
    return {
      encode(frame) {
        queue = Math.max(queue, encoder.encodeQueueSize);
        if (encoder.encodeQueueSize <= 1 && decoder.decodeQueueSize <= 2) {
          encoder.encode(frame, { keyFrame: packets.length === 0 });
        } else dropped++;
        frame.close();
      },
      async finish() {
        await encoder.flush();
        await decoder.flush();
        encoder.close();
        decoder.close();
        return { packets, decoded, queue, dropped };
      },
    };
  }
  const screen = kind === "screen";
  const [width, height, fps, bitrate] = screen ? [1280, 720, 5, 96000] : [426, 240, 15, 48000];
  const config = {
    codec: codec === "av1" ? "av01.0.08M.08" : "vp09.00.41.08",
    width, height, bitrate, framerate: fps, latencyMode: "realtime",
    hardwareAcceleration: accelerated ? "prefer-hardware" : "prefer-software",
  };
  if (!(await VideoEncoder.isConfigSupported(config)).supported) return { supported: false };
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  const draw = (index) => {
    if (!screen) {
      const stride = width * height * 1.5;
      const bytes = window.portrait.subarray(index * stride, (index + 1) * stride);
      const frame = new VideoFrame(bytes, { format: "I420", codedWidth: width, codedHeight: height, timestamp: 0 });
      context.drawImage(frame, 0, 0);
      frame.close();
      return;
    }
    context.fillStyle = "#f9faf9";
    context.fillRect(0, 0, width, height);
    const phase = Math.floor(index / (fps * 2));
    context.fillStyle = "#141a2a";
    context.font = "30px sans-serif";
    context.fillText(["Recording settings", "Scrolling logs", "Live coding", "Results"][phase], 45, 52);
    context.font = "20px monospace";
    context.fillText("Record a test clip before the meeting", 45, 96);
    for (let row = 0; row < 25; row++) {
      const y = 145 + row * 25 - (phase === 1 ? 7 * (index % 10) : 0);
      if (y < 120) continue;
      context.fillStyle = row % 2 ? "#254060" : "#1d2031";
      const line = phase === 2 && row === 10 ? "console.log(recording." + "audioLevel);".slice(0, index % 10)
        : "const value = samples.filter(sample => sample.level > " + (row + 2) + ");";
      context.fillText(line, 45, y);
    }
    if (phase === 3) {
      context.fillStyle = "#1d5d58";
      context.fillRect(805, 145, 410, 410);
      context.fillStyle = "#fff";
      context.fillText("Selected test results", 855, 210);
    }
  };
  draw(0);
  let recorder;
  let chunks;
  let stopped;
  let track;
  if (architecture === "dual") {
    [track] = canvas.captureStream(0).getVideoTracks();
    recorder = new MediaRecorder(new MediaStream([track]), {
      mimeType: "video/webm;codecs=" + (codec === "av1" ? "av01" : "vp9"),
      videoBitsPerSecond: bitrate,
    });
    chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
  }
  let worker;
  let encoder;
  let workerDone;
  if (architecture === "worker") {
    const source = `
      const encoder = (${makeEncoder.toString()})(${JSON.stringify(config)});
      onmessage = async ({data}) => {
        if (data) encoder.encode(data);
        else postMessage(await encoder.finish());
      };
    `;
    worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
    workerDone = new Promise((resolve, reject) => { worker.onmessage = ({ data }) => resolve(data); worker.onerror = reject; });
  } else encoder = makeEncoder(config);
  const start = performance.now();
  let lateFrames = 0;
  for (let index = 0; index < fps * 8; index++) {
    const target = start + index * 1000 / fps;
    await new Promise(resolve => setTimeout(resolve, Math.max(0, target - performance.now())));
    if (performance.now() - target > 1000 / fps) lateFrames++;
    draw(index);
    track?.requestFrame();
    const frame = new VideoFrame(canvas, { timestamp: Math.round(index * 1_000_000 / fps) });
    if (worker) worker.postMessage(frame, [frame]);
    else encoder.encode(frame);
  }
  await new Promise(resolve => setTimeout(resolve, 1000 / fps));
  if (worker) worker.postMessage(null);
  if (recorder) {
    recorder.stop();
    await stopped;
    track.stop();
  }
  const result = await (workerDone ?? encoder.finish());
  worker?.terminate();
  const recorded = chunks ? Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())) : null;
  return { ...result, recorded, lateFrames, width, height, fps, expected: fps * 8 };
}

function ivf({ width, height, fps, packets }, codec) {
  const header = Buffer.alloc(32);
  header.write("DKIF");
  header.writeUInt16LE(32, 6);
  header.write(codec === "av1" ? "AV01" : "VP90", 8);
  header.writeUInt16LE(width, 12);
  header.writeUInt16LE(height, 14);
  header.writeUInt32LE(fps, 16);
  header.writeUInt32LE(1, 20);
  header.writeUInt32LE(packets.length, 24);
  return Buffer.concat([header, ...packets.flatMap(({ bytes, timestamp }) => {
    const packet = Buffer.alloc(12);
    packet.writeUInt32LE(bytes.length);
    packet.writeBigUInt64LE(BigInt(Math.round(timestamp * fps / 1_000_000)), 4);
    return [packet, Buffer.from(bytes)];
  })]);
}

async function video() {
  const inspect = path => JSON.parse(run("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,nb_read_frames:format=size", "-of", "json", path]));
  if (portraitPath) {
    await page.evaluate(async () => {
      window.portrait = new Uint8Array(await (await fetch("/portrait")).arrayBuffer());
      if (window.portrait.length !== 426 * 240 * 1.5 * 120) throw new Error("Incomplete portrait fixture");
    });
  }
  const cases = mode === "portrait" ? ["portrait"] : ["screen"];
  if (mode !== "portrait" && portraitPath) cases.push("portrait");
  for (const kind of cases) {
    for (const [codec, architecture, accelerated] of [
      ["av1", "dual", false], ["vp9", "dual", false], ["av1", "single", false], ["av1", "worker", false],
      ["vp9", "single", false], ["vp9", "worker", false], ["av1", "single", true], ["vp9", "single", true],
    ]) {
      const { packets, recorded, ...result } = await measure(measureVideo, { codec, architecture, accelerated, kind });
      const label = [kind, codec, architecture, accelerated ? "hardware" : "software"].join("-");
      if (!packets) {
        console.log(JSON.stringify({ label, ...result }));
        continue;
      }
      const path = join(out, label + ".webm");
      const preview = join(out, label + "-preview.webm");
      ffmpeg("-f", "ivf", "-i", "pipe:0", "-c", "copy", preview, { input: ivf({ ...result, packets }, codec) });
      if (recorded) writeFileSync(path, Buffer.from(recorded));
      console.log(JSON.stringify({ label, ...result, preview: inspect(preview), recorded: recorded && inspect(path) }));
    }
  }
}
try {
  if (!mode || mode === "audio") await audio();
  if (mode !== "audio") await video();
} finally {
  await browser.close();
  server.close();
}
