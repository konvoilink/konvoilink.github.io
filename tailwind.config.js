/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/pwa.js", "./src/js/**/*.js"],
  darkMode: "class",
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "sans-serif"],
        mono: ["JetBrains Mono", "monospace"],
      },
      colors: {
        asphalt: {
          950: "#0e1319",
          900: "#11151c",
          800: "#1a202c",
          700: "#2d3748",
          600: "#3f4b5e",
        },
        brand: {
          orange: "#ff5500",
          amber: "#f59e0b",
          emerald: "#10b981",
        },
      },
    },
  },
};
