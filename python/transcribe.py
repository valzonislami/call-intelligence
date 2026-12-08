#!/usr/bin/env python3
"""
Speech-to-text with speaker diarization.

Reads one audio file, writes one JSON document to stdout:

    {
      "language": "en",
      "duration_seconds": 3420.0,
      "segments": [
        {"speaker_id": "SPEAKER_00", "start": 2.1, "end": 10.4, "text": "..."}
      ]
    }

The Node worker owns queueing, retries, storage and orchestration; this script
owns exactly one thing, so it can be tested, profiled and swapped on its own.
Any other engine that emits this JSON shape is a drop-in replacement.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import sys
from typing import Any


def log(message: str) -> None:
    """Progress goes to stderr so stdout stays a clean JSON document."""
    print(message, file=sys.stderr, flush=True)


def collapse_repeated_phrase(text: str, min_repeats: int = 3) -> str:
    """
    Collapses a phrase repeated back to back inside one segment.

    Whisper loops when it is unsure — on silence, on noise, or on speech in a
    language the model does not cover. The result is a single segment reading
    "far from far from far from ..." for twenty seconds. One copy carries the
    same information and keeps the transcript readable.
    """
    words = text.split()
    if len(words) < min_repeats * 2:
        return text

    for size in range(1, len(words) // min_repeats + 1):
        phrase = words[:size]
        repeats = 1
        while words[repeats * size:(repeats + 1) * size] == phrase:
            repeats += 1
        if repeats >= min_repeats and repeats * size >= len(words) * 0.8:
            return " ".join(phrase)
    return text


def suppress_repetitions(segments: list[dict[str, Any]], max_consecutive: int = 2) -> list[dict[str, Any]]:
    """
    Removes Whisper's repetition artefacts, both within and across segments.

    These are a signal as well as a nuisance: a transcript that loops usually
    means the audio was silence, noise, or a language the model cannot handle.
    Suppressing them keeps a bad transcript short instead of letting it fill
    with hundreds of identical lines.
    """
    cleaned: list[dict[str, Any]] = []
    run_text, run_length = None, 0

    for segment in segments:
        segment["text"] = collapse_repeated_phrase(segment["text"])
        normalized = segment["text"].strip().lower()

        if normalized == run_text:
            run_length += 1
            if run_length > max_consecutive:
                # Extend the last kept segment instead of appending another copy.
                if cleaned:
                    cleaned[-1]["end"] = segment["end"]
                continue
        else:
            run_text, run_length = normalized, 1

        cleaned.append(segment)

    return cleaned


def load_diarizer(hf_token: str, device: str):
    """
    Builds the diarization pipeline.

    In whisperx 3.8 the top-level package only re-exports a handful of helpers,
    so DiarizationPipeline comes from the submodule. It also takes `token=`,
    where earlier releases took `use_auth_token=`.
    """
    from whisperx.diarize import DiarizationPipeline

    # Diarization is by far the heaviest stage: it slides a segmentation model
    # over the whole recording, embeds every speech region, then clusters.
    # Unlike transcription (CTranslate2, CPU-only on Apple silicon) this is
    # plain PyTorch, so it can use a GPU. On CPU it dominates total runtime.
    diarize_device = os.environ.get("DIARIZE_DEVICE") or device
    log(f"diarization device: {diarize_device}")
    return DiarizationPipeline(token=hf_token, device=diarize_device)


def diarize_only(audio_path: str, hf_token: str, device: str) -> dict[str, Any]:
    """
    Produces a speaker timeline for a whole recording, without transcribing.

    This exists because speaker identity is only meaningful within a single
    diarization run: two runs over two halves of a call both emit SPEAKER_00,
    and those are unrelated clusters. When a long recording is transcribed in
    chunks, diarization therefore has to see the file whole, once, and the
    resulting timeline is applied to the chunks afterwards.
    """
    import whisperx

    audio = whisperx.load_audio(audio_path)
    diarizer = load_diarizer(hf_token, device)

    log("diarizing whole file")
    # Sales calls are two-party; saying so stops the model inventing a third
    # speaker out of noise or crosstalk.
    frame = diarizer(audio, min_speakers=2, max_speakers=2)

    turns = [
        {
            "speaker": str(row["speaker"]),
            "start": round(float(row["start"]), 3),
            "end": round(float(row["end"]), 3),
        }
        for _, row in frame.iterrows()
    ]
    turns.sort(key=lambda t: t["start"])

    speakers = sorted({t["speaker"] for t in turns})
    log(f"{len(turns)} speaker turns, {len(speakers)} speakers")
    return {"speaker_turns": turns, "speakers": speakers}


def transcribe(
    audio_path: str,
    model_name: str,
    device: str,
    hf_token: str | None,
    align: bool = True,
) -> dict[str, Any]:
    import whisperx  # imported lazily so `--help` works without the ML stack

    compute_type = "float16" if device == "cuda" else "int8"

    log(f"loading model {model_name} on {device}")
    model = whisperx.load_model(model_name, device, compute_type=compute_type)

    log("transcribing")
    audio = whisperx.load_audio(audio_path)

    # Language is detected from the audio unless pinned. Pinning is worth doing
    # when the language is known, because detection on a noisy opening can pick
    # wrong and every downstream stage then inherits the mistake.
    language_hint = os.environ.get("CALL_LANGUAGE") or None
    result = model.transcribe(audio, batch_size=16, language=language_hint)
    language = result.get("language", language_hint or "en")
    log(f"language: {language}")

    # Forced alignment upgrades Whisper's segment times to word-level accuracy,
    # which also sharpens the speaker boundaries diarization is assigned to.
    #
    # Measured on CPU it costs about a third of total runtime (18s of 59s for
    # 10 minutes of audio), so it is the first thing to turn off when latency
    # matters more than sub-second precision. On GPU the cost is small enough
    # that there is no reason to disable it.
    if align:
        log("aligning")
        align_model, align_metadata = whisperx.load_align_model(language_code=language, device=device)
        result = whisperx.align(result["segments"], align_model, align_metadata, audio, device)
    else:
        log("skipping alignment")

    if hf_token:
        log("diarizing")
        diarizer = load_diarizer(hf_token, device)
        # Sales calls are two-party; saying so stops the model inventing a third
        # speaker out of noise or crosstalk.
        diarize_segments = diarizer(audio, min_speakers=2, max_speakers=2)
        result = whisperx.assign_word_speakers(diarize_segments, result)
    else:
        log("no diarization for this pass")

    segments = [
        {
            "speaker_id": segment.get("speaker", "SPEAKER_00"),
            "start": round(float(segment["start"]), 3),
            "end": round(float(segment["end"]), 3),
            "text": str(segment.get("text", "")).strip(),
        }
        for segment in result.get("segments", [])
        if str(segment.get("text", "")).strip()
    ]
    segments = suppress_repetitions(segments)

    duration = max((s["end"] for s in segments), default=0.0)

    return {
        "language": language,
        "duration_seconds": duration,
        "segments": segments,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Transcribe and diarize a call recording")
    parser.add_argument("audio", help="path to a 16kHz mono wav file")
    parser.add_argument("--model", default=os.environ.get("WHISPER_MODEL", "base.en"))
    parser.add_argument("--device", default=os.environ.get("WHISPER_DEVICE", "cpu"))
    parser.add_argument("--offset", type=float, default=0.0,
                        help="seconds to add to every timestamp, for chunked input")
    parser.add_argument("--out", default=None,
                        help="write the JSON document here instead of stdout")
    parser.add_argument("--no-align", action="store_true",
                        help="skip forced alignment: ~1.5x faster, coarser timestamps")
    parser.add_argument("--no-diarize", action="store_true",
                        help="skip diarization even when a token is present")
    parser.add_argument("--diarize-only", action="store_true",
                        help="emit a speaker timeline for the whole file, no transcription")
    args = parser.parse_args()

    if not os.path.isfile(args.audio):
        log(f"no such file: {args.audio}")
        return 1

    token = os.environ.get("HUGGINGFACE_TOKEN") or None
    if args.diarize_only and not token:
        log("--diarize-only needs HUGGINGFACE_TOKEN")
        return 1

    try:
        # WhisperX and its dependencies log to stdout. Anything they print would
        # land in the middle of the JSON document and break the caller's parse,
        # so stdout is redirected to stderr for the duration of the work.
        with contextlib.redirect_stdout(sys.stderr):
            if args.diarize_only:
                payload = diarize_only(args.audio, token or '', args.device)
            else:
                payload = transcribe(
                    args.audio,
                    args.model,
                    args.device,
                    None if args.no_diarize else token,
                    align=not args.no_align,
                )
    except Exception as exc:  # surfaced to the Node worker as a failed stage
        log(f"transcription failed: {exc}")
        return 2

    if args.offset and "segments" in payload:
        for segment in payload["segments"]:
            segment["start"] += args.offset
            segment["end"] += args.offset
        payload["duration_seconds"] += args.offset

    # Writing to a file is the default path for the worker: it removes any
    # possibility of a library polluting the payload, however noisy it is.
    if args.out:
        with open(args.out, "w", encoding="utf-8") as handle:
            json.dump(payload, handle)
    else:
        json.dump(payload, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
