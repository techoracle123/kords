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
| **Media Ingestion & Decoding** | FFmpeg, PyAV, Mutagen | LGPL / MIT | 1 vCPU, 512 MB RAM | None | Extracts 44.1 kHz stereo PCM & embedded tags from MP3, WAV, FLAC, OGG, M4A, AAC, MP4, MOV, WEBM, MKV (streamed; ~1–3 s per song). |
| **4-Stem Separation** (`vocals`, `drums`, `bass`, `other`) | **CPU Default:** STFT Wiener HPSS + REPET-SIM + Bass Crossover<br>**Neural Tier:** Meta Demucs v4 (`htdemucs`) / BS-RoFormer | BSD-3 / MIT | **DSP:** 1 vCPU, 1 GB RAM (measured: 576 MB peak worker for a 4-min song, ~82 s)<br>**Demucs CPU:** 4 vCPU, 6 GB RAM (~90s/song) | NVIDIA T4 / L4 / RTX 3060+ (6–8 GB VRAM, ~8s/song) | Phase-coherent Wiener masks guarantee `vocals + drums + bass + other == original` on CPU. Automatically switches to `htdemucs` / `bs_roformer` when neural weights are installed. |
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

### Measured resource footprint (this build)

The pipeline streams in 30 s blocks and runs each job in a **short-lived child process**, so
the API server's own memory stays flat no matter how long the upload is:

| Scenario | API server peak | Worker process peak | Wall time |
| --- | --- | --- | --- |
| Demo song (16 s) | **102 MB** | 303 MB | ~10 s |
| 4-minute song | **110 MB** | 576 MB | ~82 s |

> Before this change a 4-minute song needed ~2.5 GB in-process and **OOM-killed the service**.
> Verified by running both scenarios end-to-end.

Practical minimum for the CPU/DSP tier: **1 vCPU, 1 GB RAM** (2 GB comfortable), ~250 MB
temp disk per song. Neural Demucs needs 4 vCPU / 6 GB RAM, or a 6–8 GB VRAM GPU.

### Option 1 — One small VPS / home server (recommended, genuinely free options exist)

This is the only option that gives always-on behaviour, no cold starts, and support for real
music-length uploads:

```bash
git clone <your-repo> soundbirdy && cd soundbirdy
docker compose up --build -d          # CPU DSP tier, fits a 1 GB box

# Full neural tier (Meta HTDemucs + Faster-Whisper), needs ~8 GB RAM or a GPU:
INSTALL_NEURAL_MODELS=1 SOUNDBIRDY_ALLOW_MODEL_DOWNLOAD=1 docker compose up --build -d
```

**Oracle Cloud Always Free** is the strongest no-cost fit: an Ampere A1 ARM instance with
**2 OCPU / 12 GB RAM** and 200 GB storage, free indefinitely (halved from 4 OCPU / 24 GB in
June 2026; ARM capacity in popular regions is often exhausted, and idle instances may be
reclaimed). A home server or any $4–6/month VPS also works well.

Two caveats: put the stack behind Caddy/nginx for TLS, and keep `SOUNDBIRDY_TEMP_DIR` on a
volume with at least a few GB (or leave the compose `tmpfs` as-is for zero disk residue).

### Option 2 — Split: free static frontend + the Python backend on a free compute host

- **Frontend** (`frontend/`): Vercel Hobby is free but **only for personal/non-commercial
  use**, and 4.5 MB is the default request-body cap for functions. Our `/api/v1/*` route is
  a streaming proxy, so uploads above 4.5 MB will fail there. Set
  `BACKEND_INTERNAL_URL=https://your-backend.example.com` and either keep uploads small, or
  host the frontend as a normal Node server (`frontend/Dockerfile`) next to the backend.
- **Backend** needs a Docker-capable host with **≥ 1 GB RAM, comfortably 2 GB**. As of
  December 2026 the free landscape is tighter than it used to be:
  - **Hugging Face Spaces** — CPU Basic (2 vCPU / 16 GB) is free hardware, but creating a
    *Docker* Space now requires a **paid PRO plan ($9/mo)**; free accounts may host only
    Static or ZeroGPU Gradio Spaces. Also sleeps after 48 h idle, and a 1 GB upload +
    long jobs are a poor fit.
  - **Render free web service** — 512 MB RAM, 0.1 CPU, sleeps after 15 min. **Not enough**
    memory for separation; it will be OOM-killed.
  - **Fly.io** — no free tier for new organisations (2-hour trial). ~$2.19/month for a
    256 MB machine; a 1 GB machine is a few dollars a month.
  - **Railway / Koyeb / Northflank** — trial credits only, no permanent free Docker tier.

**Honest summary:** there is currently **no permanent, free, Docker-capable host with enough
RAM** for real stem separation. The free paths that actually work are (a) Oracle Cloud Always
Free, or (b) running it at home. Paid always-on hosting starts at roughly **$5/month**.

### What cannot run for free, and what to do instead

- **Neural stems (Demucs / BS-RoFormer)** need 6–8 GB RAM or a GPU. The CPU DSP tier that
  ships enabled is ~20× lighter and still produces four phase-coherent stems; enable the
  neural tier only when you have the hardware.
- **GPU stem separation** has no free tier anywhere; a T4-class GPU is ~$0.40/hour on
  Hugging Face. Rent by the hour for batch work, or stay on the CPU tier.
- **Long uploads on serverless free tiers** (Vercel/Render) exceed the body-size and timeout
  limits. Use the container deployment instead of trying to force it onto serverless.
