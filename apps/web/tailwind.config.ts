import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx,mdx}'],
  theme: {
    extend: {
      screens: {
        // Height gate for optional sidebar furniture (credits card). Below
        // this the nav itself already needs scrolling on a 13" laptop.
        tall: { raw: '(min-height: 960px)' },
      },
      colors: {
        // Off-black surface tokens — registered here so Tailwind's opacity
        // modifier (bg-canvas/90, etc.) generates correct translucent values.
        // The hex values match the @layer utilities block in globals.css.
        canvas: '#0a0a0a',
        surface: '#111111',
        'surface-elevated': '#161616',
        // Tailwind's neutral-500 (#737373) lands at 4.0–4.2:1 on the canvas and
        // surface tones — just under WCAG AA for the ~300 secondary-text usages
        // across the app. Lifting the token keeps the hierarchy (400 → 500 → 600)
        // while every neutral-500 label clears 4.5:1 on backgrounds up to #1a1a1a.
        neutral: {
          500: '#8a8a8a',
        },
        // Single accent. Warm, desaturated gold. The only chromatic color in the system.
        sand: {
          50: '#FAF3E3',
          100: '#F3E4BF',
          200: '#E7CC8B',
          300: '#D6B062',
          400: '#BF9442',
          500: '#9C772F',
          600: '#76591F',
          700: '#503C12',
          800: '#2E2208',
          900: '#171003',
        },
      },
      fontFamily: {
        sans: ['var(--font-geist-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-geist-mono)', 'ui-monospace', 'monospace'],
        display: ['var(--font-fraunces)', 'Georgia', 'serif'],
      },
      letterSpacing: {
        tightest: '-0.04em',
      },
      keyframes: {
        fadeInUp: {
          '0%': { opacity: '0', transform: 'translateY(16px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        fadeInScale: {
          '0%': { opacity: '0', transform: 'scale(0.8)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        // Progress bar for the WhatsApp pair "asking the server" state.
        // Moves a short fill across the bar so it reads as activity
        // without claiming a determinate %.
        progressSlide: {
          '0%': { transform: 'translateX(-100%)' },
          '50%': { transform: 'translateX(200%)' },
          '100%': { transform: 'translateX(-100%)' },
        },
        // Three sequential dots — fade in/out so the "loading…"
        // indicator has motion without being noisy. Each dot's
        // animation is offset 33% by the keyframe phase.
        ellipsis1: {
          '0%, 100%': { opacity: '0.2' },
          '20%, 80%': { opacity: '1' },
        },
        ellipsis2: {
          '0%, 100%': { opacity: '0.2' },
          '40%, 80%': { opacity: '1' },
        },
        ellipsis3: {
          '0%, 100%': { opacity: '0.2' },
          '60%, 80%': { opacity: '1' },
        },
      },
      animation: {
        'fade-in-up': 'fadeInUp 0.5s ease-out forwards',
        'fade-in-scale': 'fadeInScale 0.5s ease-out forwards',
        shimmer: 'shimmer 2.4s linear infinite',
        'progress-slide': 'progressSlide 2.4s ease-in-out infinite',
        'ellipsis-1': 'ellipsis1 1.4s ease-in-out infinite',
        'ellipsis-2': 'ellipsis2 1.4s ease-in-out infinite',
        'ellipsis-3': 'ellipsis3 1.4s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;
