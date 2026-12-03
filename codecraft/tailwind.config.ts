import type { Config } from 'tailwindcss';

const config: Config = {
  // lib/ and src/ hold class names too (syntax colors in lib/highlight.tsx, canvas helpers in src/).
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}', './src/**/*.{ts,tsx}', './hooks/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#0d0f12',
        surface: { DEFAULT: '#16191e', raised: '#1b1f26', hover: '#1f242c' },
        line: { DEFAULT: '#222731', strong: '#2f3643' },
        gold: { DEFAULT: '#f59e0b', soft: '#fbbf24' },
        // Light yellow: whatever a pointer variable or index cursor is pointing at right now.
        point: '#fde68a',
        ink: { DEFAULT: '#e6e8eb', muted: '#9199a6', dim: '#5f6978' },
        danger: '#f0616d',
        warn: '#e8b34a',
        ok: '#5ec28f',
        syn: {
          keyword: '#c4a7e7', type: '#7dcfff', string: '#a6d189', number: '#f2a65a',
          const: '#f2a65a', fn: '#8ab4f8', comment: '#5f6978', pre: '#8b95a5',
        },
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      keyframes: {
        'menu-in': { from: { opacity: '0', transform: 'translateY(-4px) scale(.98)' }, to: { opacity: '1', transform: 'none' } },
        'msg-in': { from: { opacity: '0', transform: 'translateY(6px)' }, to: { opacity: '1', transform: 'none' } },
        eq: { '0%,100%': { transform: 'scaleY(.35)' }, '50%': { transform: 'scaleY(1)' } },
        flash: { from: { backgroundColor: 'rgba(245,158,11,.38)' }, to: { backgroundColor: 'rgba(245,158,11,0)' } },
        blink: { '0%,49%': { opacity: '1' }, '50%,100%': { opacity: '0' } },
        dot: { '0%,80%,100%': { opacity: '.25' }, '40%': { opacity: '1' } },
      },
      animation: {
        'menu-in': 'menu-in .14s ease-out',
        'msg-in': 'msg-in .22s ease-out',
        eq: 'eq .9s ease-in-out infinite',
        flash: 'flash 1.3s ease-out',
        blink: 'blink 1s steps(1) infinite',
        dot: 'dot 1.2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
export default config;
