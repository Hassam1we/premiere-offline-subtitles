HASSAM EXTENSION — Offline Subtitles for Adobe Premiere Pro (2022-2026+)
==========================================================================

HOW TO INSTALL ON A NEW PC:
1. Extract this entire ZIP folder first (do NOT run directly inside the ZIP preview).
2. Double-click "Install Hassam Extension.bat".
   - Copies the extension into Premiere Pro's CEP folder.
   - Enables unsigned extension support (PlayerDebugMode).
   - Auto-detects (or installs) Python 3.11, faster-whisper, and FFmpeg.
   - Lets you download a Whisper model once (large-v3-turbo or small) so all
     future transcribing runs 100% offline.
3. Restart Adobe Premiere Pro.
4. Open: Window > Extensions > Offline Subtitles

NOTES FOR COMPLETELY OFFLINE PCs (ZERO INTERNET):
- Before zipping, if you want zero internet needed on the target PC, also place:
  - ffmpeg.exe inside a "bin\" folder next to the .bat file, AND
  - cached model folders from "%USERPROFILE%\.cache\huggingface\hub\models--*"
    inside a "models\" folder next to the .bat file.
- Ensure Python 3.11 + faster-whisper + numpy are installed on the target PC.
