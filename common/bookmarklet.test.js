import { beforeEach, describe, expect, it, vi } from "vitest";
import { Browser } from "happy-dom";

vi.mock("https://cdn.jsdelivr.net/npm/bootstrap-alert@1", () => ({ bootstrapAlert: vi.fn() }));

describe("common/bookmarklet", () => {
  const browser = new Browser({ console });
  let document, installBookmarklets, bootstrapAlert;

  beforeEach(async () => {
    vi.resetModules();
    const { window } = browser.newPage().mainFrame;
    document = window.document;
    document.body.innerHTML = `
      <a id="a" class="btn"></a><a id="b" class="btn"></a>
      <span id="bookmarklet-status-text"></span>
      <span id="bookmarklet-spinner"></span>
      <p id="bookmarklet-error"></p>`;
    globalThis.document = document;
    globalThis.fetch = vi.fn();
    ({ bootstrapAlert } = await import("https://cdn.jsdelivr.net/npm/bootstrap-alert@1"));
    ({ installBookmarklets } = await import("./bookmarklet.js"));
    bootstrapAlert.mockClear();
  });

  const entries = () => [
    { link: document.getElementById("a"), src: "x.js", call: "x.one();" },
    { link: document.getElementById("b"), src: "x.js", call: "x.two();" },
  ];

  it("keeps links inert until loaded, fetches a shared bundle once, then sets each call", async () => {
    let resolve;
    fetch.mockReturnValue(new Promise((r) => (resolve = r)));
    const done = installBookmarklets(entries(), { ready: "Ready!" });

    const a = document.getElementById("a");
    expect(a.classList.contains("disabled")).toBe(true);
    expect(a.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById("bookmarklet-status-text").textContent).toBe("Loading bookmarklet…");

    resolve({ ok: true, text: () => Promise.resolve("var x={}\n") });
    expect(await done).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("x.js", { cache: "no-store" });
    expect(decodeURIComponent(a.getAttribute("href"))).toBe("javascript:var x={}\n;x.one();");
    expect(decodeURIComponent(document.getElementById("b").getAttribute("href"))).toContain(";x.two();");
    expect(a.classList.contains("disabled")).toBe(false);
    expect(a.hasAttribute("aria-disabled")).toBe(false);
    expect(document.getElementById("bookmarklet-status-text").textContent).toBe("Ready!");
    expect(document.getElementById("bookmarklet-spinner").classList.contains("d-none")).toBe(true);
  });

  it("leaves links disabled and reports the error when the bundle fails to load", async () => {
    fetch.mockResolvedValue({ ok: false, status: 404 });
    expect(await installBookmarklets(entries())).toBe(false);
    expect(document.getElementById("a").classList.contains("disabled")).toBe(true);
    expect(document.getElementById("a").hasAttribute("href")).toBe(false);
    expect(document.getElementById("bookmarklet-error").textContent).toBe("Unable to load bookmarklet (404)");
    expect(bootstrapAlert).toHaveBeenCalledWith({ title: "Load error", body: "Unable to load bookmarklet (404)", color: "danger" });
  });
});
