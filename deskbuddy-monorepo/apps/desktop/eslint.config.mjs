import base from '@deskbuddy/eslint-config/base';
import react from '@deskbuddy/eslint-config/react';

export default [
  { ignores: ['.vite/**', 'out/**', '**/*.d.ts'] },
  ...base,
  ...react,
];
