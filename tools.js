// @ts-check
/** @type {{icon: string, title: string, description: string, url: string, created?: string, archived?: boolean}[]} */
let tools = [];

const grid = /** @type {HTMLElement} */ (document.querySelector("#tools-grid"));
const search = /** @type {HTMLInputElement} */ (document.querySelector("#tool-search"));
const count = /** @type {HTMLOutputElement} */ (document.querySelector("#tool-count"));
const DAY = 24 * 60 * 60 * 1000;

const formatDate = (date) =>
  new Date(date).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });

const ageColor = (date) => {
  const days = (Date.now() - new Date(date).getTime()) / DAY;
  return days <= 7 ? "text-primary" : days <= 30 ? "text-success" : days <= 365 ? "text-warning" : "text-body-secondary";
};

const sorters = {
  default: () => 0,
  az: (a, b) => a.title.localeCompare(b.title),
  // Tools without a date sink to the bottom
  new: (a, b) => (b.created ? new Date(b.created).getTime() : 0) - (a.created ? new Date(a.created).getTime() : 0),
};

const toolCard = ({ icon, title, description, url, created, archived }) => {
  const external = url.startsWith("http");
  return /* html */ `
  <div class="col-md-6 col-lg-4 col-xl-3">
    <a href="${url}" class="tool-card card h-100 text-decoration-none text-body"${external ? ' rel="noopener"' : ""}>
      <div class="card-body d-flex flex-column">
        <h2 class="h6 card-title d-flex align-items-center gap-2 mb-2">
          <i class="bi ${icon} fs-4 text-primary"></i>
          <span class="tool-title">${title}</span>
          ${external ? '<i class="bi bi-box-arrow-up-right small text-body-secondary ms-auto" title="External tool"></i>' : ""}
          ${archived ? '<span class="badge text-bg-secondary ms-auto">Archived</span>' : ""}
        </h2>
        <p class="card-text small text-body-secondary flex-grow-1 mb-2">${description}</p>
        ${created ? `<small class="text-body-secondary"><i class="bi bi-circle-fill ${ageColor(created)} me-1" style="font-size: 0.5rem"></i><time datetime="${created}">${formatDate(created)}</time></small>` : ""}
      </div>
    </a>
  </div>`;
};

/** Read `#?q=...&sort=...` so filtered / sorted views are bookmarkable */
const readState = () => {
  const params = new URLSearchParams(location.hash.replace(/^#\??/, ""));
  return { q: params.get("q") ?? "", sort: params.get("sort") in sorters ? params.get("sort") : "default" };
};

const writeState = ({ q, sort }) => {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (sort !== "default") params.set("sort", sort);
  const hash = params.size ? `#?${params}` : "";
  history.replaceState(null, "", hash || location.pathname + location.search);
};

const matches = (tool, words) => {
  const haystack = `${tool.title} ${tool.description} ${tool.url}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
};

let visible = tools;

// Archived tools stay online but only show up when a search matches them
const render = ({ q, sort }) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  visible = tools.filter((tool) => (words.length || !tool.archived) && matches(tool, words)).sort(sorters[sort]);
  grid.replaceChildren();
  grid.insertAdjacentHTML(
    "beforeend",
    visible.length
      ? visible.map(toolCard).join("")
      : `<div class="col-12 text-center text-body-secondary py-5">No tools match “${q.replace(/[<&]/g, "")}”.</div>`,
  );
  const active = tools.filter((tool) => !tool.archived).length;
  count.value = words.length ? `${visible.length} of ${tools.length} tools` : `${active} tools`;
  count.title = `${tools.length - active} archived tools appear only in search results`;
};

const update = () => {
  const state = {
    q: search.value.trim(),
    sort: /** @type {HTMLInputElement} */ (document.querySelector("[name=sort]:checked")).value,
  };
  writeState(state);
  render(state);
};

const restore = () => {
  const state = readState();
  search.value = state.q;
  /** @type {HTMLInputElement} */ (document.querySelector(`[name=sort][value=${state.sort}]`)).checked = true;
  render(state);
};

search.addEventListener("input", update);
document.querySelectorAll("[name=sort]").forEach((radio) => radio.addEventListener("change", update));
window.addEventListener("hashchange", restore);

// Enter opens the first match; Escape clears the search
search.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && visible.length) location.href = visible[0].url;
  if (e.key === "Escape" && search.value) {
    search.value = "";
    update();
  }
});

// "/" focuses search from anywhere except text fields
document.addEventListener("keydown", (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || target.matches("input, textarea, select, [contenteditable]"))
    return;
  e.preventDefault();
  search.focus();
  search.select();
});

fetch("tools.json")
  .then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  })
  .then((data) => {
    tools = data.tools;
    restore();
  })
  .catch((error) => {
    grid.replaceChildren();
    grid.insertAdjacentHTML("beforeend", `<div class="col-12 alert alert-danger">Could not load tools.json: ${error.message}</div>`);
  });
