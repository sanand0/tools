import { describe, it, expect, beforeEach, vi } from "vitest";
import { loadFrom } from "../common/testutils.js";

// Offline fixtures shaped like the live pages, so tests don't depend on the proxy or today's front page
const stories = Array.from({ length: 12 }, (_, i) => i + 1);
const hnHtml = `<table>${stories.map((i) => `<tr><td><span class="titleline"><a href="https://example.com/${i}">Story ${i}</a></span></td></tr>`).join("")}
  <tr><td><span class="titleline"><a href="item?id=99">Ask HN: Skip me</a></span></td></tr>
  <tr><td><span class="titleline"><a href="item?id=42">Self post</a></span></td></tr></table>`;
const topHtml = `<nav><a href="/today">Today</a><a href="/week">This Week</a></nav><main>${stories
  .map((i) => `<article><a href="https://example.org/${i}">Top ${i}</a> <a href="https://news.ycombinator.com/item?id=${i}">${i} comments</a></article>`)
  .join("")}</main>`;

describe("HN Links tests", async () => {
  let page, window, document, scrapeButton, linksTextArea, copyButton;

  beforeEach(async () => {
    ({ page, window, document } = await loadFrom(import.meta.dirname));
    scrapeButton = document.getElementById("scrapeButton");
    linksTextArea = document.getElementById("linksTextArea");
    copyButton = document.getElementById("copyButton");
    window.fetch = vi.fn(async (url) => new window.Response(url.includes("hntoplinks.com") ? topHtml : hnHtml));
  });

  it("should scrape Hacker News links correctly", { timeout: 10_000 }, async () => {
    // The textarea is initially empty
    expect(linksTextArea.value).toBe("");

    // Clicking on the scrape button should populate the textarea
    scrapeButton.click();
    await page.waitUntilComplete();

    expect(window.fetch).toHaveBeenCalledWith("https://llmfoundry.straive.com/-/proxy/https://news.ycombinator.com");
    // There should be 10+ lines, without Ask HN, and with self posts made absolute
    expect(linksTextArea.value.split("\n").length).toBeGreaterThan(10);
    expect(linksTextArea.value).not.toContain("Ask HN");
    expect(linksTextArea.value).toContain("(https://news.ycombinator.com/item?id=42)");
    // ... each is a Markdown link of the form [...](http...)
    expect(linksTextArea.value.split("\n").every((line) => line.match(/^\[.*\]\(http/))).toBe(true);
    // Copy button should be enabled
    expect(copyButton.disabled).toBe(false);

    // Copying should work
    copyButton.click();
    expect(await window.navigator.clipboard.readText()).toBe(linksTextArea.value);
  });

  it("should scrape HN Top Links correctly", { timeout: 10_000 }, async () => {
    // Change the source to HN Top Links and scrape again
    const sourceSelect = document.getElementById("sourceUrl");
    sourceSelect.value = "https://www.hntoplinks.com/week";
    scrapeButton.click();
    await page.waitUntilComplete();
    expect(linksTextArea.value.split("\n").length).toBeGreaterThan(10);
    expect(linksTextArea.value).not.toMatch(/comments|This Week/);
    expect(linksTextArea.value.split("\n").every((line) => line.match(/^\[.*\]\(http/))).toBe(true);
    expect(copyButton.disabled).toBe(false);

    copyButton.click();
    expect(await window.navigator.clipboard.readText()).toBe(linksTextArea.value);
  });
});
