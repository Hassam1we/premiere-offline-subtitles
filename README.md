# Caption Studio — Offline Subtitles & Dead Spaces for Adobe Premiere Pro

A local, 100% offline **Adobe Premiere Pro CEP extension** (Premiere Pro 2022–2026+) powered by [`faster-whisper`](https://github.com/SYSTRAN/faster-whisper) and FFmpeg. Designed as a compact dark Premiere-native workspace (**Transcript**, **Captions**, and **Dead Spaces**) with NVIDIA CUDA GPU acceleration, **British English** tuning, **Roman Urdu**, interactive word-level timeline navigation, and automated silence removal.

---

## Features

### 1. Transcript Workspace
- **4 Transcription Sources:** `Sequence`, `In / Out` (`I` / `O` markers), `Selected` clips, or an external `File`.
- **Languages & Accents:**
  - English (UK / British) with optional conservative UK spelling normalisation (`colour`, `realise`, `centre`)
  - English (US)
  - Urdu (Roman Urdu / Latin script)
  - Urdu (Script / اردو)
  - Auto-detect
- **Whisper Models (cached locally for offline use):** `distil-medium.en`, `small.en`, `medium.en`, `distil-large-v3.5`, `large-v3-turbo`, `large-v3`, `medium`, `small`, `tiny`, `base.en`.
- **Advanced Options:** Custom vocabulary prompt (names, UK brands/places), speech clarity filter (high-pass + loudness balance), VAD silence skipping, and strict offline mode.
- **Word-Level Interactive Editor:**
  - Click any **timestamp** or **word** to jump Premiere's playhead directly to where it is spoken.
  - **Double-click** any segment to edit text inline, search & replace across the transcript, or delete individual segments.
  - **Follow playhead** mode highlights the spoken word live as Premiere plays.

### 2. Dynamic Create Captions Workspace
- **Presets:** `Subtitle default (42 chars)`, `Short / Reels (20 chars)`, `UK Broadcast (37 chars)`, or `Custom`.
- **Live Controls:** Maximum characters (`12–80`), Minimum duration (`0.5s–10s`), Gap between captions (`0–30 frames`), Timing sync offset (`-500ms` to `+500ms`), and **Single line / Double line** layout.
- **Live Preview:** Real-time simulated caption preview that updates as you drag any slider.
- **Timeline Integration:** Generates `.srt` files, imports them cleanly onto the active Premiere Pro sequence, and lets you edit captions and click **Apply Edits to Timeline** or **Import .SRT**.

### 3. Dead Spaces (Auto-Cut Silences)
- **Scope:** Scan the full **Sequence** or strictly inside your timeline **In / Out** (`I` / `O`) markers (with live `I/O` timecode readout in the tab header).
- **Controls:** Silence threshold (`-55 dB` to `-18 dB`), Minimum pause length (`0.2s–2.0s`), and Speech padding (`0–300 ms`) so clipped breaths/word endings stay natural.
- **Safe Sequence Cloning:** Keep **Duplicate sequence before cutting** enabled to automatically clone (`<Sequence> (No Silences)`), open/focus the clone cleanly via `sequenceID`, verify active QE timeline focus before razoring, preserve tightened `In / Out` markers, and leave your original sequence untouched.

---

## Quick Install (Windows)

1. Download or clone this repository (`Code > Download ZIP` and extract it first — do not run directly inside Windows' ZIP preview).
2. Double-click **`Install Hassam Extension.bat`** (or **`install.bat`**).
   The installer (`install.ps1`) will automatically:
   - Locate or install **Python 3.11** (via `winget`) and install `faster-whisper` + `numpy`.
   - Offer CUDA runtime packages (`nvidia-cublas-cu12`, `nvidia-cudnn-cu12`) if an NVIDIA GPU is detected (`GPU Ready`).
   - Locate or install **FFmpeg** (via `winget`).
   - Save detected paths into `config.json`.
   - Copy the extension into `%APPDATA%\Adobe\CEP\extensions\com.local.offlinesubtitles`.
   - Enable `PlayerDebugMode = 1` in Registry for `CSXS.10`, `CSXS.11`, and `CSXS.12`.
   - Offer to pre-cache `large-v3-turbo` or `small` once so all future usage works offline.
3. Restart **Adobe Premiere Pro**.
4. Open **Window > Extensions > Offline Subtitles**.

To remove the extension later, run **`Uninstall Hassam Extension.bat`** (or **`uninstall.bat`**).

---

## Installing with Antigravity (AI Setup)

If the target PC has **Antigravity**, paste this prompt to let it install everything automatically from this repo:

> Clone or inspect this Premiere Pro CEP extension repository, run `install.ps1` with PowerShell ExecutionPolicy Bypass to install Python 3.11, `faster-whisper`, `numpy`, FFmpeg, CUDA 12 libraries (if an NVIDIA GPU is available), deploy the extension to `%APPDATA%\Adobe\CEP\extensions\com.local.offlinesubtitles`, enable `PlayerDebugMode` for `CSXS.10`/`11`/`12`, verify everything passes via `python python/transcribe.py --check`, and confirm which Whisper models are cached offline.

---

## Project Structure

```text
premiere-offline-subtitles/
├── CSXS/manifest.xml        # CEP extension manifest (Premiere Pro 2022–2026+)
├── css/styles.css           # Dark Premiere-native theme & UI styling
├── js/
│   ├── caption-engine.js    # Subtitle splitting, sync offset, live preview & SRT engine
│   └── main.js              # Panel state, Python runner, CSInterface bridge & workflows
├── jsx/main.jsx             # ES3 ExtendScript bridge (audio map, playhead sync, SRT, Dead Spaces)
├── python/transcribe.py     # faster-whisper CUDA/CPU engine & FFmpeg silence detector
├── index.html               # 3-tab Caption Studio UI
├── config.example.json      # Template for local Python/FFmpeg paths (auto-generated as config.json)
├── install.ps1              # Automated Windows installer & dependency setup
├── Install Hassam Extension.bat
└── Uninstall Hassam Extension.bat
```
