import { describe, it, expect, beforeEach } from "vitest";
import { Browser } from "happy-dom";
import fs from "node:fs";
import { load } from "./common/testutils.js";

const { tools } = JSON.parse(fs.readFileSync(new URL("tools.json", import.meta.url), "utf8"));
const active = tools.filter((t) => !t.archived);
const browser = new Browser({
  console,
  settings: { fetch: { virtualServers: [{ url: "https://test/", directory: import.meta.dirname }] } },
});

describe("home page", () => {
  let window, document, search;

  const open = async (hash = "") => {
    ({ window, document } = await load(browser.newPage(), `https://test/index.html${hash}`));
    search = document.querySelector("#tool-search");
  };
  const titles = () => [...document.querySelectorAll("#tools-grid .tool-title")].map((el) => el.textContent);
  const type = (value) => {
    search.value = value;
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
  };

  beforeEach(() => open());

  it("lists every active tool in tools.json order", () => {
    expect(titles()).toEqual(active.map((t) => t.title));
    expect(document.querySelector("#tool-count").value).toBe(`${active.length} tools`);
    expect(document.querySelectorAll("h1")).toHaveLength(1);
  });

  it("filters by every word and stores the query in the hash", () => {
    type("hacker markdown");
    expect(titles().length).toBeGreaterThan(0);
    expect(titles().every((t) => /hacker news/i.test(t))).toBe(true);
    expect(window.location.hash).toBe("#?q=hacker+markdown");
    expect(document.querySelector("#tool-count").value).toBe(`${titles().length} of ${tools.length} tools`);
  });

  it("shows an empty state that does not inject HTML", () => {
    type("<img src=x>zzzz");
    expect(document.querySelector("#tools-grid img")).toBeNull();
    expect(document.querySelector("#tools-grid").textContent).toContain("No tools match");
  });

  it("sorts A-Z and restores sort + query from a bookmarked hash", async () => {
    document.querySelector("#sort-az").click();
    expect(titles()).toEqual(active.map((t) => t.title).sort((a, b) => a.localeCompare(b)));
    expect(window.location.hash).toBe("#?sort=az");

    await open("#?q=csv&sort=new");
    expect(search.value).toBe("csv");
    expect(document.querySelector("#sort-new").checked).toBe(true);
    expect(titles().every((t) => /csv/i.test(t + tools.find((x) => x.title === t).description))).toBe(true);
  });

  it("focuses search on / and clears it on Escape", () => {
    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "/", bubbles: true }));
    expect(document.activeElement).toBe(search);
    type("poll");
    search.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(search.value).toBe("");
    expect(titles()).toHaveLength(active.length);
  });

  it("hides archived tools unless a search matches them", () => {
    const archived = tools.find((t) => t.archived);
    expect(titles()).not.toContain(archived.title);
    type(archived.title);
    expect(titles()).toContain(archived.title);
    expect(document.querySelector("#tools-grid .badge").textContent).toBe("Archived");
  });
});
