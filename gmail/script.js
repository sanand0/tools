// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

installBookmarklets(
  [{ link: document.querySelector('[data-bookmarklet="gmail-header"]'), src: "gmail.js", call: "gmail.copyHeader();" }],
  { ready: "Drag the button to your bookmarks bar, then click it in an open email." },
);
