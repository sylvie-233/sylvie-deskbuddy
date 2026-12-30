import base from '@deskbuddy/eslint-config/base';

export default [
  {
    ignores: ['apps/**', 'packages/**', 'plugins/**', '**/node_modules/**'],
  },
  ...base,
];
