#!/usr/bin/env python3
"""
render.py — assemble a vertical "Pixar-short" cut scene from still frames.

Pipeline: stills -> slow camera move (push-in / drift) -> baked captions ->
film grade + grain + vignette -> hard cuts -> 9:16 MP4.

Requires: ffmpeg (imageio-ffmpeg bundles one), Pillow.
    pip install pillow imageio-ffmpeg

Usage:
    python render.py storyboard.json out.mp4
"""
import json
import os
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def ffmpeg_bin() -> str:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def wrap(draw, text, font, max_width):
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if draw.textlength(trial, font=font) <= max_width or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def caption_png(path, text, width, height, size, y, kind):
    """Render one caption as a transparent overlay PNG."""
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype(FONT_BOLD, size)

    if kind == "hook":
        # tracked-out uppercase hook, soft shadow behind
        text = text.upper()
        bbox = d.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        x = (width - tw) / 2
        for dx, dy, blur in ((0, 6, 14), (0, 3, 8)):
            sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
            ImageDraw.Draw(sh).text((x + dx, y + dy), text, font=font, fill=(0, 0, 0, 170))
            img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(blur)))
        d.text((x, y), text, font=font, fill=(255, 255, 255, 255),
               stroke_width=2, stroke_fill=(0, 0, 0, 90))
    else:
        lines = wrap(d, text, font, width - 200)
        lh = int(size * 1.28)
        total = lh * len(lines)
        y0 = y + (0 - total) // 2 if y < 0 else y
        if y < 0:  # negative y = vertically centred block
            y0 = (height - total) // 2 + abs(y)
        for i, line in enumerate(lines):
            tw = d.textlength(line, font=font)
            x = (width - tw) / 2
            ly = y0 + i * lh
            sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
            ImageDraw.Draw(sh).text((x, ly + 5), line, font=font, fill=(0, 0, 0, 175))
            img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(10)))
            d.text((x, ly), line, font=font, fill=(255, 255, 255, 255),
                   stroke_width=3, stroke_fill=(0, 0, 0, 70))

    img.save(path)


def scrim_png(path, width, height, strength=120):
    """Top + bottom gradient so captions and platform UI never fight the image."""
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    px = img.load()
    top = int(height * 0.42)
    bottom_start = int(height * 0.80)
    for y in range(height):
        if y < top:
            a = int(strength * (1 - y / top) ** 1.4)
        elif y > bottom_start:
            a = int(strength * 0.85 * ((y - bottom_start) / (height - bottom_start)) ** 1.6)
        else:
            a = 0
        if a:
            for x in range(width):
                px[x, y] = (0, 0, 0, a)
    img.save(path)


def main():
    sb_path = sys.argv[1] if len(sys.argv) > 1 else "storyboard.json"
    out = sys.argv[2] if len(sys.argv) > 2 else "cut.mp4"
    sb = json.load(open(sb_path))
    base = os.path.dirname(os.path.abspath(sb_path))

    W, H = sb.get("width", 1080), sb.get("height", 1920)
    FPS = sb.get("fps", 30)
    shots = sb["shots"]
    tmp = tempfile.mkdtemp(prefix="cut-")

    scrim = os.path.join(tmp, "scrim.png")
    scrim_png(scrim, W, H, sb.get("scrim", 120))

    inputs, chains = [], []
    n_inputs = 0
    total = 0.0
    for i, s in enumerate(shots):
        img = s["image"] if os.path.isabs(s["image"]) else os.path.join(base, s["image"])
        dur = float(s["duration"])
        inputs += ["-loop", "1", "-t", f"{dur:.3f}", "-i", img]
        n_inputs += 1

        z0, z1 = s.get("zoom", [1.0, 1.06])
        panx, pany = s.get("pan", [0, 0])
        frames = max(1, int(dur * FPS))
        big_h = int(H * 1.6)
        big_w = int(round(big_h * W / H))
        zexpr = f"{z0}+({z1}-{z0})*on/{frames}"
        xexpr = f"(iw-iw/zoom)/2+{panx}*on"
        yexpr = f"(ih-ih/zoom)/2+{pany}*on"
        chains.append(
            f"[{i}:v]scale={big_w}:{big_h}:flags=lanczos,"
            f"zoompan=z='{zexpr}':x='{xexpr}':y='{yexpr}':d=1:s={W}x{H}:fps={FPS},"
            f"setsar=1,format=yuv420p[v{i}]"
        )
        total += dur

    n = len(shots)
    concat_in = "".join(f"[v{i}]" for i in range(n))
    chains.append(f"{concat_in}concat=n={n}:v=1:a=0[base]")

    # scrim sits right after the shot inputs
    inputs += ["-loop", "1", "-t", f"{total:.3f}", "-i", scrim]
    scrim_idx = n_inputs
    n_inputs += 1

    # caption overlays
    chains.append(f"[base][{scrim_idx}:v]overlay=0:0:format=auto[o0]")
    last = "o0"
    for i, s in enumerate(shots):
        cap = s.get("caption")
        if not cap:
            continue
        cap_png = os.path.join(tmp, f"cap{i}.png")
        caption_png(cap_png, cap["text"], W, H, cap.get("size", 62),
                    cap.get("y", 300), cap.get("kind", "sub"))
        inputs += ["-loop", "1", "-t", f"{total:.3f}", "-i", cap_png]
        idx = n_inputs
        n_inputs += 1
        st = cap.get("start", 0.0)
        en = cap.get("end", 1e9)
        fade = cap.get("fade", 0.3)
        chains.append(
            f"[{idx}:v]format=rgba,fade=in:st={st:.3f}:d={fade}:alpha=1,"
            f"fade=out:st={max(st, en - fade):.3f}:d={fade}:alpha=1[c{i}]"
        )
        chains.append(f"[{last}][c{i}]overlay=0:0:enable='between(t,{st:.3f},{en:.3f})'[o{i}]")
        last = f"o{i}"

    grade = sb.get("grade", {})
    chains.append(
        f"[{last}]eq=contrast={grade.get('contrast', 1.05)}:"
        f"saturation={grade.get('saturation', 1.06)}:"
        f"brightness={grade.get('brightness', 0.004)},"
        f"noise=alls={grade.get('grain', 5)}:allf=t+u,"
        f"vignette=PI/{grade.get('vignette', 4.6)},"
        f"fade=t=in:st=0:d=0.5,fade=t=out:st={total - 0.55:.2f}:d=0.55[vout]"
    )

    bed = sb.get("audio_bed", {})
    afilter = (
        f"anoisesrc=color=pink:r=48000:amplitude=0.5,"
        f"lowpass=f={bed.get('lowpass', 700)},"
        f"tremolo=f=0.18:d=0.55,"
        f"volume={bed.get('volume', 0.055)},"
        f"afade=t=in:d=0.8,afade=t=out:st={total - 1.0:.2f}:d=1.0,"
        f"atrim=0:{total:.3f}"
    )

    audio_idx = n_inputs
    cmd = [ffmpeg_bin(), "-y", "-hide_banner", "-loglevel", "error"] + inputs + [
        "-f", "lavfi", "-t", f"{total:.3f}", "-i", afilter,
        "-filter_complex", ";".join(chains),
        "-map", "[vout]", "-map", f"{audio_idx}:a",
        "-c:v", "libx264", "-preset", "slow", "-crf", "19",
        "-pix_fmt", "yuv420p", "-r", str(FPS),
        "-c:a", "aac", "-b:a", "160k", "-shortest",
        "-movflags", "+faststart", out,
    ]
    print("· rendering", n, "shots,", round(total, 2), "s")
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stderr[-3000:])
        sys.exit(1)
    print("· done ->", out)


if __name__ == "__main__":
    main()
