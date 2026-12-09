// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

installBookmarklets(
  [
    {
      link: /** @type {HTMLAnchorElement} */ (document.getElementById("bookmarklet")),
      src: "bookmarklet.min.js",
      call: "hnMd.copyThread();",
    },
  ],
  { ready: "Drag the button to your bookmarks bar, then click it on a Hacker News thread." },
);
