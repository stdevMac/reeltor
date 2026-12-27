import createNextIntlPlugin from 'next-intl/plugin';
import { withSentryConfig } from '@sentry/nextjs';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
const skipTypecheckDuringBuild = process.env.NEXT_SKIP_TYPECHECK === '1';
const buildCpus = process.env.NEXT_BUILD_CPUS
  ? Math.max(1, Number.parseInt(process.env.NEXT_BUILD_CPUS, 10) || 1)
  : undefined;

/** @type {import('next').NextConfig} */
const config = {
  output: 'standalone',
  // Dynamic path lookups make the tracer copy the whole app directory into the
  // standalone bundle. Sources and tests are never read at runtime, and tracing
  // the previous build's cache/standalone output makes local rebuilds snowball.
  outputFileTracingExcludes: {
    '/*': [
      './src/**/*',
      './tests/**/*',
      './vitest.config.ts',
      './.env*',
      './.next/cache/**/*',
      './.next/standalone/**/*',
      './tsconfig*',
      './Dockerfile',
    ],
  },
  // Satori shapes text with a wasm file that the tracer cannot see. Without it
  // flyers, posters and video previews fail in the standalone image.
  outputFileTracingIncludes: {
    '/*': ['../../node_modules/.pnpm/harfbuzzjs@*/node_modules/harfbuzzjs/hb.wasm'],
  },
  images: {
    formats: ['image/avif', 'image/webp'],
  },
  experimental: {
    webpackMemoryOptimizations: true,
    webpackBuildWorker: true,
    memoryBasedWorkersCount: true,
    ...(buildCpus ? { cpus: buildCpus } : {}),
    optimizePackageImports: [
      '@phosphor-icons/react',
      '@phosphor-icons/react/dist/ssr',
    ],
  },
  serverExternalPackages: [
    'postgres',
    'bullmq',
    'ioredis',
    '@aws-sdk/client-s3',
    '@aws-sdk/s3-request-presigner',
    '@smithy/node-http-handler',
    'nodemailer',
    'sharp',
    'satori',
    'fluent-ffmpeg',
    'playwright',
    'playwright-core',
  ],
  eslint: { ignoreDuringBuilds: true },
  typescript: {
    ignoreBuildErrors: skipTypecheckDuringBuild,
    tsconfigPath: './tsconfig.build.json',
  },
  async redirects() {
    // Legacy / guessed URLs that crawlers and old links still request. Each
    // maps to the surface that owns the intent; locale-less targets pick up
    // their prefix from the i18n middleware.
    const legacy = [
      { from: '/blog', to: '/help' },
      { from: '/contact', to: '/help' },
      { from: '/terms-full.txt', to: '/terms' },
    ];
    return legacy.flatMap(({ from, to }) => [
      { source: from, destination: to, permanent: true },
      {
        source: `/:locale(en|es-AR|pt-BR)${from}`,
        destination: `/:locale${to}`,
        permanent: true,
      },
    ]);
  },
  async headers() {
    const appUrl = (process.env.APP_URL ?? '').trim();
    const isProdPublicHttps =
      process.env.NODE_ENV === 'production' &&
      /^https:\/\/(?!localhost(?::|\/|$)|127\.0\.0\.1(?::|\/|$)|\[::1\](?::|\/|$))/i.test(appUrl);
    const securityHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      // The inbox composer records voice notes via getUserMedia; a bare
      // microphone=() blocks that entirely. Allow same-origin only.
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
    ];
    // Let the edge reverse proxy (Caddy) own HSTS by default so local HTTP /
    // non-Caddy dev setups never pin localhost to HTTPS. Emit app-level HSTS
    // only when built explicitly for a public production HTTPS APP_URL.
    if (isProdPublicHttps) {
      securityHeaders.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains',
      });
    }
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },
  webpack: (config, { isServer }) => {
    if (process.env.NEXT_DISABLE_WEBPACK_CACHE === '1') {
      config.cache = false;
    }
    if (isServer) {
      // playwright and its transitive deps (chromium-bidi, fsevents.node)
      // break webpack when imported through workspace packages. Externalize
      // the entire playwright tree so Node resolves it at runtime instead.
      const prev = config.externals;
      config.externals = [
        ...(Array.isArray(prev) ? prev : [prev].filter(Boolean)),
        ({ request }, callback) => {
          if (/^(playwright|playwright-core|chromium-bidi|fsevents|sharp|@aws-sdk|@smithy|nodemailer)(\/|$)/.test(request)) {
            return callback(null, `commonjs ${request}`);
          }
          return callback();
        },
      ];
    }
    return config;
  },
};

// Only wrap with Sentry webpack plugin when SENTRY_AUTH_TOKEN is explicitly set
// at build time so zero-env open-source builds stay fast and completely offline.
const intlConfig = withNextIntl(config);

export default process.env.SENTRY_AUTH_TOKEN
  ? withSentryConfig(intlConfig, {
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      silent: !process.env.CI,
      widenClientFileUpload: true,
    })
  : intlConfig;
