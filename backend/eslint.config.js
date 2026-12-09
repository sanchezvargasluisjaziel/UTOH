import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';

export default tseslint.config(
  { ignores: ['node_modules/', 'dist/', 'coverage/'] },
  ...tseslint.configs.recommendedTypeChecked,
  security.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // Los archivos JS (configuracion y scripts .mjs) no entran al proyecto de TypeScript.
  {
    files: ['**/*.js', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  // La API no escribe en consola: se usa el registro estructurado. Los scripts si pueden.
  {
    files: ['src/**/*.ts'],
    rules: { 'no-console': 'error' },
  },
  // Estos archivos son comandos de consola: su salida es la interfaz con quien los corre.
  {
    files: ['src/db/migrar.ts', 'src/db/semillas/sembrar.ts', 'src/servidor.ts'],
    rules: { 'no-console': 'off' },
  },
);
