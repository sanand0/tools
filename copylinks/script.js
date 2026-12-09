// @ts-check
import { bootstrapAlert } from "https://cdn.jsdelivr.net/npm/bootstrap-alert@1";
import { installBookmarklets } from "../common/bookmarklet.js";

/** data-bookmarklet value → entry call. Both share one bundle. */
const calls = {
  links: "copylinks.scrape();",
  "text-fragment": "copylinks.copyTextFragment();",
};

/** config.json may point at a different bundle (e.g. a dev build); fall back to copylinks.js */
const scriptPath = async () => {
  try {
    const response = await fetch("config.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Unable to load config (${response.status})`);
    return (await response.json())?.scriptPath ?? "copylinks.js";
  } catch (error) {
    bootstrapAlert({ title: "Config warning", body: error instanceof Error ? error.message : String(error), color: "warning" });
    return "copylinks.js";
  }
};

const src = await scriptPath();
installBookmarklets(
  [.../** @type {NodeListOf<HTMLAnchorElement>} */ (document.querySelectorAll("[data-bookmarklet]"))]
    .map((link) => ({ link, src, call: calls[link.dataset.bookmarklet ?? ""] }))
    .filter((entry) => entry.call),
  { ready: "Drag a button to your bookmarks bar, then click it on any page." },
);
