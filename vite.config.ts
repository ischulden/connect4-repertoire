import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';

export default defineConfig({
  // Relative asset paths, so the build works from any folder (e.g. GitHub Pages).
  base: './',
  plugins: [preact()],
  // Listen on the local network too, so a phone on the same Wi-Fi can open it.
  server: { host: true },
  preview: { host: true },
  test: { include: ['tests/**/*.test.ts'] },
});
