import { describe, it, expect } from "vitest";
import { loadFrom, sleep } from "../common/testutils.js";

describe("whatsappview", async () => {
  it("autoloads a sample chat from the URL and renders threads", async () => {
    const { document } = await loadFrom(import.meta.dirname, "index.html?chat=sample");
    await sleep(100);

    const threads = document.getElementById("threadContainer");
    const copyBtn = document.getElementById("copyMarkdown");
    expect(threads.textContent).toContain("Asha");
    expect(threads.textContent).toContain("Ben");
    expect(copyBtn.disabled).toBe(false);
  });

  it("renders threads on paste without a parse button, and flags invalid JSON inline", async () => {
    const { window, document } = await loadFrom(import.meta.dirname);
    const json = document.getElementById("json");
    const threads = document.getElementById("threadContainer");
    const paste = (value) => {
      json.value = value;
      json.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
    };
    expect(document.querySelector("#form button[type=submit]")).toBeNull();

    paste("[{");
    expect(json.classList.contains("is-invalid")).toBe(true);
    expect(document.getElementById("jsonError").textContent).toContain("Not valid JSON");

    // A reply quoting a message outside the export becomes its own thread instead of crashing
    paste(
      JSON.stringify([
        { messageId: "A", author: "Asha", text: "Hello <img src=x>", time: "2026-01-02T10:00:00Z" },
        { messageId: "B", author: "Ben", text: "Re: old", time: "2026-01-02T10:05:00Z", quoteMessageId: "MISSING" },
      ]),
    );
    expect(json.classList.contains("is-invalid")).toBe(false);
    expect(threads.textContent).toContain("Hello");
    expect(threads.textContent).toContain("Re: old");
    // Message text is shown as text, never parsed as HTML
    expect(threads.querySelector("img")).toBeNull();
    expect(threads.textContent).toContain("<img src=x>");
    expect(document.getElementById("copyMarkdown").disabled).toBe(false);
  });
});
