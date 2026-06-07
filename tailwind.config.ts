import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#0d0f0e",
        panel: "#161918",
        seam: "#242927",
        bone: "#e8e6df",
        ash: "#8a918c",
        amber: { DEFAULT: "#f5a623", dim: "#b87d1a" },
        moss: "#5fb878",
        rust: "#e05d44",
        steel: "#6f9bd1",
      },
      fontFamily: {
        display: ["var(--font-display)", "sans-serif"],
        mono: ["var(--font-mono)", "monospace"],
      },
    },
  },
  plugins: [],
};
export default config;
