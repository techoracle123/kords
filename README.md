# Soundbirdy V1

**Soundbirdy** is a completely free, public, account-free music analysis and practice workstation.

Users open Soundbirdy and immediately upload an audio or video file (or record from their microphone) to separate stems, detect chords, identify musical key & BPM, follow synchronized lyrics, visualize voicings on an interactive virtual piano, loop sections for practice, download outputs, and save projects locally in their browser.

---

## Architectural Guardrails

- **No user registration, login, authentication, or profiles**
- **No subscriptions, credits, or payment gateways**
- **No PostgreSQL, MySQL, or persistent cloud user database**
- **No paid third-party AI APIs**
- **Local browser persistence via IndexedDB** (`soundbirdy_v1_local`), including project rename, delete, `.soundbirdy.json` backup export/import, and optional local offline stem caching
- **Stateless backend processing engine** with self-purging temporary storage (`SOUNDBIRDY_RETENTION_SECONDS`, default 1 hour)

> **Important Local Storage Notice:** Saved projects are tied to the browser and device on which they were created. Clearing browser site data deletes local projects unless backed up via **Export JSON**.

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| **Frontend Workspace** | Next.js 15, React 19, TypeScript, Tailwind CSS, Web Audio API |
| **Local Persistence** | Browser IndexedDB (`projects` + optional `audio_blobs` stores) + JSON Export/Import |
| **Processing Backend** | Python 3.11+, FastAPI, FFmpeg (`imageio-ffmpeg` / system `ffmpeg`), PyAV, Mutagen |
| **Replaceable Music Engines** | SciPy/Librosa STFT Wiener HPSS + REPET-SIM (CPU default), Meta Demucs (`htdemucs`) / BS-RoFormer (optional neural tier), Tuned CQT + Bass-CQT 120-State Viterbi Chord Detector, Faster-Whisper / CMU PocketSphinx |

---

## Hardware & Hosting Requirements per AI / DSP Component

Soundbirdy uses a **replaceable engine adapter architecture** (`auto` detection) so it runs reliably on modest CPU hosts today and upgrades seamlessly to GPU neural models when self-hosted on stronger hardware:

| Component | Open-Source Engines | License | Minimum CPU / RAM | Recommended GPU | Behaviour & Notes |
| --- | --- | --- | --- | --- | --- |
| **Media Ingestion & Decoding** | FFmpeg, PyAV, Mutagen | LGPL / MIT | 1 vCPU, 512 MB RAM | None | Extracts 44.1 kHz stereo PCM & embedded tags from MP3, WAV, FLAC, OGG, M4A, AAC, MP4, MOV, WEBM, MKV (< 1s/song). |
| **4-Stem Separation** (`vocals`, `drums`, `bass`, `other`) | **CPU Default:** STFT Wiener HPSS + REPET-SIM + Bass Crossover<br>**Neural Tier:** Meta Demucs v4 (`htdemucs`) / BS-RoFormer | BSD-3 / MIT | **DSP:** 2 vCPU, 1.5 GB RAM (~4s/song)<br>**Demucs CPU:** 4 vCPU, 6 GB RAM (~90s/song) | NVIDIA T4 / L4 / RTX 3060+ (6–8 GB VRAM, ~8s/song) | Phase-coherent Wiener masks guarantee `vocals + drums + bass + other == original` on CPU. Automatically switches to `htdemucs` / `bs_roformer` when neural weights are installed. |
| **Chord, Slash-Bass, Key & BPM Analysis** | Librosa Tuned CQT + Bass-CQT + 120-State Viterbi HMM + Krumhansl/Temperley Key + Dynamic Beat Tracker | ISC / BSD | 1–2 vCPU, 1 GB RAM (~1.5s/song) | None | Runs on isolated harmonic stems (drums removed) for accurate triads, 7ths, sus/dim/aug voicings, slash inversions, Roman numerals, Key, and BPM. |
| **Synchronized Lyrics** | Embedded `SYLT`/`USLT`/`.lrc` → `faster-whisper` → Offline CMU `PocketSphinx` + Live LRC Editor | MIT / BSD-2 | **PocketSphinx:** 1 vCPU, 512 MB RAM<br>**Whisper int8:** 2–4 vCPU, 2.5 GB RAM | Optional 4+ GB VRAM for `large-v3` singing ASR | Extracts embedded synced tags first; uses `faster-whisper` when weights are mounted; falls back to offline `PocketSphinx` + interactive in-app `.lrc` import & tap-to-sync editor. |

---

## Local Development

### 1. Start the Python Processing Backend
```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
PYTHONPATH=backend .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 2. Start the Next.js Frontend Workspace
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:3000`. All `/api/v1/*` requests are streamed through Next.js to the backend.

### 3. Run Automated Tests

Backend pipeline (decoding, 4-stem separation, harmony, lyrics, TTL cleanup, exports):
```bash
PYTHONPATH=backend .venv/bin/pytest backend/tests -v
```

Frontend browser logic (IndexedDB project lifecycle + key/chord transposition, lyrics, MIDI):
```bash
cd frontend
npm run test:logic
```

---

## Hosting & Deployment

### Option 1: Single VPS / Home Server with Docker Compose (Simplest)
```bash
# Lightweight CPU deployment (~2 GB RAM)
docker compose up --build -d

# Full Neural AI deployment (bundles Meta HTDemucs + Faster-Whisper weights)
INSTALL_NEURAL_MODELS=1 SOUNDBIRDY_ALLOW_MODEL_DOWNLOAD=1 docker compose up --build -d
```

### Option 2: Free-Tier Split Hosting (Vercel + Hugging Face Spaces / Render)
1. **Backend (`backend/Dockerfile`)**: Deploy to a Docker service with ≥ 2 GB RAM (e.g. Hugging Face Spaces free 2 vCPU / 16 GB RAM Docker Space, Render, Railway, or Fly.io).
2. **Frontend (`frontend/`)**: Deploy to Vercel (Free Hobby plan) with environment variable:
   ```env
   BACKEND_INTERNAL_URL=https://your-soundbirdy-backend.example.com
   ```
