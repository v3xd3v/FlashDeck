/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "Segoe UI", "system-ui", "-apple-system", "sans-serif"],
        mono: ["JetBrains Mono", "Cascadia Code", "SF Mono", "ui-monospace", "monospace"],
      },
      colors: {
        bg: {
          DEFAULT: "#0c0c0e",
          subtle: "#111114",
          elevated: "#18181b",
          hover: "#202024",
        },
        line: {
          DEFAULT: "#222226",
          strong: "#323238",
        },
      },
    },
  },
  plugins: [],
};
