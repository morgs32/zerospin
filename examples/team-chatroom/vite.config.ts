import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode, command }) => {
  const settings = loadEnv(mode, process.cwd(), '');
  for (const key of [
    'CLERK_SECRET_KEY',
    'CLERK_JWT_KEY',
    'VITE_CLERK_PUBLISHABLE_KEY',
    'CLERK_AUTHORIZED_PARTIES',
    'ZEROSPIN_SYSTEM_URL',
    'ZEROSPIN_SECRET_KEY',
  ]) {
    if (settings[key] !== undefined) process.env[key] ??= settings[key];
  }
  if (mode === 'development') {
    process.env.CLERK_AUTHORIZED_PARTIES ??=
      'https://team-chatroom.zerospin.localhost';
    process.env.ZEROSPIN_SYSTEM_URL ??=
      'https://api.team-chatroom.zerospin.localhost';
    process.env.ZEROSPIN_SECRET_KEY ??= 'sk_dev';
  }
  return {
    environments: {
      ssr: { build: { rolldownOptions: { external: ['cloudflare:workers'] } } },
    },
    plugins: [
      tanstackStart({
        router: {
          routeFileIgnorePattern:
            command === 'build' ? '^\\[__dev\\]' : undefined,
        },
      }),
      react(),
    ],
    server: {
      port: Number(process.env.PORT ?? 12050),
      strictPort: true,
      allowedHosts: ['team-chatroom.zerospin.localhost'],
      fs: {
        deny: [
          '.env',
          '.env.*',
          '*.{crt,pem,key,p12,pfx,cer,der}',
          '.npmrc',
          '.yarnrc.yml',
          '**/.git/**',
          '.dev.vars',
          '.dev.vars.*',
          '**/.wrangler/**',
          '**/public-file/**',
        ],
      },
    },
    worker: { format: 'es' },
  };
});
