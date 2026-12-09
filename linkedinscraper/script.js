// @ts-check
import { installBookmarklets } from "../common/bookmarklet.js";

const link = (id) => /** @type {HTMLAnchorElement} */ (document.getElementById(id));
installBookmarklets([
  { link: link("invite-bookmarklet"), src: "linkedinscraper.min.js", call: "linkedinscraper.scrapeInvites();" },
  { link: link("profile-bookmarklet"), src: "linkedinscraper.min.js", call: "linkedinscraper.scrapeProfile();" },
]);
