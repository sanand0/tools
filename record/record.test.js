import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  aspectLabel,
  defaultCameraMode,
  formatPerMinute,
  micModesFor,
  scaledSize,
  sortCameraModes,
  videoBitrate,
  mediaErrorKind,
  classifyLevel,
  createLivePreview,
  codecLabel,
  dayLabel,
  formatBytes,
  formatFilename,
  peakDb,
  pickMimeType,
  recordingKind,
  slugify,
} from "./script.js";
import {
  DEFAULT_PLACE,
  STUDIO_ASPECTS,
  STUDIO_LAYOUTS,
  layoutRects,
  normalizePlace,
  placeFor,
  resizePlace,
  studioCameraMode,
  studioSize,
} from "./studio.js";

describe("record helpers", () => {
  it("formats local recording timestamps", () => {
    const date = new Date(2026, 8, 30, 15, 4, 5);
    expect(formatFilename(date)).toBe("2026-09-30-15-04-05.webm");
    expect(formatFilename(date, { kind: "screen" })).toBe("2026-09-30-15-04-05-screen.webm");
    expect(formatFilename(date, { kind: "camera", title: "  Stand-up: Q3 plan! " })).toBe(
      "2026-09-30-15-04-05-camera-stand-up-q3-plan.webm",
    );
  });

  it("slugifies titles, keeping non-ASCII letters", () => {
    expect(slugify("Idée / café ")).toBe("idée-café");
    expect(slugify(" !! ")).toBe("");
  });

  it("infers the recording kind from filenames", () => {
    expect(recordingKind("2026-09-30-15-04-05.webm")).toBe("audio");
    expect(recordingKind("2026-09-30-15-04-05-camera.webm")).toBe("camera");
    expect(recordingKind("2026-09-30-15-04-05-screen-demo.webm")).toBe("screen");
    expect(recordingKind("2026-09-30-15-04-05-screenshots.webm")).toBe("audio");
  });

  it("prefers AV1, then VP9, then VP8 for video", () => {
    expect(pickMimeType(() => true, false)).toBe("audio/webm;codecs=opus");
    expect(pickMimeType(() => true, true)).toBe("video/webm;codecs=av01,opus");
    expect(pickMimeType((type) => !type.includes("av01"), true)).toBe("video/webm;codecs=vp9,opus");
    expect(codecLabel("video/webm;codecs=av01,opus")).toBe("AV1 + Opus");
  });

  it("labels library days", () => {
    const now = new Date(2026, 9, 21, 9, 0);
    expect(dayLabel(new Date(2026, 9, 21, 0, 5), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 9, 20, 23, 55), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 9, 14), now)).not.toMatch(/2026/);
    expect(dayLabel(new Date(2025, 9, 14), now)).toMatch(/2025/);
  });

  it("formats byte sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(20_480)).toBe("20 KB");
    expect(formatBytes(3_250_000)).toBe("3.1 MB");
  });

  it("labels camera aspect ratios, rounding near-16:9 sizes", () => {
    expect(aspectLabel(640, 360)).toBe("16:9");
    expect(aspectLabel(848, 480)).toBe("16:9");
    expect(aspectLabel(2592, 1944)).toBe("4:3");
    expect(aspectLabel(352, 288)).toBe("11:9");
    expect(aspectLabel(1280, 800)).toBe("16:10");
    expect(aspectLabel(500, 300)).toBe("5:3");
  });

  it("sizes video bitrate by pixels, frames and quality, and estimates MB per minute", () => {
    // Medium quality reproduces the original settings.
    expect(videoBitrate("camera", 426, 240, 15, 1)).toBe(48_000);
    expect(videoBitrate("screen", 1280, 720, 5, 1)).toBe(96_000);
    expect(videoBitrate("camera", 640, 360, 15, 1)).toBe(108_000);
    expect(videoBitrate("camera", 640, 360, 15, 0)).toBe(54_000);
    expect(videoBitrate("camera", 640, 360, 30, 2)).toBe(433_000);
    expect(videoBitrate("camera", 160, 90, 5, 0)).toBe(16_000);
    expect(formatPerMinute(12_000)).toBe("0.09 MB/min");
    expect(formatPerMinute(120_000)).toBe("0.9 MB/min");
    expect(formatPerMinute(2_400_000)).toBe("18 MB/min");
  });

  it("scales native sizes keeping their shape, with even dimensions", () => {
    expect(scaledSize([640, 360], 1 / 2)).toEqual([320, 180]);
    expect(scaledSize([640, 480], 1 / 3)).toEqual([214, 160]);
    expect(scaledSize([2592, 1944], 1 / 4)).toEqual([648, 486]);
    expect(scaledSize([848, 480], 1)).toEqual([848, 480]);
  });

  it("orders native camera modes and picks the smallest 16:9 by default", () => {
    // These are the modes detected on a real laptop webcam.
    const modes = [
      [2592, 1944],
      [640, 360],
      [1280, 720],
      [640, 480],
      [848, 480],
      [640, 360],
    ];
    expect(sortCameraModes(modes)).toEqual([
      [640, 360],
      [848, 480],
      [1280, 720],
      [640, 480],
      [2592, 1944],
    ]);
    expect(defaultCameraMode(modes)).toEqual([640, 360]);
    expect(
      defaultCameraMode([
        [1280, 960],
        [640, 480],
      ]),
    ).toEqual([640, 480]);
    expect(defaultCameraMode([])).toBeNull();
  });

  it("offers only the mic modes the mic supports", () => {
    expect(micModesFor(undefined)).toEqual(["voice"]);
    const stereoMic = {
      echoCancellation: [true, false],
      noiseSuppression: [true, false],
      channelCount: { min: 1, max: 2 },
    };
    expect(micModesFor(stereoMic)).toEqual(["voice", "raw", "stereo"]);
    expect(micModesFor({ ...stereoMic, channelCount: { min: 1, max: 1 } })).toEqual(["voice", "raw"]);
    expect(micModesFor({ ...stereoMic, echoCancellation: [true] })).toEqual(["voice"]);
  });

  it("converts sample peaks to dBFS", () => {
    expect(peakDb(new Float32Array([0, 0.5, -0.25]))).toBeCloseTo(-6.0206, 3);
    expect(peakDb(new Float32Array([0, 0]))).toBe(-60);
  });

  it("classifies speech recording levels", () => {
    expect(classifyLevel(-32).label).toBe("Quiet");
    expect(classifyLevel(-20).label).toBe("Soft");
    expect(classifyLevel(-12).label).toBe("Good");
    expect(classifyLevel(-4).label).toBe("Hot");
    expect(classifyLevel(-0.5).label).toBe("Clipping");
  });
});

/** A stand-in for a MediaStream with one video track that can be stopped or made to end. */
function fakeStream() {
  const track = Object.assign(new EventTarget(), {
    readyState: "live",
    stop: vi.fn(),
  });
  track.stop.mockImplementation(() => (track.readyState = "ended"));
  const end = () => {
    track.readyState = "ended";
    track.dispatchEvent(new Event("ended"));
  };
  return {
    track,
    end,
    getTracks: () => [track],
    getVideoTracks: () => [track],
  };
}

const domError = (name) => Object.assign(new Error(name), { name });

describe("camera preview", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (open) => {
    const states = [];
    const preview = createLivePreview({
      open,
      onState: (state) => states.push(state),
      retryMs: 1000,
    });
    return { preview, states };
  };

  it("classifies camera errors by what the user can do", () => {
    expect(mediaErrorKind(domError("NotReadableError"))).toBe("busy");
    expect(mediaErrorKind(domError("NotAllowedError"))).toBe("blocked");
    expect(mediaErrorKind(domError("NotFoundError"))).toBe("missing");
    expect(mediaErrorKind(new Error("boom"))).toBe("error");
  });

  it("retries a busy camera until another app releases it", async () => {
    const stream = fakeStream();
    const open = vi
      .fn()
      .mockRejectedValueOnce(domError("NotReadableError"))
      .mockRejectedValueOnce(domError("NotReadableError"))
      .mockResolvedValue(stream);
    const { preview, states } = setup(open);
    preview.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("busy");
    await vi.advanceTimersByTimeAsync(1000);
    expect(states.at(-1)).toBe("busy");
    await vi.advanceTimersByTimeAsync(1000);
    expect(states.at(-1)).toBe("live");
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("releases the camera when not wanted, and reopens it on return", async () => {
    const first = fakeStream();
    const second = fakeStream();
    const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { preview, states } = setup(open);
    preview.set(true);
    preview.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledTimes(1);
    preview.set(false);
    expect(first.track.stop).toHaveBeenCalled();
    expect(states.at(-1)).toBe("off");
    preview.set(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("live");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("stops retrying while not wanted", async () => {
    const open = vi.fn().mockRejectedValue(domError("NotReadableError"));
    const { preview } = setup(open);
    preview.set(true);
    await vi.advanceTimersByTimeAsync(0);
    preview.set(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("discards a stream that arrives after the preview was turned off", async () => {
    const stream = fakeStream();
    let resolve;
    const { preview, states } = setup(() => new Promise((r) => (resolve = r)));
    preview.set(true);
    preview.set(false);
    resolve(stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(stream.track.stop).toHaveBeenCalled();
    expect(states).not.toContain("live");
  });

  it("offers recovery when a permission request stalls and ignores its late stream after a retry", async () => {
    let resolveFirst;
    const late = fakeStream();
    const open = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(fakeStream());
    const { preview, states } = setup(open);
    preview.set(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(states).toEqual(["starting", "waiting"]);
    // UI updates must not trigger a second permission request by themselves.
    preview.set(true);
    expect(open).toHaveBeenCalledTimes(1);
    preview.restart();
    await preview.settled();
    resolveFirst(late);
    await vi.advanceTimersByTimeAsync(5000);
    expect(late.track.stop).toHaveBeenCalledOnce();
    expect(states).toEqual(["starting", "waiting", "starting", "live"]);
  });

  it("continues automatically if the user answers a slow permission request", async () => {
    let resolve;
    const { preview, states } = setup(() => new Promise((done) => (resolve = done)));
    preview.set(true);
    await vi.advanceTimersByTimeAsync(5000);
    resolve(fakeStream());
    await preview.settled();
    expect(states).toEqual(["starting", "waiting", "live"]);
  });

  it("reopens the camera if its stream dies", async () => {
    const first = fakeStream();
    const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(fakeStream());
    const { preview, states } = setup(open);
    preview.set(true);
    await vi.advanceTimersByTimeAsync(0);
    first.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toBe("live");
  });

  it("lets the recorder wait for a restart to finish", async () => {
    let resolve;
    const stream = fakeStream();
    const { preview } = setup(() => new Promise((r) => (resolve = r)));
    preview.set(true);
    let settled = false;
    preview.settled().then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    resolve(stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
  });
});

describe("studio layouts", () => {
  const place = DEFAULT_PLACE;
  const within = (rect, width, height) =>
    rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= width + 0.01 && rect.y + rect.h <= height + 0.01;

  it("sizes the output by shape and short side", () => {
    expect(studioSize("16:9", 1080)).toEqual([1920, 1080]);
    expect(studioSize("9:16", 1080)).toEqual([1080, 1920]);
    expect(studioSize("1:1", 720)).toEqual([720, 720]);
    expect(studioSize("nonsense", 720)).toEqual([1280, 720]);
  });

  it("picks the largest 16:9 camera mode up to 1080p", () => {
    expect(studioCameraMode([[640, 480], [1280, 720], [1920, 1080], [3840, 2160]])).toEqual([1920, 1080]);
    expect(studioCameraMode([[640, 480], [1280, 960]])).toEqual([1280, 960]);
    expect(studioCameraMode(null)).toBeNull();
  });

  it("puts the bubble bottom-left by default, inside the margins", () => {
    const rects = layoutRects("bubble", 1920, 1080, place, 16 / 9, true);
    expect(rects.screen).toMatchObject({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(rects.floating).toBe("camera");
    const { x, y, w, h, r } = rects.camera;
    expect(w).toBe(h);
    expect(r).toBe(w / 2);
    expect(x).toBe(43);
    expect(y + h).toBeCloseTo(1080 - 43);
  });

  it("keeps every layer inside the frame in every layout and shape", () => {
    for (const aspect of Object.keys(STUDIO_ASPECTS))
      for (const { id } of STUDIO_LAYOUTS)
        for (const screenAspect of [16 / 9, 4 / 3, 21 / 9]) {
          const [width, height] = studioSize(aspect, 1080);
          const rects = layoutRects(id, width, height, place, screenAspect, true);
          for (const rect of [rects.screen, rects.camera].filter(Boolean)) expect(within(rect, width, height)).toBe(true);
          // The screen is never cropped: its rect keeps the screen's shape.
          if (rects.screen) expect(rects.screen.w / rects.screen.h).toBeCloseTo(screenAspect, 3);
        }
  });

  it("splits side by side in landscape and stacks in a tall video", () => {
    const wide = layoutRects("split", 1920, 1080, place, 16 / 9, true);
    expect(wide.camera.x).toBeGreaterThan(wide.screen.x + wide.screen.w);
    expect(wide.camera.h).toBeCloseTo(wide.screen.h);
    const tall = layoutRects("split", 1080, 1920, place, 16 / 9, true);
    expect(tall.camera.y).toBeGreaterThan(tall.screen.y + tall.screen.h);
  });

  it("shows the screen as a window over the camera in Presenter", () => {
    const rects = layoutRects("presenter", 1920, 1080, place, 16 / 9, true);
    expect(rects.back).toBe("camera");
    expect(rects.floating).toBe("screen");
    expect(rects.camera).toMatchObject({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(rects.screen.x + rects.screen.w).toBeCloseTo(1920 - 43);
  });

  it("falls back when a source is missing", () => {
    expect(layoutRects("bubble", 1920, 1080, place, null, true)).toMatchObject({ screen: null, floating: null });
    expect(layoutRects("bubble", 1920, 1080, place, null, true).camera).toMatchObject({ w: 1920, h: 1080 });
    expect(layoutRects("presenter", 1920, 1080, place, 16 / 9, false)).toMatchObject({ camera: null, floating: null });
    expect(layoutRects("split", 1920, 1080, place, null, false)).toMatchObject({ screen: null, camera: null });
  });

  it("maps a dragged position back to a place, snapping to edges and the centre", () => {
    expect(placeFor(43, 1080 - 43 - 300, 300, 300, 1920, 1080)).toEqual({ x: 0, y: 1 });
    expect(placeFor((1920 - 300) / 2 + 20, 100, 300, 300, 1920, 1080)).toEqual({ x: 0.5, y: expect.any(Number) });
    expect(placeFor(-500, -500, 300, 300, 1920, 1080)).toEqual({ x: 0, y: 0 });
    // A position away from any edge is kept.
    const { x } = placeFor(600, 400, 300, 300, 1920, 1080);
    expect(x).toBeCloseTo((600 - 43) / (1920 - 86 - 300), 5);
  });

  it("clamps stored places and resizing to sensible limits", () => {
    expect(normalizePlace(null)).toEqual(DEFAULT_PLACE);
    expect(normalizePlace({ bubble: { x: 3, size: 9 }, overlay: { width: "big" } })).toEqual({
      bubble: { x: 1, y: 1, size: 0.7 },
      overlay: DEFAULT_PLACE.overlay,
    });
    expect(resizePlace(place, "camera", 100).bubble.size).toBe(0.7);
    expect(resizePlace(place, "screen", 0.01).overlay.width).toBe(0.2);
  });
});
