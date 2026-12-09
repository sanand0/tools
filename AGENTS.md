# Coding rules

- Show errors via bootstrap-alert (unicode/, picbook/, googlesuggest/, transcribe/)
- Show a spinner while fetching data
- Insert HTML using insertAdjacentHTML or replaceChildren (googlefit/, unicoder/, llmboundingbox/, picbook/)
- Embed a favicon via data URI (index.html, googlefit/, picbook/, whatsnear/)
- Load script.js as `<script type="module" src="script.js"></script>` (most tools)
- Use saveform to persist forms (githubsummary/, googlefit/, googletasks/, picbook/)
- Use bootstrap-llm-provider for API keys (imagegen/, speakmd/, podcast/, picbook/)
- Stream LLM calls with asyncllm (podcast/, speakmd/, githubsummary/, llmboundingbox/)
- Import utilities from common/ for CSV and errors (googletasks/, json2csv/, excelconvert/, joincsv/)
- Navbar: copy the shared pattern from `unicoder/index.html` (nav + `container flex-nowrap` + `navbar-brand text-truncate` linking to `../` + `.bootstrap-dark-theme`) so all tools match and long titles never wrap the theme toggle.
- Page title: one `<h1 class="fs-4 mb-2">` inside `<header>`. Give every form field a `<label>` or `aria-label`.
- Muted text: use `text-body-secondary`, not `text-secondary` (fixed grey that fails contrast in dark mode).
- Link `../common/theme.css` right after `bootstrap.min.css` on every Bootstrap tool page (dark-mode contrast fixes, text wrapping). Put fixes every tool needs there, not in each tool.
- Bookmarklet landing pages: use `installBookmarklets()` from `common/bookmarklet.js` (fetches the bundle, sets `javascript:` hrefs, drives `#bookmarklet-status-text` / `#bookmarklet-spinner` / `#bookmarklet-error`). Don't hand-roll `fetch` + `encodeURIComponent`.
- Pin CDN majors: `marked@18`, `lit-html@3`, `asyncllm@2`, `leaflet@1.9.4`, `bootstrap@5.3.6`. Never import an unversioned package (it silently jumps majors). Pages tested under happy-dom load marked via `marked@18/lib/marked.umd.js` (happy-dom 17 can't parse marked's ESM builds).
- happy-dom 17 (tests) can't parse `export async function` and mis-handles calls between `export const`s in one module: in `common/` modules, declare locals and use a single `export { ... }` list.
- Test with `npm test`. To test a single tool, run `npm test -- ${tool}`
- NEVER generate binary files (e.g. screenshots). Codex PRs do not allow binary files.
- Prefer `asyncllm` for all LLM calls: `import { asyncLLM } from "https://cdn.jsdelivr.net/npm/asyncllm@2"` then `for await (const { content, error } of asyncLLM(...)) {}` where `content` has the FULL (not incremental) content

Common layout: each tool has `index.html` linking Bootstrap 5, bootstrap-icons@1.13.1, a base64 favicon, a container with headers and forms, and a `<script type="module" src="script.js"></script>` that manipulates the DOM with Bootstrap classes.

## Tool metadata and docs

- `tools.json` is the source of truth for the tool registry. When adding, renaming, or changing a tool, update the matching `tools.json` entry in the same change.
- `tools.json` order is the home page order. `"archived": true` keeps a tool online but hides it from the home page unless a search matches it; archived entries go last. Keep the README tool list in the same order.
- Every local tool listed in `tools.json` must have a `README.md` at `${tool}/README.md`.
- Keep each tool `README.md` in sync with `tools.json`:
  line 1 must be `# ${title}`
  line 3 must be the one-line `${description}`
- New tools must follow the same README format:

  ```md
  # Tool Name

  One-line tool description.
  ```

## Writing tests

- Use [vitest](http://npmjs.com/package/vitest) and [happy-dom](https://www.npmjs.com/package/happy-dom) for front-end testing.
- Avoid `vitest.config.*`; default ESM import works, launch via `"test": "npx -y vitest run"` in `package.json`. Add `happy-dom` as a `devDependency`. Add `npm test` to `prepublishOnly`
- Treat tests as lightweight integration, not unit. Load the full HTML + scripts and verify real DOM mutations; ensures refactors don't silently break UI wiring.
- Share one `Browser` per test suite to cut startup time: `new Browser({console, settings})`. Log browser `console.*` output.
- Mount local HTML. `settings.fetch.virtualServers = [{url:"https://test/", directory: <root>}]`. Use `page.goto("https://test/...")` to load files without a dev-server.
- Create a fresh `page = browser.newPage()` for each test to isolate `window`, `document`, etc.
- `await page.waitUntilComplete()` after `page.goto()` ensures all inline & async scripts executed before assertions.
- Fake timers for deterministic testing.
  - Call `vi.useFakeTimers()` in `beforeAll`, `vi.useRealTimers()` in `afterAll`.
  - Re-bind `window.setTimeout = setTimeout` so app code sees the mocked clock.
  - Drive async paths with `vi.advanceTimersByTime(ms)` instead of `await sleep`.
- Stub external APIs with `vi.fn()` - e.g. `window.fetch = vi.fn(() => Promise.resolve({ok:true,...}))` avoids network and lets you assert payloads.
- Spy on side-effects - `vi.spyOn(console, "error")`, clipboard reads, etc.; always `mockRestore()` afterwards to prevent bleed-through.
- Build specialised browsers (`new Browser({device:{prefersColorScheme:"dark"}})`) to test colour-scheme logic.
- Drive UI through real DOM events. `element.click()` / `dispatchEvent(new window.Event("input",{bubbles:true}))` instead of directly calling handlers; matches user behaviour.
- Add timeouts per test case, e.g. `{ timeout: 10_000 }`, for long-running tests.
