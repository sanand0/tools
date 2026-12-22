# Record

Record audio, camera, screen, or screen and camera together, with live audio meters, and save it locally.

## Modes

- **Audio**: microphone only, WebM/Opus.
- **Camera**: webcam, in a native format you pick, scaled down to the size you pick.
- **Screen**: use **Choose what to share** to check the picture and audio first, or press Record to open the picker. Enable audio in the picker if you want it. The two meters below the preview show which inputs are on, muted, or off, and whether each has a signal. Screen recording can start with either input or with neither. Clicking the browser's **Stop sharing** ends the take and saves it if the folder is already writable.
- **Studio**: your screen and webcam in one video, in layouts you can change while recording. See [Studio](#studio).

Screen and Studio modes give a 3-second countdown so you can switch windows; camera starts at once, since the preview is already live.

## Studio

Studio is for videos you publish, so it defaults to 1080p at 30 fps (about 19 MB a minute) rather than the smallest file.

- **Layouts**, switchable while recording with <kbd>1</kbd>–<kbd>5</kbd>, the buttons under the record key, or the floating controls. Changes glide over a third of a second rather than jump.
  1. **Bubble**: your screen, with your face in a circle. Default bottom-left (like Loom).
  2. **Split**: screen and camera side by side; stacked, screen on top, in a vertical video.
  3. **Presenter**: your camera fills the video and your screen floats in a window (Tella's "TV presenter").
  4. **Screen** only.
  5. **Camera** only.
- **Move and resize** the bubble or the screen window by dragging it on the preview. Drag its corner dot, or scroll over it, to resize. It snaps to the edges and centre, and stays in its corner when you resize it or change the shape. Where you leave it is remembered.
- **Shape**: 16:9 for YouTube and Loom-style videos, 9:16 for Shorts and Reels, 1:1 for feeds.
- **Size**: 720, 1080 or 1440 on the short side; 15, 24 or 30 fps. The camera opens at its best mode up to 1080p.
- If the camera drops out, the take continues with the screen alone, and the camera rejoins when it's back. If you stop sharing, the take stops and saves, as in Screen mode.
- The preview is the recording itself, not a re-encoded copy: at these bitrates, compression isn't the worry.

### Controlling a take from anywhere

- **Two monitors**: share one, and keep this tab on the other. Drag the bubble and switch layouts on the preview while you talk.
- **One monitor**: anything on the shared screen is recorded, so control the take without it:
  - **Media keys**: the keyboard's play/pause key pauses and resumes; next and previous track step through layouts. They work from any app while recording, as do headset buttons and the system's media controls. (A silent clip plays during the take, since browsers only send media keys to a page playing media.)
  - **Share a window, not the screen**: then this tab and the floating controls stay out of the picture.
  - **Floating controls** (the button beside Record) stay on top of other windows, with Record, Pause, Stop and the layouts. Open them before you start, so you needn't come back to this tab. They're recorded if they're on the screen you share.

## Size and quality

- **File size** next to the Record key estimates MB per minute for the current settings, in every mode. Real files are often smaller, since little motion needs fewer bits.
- **Video format** (camera): the camera's native modes, e.g. 640×360 · 16:9 or 640×480 · 4:3. These are found once per camera by asking for common sizes with browser scaling turned off, and remembered; **Detect formats again** refreshes the list. If another tab or app already has the camera in some mode, that's the only one available, and it's marked "in use elsewhere".
- **Size**: camera ¼ to full size of the native format (default ½); screen 360p to 1080p (default 720p). The shape is always kept, so nothing is cropped.
- **Frame rate**: camera 5–30 fps (default 15); screen 2–15 fps (default 5, which keeps text legible in small files).
- **Quality**: Low, Medium, High (½×, 1×, 2× the bitrate). Medium keeps the original bits per pixel: 48 kbps for 426×240 at 15 fps (camera), 96 kbps for 1280×720 at 5 fps (screen).
- **The preview shows the effect of your settings.** The camera and screen views encode and decode video at the chosen size, frame rate, and bitrate so you can spot blurring or blockiness. The preview and recording use the same resized frames. Their separate encoders can allocate bits differently.
- **Mic mode**, from what the mic supports: **Voice · mono** (echo cancellation and noise suppression, 12 kbps), **Raw · mono** (no processing, 24 kbps) and **Raw · stereo** (48 kbps). Mics capture at a single native rate (usually 48 kHz, which Opus uses anyway), so processing and channels are the real choices. Raw mono is mixed down if the mic only delivers stereo without processing.

Video uses AV1 when MediaRecorder supports it (Chrome/Edge 113+), falling back to VP9, then VP8. Audio is Opus.

## Camera

- Camera mode shows a live, mirrored preview as soon as you select it, so you can frame the shot before recording. The recording isn't mirrored.
- The recorder sits top-centre, just under a laptop's webcam, so you look close to the lens while watching yourself. The library is below.
- The camera and mic stay on while this tab is visible, even when another window is in front. Hiding the tab (switching tabs or minimising) releases them for other apps; showing it again turns them back on.
- A camera or microphone that fails to start is retried every 2 seconds if it may be busy. **Try again** retries immediately. If the browser denies access or the prompt stalls, use the in-page camera or microphone permission control. On older browsers, allow access in the address-bar site settings and use **Try again**.
- If the remembered camera is unplugged, it falls back to the default camera.

## Recording

- One key does Record and Stop. Idle it's a plain key with a red dot; while recording it turns red with a stop square, and Pause/Resume appears beside it.
- While recording, the display's bezel glows red (amber when paused) and the tab title shows the timer.
- Shows a rolling five-second microphone level history with a fixed dBFS scale, so quiet and loud speech remain visually comparable. It runs even when idle or paused so you can check your level, but then it's dimmed and labelled "Not recording" or "Paused".
- In camera and screen modes the meter sits beside the timer, below the picture, so it's clearly not part of the video.
- Marks recent speech levels as Quiet, Soft, Good, Hot, or Clipping; the target band is −18 to −6 dBFS.
- Warns after 3 seconds without a signal on any active input. In Screen mode, both inputs are monitored before recording and while paused as well as during the take. When both are active, each is attenuated by 6 dB before summing to leave mixing headroom.
- Shows the growing file size, and puts the timer in the tab title so a background recording isn't forgotten.
- Supports pause/resume. To throw a take away, stop it and delete it from the library (deleting asks first).
- Click the floating-window button beside Pause to open a compact always-on-top timer, meters, and Pause and Stop controls. Closing it leaves the take running. Tab capture keeps the separate controller out of the picture. Whole-display capture can include it if the window is on the captured display.
- Use **Change…** or the browser's tab-switching controls to switch what you share mid-take. The shared-audio meter follows the stream the browser actually delivers. Window and system audio depend on the browser and OS.
- Keyboard shortcuts: <kbd>R</kbd> record, <kbd>Space</kbd> pause/resume, <kbd>S</kbd> stop and save, <kbd>Esc</kbd> cancel the screen countdown.
- Lets you pick the microphone, mic mode, camera, format, size, frame rate and quality; the choices are remembered.
- The mode is kept in the URL (`#?mode=screen`), so each mode can be bookmarked.

## Saving

- Saves each recording as `YYYY-MM-DD-HH-MM-SS[-camera|-screen][-name].webm` in a folder selected with the File System Access API. Type an optional name before or during recording.
- Stores the directory handle in IndexedDB, so Chrome/Edge can reuse the same folder on later visits when permission persists.
- Lists the recordings in that folder, newest first and grouped by day, with playback, filename copy, rename, and delete.
- Recording never waits for the folder. You're asked for a folder (or to re-allow access to it) when you stop, since the browser only shows those prompts right after a click or key press.
- If the take can't be written, **Save to folder…** and **Download** are available in the main and floating windows. Save or download the current take before starting another. If offered, **Allow on every visit** keeps folder access across sessions.

Automatic gain control is always off, so the level meter reflects the recorded input level.

See [the browser checks and compression experiments](BENCHMARKS.md) for tested capabilities, actual sizes, and commands to reproduce the results.
