import { describe, expect, it } from "vitest";
import { encodeWav } from "../src/lib/audio/useStemPlayer";

/** Minimal AudioBuffer stand-in: the encoder only reads length/rate/channel data. */
function fakeBuffer(channels: Float32Array[], sampleRate: number) {
  return {
    length: channels[0].length,
    numberOfChannels: channels.length,
    sampleRate,
    getChannelData: (i: number) => channels[i],
  } as unknown as AudioBuffer;
}

describe("WAV export", () => {
  it("writes a valid 16-bit PCM header", async () => {
    const left = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const right = new Float32Array([0, -0.5, 0.5, 0.25, -0.25]);
    const blob = encodeWav(fakeBuffer([left, right], 44100));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);

    const text = (o: number, n: number) => String.fromCharCode(...bytes.subarray(o, o + n));
    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 4)).toBe("WAVE");
    expect(text(12, 4)).toBe("fmt ");
    expect(text(36, 4)).toBe("data");

    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(5 * 2 * 2); // frames * channels * 2 bytes
    expect(bytes.length).toBe(44 + 20);
    expect(view.getUint32(4, true)).toBe(36 + 20);
  });

  it("clamps samples outside ±1 instead of wrapping around", () => {
    const left = new Float32Array([2.5, -2.5]);
    const blob = encodeWav(fakeBuffer([left], 44100));
    return blob.arrayBuffer().then((buf) => {
      const view = new DataView(buf);
      expect(view.getInt16(44, true)).toBe(0x7fff);
      expect(view.getInt16(46, true)).toBe(-0x8000);
    });
  });

  it("handles mono input without fabricating a second channel", async () => {
    const blob = encodeWav(fakeBuffer([new Float32Array([0.1, 0.2])], 48000));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(48000);
  });
});
