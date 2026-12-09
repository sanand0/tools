// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

installBookmarklets(
  [
    {
      link: /** @type {HTMLAnchorElement} */ (document.getElementById("bookmarklet")),
      src: "discoursescraper.min.js",
      call: "discoursescraper.scrape();",
    },
  ],
  { ready: "Drag the button to your bookmarks bar, then click it on a Discourse topic." },
);
