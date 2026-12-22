// @ts-check

/**
 * Studio mode: the shared screen and the webcam in one video, in layouts you can switch, drag and resize while
 * recording. Layout maths are pure functions (tested in record.test.js); createCompositor draws the frames.
 */

/** The layouts, in the order of their keys (1–5) and buttons. */
export const STUDIO_LAYOUTS = [
  { id: "bubble", label: "Bubble", icon: "person-circle", title: "Your screen, with your face in a circle you can drag anywhere" },
  { id: "split", label: "Split", icon: "layout-split", title: "Screen and camera side by side (stacked in a tall video)" },
  { id: "presenter", label: "Presenter", icon: "person-video3", title: "Your camera fills the video, with your screen in a window you can drag and resize" },
  { id: "screen", label: "Screen", icon: "display", title: "Screen only" },
  { id: "camera", label: "Camera", icon: "person-square", title: "Camera only" },
];

/** Output shapes: landscape for YouTube and Loom-style videos, vertical for Shorts and Reels, square for feeds. */
export const STUDIO_ASPECTS = {
  "16:9": { label: "16:9 · Landscape", ratio: [16, 9] },
  "9:16": { label: "9:16 · Vertical", ratio: [9, 16] },
  "1:1": { label: "1:1 · Square", ratio: [1, 1] },
};

/**
 * Where the floating layers sit. x and y work like CSS background-position: 0 is flush with the left (top) margin,
 * 1 with the right (bottom), 0.5 centred, whatever the size or shape of the video. So "bottom-left" stays bottom-left
 * when the bubble grows or the video turns vertical.
 * bubble.size: diameter as a share of the video's short side. overlay.width: the screen window's share of the width.
 */
export const DEFAULT_PLACE = {
  bubble: { x: 0, y: 1, size: 0.3 },
  overlay: { x: 1, y: 0.5, width: 0.6 },
};

const LIMITS = { size: [0.12, 0.7], width: [0.2, 1] };
const SNAP = 0.04;

/** Output size for a shape and short side, with the even dimensions encoders need. @param {string} aspect @param {number} short */
export function studioSize(aspect, short) {
  const [a, b] = (STUDIO_ASPECTS[aspect] ?? STUDIO_ASPECTS["16:9"]).ratio;
  const even = (value) => 2 * Math.round(value / 2);
  return a >= b ? [even((short * a) / b), short] : [short, even((short * b) / a)];
}

/** The camera mode for Studio: the largest 16:9 mode up to 1080p, else the largest up to 1080p. @param {number[][]|null} modes */
export function studioCameraMode(modes) {
  const fits = (modes ?? []).filter(([, h]) => h <= 1080).sort((a, b) => b[0] * b[1] - a[0] * a[1]);
  return fits.find(([w, h]) => Math.abs(w / h - 16 / 9) < 0.02) ?? fits[0] ?? null;
}

const clamp = (value, [min, max]) => Math.min(max, Math.max(min, value));

/** Snaps a 0–1 position to an edge or the centre when it's close. @param {number} value */
export function snap(value) {
  const near = [0, 0.5, 1].find((target) => Math.abs(value - target) < SNAP);
  return near ?? clamp(value, [0, 1]);
}

/** @typedef {{x: number, y: number, w: number, h: number, r: number}} Rect */

/**
 * The frame rectangle of each layer for a layout. Missing sources fall back: no camera → screen only, no screen →
 * camera only. The screen keeps its shape (never cropped at rest); the camera fills its rectangle (cropped).
 * Returns `back`: the layer drawn first, and `floating`: the layer you can drag, if any.
 * @param {string} layout @param {number} width @param {number} height @param {typeof DEFAULT_PLACE} place
 * @param {number|null} screenAspect width / height of the shared screen, or null if none
 * @param {boolean} hasCamera
 * @returns {{screen: Rect|null, camera: Rect|null, back: "screen"|"camera", floating: "screen"|"camera"|null}}
 */
export function layoutRects(layout, width, height, place, screenAspect, hasCamera) {
  const short = Math.min(width, height);
  const margin = Math.round(0.04 * short);
  const radius = Math.round(0.016 * short);
  const full = { x: 0, y: 0, w: width, h: height, r: 0 };
  const contain = (aspect, box) => {
    const w = Math.min(box.w, box.h * aspect);
    const h = w / aspect;
    return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h, r: box.r ?? 0 };
  };
  // Places a floating layer of size w×h at the background-position-like x, y.
  const placed = (w, h, { x, y }) => ({
    x: margin + clamp(x, [0, 1]) * (width - 2 * margin - w),
    y: margin + clamp(y, [0, 1]) * (height - 2 * margin - h),
    w,
    h,
  });
  const effective = !screenAspect ? (hasCamera ? "camera" : "none") : !hasCamera ? "screen" : layout;
  const result = { screen: null, camera: null, back: "screen", floating: null };

  if (effective === "screen") result.screen = contain(screenAspect, full);
  else if (effective === "camera") result.camera = full;
  else if (effective === "bubble") {
    const d = clamp(place.bubble.size, LIMITS.size) * short;
    result.screen = contain(screenAspect, full);
    result.camera = { ...placed(d, d, place.bubble), r: d / 2 };
    result.floating = "camera";
  } else if (effective === "presenter") {
    let w = clamp(place.overlay.width, LIMITS.width) * (width - 2 * margin);
    let h = w / screenAspect;
    if (h > height - 2 * margin) [h, w] = [height - 2 * margin, (height - 2 * margin) * screenAspect];
    result.camera = full;
    result.screen = { ...placed(w, h, place.overlay), r: radius };
    result.back = "camera";
    result.floating = "screen";
  } else if (effective === "split") {
    if (width / height >= 1.2) {
      // Side by side: the screen takes about 70% of the width, the camera a matching-height tile beside it.
      const screen = contain(screenAspect, { x: margin, y: margin, w: 0.7 * width - 1.5 * margin, h: height - 2 * margin, r: radius });
      const left = screen.x + screen.w + margin;
      result.screen = screen;
      result.camera = { x: left, y: screen.y, w: width - left - margin, h: screen.h, r: radius };
    } else {
      // Stacked: the screen across the top, the camera filling the rest.
      const w = width - 2 * margin;
      const h = Math.min(w / screenAspect, 0.55 * (height - 3 * margin));
      result.screen = contain(screenAspect, { x: margin, y: margin, w, h, r: radius });
      const top = margin + h + margin;
      result.camera = { x: margin, y: top, w, h: height - top - margin, r: radius };
    }
  }
  return result;
}

/**
 * The place that puts a floating layer of size w×h with its top-left at (left, top), snapped to edges and centre.
 * The inverse of `placed` in layoutRects. @param {number} width @param {number} height
 */
export function placeFor(left, top, w, h, width, height) {
  const margin = Math.round(0.04 * Math.min(width, height));
  const position = (value, room) => (room > 0 ? snap((value - margin) / room) : 0.5);
  return { x: position(left, width - 2 * margin - w), y: position(top, height - 2 * margin - h) };
}

/** Clamps a stored place to valid values, filling gaps from the defaults. @param {any} saved */
export function normalizePlace(saved) {
  const num = (value, fallback) => (Number.isFinite(value) ? value : fallback);
  const b = saved?.bubble ?? {};
  const o = saved?.overlay ?? {};
  const d = DEFAULT_PLACE;
  return {
    bubble: { x: clamp(num(b.x, d.bubble.x), [0, 1]), y: clamp(num(b.y, d.bubble.y), [0, 1]), size: clamp(num(b.size, d.bubble.size), LIMITS.size) },
    overlay: { x: clamp(num(o.x, d.overlay.x), [0, 1]), y: clamp(num(o.y, d.overlay.y), [0, 1]), width: clamp(num(o.width, d.overlay.width), LIMITS.width) },
  };
}

/** Grows or shrinks the floating layer of a layout by a factor. @param {typeof DEFAULT_PLACE} place @param {string} layer */
export function resizePlace(place, layer, factor) {
  return layer === "camera"
    ? { ...place, bubble: { ...place.bubble, size: clamp(place.bubble.size * factor, LIMITS.size) } }
    : { ...place, overlay: { ...place.overlay, width: clamp(place.overlay.width * factor, LIMITS.width) } };
}

/** Moves a rect a share `k` of the way to its target. @param {Rect} from @param {Rect} to @param {number} k */
const ease = (from, to, k) => ({
  x: from.x + (to.x - from.x) * k,
  y: from.y + (to.y - from.y) * k,
  w: from.w + (to.w - from.w) * k,
  h: from.h + (to.h - from.h) * k,
  r: from.r + (to.r - from.r) * k,
});

/** Positions a unit quad at `rect` (output pixels, top-left origin). */
const VERTEX_SHADER = `#version 300 es
in vec2 corner;
uniform vec4 rect;
uniform vec2 size;
out vec2 uv;
void main() {
  uv = corner;
  vec2 clip = (rect.xy + corner * rect.zw) / size * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

/** Samples the source (RGB, BGR, I420 or NV12 planes), clips it to a rounded rect, and adds the ring if asked. */
const FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 uv;
uniform vec4 rect;
uniform vec4 crop;
uniform float radius;
uniform float alpha;
uniform float ring;
uniform int mode;
uniform sampler2D plane0;
uniform sampler2D plane1;
uniform sampler2D plane2;
uniform mat3 yuv;
uniform vec3 offset;
out vec4 color;
vec3 sampleRgb(vec2 t) {
  if (mode == 0) return texture(plane0, t).rgb;
  if (mode == 1) return texture(plane0, t).bgr;
  float y = texture(plane0, t).r;
  vec2 c = mode == 2 ? vec2(texture(plane1, t).r, texture(plane2, t).r) : texture(plane1, t).rg;
  return clamp(yuv * (vec3(y, c) - offset), 0.0, 1.0);
}
void main() {
  vec2 p = (uv - 0.5) * rect.zw;
  vec2 q = abs(p) - rect.zw * 0.5 + radius;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
  vec3 c = sampleRgb(crop.xy + uv * crop.zw);
  if (ring > 0.0) c = mix(c, vec3(1.0), 0.85 * clamp(d + ring + 0.5, 0.0, 1.0));
  color = vec4(c, alpha * clamp(0.5 - d, 0.0, 1.0));
}`;

/**
 * YUV → RGB as a column-major mat3 and the offsets to subtract first, for a frame's colour space. HD video is usually
 * BT.709, SD BT.601; most cameras use limited range (16–235).
 * @param {VideoFrame} frame
 */
export function yuvToRgb(frame) {
  const { matrix, fullRange } = frame.colorSpace ?? {};
  const hd = matrix ? matrix === "bt709" || matrix === "bt2020-ncl" : frame.codedHeight >= 720;
  const [kr, kgb, kgr, kb] = hd ? [1.5748, 0.1873, 0.4681, 1.8556] : [1.402, 0.344136, 0.714136, 1.772];
  const ys = fullRange ? 1 : 255 / 219;
  const cs = fullRange ? 1 : 255 / 224;
  return {
    matrix: [ys, ys, ys, 0, -kgb * cs, kb * cs, kr * cs, -kgr * cs, 0],
    offset: [fullRange ? 0 : 16 / 255, 128 / 255, 128 / 255],
  };
}

/**
 * Draws the screen and camera into one video track, on the GPU.
 *
 * Why WebGL and not a 2D canvas: drawing a camera or screen VideoFrame on a 2D canvas converts it from YUV on the CPU,
 * measured at ~22 ms per 1080p frame on an i9 laptop, which caps the video at ~18 fps. Copying the YUV planes out
 * (~2 ms) and converting them in a shader keeps a frame under 5 ms.
 *
 * A frame is drawn whenever either source delivers one, at most `fps` times a second. So a moving pointer stays smooth
 * even if the camera is slow (many webcams drop to 15 fps in dim light), and a still screen costs nothing extra (it
 * only sends frames when something changes). This is promise-driven, not timer-driven, so it keeps running in a
 * background tab, where Chrome throttles timers. Layout changes glide over ~0.3 s instead of jumping.
 * If the GPU context is lost (a driver reset, or a hybrid-GPU laptop switching GPUs), the next frame rebuilds it.
 * @param {{width: number, height: number, fps: number, layout: string, place: typeof DEFAULT_PLACE}} options
 */
export function createCompositor({ width, height, fps, layout, place }) {
  const short = Math.min(width, height);
  /**
   * Each source's newest picture, as GPU textures (see upload), its shape, and where it's drawn now (mid-glide).
   * @type {Record<"screen"|"camera", {track: MediaStreamTrack|null, reader: any, textures: WebGLTexture[], buffer: Uint8Array, mode: number, colour: ReturnType<typeof yuvToRgb>|null, ready: boolean, aspect: number, rect: Rect|null, alpha: number}>}
   */
  const layers = Object.fromEntries(
    ["screen", "camera"].map((name) => [
      name,
      { track: null, reader: null, textures: [], buffer: new Uint8Array(0), mode: 0, colour: null, ready: false, aspect: 16 / 9, rect: null, alpha: 0 },
    ]),
  );
  /** @type {OffscreenCanvas} */
  let canvas;
  /** @type {WebGL2RenderingContext} */
  let gl;
  /** @type {Record<string, WebGLUniformLocation|null>} */
  let uniform;

  /**
   * Sets up the GPU canvas, shaders and textures. It runs again if the context is lost: in testing (headless Edge on a
   * hybrid-GPU laptop) the page's first context was lost at once, which recorded black until rebuilt.
   */
  const init = () => {
    canvas = new OffscreenCanvas(width, height);
    gl = /** @type {WebGL2RenderingContext} */ (
      canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true })
    );
    if (!gl) throw new Error("Studio needs WebGL 2, which this browser didn't provide.");
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX_SHADER],
      [gl.FRAGMENT_SHADER, FRAGMENT_SHADER],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(gl.getProgramInfoLog(program) ?? "Shader error");
    gl.useProgram(program);
    uniform = Object.fromEntries(
      ["rect", "size", "crop", "radius", "alpha", "ring", "mode", "plane0", "plane1", "plane2", "yuv", "offset"].map(
        (name) => [name, gl.getUniformLocation(program, name)],
      ),
    );
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(uniform.size, width, height);
    [0, 1, 2].forEach((unit) => gl.uniform1i(uniform["plane" + unit], unit));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.clearColor(0.067, 0.067, 0.067, 1);
    const newTexture = () => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      // Mipmaps keep a 1080p camera crisp, not shimmering, when shrunk into a small bubble.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return texture;
    };
    // The old textures went with the old context: each layer shows again once its next frame is uploaded.
    for (const layer of Object.values(layers))
      Object.assign(layer, { textures: [newTexture(), newTexture(), newTexture()], ready: false });
  };
  init();
  let stopped = false;
  let lastDraw = -Infinity;
  let lastFrameAt = performance.now();
  let budget = 1;

  const targets = () =>
    layoutRects(layout, width, height, place, layers.screen.ready ? layers.screen.aspect : null, layers.camera.ready);

  // Plane layouts for the formats cameras and screen capture deliver: [GL format, bytes per pixel, subsampled?].
  // Even RGB frames are copied out: in testing, texImage2D(frame) was ~3× slower than copyTo plus a plain upload.
  const PLANES = {
    I420: [[gl.R8, gl.RED, 1, false], [gl.R8, gl.RED, 1, true], [gl.R8, gl.RED, 1, true]],
    I420A: [[gl.R8, gl.RED, 1, false], [gl.R8, gl.RED, 1, true], [gl.R8, gl.RED, 1, true]],
    NV12: [[gl.R8, gl.RED, 1, false], [gl.RG8, gl.RG, 2, true]],
    RGBA: [[gl.RGBA8, gl.RGBA, 4, false]],
    RGBX: [[gl.RGBA8, gl.RGBA, 4, false]],
    BGRA: [[gl.RGBA8, gl.RGBA, 4, false]],
    BGRX: [[gl.RGBA8, gl.RGBA, 4, false]],
  };
  const MODES = { I420: 2, I420A: 2, NV12: 3, RGBA: 0, RGBX: 0, BGRA: 1, BGRX: 1 };

  /** Copies a frame's pixels into its layer's textures. Other formats (e.g. GPU-only frames) let the browser convert. */
  const upload = async (layer, frame) => {
    const planes = PLANES[frame.format];
    const { width: w, height: h } = frame.visibleRect;
    let planeLayout = null;
    if (planes) {
      const size = frame.allocationSize();
      if (layer.buffer.byteLength < size) layer.buffer = new Uint8Array(size);
      planeLayout = await frame.copyTo(layer.buffer);
    }
    if (stopped) return;
    if (!planeLayout) {
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.bindTexture(gl.TEXTURE_2D, layer.textures[0]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.generateMipmap(gl.TEXTURE_2D);
      Object.assign(layer, { mode: 0, colour: null });
      return;
    }
    planes.forEach(([internal, format, bytes, half], i) => {
      gl.bindTexture(gl.TEXTURE_2D, layer.textures[i]);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, planeLayout[i].stride / bytes);
      const [pw, ph] = half ? [Math.ceil(w / 2), Math.ceil(h / 2)] : [w, h];
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, pw, ph, 0, format, gl.UNSIGNED_BYTE, layer.buffer, planeLayout[i].offset);
      gl.generateMipmap(gl.TEXTURE_2D);
    });
    Object.assign(layer, { mode: MODES[frame.format], colour: MODES[frame.format] >= 2 ? yuvToRgb(frame) : null });
  };

  /** Draws a layer to fill a rounded rect, cropping the centre (a little above centre, for faces). */
  const drawLayer = (layer, alpha, ring) => {
    const { rect } = layer;
    if (!layer.ready || !rect || alpha < 0.01 || rect.w < 1 || rect.h < 1) return;
    const scale = Math.max(rect.w / layer.aspect, rect.h);
    const [sw, sh] = [rect.w / scale / layer.aspect, rect.h / scale];
    layer.textures.forEach((texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    });
    gl.uniform4f(uniform.rect, rect.x, rect.y, rect.w, rect.h);
    gl.uniform4f(uniform.crop, (1 - sw) / 2, (1 - sh) * 0.4, sw, sh);
    gl.uniform1f(uniform.radius, Math.min(rect.r, rect.w / 2, rect.h / 2));
    gl.uniform1f(uniform.alpha, alpha);
    // A thin light ring lifts floating layers off the background, like Loom's bubble.
    gl.uniform1f(uniform.ring, ring ? Math.max(2, short * 0.004) : 0);
    gl.uniform1i(uniform.mode, layer.mode);
    if (layer.colour) {
      gl.uniformMatrix3fv(uniform.yuv, false, layer.colour.matrix);
      gl.uniform3fv(uniform.offset, layer.colour.offset);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const draw = (now) => {
    const target = targets();
    // ~95% of the way in 0.3 s, whatever the frame rate.
    const k = 1 - Math.exp(-(now - lastDraw) / 100);
    for (const name of /** @type {const} */ (["screen", "camera"])) {
      const layer = layers[name];
      const goal = target[name];
      if (goal) {
        layer.rect = layer.rect && layer.alpha > 0.01 ? ease(layer.rect, goal, k) : goal;
        layer.alpha += (1 - layer.alpha) * k;
      } else layer.alpha -= layer.alpha * k;
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    const order = target.back === "camera" ? ["camera", "screen"] : ["screen", "camera"];
    for (const name of order) drawLayer(layers[name], layers[name].alpha, target.floating === name);
  };

  /** Reads one source, uploading each frame as it arrives, and draws if a frame is due. */
  const pump = async (name, reader) => {
    const layer = layers[name];
    while (!stopped && layer.reader === reader) {
      const { value: frame, done } = await reader.read();
      if (done) break;
      if (stopped || layer.reader !== reader) {
        frame.close();
        break;
      }
      // Closing frames promptly also keeps the camera's small pool of capture buffers free.
      const aspect = frame.displayWidth / frame.displayHeight;
      if (gl.isContextLost()) init();
      await upload(layer, frame).finally(() => frame.close());
      if (stopped || layer.reader !== reader) break;
      Object.assign(layer, { ready: true, aspect });
      const now = performance.now();
      // A frame budget, not a minimum gap: two unsynchronised 30 fps sources can deliver frames 10 and 23 ms apart, and
      // a "33 ms since the last draw" rule would skip some of both. The 0.8 threshold absorbs a single source's jitter.
      budget = Math.min(1, budget + ((now - lastFrameAt) * fps) / 1000);
      lastFrameAt = now;
      if (budget < 0.8) continue;
      budget -= 1;
      draw(now);
      lastDraw = now;
      await writer.write(new VideoFrame(canvas, { timestamp: Math.round(now * 1000) }));
    }
  };

  const output = new MediaStreamTrackGenerator({ kind: "video" });
  const writer = output.writable.getWriter();

  return {
    width,
    height,
    fps,
    output,
    stream: new MediaStream([output]),
    get layout() {
      return layout;
    },
    get place() {
      return place;
    },
    /** Feeds a camera or screen track in (or null to remove it). Same track: no-op. */
    setSource(/** @type {"screen"|"camera"} */ name, /** @type {MediaStreamTrack|null} */ track) {
      const layer = layers[name];
      if (layer.track === track) return;
      layer.reader?.cancel().catch(() => {});
      Object.assign(layer, { track, reader: null, ready: false });
      if (!track) return;
      layer.reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      pump(name, layer.reader).catch((error) => console.warn("Studio source stopped", name, error));
      // The source ending (Stop sharing, camera unplugged) drops it from the layout instead of freezing its last frame.
      track.addEventListener("ended", () => layer.track === track && this.setSource(name, null), { once: true });
    },
    setLayout(/** @type {string} */ value) {
      layout = value;
    },
    setPlace(/** @type {typeof DEFAULT_PLACE} */ value) {
      place = value;
    },
    /** The resting rects of the current layout, for the drag handles. */
    targets,
    stop() {
      stopped = true;
      for (const layer of Object.values(layers)) {
        layer.reader?.cancel().catch(() => {});
        layer.ready = false;
      }
      output.stop();
      // Frees the GPU textures now rather than at garbage collection.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/**
 * Lets you drag the floating layer (the bubble, or the screen window) on the preview, resize it from its corner grip or
 * with the mouse wheel, and shows where it is. `getRects` returns the current resting rects; `onPlace` gets the new
 * place. Coordinates are mapped from the preview element, which has the video's shape.
 * @param {{surface: HTMLElement, box: HTMLElement, frameSize: () => number[], getRects: () => ReturnType<typeof layoutRects>|null, getPlace: () => typeof DEFAULT_PLACE, onPlace: (place: typeof DEFAULT_PLACE, done: boolean) => void}} options
 */
export function attachStudioHandles({ surface, box, frameSize, getRects, getPlace, onPlace }) {
  const toFrame = (event) => {
    const bounds = surface.getBoundingClientRect();
    const [width, height] = frameSize();
    return { x: ((event.clientX - bounds.left) / bounds.width) * width, y: ((event.clientY - bounds.top) / bounds.height) * height, scale: width / bounds.width };
  };
  const floating = () => {
    const rects = getRects();
    return rects?.floating ? { name: rects.floating, rect: rects[rects.floating] } : null;
  };

  /** Shows the outline and grip of the floating layer, in % of the preview so it needs no resize handling. */
  const render = () => {
    const layer = floating();
    box.hidden = !layer;
    if (!layer) return;
    const [width, height] = frameSize();
    const { x, y, w, h, r } = layer.rect;
    Object.assign(box.style, {
      left: (100 * x) / width + "%",
      top: (100 * y) / height + "%",
      width: (100 * w) / width + "%",
      height: (100 * h) / height + "%",
      borderRadius: layer.name === "camera" ? "50%" : (100 * r) / w + "% / " + (100 * r) / h + "%",
    });
    box.dataset.layer = layer.name;
  };

  let drag = null;
  surface.addEventListener("pointerdown", (event) => {
    const layer = floating();
    if (!layer || event.button !== 0) return;
    const point = toFrame(event);
    const { x, y, w, h } = layer.rect;
    const inside = point.x >= x && point.x <= x + w && point.y >= y && point.y <= y + h;
    const grip = /** @type {HTMLElement} */ (event.target).closest(".studio-grip");
    if (!inside && !grip) return;
    event.preventDefault();
    surface.setPointerCapture(event.pointerId);
    drag = { layer, start: point, place: getPlace(), resize: !!grip };
    surface.dataset.dragging = "";
  });
  surface.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const point = toFrame(event);
    const [width, height] = frameSize();
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;
    const { name, rect } = drag.layer;
    let place;
    if (drag.resize) {
      // Grow by the larger of the horizontal and vertical pull, keeping the layer's shape.
      const grow = Math.max(dx / rect.w, dy / rect.h);
      place = resizePlace(drag.place, name, Math.max(0.1, 1 + grow));
    } else {
      const { x, y } = placeFor(rect.x + dx, rect.y + dy, rect.w, rect.h, width, height);
      const key = name === "camera" ? "bubble" : "overlay";
      place = { ...drag.place, [key]: { ...drag.place[key], x, y } };
    }
    onPlace(place, false);
    render();
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    delete surface.dataset.dragging;
    onPlace(getPlace(), true);
  };
  surface.addEventListener("pointerup", end);
  surface.addEventListener("pointercancel", end);
  surface.addEventListener(
    "wheel",
    (event) => {
      const layer = floating();
      if (!layer) return;
      const point = toFrame(event);
      const { x, y, w, h } = layer.rect;
      if (point.x < x || point.x > x + w || point.y < y || point.y > y + h) return;
      event.preventDefault();
      onPlace(resizePlace(getPlace(), layer.name, Math.exp(-event.deltaY * 0.001)), true);
      render();
    },
    { passive: false },
  );
  return { render };
}
