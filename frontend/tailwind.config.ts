import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        studio: {
          950: "#090b10",
          900: "#0f131c",
          850: "#141a26",
          800: "#1b2232",
          700: "#283248",
        },
      },
    },
  },
  plugins: [],
};

export default config;
