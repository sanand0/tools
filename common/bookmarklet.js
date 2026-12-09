// @ts-check
// Shared installer for bookmarklet landing pages: fetch the bundle, point the drag-me links at it, show status.
import { bootstrapAlert } from "https://cdn.jsdelivr.net/npm/bootstrap-alert@1";

/**
 * javascript: URL that runs code, then call (e.g. "xscraper.scrape();").
 * @param {string} code
 * @param {string} [call]
 */
const bookmarkletHref = (code, call = "") => `javascript:${encodeURIComponent(call ? `${code};${call}` : code)}`;

/**
 * Point bookmarklet links at their code and keep the page's status UI in sync.
 *
 * Links stay inert (.disabled, aria-disabled) until their code loads: before that their href is empty
 * and an early click would just reload the page. Entries sharing a src fetch it once, uncached so edits show up.
 *
 * Optional status elements, by ID: #bookmarklet-status-text (or #bookmarklet-status), #bookmarklet-spinner,
 * #bookmarklet-error. Failures also raise a bootstrap-alert.
 *
 * @param {{ link: HTMLAnchorElement | null, src: string, call?: string }[]} entries
 * @param {{ ready?: string }} [options] ready: status text once every link works.
 * @returns {Promise<boolean>} true if every link is ready
 */
const installBookmarklets = async (entries, { ready = "Drag the button to your bookmarks bar." } = {}) => {
  const status = document.getElementById("bookmarklet-status-text") ?? document.getElementById("bookmarklet-status");
  const spinner = document.getElementById("bookmarklet-spinner");
  const errorText = document.getElementById("bookmarklet-error");
  const setStatus = (/** @type {string} */ text) => status && (status.textContent = text);
  const links = entries.filter((entry) => entry.link);

  for (const { link } of links) {
    link?.classList.add("disabled");
    link?.setAttribute("aria-disabled", "true");
  }
  spinner?.classList.remove("d-none");
  setStatus("Loading bookmarklet…");
  if (errorText) errorText.textContent = "";

  /** @type {Map<string, Promise<string>>} */
  const sources = new Map();
  const load = (/** @type {string} */ src) => {
    if (!sources.has(src))
      sources.set(
        src,
        fetch(src, { cache: "no-store" }).then((response) => {
          if (!response.ok) throw new Error(`Unable to load bookmarklet (${response.status})`);
          return response.text();
        }),
      );
    return /** @type {Promise<string>} */ (sources.get(src));
  };

  try {
    await Promise.all(
      links.map(async ({ link, src, call }) => {
        if (!link) return;
        link.href = bookmarkletHref(await load(src), call);
        link.classList.remove("disabled");
        link.removeAttribute("aria-disabled");
      }),
    );
    setStatus(ready);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus("Unable to load bookmarklet.");
    if (errorText) errorText.textContent = message;
    bootstrapAlert({ title: "Load error", body: message, color: "danger" });
    return false;
  } finally {
    spinner?.classList.add("d-none");
  }
};

// One export list at the end: happy-dom 17 (used by tests) can't parse "export async function", and its
// rewrite of "export const" breaks calls between exports in the same module
export { bookmarkletHref, installBookmarklets };
