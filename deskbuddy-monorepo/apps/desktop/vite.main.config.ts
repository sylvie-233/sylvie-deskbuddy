import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  build: {
    lib: {
      entry: path.resolve(here, 'src/main/index.ts'),
      fileName: () => 'main.cjs',
      formats: ['cjs'],
    },
  },
});
