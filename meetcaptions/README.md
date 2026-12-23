# Meeting Captions

Bookmarklets to record Google Meet or Teams captions as Markdown or the meeting video as MP4, rewind a live Google Meet, and upload MP4 video backgrounds to Google Meet.

## Usage

1. Visit the tool page and drag the matching captions button to your bookmarks bar.
2. Join a Google Meet or Microsoft Teams meeting.
3. Click the bookmarklet - a floating, draggable control panel appears (position is remembered per site) and captions are enabled automatically.
4. **Copy** copies a snapshot of the currently visible captions to the clipboard as Markdown.
5. **Record** saves captions into a chosen local folder (remembered per site, reusing the **Record Meeting** folder if already set; click **Folder…** to change it) as `gmeet-…md` or `teams-…md`.
6. **Stop** flushes any remaining text and appends the stop time and duration.

Crash recovery and closing without stopping:

- The `.md` file is committed to disk continuously as turns settle (and at least every 10 seconds during ongoing speech), not only on Stop.
- Closing or reloading the tab while recording asks for confirmation. If you leave anyway or the browser crashes, the latest captions are saved synchronously to `localStorage` and flushed to disk; next time you open the bookmarklet on that site, a **Recover** banner lets you save or copy the unsaved transcript.

The bookmarklet retries delayed controls and menus until captions are first enabled. After that, turning captions off is respected as an intentional pause: the captions dialog changes to a strong amber background with contrasting cream text and says **Captions disabled — not capturing speech**. Re-enable captions manually to resume capture in the same recording. If the meeting UI is unrecognized, the panel asks you to enable captions manually and keeps retrying. Control labels currently support English meeting UIs.

Turning captions off and back on keeps the same recording, file and start time. Pending text is preserved and capture resumes when the captions return, even if the app replaces the entire captions region. Speech while captions are off cannot be recovered.

After an update, replace your saved captions bookmarklets from the tool page to get the new code.

## MP4 backgrounds

1. Drag the **Meet MP4 Background** button from the tool page to your bookmarks bar.
2. Join or preview a Google Meet meeting. Open **Backgrounds and effects → Backgrounds** (so the personal-background uploader is available).
3. Click the bookmarklet. It adds `video/mp4` to Meet's existing background file picker and opens the file chooser.
4. Select an MP4 file. Processing may take a few seconds; once uploaded, it appears among your personal backgrounds.

This uses an **unofficial** Meet file-picker workaround tested in October 2026. It changes the upload filter in the current page only; it does not convert the video or guarantee compatibility after future Meet updates. Run it again if Meet replaces the picker.

## Meeting video

1. Drag the **Record Meeting** button from the tool page to your bookmarks bar.
2. In a Google Meet, Teams or other meeting tab (Chrome or Edge on a desktop), click the bookmarklet. A small movable bar appears at the top. Drag it by its empty space or the dotted grip. It remembers its position on each site.
3. Click **Record**. The meeting's video boxes get blue outlines, each labelled with the person and the quality the meeting is sending (e.g. `Priya · 640×360`). Your own camera is dimmed and marked **You**. Click the box to record. Press **Esc** or click outside the boxes to cancel, or click **Whole tab** in the hint to record the entire tab. Pages with no meeting video go straight to the whole tab.
4. The first time, pick a folder (click the folder button to change it later).
5. While recording, a red frame on screen shows which box is recorded (the frame isn't in the video). The bar shows the elapsed time, the source and its current size, the file size and two level meters: meeting audio and your mic. **Pause** / **Resume** and **Stop** are beside them. Stop saves `gmeet-yyyy-mm-dd-hh-mm-ss.mp4`, or `teams-…`, `zoom-…`, `webex-…`, or the site's name for other apps.

Recording a box:

- **Picture**: the incoming video itself, not the screen. It has no buttons, labels, captions or overlays, and is uncropped: Meet crops video to fit its tiles, but the recording keeps the full frame. Windows on top of the meeting don't appear in it. (Meet or Teams may lower or pause incoming video while their tab is hidden; this is untested.)
- **It follows the box, not the person.** When the meeting puts someone else (or a screen share) in that box, the recording switches with it. A small grid tile may be reshuffled as people talk, so pick the main box to follow the active speaker.
- **Quality** is what the meeting sends for that box's size: a small tile may get 320×180, a large one 640×360 or more. Make the box bigger, pin or spotlight the person for sharper video.
- **Camera off**: while the box has no video, the recording shows a card with the person's name and "Camera off".
- **Sound**: Meet plays everyone's audio through the page, so it is recorded with no prompt. Teams keeps its sound out of the page, so Record asks you to share the tab with **Also share tab audio** on, just for the sound. Cancel that and the bar warns that you're recording without the meeting's sound.

Recording the whole tab:

- **Picture**: the tab as you see it. The bar itself is left out where Element Capture is available (Chrome/Edge 132+). You're asked to share **this tab**; keep **Also share tab audio** on. Clicking the browser's **Stop sharing** stops and saves the recording.

Both:

- **Size**: every recording is 1280×720 at up to 15 fps. Sources of other sizes, a resized window, or a change in the meeting's video quality are letterboxed, never breaking the file.
- **Your mic** is mixed in with the meeting audio (mono). It follows the meeting's mute button in Meet and Teams, so it records only what the meeting hears. The mic button turns amber while you're muted. Click it to leave your mic out entirely (remembered per site).
- **Format**: MP4 (H.264 video at 600 kbps, Opus audio at 48 kbps), about 4–5 MB a minute or ~300 MB an hour. H.264 uses the hardware encoder where one exists and is the cheapest software encoder otherwise. The file plays in browsers, VLC and most players. Apple's QuickTime may not play Opus. Chrome stamps audio packets with uneven lengths, which VLC clips into choppy sound, so the recorder restates each packet's true length as it writes.

If something goes wrong:

- The recording is written as it happens: 30-second parts in a `gmeet-….parts` folder, each a playable MP4. **Stop** joins them into one file and removes the folder.
- Closing or reloading the tab asks for confirmation. If you leave anyway, the current part is saved too. After a crash, at most the last ~30 seconds are lost.
- Next time you open the bookmarklet on that site, or choose that folder, it offers **Recover** to join the leftover parts. Until then, each part already plays on its own.
- If the meeting's sound or your mic isn't available, the bar says so and that meter is striped.

The folder is remembered per site. If Chrome offers **Allow on every visit**, later recordings start without asking again.

## Replay

Rewind a Google Meet while it's still going on. Desktop Chrome or Edge only.

1. Drag the **Google Meet Replay** button from the tool page to your bookmarks bar.
2. Click it when you join. There's no share prompt. A small movable bar shows how far back you can rewind. **It can only replay what happened after you clicked it.**
3. Click **Replay** to open a resizable pop-up window 30 seconds back, or the icon beside it to use a new tab. The meeting stays live in its own tab.
4. Drag the video's scrubber to any earlier point, use **−30s**, **−10s**, **+10s** (or the ← and → keys), or **Latest** to catch up. Play at up to 2× to catch up gradually; it returns to 1× when it does. The window shows the clock time you're watching and how far behind live it is.
5. Under **Hear**, choose **Replay** (mutes the meeting for you only), **Live meeting** (mutes the replay) or **Both**. Closing the replay gives the meeting its sound back.

What it keeps:

- **Picture**: the largest incoming video, without Meet's buttons or captions. Videos at least half its size are included in their on-screen arrangement, so a grid stays a grid, while a presentation or a spotlighted speaker fills the picture. 1280×720 at up to 15 fps.
- **Sound**: everyone else. Your own mic and camera aren't included.
- **Nothing is saved.** The replay is held by the browser, at up to ~8 MB a minute, and is gone when you close or reload the Meet tab or click **✕**. Use **Record Meeting** to keep a file.
- The newest second or two isn't available yet: video arrives in pieces about a second long.

## Output format

The recorded file is Markdown with a header followed by one section per speaker turn:

```markdown
# Meeting title

- **Meeting code**: abc-defg-hij
- **Started**: 2026-12-21T05:01:55.000Z
- **Participants**: Alice, Bob, Carol
- **Last observed**: 2026-12-21T05:06:00.000Z
- **Ended**: 2026-12-21T05:06:05.000Z

---

## Alice [0:12]

Good morning everyone.

## Bob [0:18]

Let's get started with the agenda.
```

Timestamps show minutes and seconds elapsed since recording started.

## How it works

Each bookmarklet injects JavaScript into the meeting page. No external requests are made after injection - everything runs locally in the browser. The MP4 bookmarklet changes the existing background input's `accept` attribute and clicks that input within the bookmarklet's user gesture.

Google Meet captions are read from the captions region with structural fallbacks for Meet's obfuscated class names. Microsoft Teams captions are read from `[data-tid="closed-caption-text"]` / `[data-tid="author"]` turn containers (with a fallback to `role="log"`).

Both providers observe the meeting document with a `MutationObserver` plus a 1-second polling interval to discover late or replaced caption regions. File writes are serialized and atomically committed via `FileSystemFileHandle.createWritable()` + `close()` whenever turns stabilize, leave the DOM, or every 10 seconds while speaking, while `localStorage` keeps an up-to-date recovery snapshot until a clean Stop.
