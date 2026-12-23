// @ts-check
// Bookmarklet: keep a rewindable copy of the current Google Meet, and replay it in a pop-up or tab while the meeting
// stays live here.
//
// Capture: the incoming meeting tracks → one fixed-size canvas track + mixed audio → MediaRecorder MP4 → fragments
// (~1 s each) held as Blobs. Replay: Media Source Extensions, loading only the fragments around the playhead, because
// Chrome caps a SourceBuffer at ~150 MB. The replay window runs no script of its own: this page drives it.
(function (root) {
  const doc = root.document;
  if (root.meetreplay?.mounted()) return root.meetreplay.show();

  const CFG = {
    width: 1280,
    height: 720,
    fps: 15,
    videoBps: 1_000_000,
    audioBps: 48_000,
    keyframeMs: 2_000,
    rewind: 30, // seconds to go back when the replay opens
    keepBehind: 60, // seconds of loaded video to keep around the playhead
    loadAhead: 30,
    ...root.meetreplayConfig,
  };
  const MIME = "video/mp4;codecs=avc1,opus";
  // Fragments don't all start with a keyframe, so load from this many seconds before the playhead
  const PREROLL = (2 * CFG.keyframeMs) / 1000;
  const EDGE = 3; // closest to live, in seconds, that plays without stalling between fragments

  const clock = (seconds) => {
    const s = Math.max(0, Math.floor(seconds));
    const mmss = `${String(Math.floor(s / 60) % 60).padStart(s < 3600 ? 1 : 2, "0")}:${String(s % 60).padStart(2, "0")}`;
    return s < 3600 ? mmss : `${Math.floor(s / 3600)}:${mmss}`;
  };

  // ---------- MP4 stream → seekable fragments ----------

  function* boxesIn(view, start = 0, end = view.byteLength) {
    for (let off = start; off + 8 <= end; ) {
      const size = view.getUint32(off);
      const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => view.getUint8(off + i)));
      if (size < 8) throw new Error(`Unexpected MP4 data (${type})`);
      if (off + size > end) return;
      yield { type, start: off, body: off + 8, end: off + size };
      off += size;
    }
  }
  const find = (view, box, ...path) =>
    path.reduce((at, type) => at && [...boxesIn(view, at.body, at.end)].find((b) => b.type === type), box);
  // A field after a full box's version and flags, whose creation/modification times are 64-bit in version 1
  const afterTimes = (view, box) => view.getUint32(box.body + (view.getUint8(box.body) ? 20 : 12));

  // Splits MediaRecorder's MP4 into { mime, init } and fragments { start (seconds), blob }. Blobs, not arrays: the
  // browser can move them out of memory in long meetings. shortcut: never dropped, ~8 MB a minute at most.
  function createBuffer(onfragment = () => {}) {
    const buffer = { init: null, mime: "", fragments: [], bytes: 0, error: null };
    const scales = new Map(); // track id → timescale
    let pending = new Uint8Array(0);
    let head = []; // boxes before the first moof
    let moof = null;
    let chain = Promise.resolve();

    function readHeader(bytes) {
      const view = new DataView(bytes.buffer);
      for (const moov of boxesIn(view))
        if (moov.type === "moov")
          for (const trak of boxesIn(view, moov.body, moov.end))
            if (trak.type === "trak")
              scales.set(afterTimes(view, find(view, trak, "tkhd")), afterTimes(view, find(view, trak, "mdia", "mdhd")));
      // MSE needs the exact H.264 profile and level, which avcC holds: version, profile, compatibility, level
      const at = bytes.findIndex((_, i) => [0x61, 0x76, 0x63, 0x43].every((c, j) => bytes[i + j] === c));
      if (at < 0) throw new Error("The recording has no H.264 video");
      const avc = [...bytes.slice(at + 5, at + 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
      Object.assign(buffer, { init: new root.Blob([bytes]), mime: `video/mp4;codecs="avc1.${avc},opus"` });
    }

    function startOf(bytes) {
      const view = new DataView(bytes.buffer);
      const [box] = boxesIn(view);
      const starts = [...boxesIn(view, box.body, box.end)]
        .filter((b) => b.type === "traf")
        .map((traf) => {
          const scale = scales.get(view.getUint32(find(view, traf, "tfhd").body + 4)) || 1;
          const { body } = find(view, traf, "tfdt");
          return (view.getUint8(body) ? Number(view.getBigUint64(body + 4)) : view.getUint32(body + 4)) / scale;
        });
      return Math.min(...starts);
    }

    async function consume(blob) {
      const chunk = new Uint8Array(await blob.arrayBuffer());
      const bytes = new Uint8Array(pending.length + chunk.length);
      bytes.set(pending);
      bytes.set(chunk, pending.length);
      let used = 0;
      for (const { type, start, end } of boxesIn(new DataView(bytes.buffer))) {
        const box = bytes.slice(start, end);
        used = end;
        if (type === "moof") {
          if (!buffer.init) readHeader(new Uint8Array(await new root.Blob(head).arrayBuffer()));
          moof = box;
        } else if (type === "mdat" && moof) {
          buffer.fragments.push({ start: startOf(moof), blob: new root.Blob([moof, box]) });
          buffer.bytes += moof.length + box.length;
          moof = null;
          onfragment();
        } else if (!buffer.init) head.push(box);
      }
      pending = bytes.slice(used);
    }

    buffer.push = (blob) => (chain = chain.then(() => consume(blob)));
    buffer.edge = () => buffer.fragments.at(-1)?.start ?? 0;
    // Index of the last fragment starting at or before `time`
    buffer.at = (time) => {
      const next = buffer.fragments.findIndex((f) => f.start > time);
      return Math.max(0, (next < 0 ? buffer.fragments.length : next) - 1);
    };
    return buffer;
  }

  // ---------- Meeting video and audio (the tile rules mirror meetrecord.js) ----------

  const TILE_SEL = "[data-tile-media-id]";
  const isRemote = (track) => /^remote/i.test(track.label);
  const area = (r) => r.width * r.height;

  // What you're watching: the largest incoming video, plus any at least half its size (so a grid is kept as a grid,
  // but a presentation or spotlighted speaker gets the whole picture).
  function mainVideos() {
    const tiles = new Map();
    for (const video of doc.querySelectorAll("video")) {
      const track = video.srcObject?.getVideoTracks?.()[0];
      if (track?.readyState !== "live" || !isRemote(track)) continue;
      if (!video.getClientRects().length || root.getComputedStyle(video).visibility === "hidden") continue;
      const rect = video.getBoundingClientRect();
      if (rect.width < 48 || rect.height < 36) continue;
      const tile = video.closest(TILE_SEL) || video; // Meet keeps spare <video>s in a tile: use its largest
      if (area(rect) > area(tiles.get(tile)?.rect ?? { width: 0, height: 0 })) tiles.set(tile, { track, rect });
    }
    const largest = Math.max(0, ...[...tiles.values()].map((t) => area(t.rect)));
    return [...tiles.values()].filter((t) => area(t.rect) >= largest / 2);
  }

  // Meet plays everyone's sound through <audio> elements
  const audible = () =>
    [...doc.querySelectorAll("audio, video")].flatMap((media) =>
      (media.srcObject?.getAudioTracks?.() ?? [])
        .filter((track) => track.readyState === "live" && (media.tagName === "AUDIO" || isRemote(track)))
        .map((track) => ({ media, track })),
    );

  // Draws the main videos, arranged as on screen, into one track whose size never changes (MP4 can't change size).
  // Reading tracks (not <video> elements) keeps working when this tab is hidden behind a replay tab.
  function compositor() {
    const track = new root.MediaStreamTrackGenerator({ kind: "video" });
    const writer = track.writable.getWriter();
    const { width, height } = CFG;
    const ctx = new root.OffscreenCanvas(width, height).getContext("2d", { alpha: false });
    const sources = new Map(); // meeting track → { clone, reader, rect, frame: its latest }
    let last = 0;

    function draw() {
      last = root.performance.now();
      ctx.fillStyle = "#202124";
      ctx.fillRect(0, 0, width, height);
      const all = [...sources.values()];
      const left = Math.min(...all.map((s) => s.rect.left));
      const top = Math.min(...all.map((s) => s.rect.top));
      const w = Math.max(...all.map((s) => s.rect.right)) - left;
      const h = Math.max(...all.map((s) => s.rect.bottom)) - top;
      const k = Math.min(width / w, height / h);
      for (const { frame, rect } of all) {
        if (!frame) continue;
        const box =
          all.length === 1
            ? { x: 0, y: 0, w: width, h: height }
            : {
                x: (width - w * k) / 2 + (rect.left - left) * k,
                y: (height - h * k) / 2 + (rect.top - top) * k,
                w: rect.width * k,
                h: rect.height * k,
              };
        const fit = Math.min(box.w / frame.displayWidth, box.h / frame.displayHeight);
        const [fw, fh] = [frame.displayWidth * fit, frame.displayHeight * fit];
        ctx.drawImage(frame, box.x + (box.w - fw) / 2, box.y + (box.h - fh) / 2, fw, fh);
      }
      if (!all.some((s) => s.frame)) {
        ctx.textAlign = "center";
        ctx.fillStyle = "#9aa0a6";
        ctx.font = "32px system-ui, sans-serif";
        ctx.fillText("No video", width / 2, height / 2);
      }
      const frame = new root.VideoFrame(ctx.canvas, { timestamp: Math.round(last * 1000) });
      writer.write(frame).catch(() => frame.close());
    }

    async function pump(source) {
      for (;;) {
        const { value, done } = await source.reader.read().catch(() => ({ value: null, done: true }));
        if (done) return;
        if (source.stopped) return value.close();
        source.frame?.close();
        source.frame = value;
        if (root.performance.now() - last >= 900 / CFG.fps) draw();
      }
    }

    function drop(key) {
      const source = sources.get(key);
      source.stopped = true;
      source.reader.cancel().catch(() => {});
      source.clone.stop();
      source.frame?.close();
      sources.delete(key);
    }

    return {
      track,
      count: () => sources.size,
      /** Follow the meeting's current layout. Call regularly: it also repeats the last picture when nothing moves. */
      update(videos) {
        for (const key of [...sources.keys()]) if (!videos.some((v) => v.track === key)) drop(key);
        for (const { track: key, rect } of videos) {
          if (sources.has(key)) {
            sources.get(key).rect = rect;
            continue;
          }
          const clone = key.clone(); // read a copy, so the meeting's own track is never touched
          const source = { clone, rect, reader: new root.MediaStreamTrackProcessor({ track: clone }).readable.getReader() };
          sources.set(key, source);
          pump(source);
        }
        // A muted track is a camera that's off: don't leave its last frame frozen there
        for (const [key, source] of sources)
          if (key.muted) {
            source.frame?.close();
            source.frame = null;
          }
        if (root.performance.now() - last >= 450) draw();
      },
      stop() {
        for (const key of [...sources.keys()]) drop(key);
        track.stop();
      },
    };
  }

  // ---------- Panel ----------

  const SVG = "http://www.w3.org/2000/svg";
  const ICONS = {
    replay: "M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8",
    tab: "M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7h-2zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3z",
    close: "M6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z",
  };
  const PANEL_CSS = `
    :host { all: initial; }
    .wrap { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; color: #e8eaed; }
    .bar { display: flex; align-items: center; gap: 2px; padding: 3px 4px; background: rgba(32, 33, 36, 0.94); border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 999px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35); cursor: grab; touch-action: none; user-select: none; }
    .live { display: inline-flex; align-items: center; gap: 6px; padding: 0 6px 0 10px; font-variant-numeric: tabular-nums; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #8ab4f8; }
    button { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 30px; min-width: 30px; padding: 0 6px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
    button:hover:not(:disabled) { background: rgba(255, 255, 255, 0.12); }
    button:focus-visible { outline: 2px solid #8ab4f8; outline-offset: -2px; }
    button:disabled { opacity: 0.45; cursor: default; }
    .open { padding: 0 12px 0 8px; font-weight: 600; color: #8ab4f8; }
    svg { width: 18px; height: 18px; fill: currentColor; flex: none; }
    .msg { max-width: 320px; padding: 6px 10px; border-radius: 10px; background: rgba(32, 33, 36, 0.94); font-size: 12px; font-weight: 400; display: flex; gap: 8px; align-items: center; color: #fdd663; }
    .msg:empty { display: none; }
    .msg button { height: auto; padding: 2px 8px; border: 1px solid currentColor; }
  `;

  /** el("button", { class: "x" }, "text"), in this document or the replay window's */
  const el = (tag, attrs = {}, kids = [], owner = doc) => {
    const node = owner.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...[kids].flat());
    return node;
  };
  const button = (cls, label, iconName, text) => {
    const svg = doc.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = doc.createElementNS(SVG, "path");
    path.setAttribute("d", ICONS[iconName]);
    svg.append(path);
    return el("button", { class: cls, title: label, "aria-label": label }, text ? [svg, text] : [svg]);
  };

  const host = el("div", { id: "meetreplay-panel", popover: "manual" });
  const shadow = host.attachShadow({ mode: "open" });
  const ui = {
    time: el("span", { class: "time" }, "0:00"),
    open: button("open", "Replay in a pop-up window", "replay", "Replay"),
    tab: button("tab", "Replay in a new tab", "tab"),
    close: button("close", "Stop and discard the replay", "close"),
    msg: el("div", { class: "msg", role: "status", "aria-live": "polite" }),
  };
  const live = el("span", { class: "live", title: "Time you can rewind" }, [el("span", { class: "dot" }), ui.time]);
  const bar = el("div", { class: "bar", role: "toolbar", "aria-label": "Meeting replay" }, [
    live,
    ui.open,
    ui.tab,
    ui.close,
  ]);
  ui.open.disabled = ui.tab.disabled = true;
  shadow.append(el("style", {}, PANEL_CSS), el("div", { class: "wrap" }, [bar, ui.msg]));
  Object.assign(host.style, {
    position: "fixed",
    inset: "auto",
    margin: "0",
    padding: "0",
    border: "0",
    background: "transparent",
    overflow: "visible",
    zIndex: "2147483647",
  });

  function say(text = "", action) {
    ui.msg.replaceChildren(text);
    if (!action) return;
    const b = el("button", {}, action.label);
    b.addEventListener("click", action.run);
    ui.msg.append(b);
  }

  const POS_KEY = "meetreplay-pos";
  function place(left, top) {
    host.style.left = `${Math.max(0, Math.min(root.innerWidth - host.offsetWidth, left))}px`;
    host.style.top = `${Math.max(0, Math.min(root.innerHeight - host.offsetHeight, top))}px`;
  }
  let drag = null;
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || /** @type {Element} */ (e.target).closest("button")) return;
    drag = { x: e.clientX - host.offsetLeft, y: e.clientY - host.offsetTop };
    bar.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  bar.addEventListener("pointermove", (e) => drag && place(e.clientX - drag.x, e.clientY - drag.y));
  for (const type of ["pointerup", "pointercancel"])
    bar.addEventListener(type, () => {
      if (drag) root.localStorage.setItem(POS_KEY, JSON.stringify([host.offsetLeft, host.offsetTop]));
      drag = null;
    });

  // Re-showing the popover puts the panel above anything Meet has since raised (e.g. full screen)
  function show() {
    if (host.matches(":popover-open")) host.hidePopover();
    host.showPopover?.();
    // Bottom left is clear of Meet's clock (top left) and controls (bottom centre)
    const [left, top] = JSON.parse(root.localStorage.getItem(POS_KEY) || "null") ?? [16, root.innerHeight - 64];
    place(left, top);
  }
  const onFullscreen = () => show();
  const onResize = () => place(host.offsetLeft, host.offsetTop);

  // ---------- Which sound you hear ----------

  let sound = "replay"; // "replay" | "live" | "both"
  let replay = null;
  const muted = new Set(); // meeting elements we muted. Capture reads their tracks, so it still hears them.
  function applySound() {
    const mute = Boolean(replay) && sound === "replay";
    if (mute)
      for (const { media } of audible()) {
        if (media.muted) continue;
        media.muted = true;
        muted.add(media);
      }
    else {
      for (const media of muted) media.muted = false;
      muted.clear();
    }
    if (!replay) return;
    replay.video.muted = sound === "live";
    for (const input of replay.sounds) input.checked = input.value === sound;
  }

  // ---------- Replay window ----------

  const REPLAY_CSS = `
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body { margin: 0; height: 100dvh; display: flex; flex-direction: column; font: 14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; background: light-dark(#f1f3f4, #202124); color: light-dark(#202124, #e8eaed); }
    video { flex: 1; min-height: 0; width: 100%; background: #000; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 12px; }
    .group, fieldset { display: flex; align-items: center; gap: 4px; margin: 0; padding: 0; border: 0; }
    legend { float: left; padding: 0 4px 0 0; }
    button, select, label { font: inherit; color: inherit; min-height: 32px; padding: 0 10px; border: 1px solid light-dark(#80868b, #80868b); border-radius: 8px; background: light-dark(#fff, #303134); cursor: pointer; }
    label { display: inline-flex; align-items: center; }
    label:has(:checked) { background: light-dark(#1a56b0, #8ab4f8); border-color: transparent; color: light-dark(#fff, #202124); }
    label input { position: absolute; opacity: 0; pointer-events: none; }
    :is(button, select):hover, label:hover:not(:has(:checked)) { background: light-dark(#e8eaed, #3c4043); }
    :is(button, select):focus-visible, label:has(:focus-visible) { outline: 2px solid light-dark(#1a56b0, #8ab4f8); outline-offset: 2px; }
    output { margin-left: auto; font-variant-numeric: tabular-nums; }
  `;

  function openReplay(asTab) {
    if (replay) return replay.win.focus();
    const win = root.open("", "_blank", asTab ? "" : "popup,width=880,height=600");
    if (!win) return say("Allow pop-ups for this site, then click Replay again.");
    say();
    const page = win.document;
    const make = (tag, attrs, kids) => el(tag, attrs, kids, page);
    page.documentElement.lang = "en";
    page.title = `Replay · ${doc.title}`;

    const video = /** @type {HTMLVideoElement} */ (make("video", { controls: "", playsinline: "" }));
    const jump = (label, title, seconds) => {
      const b = make("button", { type: "button", title }, label);
      b.addEventListener("click", () => seek(video.currentTime + seconds));
      return b;
    };
    const toLive = make("button", { type: "button", title: "Jump to the latest moment" }, "Latest");
    const speed = /** @type {HTMLSelectElement} */ (
      make(
        "select",
        { "aria-label": "Playback speed", title: "Playback speed: go faster to catch up" },
        ["1", "1.25", "1.5", "1.75", "2"].map((v) => make("option", { value: v }, `${v}×`)),
      )
    );
    const sounds = ["replay", "live", "both"].map((value) => make("input", { type: "radio", name: "sound", value }));
    const names = ["Replay", "Live meeting", "Both"];
    const status = make("output");
    page.head.append(make("style", {}, REPLAY_CSS));
    page.body.append(
      video,
      make("div", { class: "controls" }, [
        make("div", { class: "group" }, [
          jump("−30s", "Back 30 seconds", -30),
          jump("−10s", "Back 10 seconds (←)", -10),
          jump("+10s", "Forward 10 seconds (→)", 10),
          toLive,
          speed,
        ]),
        make("fieldset", {}, [
          make("legend", {}, "Hear"),
          ...sounds.map((input, i) => make("label", {}, [input, names[i]])),
        ]),
        status,
      ]),
    );

    const media = new win.MediaSource();
    const url = win.URL.createObjectURL(media);
    const loaded = new Set(); // indices of the fragments in the SourceBuffer
    let source = null;
    let busy = false;

    const seek = (time) => {
      video.currentTime = Math.max(0, Math.min(buffer.edge() - EDGE, time));
      showStatus();
    };
    const showStatus = () => {
      const behind = (Date.now() - startedAt) / 1000 - video.currentTime;
      const at = new Date(startedAt + video.currentTime * 1000);
      status.textContent = `${at.toLocaleTimeString([], { timeStyle: "medium" })} · ${clock(behind)} behind live`;
    };
    /** Run one SourceBuffer operation to completion */
    const run = (operation) =>
      new Promise((resolve, reject) => {
        source.onupdateend = resolve;
        source.onerror = () => reject(new Error("this part can't be played"));
        operation();
      });

    // Load the fragments around the playhead, nearest first, and unload far ones
    async function fill() {
      if (busy || !source) return;
      busy = true;
      try {
        while (replay?.win === win) {
          const now = video.currentTime;
          if (media.duration < buffer.edge()) media.duration = buffer.edge();
          const [from, to] = [now - CFG.keepBehind, now + CFG.loadAhead + CFG.keepBehind];
          const far = [...loaded].filter((i) => buffer.fragments[i].start < from || buffer.fragments[i].start > to);
          if (far.length > CFG.keepBehind) {
            if (from > 0) await run(() => source.remove(0, from));
            if (to < media.duration) await run(() => source.remove(to, Infinity));
            // Removal rounds to keyframes, so forget a little extra: loading a fragment twice is harmless
            for (const i of [...loaded]) {
              const { start } = buffer.fragments[i];
              if (start < from + PREROLL || start > to - PREROLL) loaded.delete(i);
            }
          }
          let next = buffer.at(now - PREROLL);
          while (loaded.has(next)) next++;
          const fragment = buffer.fragments[next];
          if (!fragment || fragment.start > now + CFG.loadAhead) break;
          const bytes = await fragment.blob.arrayBuffer();
          await run(() => source.appendBuffer(bytes));
          loaded.add(next);
        }
      } catch (error) {
        if (replay?.win === win) status.textContent = `Replay stopped: ${error?.message || error}`;
      } finally {
        busy = false;
      }
    }

    media.addEventListener(
      "sourceopen",
      async () => {
        const init = await buffer.init.arrayBuffer();
        source = media.addSourceBuffer(buffer.mime);
        await run(() => source.appendBuffer(init));
        media.duration = buffer.edge(); // finite, so the video's own scrubber covers the whole meeting
        seek(buffer.edge() - CFG.rewind);
        fill();
        video.play().catch(() => {}); // autoplay blocked: the play button is right there
      },
      { once: true },
    );
    video.addEventListener("seeking", fill);
    video.addEventListener("timeupdate", () => {
      // Caught up: more speed would only stall
      if (video.playbackRate > 1 && video.currentTime > buffer.edge() - EDGE) video.playbackRate = 1;
      showStatus();
      fill();
    });
    video.addEventListener("ratechange", () => (speed.value = String(video.playbackRate)));
    // Keep the choice truthful when the video's own mute button is used
    video.addEventListener("volumechange", () => {
      if (video.muted === (sound === "live")) return;
      sound = video.muted ? "live" : "both";
      applySound();
    });
    speed.addEventListener("change", () => (video.playbackRate = Number(speed.value)));
    toLive.addEventListener("click", () => {
      seek(Infinity);
      video.play().catch(() => {});
    });
    for (const input of sounds)
      input.addEventListener("change", () => {
        sound = input.value;
        applySound();
      });
    page.addEventListener("keydown", (e) => {
      // Radios, the menu and the focused video already use these keys
      if (e.ctrlKey || e.altKey || e.metaKey || /^(INPUT|SELECT|VIDEO)$/.test(e.target.tagName)) return;
      if (e.key === "ArrowLeft") seek(video.currentTime - 10);
      else if (e.key === "ArrowRight") seek(video.currentTime + 10);
      else if (e.key === " " && e.target.tagName !== "BUTTON") video.paused ? video.play() : video.pause();
      else return;
      e.preventDefault();
    });
    win.addEventListener("pagehide", () => closeReplay(win)); // closed or reloaded

    replay = { win, video, sounds, fill, showStatus, url };
    applySound();
    video.src = url;
  }

  function closeReplay(win = replay?.win) {
    if (!replay || replay.win !== win) return;
    win.URL?.revokeObjectURL(replay.url);
    replay = null;
    win.close();
    applySound(); // gives the meeting its sound back
  }

  // ---------- Capture ----------

  const buffer = createBuffer(() => {
    ui.open.disabled = ui.tab.disabled = false;
    replay?.fill();
  });
  let startedAt = 0;
  let capture = null;

  function tick() {
    capture.comp.update(mainVideos());
    for (const { track } of audible()) {
      if (capture.heard.has(track.id)) continue;
      capture.heard.add(track.id);
      capture.audio.createMediaStreamSource(new root.MediaStream([track])).connect(capture.mix);
    }
    ui.time.textContent = clock(buffer.edge());
    live.title = `Time you can rewind · ${(buffer.bytes / 1e6).toFixed(0)} MB`;
    if (replay?.win.closed) closeReplay();
    applySound(); // people who join later bring new <audio> elements
    replay?.showStatus();
  }

  function fail(error) {
    release();
    say(`Replay capture stopped: ${error?.message || error}`);
  }

  function start() {
    if (!root.MediaRecorder?.isTypeSupported(MIME) || !root.MediaStreamTrackGenerator || !root.MediaSource)
      return say("Replay needs desktop Chrome or Edge.");
    const audio = new root.AudioContext({ latencyHint: "playback" });
    audio.resume();
    const mix = audio.createMediaStreamDestination();
    mix.channelCount = 1;
    const comp = compositor();
    const recorder = new root.MediaRecorder(new root.MediaStream([comp.track, ...mix.stream.getAudioTracks()]), {
      mimeType: MIME,
      videoBitsPerSecond: CFG.videoBps,
      audioBitsPerSecond: CFG.audioBps,
      videoKeyFrameIntervalDuration: CFG.keyframeMs,
    });
    capture = { audio, mix, comp, recorder, heard: new Set() };
    recorder.ondataavailable = (e) => e.data.size && buffer.push(e.data).catch(fail);
    recorder.onerror = (e) => fail(e.error || new Error("the recorder failed"));
    startedAt = Date.now();
    recorder.start(1000);
    capture.timer = root.setInterval(tick, 250);
    tick();
  }

  function release() {
    if (!capture) return;
    root.clearInterval(capture.timer);
    if (capture.recorder.state !== "inactive") capture.recorder.stop();
    capture.comp.stop();
    capture.audio.close();
    capture = null;
  }

  // ---------- Wiring ----------

  const onPageHide = () => closeReplay(); // the replay lives in this page's memory
  function close() {
    closeReplay();
    release();
    doc.removeEventListener("fullscreenchange", onFullscreen);
    root.removeEventListener("resize", onResize);
    root.removeEventListener("pagehide", onPageHide);
    host.remove();
    delete root.meetreplay;
  }

  ui.open.addEventListener("click", () => openReplay(false));
  ui.tab.addEventListener("click", () => openReplay(true));
  ui.close.addEventListener("click", () => {
    if (buffer.edge() < 60) return close();
    say(`Discard ${clock(buffer.edge())} of replay?`, { label: "Discard", run: close });
  });
  doc.addEventListener("fullscreenchange", onFullscreen);
  root.addEventListener("resize", onResize);
  root.addEventListener("pagehide", onPageHide);

  root.meetreplay = {
    mounted: () => host.isConnected,
    show,
    close,
    createBuffer,
    stats: () => ({
      seconds: buffer.edge(),
      bytes: buffer.bytes,
      fragments: buffer.fragments.length,
      mime: buffer.mime,
      videos: capture?.comp.count() ?? 0,
      audio: capture?.heard.size ?? 0,
      sound,
    }),
  };

  doc.documentElement.append(host);
  show();
  start();
})(window);
