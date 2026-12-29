import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './app/**/*.{ts,tsx}',
    './src/components/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        serif: ['var(--font-serif)', 'Georgia', 'serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      // Keyframes live in app/globals.css.
      animation: {
        rise: 'rise 0.5s cubic-bezier(0.22, 1, 0.36, 1) both',
        fade: 'fade 0.3s ease-out both',
        pop: 'pop 0.32s cubic-bezier(0.22, 1, 0.36, 1) both',
        develop: 'develop 0.7s cubic-bezier(0.22, 1, 0.36, 1) both',
        tick: 'tick 0.28s cubic-bezier(0.22, 1, 0.36, 1) both',
      },
      colors: {
        // A hairline between things. A token, so each theme sets its own.
        line: 'var(--line)',
        cream: {
          50: '#fdf9f3',
          100: '#faf3e7',
          200: '#f5e6cf',
        },
        blush: {
          50: '#fdf2f5',
          100: '#fbe5ec',
          200: '#f7ccd9',
        },
        mist: {
          50: '#f0f5fb',
          100: '#e1ebf7',
          200: '#c3d7ef',
        },
      },
      // Corners are tokens (app/globals.css), so a theme can change the shape.
      borderRadius: {
        panel: 'var(--r-panel)',
        card: 'var(--r-card)',
        key: 'var(--r-key)',
        'key-sm': 'var(--r-key-sm)',
        chip: 'var(--r-chip)',
      },
      backdropBlur: {
        xs: '2px',
      },
    },
  },
  plugins: [],
};

export default config;
