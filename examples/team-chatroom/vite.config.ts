import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: Number(process.env.PORT ?? 12050),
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
    proxy: {
      '^/api(?:/|$)': {
        target: 'https://api.team-chatroom.zerospin.localhost',
        changeOrigin: true,
      },
    },
  },
});
