import { defineConfig } from 'vitest/config';

// Tests that need the Firebase emulators. Run with `npm run test:rules`.
export default defineConfig({
  test: { include: ['tests-rules/**/*.test.ts'], testTimeout: 30_000, fileParallelism: false },
});
