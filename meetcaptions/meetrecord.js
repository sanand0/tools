// @ts-check
// Bookmarklet: record the current meeting tab (picture + meeting audio + your mic) into a local folder.
(function (root) {
  const doc = root.document;
  if (root.meetrecord?.mounted?.()) return root.meetrecord.show();

  const CFG = {
    partMs: 30_000, // commit a playable part file this often, so a crash loses at most this much
    maxWidth: 1280,
    maxHeight: 720,
    fps: 15,
    videoBps: 600_000,
    audioBps: 48_000,
    keyframeMs: 5_000,
    ...root.meetrecordConfig,
  };
  const MIME = ["video/mp4;codecs=avc1,opus", "video/mp4;codecs=avc1,mp4a.40.2", "video/mp4"];
  const MIC_ERRORS = {
    NotAllowedError: "this site may not use it",
    NotFoundError: "no mic was found",
    NotReadableError: "another app is using it",
  };
  const PART_RE = /^part-\d{4}\.mp4(\.crswap)?$/;
  const store = root.localStorage;

  // ---------- Naming ----------

  const pad = (n) => String(n).padStart(2, "0");
  function filePrefix(host = root.location.hostname) {
    if (host === "meet.google.com") return "gmeet";
    if (/(^|\.)teams\.(microsoft\.com|live\.com|cloud\.microsoft)$/.test(host)) return "teams";
    if (/(^|\.)zoom\.(us|com)$/.test(host)) return "zoom";
    if (/(^|\.)webex\.com$/.test(host)) return "webex";
    return host.replace(/^(www|app|web)\./, "").split(".")[0] || "meeting";
  }
  function fileBase(host, d = new Date()) {
    const date = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
    return `${filePrefix(host)}-${date}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  }
  const mb = (bytes) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
  const clock = (ms) => {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    return `${h ? `${h}:${pad(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${pad(s % 60)}`;
  };

  // ---------- Fragmented MP4 → rotating part files ----------
  // MediaRecorder's MP4 is [ftyp moov] then [moof mdat]* fragments. Each part file gets the header plus whole
  // fragments, so every committed part plays alone, and header + all fragments is the original stream.

  function readBox(view, off) {
    let size = view.getUint32(off);
    const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => view.getUint8(off + i)));
    if (size === 1) size = view.byteLength - off >= 16 ? Number(view.getBigUint64(off + 8)) : Infinity;
    return { size, type }; // size < 8 means the data isn't valid MP4
  }

  function* children(view, start, end) {
    for (let off = start; off + 8 <= end;) {
      const { size, type } = readBox(view, off);
      if (size < 8 || off + size > end) return;
      yield { type, body: off + (view.getUint32(off) === 1 ? 16 : 8), end: off + size };
      off += size;
    }
  }
  const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const child = (view, box, type) => [...children(view, box.body, box.end)].find((b) => b.type === type);
  const isV1 = (view, box) => view.getUint8(box.body) === 1;

  // Audio tracks in the MP4 header (ftyp + moov): track id → timescale
  function audioTracks(header) {
    const view = viewOf(header);
    const tracks = new Map();
    for (const moov of children(view, 0, header.length)) {
      if (moov.type !== "moov") continue;
      for (const trak of children(view, moov.body, moov.end)) {
        const tkhd = trak.type === "trak" && child(view, trak, "tkhd");
        const mdia = tkhd && child(view, trak, "mdia");
        const hdlr = mdia && child(view, mdia, "hdlr");
        const mdhd = mdia && child(view, mdia, "mdhd");
        if (!mdhd || !hdlr || view.getUint32(hdlr.body + 8) !== 0x736f756e) continue; // "soun"
        const id = view.getUint32(tkhd.body + (isV1(view, tkhd) ? 20 : 12));
        tracks.set(id, view.getUint32(mdhd.body + (isV1(view, mdhd) ? 20 : 12)));
      }
    }
    return tracks;
  }

  // Samples (at 48 kHz) in an Opus packet, from its TOC byte (RFC 6716 §3.1). 0 if invalid.
  function opusSamples(toc, next) {
    const config = toc >> 3;
    const frame =
      config < 12
        ? [480, 960, 1920, 2880][config & 3]
        : config < 16
          ? [480, 960][config & 1]
          : [120, 240, 480, 960][config & 3];
    const count = [1, 2, 2, next & 0x3f][toc & 3];
    return frame * count <= 5760 ? frame * count : 0;
  }

  // Chrome's MP4 writer times audio packets by capture time. Each packet holds exactly 60 ms, but is stamped
  // 40–75 ms long, and the last in each 5-second fragment just 21 ms, so the timeline jumps ~40 ms at every
  // fragment. Players that follow timestamps (e.g. GStreamer) resync there, which sounds like a blip.
  // This restates each packet's real length and keeps the audio timeline continuous, edging towards the capture
  // clock by at most 10 ms a fragment (players absorb that) so long recordings stay in sync with the video.
  function retimeAudio(moof, mdat, tracks, ends) {
    const view = viewOf(moof);
    for (const traf of children(view, 8, moof.length)) {
      if (traf.type !== "traf") continue;
      const [tfhd, tfdt, trun] = ["tfhd", "tfdt", "trun"].map((type) => child(view, traf, type));
      const id = tfhd && view.getUint32(tfhd.body + 4);
      const scale = tracks.get(id);
      const flags = trun ? view.getUint32(trun.body) & 0xffffff : 0;
      // Only the layout Chrome writes: data offset, per-sample durations and sizes, data addressed from this moof
      if (!scale || !tfdt || view.getUint32(tfhd.body) & 1 || (flags & 0x301) !== 0x301) continue;
      const count = view.getUint32(trun.body + 4);
      const entry = 4 * [0x100, 0x200, 0x400, 0x800].filter((f) => flags & f).length;
      const first = trun.body + 12 + (flags & 4 ? 4 : 0);
      let pos = view.getInt32(trun.body + 8) - moof.length; // the mdat follows the moof
      const durations = [];
      for (let i = 0, off = first; i < count; i++, off += entry) {
        const size = view.getUint32(off + 4);
        durations.push(pos >= 0 && pos + size <= mdat.length ? opusSamples(mdat[pos], mdat[pos + 1]) : 0);
        pos += size;
      }
      if (durations.some((d) => !d)) continue;

      const v1 = isV1(view, tfdt);
      const stamped = v1 ? Number(view.getBigUint64(tfdt.body + 4)) : view.getUint32(tfdt.body + 4);
      let start = stamped;
      if (ends.has(id)) {
        const drift = stamped - ends.get(id);
        // Within jitter (Chrome's is ~15 ms): continue seamlessly. A real gap (over 200 ms): follow it.
        // In between: edge 10 ms towards it.
        if (Math.abs(drift) <= scale * 0.03) start = ends.get(id);
        else if (Math.abs(drift) <= scale * 0.2) start = ends.get(id) + Math.sign(drift) * Math.round(scale * 0.01);
      }
      if (v1) view.setBigUint64(tfdt.body + 4, BigInt(start));
      else view.setUint32(tfdt.body + 4, start);
      let total = 0;
      durations.forEach((samples, i) => {
        const duration = Math.round((samples * scale) / 48000);
        view.setUint32(first + i * entry, duration);
        total += duration;
      });
      ends.set(id, start + total);
    }
  }

  function createSink(partsDir, partMs = CFG.partMs) {
    let pending = new Uint8Array(0);
    let headerParts = [];
    let header = null;
    let writable = null;
    let part = 0;
    let partStart = 0;
    let tracks = new Map();
    const ends = new Map();
    let moof = null; // held until its mdat arrives, to fix its audio timing
    let chain = Promise.resolve();
    const sink = { bytes: 0, parts: 0, error: null };

    async function rotate() {
      if (writable) await writable.close();
      part++;
      const handle = await partsDir.getFileHandle(`part-${String(part).padStart(4, "0")}.mp4`, { create: true });
      writable = await handle.createWritable();
      await writable.write(header);
      partStart = Date.now();
      sink.parts = part;
    }

    async function write(box) {
      await writable.write(box);
      sink.bytes += box.length;
    }

    async function consume(chunk) {
      const buf = new Uint8Array(pending.length + chunk.length);
      buf.set(pending);
      buf.set(chunk, pending.length);
      const view = new DataView(buf.buffer);
      let off = 0;
      while (buf.length - off >= 8) {
        const { size, type } = readBox(view, off);
        if (size < 8) throw new Error(`Unexpected MP4 data (${type})`);
        if (off + size > buf.length) break;
        const box = buf.subarray(off, off + size);
        off += size;
        if (!header) {
          if (type !== "moof") {
            headerParts.push(box);
            sink.bytes += size;
            continue;
          }
          header = new Uint8Array(await new Blob(headerParts).arrayBuffer());
          headerParts = [];
          tracks = audioTracks(header);
        }
        if (type === "moof") {
          if (moof) await write(moof); // no mdat followed: pass it on as is
          if (!writable || Date.now() - partStart >= partMs) await rotate();
          moof = box;
          continue;
        }
        if (moof && type === "mdat") retimeAudio(moof, box, tracks, ends);
        if (moof) await write(moof);
        moof = null;
        await write(box);
      }
      pending = buf.slice(off);
    }

    sink.push = (blob) => {
      chain = chain
        .then(async () => consume(new Uint8Array(await blob.arrayBuffer())))
        .catch((error) => {
          sink.error ??= error;
          sink.onerror?.(error);
        });
      return chain;
    };
    // Best effort when the page is closing: commit what the current part already has.
    sink.commit = () => writable?.close().catch(() => {});
    sink.close = async () => {
      await chain;
      if (moof && writable) await write(moof);
      moof = null;
      if (writable) await writable.close();
      writable = null;
      if (sink.error) throw sink.error;
    };
    return sink;
  }

  // Byte range of whole boxes in a part: from the start (first part) or the first fragment, to the last complete box.
  async function partRange(file, keepHeader) {
    let off = 0;
    let start = keepHeader ? 0 : -1;
    while (off + 8 <= file.size) {
      const { size, type } = readBox(new DataView(await file.slice(off, off + 16).arrayBuffer()), 0);
      if (size < 8 || off + size > file.size) break;
      if (start < 0 && type === "moof") start = off;
      off += size;
    }
    return start < 0 ? [0, 0] : [start, off];
  }

  // Join part files into `name` in `dir`, then delete the parts folder. Returns the final size in bytes.
  async function mergeParts(dir, partsDir, name) {
    const files = [];
    for await (const [entry, handle] of partsDir.entries())
      if (handle.kind === "file" && PART_RE.test(entry)) files.push([entry, handle]);
    files.sort(([a], [b]) => (a < b ? -1 : 1));
    let size = 0;
    let out = null;
    for (const [, handle] of files) {
      let file;
      try {
        file = await handle.getFile();
      } catch {
        continue; // e.g. an unreadable swap file
      }
      const [start, end] = await partRange(file, size === 0);
      if (end <= start) continue;
      out ??= await (await dir.getFileHandle(name, { create: true })).createWritable();
      await out.write(file.slice(start, end));
      size += end - start;
    }
    if (out) await out.close();
    // Also clears empty leftovers. A folder another tab is still writing to stays: its open file is locked.
    await dir.removeEntry(partsDir.name, { recursive: true }).catch(() => {});
    return size;
  }

  // ---------- Folder (remembered per site in IndexedDB) ----------

  const idb = (mode, fn) =>
    new Promise((resolve, reject) => {
      const open = root.indexedDB.open("meetrecord", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("kv");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("kv", mode);
        tx.oncomplete = tx.onabort = () => open.result.close();
        const req = fn(tx.objectStore("kv"));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      };
    });
  const loadDir = () => idb("readonly", (s) => s.get("dir")).catch(() => null);
  const saveDir = (handle) => idb("readwrite", (s) => s.put(handle, "dir")).catch(() => null);

  // ---------- Panel ----------

  const SVG = "http://www.w3.org/2000/svg";
  const ICONS = {
    grip: "M9 4.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3m6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3m-6 6a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3m6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3m-6 6a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3m6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3",
    rec: "M12 6a6 6 0 1 1 0 12 6 6 0 0 1 0-12",
    pause: "M7 5h3.5v14H7zm6.5 0H17v14h-3.5z",
    play: "M8 5v14l11-7z",
    stop: "M6.5 6.5h11v11h-11z",
    mic: "M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 0 0-7 0v6A3.5 3.5 0 0 0 12 15m6.5-3.5h-1.8a4.7 4.7 0 0 1-9.4 0H5.5a6.5 6.5 0 0 0 5.6 6.43V21h1.8v-3.07a6.5 6.5 0 0 0 5.6-6.43",
    folder:
      "M3 6.5A1.5 1.5 0 0 1 4.5 5h4.2l2 2h8.8A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z",
    close: "M6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z",
  };
  const CSS = `
    :host { all: initial; }
    .layer { position: fixed; inset: 0; pointer-events: none; }
    .layer.picking { pointer-events: auto; background: rgba(0, 0, 0, 0.3); cursor: crosshair; }
    .cand { position: absolute; box-sizing: border-box; border: 2px dashed #8ab4f8; border-radius: 10px; background: rgba(138, 180, 248, 0.08); cursor: pointer; }
    .cand:hover { border-style: solid; background: rgba(138, 180, 248, 0.22); }
    .cand span { position: absolute; left: 8px; top: 8px; max-width: calc(100% - 16px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 4px 8px; border-radius: 6px; background: rgba(32, 33, 36, 0.94); color: #e8eaed; font: 500 12px/1.2 system-ui, sans-serif; }
    .cand.self { border: 1px solid rgba(255, 255, 255, 0.25); background: rgba(0, 0, 0, 0.45); cursor: not-allowed; }
    .frame { position: absolute; display: none; box-sizing: border-box; border: 2px solid #ea4335; border-radius: 10px; }
    .wrap { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; color: #e8eaed; }
    .bar { display: flex; align-items: center; gap: 2px; padding: 3px 4px; background: rgba(32, 33, 36, 0.94); border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 999px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35); cursor: grab; touch-action: none; user-select: none; }
    .bar.dragging { cursor: grabbing; }
    .bar[data-state="recording"] { border-color: #ea4335; }
    .bar[data-state="paused"] { border-color: #fbbc04; }
    .bar:not([data-state="idle"]):not([data-state="starting"]) [data-show="idle"],
    .bar:is([data-state="idle"], [data-state="starting"]) [data-show="active"] { display: none; }
    button { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 30px; min-width: 30px; padding: 0 6px; border-radius: 999px; cursor: pointer; color: inherit; white-space: nowrap; }
    button:hover:not(:disabled) { background: rgba(255, 255, 255, 0.12); }
    button:focus-visible { outline: 2px solid #8ab4f8; outline-offset: -2px; }
    button:disabled { opacity: 0.45; cursor: default; }
    svg { width: 18px; height: 18px; fill: currentColor; flex: none; }
    .grip { color: #9aa0a6; display: inline-flex; padding: 0 2px; }
    .rec { padding: 0 12px 0 8px; font-weight: 600; }
    .rec svg, .dot { color: #ea4335; }
    .folder span { max-width: 9em; overflow: hidden; text-overflow: ellipsis; color: #bdc1c6; }
    .mic.off { color: #9aa0a6; }
    .mic .slash { display: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
    .mic.off .slash, .mic.held .slash { display: inline; }
    .mic.held { color: #fbbc04; }
    .live { display: inline-flex; align-items: center; gap: 6px; padding: 0 6px 0 4px; font-variant-numeric: tabular-nums; }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: currentColor; animation: pulse 1.6s ease-in-out infinite; }
    .bar[data-state="paused"] .dot { color: #fbbc04; animation: none; }
    .size, .src { color: #9aa0a6; }
    .src { max-width: 14em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .src:empty { display: none; }
    .meters { display: inline-flex; gap: 2px; height: 16px; }
    .meter { position: relative; width: 4px; height: 16px; border-radius: 2px; background: rgba(255, 255, 255, 0.16); overflow: hidden; }
    .meter i { position: absolute; inset: auto 0 0 0; height: 0; background: #34a853; transition: height 0.1s linear; }
    .meter.none i { display: none; }
    .meter.none { background: repeating-linear-gradient(45deg, rgba(234, 67, 53, 0.6) 0 2px, transparent 2px 4px); }
    .msg { max-width: 340px; padding: 6px 10px; border-radius: 10px; background: rgba(32, 33, 36, 0.94); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35); font-size: 12px; font-weight: 400; display: flex; gap: 8px; align-items: center; }
    .msg:empty { display: none; }
    .msg[data-tone="ok"] { color: #81c995; }
    .msg[data-tone="warn"] { color: #fdd663; }
    .msg[data-tone="error"] { color: #f28b82; }
    .msg button { height: auto; padding: 2px 8px; border: 1px solid currentColor; font-size: 12px; }
    .msg[data-tone="busy"]::before { content: ""; width: 12px; height: 12px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite; flex: none; }
    @keyframes pulse { 50% { opacity: 0.35; } }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .dot, .msg::before { animation: none !important; } }
  `;

  const el = (tag, attrs = {}, ...kids) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...kids);
    return node;
  };
  const icon = (name, extra) => {
    const svg = doc.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = doc.createElementNS(SVG, "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    if (extra === "slash") {
      const line = doc.createElementNS(SVG, "line");
      for (const [k, v] of Object.entries({ x1: 4, y1: 4, x2: 20, y2: 20, class: "slash" }))
        line.setAttribute(k, String(v));
      svg.append(line);
    }
    return svg;
  };
  const button = (cls, label, iconName, text, show) =>
    el(
      "button",
      { class: cls, title: label, "aria-label": label, ...(show && { "data-show": show }) },
      icon(iconName, cls === "mic" ? "slash" : undefined),
      ...(text ? [el("span", {}, text)] : []),
    );

  const host = el("div", { id: "meetrecord-panel" });
  const shadow = host.attachShadow({ mode: "open" });
  const ui = {
    grip: el("span", { class: "grip", title: "Drag to move" }, icon("grip")),
    rec: button("rec", "Pick a video to record", "rec", "Record", "idle"),
    live: el(
      "span",
      { class: "live", "data-show": "active" },
      el("span", { class: "dot" }),
      el("span", { class: "time" }, "0:00"),
      el("span", { class: "src" }, ""),
      el("span", { class: "size" }, ""),
    ),
    meters: el(
      "span",
      { class: "meters", "data-show": "active" },
      el("span", { class: "meter them", title: "Meeting audio" }, el("i")),
      el("span", { class: "meter you", title: "Your mic" }, el("i")),
    ),
    pause: button("pause", "Pause", "pause", "", "active"),
    stop: button("stop", "Stop and save", "stop", "", "active"),
    mic: button("mic", "", "mic"),
    folder: button("folder", "Choose the folder to save in", "folder", "Folder…", "idle"),
    close: button("close", "Close", "close", "", "idle"),
    msg: el("div", { class: "msg", role: "status", "aria-live": "polite" }),
    frame: el("div", { class: "frame" }),
  };
  // Full-viewport layer for picking a box, and the on-screen frame around the box being recorded
  ui.layer = el("div", { class: "layer" }, ui.frame);
  const bar = el(
    "div",
    { class: "bar", "data-state": "idle", role: "toolbar", "aria-label": "Meeting recorder" },
    ui.grip,
    ui.rec,
    ui.live,
    ui.meters,
    ui.pause,
    ui.stop,
    ui.mic,
    ui.folder,
    ui.close,
  );
  // A constructed stylesheet avoids inline <style>, which strict CSPs may block.
  if (root.CSSStyleSheet?.prototype.replaceSync && "adoptedStyleSheets" in shadow) {
    const sheet = new root.CSSStyleSheet();
    sheet.replaceSync(CSS);
    shadow.adoptedStyleSheets = [sheet];
  } else shadow.append(el("style", {}, CSS));
  shadow.append(ui.layer, el("div", { class: "wrap" }, bar, ui.msg));
  ui.layer.addEventListener("click", (e) => e.target === ui.layer && stopPick());

  // Popover puts the panel in the top layer, above the meeting UI. It lives outside <body>, so Element Capture
  // (restricting the recording to <body>) keeps it out of the video.
  Object.assign(host.style, {
    position: "fixed",
    inset: "auto",
    margin: "0",
    padding: "0",
    border: "0",
    background: "transparent",
    overflow: "visible",
    zIndex: "2147483647",
    width: "auto",
    height: "auto",
  });
  host.setAttribute("popover", "manual");
  doc.documentElement.append(host);
  const raise = () => {
    try {
      if (host.matches(":popover-open")) host.hidePopover();
      host.showPopover();
    } catch {
      /* popover unsupported: fixed + z-index still applies */
    }
  };

  // ---------- Position & dragging ----------

  const POS_KEY = "meetrecord-pos";
  function place(left, top) {
    const maxLeft = Math.max(0, root.innerWidth - host.offsetWidth);
    const maxTop = Math.max(0, root.innerHeight - host.offsetHeight);
    host.style.left = `${Math.round(Math.max(0, Math.min(maxLeft, left)))}px`;
    host.style.top = `${Math.round(Math.max(0, Math.min(maxTop, top)))}px`;
  }
  function restorePosition() {
    const saved = JSON.parse(store?.getItem(POS_KEY) || "null");
    if (saved) place(saved.left, saved.top);
    else place((root.innerWidth - host.offsetWidth) / 2, 8);
  }
  let drag = null;
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || /** @type {Element} */ (e.target).closest("button")) return;
    drag = { x: e.clientX - host.offsetLeft, y: e.clientY - host.offsetTop };
    bar.setPointerCapture?.(e.pointerId);
    bar.classList.add("dragging");
    e.preventDefault();
  });
  bar.addEventListener("pointermove", (e) => drag && place(e.clientX - drag.x, e.clientY - drag.y));
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    bar.classList.remove("dragging");
    store?.setItem(POS_KEY, JSON.stringify({ left: host.offsetLeft, top: host.offsetTop }));
  };
  bar.addEventListener("pointerup", endDrag);
  bar.addEventListener("pointercancel", endDrag);
  const onResize = () => place(host.offsetLeft, host.offsetTop);

  // ---------- State ----------

  let state = "idle";
  let dir = null;
  let rec = null;
  let micWanted = store?.getItem("meetrecord-mic") !== "off";

  function say(text = "", tone = "info", action) {
    ui.msg.replaceChildren(...(text ? [el("span", {}, text)] : []));
    ui.msg.dataset.tone = tone;
    if (action) {
      const b = el("button", {}, action.label);
      b.addEventListener("click", action.run);
      ui.msg.append(b);
    }
  }

  function setState(next) {
    state = next;
    bar.dataset.state = next;
    const busy = next === "starting" || next === "saving";
    for (const b of [ui.rec, ui.folder, ui.close, ui.pause, ui.stop]) b.disabled = busy;
    const paused = next === "paused";
    ui.pause.replaceChildren(icon(paused ? "play" : "pause"));
    ui.pause.title = paused ? "Resume" : "Pause";
    ui.pause.setAttribute("aria-label", ui.pause.title);
    root.dispatchEvent(new root.CustomEvent("meetrecord:state", { detail: next }));
  }

  // ---------- Meeting mute detection (your mic is recorded only when the meeting hears it) ----------

  function meetingMuted() {
    const meet = doc.querySelector('button[data-is-muted][aria-label*="microphone" i]');
    if (meet) return meet.getAttribute("data-is-muted") === "true";
    const teams = doc.querySelector('#microphone-button, [data-tid="microphone-button"]');
    if (teams) return /unmute/i.test(teams.getAttribute("aria-label") || "");
    for (const b of doc.querySelectorAll("button[aria-label]")) {
      const label = b.getAttribute("aria-label") || "";
      if (/^(unmute|turn on)( my| the)? (mic|microphone|audio)\b/i.test(label)) return true;
      if (/^(mute|turn off)( my| the)? (mic|microphone|audio)\b/i.test(label)) return false;
    }
    return null;
  }

  function updateMic() {
    const muted = rec?.micTrack ? meetingMuted() === true : false;
    const missing = Boolean(rec && !rec.micTrack);
    const live = micWanted && !muted;
    ui.mic.classList.toggle("off", !micWanted || missing);
    ui.mic.classList.toggle("held", micWanted && muted);
    ui.mic.title = !micWanted
      ? "Your mic is not recorded. Click to include it."
      : missing
        ? "Your mic isn't part of this recording."
        : muted
          ? "You're muted in the meeting, so your mic isn't recorded. Click to never record it."
          : "Your mic is recorded (only while unmuted in the meeting). Click to exclude it.";
    ui.mic.setAttribute("aria-label", ui.mic.title);
    ui.mic.setAttribute("aria-pressed", String(micWanted));
    if (rec?.micGain) rec.micGain.gain.setTargetAtTime(live ? 1 : 0, rec.audio.currentTime, 0.05);
  }

  // ---------- Folder ----------

  async function showFolder() {
    const name = dir?.name;
    ui.folder.querySelector("span").textContent = name || "Folder…";
    ui.folder.title = name ? `Saving to “${name}”. Click to change.` : "Choose the folder to save in";
    ui.folder.setAttribute("aria-label", ui.folder.title);
  }

  async function pickFolder() {
    dir = await root.showDirectoryPicker({ id: "meetrecord", mode: "readwrite", startIn: dir || "videos" });
    await saveDir(dir);
    showFolder();
    return dir;
  }

  async function writableFolder() {
    if (!dir) await pickFolder();
    if ((await dir.queryPermission?.({ mode: "readwrite" })) === "granted") return dir;
    if ((await dir.requestPermission({ mode: "readwrite" })) !== "granted")
      throw new Error(`Allow access to “${dir.name}” to record there.`);
    return dir;
  }

  // Another tab may be recording into this folder: its swap file is locked, or was written to recently.
  async function recording(partsDir) {
    for await (const [name, handle] of partsDir.entries()) {
      if (!name.endsWith(".crswap")) continue;
      const file = await handle.getFile().catch(() => null);
      if (!file || Date.now() - file.lastModified < 120_000) return true;
    }
    return false;
  }

  async function offerRecovery() {
    if (!dir || state !== "idle" || (await dir.queryPermission?.({ mode: "readwrite" })) !== "granted") return;
    const left = [];
    for await (const [name, handle] of dir.entries())
      if (handle.kind === "directory" && name.endsWith(".parts") && !(await recording(handle))) left.push(handle);
    if (!left.length) return;
    say(`${left.length} recording${left.length > 1 ? "s were" : " was"} interrupted.`, "warn", {
      label: "Recover",
      run: async () => {
        say("Recovering…", "busy");
        const saved = [];
        for (const parts of left) {
          const name = `${parts.name.replace(/\.parts$/, "")}.mp4`;
          if ((await mergeParts(dir, parts, name)) > 0) saved.push(name);
        }
        say(saved.length ? `Recovered ${saved.join(", ")}` : "Nothing to recover.", saved.length ? "ok" : "info");
      },
    });
  }

  // ---------- Meeting video boxes ----------
  // Meet tiles carry data-tile-media-id; Teams tiles are calling-participant-stream / myself-video. Elsewhere, a
  // playing <video>'s parent is the box. WebRTC labels incoming tracks "remote video" / "remote audio".

  const TILE_SEL = '[data-tile-media-id], [data-cid="calling-participant-stream"], [data-tid="myself-video"]';
  const isRemote = (track) => /^remote/i.test(track?.label || "");
  const shown = (node) => node.getClientRects().length > 0 && root.getComputedStyle(node).visibility !== "hidden";
  const liveVideo = (video) => {
    const track = video.srcObject?.getVideoTracks?.()[0];
    return track?.readyState === "live" ? track : null;
  };
  const area = (r) => r.width * r.height;
  const overlap = (a, b) =>
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

  // The largest visible live video in a box: apps keep spare <video> elements around and swap between them.
  function videoIn(tile) {
    let best = null;
    let size = 0;
    for (const video of tile.matches("video") ? [tile] : tile.querySelectorAll("video")) {
      const track = liveVideo(video);
      const s = track && shown(video) ? area(video.getBoundingClientRect()) : 0;
      if (s > size) [best, size] = [track, s];
    }
    return best;
  }

  function tileName(tile) {
    const tid = tile.getAttribute("data-tid");
    if (tid && tid !== "myself-video") return tid;
    const label = tile.getAttribute("aria-label")?.split(",")[0].trim();
    if (label) return label;
    const text = (tile.innerText || "").split("\n").map((s) => s.trim());
    return (text.find(Boolean) || "Video").slice(0, 40);
  }

  function boxes() {
    const tiles = new Set(doc.querySelectorAll(TILE_SEL));
    for (const video of doc.querySelectorAll("video"))
      if (liveVideo(video) && shown(video)) tiles.add(video.closest(TILE_SEL) || video.parentElement || video);
    const view = { left: 0, top: 0, right: root.innerWidth, bottom: root.innerHeight };
    const out = [];
    for (const tile of tiles) {
      const rect = tile.getBoundingClientRect();
      if (rect.width < 48 || rect.height < 36 || !overlap(rect, view)) continue;
      const track = videoIn(tile);
      const self = tile.matches('[data-tid="myself-video"]') || Boolean(track && !isRemote(track));
      out.push({ tile, rect, track, self, name: tileName(tile) });
    }
    return out;
  }

  // Follow the box, not the person: whichever meeting tile now covers most of the followed area.
  function follow(target) {
    let best = null;
    let score = 0;
    for (const box of boxes()) {
      if (box.self) continue;
      const s = overlap(box.rect, target.rect) + (box.tile === target.tile ? 1 : 0);
      if (s > score) [best, score] = [box, s];
    }
    if (best) Object.assign(target, best);
    else target.track = null;
    return target;
  }

  // Remote audio the page plays itself (Meet uses <audio> elements). Teams keeps its audio out of the DOM.
  function pageAudio() {
    const tracks = [];
    for (const media of doc.querySelectorAll("audio, video"))
      for (const track of media.srcObject?.getAudioTracks?.() || [])
        if (track.readyState === "live" && (media.tagName === "AUDIO" || isRemote(track))) tracks.push(track);
    return tracks;
  }

  // ---------- Picking a box ----------

  let picking = null;

  function renderPick() {
    const seen = new Set();
    for (const box of boxes()) {
      seen.add(box.tile);
      let cand = picking.cands.get(box.tile);
      if (!cand) {
        cand = el("div", { class: "cand" }, el("span"));
        cand.addEventListener("click", (e) => {
          e.stopPropagation();
          const now = picking?.boxes.get(box.tile);
          if (!now || now.self) return;
          stopPick();
          start({ kind: "box", ...now });
        });
        picking.cands.set(box.tile, cand);
        ui.layer.append(cand);
      }
      picking.boxes.set(box.tile, box);
      const { left, top, width, height } = box.rect;
      Object.assign(cand.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      cand.classList.toggle("self", box.self);
      const size = box.track?.getSettings?.();
      cand.firstChild.textContent = box.self
        ? "You"
        : `${box.name} · ${box.track ? `${size?.width || "?"}×${size?.height || "?"}` : "camera off"}`;
    }
    for (const [tile, cand] of picking.cands)
      if (!seen.has(tile)) {
        cand.remove();
        picking.cands.delete(tile);
        picking.boxes.delete(tile);
      }
  }

  function enterPick() {
    if (state !== "idle" || picking) return;
    if (!boxes().some((box) => !box.self)) return start({ kind: "tab" }); // no meeting video here
    picking = { cands: new Map(), boxes: new Map() };
    ui.layer.classList.add("picking");
    renderPick();
    picking.timer = root.setInterval(renderPick, 400);
    doc.addEventListener("keydown", onPickKey, true);
    say("Click the video to record.", "info", {
      label: "Whole tab",
      run: () => {
        stopPick();
        start({ kind: "tab" });
      },
    });
  }

  function stopPick() {
    if (!picking) return;
    root.clearInterval(picking.timer);
    for (const cand of picking.cands.values()) cand.remove();
    picking = null;
    ui.layer.classList.remove("picking");
    doc.removeEventListener("keydown", onPickKey, true);
    say("");
  }

  function onPickKey(e) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    stopPick();
  }

  // ---------- Video: one fixed-size track, fed from whichever source is current ----------
  // MP4 can't change size mid-stream, and sources change size (window resizes, the meeting switching quality), so
  // every frame is drawn, letterboxed, onto a fixed canvas. With no frames for a second, it repeats the last frame, or
  // shows a name card if the source is gone or muted (camera off).

  function compositor() {
    const gen = new root.MediaStreamTrackGenerator({ kind: "video" });
    const writer = gen.writable.getWriter();
    const [width, height] = [CFG.maxWidth, CFG.maxHeight];
    const ctx = new root.OffscreenCanvas(width, height).getContext("2d", { alpha: false });
    const comp = { track: gen, label: "", size: "", source: null };
    let reader = null;
    let clone = null;
    let last = 0;
    let stopped = false;

    const emit = () => {
      const frame = new root.VideoFrame(ctx.canvas, { timestamp: Math.round(root.performance.now() * 1000) });
      return writer.write(frame).catch(() => frame.close());
    };

    async function pump(source) {
      for (;;) {
        const { value: frame, done } = await source.read().catch(() => ({ done: true }));
        if (done) return;
        if (source !== reader || stopped) return frame.close();
        const k = Math.min(width / frame.displayWidth, height / frame.displayHeight);
        const [w, h] = [frame.displayWidth * k, frame.displayHeight * k];
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
        comp.size = `${frame.displayWidth}×${frame.displayHeight}`;
        frame.close();
        last = root.performance.now();
        await emit();
      }
    }

    comp.feed = (track) => {
      if (track === comp.source) return;
      comp.source = track;
      reader?.cancel().catch(() => {});
      clone?.stop();
      reader = clone = null;
      if (!track) return;
      clone = track.clone(); // read a copy, so the meeting's own track is never touched
      reader = new root.MediaStreamTrackProcessor({ track: clone }).readable.getReader();
      pump(reader);
    };

    const fill = () => {
      if (stopped || root.performance.now() - last < 1000) return;
      const source = comp.source;
      if (!source || source.readyState !== "live" || source.muted) {
        ctx.fillStyle = "#202124";
        ctx.fillRect(0, 0, width, height);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#e8eaed";
        ctx.font = "600 44px system-ui, sans-serif";
        ctx.fillText(comp.label, width / 2, height / 2 - 24);
        ctx.fillStyle = "#9aa0a6";
        ctx.font = "28px system-ui, sans-serif";
        ctx.fillText("Camera off", width / 2, height / 2 + 30);
        comp.size = "";
      }
      emit();
    };
    const timer = root.setInterval(fill, 500);
    comp.stop = () => {
      stopped = true;
      root.clearInterval(timer);
      comp.feed(null);
      gen.stop();
    };
    return comp;
  }

  const level = (analyser, buf) => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const db = 10 * Math.log10(sum / buf.length + 1e-10);
    return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  };

  function tick() {
    if (!rec) return;
    const { target, comp } = rec;
    if (target.kind === "box") {
      follow(target);
      comp.label = target.name;
      comp.feed(target.track);
      const { left, top, width, height } = target.rect;
      Object.assign(ui.frame.style, {
        display: "block",
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`,
      });
      if (!rec.display) for (const track of pageAudio()) rec.addAudio(track);
    }
    const active = rec.activeMs + (state === "recording" ? Date.now() - rec.resumedAt : 0);
    shadow.querySelector(".time").textContent = clock(active);
    shadow.querySelector(".src").textContent = [comp.label, comp.size].filter(Boolean).join(" · ");
    shadow.querySelector(".size").textContent = mb(rec.sink.bytes);
    for (const [cls, analyser] of [
      ["them", rec.sources.size ? rec.meetingAnalyser : null],
      ["you", rec.micAnalyser],
    ]) {
      const meter = shadow.querySelector(`.meter.${cls}`);
      meter.classList.toggle("none", !analyser);
      if (analyser) meter.querySelector("i").style.height = `${level(analyser, rec.buf)}%`;
    }
    updateMic();
  }

  const TAB_CAPTURE = {
    video: { width: { max: CFG.maxWidth }, height: { max: CFG.maxHeight }, frameRate: { max: CFG.fps } },
    // Meeting audio arrives already processed; Chrome's default voice processing would only degrade it.
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      suppressLocalAudioPlayback: false,
    },
    preferCurrentTab: true,
    selfBrowserSurface: "include",
    surfaceSwitching: "exclude",
    systemAudio: "exclude",
    monitorTypeSurfaces: "exclude",
  };
  const cancelled = (error) =>
    error?.name === "AbortError" || (error?.name === "NotAllowedError" && /denied|dismiss|cancel/i.test(error.message));

  // target: { kind: "tab" } records the whole tab; { kind: "box", tile, rect, name, track } records a meeting video box.
  async function start(target = { kind: "tab" }) {
    if (state !== "idle") return;
    stopPick();
    setState("starting");
    say("");
    const md = root.navigator.mediaDevices;
    const parts = { target };
    try {
      // Create audio while this click still counts as a user gesture, so autoplay rules don't suspend it.
      parts.audio = new root.AudioContext({ latencyHint: "playback" });
      const mimeType = MIME.find((t) => root.MediaRecorder?.isTypeSupported(t));
      if (!mimeType || !md?.getDisplayMedia || !root.showDirectoryPicker || !root.MediaStreamTrackGenerator)
        throw new Error("Recording needs desktop Chrome or Edge.");
      await writableFolder();

      const audio = parts.audio;
      await audio.resume();
      const mix = audio.createMediaStreamDestination();
      mix.channelCount = 1;
      const buf = new Float32Array(512);
      // A channel meters its input (before the gain, so a muted mic still shows a level) and feeds the mix.
      const channel = (gainValue) => {
        const input = audio.createGain();
        const gain = audio.createGain();
        const analyser = audio.createAnalyser();
        analyser.fftSize = buf.length;
        gain.gain.value = gainValue;
        input.connect(analyser);
        input.connect(gain).connect(mix);
        return { input, gain, analyser };
      };
      const meeting = channel(0.8);
      const sources = new Map();
      const addAudio = (track) => {
        if (sources.has(track.id) || track.readyState !== "live") return;
        const source = audio.createMediaStreamSource(new root.MediaStream([track]));
        source.connect(meeting.input);
        sources.set(track.id, source);
      };

      parts.comp = compositor();
      const notes = [];
      if (target.kind === "tab") {
        say("Share this tab, with “Also share tab audio” on.", "info");
        parts.display = await md.getDisplayMedia(TAB_CAPTURE);
        const videoTrack = parts.display.getVideoTracks()[0];
        // Element Capture: record <body> only, which leaves this panel (outside <body>) out of the video.
        if (videoTrack.restrictTo && root.RestrictionTarget && videoTrack.getSettings().displaySurface === "browser") {
          parts.isolation = doc.body.style.isolation;
          doc.body.style.isolation = "isolate"; // Element Capture needs a stacking context
          await videoTrack.restrictTo(await root.RestrictionTarget.fromElement(doc.body)).catch(() => {
            doc.body.style.isolation = parts.isolation;
            delete parts.isolation;
          });
        }
        videoTrack.addEventListener("ended", () => stop()); // browser's "Stop sharing"
        parts.comp.label = "Whole tab";
        parts.comp.feed(videoTrack);
        for (const track of parts.display.getAudioTracks()) addAudio(track);
        if (!sources.size)
          notes.push(
            "Tab audio isn't shared, so others won't be heard. Stop, then Record again with “Also share tab audio” on.",
          );
      } else {
        for (const track of pageAudio()) addAudio(track);
        if (!sources.size) {
          // The page doesn't expose the meeting's sound (Teams): only sharing the tab's audio can reach it.
          say("To include the meeting's sound, share this tab with “Also share tab audio” on.", "info");
          parts.display = await md.getDisplayMedia(TAB_CAPTURE).catch((error) => {
            if (cancelled(error)) return null;
            throw error;
          });
          for (const track of parts.display?.getVideoTracks() || []) track.stop(); // only the sound is needed
          for (const track of parts.display?.getAudioTracks() || []) addAudio(track);
          if (!sources.size) notes.push("Recording without the meeting's sound.");
        }
        follow(target);
        parts.comp.label = target.name;
        parts.comp.feed(target.track);
      }

      let micError = null;
      if (micWanted)
        parts.mic = await md
          .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
          .catch((error) => ((micError = error), null));
      const micTrack = parts.mic?.getAudioTracks()[0];
      const mic = micTrack ? channel(0) : null;
      if (mic) audio.createMediaStreamSource(new root.MediaStream([micTrack])).connect(mic.input);

      const recorder = new root.MediaRecorder(
        new root.MediaStream([parts.comp.track, ...mix.stream.getAudioTracks()]),
        {
          mimeType,
          videoBitsPerSecond: CFG.videoBps,
          audioBitsPerSecond: CFG.audioBps,
          videoKeyFrameIntervalDuration: CFG.keyframeMs,
        },
      );

      const base = fileBase(root.location.hostname);
      const partsDir = await dir.getDirectoryHandle(`${base}.parts`, { create: true });
      const sink = createSink(partsDir);
      rec = {
        ...parts,
        recorder,
        sink,
        partsDir,
        base,
        micTrack,
        buf,
        sources,
        addAudio,
        meetingAnalyser: meeting.analyser,
        micAnalyser: mic?.analyser,
        micGain: mic?.gain,
        activeMs: 0,
        resumedAt: Date.now(),
      };
      recorder.ondataavailable = (e) => e.data.size && sink.push(e.data);
      sink.onerror = (error) => stop(error);
      recorder.onerror = (e) => stop(e.error || new Error("Recorder failed"));
      recorder.start(1000);
      rec.timer = root.setInterval(tick, 250);
      setState("recording");
      updateMic();
      tick();

      if (micWanted && !micTrack)
        notes.push(`Your mic isn't recorded: ${MIC_ERRORS[micError?.name] || "it's unavailable"}.`);
      say(notes.join(" "), notes.length ? "warn" : "info");
    } catch (error) {
      release(parts);
      rec = null;
      setState("idle");
      say(cancelled(error) ? "" : `Couldn't start: ${error?.message || error}`, "error");
    }
  }

  function release(parts) {
    parts.comp?.stop();
    for (const stream of [parts.display, parts.mic]) stream?.getTracks().forEach((t) => t.stop());
    parts.audio?.close().catch(() => {});
    if ("isolation" in parts) doc.body.style.isolation = parts.isolation;
    ui.frame.style.display = "none";
  }

  async function stop(failure) {
    if (!rec || rec.stopping) return;
    const current = rec;
    current.stopping = true;
    setState("saving");
    say("Saving…", "busy");
    if (current.recorder.state !== "inactive")
      await new Promise((resolve) => {
        current.recorder.addEventListener("stop", resolve, { once: true });
        current.recorder.stop();
      });
    root.clearInterval(current.timer);
    release(current);
    const name = `${current.base}.mp4`;
    try {
      await current.sink.close();
      if (failure) throw failure;
      const size = await mergeParts(dir, current.partsDir, name);
      say(size ? `Saved ${name} · ${mb(size)} in “${dir.name}”` : "Nothing was recorded.", size ? "ok" : "warn");
    } catch (error) {
      say(
        `Couldn't save: ${error?.message || error}. Finished parts are in “${dir.name}/${current.partsDir.name}”.`,
        "error",
        {
          label: "Retry",
          run: () => offerRecovery(),
        },
      );
    } finally {
      rec = null;
      setState("idle");
      updateMic();
    }
  }

  function togglePause() {
    if (state === "recording") {
      rec.recorder.pause();
      rec.activeMs += Date.now() - rec.resumedAt;
      setState("paused");
    } else if (state === "paused") {
      rec.recorder.resume();
      rec.resumedAt = Date.now();
      setState("recording");
    }
    tick();
  }

  // ---------- Wiring ----------

  const warnBeforeLeaving = (e) => {
    if (!rec) return;
    e.preventDefault();
    e.returnValue = "";
  };
  const onPageHide = () => rec?.sink.commit();
  const onFullscreen = () => host.isConnected && raise();
  function close() {
    if (rec) return;
    stopPick();
    root.removeEventListener("resize", onResize);
    root.removeEventListener("beforeunload", warnBeforeLeaving);
    root.removeEventListener("pagehide", onPageHide);
    doc.removeEventListener("fullscreenchange", onFullscreen);
    host.remove();
    delete root.meetrecord;
  }

  ui.rec.addEventListener("click", () => (picking ? stopPick() : enterPick()));
  ui.stop.addEventListener("click", () => stop());
  ui.pause.addEventListener("click", togglePause);
  ui.close.addEventListener("click", close);
  ui.mic.addEventListener("click", () => {
    micWanted = !micWanted;
    store?.setItem("meetrecord-mic", micWanted ? "on" : "off");
    if (micWanted && rec && !rec.micTrack) say("Your mic will be included from the next recording.", "info");
    updateMic();
  });
  ui.folder.addEventListener("click", async () => {
    try {
      await pickFolder();
      say("");
      await offerRecovery();
    } catch (error) {
      if (error?.name !== "AbortError") say(`Couldn't use that folder: ${error?.message || error}`, "error");
    }
  });
  root.addEventListener("resize", onResize);
  root.addEventListener("beforeunload", warnBeforeLeaving);
  root.addEventListener("pagehide", onPageHide);
  doc.addEventListener("fullscreenchange", onFullscreen);

  function show() {
    raise();
    restorePosition();
  }

  root.meetrecord = {
    mounted: () => host.isConnected,
    show,
    start,
    pick: enterPick,
    stop: () => stop(),
    togglePause,
    close,
    state: () => state,
    stats: () =>
      rec && {
        bytes: rec.sink.bytes,
        parts: rec.sink.parts,
        source: rec.comp.label,
        size: rec.comp.size,
        audio: rec.sources.size,
      },
    fileBase,
    createSink,
    mergeParts,
  };

  show();
  setState("idle");
  updateMic();
  showFolder();
  loadDir().then(async (saved) => {
    if (!saved || dir) return;
    dir = saved;
    showFolder();
    await offerRecovery().catch(() => {});
  });
})(window);
