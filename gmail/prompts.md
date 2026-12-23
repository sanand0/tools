# Prompts

## GMeet Settings, 23 Dec 2026

<!--
cd ~/code/tools/
claude --model opus --effort medium
-->

Add a bookmarklet to gmail/ called "GMeet Recording" that will add recordings to my calendar invite.

This bookmarklet runs on Google Calendar. I may run it when adding an invite, editing an invite, viewing an invite, or any situation where the context is a single meeting invite - typically that I have created or can edit.
The bookmarklet should:

- add a Google Meet recording if required
- enable "Use Gemini to take meeting notes
- edit the Google Meet settings for
  - Host management to
    - enable host management
    - change meeting access type to "Open" so anyone can dial in
  - Meeting records to
    - select English as the language
    - enable Take notes with Gemini
    - Transcribe the meeting
    - Record the meeting
    - Include captions
    - Set "Take notes for me sharing default settings" to "All invited guests"
  - Save the Google Meet settings
- save the invite
- accept the "Send to external recipients" or any other such warning

Feel free to use my Edge browser on CDP localhost:9222 - devtools skill, background browsing - to test.
You may send invites from my s.anand@straive.com calendar to root.node@gmail.com to test. Clean these up later.

--- <!-- steering -->

There's a dialog "Leave site?" on my browser. Are you able to see and control that? Do you need me for anything?

---

For recurring meetings, assume "All events" always. Update accordingly.
Clean up unnecessary files, config, code, etc. Commit (including gmail/prompts.md) and push.

<!-- claude --resume 4ebfd7b0-f0e7-4adc-9771-914bee87af20 -->

## GMail Bookmarklets, 24 Jul 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-5.6-sol --config model_reasoning_effort=medium
-->

Under gmail/ create a bookmarklet page similar to aiscrapers/ linkedinscraper/ etc. that holds multiple bookmarklets for GMail, Google Calendar, etc.

Create the following bookmarklet to start with:

"GMail header": This copies the From: and Subject: lines from the currently open email. The subject can be extracted from document.title. The email should be extracted from the latest relevant role="listitem" aria-expanded="true". Sample formatting:

```markdown
From: John Doe <john.doe@example.com>
Subject: Meeting Notes for Project X
```

Write failing tests first.
CDP on localhost:9222 has GMail open in a tab - you may test using that.
Keep the code robust (e.g. prefer aria-tags, meaningful attribute names that likely won't change, etc.)
Keep the code simple. Frankly, this is not a complex task.

---

A few tweaks:

- Show the Subject: first and THEN From:
- Copy ALL From: lines where aria-expanded="true"
- Show a small notification after copying that disappears after 5 seconds. Similar to other bookmarklets.

---

I don't see the notification. Can you test it on CDP on localhost:9222 and see if you can visually confirm it?

---

Make the minimal modification to create a working notification and test it.

<!-- codex resume 019f932a-b44b-76f2-b7b7-0aede33625fc --yolo -->
