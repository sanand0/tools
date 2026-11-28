# Recorder browser checks and benchmarks

Run on 28 November 2026 with Linux Edge 158.0.4370.33. Native tab sharing and permission recovery were also exercised in Chrome 158.0.8127.36.

## Decisions

- Keep MediaRecorder and the current Opus settings. At 12 kbps, MediaRecorder matched the file size of the FFmpeg voice baseline and recovered the clean and noisy speech at least as well in this test. Set 24 kbps only via the existing Raw · mono mode. In the overlapping-voices test it roughly doubled the file size and did not improve recovery of the primary voice.
- Keep MediaRecorder for video and the separate encoded preview. An encode-once loop reduced measured CPU, but at the same requested bitrate its AV1 WebM was substantially larger on the screen workload. A production muxer would also have to interleave audio, preserve timestamps across pause and source changes, and support incremental output. The dedicated worker trial kept rendering on the main thread and moved encoding and decoding off it. It gave the same output and no consistent CPU benefit.
- Prefer AV1 when available. VP9 preserved the scrolling sample's fine text more reliably, at nearly twice the screen recording size in MediaRecorder. The preview is a quality guide because the two encoders make different bitrate decisions. The app already drops preview work when encoder or decoder queues build up and leaves the recording path intact. Edge exposes Long Animation Frames and Long Tasks, which can identify main-thread contention but do not measure background encoder load. The queue sizes are more direct signals for this preview. The benchmark did not establish a need for another adaptive control.

## Reproduce

Use the repository's Playwright dependency, installed Chrome or Edge, FFmpeg with libopus, and Node. The optional scorers use Tesseract and Faster Whisper. The synthetic fixtures and encoded media go in a new temporary directory. The runner prints its path and JSON results.

```sh
RECORD_BENCH_BROWSER=/usr/bin/microsoft-edge node record/benchmark.mjs audio
RECORD_BENCH_BROWSER=/usr/bin/microsoft-edge node record/benchmark.mjs video
uv run --script record/benchmark-score.py /tmp/record-bench-EXAMPLE audio --model base.en
uv run --script record/benchmark-score.py /tmp/record-bench-EXAMPLE video
```

Audio generation uses `uv` and the eSpeak NG shared library. Supply a recording in `RECORD_BENCH_SPEECH` to replace the default 12-second clean clip. Supply its primary transcript as `reference.txt` in the output directory before scoring. To run with a real talking head, use the public-domain [Xiph Vidyo1 test clip](https://media.xiph.org/video/derf/#vidyo1) or set `RECORD_BENCH_PORTRAIT` to a local video. The `portrait` argument runs just the camera-sized tests.

```sh
curl -fsS https://media.xiph.org/video/derf/webm/vidyo1_720p_60fps.webm -o /tmp/record-vidyo1.webm
RECORD_BENCH_PORTRAIT=/tmp/record-vidyo1.webm RECORD_BENCH_BROWSER=/usr/bin/microsoft-edge node record/benchmark.mjs portrait
```

## Audio results

All paths used the same 48 kHz mono PCM for each case. Noisy speech adds seeded pink noise. The mixed case overlaps a second synthetic voice with the primary one and uses 6 dB of mix headroom. MediaRecorder used variable bitrate like the app. WebCodecs accepted Opus VOIP, voice signal, complexity 10 and DTX in raw Opus format. Edge rejected direct Ogg mode, so the benchmark wrapped the browser packets itself. For DTX it inserts quiet packets into the suppressed time slots to preserve timing in Ogg. FFmpeg decoded the results to check duration. Raw browser packet counts are in the JSON.

Sizes in bytes, in requested **6 / 8 / 10 / 12 kbps** order. The FFmpeg column uses `libopus -b:a 12k -ac 1 -application voip -vbr on -compression_level 10`.

| 12-second input | MediaRecorder WebM | WebCodecs Ogg | WebCodecs + DTX Ogg | FFmpeg Ogg |
|---|---:|---:|---:|---:|
| Speech | 8,001 / 9,600 / 12,387 / 14,025 | 8,202 / 9,768 / 12,267 / 14,006 | 7,611 / 9,177 / 11,282 / 13,021 | 14,047 |
| Silence | 4,277 / 4,277 / 5,668 / 10,248 | 4,655 / 4,655 / 5,857 / 5,857 | 2,966 / 2,966 / 3,042 / 3,042 | 5,898 |
| Noisy speech | 7,754 / 10,404 / 13,678 / 16,033 | 8,243 / 10,875 / 14,053 / 16,770 | 8,243 / 10,875 / 14,053 / 16,770 | 16,811 |
| Mixed speech | 8,132 / 10,069 / 12,675 / 14,601 | 8,308 / 10,171 / 12,735 / 14,735 | 7,768 / 9,631 / 11,835 / 13,835 | 14,776 |

Faster Whisper base.en word edits against the 25-word primary transcript, in the same bitrate order. These measurements use one synthetic voice and one noise mix. Mixed scores include insertions from the overlapping voice and cannot estimate intelligibility in a conversation with alternating speakers.

| Input | MediaRecorder | WebCodecs | WebCodecs + DTX | FFmpeg |
|---|---:|---:|---:|---:|
| Speech | 4 / 2 / 0 / 0 | 3 / 2 / 0 / 0 | 3 / 3 / 0 / 0 | 0 |
| Noisy speech | 4 / 3 / 2 / 1 | 4 / 7 / 3 / 3 | 4 / 7 / 3 / 3 | 3 |
| Mixed speech | 23 / 27 / 23 / 22 | 26 / 24 / 23 / 25 | 26 / 24 / 23 / 25 | 25 |

MediaRecorder at 24 kbps produced a 29,791-byte mixed file with 23 word edits. DTX saves about 7% on clean speech at 12 kbps, 70% on all-silence compared with the current WebM, and adds about 5% on noisy speech. The browser CDP process CPU totals per input were 1.67–2.25 CPU seconds for four or five real-time MediaRecorder instances sharing an audio graph and 0.47–0.84 CPU seconds for the four WebCodecs passes fed from PCM. FFmpeg took 0.14–0.20 seconds wall time per single offline run. These are harness costs, including browser/stream activity and returning the results to Node, so they do not isolate incremental encoder CPU. More than one input/voice and direct listening would be needed to justify changing the speech default.

## Video results

The 8-second, 1280×720, 5 fps screen case used 96 kbps and four scenes with static text, scrolling logs, live coding and a slide transition. The portrait case used 426×240 at 15 fps and 48 kbps. The harness feeds the same canvas frames to a recorder and to the preview encoder for the dual path, or feeds them to an encoder whose packets are decoded and separately remuxed by FFmpeg for the single-encode paths. This isolates the encoders and preview from the app's capture hardware. WebM byte counts are video-only.

| Screen variant | CPU ms | MediaRecorder file bytes | WebCodecs file bytes | Preview frames decoded |
|---|---:|---:|---:|---:|
| AV1 dual | 2,380 | 69,110 | 123,707 | 40 / 40 |
| AV1 single, main thread | 1,180 | — | 123,707 | 40 / 40 |
| AV1 single, worker | 1,410 | — | 123,707 | 40 / 40 |
| VP9 dual | 2,710 | 135,298 | 268,081 | 40 / 40 |
| VP9 single, main thread | 1,620 | — | 268,081 | 40 / 40 |
| VP9 single, worker | 1,630 | — | 268,081 | 40 / 40 |

The dual recordings decoded 41 frames, counting the initial canvas frame. Neither preview queue exceeded the existing drop thresholds in the screen trials. All files yielded 8 of 8 expected title and subtitle strings in Tesseract. For the exact fine-code line, AV1 returned 3 of 4 in the recording and 2 of 4 in the preview. VP9 returned 3 of 4 in the recording and 4 of 4 in the preview. This is a small OCR spot check, sensitive to the text and motion in these scenes. Edge's CDP GPU report listed video encoding as `disabled_software` with zero profiles. Both codecs rejected `prefer-hardware` in the installed Edge session. There is no hardware-versus-software quality result on this machine.

The Vidyo1 talking head showed the same size trade-off. AV1 was smaller than VP9 and slightly ahead on luma/chroma PSNR against the downscaled input. The preview PSNR used the same encode path as the single-encode variants and was about half a dB higher than that of the recording. The dual files decoded 121 frames each. Every preview decoded all 120 frames with no dropped preview frames.

| Vidyo1 variant | CPU ms | MediaRecorder file bytes / PSNR | WebCodecs file bytes / PSNR |
|---|---:|---:|---:|
| AV1 dual | 1,720 | 40,563 / 29.53 dB | 52,817 / 30.05 dB |
| AV1 single, main thread | 1,040 | — | 52,817 / 30.05 dB |
| AV1 single, worker | 1,050 | — | 52,817 / 30.05 dB |
| VP9 dual | 1,460 | 44,176 / 29.39 dB | 53,378 / 29.99 dB |
| VP9 single, main thread | 900 | — | 53,378 / 29.99 dB |
| VP9 single, worker | 1,010 | — | 53,378 / 29.99 dB |

## Browser behavior

- Installed Edge at localhost:9222 recognized both `audioSelection` and `windowAudio` in the Web IDL dictionary, measured by supplying invalid enum values in a non-capturing call. Chrome's picker offered tab audio, and actually gave the app an audio track. `audioSelection: "preferred"` lets the browser emphasize choices with audio. `windowAudio: "window"` asks for window-only audio on supported platforms. Neither mandates an audio track. The recorder excludes its own tab from the picker where supported. [Screen Capture specification](https://www.w3.org/TR/screen-capture/) · [Chromium window audio rollout](https://issues.chromium.org/issues/40947205)
- Edge exposed `<usermedia>`, `<camera>`, and `<microphone>`. Chrome recovered from an actual denied microphone prompt using the in-page control, then reopened the normal mic preview. The app shows that control on failure or after a wait, retries probable device contention, and falls back to site settings and a Retry button. [Chrome usermedia overview](https://developer.chrome.com/blog/usermedia-html-element) · [Edge 153 release notes](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/release-notes/153)
- Edge opened the native folder picker from a trusted floating-window Stop click and wrote a playable Opus WebM after confirmation. Keeping the same folder handle is the native path to fewer prompts. A denied or dismissed prompt goes directly to the recovery controls and preserves the take in memory. [Document PiP activation rules](https://wicg.github.io/document-picture-in-picture/#user-activation-propagation) · [Persistent folder permissions](https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api)
- Chrome's native **Share this tab instead** switched from a tab playing a tone to a silent tab during recording. The picture switched, the existing tab-audio track stayed live, and the meter fell to its floor. FFprobe decoded 37 AV1 video frames plus Opus from the 7.4-second take. A separate synthetic-source test covered the audio track ending and being replaced during pause, continuing in a background tab, and saving all three modes. FFmpeg decoded those files. A bandpass at the synthetic share tone measured −13.9 dBFS RMS in that screen recording and −42.1 dBFS in the mic-only take. Some files triggered an FFmpeg warning about unknown-sized WebM elements.
- Main-window Stop also wrote a native folder file after the floating controller was closed mid-take. Window/system loopback availability, physical-device contention, and persistent folder regrant across browser restarts were outside these Linux test runs.
- The screen preview and input meters were visually checked at 380 px in dark theme and 1280 px in light theme. The recorder and meter row fit 360 px, 840 px and 1440 px without horizontal overflow. Lighthouse accessibility scored 100 on the idle page after correcting the folder button's text contrast.
