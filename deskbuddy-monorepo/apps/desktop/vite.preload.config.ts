import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  build: {
    rollupOptions: {
      input: path.resolve(here, 'src/preload/index.ts'),
      output: {
        format: 'cjs',
        codeSplitting: false,
        entryFileNames: 'preload.cjs',
        chunkFileNames: 'preload.cjs',
        assetFileNames: '[name].[ext]',
      },
    },
  },
});
