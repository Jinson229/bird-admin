import path from 'node:path';
import js from '@eslint/js';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import boundaries from 'eslint-plugin-boundaries';
import importX from 'eslint-plugin-import-x';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export function createEslintConfig(rootDir = import.meta.dirname) {
  const tsconfigPath = path.join(rootDir, 'tsconfig.json');

  return tseslint.config(
    {
      ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'tests/fixtures/**'],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}'],
      languageOptions: {
        ecmaVersion: 2022,
        globals: {
          ...globals.browser,
          ...globals.es2022,
        },
      },
      plugins: {
        'react-hooks': reactHooks,
        'import-x': importX,
        boundaries,
      },
      settings: {
        ...importX.flatConfigs.typescript.settings,
        'import-x/resolver-next': [
          createTypeScriptImportResolver({
            project: tsconfigPath,
            alwaysTryTypes: true,
          }),
        ],
        'import/resolver': {
          typescript: {
            project: tsconfigPath,
            alwaysTryTypes: true,
          },
        },
        'boundaries/root-path': rootDir,
        'boundaries/include': ['src/**/*'],
        'boundaries/files-single-match': true,
        'boundaries/elements': [
          { type: 'ui', pattern: 'src/components/ui' },
          { type: 'common', pattern: 'src/common' },
          { type: 'module', pattern: 'src/modules/*', capture: ['moduleName'] },
          { type: 'modules-root', pattern: 'src/modules' },
          { type: 'app', pattern: 'src/app' },
          { type: 'styles', pattern: 'src/styles' },
          { type: 'src-root', pattern: 'src' },
        ],
        'boundaries/files': [
          { pattern: 'src/common/hooks/use-mobile.ts', category: 'ui-hook' },
          { pattern: 'src/modules/index.ts', category: 'module-registry' },
          { pattern: 'src/modules/*/index.ts', category: 'module-public', capture: ['moduleName'] },
          { pattern: 'src/modules/*/**/*', category: 'module-internal', capture: ['moduleName'] },
          { pattern: 'src/main.tsx', category: 'entry' },
        ],
      },
      rules: {
        ...reactHooks.configs.recommended.rules,
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
        'import-x/no-cycle': ['error', { maxDepth: 10 }],
      },
    },
    {
      files: ['src/modules/**/*.{ts,tsx}'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: [
                  '@/components/ui/pagination',
                  '@/components/ui/pagination/*',
                  '**/components/ui/pagination',
                  '**/components/ui/pagination/*',
                ],
                message:
                  '业务模块禁止直接导入底层分页原语，请统一使用 @/common/components/DataTablePagination。',
              },
            ],
          },
        ],
      },
    },
    {
      files: ['src/**/*.{ts,tsx}'],
      rules: {
        'boundaries/dependencies': [
          'error',
          {
            default: 'disallow',
            policies: [
              {
                from: { element: { type: '*' } },
                allow: [{ to: { module: { origin: 'external' } } }],
              },
              {
                from: { element: { type: 'ui' } },
                allow: [
                  { to: { element: { type: 'ui' } } },
                  { to: { file: { categories: 'ui-hook' } } },
                ],
              },
              {
                from: { element: { type: 'common' } },
                allow: [{ to: { element: { types: ['common', 'ui'] } } }],
              },
              {
                from: { file: { categories: 'module-registry' } },
                allow: [
                  { to: { file: { categories: 'module-public' } } },
                  { to: { element: { type: 'common' } } },
                ],
              },
              {
                from: { element: { type: 'module' } },
                allow: [
                  { to: { element: { types: ['common', 'ui'] } } },
                  { to: { file: { categories: 'module-public' } } },
                  {
                    to: {
                      element: {
                        type: 'module',
                        captured: { moduleName: '{{ from.element.captured.moduleName }}' },
                      },
                    },
                  },
                ],
              },
              {
                from: { element: { type: 'app' } },
                allow: [
                  { to: { element: { types: ['app', 'common', 'ui', 'styles'] } } },
                  { to: { file: { categories: 'module-registry' } } },
                ],
              },
              {
                from: { file: { categories: 'entry' } },
                allow: [{ to: { element: { types: ['app', 'common', 'ui', 'styles'] } } }],
              },
            ],
          },
        ],
      },
    }
  );
}

export default createEslintConfig();
