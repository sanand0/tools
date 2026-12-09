// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

// bookmarklet.js toggles itself on load, so there is no entry call
installBookmarklets([{ link: /** @type {HTMLAnchorElement} */ (document.getElementById("bookmarklet")), src: "bookmarklet.js" }], {
  ready: "Ready. Drag the button to your bookmarks bar.",
});
