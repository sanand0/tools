import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { Browser } from "happy-dom";
import { loadFrom } from "../common/testutils.js";

const scriptSource = await fs.readFile(path.join(import.meta.dirname, "gmeet-recording.js"), "utf8");
const browser = new Browser({ console });

const MASKS = [
  "settings.moderation_enabled",
  "settings.access_type",
  "settings.auto_start_recording",
  "settings.auto_start_transcription",
  "settings.auto_start_smart_notes",
  "settings.auto_recording_captions_enabled",
  "settings.auto_artifacts_language_config.spoken_languages",
  "settings.smart_notes_doc_access",
];
const SAVED = { 4: 1, 10: 1, 14: 1, 15: 1, 16: 1, 28: 1, 29: [["en-US"], ["en-US", "fr-FR"]], 38: 3 };

const RECURRING = ["This event", "This and following events", "All events"]
  .map((label, i) => `<input type="radio" name="r" id="r${i}" value="${label}"><label for="r${i}">${label}</label>`)
  .join("");

/** What Calendar sends to Meet's iframe */
const optionsMessage = (changes = {}, masks = MASKS) => {
  const settings = Array(47).fill(0);
  settings[29] = [null, ["en-US", "fr-FR"]];
  settings[38] = 2;
  Object.assign(settings, changes);
  const space = ["spaces/abc", "aaa-bbbb-ccc", ...Array(12).fill(null), settings];
  return JSON.stringify([["aaa-bbbb-ccc", space, [masks]]]);
};

describe("GMeet Recording bookmarklet", () => {
  let page;
  let window;
  let document;
  let state;

  /** Minimal Google Calendar. Meet's iframe is cross-origin, so only its messages matter. */
  const renderEditor = ({ meet = true, dialogs = [] } = {}) => {
    document.body.innerHTML = `
      <button aria-label="Save">Save</button>
      <div id="xRTCIn">
        ${meet ? "" : "<button id='add'>Add Google Meet video conferencing</button>"}
        <span id="link">${meet ? "<a href='https://meet.google.com/aaa-bbbb-ccc'>Join</a>" : ""}</span>
        <button aria-label="Video call options">settings</button>
      </div>
      <button role="switch" aria-label="Turn on Gemini meeting notes" aria-checked="false"></button>`;
    document.querySelector("#add")?.addEventListener("click", () => {
      document.querySelector("#link").innerHTML = "<a href='https://meet.google.com/aaa-bbbb-ccc'>Join</a>";
    });
    const notes = document.querySelector("[role=switch]");
    notes.addEventListener("click", () => notes.setAttribute("aria-checked", "true"));
    document.querySelector('[aria-label="Video call options"]').addEventListener("click", openOptions);
    document.querySelector('[aria-label="Save"]').addEventListener("click", () => showDialog([...dialogs]));
  };

  const openOptions = () => {
    const frame = document.createElement("div");
    // Avoid loading a real iframe: the bookmarklet only checks whether it exists and is visible
    frame.checkVisibility = () => true;
    state.frame = frame;
    const port = new window.MessagePort();
    port.addEventListener("message", ({ data }) => {
      if (data === state.ready) return;
      state.replies.push(JSON.parse(data));
      if (data !== "[null,[]]" && state.persist) state.saved = SAVED;
      state.frame = null;
    });
    port.postMessage(0);
    port.postMessage(optionsMessage(state.saved, state.masks));
    port.dispatchEvent(new window.MessageEvent("message", { data: state.ready }));
  };

  const showDialog = (names) => {
    document.querySelector('[role="dialog"]')?.remove();
    if (!names.length) return document.querySelector("#xRTCIn").remove();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div role="dialog">${names[0] === "OK" ? RECURRING : ""}<button>Back to editing</button><button>Don't send</button><button class="ok">${names[0]}</button></div>`,
    );
    document.querySelector(".ok").addEventListener("click", () => {
      state.accepted.push(document.querySelector("input:checked")?.value ?? names[0]);
      showDialog(names.slice(1));
    });
  };

  const notification = () => document.querySelector("[data-gmeet-notification]")?.textContent;

  beforeEach(async () => {
    page = browser.newPage();
    await page.waitUntilComplete();
    ({ window, document } = page.mainFrame);
    state = { saved: {}, masks: MASKS, persist: true, ready: "[null,null,[]]", replies: [], accepted: [], frame: null };
    window.MessagePort = class extends window.EventTarget {
      postMessage() {}
    };
    window.Element.prototype.getClientRects = () => [{}];
    const querySelector = document.querySelector.bind(document);
    document.querySelector = (selector) =>
      selector.includes("/calendarsettings") ? state.frame : querySelector(selector);
    window.setTimeout = (callback, ms) => setTimeout(callback, Math.min(ms, ms >= 5000 ? ms : 2));
    window.eval(scriptSource);
  });

  afterEach(() => page.close());

  it("builds the reply Meet's own dialog sends", () => {
    const { space } = window.gmeetRecording.parseOptions(optionsMessage({ ...SAVED, 4: 0 }));
    const pending = window.gmeetRecording.pendingFields(space);
    // Recorded from Google Meet on 23 Dec 2026, with the space ID changed
    const nulls = "null,".repeat(12);
    expect(window.gmeetRecording.buildReply(space, pending)).toBe(
      `[[["spaces/abc","aaa-bbbb-ccc",${nulls}[null,null,null,null,1]],[["settings.moderation_enabled"]],null,null,[["spaces/abc","aaa-bbbb-ccc",${nulls}[null,null,null,null,1]]]]]`,
    );
  });

  it("ignores unrelated messages", () => {
    for (const data of [0, "sc", "[null,null,[]]", "{}", undefined])
      expect(window.gmeetRecording.parseOptions(data)).toBeNull();
  });

  it("adds Meet, applies every setting, saves, and accepts warnings", async () => {
    renderEditor({ meet: false, dialogs: ["Send", "Invite all guests"] });
    const { postMessage } = window.MessagePort.prototype;

    await window.gmeetRecording.run();

    const [[[changes, [masks]]]] = state.replies;
    expect(masks).toEqual(expect.arrayContaining(MASKS));
    expect(changes[14][38]).toBe(3);
    expect(changes[14][29]).toEqual([["en-US"]]);
    expect(state.replies.at(-1)).toEqual([null, []]);
    expect(state.accepted).toEqual(["Send", "Invite all guests"]);
    expect(notification()).toContain("Meeting will be recorded");
    expect(window.MessagePort.prototype.postMessage).toBe(postMessage);
  });

  it("changes all events in a recurring series", async () => {
    renderEditor({ dialogs: ["OK", "Send"] });

    await window.gmeetRecording.run();

    expect(state.accepted).toEqual(["All events", "Send"]);
    expect(notification()).toContain("Meeting will be recorded");
  });

  it("changes nothing if the settings are already right", async () => {
    state.saved = SAVED;
    renderEditor();

    await window.gmeetRecording.run();

    expect(state.replies).toEqual([[null, []]]);
    expect(notification()).toContain("Meeting will be recorded");
  });

  it("does not save the event if Meet did not keep the settings", async () => {
    state.persist = false;
    renderEditor({ dialogs: ["Send"] });

    await window.gmeetRecording.run();

    expect(notification()).toContain("Google Meet did not save: Host management");
    expect(state.accepted).toEqual([]);
    expect(document.querySelector("#xRTCIn")).not.toBeNull();
  });

  it("does not save the event if a setting is not editable", async () => {
    state.masks = MASKS.filter((mask) => mask !== "settings.auto_start_recording");
    renderEditor();

    await window.gmeetRecording.run();

    expect(notification()).toBe("Google Meet doesn't let you set: Record the meeting.");
    expect(document.querySelector("#xRTCIn")).not.toBeNull();
  });

  it("fails clearly when no editable event is open", async () => {
    await window.gmeetRecording.run();

    expect(notification()).toBe("Open a meeting you can edit in Google Calendar first.");
  });
});

describe("GMeet Recording landing page", () => {
  it("loads a draggable bookmarklet", async () => {
    const { document } = await loadFrom(import.meta.dirname);
    const bookmarklet = document.querySelector('[data-bookmarklet="gmeet-recording"]');

    expect(bookmarklet?.textContent).toContain("GMeet Recording");
    expect(decodeURIComponent(bookmarklet.href)).toMatch(/^javascript:[^]*gmeetRecording\.run\(\);$/);
  });
});
