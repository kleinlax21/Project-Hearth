import { defineConfig, mergeConfig } from 'vitest/config';

export default mergeConfig(defineConfig({}), {
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    reporters: ['verbose'],
  },
});
