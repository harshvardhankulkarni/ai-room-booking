import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Builds straight into ../client, the folder Catalyst Web Client Hosting deploys.
// In dev, API + auth calls are proxied to `catalyst serve` (default port 3000).
export default defineConfig({
  plugins: [react()],
  base: '/app/',
  build: { outDir: '../client', emptyOutDir: true },
  server: {
    proxy: {
      '/server': 'http://localhost:3000',
      '/__catalyst': 'http://localhost:3000',
    },
  },
});
