# Soundbirdy

A music-analysis studio that runs entirely in your browser. Drop in a song and get its
tempo, key and chord progression, split it into stems, and play the chords on a sampled
grand piano. **No account, no server, no upload** — your audio never leaves the device.

---

## What it does

| | |
| --- | --- |
| **Tempo, key, chords** | Measured from your file: BPM, Krumhansl-Schmuckler key with confidence, beat-aligned chord progression. |
| **Stem separation** | HT-Demucs 6-stem model running in the browser via ONNX Runtime Web (WebGPU, WASM fallback). Vocals, drums, bass, other, plus guitar/piano stems from the model. |
| **Multi-stem playback** | All stems start on one AudioContext clock, so they are sample-locked. Per-stem level, mute, solo, scrub, mixdown. |
| **Grand piano** | 3-velocity-layer sampled Yamaha C5 (Salamander Grand Piano v3, CC BY 3.0), real damper-release samples, sustain pedal, convolution reverb. Mouse, touch and computer keyboard. |
| **Practice** | Loop a chord or a range of chords, slow down to 50% **without changing the pitch**, count in, click on the track's own grid. Works with or without stems. Turn on **Follow** and the piano plays each chord as the music reaches it. |
| **Lyrics** | Paste words or load an `.lrc` file and they follow the playhead. *Experimental:* timed from LRC stamps, or one line per bar for pasted text — never transcribed. |
| **Projects** | Saved locally in IndexedDB. Survives reloads. Export/import backups; export chords as MIDI. |

---

## Testing it locally

```bash
cd frontend
npm install
npm run dev          # http://localhost:3000  — hot reload
```

`npm run dev` prepares everything the app needs first: the ONNX Runtime files, their
split parts, and — if it is not already on disk — the 143 MB separation model, downloaded
once and verified against a pinned sha256. Expect the first `dev` start to take a while;
later starts skip all of it. To work on the UI without the big download:

```bash
SKIP_MODEL=1 npm run dev
```

That gives you everything except stem separation, which reports that the model is
missing rather than pretending to work.

**To test the actual deployable**, which is what you should judge performance and
headers on:

```bash
npm run preview      # builds out/ then serves it on http://localhost:4173
```

That serves `out/` with the same COOP/COEP headers Cloudflare applies from
`public/_headers`. This matters: without them the page is not cross-origin isolated, so
WASM runs single-threaded and separation is about **1.7× slower for no visible reason**.
Both `npm run dev` and `npm run preview` now send those headers (dev via `next.config.mjs`,
preview via `scripts/serve-out.mjs`).

If you serve `out/` with `python3 -m http.server` or any other plain file server, you will
get the slow single-threaded path — that is the server, not the app.

### What works without the model

| | Needs the 143 MB model |
| --- | --- |
| Tempo, key, chord detection | no |
| Grand piano, practice loops, Follow mode | no |
| Lyrics | no |
| Projects, backups, MIDI export | no |
| **4/6-stem separation** | **yes** |

First use of the piano downloads ~7.6 MB of samples, separately.

### Static build and deploy

```bash
npm run build:static   # -> frontend/out
```

`frontend/out` is a complete static site. Cloudflare Pages, Netlify, GitHub Pages, or any
bucket will serve it. Two deployment details matter:

1. **`_headers` must be honoured.** It sets `Cross-Origin-Opener-Policy: same-origin` and
   `Cross-Origin-Embedder-Policy: require-corp`. Those headers make the page cross-origin
   isolated, which is what allows SharedArrayBuffer and therefore multi-threaded WASM
   inference. Without them separation still works, single-threaded and roughly 1.7× slower.
2. **Two assets are split into <25 MiB parts**, because Cloudflare Pages rejects anything
   larger: the 143 MB model bundle (`out/models/`, six parts) and ONNX Runtime's 29.5 MB
   WebGPU wasm (`out/runtime/`, two parts). The build produces both and the browser
   reassembles them — the model is verified against a pinned sha256 first. **`npm run
   build:static` fails if any file in `out/` exceeds 25 MiB**, so this cannot regress
   silently.

The model weights are **not** in git (see `.gitignore`). To produce a deployable bundle you
need the model file in `frontend/public/models/htdemucs_6s.pieces.bin`:

```bash
curl -L https://codeload.github.com/aruiki/stemstudio-htdemucs6-pieces/tar.gz/refs/heads/main \
  | tar xz --strip-components=1 stemstudio-htdemucs6-pieces-main/htdemucs_6s.pieces.bin.part0
# parts 0 and 1 concatenated must hash to:
#   4df9bbbeb6c14cdd91ef7f242c0277a0098912526a9fcb8d5dbc21486d410773
```

---

## Architecture

```
static export, no server
┌────────────────────────────────────────────────────────────┐
│ React UI (client components only)                           │
├────────────────────────────────────────────────────────────┤
│ Web Workers                                                 │
│   separation.worker  HT-Demucs pieces + STFT/iSTFT          │
│   analysis.worker    chroma, key, tempo, chords             │
├────────────────────────────────────────────────────────────┤
│ Storage  IndexedDB (projects, audio, analysis, stems)       │
│          Cache Storage (model parts, piano library)         │
├────────────────────────────────────────────────────────────┤
│ Audio    stems → gain/mute/solo → master                    │
│          piano sampler → reverb → master                    │
└────────────────────────────────────────────────────────────┘
```

The only network requests the app makes are for models and samples, both pinned by hash.

---

## Measured performance

All numbers below were produced by running the code in Chromium on **2 CPU cores with no
GPU acceleration** — a floor, not a typical machine.

| Operation | Input | Time | Notes |
| --- | --- | --- | --- |
| Analysis | 2.5 min song | **2.8 s** | 0.02× real time, in a worker |
| Analysis | 16 s clip | **0.4 s** | 41× faster than real time |
| Separation | 8 s clip | **54 s** single-thread / **46.5 s** on 2 threads | RTF 5.8×, 11 MB peak JS heap |
| Separation | 12 s clip | **~35 s** inference | through the full UI, stems in the mixer |
| Piano | — | **10 ms** `baseLatency` | 126 buffers cached, 4 voices verified for a 4-note chord |
| Practice loop | 2 s chord at 75% | **2.7 s** per pass | exact 2 s ÷ 0.75; RMS 0.17 across five passes, no gap at the wrap |
| Time stretch | 4 stems × 1 s loop | **112 ms** | WSOLA, once per tempo change, not per pass |
| Touch input | 390×844 phone | **2 notes** | simultaneous touches verified via CDP events |

Separation is the slow part and it is hardware-bound. Expect roughly 5–7× faster than
real time on a CPU-only machine and substantially better with WebGPU on a real GPU. The UI
reports the backend and thread count it actually obtained, never an assumption.

---

## Accuracy

| | Result |
| --- | --- |
| Chroma | Single note resolves to **1.00** on its pitch class with ~0 leakage; triads map exactly. |
| Key | C, F, Am triads and a C–G–Am–F loop all correct; 99% confidence on real material. |
| Tempo | 72, 85, 100, 110, 128, 145, 160 BPM all within **3 BPM**. |
| Chords | C–G–Am–F recovered from a test loop; 21 of 26 segments exactly correct, the rest are one-extension substitutions (F→Fmaj7, G→G7sus4) that a template matcher genuinely hears. |

Known limits, stated rather than hidden:

- **Evenly spaced chord changes** (one chord per two beats) make the eighth-note grid
  genuinely ambiguous between 120 and 240 BPM.
- **Very clean sine-based tones** place too much energy on octave partials, which can make a
  bare major triad read as its relative minor. Real instruments have decaying harmonics and
  do not exhibit this.
- **Lyrics are aligned, not transcribed.** The app places words you supply; it has no
  speech model and does not guess at words. Pasted text is one line per bar, which is an
  approximation — use an `.lrc` for exact timing.
- **Mobile keys are small.** The keyboard narrows to three octaves on a phone, but each
  white key is about 15 px at 390 px wide. Touch, two-finger chords and slides are all
  verified working; comfortable is a different claim and not one being made.

---

## Tests

```bash
cd frontend
npm test        # 64 tests
```

Covers: sample mapping for every playable note, FFT round-trip, Demucs preprocessing layout,
model-bundle parsing and corruption detection, WAV header correctness, MIDI event parsing,
backup round-tripping and rejection paths, tempo across the musical range, key detection,
chord segmentation contiguity, and a regression fixture captured from **real** HT-Demucs
output that pins mix/stem tempo agreement.

---

## Licences

- **Grand piano samples:** Salamander Grand Piano v3 by Alexander Holm, **CC BY 3.0**,
  redistributed via `tambien/Piano` (MIT). The shipped subset is documented in
  [`frontend/public/piano/LICENSE.md`](frontend/public/piano/LICENSE.md). Attribution is
  shown in the instrument panel.
- **Stem separation:** HT-Demucs by Défossez et al. (Meta AI), **MIT**. The ONNX piece
  bundle is built and published by StemStudio.
- **ONNX Runtime Web**, **Next.js**, **React**, **Tailwind CSS** — MIT / Apache-2.0.

No instrument manufacturer's proprietary samples are used, and nothing is described as
being one.

---

## Repository layout

```
frontend/
  src/app/            one route: the studio
  src/components/
    instrument/       piano keyboard, instrument room, controls
    workspace/        studio page, stem console
  src/lib/
    analysis/         chroma, key, tempo, chords (+ worker client)
    separation/       model bundle, DSP, worker client
    piano/            sample map, GrandPiano engine
    audio/            multi-stem transport
    storage/          IndexedDB projects
    export/           WAV, MIDI, project backup
  src/workers/        separation.worker, analysis.worker
  public/piano/       sample library + manifest + licence
  public/ort/         ONNX Runtime WASM (vendored at build time)
  tests/              vitest suites + real-stem regression fixture
archive/              the previous Python backend, for reference only
docs/MIGRATION.md     the plan of record, with every measurement
```
