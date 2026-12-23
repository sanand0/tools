// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

/** data-bookmarklet value → bundle and entry call. Captions share one bundle. */
const providers = {
  "google-meet": { src: "meetcaptions.js", call: "meetcaptions.googleMeet.scrape();" },
  teams: { src: "meetcaptions.js", call: "meetcaptions.teams.scrape();" },
  record: { src: "meetrecord.js" },
  replay: { src: "meetreplay.js" },
  "meet-mp4": { src: "meetbackground.js" },
};

installBookmarklets(
  [.../** @type {NodeListOf<HTMLAnchorElement>} */ (document.querySelectorAll("[data-bookmarklet]"))]
    .map((link) => ({ link, ...providers[link.dataset.bookmarklet ?? ""] }))
    .filter((entry) => entry.src),
  { ready: "Drag a button to your bookmarks bar, then click it inside the matching meeting." },
);
