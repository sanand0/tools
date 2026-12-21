import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Browser } from "happy-dom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(__dirname, "meetcaptions.js");
const fixturePath = path.join(__dirname, "__fixtures__/captions-anonymized.html");
const teamsFixturePath = path.join(__dirname, "__fixtures__/teams-captions.html");
const fixtureSource = await fs.readFile(fixturePath, "utf8");
const teamsFixtureSource = await fs.readFile(teamsFixturePath, "utf8");
const scriptSource = await fs.readFile(scriptPath, "utf8");

const browser = new Browser({ console });

async function loadFixture(page) {
  const frame = page.mainFrame;
  frame.document.open();
  frame.document.write(fixtureSource);
  frame.document.close();
  await page.waitUntilComplete();
  return frame;
}

async function loadTeamsFixture(page) {
  const frame = page.mainFrame;
  frame.document.open();
  frame.document.write(teamsFixtureSource);
  frame.document.close();
  await page.waitUntilComplete();
  return frame;
}

function makeWritable() {
  let buffer = "";
  let pos = 0;
  const seek = (p) => {
    pos = p;
  };
  const truncate = (size) => {
    buffer = buffer.slice(0, size);
    pos = Math.min(pos, size);
  };
  return {
    write: vi.fn((chunk) => {
      if (typeof chunk === "string") {
        buffer = buffer.slice(0, pos) + chunk + buffer.slice(pos + chunk.length);
        pos += chunk.length;
      } else if (chunk?.type === "seek") {
        seek(chunk.position);
      } else if (chunk?.type === "truncate") {
        truncate(chunk.size);
      }
      return Promise.resolve();
    }),
    seek: vi.fn((p) => {
      seek(p);
      return Promise.resolve();
    }),
    truncate: vi.fn((size) => {
      truncate(size);
      return Promise.resolve();
    }),
    close: vi.fn(() => Promise.resolve()),
    get written() {
      return buffer;
    },
  };
}

function makeFilePicker(writable) {
  return vi.fn(() => Promise.resolve({ createWritable: vi.fn(() => Promise.resolve(writable)) }));
}

describe("meetcaptions bookmarklet", () => {
  let page;
  let window;
  let document;
  let clipboardMock;

  beforeEach(async () => {
    page = browser.newPage();
    const frame = await loadFixture(page);
    ({ window, document } = frame);
    window.alert = vi.fn();
    clipboardMock = { writeText: vi.fn().mockResolvedValue() };
    Object.defineProperty(window.navigator, "clipboard", { value: clipboardMock, configurable: true });
  });

  afterEach(() => {
    if (typeof page?.close === "function") page.close();
  });

  async function load() {
    window.eval(scriptSource);
    return window.meetcaptions.googleMeet;
  }

  it("extracts anonymized Meet captions as Markdown", async () => {
    const { extractCaptions } = await load();

    expect(extractCaptions(document)).toBe(
      [
        "# Google Meet Captions",
        "",
        "## Avery Chen",
        "",
        "Kickoff is at 10 AM.",
        "",
        "Please review the draft \\*today\\*.",
        "",
        "## You",
        "",
        "I'll post notes in \\[launch-doc\\].",
        "",
        "## Riley \\[Ops\\]",
        "",
        "Use \\`logs\\` and the checklist.",
      ].join("\n"),
    );
  });

  it("keeps the longest progressive caption update for the same speaker", async () => {
    const { extractCaptions } = await load();

    document.querySelector('[aria-label="Captions"]').insertAdjacentHTML(
      "beforeend",
      `
        <div class="nMcdL bj4p3b">
          <div class="adE6rb">
            <div class="KcIKyf jxFHg">
              <span class="NWpY1d">Morgan Lee</span>
            </div>
          </div>
          <div class="ygicle VbkSUe">We should ship</div>
        </div>
        <div class="nMcdL bj4p3b">
          <div class="adE6rb">
            <div class="KcIKyf jxFHg">
              <span class="NWpY1d">Morgan Lee</span>
            </div>
          </div>
          <div class="ygicle VbkSUe">We should ship next Tuesday.</div>
        </div>
      `,
    );

    const markdown = extractCaptions(document);
    expect(markdown).toContain("## Morgan Lee\n\nWe should ship next Tuesday.");
    expect(markdown).not.toContain("We should ship\n\nWe should ship next Tuesday.");
  });

  it("copies Markdown to the clipboard and alerts on success", async () => {
    const { copyCaptions } = await load();

    const markdown = await copyCaptions(document, window, window.navigator);

    expect(clipboardMock.writeText).toHaveBeenCalledWith(markdown);
    expect(window.alert).toHaveBeenCalledWith("Google Meet captions copied to clipboard as Markdown.");
  });

  it("alerts when no captions are available", async () => {
    const { copyCaptions } = await load();

    document.querySelector('[aria-label="Captions"]').remove();
    const markdown = await copyCaptions(document, window, window.navigator);

    expect(markdown).toBe("");
    expect(clipboardMock.writeText).not.toHaveBeenCalled();
    expect(window.alert).toHaveBeenCalledWith("No Google Meet captions found.");
  });

  it("extracts captions using structural fallbacks when class names are absent", async () => {
    const { extractCaptions } = await load();

    // Replace region contents with classless elements that match structural pattern:
    // avatar img with data-iml, only span = speaker, last div without img = text
    const region = document.querySelector('[aria-label="Captions"]');
    region.innerHTML = "";
    const item = document.createElement("div"); // no class
    const avatarDiv = document.createElement("div");
    const img = document.createElement("img");
    img.setAttribute("data-iml", "12345");
    img.setAttribute("src", "https://lh3.googleusercontent.com/a/photo");
    avatarDiv.appendChild(img);
    const nameSpan = document.createElement("span"); // only span = speaker
    nameSpan.textContent = "Structural Speaker";
    avatarDiv.appendChild(nameSpan);
    const textDiv = document.createElement("div"); // last div without img = text
    textDiv.textContent = "Hello from fallback";
    item.append(avatarDiv, textDiv);
    region.appendChild(item);

    const markdown = extractCaptions(document);
    expect(markdown).toContain("## Structural Speaker");
    expect(markdown).toContain("Hello from fallback");
  });
});

describe("getMeta", () => {
  let page;
  let window;
  let document;

  beforeEach(async () => {
    page = browser.newPage();
    const frame = await loadFixture(page);
    ({ window, document } = frame);
  });

  afterEach(() => page?.close());

  it("extracts title from document.title when no data attribute", async () => {
    window.eval(scriptSource);
    const { getMeta } = window.meetcaptions.googleMeet;
    // fixture title: "Weekly Product Sync - Google Meet" — no "Meet - " prefix, kept as-is
    expect(getMeta(document, window).title).toBe("Weekly Product Sync - Google Meet");
  });

  it("strips Meet prefix from document.title", async () => {
    window.eval(scriptSource);
    const { getMeta } = window.meetcaptions.googleMeet;
    document.title = "Meet - Weekly Sync";
    expect(getMeta(document, window).title).toBe("Weekly Sync");
  });

  it("prefers data-meeting-title attribute over document.title", async () => {
    window.eval(scriptSource);
    const { getMeta } = window.meetcaptions.googleMeet;
    const el = document.createElement("div");
    el.setAttribute("data-meeting-title", "Q1 Planning");
    document.body.appendChild(el);
    expect(getMeta(document, window).title).toBe("Q1 Planning");
  });

  it("returns empty participants when none present in DOM", async () => {
    window.eval(scriptSource);
    const { getMeta } = window.meetcaptions.googleMeet;
    expect(getMeta(document, window).participants).toEqual([]);
  });

  it("extracts deduplicated participant names from buttons", async () => {
    window.eval(scriptSource);
    const { getMeta } = window.meetcaptions.googleMeet;
    ["Alex Kim", "Alex Kim", "Jordan Rivera"].forEach((name) => {
      const btn = document.createElement("button");
      btn.setAttribute("aria-label", `More options for ${name}`);
      document.body.appendChild(btn);
    });
    expect(getMeta(document, window).participants).toEqual(["Alex Kim", "Jordan Rivera"]);
  });
});

describe("showPanel", () => {
  let page;
  let window;
  let document;

  beforeEach(async () => {
    page = browser.newPage();
    const frame = await loadFixture(page);
    ({ window, document } = frame);
    window.eval(scriptSource);
  });

  afterEach(() => page?.close());

  it("injects the panel into the document", () => {
    window.meetcaptions.googleMeet.showPanel(document, window, window.navigator);
    expect(document.getElementById("meetcaptions-google-meet-panel")).not.toBeNull();
  });

  it("toggles panel visibility on repeated calls", () => {
    const { showPanel } = window.meetcaptions.googleMeet;
    showPanel(document, window, window.navigator);
    showPanel(document, window, window.navigator); // hides
    expect(document.getElementById("meetcaptions-google-meet-panel").style.display).toBe("none");
    showPanel(document, window, window.navigator); // shows again
    expect(document.getElementById("meetcaptions-google-meet-panel").style.display).toBe("");
  });

  it("panel contains Record and Copy buttons", () => {
    window.meetcaptions.googleMeet.showPanel(document, window, window.navigator);
    expect(document.getElementById("meetcaptions-google-meet-record")?.textContent?.trim()).toBe("Record");
    expect(document.getElementById("meetcaptions-google-meet-copy")).not.toBeNull();
  });

  it("moves the panel when its header is dragged", () => {
    window.meetcaptions.googleMeet.showPanel(document, window, window.navigator);
    const panel = document.getElementById("meetcaptions-google-meet-panel");
    const header = panel.firstElementChild;
    header.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 100 }));
    document.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientX: 140, clientY: 125 }));
    document.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));

    expect(panel.style.left).toBe("40px");
    expect(panel.style.top).toBe("25px");
    expect(panel.style.right).toBe("auto");
  });

  it("close button removes the panel", () => {
    window.meetcaptions.googleMeet.showPanel(document, window, window.navigator);
    document.getElementById("meetcaptions-google-meet-close").click();
    expect(document.getElementById("meetcaptions-google-meet-panel")).toBeNull();
  });
});

describe("streaming", () => {
  let page;
  let window;
  let document;

  beforeAll(() => vi.useFakeTimers());
  afterAll(() => vi.useRealTimers());

  beforeEach(async () => {
    page = browser.newPage();
    const frame = await loadFixture(page);
    ({ window, document } = frame);
    window.setTimeout = setTimeout;
    window.setInterval = setInterval;
    window.clearInterval = clearInterval;
    window.eval(scriptSource);
  });

  afterEach(async () => {
    // ensure streaming is stopped between tests
    if (window.__meetcaptionsGoogleMeetState?.running)
      await window.meetcaptions.googleMeet.stopStreaming(document, window);
    page?.close();
  });

  it("writes a Markdown header when recording starts", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    Object.defineProperty(window, "location", { configurable: true, value: { pathname: "/abc-defg-hij" } });
    vi.setSystemTime(new Date("2026-09-29T12:34:56.000Z"));
    window.Date = Date;

    await window.meetcaptions.googleMeet.startStreaming(document, window);

    expect(writable.written).toContain("# Weekly Product Sync");
    expect(writable.written).toContain("---");
    expect(window.showSaveFilePicker).toHaveBeenCalledWith(expect.objectContaining({
      suggestedName: "gmeet-abc-defg-hij-2026-09-29-12-34-56.md",
    }));
  });

  it("does not start when showSaveFilePicker is unavailable", async () => {
    window.alert = vi.fn();
    delete window.showSaveFilePicker;

    await window.meetcaptions.googleMeet.startStreaming(document, window);

    expect(window.alert).toHaveBeenCalledWith("File saving is not supported in this browser.");
    expect(window.__meetcaptionsGoogleMeetState).toBeFalsy();
  });

  it("finalizes a turn when its DOM element is removed", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    await window.meetcaptions.googleMeet.startStreaming(document, window);

    const item = document.querySelector(".nMcdL");
    item.remove();
    // Let MutationObserver microtasks and the async write settle
    await vi.advanceTimersByTimeAsync(50);

    expect(writable.written).toContain("## Avery Chen");
    expect(writable.written).toContain("Kickoff is at 10 AM.");
  });

  it("finalizes a stable turn after STABILITY_POLLS via the interval", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    await window.meetcaptions.googleMeet.startStreaming(document, window);

    // Advance past 4 poll cycles (STABILITY_POLLS = 4, interval = 1000ms)
    await vi.advanceTimersByTimeAsync(5000);

    expect(writable.written).toContain("## Avery Chen");
  });

  it("stopStreaming flushes remaining turns and closes the file", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    await window.meetcaptions.googleMeet.startStreaming(document, window);
    await window.meetcaptions.googleMeet.stopStreaming(document, window);

    expect(writable.written).toContain("## Avery Chen");
    expect(writable.written).toContain("---");
    expect(writable.close).toHaveBeenCalled();
    expect(window.__meetcaptionsGoogleMeetState).toBeNull();
  });

  it("overwrites the last entry in-place when more text arrives after stability-write", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    await window.meetcaptions.googleMeet.startStreaming(document, window);

    // Dynamically add a single item (mimics Google Meet adding a new speaker turn)
    const region = document.querySelector('[role="region"][aria-label="Captions"]');
    const item = document.createElement("div");
    item.className = "nMcdL";
    const nameEl = document.createElement("div");
    nameEl.className = "NWpY1d";
    nameEl.textContent = "Test Speaker";
    const textEl = document.createElement("div");
    textEl.className = "ygicle";
    textEl.textContent = "Hello world";
    item.append(nameEl, textEl);
    region.appendChild(item);

    // Stabilise — item gets written
    await vi.advanceTimersByTimeAsync(5000);
    expect(writable.written).toContain("Hello world");

    // More text arrives on the same element (ongoing speech / Gemini corrections)
    textEl.textContent = "Hello world, how are you?";
    await vi.advanceTimersByTimeAsync(5000);

    const content = writable.written;
    expect(content).toContain("how are you?");
    // Must be updated in-place — only one header for this turn
    expect(content.match(/## Test Speaker/g)?.length).toBe(1);
  });

  it("panel record button updates to show recording state", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    window.meetcaptions.googleMeet.showPanel(document, window, window.navigator);
    await window.meetcaptions.googleMeet.startStreaming(document, window);

    expect(document.getElementById("meetcaptions-google-meet-record")?.textContent?.trim()).toBe("Stop");

    await window.meetcaptions.googleMeet.stopStreaming(document, window);
    expect(document.getElementById("meetcaptions-google-meet-record")?.textContent?.trim()).toBe("Record");
  });
});

describe("Teams captions", () => {
  let page;
  let window;
  let document;

  beforeAll(() => vi.useFakeTimers());
  afterAll(() => vi.useRealTimers());

  beforeEach(async () => {
    page = browser.newPage();
    const frame = await loadTeamsFixture(page);
    ({ window, document } = frame);
    window.setTimeout = setTimeout;
    window.setInterval = setInterval;
    window.clearInterval = clearInterval;
    window.eval(scriptSource);
  });

  afterEach(async () => {
    if (window.__meetcaptionsTeamsState?.running) await window.meetcaptions.teams.stopStreaming(document, window);
    page?.close();
  });

  it("extracts Teams captions from author and closed-caption-text spans", () => {
    expect(window.meetcaptions.teams.extractCaptions(document)).toBe(
      [
        "# Microsoft Teams Captions",
        "",
        "## Avery Chen",
        "",
        "Kickoff is at 10 AM.",
        "",
        "Please review the draft \\*today\\*.",
        "",
        "## Riley \\[Ops\\]",
        "",
        "Use \\`logs\\` and the checklist.",
      ].join("\n"),
    );
  });

  it("writes Teams captions to a local Markdown stream", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/l/meetup-join/19%3ameeting_ID", search: "" },
    });
    vi.setSystemTime(new Date("2026-09-29T12:34:56.000Z"));
    window.Date = Date;

    await window.meetcaptions.teams.startStreaming(document, window);
    await vi.advanceTimersByTimeAsync(5000);
    await window.meetcaptions.teams.stopStreaming(document, window);

    expect(writable.written).toContain("# Weekly Review");
    expect(writable.written).toContain("## Avery Chen");
    expect(writable.written).toContain("Kickoff is at 10 AM.");
    expect(writable.written).toContain("## Riley \\[Ops\\]");
    expect(writable.close).toHaveBeenCalled();
    expect(window.showSaveFilePicker).toHaveBeenCalledWith(expect.objectContaining({
      suggestedName: "teams-19_meeting_ID-2026-09-29-12-34-56.md",
    }));
  });

  it("uses a captions fallback when the Teams URL has no recognizable meeting ID", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/v2/", search: "" },
    });
    vi.setSystemTime(new Date("2026-09-29T12:34:56.000Z"));
    window.Date = Date;

    await window.meetcaptions.teams.startStreaming(document, window);

    expect(window.showSaveFilePicker).toHaveBeenCalledWith(expect.objectContaining({
      suggestedName: "teams-captions-2026-09-29-12-34-56.md",
    }));
  });

  it("uses a distinct Teams panel id", () => {
    window.meetcaptions.teams.showPanel(document, window, window.navigator);
    expect(document.getElementById("meetcaptions-teams-panel")).not.toBeNull();
    expect(document.getElementById("meetcaptions-teams-record")?.textContent?.trim()).toBe("Record");
  });
});

describe.each([
  ["googleMeet", "__meetcaptionsGoogleMeetState", "google-meet", fixtureSource],
  ["teams", "__meetcaptionsTeamsState", "teams", teamsFixtureSource],
])("%s caption recovery", (provider, stateKey, id, source) => {
  let page, window, document, api;

  beforeAll(() => vi.useFakeTimers());
  afterAll(() => vi.useRealTimers());
  beforeEach(() => {
    page = browser.newPage();
    ({ window, document } = page.mainFrame);
    window.setInterval = setInterval;
    window.clearInterval = clearInterval;
    window.Date = Date;
    window.eval(scriptSource);
    api = window.meetcaptions[provider];
  });
  afterEach(async () => {
    if (window[stateKey]?.running) await api.stopStreaming(document, window);
    window.clearInterval(window[`${stateKey}Controls`]?.timer);
    page.close();
  });

  const addControl = (label, onclick) => {
    const button = document.createElement("button");
    button.setAttribute("aria-label", label);
    button.onclick = onclick;
    document.body.append(button);
    return button;
  };
  const restoreCaptions = () => {
    const holder = document.createElement("section");
    holder.insertAdjacentHTML("beforeend", source);
    document.body.append(holder);
    return holder;
  };

  it("waits for late controls and nested menus, without disabling enabled captions", async () => {
    api.scrape(document, window, window.navigator);
    await vi.advanceTimersByTimeAsync(6000);
    const opened = vi.fn(() => {
      menu.setAttribute("aria-expanded", "true");
    });
    const menu = addControl(provider === "teams" ? "More actions" : "Captions and translation", opened);
    await vi.advanceTimersByTimeAsync(1000);
    expect(opened).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(opened).toHaveBeenCalledTimes(1);
    const enabled = vi.fn(() => {
      action.remove();
      restoreCaptions();
    });
    const action = addControl("Turn on live captions", enabled);
    // Re-running the full bookmarklet must reuse the existing maintenance timer.
    const timer = window[`${stateKey}Controls`].timer;
    window.eval(scriptSource);
    window.meetcaptions[provider].scrape(document, window, window.navigator);
    expect(window[`${stateKey}Controls`].timer).toBe(timer);
    await vi.advanceTimersByTimeAsync(6000);
    expect(enabled).toHaveBeenCalledTimes(1);
    const disable = vi.fn();
    addControl("Turn off live captions", disable);
    await vi.advanceTimersByTimeAsync(6000);
    expect(disable).not.toHaveBeenCalled();
    expect(document.getElementById(`meetcaptions-${id}-panel-captions`).textContent).toBe("Captions enabled");
  });

  it("retries initial enabling but respects later disables and tints the dialog when captions are disabled", async () => {
    let region;
    const enabled = vi.fn(() => {
      if (enabled.mock.calls.length >= 3) {
        region = restoreCaptions();
        action.remove();
      }
    });
    const action = addControl("Show live captions", enabled);
    api.scrape(document, window, window.navigator);
    await vi.advanceTimersByTimeAsync(8000);
    expect(enabled).toHaveBeenCalledTimes(3);
    region.remove();
    document.body.append(action);
    await vi.advanceTimersByTimeAsync(4000);
    expect(enabled).toHaveBeenCalledTimes(3);
    const panel = document.getElementById(`meetcaptions-${id}-panel`);
    expect(document.getElementById(`meetcaptions-${id}-panel-captions`).textContent).toContain("Captions disabled");
    expect(panel.style.background).toBe("#805719");
    expect(panel.style.color).toBe("#fff4dc");
    expect(document.getElementById(`meetcaptions-${id}-status`).style.color).toBe("#fff4dc");
    expect(panel.style.borderColor).toBe("#d9a441");
    expect(document.getElementById(`meetcaptions-${id}-panel-warning`)).toBeNull();
    // Re-injecting the bookmarklet must also respect this intentional pause.
    window.eval(scriptSource);
    window.meetcaptions[provider].scrape(document, window, window.navigator);
    await vi.advanceTimersByTimeAsync(10000);
    expect(enabled).toHaveBeenCalledTimes(3);
    restoreCaptions();
    action.remove();
    await vi.advanceTimersByTimeAsync(1000);
    expect(panel.style.background).toBe("#1e1e2e");
    expect(panel.style.borderColor).toBe("#313244");
    expect(document.getElementById(`meetcaptions-${id}-panel-captions`).textContent).toBe("Captions enabled");
  });

  it("stops maintaining captions when the panel is closed without a recording", async () => {
    api.scrape(document, window, window.navigator);
    document.getElementById(`meetcaptions-${id}-close`).click();
    await vi.advanceTimersByTimeAsync(1000);
    expect(window[`${stateKey}Controls`]).toBeNull();
  });

  it("keeps one recording through absent, removed and replaced caption regions", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    await api.startStreaming(document, window);
    const state = window[stateKey];
    const first = restoreCaptions();
    await vi.advanceTimersByTimeAsync(1000);
    // Remove a whole ancestor before captions are stable; pending turns must survive.
    first.remove();
    await vi.advanceTimersByTimeAsync(1000);
    expect(writable.written).toContain("Kickoff is at 10 AM.");
    expect(state.running).toBe(true);
    expect(writable.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(document.getElementById(`meetcaptions-${id}-panel-warning`)).toBeNull();
    const second = restoreCaptions();
    const texts = second.querySelectorAll(provider === "teams" ? '[data-tid="closed-caption-text"]' : ".ygicle");
    texts[0].textContent = "After captions were re-enabled.";
    await vi.advanceTimersByTimeAsync(5000);
    expect(window[stateKey]).toBe(state);
    expect(window.showSaveFilePicker).toHaveBeenCalledTimes(1);
    await api.stopStreaming(document, window);
    expect(writable.written).toContain("After captions were re-enabled.");
    expect(writable.written).toContain("Kickoff is at 10 AM.");
    expect(writable.written.match(/## /g).length).toBe(provider === "teams" ? 6 : 8);
    expect(writable.written).toContain("*Stopped:");
  });
});

describe("Teams v2 DOM, folder saving, and crash recovery", () => {
  let page, window, document;

  beforeAll(() => vi.useFakeTimers());
  afterAll(() => vi.useRealTimers());

  beforeEach(() => {
    page = browser.newPage();
    ({ window, document } = page.mainFrame);
    window.setTimeout = setTimeout;
    window.setInterval = setInterval;
    window.clearInterval = clearInterval;
    window.Date = Date;
    window.eval(scriptSource);
  });

  afterEach(async () => {
    if (window.__meetcaptionsTeamsState?.running) await window.meetcaptions.teams.stopStreaming(document, window);
    window.clearInterval(window.__meetcaptionsTeamsStateControls?.timer);
    page.close();
  });

  it("extracts Teams captions from ChatMessageCompact without role=log", () => {
    document.body.innerHTML = `
      <div data-tid="closed-caption-renderer-wrapper" aria-label="Live Captions">
        <div class="fui-ChatMessageCompact">
          <div class="fui-ChatMessageCompact__body">
            <div>
              <div><span data-tid="author">Anand S</span></div>
              <div><span data-tid="closed-caption-text">Testing Teams without role log.</span></div>
            </div>
          </div>
        </div>
      </div>
    `;
    const md = window.meetcaptions.teams.extractCaptions(document);
    expect(md).toContain("## Anand S");
    expect(md).toContain("Testing Teams without role log.");
  });

  it("saves into a picked folder via showDirectoryPicker and remembers it across recordings", async () => {
    const files = new Map();
    const dirHandle = {
      name: "transcripts",
      queryPermission: vi.fn(() => Promise.resolve("granted")),
      getFileHandle: vi.fn((name) => {
        const writable = makeWritable();
        files.set(name, writable);
        return Promise.resolve({ createWritable: vi.fn(() => Promise.resolve(writable)) });
      }),
    };
    window.showDirectoryPicker = vi.fn(() => Promise.resolve(dirHandle));
    vi.setSystemTime(new Date("2026-12-20T08:00:00.000Z"));

    await window.meetcaptions.teams.startStreaming(document, window);
    await window.meetcaptions.teams.stopStreaming(document, window);
    vi.setSystemTime(new Date("2026-12-20T08:05:00.000Z"));
    await window.meetcaptions.teams.startStreaming(document, window);
    await window.meetcaptions.teams.stopStreaming(document, window);

    expect(window.showDirectoryPicker).toHaveBeenCalledTimes(1);
    expect([...files.keys()]).toEqual([
      "teams-captions-2026-12-20-08-00-00.md",
      "teams-captions-2026-12-20-08-05-00.md",
    ]);
  });

  it("remembers dragged Teams panel position across reopen", () => {
    window.meetcaptions.teams.showPanel(document, window, window.navigator);
    const panel = document.getElementById("meetcaptions-teams-panel");
    const header = panel.firstElementChild;
    header.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, clientX: 50, clientY: 50 }));
    document.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientX: 120, clientY: 110 }));
    document.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));
    document.getElementById("meetcaptions-teams-close").click();

    window.meetcaptions.teams.showPanel(document, window, window.navigator);
    const reopened = document.getElementById("meetcaptions-teams-panel");
    expect(reopened.style.left).toBe("70px");
    expect(reopened.style.top).toBe("60px");
  });

  it("saves in-progress captions on pagehide and offers crash recovery on next open", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    document.body.innerHTML = `
      <div class="fui-ChatMessageCompact">
        <span data-tid="author">Anand S</span>
        <span data-tid="closed-caption-text">Spoken right before closing tab.</span>
      </div>
    `;
    await window.meetcaptions.teams.startStreaming(document, window);

    // Simulate abrupt tab close without clicking Stop
    window.dispatchEvent(new window.Event("pagehide"));
    await vi.advanceTimersByTimeAsync(50);

    // File was already committed on pagehide, AND localStorage holds a recovery snapshot
    expect(writable.written).toContain("Spoken right before closing tab.");
    const raw = window.localStorage.getItem("meetcaptions-recovery-teams");
    expect(raw).toContain("Spoken right before closing tab.");

    // Simulate next session opening the panel: recovery banner is visible and Recover saves it
    window.__meetcaptionsTeamsState = null;
    const recoveredWritable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(recoveredWritable);
    window.meetcaptions.teams.showPanel(document, window, window.navigator);
    const recBox = document.getElementById("meetcaptions-teams-recovery");
    expect(recBox.style.display).toBe("");
    recBox.querySelector("button").click();
    await vi.advanceTimersByTimeAsync(50);

    expect(recoveredWritable.written).toContain("Spoken right before closing tab.");
    expect(window.localStorage.getItem("meetcaptions-recovery-teams")).toBeNull();
    expect(recBox.style.display).toBe("none");
  });

  it("re-enables captions automatically when a new Teams meeting starts after leaving one", async () => {
    const hangup = document.createElement("button");
    hangup.id = "hangup-button";
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-tid", "closed-caption-renderer-wrapper");
    document.body.append(hangup, wrapper);

    window.meetcaptions.teams.scrape(document, window, window.navigator);
    await vi.advanceTimersByTimeAsync(1000);
    expect(document.getElementById("meetcaptions-teams-panel-captions").textContent).toBe("Captions enabled");

    // Leave meeting: hangup and captions disappear
    hangup.remove();
    wrapper.remove();
    await vi.advanceTimersByTimeAsync(1000);

    // Join a new meeting without captions: bookmarklet should click More -> Language -> Show live captions
    const showCaptions = vi.fn(() => document.body.append(wrapper));
    const moreBtn = document.createElement("button");
    moreBtn.id = "callingButtons-showMoreBtn";
    moreBtn.onclick = () => {
      moreBtn.setAttribute("aria-expanded", "true");
      const ccBtn = document.createElement("button");
      ccBtn.setAttribute("data-tid", "closed-captions-button-off");
      ccBtn.textContent = "Show live captionsAlt+Shift+C";
      ccBtn.onclick = showCaptions;
      document.body.append(ccBtn);
    };
    document.body.append(moreBtn);

    await vi.advanceTimersByTimeAsync(3000);
    expect(showCaptions).toHaveBeenCalledTimes(1);
    expect(document.getElementById("meetcaptions-teams-panel-captions").textContent).toBe("Captions enabled");
  });

  it("writes ISO metadata parity (cleaned title, participants, Last observed, Ended, duration) for Teams", async () => {
    const writable = makeWritable();
    window.showSaveFilePicker = makeFilePicker(writable);
    document.title = "(2) Calendar | Ventura Pranas Appeal | Microsoft Teams";
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/", search: "", hash: "#/l/meetup-join/19%3ameeting_ventura/0" },
    });
    document.body.innerHTML = `
      <span data-tid="call-duration">04:12</span>
      <div data-tid="participant-info-nametag">Anand S</div>
      <div class="fui-ChatMessageCompact">
        <span data-tid="author">Kamatchidevi Venkatesan</span>
        <span data-tid="closed-caption-text">Opening update.</span>
      </div>
    `;
    vi.setSystemTime(new Date("2026-12-21T05:01:55.000Z"));

    await window.meetcaptions.teams.startStreaming(document, window);

    // Late speaker joins and speaks 30s later
    vi.setSystemTime(new Date("2026-12-21T05:02:25.000Z"));
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div class="fui-ChatMessageCompact">
        <span data-tid="author">Ramya</span>
        <span data-tid="closed-caption-text">Joining now.</span>
      </div>`,
    );
    await vi.advanceTimersByTimeAsync(5000);

    vi.setSystemTime(new Date("2026-12-21T05:06:07.000Z"));
    await window.meetcaptions.teams.stopStreaming(document, window);

    expect(writable.written).toContain("# Ventura Pranas Appeal\n\n");
    expect(writable.written).toContain("- **Meeting code**: 19_meeting_ventura\n");
    expect(writable.written).toContain("- **Started**: 2026-12-21T05:01:55.000Z\n");
    expect(writable.written).toContain("- **Participants**: Anand S, Kamatchidevi Venkatesan, Ramya\n");
    expect(writable.written).toContain("- **Last observed**: 2026-12-21T05:02:25.000Z\n");
    expect(writable.written).toContain("- **Ended**: 2026-12-21T05:06:07.000Z\n");
    expect(writable.written).toContain("Duration: 04:12*");
  });

  it("traverses Teams More -> Language and speech -> Show live captions fast and waits for captions to mount", async () => {
    const moreClicks = vi.fn();
    const langClicks = vi.fn();
    const ccClicks = vi.fn();
    const moreBtn = document.createElement("button");
    moreBtn.id = "callingButtons-showMoreBtn";
    moreBtn.onclick = () => {
      moreClicks();
      moreBtn.setAttribute("aria-expanded", "true");
      const langBtn = document.createElement("button");
      langBtn.id = "LanguageSpeechMenuControl-id";
      langBtn.textContent = "Language and speech";
      langBtn.onclick = () => {
        langClicks();
        langBtn.setAttribute("aria-expanded", "true");
        const ccBtn = document.createElement("button");
        ccBtn.setAttribute("data-tid", "closed-captions-button-off");
        ccBtn.textContent = "Show live captionsAlt+Shift+C";
        ccBtn.onclick = () => {
          ccClicks();
          // Teams closes menus immediately while captions mount 4s later
          moreBtn.setAttribute("aria-expanded", "false");
          langBtn.remove();
          ccBtn.remove();
          window.setTimeout(() => {
            const wrapper = document.createElement("div");
            wrapper.setAttribute("data-tid", "closed-caption-renderer-wrapper");
            document.body.append(wrapper);
          }, 4000);
        };
        document.body.append(ccBtn);
      };
      document.body.append(langBtn);
    };
    document.body.append(moreBtn);

    window.meetcaptions.teams.scrape(document, window, window.navigator);
    // All 3 menu steps should complete in < 500ms instead of 3s+
    await vi.advanceTimersByTimeAsync(500);
    expect(moreClicks).toHaveBeenCalledTimes(1);
    expect(langClicks).toHaveBeenCalledTimes(1);
    expect(ccClicks).toHaveBeenCalledTimes(1);

    // While waiting 4s for Teams to mount captions, More must NOT be clicked again
    await vi.advanceTimersByTimeAsync(4500);
    expect(moreClicks).toHaveBeenCalledTimes(1);
    expect(document.getElementById("meetcaptions-teams-panel-captions").textContent).toBe("Captions enabled");
  });

  it("passes a stable picker id to showDirectoryPicker", async () => {
    const dirHandle = {
      name: "meetcaptions",
      queryPermission: vi.fn(() => Promise.resolve("granted")),
      getFileHandle: vi.fn(() => Promise.resolve({ createWritable: vi.fn(() => Promise.resolve(makeWritable())) })),
    };
    window.showDirectoryPicker = vi.fn(() => Promise.resolve(dirHandle));

    await window.meetcaptions.teams.startStreaming(document, window);
    expect(window.showDirectoryPicker).toHaveBeenCalledWith({ id: "meetcaptions", mode: "readwrite" });
  });
});
