# WebUSB Phone Mirror

Mirror an Android phone's screen and audio into a browser tab via WebUSB for clean screen-sharing.

## Features

- **Zero-install browser mirroring**: Connects directly over WebUSB ADB using Tango ADB (`@yume-chan/adb-*`) and `scrcpy-server` v3.3.
- **Screen-share optimized**: Full-viewport, aspect-ratio-preserving `<canvas>` on a solid black background.
- **Clean tab audio**: Decodes raw 48 kHz stereo PCM through WebAudio (`AudioContext` + `GainNode`) so Chrome/Edge "Share this tab" captures phone audio cleanly.
- **Compact hideable controls**: Pause/black out video (`V`), mute/unmute audio (`M`), toggle touch & mouse forwarding (`T`), and hide/show the control dock (`H` or bottom-edge hover).
- **Guided troubleshooting**: Detects WebUSB/WebCodecs availability, busy ADB interfaces (`adb kill-server`), Linux USB permissions, rejected USB debugging prompts, and cable disconnects.
