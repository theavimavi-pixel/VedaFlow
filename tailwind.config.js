/** Production Tailwind configuration. Keep custom theme tokens in one place. */
module.exports = {
  content: ["./public/**/*.html", "./public/**/*.js", "./src/**/*.js"],
  darkMode: "class",
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "Noto Serif Devanagari", "sans-serif"],
        serif: ["Noto Serif", "Cormorant Garamond", "Noto Serif Devanagari", "serif"],
        iast: ["Noto Serif", "Georgia", "serif"],
        devanagari: ["Noto Serif Devanagari", "serif"],
        display: ["Rajdhani", "Noto Serif Devanagari", "sans-serif"]
      },
      colors: {
        parchment: {
          50: "#F4F6FF", 100: "#E8ECFF", 200: "#D3DAFB", 300: "#B4BFF2",
          700: "#2E3878", 800: "#1C2352", 900: "#0B0F2A", 950: "#050714"
        },
        saffron: {
          50: "#F3EEFF", 100: "#E7DBFF", 500: "#8B5CF6", 600: "#7C3AED", 700: "#5B21B6"
        },
        gold: { 400: "#22D3EE", 500: "#06B6D4", 600: "#0891B2" }
      },
      animation: {
        "spin-slow": "spin 18s linear infinite",
        "pulse-soft": "pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite"
      }
    }
  },
  plugins: []
};
