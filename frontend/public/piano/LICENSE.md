# Grand Piano sample library — licensing and provenance

## What this is

The Soundbirdy grand piano is built from the **Salamander Grand Piano (Version 3)** — a
multi-sampled **Yamaha C5** recorded by **Alexander Holm**.

- Source: <https://archive.org/details/SalamanderGrandPianoV3>
- Distribution used: <https://github.com/tambien/Piano> (MIT-licensed packaging by Yotam Mann)
- Licence: **Creative Commons Attribution 3.0 (CC BY 3.0)**
  <https://creativecommons.org/licenses/by/3.0/>

CC BY 3.0 permits redistribution and modification, **including commercially**, provided the
attribution below is preserved. No permission from Nord, Yamaha, Steinway, Fazioli or any
other instrument maker is required or claimed. **No proprietary Nord samples are used.**

## Attribution (required — shown in the app)

> Grand piano samples: Salamander Grand Piano v3 by Alexander Holm (CC BY 3.0),
> packaged via Tone.js Piano (MIT).

## What was modified

The Soundbirdy build is a **derived subset**, not a verbatim copy:

| Change | Detail |
| --- | --- |
| Key range | The 30 keys sampled every minor third (A0 … C8) are kept, as in the source. |
| Velocity layers | **3 of the 16** source layers are shipped (v3 soft, v8 medium, v14 hard). |
| Length | Each note is trimmed to 9 s: the full natural body and decay are kept, the long near-silent tail is dropped. |
| Encoding | Re-encoded to MP3 at 80 kbps stereo, 44.1 kHz (release samples 64 kbps). |
| Release samples | 68 damper-release samples (`rel*.mp3`) trimmed to 1.6 s. |

Shipped size: ~7.6 MB across 158 files. Everything else (pitch-shifting between sampled keys,
dynamic cross-fading, velocity curve) happens at runtime in the browser.

## Missing layers

Notes between sampled keys are produced by playback-rate shifting with a formant-corrected
compensation curve; because the source is sampled every minor third (max ±1 semitone shift),
interpolation artefacts stay inaudible.
