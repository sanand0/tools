# Prompts

## Use latest Chrome features, 28 Nov 2026

<!--
cd ~/code/tools/
codex --model gpt-6.2-sol --config model_reasoning_effort=medium
-->
<!-- Source: https://chatgpt.com/c/6b0a3586-e794-83ec-a9f0-02d55ffbc947 -->

Read and implement the prompt at `~/Documents/chatgpt/Assess Chrome Recording Enhancements.md`
in the writing block that begins "Improve `~/code/tools/record/` using modern Chrome/Edge capabilities...".
Test as required.

---

Delete / clean up code / files not required any more.
Commit and push.

<!-- codex resume 01a21ffb-ce7f-7c32-ae6d-8e689a837b86 -->

## Improve, fix, 21 Nov 2026

<!--
cd ~/code/tools/
claude --model opus --effort medium
-->

You are the owner and long-term maintainer of the `record/` tool. Its design is up to you.
Fix UI alignment issues. For example, #folder-name isn't vertically centered along with the rest of the text.
Also, the text makes little sense: "Save to - Choose a folder - record - Change" ... what? Why do we need .plate-sub with audio / camera / screen instead of adding that to the navbar and/or title?
The camera doesn't even turn on right now. I want to make sure it's robust enough that it'll work even when another browser's using a camera and I turn it off... so when I come back here, I should be able to use the camera again.
Find and fix not just these, but such / similar / other issues - whatever's broken, inconsistent, inefficient, or no longer needed.
Fix and test what you’re sure about and list the rest for me to review.

---

Disable "Leaving the window turns camera off" - I might want to record my screen from another window.
Drop the 3 second countdown for the camera.
Show the live mic level even before recording.
Record at the same aspect ratio as the camera.
Include the confirmation dialogs.
Center the recording view horizontally, and keep it near the top, vertically. That way, when I'm looking at myself, I'm looking close to the camera. The library can be below.
(This matters for camera, not for the rest, but might as well keep it consistent.)
Would controls like a volume boost, aspect ratio, etc. be easy to add? Along such lines, what would be most useful, simple, and should be added if we only want the MOST useful and likely to be used ones to be added?
Fix and test what you’re sure about and list the rest for me to review.

---

.legend and #title-input still don't seem vertically centered, visually.
.library is much wider than the recording section - that feels odd.
The live equalizer when NOT recording the audio is confusing - clearly differentiate when recording is on, e.g. via muted colors, background, or a little box (like the "Paused") showing "Press Record" or something? Whatever'll be clearest.
Also, while in "Pause" mode we might want to let the equalizer play, so we can check the volume.
Also, the red Record button upfront feels like recording has started. Is there a way we can make the interface a more intuitive and clear?
The Record button should ideally toggle with stop or pause... think about how most software does this. Do we need a discard given that we can delete it from the library?
The volume levels indicator on the camera is a good idea, but overlying it on the camera is confusing: "Will it appear in the final image?" So move it below the camera view, maybe alongside the timer.
Make the "Paused" display consistent across modes.
I wasn't able to pick a screen or tab for the Screen recording. How do I do that?
Also, on my edge tab, all recordings just kept "Waiting for permission..." and I couldn't record until I selected the folder to save to - but no permission window appeared.
Fix these and any other such issues you can find.

---

The camera looks like it's 4:3... was it supposed to be 16:9 native resolution?

---

Let the user choose between native camera modes and record natively without cropping.
If there are native audio modes, likewise - let them choose.

---

Add an option, e.g. sliders or dropdowns, to shrink the resolution / quality of the camera and screen recording to reduce the file size.
Make sure you show an estimate of file size intuitively (e.g. MB/min).

--- <!-- steering -->

If possible, show a preview of what the resulting video will look like, given the current settings. Ideally, the preview will be what we see in the camera / screen views.

---

Allow previewing the screen share recording as well - e.g. at different quality levels.
That'll require letting the user select WHAT to share, and starting/pausing the recording independently.
Allow them to change sources mid-way, e.g. when paused or even while recording.

<!-- claude --resume 484889fe-e05c-4250-a91f-6d06e253c971 -->

## Improve, add video, 21 Oct 2026

<!--
cd ~/code/tools/
claude --model opus --effort medium
-->

Improve record/ so that:

- It can record video as well as audio. Make sure it's compressed as much as possible - video quality can be very low, audio quality same as the audio recording.
- It has a better, more useful UI (think about how I might use it in real life)

---

Improve the UI. No need to stick to the current design at all - just retain the functionality.

<!-- claude --resume 484b87ce-21cd-4104-9d25-38f6674b5998 -->

## Initial draft, 30 Sep 2026

<!-- Record Voice and Screen Tools: https://chatgpt.com/c/6abcb43c-05a4-83ec-88a4-30442ef8e799?src=history_search -->

What are popular, modern, free, well-designed sites / apps where I can just visit, speak, have it record my audio, save it, and let me share it via a public URL - available for at least a few weeks or permanently? This is the core feature I need. Before building something I thought I'd check if such a thing exists.

---

I guess I could build a tool to do this easily - that way I'd have control over the content in the future.

I usually compress audio aggressively into a .opus file with these ffmpeg options: -c:a libopus -b:a 12k -ac 1 -application voip -vbr on -compression_level 10

Can I get this level of compression, or close, or better, using browser native features on the latest Edge / Chrome?

---

Actually, I'm OK with .webm. Can you test on [LocalMCP2](/plugins/plugin_asdk_app_6ab0b6c561508191882e58b23665db3e) using my browser via CDP localhost:9222 to see what's supported and how well MediaRecorder vs AudioEncoder would compress while preserving quality? If you need me to speak or something, let me know and I'll do that.

---

Next, can I use any of the (modern) browser file system APIs to automatically save the file in one of my directories? If I give it permission once to write into a directory, will it persist if I visit the page again? I would like the recordings to keep getting added as new files in a specific directory on my machine, and maybe have the option of changing it later.

---

OK. Create a new tool in ~/code/tools/record/ that will let me record an audio and, which I stop, save it in a directory. Allow pause/resume if it's easy. Show a waveform of speaker volume moving (like most transcription applications) so that I can see about 5 seconds of audio amplitude at any point, updated continuously, so that I know if it's too loud / soft. Research and use best practices for such audio transcriber volume visualizations. If I've picked a directory, I shouldn't need to pick it again - it should automatically be saved there - but I should be able to change it later. The filename will be the timestamp: YYYY-MM-DD-HH-MM-SS.webm. The filename should be automatically added to the clipboard when the recording is saved. Take a look at the directory and follow relevant conventions and update related files - e.g. the parent tools.json, README.md, anything else.

---

I tried it and it works. A few revisions:

- Don't copy the filename on "Stop and save".
- When the user clicks "Stop and save" add a file to the list of saved items (in the session - no need to persist anything). That list item should include:
- An audio control to listen to the audio
- A copy button to copy the filename
- A delete button that lets them delete just that audio - which should delete the file on the system and, once done, from the list
- Clear the visualization and the duration timer and change the label back to "Ready to record". That lets the user know it's ready for the next recording
- Make the UI smaller vertically. Feel free to occupy the full width (e.g. .container-fluid)
- Keep the following in one row (mobile-responsive): "Record a voice note" (no subtitle required), the "Save recordings to" control, and the Change button.
- Keep the volume visualization and the record timer + control in one row (mobile-responsive).
- We will, soon, plan to add a "Record screen" as well, so change the title and home page content (README.md, tools.json, etc.) to reflect that this records audio and screen. The page title can be just "Record" and the section can be "Record a voice note" and we'll add other sections required. The list of recorded audios should be within this audio section.

Think about how best to do this - research UI best practices, usability and user experience best practices. Focus on the INTENT of what I said - I don't need you to follow the letter as much as the spirit.

Implement this change, take a look, and let me know when you're happy.

---

Drop the "Record screen - coming next" for now. On the home page, change the description to just "Record audio and save it locally". No need to mention video. Position-wise, swap its position with Research Me (which is currently second).

---

I would like to use ~/code/tools/record to record videos of my screen as well as my webcam. Use Loom and maybe YouTube's recorder or other tools as a benchmark.

Some of the features I'm thinking of include being able to position my face in a circle at the bottom left of the screen, but I should really be able to move it around anywhere. Another possibility is for the entire screen to capture my webcam, and I overlay the screen sharing at a certain position and be able to move it around and resize it. These are two modes that struck me as possibilities, but you get the idea. Think about the different kinds of video formats that have a webcam and a screen recording together, and allow this tool to enable those. No need to get too complicated or sophisticated. The aim is to easily produce high quality videos. Also think about how I might need to control the recording layout while I'm doing the recording. Certainly pause is something that I am likely to need from another screen. Quite often I will be using two monitors, but there are enough instances where I will have only one monitor. So factor that in.
