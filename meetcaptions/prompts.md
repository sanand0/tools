# Prompts

<!--
cd ~/code/tools/meetcaptions
claude --model opus --effort medium
-->

In meetcaptions/ add a Google Meet Replay bookmarklet.
It should capture the video and audio and allow the user to open a new tab to rewind and play from an earlier point.
When the earlier video is playing, the current video is still visible on the main tab because it plays in a new resizable pop-up or tab, but the user can choose which audio to listen to.
Feel free to use my logged in Edge browser via CDP on localhost:9222. Use devtools skill, prefer background browsing.
You may create a new Meet and test it out.

---

If possible, add the bookmarklet to my Edge "Bookmarklets" folder in the bookmarks toolbar - which has a lot of other bookmarklets.
Clean up unnecessary files, config, code, etc. Commit (including prompts.md) and push.

<!-- claude --resume bfd444da-43e6-4b31-9398-590f1bfa1acc -->

## Teams captions - metadata parity, 21 Dec 2026

<!--
cd ~/code/scripts
agy --model gemini-4-neon --effort medium
-->

Update the Teams captions bookmarklet under meetcaptions/ to be on par with the features in the Google Meet captions bookmarklet.
Currently, the metadata seems a gap. For example compare the first few lines of:

- teams-captions-2026-12-21-05-01-55.md
- gmeet-zun-bxtt-ejr-2026-12-21-04-30-34.md

The gmeet has a lot more details - which can be captured on Teams as well, I'm sure.

My aim is that when I use ~/code/scripts/callprompt, e.g. `callprompt Ventura`, it should match teams-captions-2026-12-21-05-01-55.md and succeed (because the meeting title included the word "Ventura").
I would also like the captions enabling to be more robust and faster if possible.
Also persist the save folder location - it didn't persist from my last selection. (But maybe because that was on teams.cloud.microsoft and my current meeting was teams.microsoft.com?)
I have a teams.cloud.microsoft window open - feel free to test using that.
Replace the bookmarklet on my Edge browser - you may use it via CDP localhost:9222 - see devtools skill. Prefer background browsing.

---

Clean up unnecessary files, config, code, etc. Commit both repos (including prompts.md) and push.

<!-- agy --conversation=19e4e380-04f1-4a1f-8aa4-ba93e0197c7b -->

## Teams bookmarket, 20 Dec 2026

<!--
cd ~/code/tools
agy --model gemini-4-neon --effort medium
-->

Update the Teams captions bookmarklet under meetcaptions/ to be on par with the features in the Google Meet captions bookmarklet.
At the very least, I need:

- Automatically start captions when the meeting starts
- Same filename convention and save location
- Ability to move the dialog around
- Crash recovery, saving even if I close Teams without stopping the recording, etc.

See meetcaptions/prompts.md for the features I've specified before.
Feel free to investigate how the earlier Claude / Codex sessions implemented these via their session logs.

I have https://teams.cloud.microsoft/ open on my Edge browser on CDP localhost:9222 - use devtools skill - feel free to use that to test.

--- <!-- steering -->

I may not be around to speak things, so you can simulate speech and play on to Teams if you need to test.

---

Minor edits: In both the GMeet and Teams buttons, rename:

Start Recording -> Record.
Stop Recording -> Stop.

Clean up unnecessary files, config, code, etc. Commit (including prompts.md) and push.

<!-- agy --conversation=b58b0dde-8f3f-4a37-b0eb-11ef409ce782 -->

## Record bookmarklet, 04 Dec 2026

<!--
cd ~/code/tools/
claude --model opus --effort high
-->

Add a bookmarklet under `meetcaptions/` that lets me save the current video being played in a file.
I'll click this bookmarklet on Google Meet or Microsoft Teams or any similar video conferencing app.
It should let me pick a local folder and save the stream as a video I'm seeing (with audio) in that folder.
Use the latest / modern web features to simplify the implementation.
Feel free to test by creating a new meeting on meet.google.com or teams.cloud.microsoft. FYI, I've created two meetings with just me in them and they're on localhost:9222 (CDP) and you can use those to test.
The bookmarklet should add a move-able control on the screen that lets me start / pause / stop the recording. I should be able to pick the folder to save in. Think about what other controls will be important without crowding or complicating it, and design intuitively and unobtrusively.
Default the file name convention to `gmeet-yyyy-mm-dd-hh-mm-ss.ext` or `teams-yyyy-mm-dd-hh-mm-ss.ext`.
If the browser crashes, the video should still be playable as much as possible. Pick a suitable format. To the extent possible, compress the video without using much system resources. I'm OK with average quality.

--- <!-- steering -->

Make sure the mic and speaker are captured on separate tracks. Allow me the option of disabling the mic and speaker independently, e.g. to capture only the mic, or the speaker, or both or neither.

---

This records my ENTIRE tab. I want to record just the portion that's streamed inside the box that shows the video - and ideally by capturing the video stream coming in. Is that possible? How would we go about that?

---

OK, let's implement Option B. I've opened Meet and Teams links for you to test. There are 4 tabs, 2 Meet, 2 Teams, which I've joined from each other, so you can test out. Go ahead and implement.

--- <!-- steering -->

FYI: I muted Meet to avoid echo. Teams doesn't seem to be echoing.

--- <!-- steering -->

FYI: Muted Teams as well, since I'm watching a movie

---

The audio is choppy. It feels like there are little blips at the joints of the parts. Check the audio part out and see if that can be fixed.

<!-- claude --resume b4842e31-4c45-41b8-8b27-95dac16d3444 -->

## Enable captions first, 09 Nov 2026

<!--
cd ~/code/tools
codex --model gpt-6.1-sol --config model_reasoning_effort=medium
-->

Update meetcaptions/ so that I click on the bookmarklet, if captions are not are not already enabled, Then Enable them first.
Make this robust So that If there's a delay Or if the UI changes a bit later on, etc. it will Later on, etcetera, it will still work.
Secondly, sometimes I accidentally Disable the captions and re-enable them. Make sure that the recordings are not disrupted because of this.
I have Teams and Meet meetings open in my browser (CDP, localhost:9222) without captions enabled. You may use those to test. (You might need to simulate some speech into the microphone yourself.)
Use devtools skill, prefer background operations rather than disrupting focus.

---

I want to automatically re-enable captions Enable captions if I turn them Off. I might want to go off the record. Just show clearly that captions are disabled, and make sure it's prominent.

---

That warning is TOO prominent. Maybe just change the background color of the dialog "Google Meet Captions" or "Microsoft Teams Captions" - and not have it such a glaring red.

---

Let the background be a more prominent one. It's too subtle now. Make sure the colors still contrast.

<!-- codex resume 01a1beb3-89f6-7210-a5de-61103d33c308 -->

## Meet MP4 Backgrounds, 16 Oct 2026

<!-- https://chatgpt.com/c/6ad0d37c-9db8-83ec-abe9-d8b5180b0403 -->

Update ~/code/tools/meetcaptions/ to add another bookmarklet that lets me upload MP4 files as backgrounds in Google Meet.

## Captions filename and position, 29 Sep 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-6-luna --config model_reasoning_effort=high
-->

In meetcaptions/ make the following changes:

1. Allow dragging the captions box - to avoid it overlapping useful controls on screen
2. Change the filename used by Teams AND Google Meet to reflect the time. For example, `gmeet-ID-yyyy-mm-dd-hh-mm-ss.md` and `teams-ID-yyyy-mm-dd-hh-mm-ss.md`

Update failing tests first, implement, then test.

---

I'm not too fussed about the Teams ID (or even the Meet ID), in case you're not sure how to get it or if it fails.

<!-- codex resume 01a0eba9-5999-7781-93e6-81c974195511 --yolo -->

## Teams captions, 08 Jul 2026

<!--
cd ~/code/tools/
dev.sh -- codex --yolo --model gpt-5.5 --config model_reasoning_effort=medium
-->

Create a bookmarklet to capture Teams captions, similar to gmeetcaptions/.

Rename gmeetcaptions/ to meetcaptions/ and create multiple bookmarklets on meetcaptions/index.html (similar to aiscrapers/) - one for Google Meet, one for Teams (and we may add others later).

Run and test the Teams captions. I have CDP on localhost:9222 with a Teams meeting running with captions enabled. Check - WITHOUT DISTURBING IT (this is a live meeting) - if you can capture the captions and save them to a local file. If you can, then create a bookmarklet that does the same.

<!-- codex resume 019f4107-555c-71b3-ac52-ef0ab58d913d -->

## Google Meet Info

<!--

cd /home/sanand/code/tools
dev.sh
copilot --yolo --model claude-sonnet-4.6 --effort medium

-->

It is possible to poll the Google Meet captions and have the bookmarklet stream/save them to a local file?
What other information can we extract from the Google Meet page?
See gmeetcaptions/ for current code.
Use CDP as required - I have a Google Meet running now.

---

I get this error when I click the bookmarklet:

VM465:314 This document requires 'TrustedHTML' assignment. The action has been blocked.
showPanel @ VM465:314
(anonymous) @ VM465:345

---

The bookmarklet is working and it shows me a stop recording and a copy button.

When I click on the copy button, it copies the entire transcript along with the header information. That's fine.

But, when I click on start recording, it asks me for a file name and it has saved everything into a .md.crswap file - with the exception of the last line! I'm still speaking and it is not saving that. (This line is copied by the Copy button, though.) And when I continue speaking, it does not seem to capture that last bit.

I will be speaking intermittently on Google Meet - at least 1 word every 1 seconds - so you can test live as required.

---

When another person speaks, on every write, the entire conversation fragment gets appended. For example:

```markdown
## Anand S [0:28]

mic, so,

## Anand S [0:32]

mic, So that's a new person. Okay.

## Anand S [0:36]

mic, So that's a new person. Okay. Hey.

## Anand S [0:40]

mic, So that's a new person. Okay. Hey. oh,

## Anand S [0:42]

mic, So that's a new person. Okay. Hey. oh, but,
```

Make sure that we update, rather than append, the captions. Keep in mind that Gemini might make some corrections (e.g. "so" became "So"). I'll keep speaking so you can test live.

---

In case Google Meet changes class names, etc. is there a stabler way to identify DOM elements?

---

Document the functionality and how the bookmarklet works in gmeetcaptions/README.md.

<!-- copilot --resume=a508ef92-06c6-4d97-aa98-11435614b532 --yolo -->

## Google Meet Captions bookmarklet (Codex Yolo - GPT 5.4 high)

Create a bookmarklet in gmeetcaptions/ that, when clicked, copies the contents of the Google Meet captions to the clipboard as Markdown.

To understand what the DOM looks like in a Google Meet when captions are enabled, I've saved the full page with captions running at gmeetcaptions/full-page.html. I also extracted just the captions a little earlier into gmeetcaptions/captions.html. I did this by copying the outerHTML on Chrome DevTools. Use these as a reference.

See these tools to understand how we create bookmarklets and align with the style.

bootstrappicker/
copylinks/
discoursescraper/
aiscrapers/
hnmd/
page2md/
straivecodex/
whatsappscraper/
xscraper/

You don't have to read all of them - prefer the later ones, get a sense, prioritize best practices.
Note how they copy Markdown (e.g. aiscrapers/ or hnmd/ or page2md/ or discoursescraper/) to the clipboard.
Note how they re-use code across tools.

Write test cases first by creating ANONYMIZED test snippets, run them, and ensure they pass.

---

Change the button label from "Meet Captions" to "Google Meet Captions". Add this to the home page (README.md and tools.json). Commit.

<!-- codex resume 019d1dba-6373-7b01-af2b-bc882430b8cb -->
