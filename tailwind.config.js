// Hairlines are see-through ink, so they suit every surface below them. `strength`
// gives slate-200 on white and close to slate-700 on a dark card.
const hairline = (ink, strength) => ({ opacityValue = 1 }) => `rgb(${ink} / calc(${strength} * ${opacityValue}))`;

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        verdaxis: {
          DEFAULT: '#5DADE2',
          hover: '#70C0F6',
          press: '#4394C8',
          dim: 'rgba(93,173,226,0.12)',
          dark: 'var(--text-primary)',
          // Supplier mode accent (was #4CAF50 which fails AA on dark bg)
          green: '#22D37A',
          'green-hover': '#44E78D',
          light: 'var(--bg-primary)',
          bg: 'var(--bg-primary)',
          card: 'var(--bg-card)',
          text: 'var(--text-primary)',
          border: 'var(--border-color)',
          // Menus, pickers and tooltips in dark mode: one step lighter than a card (slate-800).
          float: '#283548',
          input: 'var(--input-bg)',
          'text-muted': 'var(--text-secondary)',
        },
      },
      borderColor: {
        slate: {
          200: hairline('15 23 42', 0.12),
          700: hairline('203 213 225', 0.18),
        },
      },
      // The visible part of the window, without a phone browser's bars. A page uses the
      // small height, so it does not jump when the bars hide. The first value is for older browsers.
      height: { screen: ['100vh', '100dvh'] },
      minHeight: { screen: ['100vh', '100svh'] },
      maxWidth: {
        // About 75 characters of Lato, whose digits (the `ch` unit) are wider than its letters.
        prose: '58ch',
      },
      fontFamily: {
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
}
