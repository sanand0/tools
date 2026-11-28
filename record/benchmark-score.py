# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["faster-whisper==1.2.1"]
# ///
"""Score benchmark media. Pass the output directory and audio or video."""

import argparse
import json
import re
import subprocess
from pathlib import Path


def words(text: str) -> list[str]:
    """Lowercase words, ignoring punctuation."""
    return re.findall(r"[a-z0-9]+", text.lower())


def edits(reference: list[str], actual: list[str]) -> int:
    """Word-level Levenshtein distance."""
    row = list(range(len(actual) + 1))
    for i, word in enumerate(reference, 1):
        previous, row = row, [i]
        for j, guess in enumerate(actual, 1):
            row.append(min(row[-1] + 1, previous[j] + 1, previous[j - 1] + (word != guess)))
    return row[-1]


def audio(folder: Path, model_name: str) -> None:
    """Compare transcripts to the spoken script. On mixed audio, score primary-speech recovery."""
    import numpy as np
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=2)
    reference = words((folder / "reference.txt").read_text())
    for path in sorted(folder.iterdir()):
        sample = path.name.split("-")[0]
        if sample not in {"speech", "noisy", "mixed"} or path.suffix not in {".webm", ".opus"}:
            continue
        pcm = subprocess.check_output([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(path),
            "-ar", "16000", "-ac", "1", "-f", "f32le", "pipe:1",
        ])
        segments, _ = model.transcribe(np.frombuffer(pcm, dtype="<f4"), language="en", beam_size=5)
        transcript = " ".join(segment.text.strip() for segment in segments)
        print(json.dumps({
            "file": path.name, "edits": edits(reference, words(transcript)), "reference_words": len(reference),
            "transcript": transcript,
        }), flush=True)


def video(folder: Path) -> None:
    """Check whether the screen title, subtitle and fine code text survived each scene."""
    titles = ["Recording settings", "Scrolling logs", "Live coding", "Results"]
    subtitle = "Record a test clip before the meeting"
    line = "const value = samples.filter(sample => sample.level > 15);"
    for path in sorted(folder.glob("screen-*.webm")):
        checks = []
        for time, title in zip((1.2, 3.2, 5.2, 7.2), titles, strict=True):
            frame = subprocess.check_output([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(path),
                "-ss", str(time), "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1",
            ])
            ocr = subprocess.check_output(
                ["tesseract", "stdin", "stdout", "--psm", "11"], input=frame, stderr=subprocess.DEVNULL
            ).decode()
            normalized = " " + " ".join(words(ocr)) + " "
            checks.append([f" {' '.join(words(text))} " in normalized for text in (title, subtitle, line)])
        print(json.dumps({"file": path.name, "title_subtitle_code_checks": checks}), flush=True)
    reference = folder / "portrait.yuv"
    if not reference.exists():
        return
    for path in sorted(folder.glob("portrait-*.webm")):
        scores = []
        for skip in (0, 1):
            # The dual recorder can emit one extra canvas frame at startup.
            result = subprocess.run([
                "ffmpeg", "-hide_banner", "-f", "rawvideo", "-pixel_format", "yuv420p",
                "-video_size", "426x240", "-framerate", "15", "-i", str(reference), "-i", str(path),
                "-filter_complex", f"[1:v]trim=start_frame={skip},setpts=N/(15*TB)[test];"
                "[0:v]setpts=N/(15*TB)[ref];[test][ref]psnr=shortest=1",
                "-an", "-f", "null", "-",
            ], capture_output=True, text=True, check=True)
            scores.append(float(re.findall(r"\baverage:(\S+)", result.stderr)[-1]))
        print(json.dumps({"file": path.name, "luma_and_chroma_psnr_db": round(max(scores), 2)}), flush=True)


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("folder", type=Path)
parser.add_argument("kind", choices=["audio", "video"])
parser.add_argument("--model", default="base.en", help="Faster Whisper model name or local model path")
args = parser.parse_args()
if args.kind == "audio":
    audio(args.folder, args.model)
else:
    video(args.folder)
