# Record

Record audio, camera, or screen and save it locally.

## Modes

- **Audio**: microphone only, WebM/Opus.
- **Camera**: webcam, in a native format you pick, scaled down to the size you pick.
- **Screen**: press Record, then pick a screen, window, or tab in the browser's sharing dialog. Tab/system audio is mixed in with the mic when shared. Clicking the browser's "Stop sharing" saves the take.

Screen mode gives a 3-second countdown so you can switch windows; camera starts at once, since the preview is already live.

## Size and quality

- **File size** next to the Record key estimates MB per minute for the current settings, in every mode. Real files are often smaller, since little motion needs fewer bits.
- **Video format** (camera): the camera's native modes, e.g. 640×360 · 16:9 or 640×480 · 4:3. These are found once per camera by asking for common sizes with browser scaling turned off, and remembered; **Detect formats again** refreshes the list. If another tab or app already has the camera in some mode, that's the only one available, and it's marked "in use elsewhere".
- **Size**: camera ¼ to full size of the native format (default ½); screen 360p to 1080p (default 720p). The shape is always kept, so nothing is cropped.
- **Frame rate**: camera 5–30 fps (default 15); screen 2–15 fps (default 5, which keeps text legible in small files).
- **Quality**: Low, Medium, High (½×, 1×, 2× the bitrate). Medium keeps the original bits per pixel: 48 kbps for 426×240 at 15 fps (camera), 96 kbps for 1280×720 at 5 fps (screen).
- **The preview shows the result.** The camera and screen views show the video at the chosen size and frame rate, encoded at the chosen quality and decoded again, so blur and blockiness look as they will in the file. (Chrome hands MediaRecorder full-size frames even from a "scaled" track, so the tool resizes each frame itself; the same resized frames are previewed and recorded.)
- **Mic mode**, from what the mic supports: **Voice · mono** (echo cancellation and noise suppression, 12 kbps), **Raw · mono** (no processing, 24 kbps) and **Raw · stereo** (48 kbps). Mics capture at a single native rate (usually 48 kHz, which Opus uses anyway), so processing and channels are the real choices. Raw mono is mixed down if the mic only delivers stereo without processing.

Video uses AV1 when MediaRecorder supports it (Chrome/Edge 113+), falling back to VP9, then VP8. Audio is Opus.

## Camera

- Camera mode shows a live, mirrored preview as soon as you select it, so you can frame the shot before recording. The recording isn't mirrored.
- The recorder sits top-centre, just under a laptop's webcam, so you look close to the lens while watching yourself. The library is below.
- The camera and mic stay on while this tab is visible, even when another window is in front. Hiding the tab (switching tabs or minimising) releases them for other apps; showing it again turns them back on.
- If another app is using the camera, it says so and retries every 2 seconds until the camera is free. A **Try again** button retries immediately.
- If the remembered camera is unplugged, it falls back to the default camera.

## Recording

- One key does Record and Stop. Idle it's a plain key with a red dot; while recording it turns red with a stop square, and Pause/Resume appears beside it.
- While recording, the display's bezel glows red (amber when paused) and the tab title shows the timer.
- Shows a rolling five-second microphone level history with a fixed dBFS scale, so quiet and loud speech remain visually comparable. It runs even when idle or paused so you can check your level, but then it's dimmed and labelled "Not recording" or "Paused".
- In camera and screen modes the meter sits beside the timer, below the picture, so it's clearly not part of the video.
- Marks recent speech levels as Quiet, Soft, Good, Hot, or Clipping; the target band is −18 to −6 dBFS.
- Warns if the mic has been silent for 3 seconds (muted or wrong device).
- Shows the growing file size, and puts the timer in the tab title so a background recording isn't forgotten.
- Supports pause/resume. To throw a take away, stop it and delete it from the library (deleting asks first).
- Keyboard shortcuts: <kbd>R</kbd> record, <kbd>Space</kbd> pause/resume, <kbd>S</kbd> stop and save, <kbd>Esc</kbd> cancel the screen countdown.
- Lets you pick the microphone, mic mode, camera, format, size, frame rate and quality; the choices are remembered.
- The mode is kept in the URL (`#?mode=screen`), so each mode can be bookmarked.

## Saving

- Saves each recording as `YYYY-MM-DD-HH-MM-SS[-camera|-screen][-name].webm` in a folder selected with the File System Access API. Type an optional name before or during recording.
- Stores the directory handle in IndexedDB, so Chrome/Edge can reuse the same folder on later visits when permission persists.
- Lists the recordings in that folder, newest first and grouped by day, with playback, filename copy, rename, and delete.
- Recording never waits for the folder. You're asked for a folder (or to re-allow access to it) when you stop, since the browser only shows those prompts right after a click or key press.
- If the take can't be written (prompt dismissed or never shown, or stopped from the browser's "Stop sharing" bar), a box offers **Save to folder…** and **Download**, and leaving the page warns you.

Automatic gain control is always off, so the level meter reflects the recorded input level.
