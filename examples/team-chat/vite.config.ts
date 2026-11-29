import { teamHttpPlugin } from '#team-http-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({
  plugins: [react(), teamHttpPlugin()],
  server: {
    port: Number(process.env.PORT ?? 12050),
    allowedHosts: ['team-chat.zerospin.localhost'],
  },
  worker: { format: 'es' },
});
