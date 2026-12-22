# phonetab

## Make it robust, 22 Dec 2026

<!--
cd ~/code/tools/
agy --model gemini-4-neon --effort medium
-->

`phonetab/` isn't robust. When I close and re-open the tab, or some other tab uses Web USB (perhaps even after closing it), or I disconnect and reconnect the phone, the "Connect phone" button doesn't work seamlessly.

Test out different scenarios and see how you can make the "Connect phone" button as robust as possible so that on one click, it tries everything possible to connect and succeeds as often as possible.

Edge on CDP localhost:9222 via devtools skill - prefer background browsing - is available to you.

---

Clean up unnecessary files, config, code, etc. Commit (including prompts/phonetab.md) and push.

<!-- agy --conversation=32e24be0-e755-45ab-a90a-bd385fa20c86 -->

## Initial draft, 22 Dec 2026

<!--
cd ~/code/tools/
agy --model gemini-4-neon --effort medium
-->

Create a single page webusb/index.html that mirrors an Android phone's screen and audio into a browser tab via WebUSB, optimized for screen-sharing the tab.

Add a a "Connect Phone" button that guides the user through the connection process, clearly showing errors (e.g. WebUSB unsupported, ADB busy - remind user to run `adb kill-server`, phone rejects USB debugging, ... anticipate all likely scenarios based on error messages) and explaining what to do in each case.

Render the phone screen to a full-viewport, aspect-ratio-preserving `<canvas>` on a solid black background.
Decode and play phone audio through WebAudio (`AudioContext` + `GainNode`) so Chrome's "Share this tab" captures the audio cleanly.

Add toggles to pause / black out video, mute / unmute audio, forward touch / mouse controls.
I may add more controls in the future.
Place all controls in a compact, keyboard and mouse hideable container.

My phone is connected via USB. Let me know if you need me to do anything. Feel free to use `adb` yourself.

--- <!-- steering -->

Edge is available for you to test on CDP localhost:9222 - use devtools skill, prefer background browsing.

---

Move the files to phonetab/ and rmdir webusb.
I ran just serve and gave it permissions on localhost:8000.
Video and audio are coming through.
Controls are not. I'm not able to click or drag or anything on the tab to control the phone. Fix that.
Make sure the keyboard shortcut letters (V, M, T, H) are visible irrespective of the toggle state.

--- <!-- steering -->

Is this still running? Need my help for anything?

---

The keyboard shortcut symbols don't feel vertically aligned within their boxes (padding?) nor with the surrounding text.
Position the controls to the side so that even when visible, they don't overlap the phone screen.

Clean up unnecessary files, config, code, etc. Commit (including prompts.md) and push.

--- <!-- steering -->

I forgot: add controls to go to the home screen, and perhaps other useful gestures like back, etc.
Then test, and continue.

---

Test out the tab at https://tools.s-anand.net/phonetab/ - it doesn't seem to be connecting.

<!-- agy --conversation=1b167213-42ec-4f72-b4dc-7d77eb4560a3 -->
