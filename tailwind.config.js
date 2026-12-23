/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      // Tailwind 3 solo trae opacidades de 5 en 5: con otra (bg-x/97) el fondo no se genera y queda transparente
      opacity: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, String(i / 100)])),
      colors: {
        cad: {
          dark: '#12161f',
          surface: '#1a202c',
          panel: '#232d3f',
          accent: '#00e5ff',
          warning: '#ffb300',
          danger: '#ff1744',
          success: '#00e676'
        }
      }
    },
  },
  plugins: [],
}
