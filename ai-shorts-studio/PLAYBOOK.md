# The Free Pixar-Short Factory

How to make those 3D-animated couple videos on a phone, for $0, with no Blender and no credit card — and keep them consistent enough to build an audience.

Open `index.html` for the tap-to-copy version.

---

## 1. The short answer

Nobody hand-animates these. It is three moves:

1. Generate a **still image** in a Pixar style.
2. **Animate that still** into a 6–8 second clip (image-to-video).
3. Cut 4–6 clips together in a **free editor** with captions and trending audio.

The video is 20–30 seconds long. The skill is not animation — it is the **system that keeps the two characters identical** across every video.

## 2. The stack (free, phone-first, checked Dec 2026)

| Tool | Free allowance | What you use it for |
|---|---|---|
| **Google Flow** (Android app / web) | 50 credits per day, no card. One 8s Veo 3.1 Lite clip = 10 credits → **5 clips/day** | The engine: character images + image-to-video + sound |
| **Gemini app** | Free, compute-limited (refreshes ~every 5h) | Backup image lab, holding a face across images |
| **CapCut** | Free, 1080p export | Captions, beat cuts, trending audio |
| **Meta AI / Vibes** | No credits to count | Emergency "Animate" for a still, ~10s max |
| **PixVerse** | 30 credits/day (~1 short clip) | Second emergency tap, watermarked 540p |

Skip: Kling (free grant collapsed), Hailuo (3-day one-time trial), Pika / Luma / Grok (no usable free video), Sora (shut down).

**Flow specifics that matter:** Nigeria is supported. You must be 18+. Credits **do not roll over** — they reset daily, use them or lose them. Video generation may pause for non-subscribers around **2–5 PM UTC** (3–6 PM Kano), so generate in the morning or late evening. All output carries an invisible SynthID mark.

## 3. Consistency = three locks

**Lock 1 — The Look.** One reference image: both characters, front-on, waist-up, flat even studio light, plain background. Save it in Flow's **Ingredients** and attach it to everything. After day one, never generate a character from text alone.

**Lock 2 — The Style.** A ~45-word block pasted in front of every prompt, word-for-word, forever. Same words → same render → one recognisable series.

**Lock 3 — The Format.** 9:16, waist-up two-shot, golden-hour park, one bold line of text at the top, 4–6 shots, 20–30s, same audio style. Someone should recognise you with the sound off.

**The trick that fixes 80% of drift:** reference image → **still frame** → animate *that still*. Images are cheap, video is the scarce resource. Never spend 10 credits animating a face you don't like.

## 4. Pipeline (one video ≈ 45 min)

1. **Write the punchline first** (5 min). One joke or one emotional hit. Max two lines of dialogue.
2. **Build the character sheet** (once ever). Both characters, flat light, saved forever, plus a 20-word written description per character.
3. **Break into 4–6 shots** (5 min). One action and one camera angle per shot. Hook close-up → reaction → wide two-shot → the line → payoff.
4. **Make the stills** (10 min). Attach the sheet, prompt each shot as an image. Reject fast.
5. **Animate each still** (10 credits each). 6–8s, one small motion. This is your daily budget.
6. **Cut in CapCut** (10 min). Hard cuts. Trim the weak first and last half-second of every AI clip. One caption per shot. Audio at ~15% under dialogue.
7. **Loop the last frame into the first** for doubled watch time.
8. **Save every approved still** to `locked-shots/`. Shot 3 today is shot 1 next week.

## 5. Style Lock (paste first, always)

```
3D animated feature-film still, Pixar-style: stylised character design with oversized expressive eyes and visible catchlights, smooth matte skin with soft subsurface glow, chunky simplified hair strands, rounded soft features, warm cinematic rim lighting, shallow depth of field, 35mm film look, subtle grain, rich saturated warm colour grade, vertical 9:16 composition, no text, no watermark.
```

## 6. Shot still prompt

```
[STYLE LOCK]

Use the two characters from the reference image exactly — same faces, same hair, same outfits, same skin tone. Do not restyle them.

SHOT: [camera] of [who] [one small action].
SETTING: [location, time of day].
LIGHT: [warm low sun from the left, soft shadows].
MOOD: [nervous / teasing / quietly hopeful].
Background slightly out of focus. Natural, unposed body language.
```

## 7. Motion prompt (image → video)

```
Animate this exact frame. Keep the face, hair, outfit, skin tone and background identical — no morphing, no restyling, no new characters.

MOTION: [one small action — he blinks slowly, eyes flick to her, mouth curves into a small smile].
CAMERA: [slow push-in ~10% / locked off with faint handheld drift].
ENVIRONMENT: [leaves moving gently, warm light flickering].
MOOD: [quiet, warm, a little awkward].

Subtle, realistic pacing. No cuts, no zoom-out, no camera spin, no added people. 6 seconds.
```

## 8. Negative list

```
Avoid: extra fingers, fused hands, warped eyes, mismatched eye colour, plastic skin, melted face, changing hair length, changing outfit colour, extra people in frame, text, logos, watermark, distorted ears, jittery mouth, camera shake, fast motion, cuts, slow-motion.
```

## 9. Hook bank

1. "MAYBE IF…" — unfinished sentence on screen, payoff completes it.
2. Two people, one phone; he reads her screen, she locks it too late.
3. "He said 3 words. She hasn't replied in 2 hours." → her typing and deleting.
4. Same couple, three timelines: first date / one year in / the argument.
5. "POV: you finally tell her and she says…" → something devastatingly casual.
6. He rehearses the confession in the mirror; she walks in mid-sentence.
7. Her friends hype her up; she freezes the second he looks at her.
8. "Things he does that he thinks she doesn't notice" — 3 shots, no dialogue.
9. They both text each other at 2:07 AM. Neither sends it.
10. "Rate our relationship." She answers honestly. He panics.
11. The "I'm fine" that is obviously not fine. One face, one line.
12. He plans the perfect line all video; when the moment comes he says "hi" twice.

## 10. Posting routine (the part that actually grows the account)

- **Sunday:** write 7 punchlines, pick 7 hooks, 45 minutes, no generating.
- **Mon–Sat:** one video a day — stills → 5 clips → CapCut → post.
- **Daily:** spend the 5 clips in the morning (before the 2–5 PM UTC block).
- **Weekly:** find the best of your 7 and make two more in that exact format. Change one variable at a time, never two.

## 11. Reality check

- "Unlimited free" is marketing. Every hosted video model costs GPU money. What exists is a **daily allowance** — Flow's 50/day is the most generous and the only one worth building on.
- Free output is watermarked (Flow: invisible SynthID; others: visible logo) and free-tier **commercial rights are unclear**. Fine for growing an account; read the terms before taking brand money.
- Your bottleneck is credits, not talent — hence still-first.
- Don't chase new tools weekly. One engine, one pair of characters, one format, 60 days of shipping.

## 12. Fixes

| Problem | Fix |
|---|---|
| Face drifts | Attach the sheet every time; say "same face, hair, outfit as reference"; keep framing similar |
| Hands melt | Keep hands out of frame — phones, pockets, crossed arms |
| Morphing mid-clip | One action, one camera move; trim the weak first/last half-second |
| Two characters merge | Two in frame is the max; cut between close-ups instead |
| Out of credits at 8 PM | You didn't spend them; they expired. Generate in the morning |
| Looks like a game cutscene | Less camera movement, more grain, slightly desaturated greens |
| Every video feels different | You retyped the Style Lock. Copy it from a note, never retype |

---

*Free-tier numbers verified December 2026. They will change. The method outlives the tools.*

---

## Appendix — run the assembler yourself

```bash
python -m venv .venv && . .venv/bin/activate
pip install pillow imageio-ffmpeg      # ffmpeg comes bundled, nothing to install system-wide

python render.py demo/storyboard.json out.mp4
```

`demo/storyboard.json` is the edit decision list: one entry per shot with the image, duration, camera move (`zoom`, `pan`) and caption (`text`, `size`, `y`, `start`, `end`). Change the JSON, get a different cut. Then:

```bash
# optional: dub it
ffmpeg -i out.mp4 -i line1.mp3 -i line2.mp3 \
  -filter_complex "[1:a]adelay=780:all=1[a1];[2:a]adelay=4750:all=1[a2];\
[0:a][a1][a2]amix=inputs=3:normalize=0:duration=first[a]" \
  -map 0:v -map "[a]" -c:v copy -c:a aac voiced.mp4
```

The same script accepts real motion clips — drop Flow's MP4s in place of the stills and the captions, grade and timing still apply.
