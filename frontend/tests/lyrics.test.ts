import { describe, expect, it } from "vitest";
import { parseLyrics, lyricsToLrc } from "../src/lib/lyrics";

const BPM = 120; // 2 s bars in 4/4

describe("lyric parsing", () => {
  it("reads LRC timestamps exactly, including hundredths and milliseconds", () => {
    const raw = [
      "[ti:Song]",
      "[00:04.20]First line",
      "[00:06.45]Second line",
      "[00:10.500]Third line",
    ].join("\n");
    const { lines, source } = parseLyrics(raw, BPM, 4, 30);
    expect(source).toBe("lrc");
    expect(lines.map((l) => l.start)).toEqual([4.2, 6.45, 10.5]);
    expect(lines.map((l) => l.text)).toEqual(["First line", "Second line", "Third line"]);
    // Each line runs until the next one starts.
    expect(lines[0].end).toBe(6.45);
  });

  it("ignores metadata tags and blank lines", () => {
    const raw = "[ar:Someone]\n\n[00:01.00]Only line\n[by:me]";
    const { lines } = parseLyrics(raw, BPM, 4, 20);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("Only line");
  });

  it("puts plain text on bars rather than stretching it across the track", () => {
    // The bug this pins: dividing duration by line count drifts every line late.
    const { lines, source } = parseLyrics("a\nb\nc", BPM, 4, 60);
    expect(source).toBe("text");
    expect(lines.map((l) => l.start)).toEqual([0, 2, 4]);
  });

  it("handles a multi-timestamp line by taking each stamp", () => {
    const { lines } = parseLyrics("[00:01.00][00:03.00]Repeated", BPM, 4, 10);
    expect(lines.map((l) => l.start)).toEqual([1, 3]);
    expect(lines.every((l) => l.text === "Repeated")).toBe(true);
  });

  it("returns an empty, 'none' result for empty input instead of inventing lines", () => {
    expect(parseLyrics("   \n\n", BPM, 4, 30)).toEqual({ lines: [], source: "none" });
  });

  it("clamps the last line's end to the track when the track ends first", () => {
    const { lines } = parseLyrics("[00:00.50]One\n[00:01.00]Two", BPM, 4, 1.2);
    expect(lines[1].end).toBeLessThanOrEqual(1.2);
  });
});

describe("LRC export", () => {
  it("round-trips timed lines through parse and back", () => {
    const original = parseLyrics("[00:02.00]Hello\n[00:04.50]World", BPM, 4, 20);
    const lrc = lyricsToLrc(original.lines, "Song");
    expect(lrc).toContain("[ti:Song]");
    const again = parseLyrics(lrc, BPM, 4, 20);
    expect(again.lines.map((l) => l.text)).toEqual(["Hello", "World"]);
    expect(again.lines.map((l) => l.start)).toEqual([2, 4.5]);
  });
});
