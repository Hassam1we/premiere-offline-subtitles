#!/usr/bin/env python3
"""Offline speech-to-text transcription engine for Adobe Premiere Pro."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path
from typing import Any

import numpy as np

SAMPLE_RATE = 16000
DEFAULT_FFMPEG = (
    r"C:\Users\hassa\AppData\Local\Microsoft\WinGet\Packages"
    r"\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe"
    r"\ffmpeg-9.0.2-full_build\bin\ffmpeg.exe"
)
FALLBACK_MODELS = {
    "tiny.en": "Systran/faster-whisper-tiny.en",
    "tiny": "Systran/faster-whisper-tiny",
    "base.en": "Systran/faster-whisper-base.en",
    "base": "Systran/faster-whisper-base",
    "small.en": "Systran/faster-whisper-small.en",
    "small": "Systran/faster-whisper-small",
    "distil-small.en": "Systran/faster-distil-whisper-small.en",
    "distil-medium.en": "Systran/faster-distil-whisper-medium.en",
    "medium.en": "Systran/faster-whisper-medium.en",
    "medium": "Systran/faster-whisper-medium",
    "distil-large-v3": "Systran/faster-distil-whisper-large-v3",
    "distil-large-v3.5": "distil-whisper/distil-large-v3.5-ct2",
    "large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    "large-v3": "Systran/faster-whisper-large-v3",
}

# Conservative US -> UK spelling map for British English normalization.
US_TO_UK_WORDS = {
    "color": "colour",
    "colors": "colours",
    "colored": "coloured",
    "coloring": "colouring",
    "favor": "favour",
    "favors": "favours",
    "favored": "favoured",
    "favorite": "favourite",
    "favorites": "favourites",
    "flavor": "flavour",
    "flavors": "flavours",
    "flavored": "flavoured",
    "honor": "honour",
    "honors": "honours",
    "honored": "honoured",
    "humor": "humour",
    "labor": "labour",
    "neighbor": "neighbour",
    "neighbors": "neighbours",
    "neighborhood": "neighbourhood",
    "behavior": "behaviour",
    "behaviors": "behaviours",
    "behavioral": "behavioural",
    "center": "centre",
    "centers": "centres",
    "centered": "centred",
    "theater": "theatre",
    "theaters": "theatres",
    "meter": "metre",
    "meters": "metres",
    "kilometer": "kilometre",
    "kilometers": "kilometres",
    "liter": "litre",
    "liters": "litres",
    "realize": "realise",
    "realizes": "realises",
    "realized": "realised",
    "realizing": "realising",
    "recognize": "recognise",
    "recognizes": "recognises",
    "recognized": "recognised",
    "recognizing": "recognising",
    "organize": "organise",
    "organizes": "organises",
    "organized": "organised",
    "organizing": "organising",
    "organization": "organisation",
    "organizations": "organisations",
    "analyze": "analyse",
    "analyzes": "analyses",
    "analyzed": "analysed",
    "analyzing": "analysing",
    "apologize": "apologise",
    "apologized": "apologised",
    "criticize": "criticise",
    "criticized": "criticised",
    "summarize": "summarise",
    "summarized": "summarised",
    "prioritize": "prioritise",
    "prioritized": "prioritised",
    "customize": "customise",
    "customized": "customised",
    "customizing": "customising",
    "customizable": "customisable",
    "emphasize": "emphasise",
    "emphasized": "emphasised",
    "program": "programme",
    "programs": "programmes",
    "canceled": "cancelled",
    "canceling": "cancelling",
    "traveling": "travelling",
    "traveled": "travelled",
    "traveler": "traveller",
    "modeling": "modelling",
    "modeled": "modelled",
    "labeled": "labelled",
    "labeling": "labelling",
    "defense": "defence",
    "offense": "offence",
    "gray": "grey",
    "jewelry": "jewellery",
    "catalog": "catalogue",
    "dialog": "dialogue",
    "fulfill": "fulfil",
    "skillful": "skilful",
    "enroll": "enrol",
    "enrollment": "enrolment",
    "skeptical": "sceptical",
    "aging": "ageing",
    "maneuver": "manoeuvre",
    "cozy": "cosy",
}
_UK_WORD_RE = re.compile(
    r"\b(" + "|".join(re.escape(k) for k in US_TO_UK_WORDS) + r")\b",
    re.IGNORECASE,
)


def apply_british_spelling(text: str) -> str:
    """Convert common US spellings to UK spellings while preserving letter casing."""

    def _replace(match: re.Match[str]) -> str:
        word = match.group(0)
        uk = US_TO_UK_WORDS.get(word.lower())
        if not uk:
            return word
        if word.isupper():
            return uk.upper()
        if word[0].isupper():
            return uk[0].upper() + uk[1:]
        return uk

    return _UK_WORD_RE.sub(_replace, text)


_URDU_CHAR_RE = re.compile(r"[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]")
_URDU_LEXICON = {
    "میں": "mein",
    "آپ": "aap",
    "تم": "tum",
    "ہم": "hum",
    "وہ": "woh",
    "یہ": "yeh",
    "ہے": "hai",
    "ہیں": "hain",
    "ہوں": "hoon",
    "تھا": "tha",
    "تھی": "thi",
    "تھے": "the",
    "تھیں": "theen",
    "گا": "ga",
    "گی": "gi",
    "گے": "ge",
    "کو": "ko",
    "کا": "ka",
    "کی": "ki",
    "کے": "ke",
    "سے": "se",
    "پر": "par",
    "اور": "aur",
    "یا": "ya",
    "لیکن": "lekin",
    "مگر": "magar",
    "کیونکہ": "kyunki",
    "اگر": "agar",
    "تو": "toh",
    "بھی": "bhi",
    "نہیں": "nahi",
    "نہ": "na",
    "ہاں": "haan",
    "جی": "ji",
    "کیا": "kya",
    "کیوں": "kyun",
    "کیسے": "kaise",
    "کیسی": "kaisi",
    "کب": "kab",
    "کہاں": "kahan",
    "کون": "kaun",
    "کتنا": "kitna",
    "بہت": "bohat",
    "اچھا": "acha",
    "اچھی": "achi",
    "اچھے": "ache",
    "ٹھیک": "theek",
    "پھر": "phir",
    "اب": "ab",
    "ابھی": "abhi",
    "آج": "aaj",
    "کل": "kal",
    "بات": "baat",
    "کام": "kaam",
    "وقت": "waqt",
    "لوگ": "log",
    "سب": "sab",
    "کچھ": "kuch",
    "کوئی": "koi",
    "پاکستان": "Pakistan",
    "اردو": "Urdu",
    "شکریہ": "shukriya",
    "دوست": "dost",
    "یار": "yaar",
    "بھائی": "bhai",
    "دیکھیں": "dekhein",
    "سنیں": "sunein",
    "کریں": "karein",
    "کرو": "karo",
    "کرنا": "karna",
    "ہونا": "hona",
    "جانا": "jana",
    "آنا": "aana",
    "چاہیے": "chahiye",
    "سکتا": "sakta",
    "سکتی": "sakti",
    "سکتے": "sakte",
    "رہا": "raha",
    "رہی": "rahi",
    "رہے": "rahe",
    "والا": "wala",
    "والی": "wali",
    "والے": "wale",
    "پہلے": "pehle",
    "بعد": "baad",
    "ساتھ": "saath",
    "لیے": "liye",
    "طرح": "tarah",
    "صرف": "sirf",
    "بالکل": "bilkul",
    "زیادہ": "zyada",
    "کم": "kam",
    "سمجھ": "samajh",
    "گیا": "gaya",
    "گئی": "gayi",
    "گئے": "gaye",
    "دیا": "diya",
    "لیا": "liya",
    "ہوا": "hua",
    "ہوئی": "hui",
    "ہوئے": "hue",
}
_URDU_DIGRAPHS = {
    "بھ": "bh",
    "پھ": "ph",
    "تھ": "th",
    "ٹھ": "th",
    "جھ": "jh",
    "چھ": "ch",
    "دھ": "dh",
    "ڈھ": "dh",
    "کھ": "kh",
    "گھ": "gh",
}
_URDU_CHARS = {
    "آ": "aa",
    "ا": "a",
    "ب": "b",
    "پ": "p",
    "ت": "t",
    "ٹ": "t",
    "ث": "s",
    "ج": "j",
    "چ": "ch",
    "ح": "h",
    "خ": "kh",
    "د": "d",
    "ڈ": "d",
    "ذ": "z",
    "ر": "r",
    "ڑ": "r",
    "ز": "z",
    "ژ": "zh",
    "س": "s",
    "ش": "sh",
    "ص": "s",
    "ض": "z",
    "ط": "t",
    "ظ": "z",
    "ع": "a",
    "غ": "gh",
    "ف": "f",
    "ق": "q",
    "ک": "k",
    "گ": "g",
    "ل": "l",
    "م": "m",
    "ن": "n",
    "ں": "n",
    "و": "o",
    "ہ": "h",
    "ھ": "h",
    "ۂ": "e",
    "ء": "",
    "ی": "i",
    "ے": "e",
    "۔": ".",
    "،": ",",
    "؟": "?",
}


def transliterate_urdu_token(token: str) -> str:
    """Convert any stray Arabic-script Urdu token into readable Roman Urdu."""
    if not _URDU_CHAR_RE.search(token):
        return token

    punct_cls = r"\s\u060C\u061B\u061F\u06D4.,!?;:'\"()\[\]{}\-"
    match = re.match(rf"^([{punct_cls}]*)(.*?)([{punct_cls}]*)$", token)
    prefix, core, suffix = match.groups() if match else ("", token, "")
    suffix = suffix.replace("۔", ".").replace("،", ",").replace("؟", "?")
    prefix = prefix.replace("۔", ".").replace("،", ",").replace("؟", "?")
    if not core:
        return f"{prefix}{suffix}"
    if core in _URDU_LEXICON:
        return f"{prefix}{_URDU_LEXICON[core]}{suffix}"

    out: list[str] = []
    i = 0
    while i < len(core):
        pair = core[i : i + 2]
        if pair in _URDU_DIGRAPHS:
            out.append(_URDU_DIGRAPHS[pair])
            i += 2
            continue
        ch = core[i]
        if ch in _URDU_CHARS:
            mapped = _URDU_CHARS[ch]
            if ch == "و" and i == 0:
                mapped = "w"
            elif ch == "ی" and i == 0:
                mapped = "y"
            out.append(mapped)
        elif not ("\u064b" <= ch <= "\u065f"):
            out.append(ch)
        i += 1
    return f"{prefix}{''.join(out)}{suffix}"


def emit(event_type: str, **payload: Any) -> None:
    """Emit a single JSON event line to stdout and flush immediately."""
    data = {"type": event_type, **payload}
    print(json.dumps(data, ensure_ascii=False), flush=True)


def resolve_ffmpeg(explicit_path: str | None = None) -> str | None:
    """Locate ffmpeg executable from explicit arg, bundled bin, PATH, or WinGet."""
    bundled = str(Path(__file__).resolve().parent.parent / "bin" / "ffmpeg.exe")
    candidates = [explicit_path, bundled, shutil.which("ffmpeg"), DEFAULT_FFMPEG]
    for candidate in candidates:
        if candidate and os.path.isfile(candidate):
            return candidate
    return None


def get_hf_cache_dir() -> Path:
    """Return the Hugging Face hub cache directory."""
    try:
        from huggingface_hub import constants

        return Path(constants.HF_HUB_CACHE)
    except Exception:
        return Path.home() / ".cache" / "huggingface" / "hub"


def get_model_repo_map() -> dict[str, str]:
    """Return mapping of faster-whisper model names to Hugging Face repo IDs."""
    try:
        from faster_whisper.utils import _MODELS

        merged = dict(_MODELS)
        for k, v in FALLBACK_MODELS.items():
            merged.setdefault(k, v)
        return merged
    except Exception:
        return dict(FALLBACK_MODELS)


def list_cached_models() -> list[str]:
    """Return faster-whisper model names already cached locally on disk."""
    cache_dir = get_hf_cache_dir()
    if not cache_dir.is_dir():
        return []

    repo_map = get_model_repo_map()
    cached: list[str] = []
    for model_name, repo_id in repo_map.items():
        repo_dir = cache_dir / f"models--{repo_id.replace('/', '--')}"
        snapshots_dir = repo_dir / "snapshots"
        if snapshots_dir.is_dir():
            for snap in snapshots_dir.iterdir():
                if snap.is_dir() and (snap / "model.bin").exists():
                    cached.append(model_name)
                    break
    return cached


def register_nvidia_dlls() -> None:
    """Register pip-installed NVIDIA CUDA/cuDNN DLL folders on Windows if present."""
    if os.name != "nt":
        return
    try:
        import site

        roots = list(site.getsitepackages())
        if site.USER_SITE:
            roots.append(site.USER_SITE)
        for root in roots:
            for sub in ("nvidia\\cublas\\bin", "nvidia\\cudnn\\bin"):
                dll_dir = os.path.join(root, sub)
                if os.path.isdir(dll_dir):
                    os.add_dll_directory(dll_dir)
                    os.environ["PATH"] = dll_dir + os.pathsep + os.environ.get("PATH", "")
    except Exception:
        pass


def has_cuda() -> bool:
    """Check whether ctranslate2 detects a usable CUDA GPU and cuBLAS 12 runtime."""
    try:
        register_nvidia_dlls()
        import ctranslate2

        if ctranslate2.get_cuda_device_count() <= 0:
            return False
        if os.name == "nt":
            import ctypes

            ctypes.WinDLL("cublas64_12.dll")
        return True
    except Exception:
        return False


def cmd_check(ffmpeg_hint: str | None) -> int:
    """Report Python, faster-whisper, FFmpeg, CUDA, and cached model status."""
    fw_installed = False
    try:
        import faster_whisper  # noqa: F401

        fw_installed = True
    except Exception:
        fw_installed = False

    emit(
        "status",
        python_executable=sys.executable,
        python_version=sys.version.split()[0],
        faster_whisper_installed=fw_installed,
        ffmpeg_path=resolve_ffmpeg(ffmpeg_hint),
        cuda_available=has_cuda(),
        cached_models=list_cached_models(),
        hf_cache_dir=str(get_hf_cache_dir()),
    )
    return 0


def cmd_download(model_name: str) -> int:
    """Download and cache a faster-whisper model for subsequent offline runs."""
    emit("progress", percent=10, message=f"Downloading model '{model_name}' for offline use...")
    try:
        from faster_whisper import download_model

        model_path = download_model(model_name)
        emit(
            "downloaded",
            model=model_name,
            path=str(model_path),
            cached_models=list_cached_models(),
            message=f"Model '{model_name}' is cached and ready for offline use.",
        )
        return 0
    except Exception as exc:
        emit("error", message=f"Failed to download model '{model_name}': {exc}")
        return 1


def extract_pcm_segment(
    ffmpeg_path: str,
    media_path: str,
    in_point: float,
    source_duration: float,
    timeline_duration: float,
    clean_audio: bool,
) -> np.ndarray | None:
    """Decode an audio segment to mono 16kHz int16 PCM via sample-accurate ffmpeg seek."""
    if not os.path.isfile(media_path) or source_duration <= 0.01 or timeline_duration <= 0.01:
        return None

    in_sec = max(0.0, in_point)
    # Hybrid seek: fast coarse seek up to 2s before in_point, then accurate post-input seek.
    coarse_seek = max(0.0, in_sec - 2.0)
    fine_seek = in_sec - coarse_seek

    cmd = [
        ffmpeg_path,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
    ]
    if coarse_seek > 0.0:
        cmd.extend(["-ss", f"{coarse_seek:.6f}"])
    cmd.extend(["-i", media_path])
    if fine_seek > 0.001:
        cmd.extend(["-ss", f"{fine_seek:.6f}"])
    cmd.extend([
        "-t",
        f"{source_duration:.6f}",
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
    ])

    filters: list[str] = []
    speed = source_duration / timeline_duration
    if abs(speed - 1.0) > 0.02 and 0.25 <= speed <= 4.0:
        rem = speed
        while rem > 2.0:
            filters.append("atempo=2.0")
            rem /= 2.0
        while rem < 0.5:
            filters.append("atempo=0.5")
            rem /= 0.5
        filters.append(f"atempo={rem:.6f}")

    if clean_audio:
        filters.extend(["highpass=f=80", "dynaudnorm=f=150:g=15"])
    if filters:
        cmd.extend(["-af", ",".join(filters)])
    cmd.extend(["-f", "s16le", "pipe:1"])

    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=creationflags,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        return None

    usable_bytes = len(proc.stdout) - (len(proc.stdout) % 2)
    if usable_bytes <= 0:
        return None
    return np.frombuffer(proc.stdout[:usable_bytes], dtype=np.int16)


def build_sequence_wav(
    ffmpeg_path: str,
    timeline_json_path: str,
    wav_out_path: str,
    clean_audio: bool,
) -> tuple[float, float]:
    """Assemble audio clips onto a timeline-aligned WAV file and return (duration, time_offset)."""
    with open(timeline_json_path, "r", encoding="utf-8-sig") as fh:
        timeline = json.load(fh)

    time_offset = float(timeline.get("timeOffset", 0.0) or 0.0)
    clips = [c for c in timeline.get("clips", []) if c.get("path")]
    if not clips:
        raise RuntimeError(
            "No audio clips with file paths were found for the chosen scope."
        )

    max_end = max(float(c["end"]) for c in clips)
    total_samples = max(1, int(np.ceil(max_end * SAMPLE_RATE)) + SAMPLE_RATE)
    mix_buffer = np.zeros(total_samples, dtype=np.int32)

    valid_segments = 0
    total_clips = len(clips)
    for idx, clip in enumerate(clips, start=1):
        pct = 5 + int((idx / total_clips) * 20)
        emit(
            "progress",
            percent=pct,
            message=f"Extracting clip audio ({idx}/{total_clips})...",
        )
        start_sec = max(0.0, float(clip["start"]))
        end_sec = float(clip["end"])
        in_sec = max(0.0, float(clip.get("inPoint", 0.0)))
        out_sec = float(clip.get("outPoint", in_sec + (end_sec - start_sec)))

        timeline_dur = max(0.0, end_sec - start_sec)
        source_dur = max(0.0, out_sec - in_sec)
        if source_dur <= 0.02:
            source_dur = timeline_dur
        if timeline_dur <= 0.02:
            continue

        pcm = extract_pcm_segment(
            ffmpeg_path,
            clip["path"],
            in_sec,
            source_dur,
            timeline_dur,
            clean_audio=clean_audio,
        )
        if pcm is None or pcm.size == 0:
            continue

        start_sample = int(round(start_sec * SAMPLE_RATE))
        end_sample = min(total_samples, start_sample + pcm.size)
        copy_len = end_sample - start_sample
        if copy_len > 0:
            mix_buffer[start_sample:end_sample] += pcm[:copy_len].astype(np.int32)
            valid_segments += 1

    if valid_segments == 0:
        raise RuntimeError(
            "Could not extract audio from the selected clips (clips may be video-only or offline)."
        )

    clipped = np.clip(mix_buffer, -32768, 32767).astype(np.int16)
    with wave.open(wav_out_path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(clipped.tobytes())

    return max_end, time_offset


def convert_media_to_wav(
    ffmpeg_path: str, media_path: str, wav_out_path: str, clean_audio: bool
) -> float:
    """Convert any video or audio file to mono 16kHz WAV for Whisper."""
    if not os.path.isfile(media_path):
        raise RuntimeError(f"Input file does not exist: {media_path}")

    emit("progress", percent=10, message="Extracting audio with FFmpeg...")
    cmd = [
        ffmpeg_path,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        media_path,
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
    ]
    if clean_audio:
        cmd.extend(["-af", "highpass=f=80,dynaudnorm=f=150:g=15"])
    cmd.extend(["-c:a", "pcm_s16le", wav_out_path])

    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=creationflags,
        check=False,
    )
    if proc.returncode != 0 or not os.path.isfile(wav_out_path):
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg audio extraction failed: {err or 'unknown error'}")

    with wave.open(wav_out_path, "rb") as wf:
        return wf.getnframes() / float(wf.getframerate())


def load_whisper_model(model_name: str, offline_only: bool, device: str, compute_type: str):
    """Load faster-whisper model on the requested device, preferring offline cache."""
    from faster_whisper import WhisperModel

    last_err: Exception | None = None
    for local_only in ([True] if offline_only else [True, False]):
        try:
            if not local_only:
                emit(
                    "progress",
                    percent=28,
                    message=f"Model '{model_name}' not cached yet; downloading once...",
                )
            else:
                emit(
                    "progress",
                    percent=28,
                    message=f"Loading offline model '{model_name}' ({device.upper()})...",
                )
            return WhisperModel(
                model_name,
                device=device,
                compute_type=compute_type,
                local_files_only=local_only,
            )
        except Exception as exc:
            last_err = exc

    cached = list_cached_models()
    hint = (
        f" Cached models available offline: {', '.join(cached)}."
        if cached
        else " No models are cached yet; connect briefly and click 'Cache' once."
    )
    raise RuntimeError(f"Unable to load model '{model_name}' on {device}: {last_err}.{hint}")


def build_whisper_prompt(accent: str, vocab: str) -> str | None:
    """Build initial_prompt tailored to British/US English or Roman Urdu/Urdu."""
    parts: list[str] = []
    if accent == "uk":
        parts.append(
            "British English transcript with UK spelling and natural punctuation "
            "(for example: colour, favour, realise, centre, programme, organisation)."
        )
    elif accent == "roman-ur":
        parts.append(
            "Assalam o Alaikum, yeh Roman Urdu ki video hai. Aaj hum baat karein ge ke "
            "aap kaise hain, sab theek thaak hai, aur yeh kaam bilkul asaan hai. Bohat shukriya."
        )
    elif accent == "ur":
        parts.append("یہ اردو زبان کی ویڈیو ہے۔")
    if vocab and vocab.strip():
        parts.append(f"Key terms and names: {vocab.strip()}.")
    return " ".join(parts) if parts else None


def format_srt_time(seconds: float) -> str:
    """Format seconds as HH:MM:SS,mmm for SRT."""
    ms_total = max(0, int(round(seconds * 1000)))
    hours, rem = divmod(ms_total, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{ms:03d}"


def serialize_segments(
    segments: list[Any],
    british_spelling: bool,
    romanize_urdu: bool = False,
    time_offset: float = 0.0,
) -> list[dict[str, Any]]:
    """Convert faster-whisper segments and word timestamps to editable JSON blocks."""
    out: list[dict[str, Any]] = []
    for idx, seg in enumerate(segments):
        raw_text = (getattr(seg, "text", "") or "").strip()
        if not raw_text:
            continue

        words_payload: list[dict[str, Any]] = []
        raw_words = getattr(seg, "words", None) or []
        for idx_w, w in enumerate(raw_words):
            tok = (w.word or "").strip()
            if not tok:
                continue
            if romanize_urdu:
                tok = transliterate_urdu_token(tok)
            elif british_spelling:
                tok = apply_british_spelling(tok)
            w_start = float(w.start) + time_offset
            w_end = max(float(w.end) + time_offset, w_start + 0.08)
            if idx_w + 1 < len(raw_words):
                next_start = float(raw_words[idx_w + 1].start) + time_offset
                if next_start > w_start:
                    w_end = min(w_end, next_start)
            words_payload.append(
                {
                    "word": tok,
                    "start": round(w_start, 3),
                    "end": round(w_end, 3),
                }
            )

        clean_text = raw_text
        if romanize_urdu:
            clean_text = " ".join(transliterate_urdu_token(t) for t in raw_text.split())
        elif british_spelling:
            clean_text = apply_british_spelling(raw_text)
        if words_payload:
            joined = " ".join(w["word"] for w in words_payload)
            clean_text = re.sub(r"\s+([,.!?;:])", r"\1", joined).strip()

        out.append(
            {
                "id": idx + 1,
                "start": round(float(seg.start) + time_offset, 3),
                "end": round(float(seg.end) + time_offset, 3),
                "text": clean_text,
                "words": words_payload,
            }
        )
    return out


def transcribe_with_device(
    wav_path: str,
    total_dur: float,
    args: argparse.Namespace,
    device: str,
    compute_type: str,
) -> tuple[list[Any], Any, float]:
    """Load Whisper model and transcribe wav_path on a specific compute device."""
    model = load_whisper_model(
        args.model,
        offline_only=args.offline_only,
        device=device,
        compute_type=compute_type,
    )
    emit("progress", percent=35, message=f"Transcribing speech offline ({device.upper()})...")

    if args.accent == "auto":
        lang = None
    elif args.accent == "ur":
        lang = "ur"
    else:
        # 'uk', 'us', and 'roman-ur' use 'en' decoding; 'roman-ur' uses Roman Urdu prompt
        lang = "en"
    initial_prompt = build_whisper_prompt(args.accent, args.vocab)

    transcribe_kwargs: dict[str, Any] = {
        "language": lang,
        "beam_size": 5,
        "vad_filter": args.vad,
        "word_timestamps": True,
        "condition_on_previous_text": args.accent == "roman-ur",
    }
    if args.vad:
        transcribe_kwargs["vad_parameters"] = {
            "min_silence_duration_ms": 500,
            "speech_pad_ms": 400,
        }
    if initial_prompt:
        transcribe_kwargs["initial_prompt"] = initial_prompt

    seg_iter, info = model.transcribe(wav_path, **transcribe_kwargs)

    segments: list[Any] = []
    dur_ref = max(total_dur, getattr(info, "duration", 0.0) or 1.0)
    for seg in seg_iter:
        segments.append(seg)
        pct = 35 + min(60, int((float(seg.end) / dur_ref) * 60))
        emit(
            "progress",
            percent=pct,
            message=f"Transcribing... ({format_srt_time(seg.end).split(',')[0]})",
        )
    return segments, info, dur_ref


def cmd_transcribe(args: argparse.Namespace) -> int:
    """Run offline audio extraction and Whisper transcription returning word-timed blocks."""
    ffmpeg_path = resolve_ffmpeg(args.ffmpeg)
    if not ffmpeg_path:
        emit("error", message="FFmpeg was not found. Please install FFmpeg or set its path.")
        return 1

    with tempfile.TemporaryDirectory(prefix="ppro_sub_") as tmp_dir:
        wav_path = os.path.join(tmp_dir, "audio_16k.wav")
        try:
            time_offset = 0.0
            if args.mode in ("sequence", "selected", "inout"):
                total_dur, time_offset = build_sequence_wav(
                    ffmpeg_path, args.input, wav_path, clean_audio=args.clean_audio
                )
            else:
                total_dur = convert_media_to_wav(
                    ffmpeg_path, args.input, wav_path, clean_audio=args.clean_audio
                )

            device_plan = (
                [("cuda", "int8_float16"), ("cuda", "float16"), ("cpu", "int8")]
                if has_cuda()
                else [("cpu", "int8")]
            )
            segments: list[Any] = []
            info: Any = None
            dur_ref = max(total_dur, 1.0)

            for idx, (device, compute_type) in enumerate(device_plan):
                try:
                    segments, info, dur_ref = transcribe_with_device(
                        wav_path, total_dur, args, device, compute_type
                    )
                    break
                except Exception:
                    if idx + 1 < len(device_plan):
                        emit(
                            "progress",
                            percent=30,
                            message="GPU runtime unavailable, switching to CPU...",
                        )
                        continue
                    raise

            british_spelling = args.accent == "uk" and args.british_spelling
            romanize_urdu = args.accent == "roman-ur"
            transcript_blocks = serialize_segments(
                segments,
                british_spelling=british_spelling,
                romanize_urdu=romanize_urdu,
                time_offset=time_offset,
            )
            if not transcript_blocks:
                emit("error", message="No speech was detected in the audio.")
                return 1

            emit(
                "done",
                transcript=transcript_blocks,
                segment_count=len(transcript_blocks),
                language=getattr(info, "language", "en"),
                duration=round(dur_ref, 2),
            )
            return 0
        except Exception as exc:
            emit("error", message=str(exc))
            return 1


_SILENCE_START_RE = re.compile(r"silence_start:\s*([0-9.+-eE]+)")
_SILENCE_END_RE = re.compile(
    r"silence_end:\s*([0-9.+-eE]+)\s*\|\s*silence_duration:\s*([0-9.+-eE]+)"
)


def cmd_detect_silence(args: argparse.Namespace) -> int:
    """Detect silent dead-space ranges on timeline audio using FFmpeg silencedetect."""
    ffmpeg_path = resolve_ffmpeg(args.ffmpeg)
    if not ffmpeg_path:
        emit("error", message="FFmpeg was not found. Please install FFmpeg or set its path.")
        return 1

    with tempfile.TemporaryDirectory(prefix="ppro_sil_") as tmp_dir:
        wav_path = os.path.join(tmp_dir, "audio_raw_16k.wav")
        try:
            time_offset = 0.0
            if args.mode in ("sequence", "selected", "inout"):
                total_dur, time_offset = build_sequence_wav(
                    ffmpeg_path, args.input, wav_path, clean_audio=False
                )
            else:
                total_dur = convert_media_to_wav(
                    ffmpeg_path, args.input, wav_path, clean_audio=False
                )

            emit("progress", percent=45, message="Scanning waveform for dead spaces...")
            threshold_db = float(args.silence_db)
            min_silence = max(0.15, float(args.min_silence))
            pad_sec = max(0.0, float(args.pad_ms) / 1000.0)

            cmd = [
                ffmpeg_path,
                "-nostdin",
                "-hide_banner",
                "-i",
                wav_path,
                "-vn",
                "-af",
                f"silencedetect=noise={threshold_db:.1f}dB:d={min_silence:.3f}",
                "-f",
                "null",
                "-",
            ]
            creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
            proc = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=creationflags,
                check=False,
            )
            if proc.returncode != 0:
                err = proc.stderr.decode("utf-8", errors="replace").strip()
                raise RuntimeError(f"FFmpeg silence scan failed: {err or 'unknown error'}")

            stderr_text = proc.stderr.decode("utf-8", errors="replace")
            raw_ranges: list[tuple[float, float]] = []
            open_start: float | None = None

            for line in stderr_text.splitlines():
                m_start = _SILENCE_START_RE.search(line)
                if m_start:
                    open_start = max(0.0, float(m_start.group(1)))
                    continue
                m_end = _SILENCE_END_RE.search(line)
                if m_end and open_start is not None:
                    s_end = max(open_start, float(m_end.group(1)))
                    raw_ranges.append((open_start, s_end))
                    open_start = None

            if open_start is not None and total_dur > open_start + 0.15:
                raw_ranges.append((open_start, total_dur))

            silences: list[dict[str, Any]] = []
            total_saved = 0.0
            for raw_s, raw_e in raw_ranges:
                if raw_s >= total_dur - 0.05:
                    continue
                raw_e = min(raw_e, total_dur)
                cut_s = 0.0 if raw_s <= 0.02 else raw_s + pad_sec
                cut_e = raw_e - pad_sec
                if cut_e - cut_s < 0.15:
                    continue
                dur = round(cut_e - cut_s, 3)
                total_saved += dur
                silences.append(
                    {
                        "id": len(silences) + 1,
                        "start": round(cut_s + time_offset, 3),
                        "end": round(cut_e + time_offset, 3),
                        "duration": dur,
                    }
                )

            emit(
                "silences",
                silences=silences,
                count=len(silences),
                total_saved=round(total_saved, 2),
                duration=round(total_dur, 2),
            )
            return 0
        except Exception as exc:
            emit("error", message=str(exc))
            return 1


def build_parser() -> argparse.ArgumentParser:
    """Construct CLI parser for status checks, model downloads, transcription, and silence scan."""
    parser = argparse.ArgumentParser(description="Offline Whisper subtitle & silence tool")
    parser.add_argument("--check", action="store_true", help="Check runtime and cached models")
    parser.add_argument("--download-model", help="Pre-download a faster-whisper model")
    parser.add_argument("--transcribe", action="store_true", help="Run offline transcription")
    parser.add_argument("--detect-silence", action="store_true", help="Detect dead-space silences")
    parser.add_argument("--mode", choices=["selected", "inout", "sequence", "file"], default="sequence")
    parser.add_argument("--input", help="Media file path or timeline JSON path")
    parser.add_argument("--model", default="small")
    parser.add_argument("--accent", choices=["uk", "us", "roman-ur", "ur", "auto"], default="uk")
    parser.add_argument("--vocab", default="")
    parser.add_argument("--british-spelling", action="store_true", default=False)
    parser.add_argument("--clean-audio", action="store_true", default=False)
    parser.add_argument("--vad", action="store_true", default=False)
    parser.add_argument("--offline-only", action="store_true", default=False)
    parser.add_argument("--silence-db", type=float, default=-35.0)
    parser.add_argument("--min-silence", type=float, default=0.45)
    parser.add_argument("--pad-ms", type=float, default=100.0)
    parser.add_argument("--ffmpeg", default=None)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()

    if args.check:
        return cmd_check(args.ffmpeg)
    if args.download_model:
        return cmd_download(args.download_model)
    if args.transcribe:
        if not args.input:
            emit("error", message="--input is required for --transcribe.")
            return 1
        return cmd_transcribe(args)
    if args.detect_silence:
        if not args.input:
            emit("error", message="--input is required for --detect-silence.")
            return 1
        return cmd_detect_silence(args)

    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
