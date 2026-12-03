import type { Config } from "tailwindcss";

/**
 * Soundbirdy design language.
 *
 * Reference point: high-end digital instruments (graphite chassis, engraved labels, one
 * restrained accent). Everything is expressed as tokens here so components can't drift
 * into ad-hoc colours.
 *
 *  - `ink`      graphite surfaces, dark to light
 *  - `line`     hairline borders and dividers
 *  - `paper`    text on dark surfaces
 *  - `accent`   single amber "instrument LED" accent used for active state only
 *  - `tally`    functional colours for stems (muted, never neon)
 */
const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#0a0b0d",
          900: "#101114",
          850: "#14161a",
          800: "#191b20",
          750: "#1f2228",
          700: "#262a31",
          600: "#333842",
          500: "#454b57",
        },
        line: {
          DEFAULT: "#2a2e36",
          soft: "#21252c",
          strong: "#3a404b",
        },
        paper: {
          DEFAULT: "#e8e9ec",
          muted: "#a2a7b1",
          faint: "#6f7683",
        },
        accent: {
          DEFAULT: "#d8a657",
          bright: "#e8bc74",
          dim: "#8a6a3a",
        },
        tally: {
          vocals: "#c98a86",
          drums: "#8fa6a0",
          bass: "#8f95c4",
          other: "#a6a08a",
        },
      },
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "0.9rem", letterSpacing: "0.02em" }],
        label: ["0.6875rem", { lineHeight: "1rem", letterSpacing: "0.12em" }],
      },
      borderRadius: {
        xl2: "0.875rem",
      },
      boxShadow: {
        panel: "0 1px 0 0 rgba(255,255,255,0.03) inset, 0 8px 24px -12px rgba(0,0,0,0.7)",
        key: "0 1px 0 rgba(255,255,255,0.06) inset, 0 -2px 6px rgba(0,0,0,0.35) inset",
        lift: "0 16px 40px -16px rgba(0,0,0,0.85)",
      },
      transitionTimingFunction: {
        instrument: "cubic-bezier(0.22, 0.61, 0.36, 1)",
      },
    },
  },
  plugins: [],
};

export default config;
