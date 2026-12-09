// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

export const loadBookmarklet = () =>
  installBookmarklets(
    [
      {
        link: /** @type {HTMLAnchorElement} */ (document.getElementById("bookmarklet")),
        src: "bookmarklet.js",
        call: "mdview.showPopup();",
      },
    ],
    { ready: "Drag the button to your bookmarks bar, then click it on a page with Markdown text." },
  );

if (!globalThis.__mdviewDisableAutoload) loadBookmarklet();
