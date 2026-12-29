import { defineConfig } from 'vitest/config';
import { reuseModules, timeouts } from '../../vitest.shared.ts';

export default defineConfig({
  test: {
    ...timeouts,
    ...reuseModules,
    provide: { extendedSession: process.env.EXTENDED_SESSION_TEST === '1' },
  },
});
