import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  build: {
    target: 'es2022',
    outDir: 'renderer/dist',
    emptyOutDir: true,
    sourcemap: true,
    lib: {
      entry: path.resolve(__dirname, 'renderer/src/core-entry.ts'),
      name: 'BeepCore',
      formats: ['iife', 'cjs'],
      fileName: (format) => (format === 'cjs' ? 'beep-core.cjs' : 'beep-core.js'),
    },
  },
});
