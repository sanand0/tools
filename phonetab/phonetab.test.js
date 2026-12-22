import { describe, it, expect, beforeAll } from "vitest";
import { loadFrom } from "../common/testutils.js";

describe("webusb phone mirror", () => {
  let window, document, helpers;

  beforeAll(async () => {
    ({ window, document } = await loadFrom(import.meta.dirname));
    helpers = window.__phonetab;
  }, 15_000);

  it("renders full-viewport canvas, setup overlay, connect button, and hideable controls", () => {
    expect(document.querySelectorAll("h1")).toHaveLength(1);
    expect(document.querySelector("#screen-canvas")).not.toBeNull();
    expect(document.querySelector("#connect-btn")).not.toBeNull();
    expect(document.querySelector("#controls-dock")).not.toBeNull();
    expect(document.querySelector("#toggle-video-btn")).not.toBeNull();
    expect(document.querySelector("#toggle-audio-btn")).not.toBeNull();
    expect(document.querySelector("#toggle-touch-btn")).not.toBeNull();
    expect(document.querySelector("#nav-home-btn")).not.toBeNull();
    expect(document.querySelector("#nav-back-btn")).not.toBeNull();
    expect(document.querySelector("#nav-recents-btn")).not.toBeNull();
    expect(document.querySelector("#nav-notifications-btn")).not.toBeNull();
    expect(document.querySelector("#hide-controls-btn")).not.toBeNull();
  });

  it("shows clear WebUSB unsupported guidance when navigator.usb is missing", () => {
    const errorPanel = document.querySelector("#error-panel");
    expect(errorPanel.classList.contains("d-none")).toBe(false);
    expect(document.querySelector("#error-title").textContent).toMatch(/webusb|secure context/i);
    expect(document.querySelectorAll("#error-steps li").length).toBeGreaterThan(0);
  });

  it("toggles video blackout, mute, touch forwarding, and control visibility via buttons", () => {
    const videoBtn = document.querySelector("#toggle-video-btn");
    const audioBtn = document.querySelector("#toggle-audio-btn");
    const touchBtn = document.querySelector("#toggle-touch-btn");
    const hideBtn = document.querySelector("#hide-controls-btn");
    const revealBtn = document.querySelector("#reveal-btn");
    const dock = document.querySelector("#controls-dock");

    expect(videoBtn.getAttribute("aria-pressed")).toBe("false");
    videoBtn.click();
    expect(videoBtn.getAttribute("aria-pressed")).toBe("true");
    expect(videoBtn.textContent).toContain("Blacked out");

    expect(audioBtn.getAttribute("aria-pressed")).toBe("false");
    audioBtn.click();
    expect(audioBtn.getAttribute("aria-pressed")).toBe("true");
    expect(audioBtn.textContent).toContain("Muted");

    expect(touchBtn.getAttribute("aria-pressed")).toBe("true");
    touchBtn.click();
    expect(touchBtn.getAttribute("aria-pressed")).toBe("false");
    expect(touchBtn.textContent).toContain("Control Off");

    hideBtn.click();
    expect(dock.classList.contains("controls-hidden")).toBe(true);
    revealBtn.click();
    expect(dock.classList.contains("controls-hidden")).toBe(false);
  });
  it("detects ADB busy and suggests adb kill-server", () => {
    const res = helpers.diagnoseError(new Error("NetworkError: Unable to claim interface."), { stage: "usb-connect" });
    expect(res.title).toMatch(/busy/i);
    expect(res.command).toBe("adb kill-server");
    expect(res.steps.join(" ")).toContain("adb kill-server");
  });

  it("detects user cancelled USB picker", () => {
    const err = Object.assign(new Error("No device selected."), { name: "NotFoundError" });
    const res = helpers.diagnoseError(err, { stage: "request-device" });
    expect(res.title).toMatch(/no phone selected/i);
    expect(res.steps.join(" ")).toMatch(/usb debugging/i);
  });

  it("detects USB debugging rejection / auth failure", () => {
    const res = helpers.diagnoseError(new Error("Authentication rejected by device"), { stage: "auth" });
    expect(res.title).toMatch(/authorization/i);
    expect(res.steps.join(" ")).toMatch(/allow/i);
  });

  it("detects ADB auth timeout / offline device", () => {
    const res = helpers.diagnoseError(new Error("Timed out waiting for ADB authentication"), { stage: "auth-timeout" });
    expect(res.title).toMatch(/did not respond/i);
    expect(res.steps.join(" ")).toMatch(/replug|offline/i);
  });

  it("detects Linux USB permission denied and mentions udev", () => {
    const err = Object.assign(new Error("Access denied."), { name: "SecurityError" });
    const res = helpers.diagnoseError(err, { stage: "usb-connect", isLinux: true });
    expect(res.title).toMatch(/permission denied/i);
    expect(res.steps.join(" ")).toMatch(/udev/i);
    expect(res.command).toBe("adb kill-server");
  });

  it("detects insecure context vs unsupported browser for WebUSB", () => {
    const insecure = helpers.diagnoseError(new Error("WebUSB is not supported"), {
      stage: "webusb-unsupported",
      isSecureContext: false,
    });
    expect(insecure.title).toMatch(/secure context/i);

    const unsupported = helpers.diagnoseError(new Error("WebUSB is not supported"), {
      stage: "webusb-unsupported",
      isSecureContext: true,
    });
    expect(unsupported.title).toMatch(/not supported/i);
    expect(unsupported.steps.join(" ")).toMatch(/chrome|edge/i);
  });

  it("detects scrcpy server exit and includes server output", () => {
    const err = Object.assign(new Error("Server exited"), { output: ["ERROR: Could not open video stream"] });
    const res = helpers.diagnoseError(err, { stage: "scrcpy-start" });
    expect(res.title).toMatch(/server stopped/i);
    expect(res.raw).toContain("Could not open video stream");
  });

  it("classifies busy and transient USB errors for automatic retry", () => {
    expect(helpers.isBusyError(new Error("The device is already in used by another program"))).toBe(true);
    expect(helpers.isBusyError(Object.assign(new Error("busy"), { name: "DeviceBusyError" }))).toBe(true);
    expect(helpers.isBusyError(new Error("Unable to claim interface"))).toBe(true);
    expect(helpers.isBusyError(new Error("No device selected"))).toBe(false);

    expect(helpers.isTransientUsbError(new Error("Connection closed unexpectedly"))).toBe(true);
    expect(helpers.isTransientUsbError(new Error("A transfer error has occurred."))).toBe(true);
    expect(helpers.isTransientUsbError(Object.assign(new Error("reset"), { name: "NetworkError" }))).toBe(true);
    expect(helpers.isTransientUsbError(new Error("Authentication rejected"))).toBe(false);

    const closed = helpers.diagnoseError(new Error("Connection closed unexpectedly"));
    expect(closed.title).toMatch(/disconnected/i);
  });

  it("decodes interleaved 16-bit LE stereo PCM and preserves partial carry bytes", () => {
    // 2 frames (8 bytes) + 2 leftover carry bytes
    const buf = new ArrayBuffer(10);
    const view = new DataView(buf);
    view.setInt16(0, 16384, true); // L0 = 0.5
    view.setInt16(2, -16384, true); // R0 = -0.5
    view.setInt16(4, 32767, true); // L1 ≈ 1.0
    view.setInt16(6, -32768, true); // R1 = -1.0
    view.setInt16(8, 8192, true); // partial L2

    const r1 = helpers.decodePcm16Stereo(new Uint8Array(buf));
    expect(r1.frameCount).toBe(2);
    expect(r1.left[0]).toBeCloseTo(0.5, 4);
    expect(r1.right[0]).toBeCloseTo(-0.5, 4);
    expect(r1.left[1]).toBeCloseTo(1, 3);
    expect(r1.right[1]).toBeCloseTo(-1, 4);
    expect(r1.carry.byteLength).toBe(2);

    // Feed remaining 2 bytes for R2
    const tail = new ArrayBuffer(2);
    new DataView(tail).setInt16(0, -8192, true);
    const r2 = helpers.decodePcm16Stereo(new Uint8Array(tail), r1.carry);
    expect(r2.frameCount).toBe(1);
    expect(r2.left[0]).toBeCloseTo(0.25, 4);
    expect(r2.right[0]).toBeCloseTo(-0.25, 4);
    expect(r2.carry.byteLength).toBe(0);
  });

  it("maps client coordinates onto clamped video pixel coordinates", () => {
    const rect = { left: 100, top: 50, width: 360, height: 800 };
    expect(helpers.mapClientToVideo(280, 450, rect, 1080, 2400)).toEqual({ x: 540, y: 1200 });
    expect(helpers.mapClientToVideo(0, 0, rect, 1080, 2400)).toEqual({ x: 0, y: 0 });
    expect(helpers.mapClientToVideo(999, 999, rect, 1080, 2400)).toEqual({ x: 1079, y: 2399 });
    expect(helpers.mapClientToVideo(100, 50, { left: 0, top: 0, width: 0, height: 0 }, 1080, 2400)).toBeNull();
  });
});
