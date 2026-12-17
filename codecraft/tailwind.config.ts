import type { Config } from 'tailwindcss';

const config: Config = {
  // lib/ and src/ hold class names too (syntax colors in lib/highlight.tsx, canvas helpers in src/).
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}', './src/**/*.{ts,tsx}', './hooks/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // One navy family for the whole app; `obsidian` is the same navy as the visualization board.
        obsidian: '#0b1530',
        surface: { DEFAULT: '#111e40', raised: '#182850', hover: '#203464' },
        line: { DEFAULT: '#2a3d6b', strong: '#42598f' },
        gold: { DEFAULT: '#f59e0b', soft: '#fbbf24' },
        // Light yellow: whatever a pointer variable or index cursor is pointing at right now.
        point: '#fde68a',
        ink: { DEFAULT: '#f8fafc', muted: '#c3cbd8', dim: '#aab6c9' },
        // Visualization board: navy canvas, lighter blue cards, light-blue resting arrows.
        // Gold is left for what changes in the current step, `point` for what is pointed at.
        stage: {
          board: '#0b1530', card: '#1d3057', raised: '#27407a', line: '#42598f', edge: '#7f9fdc',
          wire: '#7dd3fc', on: '#0f5c85', pointed: '#57481a', changed: '#7a4f00',
        },
        danger: '#ff7a85',
        warn: '#e8b34a',
        ok: '#6fd9a2',
        syn: {
          keyword: '#c4a7e7', type: '#7dcfff', string: '#a6d189', number: '#f2a65a',
          const: '#f2a65a', fn: '#8ab4f8', comment: '#8e9cbd', pre: '#a3b0cc',
        },
      },
      fontFamily: {
        sans: ['var(--font-stage)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      keyframes: {
        'menu-in': { from: { opacity: '0', transform: 'translateY(-4px) scale(.98)' }, to: { opacity: '1', transform: 'none' } },
        'msg-in': { from: { opacity: '0', transform: 'translateY(6px)' }, to: { opacity: '1', transform: 'none' } },
        eq: { '0%,100%': { transform: 'scaleY(.35)' }, '50%': { transform: 'scaleY(1)' } },
        flash: { from: { backgroundColor: 'rgba(245,158,11,.38)' }, to: { backgroundColor: 'rgba(245,158,11,0)' } },
        // An uninitialized value gets its first write: the dashed "?" gives way with a glow.
        init: {
          '0%': { boxShadow: '0 0 0 0 rgba(52,211,153,0)', backgroundColor: 'rgba(52,211,153,.32)' },
          '35%': { boxShadow: '0 0 0 3px rgba(52,211,153,.45)' },
          '100%': { boxShadow: '0 0 0 0 rgba(52,211,153,0)', backgroundColor: 'rgba(52,211,153,0)' },
        },
        blink: { '0%,49%': { opacity: '1' }, '50%,100%': { opacity: '0' } },
        dot: { '0%,80%,100%': { opacity: '.25' }, '40%': { opacity: '1' } },
      },
      animation: {
        'menu-in': 'menu-in .14s ease-out',
        'msg-in': 'msg-in .22s ease-out',
        eq: 'eq .9s ease-in-out infinite',
        flash: 'flash 1.3s ease-out',
        init: 'init 1.1s ease-out',
        blink: 'blink 1s steps(1) infinite',
        dot: 'dot 1.2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
export default config;
