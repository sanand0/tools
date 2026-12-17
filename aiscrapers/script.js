// @ts-check
import { bootstrapAlert } from "https://cdn.jsdelivr.net/npm/bootstrap-alert@1";
import { installBookmarklets } from "../common/bookmarklet.js";

const bookmarkletButtons = [.../** @type {NodeListOf<HTMLAnchorElement>} */ (document.querySelectorAll("[data-scraper]"))];

const scrapers = {
  gemini: {
    label: "Gemini",
    scriptPath: "geminiscraper.js",
    call: "geminiscraper.scrape();",
  },
  claude: {
    label: "Claude",
    scriptPath: "claudescraper.js",
    call: "claudescraper.scrape();",
  },
  chatgpt: {
    label: "ChatGPT",
    scriptPath: "chatgptscraper.js",
    call: "chatgptscraper.scrape();",
  },
  "chatgpt-sidebar": {
    label: "ChatGPT Chats",
    scriptPath: "chatgpt-sidebar-scraper.js",
    call: "chatgptSidebarScraper.scrape();",
  },
  "backup-path": {
    label: "Copy ChatGPT/Claude Backup Path",
    scriptPath: "backup-path.js",
    call: "",
  },
  "chatgpt-show-more": {
    label: "Expand ChatGPT Show More",
    scriptPath: "chatgpt-show-more.js",
    call: "",
  },
  "chatgpt-auto-continue": {
    label: "ChatGPT Auto-continue",
    scriptPath: "chatgpt-auto-continue.js",
    call: "chatgptAutoContinue.toggle();",
  },
};

/** config.json may override each scraper's bundle path (e.g. a dev build) */
const applyConfig = async () => {
  try {
    const response = await fetch("config.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Unable to load config (${response.status})`);
    const config = await response.json();
    Object.entries(config?.scrapers || {}).forEach(([key, value]) => {
      if (scrapers[key] && value?.scriptPath) scrapers[key].scriptPath = value.scriptPath;
    });
  } catch (error) {
    bootstrapAlert({ title: "Config warning", body: error instanceof Error ? error.message : String(error), color: "warning" });
  }
};

await applyConfig();
installBookmarklets(
  bookmarkletButtons
    .map((link) => ({ link, scraper: scrapers[link.dataset.scraper ?? ""] }))
    .filter(({ scraper }) => scraper)
    .map(({ link, scraper }) => ({ link, src: scraper.scriptPath, call: scraper.call })),
  { ready: "Drag a button to your bookmarks bar, then click it on the matching AI page." },
);
