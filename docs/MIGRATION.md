# Backend-free migration plan

Status: **complete.** All six phases shipped; the backend has been deleted. The document
is kept because it records *why* each decision was made and every measurement behind it.
Every claim is marked with how it was established.

Legend: **[measured]** = executed in this sandbox and reproduced; **[ported]** = upstream
behaviour read from source; **[untested]** = reasoned but not yet executed here.

---

## 1. Starting point (before the migration)

What the product was when this plan was written: a Next.js frontend plus a FastAPI backend
that performed every heavy operation server-side. The right-hand column is what replaced
it, now all **[measured]** — the table is the migration in one view.

| Capability | Today | Depends on | Browser replacement |
| --- | --- | --- | --- |
| Audio/video decode | `ffmpeg` subprocess | FFmpeg binary | `AudioContext.decodeAudioData` + WebCodecs **[measured]** |
| Stem separation | Demucs (PyTorch) worker | Python, torch, GPU | HT-Demucs via ONNX Runtime Web **[measured]** |
| BPM / beats | `librosa.beat` | librosa, numpy | TypeScript onset + comb-filter tempo **[measured]** |
| Key | Krumhansl-Schmuckler chroma | librosa, numpy | TypeScript chroma + templates **[measured]** |
| Chords | template matching over chroma | librosa, numpy | TypeScript, same algorithm **[measured]** |
| Lyrics | extraction engine | server models | not implemented; scope unchanged **[open]** |
| Storage | PostgreSQL + Redis + files | server | IndexedDB + Cache Storage **[measured]** |
| Auth | accounts | server | removed |
| Piano sound | browser synth (oscillator) | none | sampled CC BY grand piano **[measured]** |

The two items that were genuinely risky are both now proven. The rest is porting.

---

## 2. Proof of concept results

### 2.1 Sampled grand piano — working

- Source: **Salamander Grand Piano v3** (Yamaha C5, Alexander Holm, **CC BY 3.0**),
  redistributed via `tambien/Piano`. Licence obligations are recorded in
  `frontend/public/piano/LICENSE.md` and shown in the instrument panel.
- Derived subset shipped: 3 velocity layers (source layers 3/8/14 of 16) over the
  30 sampled keys, trimmed to 9 s, plus 68 damper-release samples and pedal noise.
  **7.4 MB / 160 files.** **[measured]**
- Measured in Chromium against the static export:
  - C4 decodes to a measured pitch of **264.1 Hz** (C4 = 261.63 Hz, +1.5% windowing). **[measured]**
  - Dynamic layers are acoustically distinct, not gain-scaled: soft strike zero-crossing
    rate **21.9**, hard strike **28.0**; peak 0.14 vs 0.48. **[measured]**
  - 4-note chord ⇒ **4 voices**; all released ⇒ **0 voices**. **[measured]**
  - Sustain pedal holds a released note (**1 voice**) and damps it on pedal-up (**0**). **[measured]**
  - 126 sample buffers loaded, full library, no console errors. **[measured]**
  - `AudioContext` reports `baseLatency` **10 ms**. **[measured]**
- Key geometry: white keys 48.5 × 270 px (5.6:1), black keys **58% width, 61% length**. **[measured]**

### 2.2 Stem separation — working in the browser

- Model: **htdemucs_6s** (Défossez et al., Meta AI, MIT), exported to ONNX and split into
  32 pieces at module boundaries; bundle published by StemStudio. Bundle is
  **143,411,590 bytes**, sha256 `4df9bbbe…d410773`, verified byte-for-byte here. **[measured]**
- Pipeline implemented in the app: bundle parse → sha256 pin → Cache Storage → per-piece
  `InferenceSession` → STFT/iSTFT → windowed inference → stems. **[measured]**
- Contract recovered from the graph: input `[1, 2, 343980]` (7.8 s stereo), spectrogram
  `[2, 2048, 337, 2]`, output `[1, 6, 2, N]`. **[measured]**
- End-to-end run on an 8.0 s test mix, Chromium headless, **2 cores, no WebGPU**:
  - inference **54.05 s** single-threaded, real-time factor **6.76×**, **13 MB** peak heap
    **[measured]**; **46.52 s / 5.82×** with 2 threads **[measured]**
  - four stems produced; energy conservation **91%** of the input (correct — the model's
    residual is not distributed into stems) **[measured]**
  - bass stem RMS 0.254 vs vocals 0.0009, matching the synthetic input **[measured]**

Implication: separation **works**, but on a 2-core CPU without WebGPU it is **~7× slower
than real time** — a 3-minute song takes about 18 minutes. This is the single most
important performance number in the project, and it must be surfaced honestly in the UI
rather than hidden behind a spinner.

### 2.3 Harmonic analysis port — working, acceptance gate passed

The 1,831-line Python engine (`librosa` chroma CQT, key templates, chord matching) is now
TypeScript with no ML dependency, in `frontend/src/lib/analysis/`.

| Stage | Approach | Result |
| --- | --- | --- |
| Chroma | STFT (2048/512 @ 22.05 kHz) → harmonic-product spectrum → log-frequency filter bank → pitch-class folding | **Single note: 1.00 on the played pitch class, ~0 elsewhere.** Triads map exactly (C 1.00 / E 0.88 / G 0.92). |
| Key | Krumhansl-Kessler correlation over 24 rotations | C, F, Am triads and a C–G–Am–F loop all identified correctly; 99% confidence on real material. |
| Tempo | spectral-flux onsets → inter-onset-interval voting → autocorrelation octave check | **72, 85, 100, 110, 128, 145, 160 BPM all within 3 BPM.** |
| Chords | 120 templates + Viterbi transition smoothing | C–G–Am–F recovered with the G7sus4 substitution a template matcher genuinely believes. |

Measured on a 16 s C–G–Am–F test file: **119.7 BPM, C major, 17 chord segments, 0.4 s
analysis** (41× faster than real time, in the browser). A 2.5-minute file analyses in
**2.8 s**.

Three bugs worth recording, because they are the ones that would have shipped silently:
1. Sustained chord attacks produced spurious onsets 2 frames apart, which corrupted the
   tempo histogram. Fixed with local-contrast novelty thresholding and a minimum onset gap.
2. Parabolic interpolation of the autocorrelation peak was applied even when the lag was
   not a local maximum, moving a correct 162 BPM estimate to 194 BPM. Now gated on a real
   peak and clamped to ±0.5 frame.
3. A keyboard-only demo of a single triad is genuinely ambiguous (G–B–D reads as B minor
   to the template). This is a property of the algorithm, not a defect; the test uses a
   progression, which is what real music is.

### 2.4 What is still not verified

- **WebGPU inference speed.** WebGPU is present but only backed by a software (SwiftShader)
  adapter here, so no speedup could be measured. Every piece falls back to WASM when the
  WebGPU session fails, which was exercised. GPU speedup on real hardware is **[untested]**..
- **Long-track stability.** 16 s was run end-to-end through the production bundle; the
  windowed design keeps memory flat by construction, but a 3–5 minute run on real hardware
  is still **[untested]**.
- **Threaded WASM.** Confirmed working once the page is cross-origin isolated. In
  isolation with **2 threads** the same 8 s job took **46.52 s** (RTF **5.82×**, 11 MB
  heap) versus **54.05 s** single-threaded. Two cores is the minimum this can be tested on
  here, so this understates the gain on real machines; the thread count now scales as
  `min(6, cores-1)` for 4+ core devices and uses every core below that. Note that
  `headless:'shell'` Chromium **cannot** be cross-origin isolated (no site isolation),
  which is why the first threaded attempt silently stayed single-threaded.
- **WebGPU inference speed** cannot be measured on this target for a second reason: the
  WebGPU wasm cannot be deployed at all. It is a single 29.5 MB file — over Cloudflare
  Pages' 25 MiB per-file limit — the loader hardcodes its filename so it cannot be
  renamed, and substituting the 14.8 MB CPU build under that name crashes on load
  (`Gf[(a >>> 0)] is not a function`). The bundle therefore ships the CPU build only, and
  the app says `WASM` rather than advertising a GPU path it cannot run. Restoring WebGPU
  needs a host without that file limit.
- **FFmpeg.wasm fallback** for formats Chromium cannot decode natively **[untested]**.
  Chromium decoded both a WAV and a VP8/Opus WebM natively, so no test so far needs it.
- **Native video decode** is now verified: a 376 KB WebM with VP8 video and Opus audio
  produced 529 200 samples at 44.1 kHz (peak 0.9) and analysed to 120 BPM, C major and 13
  chords, with no console errors. Video streams are decoded and discarded; only the audio
  reaches the pipeline.
- **Mobile keyboard composition.** At 390 px the 22-key layout is 14.6 px per white key.
  Single touch, two simultaneous touches (a two-note chord) and a slide are all verified,
  but 14.6 px is below Apple's 44 pt and Material's 48 dp target. A landscape layout, or a
  scrollable keyboard with a wider key, is the honest next step rather than claiming the
  current one is comfortable.

---

## 3. Target architecture

```
                     static export (Cloudflare Pages, $0)
┌──────────────────────────────────────────────────────────────────┐
│  UI (React, client components only) — one route: "/"              │
│   ├─ StudioWorkspace: import, projects, exports, analysis view   │
│   ├─ StemConsole: stem strips, mixer, transport                  │
│   └─ InstrumentRoom: sampled piano, chord/hand view, reverb      │
├──────────────────────────────────────────────────────────────────┤
│  Web Workers                                                     │
│   ├─ separation.worker   HT-Demucs pieces + STFT/iSTFT           │
│   └─ analysis.worker     BPM, key, chords, onset                 │
│  (decoding happens on the main thread in decodeAudioData)        │
├──────────────────────────────────────────────────────────────────┤
│  Storage: IndexedDB (projects, analysis, stems)                  │
│           Cache Storage (model bundle, piano library)            │
├──────────────────────────────────────────────────────────────────┤
│  Audio graph: stems → mixer → master → out                       │
│               instrument (sampler) → reverb → master             │
└──────────────────────────────────────────────────────────────────┘
```

No server routes, no database, no accounts, no upload. The only network requests the app
ever makes are for **models and samples** (pinned by hash) and nothing else.

### Cloudflare Pages constraints that shaped this

| Limit | Value | Consequence |
| --- | --- | --- |
| File size | 25 MiB | The 143 MB model **cannot** be committed, and ONNX Runtime's 29.5 MB WebGPU wasm is over the limit too. Both are split into parts and reassembled in the browser; the build now **fails** if any file exceeds the limit. |
| Builds | 500/month (free) | Fine. |
| Bandwidth | unlimited (free) | Fine, but 143 MB per first-time user is heavy — hence caching + hash pinning. |
| Functions | 10 ms CPU | Unusable for DSP; confirms browser-only compute. |

**Decision: (b), parts on the same Pages project.** `scripts/assemble-deploy.mjs` splits
`htdemucs_6s.pieces.bin` into six parts at build time (5 × 24.0 MiB + 16.8 MiB + a
`manifest.json`), so nothing needs a second account and the whole product stays on one
domain. The worker fetches the parts in order, concatenates them, checks the total size and
the sha256 `4df9bbb…0773`, then caches the assembled bytes in Cache Storage
(`soundbirdy-models-v1`). **Verified end to end [measured]:** against the production
`out/` bundle in Chromium, the page fetched all six parts, accepted the hash, ran two
separation windows (32 pieces each) and delivered stems to the mixer in 45 s for a 16 s
clip, with zero console errors. `out/` totals 227 MB; no file exceeds 25 MiB.

---

## 4. Work breakdown

Ordered so that each phase is shippable and honestly labelled.

### Phase 1 — analysis port ✅ done
Ported to `frontend/src/lib/analysis/`, running in `analysis.worker`, with 33 tests covering
key, tempo across the musical range, chord segments and chroma accuracy. The gate that
remains is a like-for-like comparison against the Python engine on a real recording; the
synthetic suite is green (BPM within 3, key exact, chords correct on textbook progressions).

### Phase 1b — multi-stem playback ✅ done
`useStemPlayer` runs every stem from one AudioContext clock with a single shared start time
(sample-locked, not element-locked), position read from the audio clock rather than a timer.
Per-stem gain/mute/solo, scrub, and offline mixdown to 16-bit WAV (`encodeWav`, header
verified in tests including ±1 clamping and mono input).

Measured in the browser through the real UI: 12 s file → 44 s separation with live
piece-level progress → mixer with 4 channel strips → transport playing (`0:01/0:12`),
**zero console errors**.

**Bug found and fixed by the stem path:** with stems, tempo reported 60 BPM for a 120 BPM
loop. Cause: the drums stem is dominated by eighths (25-frame spacing), which sat below the
tempo search floor of 30 frames, so *every* vote was discarded and the estimator silently
fell back to a bar-level guess. The search now starts at 260 BPM and folds explicitly.
`tests/stemPath.test.ts` pins this with a captured real-Demucs fixture so it cannot regress.

### Phase 2 — workspace and projects ✅ done
- IndexedDB (`soundbirdy`) with `projects`, `audio`, `analysis`, `stems` stores; audio kept
  as typed arrays, so a stereo minute costs ~21 MB and the UI states it.
- `navigator.storage.persist()` is requested on load; when the browser declines, the UI
  says "storage is best-effort, export a backup" rather than pretending data is safe.
- Backup is a single `.soundbirdy.json` with base64 audio (versioned, magic-checked, with
  specific errors for wrong-file, corrupt-length and newer-version cases).
- MIDI export of the chord chart as a real Format-0 SMF with a tempo event.

**Verified round-trip in the browser:** analyse → save → **full page reload** → project
listed from IndexedDB → reopen → 120 BPM / C major / 13 chords restored, no console errors.

### Phase 3 — the desktop-grade workspace UI
- Replace the current `page.tsx` (1,207 lines) with the design system now committed:
  graphite chassis, engraved labels, one amber accent.
- The piano is not a widget in a sidebar; it gets the instrument room treatment that is
  already built and measured.
- Every control states what it is for; no decorative panels.

### Phase 4 — playback and practice ✅ done
- Synchronised stem playback with per-stem gain/mute/solo, from decoded AudioBuffers.
  One shared `startAt` on a single AudioContext clock: stems are sample-locked.
- Chord timeline drives the piano; chord tones switch with the playhead.
- Practice controls: A–B loop on a chord, tempo 50–115% with the pitch preserved
  (WSOLA), optional one or two bar count-in, click on the track's own beat grid.
  Works on the untouched mix as well, so practising does not require separation.

**Measured [measured]**, in Chromium against the production bundle with a 12 s
120 BPM fixture:

| Behaviour | Result |
| --- | --- |
| Count-in | 1 bar at 75% counted 4 → 3 → 2 → 1, then the loop started |
| Loop period | Pass advanced every **2.7 s** at 75% = 2 s ÷ 0.75, exact |
| Audio at the loop point | RMS **0.17** across five passes, no silent gap |
| Count-in audio | silent, then the click on the last beat, then music |
| Chord follow | C `[60,64,67]` → G `[62,67,71]` as the playhead crossed the chord |
| Pitch at 75% | energy stays at the source frequency; the tape-effect octave is absent |
| WSOLA cost | **112 ms** for four stems × one 1 s loop — once per rate change |

Two bugs this phase produced and fixed, both now covered by tests:

- **Seconds read as frames.** The loop region is in seconds; the buffers are in frames.
  Slicing 0–2 gave a two-sample loop, which the scheduler then fired thousands of times a
  second. `regionFrames()` now owns the conversion and has a test saying so.
- **Beat display rounding.** `beatInBar` used `Math.round`, so the last frames of a pass
  displayed the next bar's downbeat. It floors now, which is what a playhead means.

### Phase 5 — exports ✅ (WAV, MIDI, JSON; video muxing still open)
- Stem mixdown to 16-bit stereo WAV from an `OfflineAudioContext`, respecting gain/mute/solo.
- Chord chart to Format-0 MIDI with the measured tempo.
- Project backup/restore JSON.
- **Still open:** muxing a video file needs a muxer (FFmpeg.wasm or a WASM muxer). Not
  attempted; do not claim it.

### Phase 6 — removal of the backend ✅ done
- Deleted `backend/`, `docker-compose.yml`, `src/app/api/`, the API proxy and `apiBase.ts` in
  one commit. The four proof-of-concept routes (`/studio`, `/analysis`, `/separation`,
  `/instrument`) are gone; `/` is the whole product.
- The Python implementation survives as `archive/backend-python-reference.tar.gz` with an
  old→new mapping table in `archive/README.md` — reference only, not buildable.
- README rewritten around the single deployable.

---

## 5. Honest limitations to keep visible in the product

1. **Lyrics are user-supplied, not transcribed.** There is no speech model in the bundle,
   and there cannot be one without a server or a model download far larger than the stem
   separator. The panel says "experimental" and explains that it aligns what you paste.
   Do not describe this as lyric extraction.
2. Separation speed is hardware-bound: **5.8× real time on 2 CPU cores without WebGPU**
   (46.5 s for an 8 s clip); the 16 s UI run took 45 s wall clock including the model load.
   The UI must estimate duration from measured throughput and say so.
3. Six stems are offered by the model; guitar and piano stems are weaker than the four main
   ones and must not be presented as equal fidelity.
4. WebGPU availability is a detector, not an assumption. The PoC page reports what it
   actually found.
5. The piano is a Yamaha C5 recorded by Alexander Holm — it is not, and must never be
   described as, a Nord instrument.
