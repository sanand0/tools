# AI Conversation Scrapers

Bookmarklets for copying AI chats and prompts as Markdown, exporting ChatGPT sidebar links, copying local backup paths, expanding ChatGPT prompts, and auto-continuing ChatGPT chats.

ChatGPT and Claude prompt exports include timestamps when available. ChatGPT plugin mentions appear as @Plugin Name.

ChatGPT and Claude use the conversation's update time in Markdown frontmatter when the site provides it. They preserve native Markdown for supported messages matched by ID and fall back to the rendered transcript. ChatGPT keeps only a few turns on the page; the ChatGPT scraper fills the rest from its conversation API (marked `"source": "api"` in JSON), so there's no need to scroll. For Claude, scroll through older turns to include them. Archive-only metadata and assets can differ from the clipboard export.

## Bookmarklets

- **Gemini Scraper**, **Claude Scraper**, and **ChatGPT Scraper** export the current conversation.
- **ChatGPT Chats** collects the title and URL of every rendered chat in the ChatGPT sidebar. Leave its copy controls open while scrolling to retain chats as ChatGPT reveals them, then copy either a Markdown list or a JSON array of `{ "title", "url" }` objects.
- **Copy ChatGPT/Claude Backup Path** copies a shell-ready path for the open conversation. It uses the default `chatcli backup` and `claudecli backup` naming rules. Local files can affect the actual path when ChatGPT titles collide or Claude reuses a legacy filename.
- **Expand ChatGPT Show More** opens visible collapsed "Show more" controls in the ChatGPT conversation and opens new ones as you scroll. Run it again to stop, or reload the tab. Once opened, a control can be collapsed manually while ChatGPT keeps the same button mounted.
- **ChatGPT Auto-continue** keeps a ChatGPT chat going without typing "Continue". See [below](#chatgpt-auto-continue).
- **Copy prompts** shows the first copied prompt's timestamp in the header and each later prompt's timestamp on its preceding separator, in Singapore time when available.
- Copy controls stay open so you can choose another format; the chosen button shows **Copied** for three seconds. Close the toolbar with **×** when finished.

Drag a bookmarklet from the landing page to the bookmarks bar, open the matching AI site, and run it there.

## ChatGPT Auto-continue

For chats where the model plans, does one step per "Continue", and ends every reply with one line:

```text
End every reply with one line: STATUS: 🔵 NEXT - <next step> | STATUS: 🔵 WAIT <seconds>s - <what's running> | STATUS: 🟣 TOOLS - <what to read or run next> | STATUS: 🟢 DONE | STATUS: 🟡 NEED - <what you need from me> | STATUS: 🔴 BLOCKED - <what's missing>
```

Open the chat, click the bookmarklet, then click **Run** in its panel. It opens paused, so nothing is sent until you do. It waits for each reply to finish, reads the last STATUS line (the word, not the emoji, and only in the last few lines), and acts:

- **NEXT**: sends "Continue." with variations: "using all relevant skills" every 3rd turn, a short re-plan every 5th, verify key claims every 7th or before final drafting, "thoroughly" when replies shrink, "in my writing style" when the next step is a draft. If the same next step repeats 3 times it asks for a different route; a 4th time, it stops.
- **WAIT 30s**: waits that long (60s if no number; 5s to 600s), then sends "Continue. Check on what you were waiting for." Use it when a script runs in the background, instead of a NEXT that only polls. It stops after 10 WAITs in a row.
- **TOOLS**: ChatGPT needs to read or run something next. If its tools worked on that turn, it sends "Continue. Do the step now: use <app> to read or run what it needs, in one batch." (free on Instant). If they didn't, it @mentions the app (the one you last @mentioned, or the one ChatGPT last called) with "Continue. Read or run everything this step needs in as few calls as you can, then do the step." An @mention turn runs on a Thinking model and counts against your usage limits, so it does at most 6 per run.
- **No-reasoning replies**: ChatGPT sometimes answers on a path that never calls tools (the API shows `model_dil_v2` with no reasoning). After one such reply with work left, it sends the free tools prompt; after two in a row, the @mention.
- **DONE**: sends one audit prompt (check against the original request and corrections, fix gaps, give the complete deliverable). It stops at the second DONE, or at once if the reply reports something sent or submitted.
- **NEED**: stops. **BLOCKED**: asks once to try another route or skip; stops if blocked again.
- **No STATUS line**: asks for the format once; stops if it's still missing.

Every prompt it sends ends with "(End with the STATUS line.)". It stops before a next step that would send, post, submit, delete or pay. It never clicks tool approvals or types approvals. It stops after 30 automated turns, and on errors, rate-limit messages, pending approvals, or a switch to another chat.

Stopping means waiting: it alerts you (tab-title prefix, beep, browser notification) and keeps watching. Send a message yourself and it resets its counters, including the turn limit, and resumes on the reply. It waits 3 seconds before sending and never types over text in the message box: it shows what's there, sends once the box is clear, and alerts you if the text sits unchanged for 30 seconds. The floating panel shows the last status, turns used and left, the last action and why, and has a **Pause** / **Run** button, **Export log**, and a × to stop. Drag its header to move it anywhere on the page. It opens paused: click **Run** to start. **Run** also works after a pause or a stop: it resets the counters and acts on the latest reply right away. It also shows the model:

- **Using**: what the composer is set to for the next message, e.g. `Instant · effort none` (the model button's label and its reasoning effort).
- **Last reply**: the model ChatGPT's API reports for the reply, e.g. `gpt-6-2 · Instant · effort none · thought 12s`. The reasoning level is the composer's setting when that message was sent (ChatGPT rarely stores it per reply). Replies sent before the bookmarklet started show only the API's model.

The exported log records the same for each reply. Click the bookmarklet again to turn it off.

Progress is kept in `sessionStorage` per chat, so after a reload, click it again to carry on. The decision logic is pure functions (`chatgptAutoContinue.decide()`, `parseStatus()`), separate from the page adapter that holds every ChatGPT selector.

## Rich ChatGPT responses

The ChatGPT scraper preserves cards, label/value metrics, tables, chart summaries,
checkbox states, math, code editors, citations, files, images, and action labels.
Generated-image-only replies retain their message IDs and image references; preview
buttons are unwrapped in the extraction clone without being activated. Image URLs
may expire; this does not download or archive the image binaries.
Markdown is the readable transcript. JSON keeps `{ id, role, content, timestamp? }`
and adds ordered `parts` for rich messages.

Each ChatGPT reply also gets `model` (e.g. `gpt-6-thinking`), `thinkingSeconds` (the
"Worked for…" time) and, only when ChatGPT stores one, `thinkingEffort`. Markdown shows
them on a line under the timestamp: `_Model: gpt-6-thinking · Thought for 1m 5s_`.
They come from ChatGPT's conversation API, read with your session's token on chatgpt.com.
ChatGPT rarely stores the reasoning level per reply, so most replies have no `thinkingEffort`. Nested `children` retain card/grid
boundaries; `content` remains the full Markdown message for existing consumers.

Parts have a `type` and semantic fields: metrics have `label`/`value`, tables have
`rows`, charts have accessible `summary` lines and optional `caption`, code has
`language`/`code`, math has `latex`/`display`, and checkboxes have `label`/`checked`.
Links, citations, files, and actions retain their labels. An open citation preview
also contributes source-card titles in `sources`, even when URLs are unavailable.
File parts include a `name` when the label exposes a filename; citation chips
retain `additionalSources`.
Unknown components retain their name and readable children in a `group` part.

For example, a rich message's `parts` can contain:

```json
[
  { "type": "metric", "label": "Option A cost", "value": "100" },
  { "type": "checkbox", "label": "Confirm budget", "checked": false },
  {
    "type": "file",
    "label": "Download options.csv",
    "name": "options.csv",
    "unresolved": true
  }
]
```

Agent activity summaries marked as tertiary Markdown are excluded as standalone
messages; they do not have independent conversation message identities.

Extraction is passive. It does not activate buttons, checkboxes, downloads,
reasoning panels, or widgets. A link without an exposed target gets
`unresolved: true`; images and embeds without accessible content are marked
unavailable. Opening a link preview yourself can expose its URL for the next
capture. Turns ChatGPT hasn't rendered come from the API as plain Markdown, without rich `parts`; editor code
is limited to rendered lines. Separate Canvas workspaces, closed previews, and
widget internals are not exported as if their content were available.

See [notes.md](notes.md) for the observed DOM catalog and research sources.
