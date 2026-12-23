// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

installBookmarklets(
  [
    { link: document.querySelector('[data-bookmarklet="gmail-header"]'), src: "gmail.js", call: "gmail.copyHeader();" },
    {
      link: document.querySelector('[data-bookmarklet="gmeet-recording"]'),
      src: "gmeet-recording.js",
      call: "gmeetRecording.run();",
    },
  ],
  { ready: "Drag the buttons to your bookmarks bar." },
);
