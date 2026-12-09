# Prompts

## Modernize and standardize UI, 09 Dec 2026

<!--
cd ~/code/tools/
claude --model opus --effort high
-->

You are the owner and long-term maintainer of this codebase. Its design is up to you.
Read this entire project from a UI perspective. Find everything that’s broken, inconsistent, inefficient, or no longer needed.
I would like to have a reasonably consistent UI leveraging modern browser features with better usability.
Feel free to move stuff into shared libraries, files, etc.
Feel free to ignore what's used less (https://sanand0.goatcounter.com/?filter=%40tools%2F shows my latest usage and you can use GOATCOUNTER_API_KEY in .env).
Fix what you’re sure about and list the rest for me to review.

---

Of the changes you asked me to review:

- Archive daydream, googlefit, picbook, hackernewsmd, hnlinks, speakmd, llmboundingbox, voicebot, quotesarena, googletasks. The tools can stay but needn't pollute the home page.
- Reorder where there is compelling evidence to reorder, not marginal evidence.
- Create the common/theme.css
- Add the navbar + theme toggle to md2csv, whatsapp, radar - but keep in mind that radar already has a navbar and theme toggle, so whether / how to integrate.
- Create the shared common/bookmarklet/js.
- Pin marked, lit-html, asyncllm, leaflet versions consistently making sure they work.
- Update whatsappview/ to shw results on paste, without needing Parse messages
- Add labels to the 13 form fields
- Update AGENTS.md to skip npm run lint

If there's anything else you spot, fix what you're sure about and list the rest for me to review.

---

Add slide/ to tools.json. Add memory/ but archive it.
Use your discretion on happy-dom, DOMPurify, highlight.js, and the 10 failing tests.
Skip bootstrap-llm-provider issue.
Replace the broken example image on imagegen.

Commit these changes and push.

---

Include prompts.md (which I'm editing) in your commit.

<!-- claude --resume fc617f35-65ce-42db-9c2f-662557e118f9 -->

## Markdown + JSON scrapers, 09 Aug 2026

<!--
cd ~/code/tools
dev.sh -- codex --yolo --model gpt-5.6-sol --config model_reasoning_effort=medium
-->

Some bookmarklet tools, such as xscraper/, discoursescraper, whatsappscraper/ (possibly others) scrape pages as JSON.
Modify these to scrape as Markdown OR JSON by providing two buttons - one to copy as Markdown and one to copy as JSON.
Inspect and plan before executing.

---

Delete PLAN.md, commit the rest (including prompts.md)

<!-- codex resume 019fe5c2-97e0-7ab0-92e0-19bfa78f063a --yolo -->

## Documentation, 21 Apr 2026

<!--
cd ~/code/tools
dev.sh
codex --yolo --model gpt-5.4 --config model_reasoning_effort=medium
-->

Go through each tool subdirectory's README.md, i.e. */README.md and ensure that it has this structure:

```
# Tool Name

One-line tool description.

... (anything else - optional)
```

i.e. line 1 is the tool name as a H1 header and line 3 is the one-line tool description.

Several tools already have this. Ensure that every tool (as per tools.json) has this.

---

Update AGENTS.md to ensure tools.json and README.md are in sync and new tools follow the same format.

<!-- codex resume 019daf83-23ba-77c3-8015-3a6f6c8654a0 --yolo -->
