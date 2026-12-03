#!/usr/bin/env python3
"""
arena_motion.py — generate real motion for still frames, inside Arena.

No video model. Every frame is synthesised here with numpy:
  · sub-pixel camera: push-in, drift, handheld float
  · depth-ramped parallax sway, so foliage breathes and the subject holds
  · drifting bokeh + dust particles at real depth-of-field sizes
  · light flicker and exposure breathing (sun through leaves)
  · captions and scrim composited per frame (exact timing, no filter tricks)
  · film grade, grain, vignette in ffmpeg
  · ambient bed + voiced dialogue mixed to the frame clock

Usage: python arena_motion.py storyboard.json out.mp4
"""
import json
import math
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image

from render import caption_png, ffmpeg_bin, scrim_png


# ---------------------------------------------------------------- source prep
def load_src(path, out_w, out_h, overscan=1.30):
    sw, sh = int(out_w * overscan), int(out_h * overscan)
    im = Image.open(path).convert("RGB")
    tw, th = im.width, int(round(im.width * out_h / out_w))
    if th > im.height:
        th, tw = im.height, int(round(im.height * out_w / out_h))
    left, top = (im.width - tw) // 2, (im.height - th) // 2
    im = im.crop((left, top, left + tw, top + th)).resize((sw, sh), Image.LANCZOS)
    return np.asarray(im, dtype=np.float32) / 255.0


def sample(src, sx, sy):
    """Bilinear gather with edge clamp."""
    h, w = src.shape[:2]
    sx = np.clip(sx, 0, w - 1.001)
    sy = np.clip(sy, 0, h - 1.001)
    x0, y0 = sx.astype(np.int32), sy.astype(np.int32)
    fx, fy = (sx - x0)[..., None], (sy - y0)[..., None]
    x1, y1 = np.minimum(x0 + 1, w - 1), np.minimum(y0 + 1, h - 1)
    top = src[y0, x0] * (1 - fx) + src[y0, x1] * fx
    bot = src[y1, x0] * (1 - fx) + src[y1, x1] * fx
    return top * (1 - fy) + bot * fy


# ------------------------------------------------------------------- overlays
def load_overlay(path):
    """Load an RGBA overlay PNG cropped to its visible box: (rgb, alpha, x, y)."""
    im = Image.open(path).convert("RGBA")
    box = im.getbbox()
    if box is None:
        return None
    im = im.crop(box)
    a = np.asarray(im.getchannel("A"), dtype=np.float32)[..., None] / 255.0
    rgb = np.asarray(im.convert("RGB"), dtype=np.float32) / 255.0
    return (rgb, a, box[0], box[1])


def composite(frame, ov, amount):
    if ov is None or amount <= 0.002:
        return frame
    rgb, a, x0, y0 = ov
    h, w = a.shape[:2]
    fh, fw = frame.shape[:2]
    x1, y1 = min(fw, x0 + w), min(fh, y0 + h)
    if x1 <= x0 or y1 <= y0:
        return frame
    aa = a[:y1 - y0, :x1 - x0] * amount
    sub = frame[y0:y1, x0:x1]
    frame[y0:y1, x0:x1] = sub * (1 - aa) + rgb[:y1 - y0, :x1 - x0] * aa
    return frame


# ----------------------------------------------------------------- particles
_KERNELS = {}


def kernel(r_px):
    r = max(2, int(r_px))
    if r not in _KERNELS:
        y, x = np.mgrid[-r:r + 1, -r:r + 1]
        d = np.sqrt(x * x + y * y) / r
        _KERNELS[r] = (np.clip(1 - d, 0, 1) ** 2.2).astype(np.float32)
    return _KERNELS[r]


def make_particles(rng, n=26):
    return [{
        "x": rng.uniform(-0.1, 1.1), "y": rng.uniform(-0.1, 1.1),
        "r": rng.uniform(0.006, 0.030),
        "vx": rng.uniform(0.004, 0.018) * rng.choice([-1, 1]),
        "vy": rng.uniform(-0.010, 0.004),
        "ph": rng.uniform(0, 6.28), "warm": rng.uniform(0.55, 1.0),
        "life": rng.uniform(0.35, 1.0),
    } for _ in range(n)]


def add_particles(frame, parts, t, out_w, out_h, strength=0.55):
    for p in parts:
        x = (p["x"] + p["vx"] * t) % 1.2 - 0.1
        y = (p["y"] + p["vy"] * t) % 1.2 - 0.1
        tw = 0.55 + 0.45 * math.sin(t * 1.7 + p["ph"])
        amp = strength * p["life"] * tw * (0.35 + 0.65 * p["r"] / 0.03)
        if amp <= 0.01:
            continue
        k = kernel(p["r"] * out_h) * amp
        cx, cy = int(x * out_w), int(y * out_h)
        h, w = k.shape
        y0, x0 = cy - h // 2, cx - w // 2
        ys0, xs0 = max(0, y0), max(0, x0)
        ys1, xs1 = min(out_h, y0 + h), min(out_w, x0 + w)
        if ys1 <= ys0 or xs1 <= xs0:
            continue
        kk = k[ys0 - y0:ys1 - y0, xs0 - x0:xs1 - x0][..., None]
        frame[ys0:ys1, xs0:xs1] += kk * np.array(
            [1.0, 0.86 * p["warm"] + 0.14, 0.62 * p["warm"] + 0.18], dtype=np.float32)
    return frame


# ---------------------------------------------------------------- shot render
def fade_amount(t, st, en, fade):
    if t < st or t > en:
        return 0.0
    a_in = min(1.0, (t - st) / max(fade, 1e-3))
    a_out = min(1.0, max(0.0, (en - t) / max(fade, 1e-3)))
    return float(min(a_in, a_out))


def main():
    sb_path = sys.argv[1] if len(sys.argv) > 1 else "storyboard.json"
    out = sys.argv[2] if len(sys.argv) > 2 else "cut-motion.mp4"
    sb = json.load(open(sb_path))
    base = os.path.dirname(os.path.abspath(sb_path))

    W, H = sb.get("width", 1080), sb.get("height", 1920)
    FPS = sb.get("fps", 30)
    shots = sb["shots"]
    total = sum(float(s["duration"]) for s in shots)
    tmp = tempfile.mkdtemp(prefix="motion-")

    # ---- overlays: scrim + one caption per shot, all composited in numpy
    scrim_path = os.path.join(tmp, "scrim.png")
    scrim_png(scrim_path, W, H, sb.get("scrim", 120))
    scrim = load_overlay(scrim_path)

    captions, clock = [], 0.0
    for i, s in enumerate(shots):
        dur = float(s["duration"])
        cap = s.get("caption")
        if cap:
            cp = os.path.join(tmp, f"cap{i}.png")
            caption_png(cp, cap["text"], W, H, cap.get("size", 74),
                        cap.get("y", 300), cap.get("kind", "sub"))
            st = float(cap.get("start", clock + 0.35))
            en = float(cap.get("end", clock + dur - 0.1))
            captions.append((load_overlay(cp), st, en, float(cap.get("fade", 0.3))))
        clock += dur

    # ---- audio graph: ambient bed + delayed voice lines
    inputs, ach = [], []
    n_in = 1  # 0 = rawvideo pipe
    vo_specs = sb.get("vo", [])
    for j, v in enumerate(vo_specs):
        p = v["file"] if os.path.isabs(v["file"]) else os.path.join(base, v["file"])
        inputs += ["-i", p]
        ms = int(float(v.get("start", 0)) * 1000)
        ach.append(f"[{n_in}:a]highpass=f=95,adelay={ms}:all=1,volume={v.get('gain', 1.6)}[a{j}]")
        n_in += 1

    bed = sb.get("audio_bed", {})
    inputs += ["-f", "lavfi", "-t", f"{total:.3f}", "-i",
               f"anoisesrc=color=pink:r=48000:amplitude=0.5,lowpass=f={bed.get('lowpass', 700)},"
               f"tremolo=f=0.18:d=0.55,volume={bed.get('volume', 0.05)},"
               f"afade=t=in:d=0.8,afade=t=out:st={total - 1.0:.2f}:d=1.0"]
    bed_in, n_in = n_in, n_in + 1

    mix = f"[{bed_in}:a]" + "".join(f"[a{j}]" for j in range(len(vo_specs)))
    ach.append(f"{mix}amix=inputs={1 + len(vo_specs)}:normalize=0:duration=first,"
               f"alimiter=limit=0.95[aout]")

    g = sb.get("grade", {})
    vch = (f"[0:v]eq=contrast={g.get('contrast', 1.05)}:saturation={g.get('saturation', 1.06)}:"
           f"brightness={g.get('brightness', 0.004)},noise=alls={g.get('grain', 5)}:allf=t+u,"
           f"fade=t=in:st=0:d=0.5,"
           f"fade=t=out:st={total - 0.55:.2f}:d=0.55[vout]")

    cmd = [ffmpeg_bin(), "-y", "-hide_banner", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-"]
    cmd += inputs
    cmd += ["-filter_complex", ";".join(ach + [vch]),
            "-map", "[vout]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p",
            "-r", str(FPS), "-c:a", "aac", "-b:a", "192k", "-shortest",
            "-movflags", "+faststart", out]

    print(f"· {len(shots)} shots · {total:.2f}s · {W}x{H} @{FPS} · {len(captions)} captions")
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    ys = np.arange(H, dtype=np.float32)[:, None]
    xs = np.arange(W, dtype=np.float32)[None, :]
    # vignette computed here so it darkens the image, never the captions
    vg = float(g.get("vignette_px", 0.46))
    ry = (np.arange(H, dtype=np.float32) - H / 2) / (H / 2)
    rx = (np.arange(W, dtype=np.float32) - W / 2) / (W / 2)
    rad = np.sqrt((rx[None, :] * 0.78) ** 2 + (ry[:, None] * 1.0) ** 2)
    vig = np.clip(1.0 - vg * np.clip(rad - 0.35, 0, None) ** 2.1, 0, 1)[..., None].astype(np.float32)
    depth = (np.clip((H * 0.92 - ys) / (H * 0.92), 0, 1) ** 1.6) * np.ones_like(xs)
    written = 0
    t_global = 0.0

    for i, s in enumerate(shots):
        dur = float(s["duration"])
        src = load_src(s["image"] if os.path.isabs(s["image"]) else os.path.join(base, s["image"]), W, H)
        n = max(1, int(round(dur * FPS)))
        z0, z1 = s.get("zoom", [1.0, 1.06])
        px, py = s.get("pan", [0, 0])
        sway = s.get("sway", 1.0)
        dust = s.get("dust", 0.55)
        seed = i * 7 + 3
        parts = make_particles(np.random.default_rng(seed))
        step_w, step_h = src.shape[1] / W, src.shape[0] / H
        cx0, cy0 = src.shape[1] / 2.0, src.shape[0] / 2.0

        for f in range(n):
            u = f / max(1, n - 1)
            t = t_global + f / FPS
            z = z0 + (z1 - z0) * u
            cx = cx0 + px * u + 1.6 * math.sin(t * 1.3 + seed) + 0.9 * math.sin(t * 2.7 + seed * 2)
            cy = cy0 + py * u + 1.2 * math.sin(t * 1.1 + seed * 3) + 0.7 * math.sin(t * 3.1)
            s_amp = sway * 4.2 * (0.70 * np.sin(t * 0.55 + ys * 0.0052)
                                 + 0.30 * np.sin(t * 0.92 + ys * 0.0098))
            sx = cx + (xs - W / 2.0) * (step_w / z) + (s_amp * depth) * step_w
            sy = cy + (ys - H / 2.0) * (step_h / z)
            frame = sample(src, np.broadcast_to(sx, (H, W)), np.broadcast_to(sy, (H, W)))

            add_particles(frame, parts, t, W, H, dust)
            fl = 1.0 + 0.016 * math.sin(t * 2.3 + seed) + 0.010 * math.sin(t * 5.1)
            frame *= fl
            frame[..., 0] *= 1.0 + 0.010 * math.sin(t * 1.7 + 1.0)
            frame[..., 2] *= 1.0 - 0.012 * math.sin(t * 1.7 + 1.0)

            frame *= vig
            np.clip(frame, 0.0, 1.0, out=frame)
            composite(frame, scrim, 1.0)
            for ov, st, en, fd in captions:
                composite(frame, ov, fade_amount(t, st, en, fd))

            if os.environ.get("DUMPFRAME") and written == int(os.environ["DUMPFRAME"]):
                Image.fromarray((np.clip(frame, 0, 1) * 255).astype(np.uint8)).save("/tmp/dump_x.png")
                print("   dumped frame", written, "caption count", len(captions))
            proc.stdin.write((frame * 255).astype(np.uint8).tobytes())
            written += 1
        t_global += dur
        print(f"  shot {i + 1}/{len(shots)} — {written} frames")

    proc.stdin.close()
    if proc.wait() != 0:
        print("ffmpeg failed")
        sys.exit(1)
    print("· done ->", out)


if __name__ == "__main__":
    main()
