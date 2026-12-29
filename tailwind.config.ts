import type { Config } from 'tailwindcss';

/**
 * A colour scale that reads its values from CSS variables (app/globals.css),
 * so every existing colour class follows the theme without a `dark:` twin.
 */
const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
const themed = (name: string): Record<string, string> =>
  Object.fromEntries(STEPS.map((step) => [step, `rgb(var(--c-${name}-${step}) / <alpha-value>)`]));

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
        // `white` is a surface and `black` is ink: both follow the theme.
        white: 'rgb(var(--c-white) / <alpha-value>)',
        black: 'rgb(var(--c-black) / <alpha-value>)',
        // The literal ones, for text and scrims that sit over a picture.
        snow: '#ffffff',
        night: '#000000',
        stone: themed('stone'),
        amber: themed('amber'),
        red: themed('red'),
        emerald: themed('emerald'),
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
