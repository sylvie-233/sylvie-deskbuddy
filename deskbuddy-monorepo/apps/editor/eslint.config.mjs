import react from '@deskbuddy/eslint-config/react';

export default [
  {
    ignores: ['.next/**', 'next-env.d.ts', '**/*.d.ts'],
  },
  ...react,
];
