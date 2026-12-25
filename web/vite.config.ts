import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Inline source maps only for coverage runs (npm run coverage:e2e), so V8 data maps back to src/.
  build: { sourcemap: process.env.COVERAGE === '1' ? 'inline' : false },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3001' },
  },
});
