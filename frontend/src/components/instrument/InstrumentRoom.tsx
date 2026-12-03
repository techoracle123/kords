"use client";

import React from "react";

/**
 * InstrumentRoom — the "step into the instrument" surface.
 *
 * The rest of Soundbirdy is an analysis workspace: dense, neutral graphite. The piano gets
 * its own room: warmer light pooling on the keys, a wider sense of space, and nothing but
 * the instrument and its few controls. This deliberate contrast is what makes the piano
 * feel like a real object inside the product rather than another panel.
 */
export function InstrumentRoom({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-[18px] border border-line/80 bg-ink-950">
      {/* Pooled light from above the instrument */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(120% 78% at 50% -12%, rgba(216,166,87,0.10) 0%, rgba(216,166,87,0.035) 38%, transparent 68%)",
        }}
      />
      {/* Floor shadow beneath the keys */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-24"
        style={{ background: "linear-gradient(180deg, transparent, rgba(0,0,0,0.55))" }}
      />
      <div className="relative">{children}</div>
    </div>
  );
}

/** A small engraved readout used across the instrument panels. */
export function Readout({
  label,
  value,
  unit,
  wide = false,
}: {
  label: string;
  value: React.ReactNode;
  unit?: string;
  wide?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border border-line-soft bg-ink-950/70 px-3 py-2 ${
        wide ? "min-w-[7.5rem]" : "min-w-[5.5rem]"
      }`}
    >
      <div className="label-engraved text-[10px]">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1">
        <span className="tabular text-[15px] font-semibold leading-none text-paper">{value}</span>
        {unit && <span className="text-[10px] font-medium text-paper-faint">{unit}</span>}
      </div>
    </div>
  );
}

/** Horizontal fader styled like a hardware control. */
export function Fader({
  label,
  value,
  min = 0,
  max = 1,
  step = 0.01,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (value: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className="block w-full text-left">
      <span className="flex items-baseline justify-between">
        <span className="label-engraved">{label}</span>
        <span className="tabular text-2xs text-paper-muted">
          {format ? format(value) : `${Math.round(pct)}%`}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-ink-700 accent-accent
                   [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5
                   [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
                   [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-black/40
                   [&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:shadow"
        style={{
          background: `linear-gradient(90deg, var(--accent) ${pct}%, #262a31 ${pct}%)`,
        }}
      />
    </label>
  );
}

export default InstrumentRoom;
