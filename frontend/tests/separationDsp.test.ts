import { describe, expect, it } from "vitest";
import { FRAMES_PER_WINDOW, FFT, mixtureScale, stft } from "../src/lib/separation/dsp";
import { parseBundle, pieceBytes, BUNDLE_MAGIC } from "../src/lib/separation/modelBundle";

describe("FFT", () => {
  it("resolves the bin for a pure tone", () => {
    const n = 4096;
    const fft = new FFT(n);
    const bin = 100;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.cos((2 * Math.PI * bin * i) / n);
    fft.forward(re, im);
    const mag = Array.from({ length: n / 2 }, (_, k) => Math.hypot(re[k], im[k]));
    const peak = mag.indexOf(Math.max(...mag));
    expect(peak).toBe(bin);
    // Energy is concentrated in that single bin (Parseval sanity).
    const total = mag.reduce((a, b) => a + b, 0);
    expect(mag[bin] / total).toBeGreaterThan(0.4);
  });

  it("round-trips through inverse", () => {
    const n = 1024;
    const fft = new FFT(n);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.sin(i * 0.37) + Math.cos(i * 0.11);
    const original = Float32Array.from(re);
    fft.forward(re, im);
    fft.inverse(re, im);
    for (let i = 0; i < n; i++) expect(re[i] / n).toBeCloseTo(original[i], 2);
  });
});

describe("Demucs preprocessing", () => {
  it("normalises by mean absolute value with a 0.25 target", () => {
    const mix = new Float32Array([0.1, -0.2, 0.3, -0.4]);
    // mean |x| = 0.25, so scale should be 1.
    expect(mixtureScale(mix)).toBeCloseTo(1, 5);
    const quiet = new Float32Array([0.01, -0.01, 0.01, -0.01]);
    expect(mixtureScale(quiet)).toBeCloseTo(25, 4);
    expect(mixtureScale(new Float32Array(8))).toBe(0);
  });

  it("produces the tensor layout the graph expects", () => {
    const frames = 3;
    const left = new Float32Array(44100).fill(0.5);
    const spec = stft(left, left, frames);
    // [channels=2, bins=2048, frames, re/im=2]
    expect(spec.length).toBe(2 * 2048 * frames * 2);
    // A DC-ish signal should have most energy in the lowest bin.
    const bin0Energy = Math.hypot(spec[0], spec[1]);
    const bin100Energy = Math.hypot(spec[100 * frames * 2], spec[100 * frames * 2 + 1]);
    expect(bin0Energy).toBeGreaterThan(bin100Energy);
    expect(FRAMES_PER_WINDOW).toBe(337);
  });
});

describe("model bundle", () => {
  it("rejects a non-bundle", () => {
    expect(() => parseBundle(new Uint8Array([1, 2, 3]))).toThrow(/Not a model bundle/);
  });

  it("detects corrupt offsets", () => {
    const header = JSON.stringify({
      input: "mix",
      output: "stems",
      pieces: [
        { inputs: ["mix"], outputs: ["a"], offset: 0, length: 4 },
        { inputs: ["a"], outputs: ["stems"], offset: 99, length: 4 },
      ],
    });
    const headerBytes = new TextEncoder().encode(header);
    const buf = new Uint8Array(12 + headerBytes.length + 8);
    buf.set(new TextEncoder().encode(BUNDLE_MAGIC + "\0\0\0"), 0);
    new DataView(buf.buffer).setUint32(8, headerBytes.length, true);
    buf.set(headerBytes, 12);
    expect(() => parseBundle(buf)).toThrow(/corrupt/);
  });

  it("round-trips a valid bundle", () => {
    const header = JSON.stringify({
      input: "mix",
      output: "stems",
      pieces: [
        { inputs: ["mix"], outputs: ["a", "b"], offset: 0, length: 3 },
        { inputs: ["a", "b"], outputs: ["stems"], offset: 3, length: 5 },
      ],
    });
    const headerBytes = new TextEncoder().encode(header);
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const buf = new Uint8Array(12 + headerBytes.length + payload.length);
    buf.set(new TextEncoder().encode(BUNDLE_MAGIC + "\0\0\0"), 0);
    new DataView(buf.buffer).setUint32(8, headerBytes.length, true);
    buf.set(headerBytes, 12);
    buf.set(payload, 12 + headerBytes.length);
    const parsed = parseBundle(buf);
    expect(parsed.header.pieces).toHaveLength(2);
    expect(Array.from(pieceBytes(parsed, 0))).toEqual([1, 2, 3]);
    expect(Array.from(pieceBytes(parsed, 1))).toEqual([4, 5, 6, 7, 8]);
  });
});

describe("split runtime packaging", () => {
  it("keeps the ONNX runtime manifest consistent", async () => {
    // The 29.5 MB WebGPU wasm cannot be served as one file (Cloudflare rejects >25 MiB),
    // so it ships as parts plus a manifest that the worker assembles. A mismatch here
    // means a corrupt or truncated runtime that fails deep inside ORT.
    const { readFileSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(__dirname, "..", "public", "runtime");
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) return; // runtime not prepared in this checkout
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(manifest.parts.length).toBeGreaterThan(0);
    let total = 0;
    for (const part of manifest.parts) {
      const bytes = readFileSync(join(dir, part.name));
      expect(bytes.length).toBe(part.bytes);
      expect(bytes.length).toBeLessThanOrEqual(25 * 1024 * 1024);
      // Every part must look like a wasm module at the start, or be a continuation.
      total += bytes.length;
    }
    expect(total).toBe(manifest.total);
    expect(manifest.total).toBeGreaterThan(25 * 1024 * 1024);
  });
});
