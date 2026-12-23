import { soundor } from '@soundor/vitest';
import { defineConfig } from 'vitest/config';

// The UI's tests (`pnpm test`): its React components in Soundor's simulated
// runtime, in Node, with no plugin built and no window. Those of the build's own
// modules (tools/) run there too.
export default defineConfig({
  plugins: [soundor()],
  test: {
    environment: 'soundor',
    server: { deps: { inline: ['@soundor/components', '@soundor/icons'] } },
    setupFiles: ['src/app/__tests__/setup.ts'],
    include: ['src/**/__tests__/*.spec.{ts,tsx}', 'tools/__tests__/*.spec.ts'],
  },
});
