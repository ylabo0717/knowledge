import { defineConfig } from 'vitest/config';
import { timeouts } from '../../vitest.shared.ts';

export default defineConfig({ test: timeouts });
