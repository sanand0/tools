# Prompts

## Improve UI for Continue bookmarklet, 18 Dec 2026

<!--
cd ~/code/tools/
agy --mode=auto --model gemini-4-carbon --effort medium
-->

In aiscrapers/, update the ChatGPT auto-continue, dragging the header should move it anywhere on the page.

<!-- agy --conversation=42bf04aa-af6f-4f01-8a06-b63750542820 -->

## Improve continuations, 18 Dec 2026

<!-- https://claude.ai/duet?pane=tasks&task=u60e53ef503534a04a703ff54cc2dae5c -->

I'd like to improve the long-task skill at \~/code/skills/long-task/ - and associated bookmarklet at \~/code/tools/aiscrapers/chatgpt-auto-continue.js. You can see these on Remote Desktop Commander - graphene.

Sometimes, scripts can take time to execute. So rather than saying "Continue" every time, the skill at \~/code/skills/long-task/ could provide a `🔵 WAIT 30s` (or something machine parseable) to indicate that the bookmarklet should wait for 30s before continuing. Feel free to minimally modify the SKILL.md to reflect this.

Also, it feels like individual steps in the plan could be more ambitious. Right now, they run too quickly and it feels like we're not leveraging the thinking potential of an individual step. But I could be wrong. What evidence from recent conversations in \~/Documents/chatgpt/ do we have one way or the other?

- If it's true, should we use signals like previous response's time taken (maybe slow = more thinking? or just tool calls, which is also useful), whether thinking was used, the content of the response, and any other signals to decide whether the next continue should nudge for harder work / thinking next time? Or something else? How?
- If not, why might I be feeling that way?
- If we're not sure, what will help decide? Additional instrumentation of some kind? How do we capture this? Something else? What do we need to do?

Next, I can't help but wonder if the planning should be done more carefully, e.g. actually look at the data, environment, etc. a bit, test out the plan, revise, maybe spend two turns on this, etc. What evidence from recent conversations in \~/Documents/chatgpt/ do we have one way or the other? What should we do about this?

I shared my feelings but you needn't be influenced by these. Analyze thoroughly and decide objectively.

## Continue bookmarklet, 17 Dec 2026

<!--
cd ~/code/tools/
claude --model opus --effort high
-->

In aiscrapers/, implement the prompt starting at `## ChatGPT auto-continue bookmarklet` in `~/Documents/claude/ChatGPT auto continue bookmarklet.md`.

---

In the ChatGPT scraper bookmarklet, can we capture the model and reasoning level for each ChatGPT response?
Can we also show which model and reasoning level is being used (or was just used) in the card that appears in the auto-continue bookmarklet?

---

Modernize ~/code/scripts/chatcli and the ChatGPT scraper based on the latest page structure, ensuring all its functionality is captured.

---

auto-continue stopped with "Paused while you type. Clear the box or send your message." Debug https://chatgpt.com/c/6b23f291-07d4-83ec-b952-e9020697e730 on my browser.

---

I don't think I typed the "d", BTW. I'm fairly sure I didn't...

---

In any case, I should be able to resume at any point, i.e. clear the textbox and click a button that will act on the latest message.

---

I reloaded the bookmarklet. Now the same page says: `Waiting: the message box has "Use my long-task skill. Plan a picnic f…". Clear it or send it.`
But there's nothing in the text box! This was the previous user prompt.
Something seems to be happening here, check the DOM and keep things simple and robust and future DOM-change proof.

Also, there's no point having "Run now" as well as "Pause" at the same time, is there? It's almost like a toggle. Let's keep it short. 2 buttons: Run | Pause, Export. Stop can be a close icon.

---

When the bookmarklet loads, start in "Pause" mode, i.e. the "Run" button is visible. I need to click on it to activate it.

---

Clean up unnecessary files, config, code, etc. Squash and commit (including prompts.md) all changes as a single commit to main and push.

<!-- claude --resume d1562133-1042-4a69-b8d7-338cde535067 -->

## ChatGPT flicker, 08 Dec 2026

<!--
cd ~/code/anand-chrome-tools
codex --model gpt-6.2-sol --config model_reasoning_effort=medium
-->

On my Edge browser (CDP localhost:9222, use devtools skill and prefer background browsing rather than stealing focus), I have https://chatgpt.com/c/6b162ef5-4dd8-83ec-ac76-5af9aae0dd13 open.
ChatGPT flickers when I have relatively long user prompts that triggers the "Show more" dropdown which keeps toggling open and closed multiple times per second.
This is disturbing.
What's the cleanest fix for this? Is some kind of cache causing this problem that you can resolve?
Is there some patch we can apply that's permanent without messing about with the internals of code or will cause any future problems?
Or do we need to make a change in this extension?
Explore first, see why the problem exists, what are possible fixes, and recommend the best options, prioritized, with pros and cons.

---

On ~/code/tools/aiscrapers/ create a new bookmarklet that will fix this problem across all visible "Show more" buttons.
Perhaps even (in a lightweight way) monitor any "Show more" buttons buttons that appear when I scroll and handle them.
Test them out - https://chatgpt.com/c/6b162ef5-4dd8-83ec-ac76-5af9aae0dd13 might be a candidate - preferably without stealing focus.

<!-- codex resume 01a25488-40fd-76a1-a758-538e2e0737c6 -->

## Update blocks, 05 Dec 2026

<!--
cd ~/code/tools
codex --model gpt-6.2-sol --config model_reasoning_effort=medium
-->

We've updated `~/code/chatgpt-to-markdown/` and `~/code/scripts/{chatcli,claudecli}` in the last few weeks. See the changes, and make sure that `aiscrapers/{chatgptscraper,claudescraper}.js` would produce the same Markdown output to the extent possible - whether copying chats or prompts.

<!-- codex resume 01a24400-09fc-7e12-b049-272bccd8243d -->

## Copy ChatGPT/Claude Path, 01 Dec 2026

<!--
cd ~/code/tools
codex --model gpt-6.2-sol --config model_reasoning_effort=medium
-->

Create a new bookmarklet that resides under aiscripts/ titled "Copy ChatGPT/Claude Backup Path". This will copy the path where `~/code/scripts/{chatcli,claudecli}` will save the file on my system. For example, if I press this bookmarklet on `https://chatgpt.com/c/6b0e3e9f-7ed0-83ec-b72e-d904baf44f60` it should copy `~/Documents/chatgpt/'Read Aloud for ai chat viewer.md'` to the clipboard.

<!-- codex resume 01a230ca-05af-7642-9b58-764d32c0245a -->

## ChatGPT Plugins and timestamps, 18 Nov 2026

<!--
cd ~/code/tools
codex --model gpt-6.2-sol --config model_reasoning_effort=medium
-->

Modify aiscrapers/chatgptscraper.js to handle plugins. For example, the user promptsI get strings like:

[LocalMCP2](/plugins/plugin_asdk_app_6ab0b6c561508191882e58b23665db3e) in https://chatgpt.com/c/6af6c887-2770-83ec-943c-04b92c35bb34
[![Image](https://files.openai.com/content?id=file_00000000fb9881f99f77ad57947232ae&cdn=1&cp=pi&ma=31190400&ts=0&p=pi&cid=8&sig=b9da986568361f3300fc047ef19ef27b2e275443189ff9886f609f394642bbde&v=0)Remote Desktop Commander](/plugins/plugin_asdk_app_6a057d268ebc81919918d37eec718425) in https://chatgpt.com/c/6afd209d-920c-83ec-9abf-0bf0c902b2a5

For plugins, I prefer just @{plugin name}, e.g. @LocalMCP2 and @Remote Desktop Commander - that makes it easy to read as well as copy-paste in the future.

There may be other such plugin methods - see ~/Documents/chatgpt/conversation*.json. Handle these.

---

When adding the date to the first line, i.e. the comment, can you use the date when the first prompt was run, not the date when the script was run?

Also, alongside the `---` can you add a comment with the date and time of when the next prompt was run? For example:

```
<!-- TDS 2026-09 GA4 Suggest ROE Question: https://chatgpt.com/c/6af6c887-2770-83ec-943c-04b92c35bb34 (Fri 13 Nov 2026, 4:23 pm SGT) -->

Update ~/code/exam/ on @LocalMCP2 to add a question at the end of 2026-09-ga4 that says the following.

--- <!-- Wed 18 Nov 2026, 11:21 AM SGT -->
...
```

This is applicable to the Claude as well as ChatGPT scrapers.

<!-- codex resume 01a1ed13-3616-72c2-bed2-c075e8b5ed75 -->

## ChatGPT UI features, 08 Oct 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-6.1-sol --config model_reasoning_effort=medium
-->

Modify aiscrapers/chatgptscraper.js to handle the recent UI updates in ChatGPT.
See recent chats (you may use agent-browser, etc. prefering background work - see devtools skill)
https://chatgpt.com/c/6ac71c21-518c-83e8-8316-e0584d6c8a1b
https://chatgpt.com/c/6ac6f41a-dfdc-83ec-98dd-3fc03b73a839
https://chatgpt.com/c/6ac582b4-7d44-83ec-b04c-c53620d2cc90

These expose several UI elements. Carefully catalog all of these. Research online for other UI elements that might have been introduced. You may create a new chat that'll surface as many of these elements as you can. Avoid closing / editing tabs you didn't open.

Modify the scraper to handle the new elements. Think about how best to represent them in Markdown and JSON. The focus in on getting the information out sematically, i.e. a human and an agent reading the information should be able to make sense of it instantly. The formatting matters less.

---

Clean up and document as required, commit and push.

--- <!-- steering -->

Include prompts.md in the commit.

<!-- codex resume 01a11a40-4f03-7921-b369-5035c363fc51 --yolo -->

## Consistent toolbars, 05 Oct 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-6-luna --config model_reasoning_effort=high
-->

Modify aiscrapers/ so that when a button is clicked, there's a visible indication that the action was performed, e.g. change in color + "Copied" text. Revert these in 3 seconds.
Go through other directories that have scrapers, and wherever we copy in multiple formats like Markdown + JSON (e.g. whatsappscraper/) - make sure that the button bar persists until closed, add a close button, and add a visible indication that the action was performed.

<!-- codex resume 01a10b9f-c220-72e0-b19f-1feb305687bd --yolo -->

## Update ChatGPT scraper, 26 Sep 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-6-luna --config model_reasoning_effort=high
-->

aiscripers/chatgptscraper.js is no longer working. I think it's because ChatGPT has changed its DOM structure.
Check aiscripers/prompts.md and any other related context. Use agent-browser with CDP localhost:9222 to test on ChatGPT chats. Don't disturb existing windows.
Fix, update tests, verify. Document what happened in aiscrapers/notes.md for future reference.

---

The close icon might have a unicode error - check and fix.

<!-- codex resume 01a0dc20-530f-7bb3-b30a-addb02982c1c --yolo -->

## Update Claude scraper, 21 Sep 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-5.6-luna --config model_reasoning_effort=high
-->

aiscrapers/claudescraper.js isn't scraping properly on claude.ai. Fix it. Make sure it works with long Claude Chat / Cowork chats like:

https://claude.ai/cowork/cse_019nJiuf6RDW5Ho8WyG1uSZS
https://claude.ai/cowork/cse_01N2nykRnv9cceipJ9ori6i6
https://claude.ai/chat/6b66230c-0a0c-403b-a957-806e198a2709
https://claude.ai/chat/e269717c-42c4-4f2b-af80-e67520794430

--- <!-- steering -->

Take a look at how the ChatGPT scraper works. Let the USER do the scrolling and monitor the page - don't automate the scrolling.

--- <!-- steering -->

You may have noticed - it seems to be opening a number of other popups as well, which we don't want. Screenshots might help you see this.

---

Include buttons to copy as JSON or just the prompts - exactly like how the ChatGPT scraper does.

---

In both the ChatGPT and Claude scrapers, add a small close button that closes the dialog. Don't auto-close on clicking any button.

---

Make the close button red. Make all the other buttons blue. Reduce the font size a bit (and padding proportionally). Make the close button a bit more square in shape (maybe increase horizontal padding.)

<!-- codex resume 01a0c471-108b-70d1-9b42-5ed9bd502dbc --yolo -->

## Add ChatGPT Prompts scraper, 21 Sep 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-5.6-luna --config model_reasoning_effort=high
-->

Minimally modify aiscripers/chatgptscraper.js to include a new button that copies just the user prompts and skips the ChatGPT responses.
The prompts should be separated by `\n\n---\n\n` and there should be no headings.
Instead of the YAML frontmatter, begin with a `<!-- $title: $url ($date) -->\n\n` line, followed by the user prompts separated by `\n\n---\n\n`.
Write tests first, then implement, then run and verify.
Also verify live on chatgpt.com via CDP on localhost:9222, but don't disturb existing tabs. Open a new tab and test.

<!-- codex resume 01a0c465-1f90-7b13-bfbb-1fecfe6ae0e9 --yolo -->

## Add ChatGPT Chats scraper, 18 Sep 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-5.6-sol --config model_reasoning_effort=medium
-->

Add a new scraper in aiscrapers/chatgpt-sidebar-scraper.js that scrapes the ChatGPT sidebar for all the chats and their titles.

The scraper should be able to extract the title of each chat and the corresponding URL from the currently visible set of chats.
If the user scrolls and that reveals more chats, the scraper should be able to extract those as well.

The copy options should be similar to the other bookmarklets: Markdown - which copies a list of `- [Title](link)` lines, and JSON.

Run and test on CDP at localhost:9222 - don't disturb existing ChatGPT windows, feel free to open a new tab and test.
Add test cases. Run and verify.

Update the aiscrapers/ landing page, docs, and any other relevant files.

<!-- codex resume 01a0b37e-1aab-7e32-87d2-cc61765558d3 --yolo -->

## Update and simplify ChatGPT scraper, 27 Aug 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-5.6-sol --config model_reasoning_effort=medium
-->

Let's update the ChatGPT scraper at aiscrapers/chatgptscraper.js.
We want this to be the equivalent of clicking on the "Copy message" button below each user's message and then the "Copy response" below each ChatGPT response and stringing them together one after another under level one sections labeled `# User` and `# ChatGPT`, respectively.
It doesn't have to actually trigger the copy buttons. You can just extract the Markdown from the text - that's fine. Just keep in mind that we want to preserve the formatting. The current code does that OK for the ChatGPT responses (but there may be opportunities to improve) but certainly not for user messages - which are copied as a single line.
We do NOT need to capture the thinking traces by clicking on the sidebar, etc. That slows things down and makes it brittle.
We want to do this by capturing ALL of the messages and responses. Start with what's available in the DOM, but scrolling can reveal more in long conversations. So, like whatsappscraper/ show a button at the top right allowing the user to copy as Markdown or JSON and as the user scrolls, update the number of chat messages. They can copy whichever messages they way.

Test on these ChatGPT conversations (as well as any others) via CDP on localhost:9222 by loading them in new tabs (don't touch existing tabs):
https://chatgpt.com/c/6a8bf567-3b60-83e9-a820-2c2ef190cfe8 (6 messages)
https://chatgpt.com/c/6a8cfe2c-9108-83ee-be70-4572aae9e63e (10+ messages)
https://chatgpt.com/c/6a8e203d-8190-83ec-8607-520741448180 (10+ messages)

Feel free to do this as a complete rewrite if that's what makes it better.
Prefer robust selection strategies, e.g. aria-labels, semantic structure, text content, etc. rather than brittle classes or IDs that look non-semantic and could change.

---

It's worth preserving the frontmatter in the Markdown. Include the timestamps in both if you can retrieve those. Explore opportunities for efficiency an simplification.

<!-- codex resume 01a0403a-ba08-7cc0-9abf-05ac9d3c8c3d --yolo -->

## Capture writing blocks in ChatGPT scraper, 18 Jul 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-5.6-sol --config model_reasoning_effort=medium
-->

The ChatGPT scraper at aiscrapers/chatgptscraper.js does not capture writing blocks.
For example, https://chatgpt.com/c/6a5b09e7-71b0-83ee-8fc7-2198b0396bc2 which is on CDP in localhost:9222 has the text "Before answering, test the framing." and "When reframing, write `Reframed question: …` in one concise sentence..." - these are not captured in the output.
Fix this. (Don't change / close existing tabs in CDP on localhost:9222.)
Keep the edit minimal - or rather, if you find an opportunity to simplify and reduce the lines of code, great, go ahead, but avoid increasing complexity or code size much just for this feature. Ideally, this should happen because of logic that captures the intent better, not an additional fix.

<!-- codex resume 019f73bd-025f-7110-baf4-ef91bbdb50a7 --yolo -->

## Attachments in ChatGPT scraper, 20 Jun 2026

<!--
cd ~/code/tools/
dev.sh
codex --yolo --model gpt-5.5 --config model_reasoning_effort=medium
-->

The ChatGPT scraper at aiscrapers/chatgptscraper.js does not capture user attachments.
For example, browsing-history.tsv(1).xz is not captured in https://chatgpt.com/c/6a03c686-c0d0-83ec-96ed-43e03c2b01bb.
Fix this. (Don't change / close existing tabs in CDP on localhost:9222.)

<!-- codex resume 019ee30c-4e9a-74a2-a831-5f25518d6ebb --yolo -->

## Improve ChatGPT scraper, 14 Jun 2026

<!--
cd ~/code/tools/
dev.sh
codex --yolo --model gpt-5.5 --config model_reasoning_effort=medium
-->

The ChatGPT scraper at aiscrapers/chatgptscraper.js needs improvements. It's not picking up the thinking - ensure that it picks up all the thinking. For example, on https://chatgpt.com/c/6a2d30d7-a100-83ec-b29b-3f77a37c2a58 we need to extract all the thinking. This should include:

- "I’ll mine the uploaded AQI data..."
- "Inspected and analyzed AQI data ..."
  - The script that begins `import zipfile, os, json, textwrap, pandas as pd, numpy as np, re, glob, pathlib, math, statistics`... with proper Markdown formatting

Run the ChatGPT scraper on 5 ChatGPT chats and test - especially where there are multiple conversations. Make sure the thinking in all the chats is extracted properly.

Use a new tab on CDP (on localhost:9222) rather than disturbing existing tabs.

<!-- codex resume 019ec6f3-5e4d-7ee2-9705-aafdbbfbed3e --yolo -->

## Improve scrapers, 28 May 2026

<!--
cd ~/code/tools/
dev.sh
codex --yolo --model gpt-5.5 --config model_reasoning_effort=medium
-->

Modify the AI scrapers so that if the title can't be retrieved from the chat, default to the title from window.title

Run the ChatGPT scraper on the last 15 ChatGPT chats and test. On a few instances, I found "```Bashls -la ..." or some version of this, i.e. "Bash" not "bash", the actual command on the same line, not next line, etc. There may be other errors too. Take a close look. Catalog the errors you find and fix them.

If my intent is unclear, investigate, ask me questions most narrow the direction and define "done" clearly. Skip questioning if/when my needs are clear.

<!-- codex resume 019e6d83-104a-78c0-9191-8f9d665bf751 --yolo -->

## Add AI scrapers, 16 May 2026

<!--
cd ~/code/tools/
dev.sh
codex --yolo --model gpt-5.5 --config model_reasoning_effort=medium
-->

Rename the geminiscraper/ directory to aiscrapers/ and change references as required. We will be extending it to cover Claude and ChatGPT as well.

Modify aiscrapers/index.html to be a landing page for all scrapers.

Add a Claude scraper. I have several Claude conversations open via CDP on 9222. Use uvx rodney or agent-browser or playwright in Python to inspect the DOM and find a way to extract the entire conversation as Markdown, including hidden content that might be behind a "show more" as well as the thinking traces that may need multiple, potentially nested, clicks. Implement it in aiscrapers/claudescraper.js and add a button for it on the index.html page.

Add tests to cover the functionality. Validate against a diverse set of Claude pages.

---

How can we make sure that if class / ID names change, this still works? (Aria labels? Semantic structure? Text content?) Incorporate the most robust solution you can find.

Try out on a few more pages.

Then, proceed to open chatgpt.com and create a scraper for the same. Use the same process and principles.

---

On ChatGPT, for example in https://chatgpt.com/c/6a07f23f-0d68-83ec-a366-e71298c9b35b:

We need "Called tool" to read something like this `<details>` section below.

<details>
<summary>Called tool: api_tool - Call Tool</summary>

Request

```
{text: "The output of this plugin was redacted."}
```

Response

The output of this plugin was redacted.

</details>

Another example near the bottom is:

<details>
<summary>Called tool: Local MCP - Bash</summary>

Request

```
{commands: "set -euo pipefail printf 'Now: '... (include full details)}
```

Response

```
{result: "Now: Sat May 16 12:28:03 PM +08 2026 Activities files recent: ... (include full details)}
```

</details>

Also, in the Claude scraper, for example on https://claude.ai/chat/3a953e14-fff1-4f97-b6ff-1955de9bee40, the actual response to the first question, which begins with "The bottleneck shifts because AI ..." is missing. So is the response to the second question: "The deeper move is ...". Fix and test on more chats.

---

In the chat https://claude.ai/chat/1e9e4b7d-8ecb-4d16-9c3a-9d72a602d9cf expand the bash request and results. For example:

Request

```
{
  "query": "bash shell command"
}
```

Response

```
Loaded 2 tools:
  Local MCP (1):
  ...
```

... and similarly the request and response for the Bash commands and so on.

For ChatGPT requests, e.g. https://chatgpt.com/c/6a067ee6-fff0-83ec-ab04-20ebaf0c28ac click on the "Thought for 4m 15s" and similar links to get the thinking traces from the sidebar that it loads afterwards and incorporate them inside a `<details><summary>Thought for 4m 15s</summary>...` section. If there are multiple "Thought for..." sections expand them all - one by one - to extract the information.

Fix and test on a few more chats.

---

On https://claude.ai/chat/9e1f58cd-003a-4160-b753-60498fe0230c I get this output with wrong Markdown formatting:

> [What is llms.txt? How the New AI Standard Works (2026 Guide)
>
> www.bluehost.com](https://www.bluehost.com/blog/what-is-llms-txt/)[LLMS.txt 2026 Guide AI Agents & GEO Optimization

There may be other such errors in other chats. Take a look and fix as required.

<!-- codex resume 019e2fb3-4448-7961-89ca-c7fb18c03340 --yolo -->

## Revise working code

aiscrapers/geminiscraper.js can be pasted into the Gemini browser console to extract Gemini conversations as Markdown.

Modify it to include YAML frontmatter containing `title`, `date`, and `source` fields.

- title: extract from `$(".conversation-title-container .conversation-title").textContent.trim()`
- date: is the current date in ISO format, e.g. `2026-01-11T11:47:53+08:00` -- in local timezone.
- source: is the URL of the Gemini conversation.

Then, create an index.html that displays the script (scrollable, highlighted), allows users to copy to clipboard, and guides them to paste it into the Gemini browser console. Mention that we can't use bookmarklets due to Gemini's restrictions on external scripts.

Explain the purpose of the page and make it elegant and user-friendly, similar to other tools.

Update README.md and config.json accordingly.

Commit as you go.
