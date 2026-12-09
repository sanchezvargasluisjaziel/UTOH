import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global.ts'],
    // Todas las pruebas comparten la base utoh_pruebas.
    fileParallelism: false,
  },
});
