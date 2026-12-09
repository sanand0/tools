// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

const previewButton = document.getElementById("launch-preview");

installBookmarklets(
  [
    {
      link: /** @type {HTMLAnchorElement} */ (document.getElementById("bookmarklet")),
      src: "scroller.min.js",
      call: "scroller.mount();",
    },
  ],
  { ready: "Drag the button to your bookmarks bar, then click it on any page you want to autoscroll." },
);

previewButton?.addEventListener("click", () => {
  window.scroller?.mount();
});

