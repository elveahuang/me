import eslint from '@eslint/js';
import eslintParser from '@typescript-eslint/parser';
import vuePlugin from 'eslint-plugin-vue';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import typescriptEslint from 'typescript-eslint';
import vueParser from 'vue-eslint-parser';

/** @type {import('eslint/config').Config} */
export default defineConfig(
    {
        name: 'app/ignores',
        ignores: [
            '**/node_modules/',
            '**/vendor/',
            '**/dist/',
            '**/.output/',
            '**/.nitro/',
            '**/.tanstack/',
            '**/.vinxi/',
            '**/routeTree.gen.ts',
            '**/app-icons.ts',
            '**/auto-imports.d.ts',
            '**/components.d.ts',
        ],
    },
    {
        name: 'app/js',
        extends: [eslint.configs.recommended],
        files: ['**/*.{mjs,js,cjs}'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.node,
                ...globals.es2026,
            },
        },
    },
    {
        name: 'app/vue',
        extends: [...typescriptEslint.configs.recommended, ...vuePlugin.configs['flat/essential']],
        files: ['**/*.{ts,tsx,vue}'],
        languageOptions: {
            parser: vueParser,
            parserOptions: {
                parser: eslintParser,
                ecmaFeatures: {
                    jsx: true,
                },
            },
            sourceType: 'module',
            ecmaVersion: 'latest',
            globals: {
                ...globals.es2026,
            },
        },
        rules: {
            'no-console': 'off',
            'no-debugger': 'warn',
            '@typescript-eslint/ban-types': 'off',
            '@typescript-eslint/no-explicit-any': 'warn',
            '@typescript-eslint/no-unused-vars': [
                'warn',
                {
                    argsIgnorePattern: '^_',
                    varsIgnorePattern: '^_',
                    caughtErrorsIgnorePattern: '^_',
                },
            ],
            '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports', fixStyle: 'inline-type-imports' }],
            '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': true, 'ts-nocheck': true, 'ts-expect-error': 'allow-with-description' }],
            '@typescript-eslint/no-require-imports': 'off',
            '@typescript-eslint/no-var-requires': 'off',
            '@typescript-eslint/no-unsafe-function-type': 'off',
            '@typescript-eslint/no-empty-object-type': 'off',
            '@typescript-eslint/no-unused-expressions': 'off',
            'vue/multi-word-component-names': 'off',
            'vue/require-valid-default-prop': 'off',
            'vue/no-mutating-props': 'warn',
            'vue/valid-v-for': 'error',
            'vue/no-deprecated-slot-attribute': ['error', { ignore: ['/^ion-.*$/'] }],
            'no-async-promise-executor': 'off',
        },
    },
    {
        name: 'app/env-browser',
        files: [
            'packages/mobile/src/**/*.{ts,tsx,vue}',
            'packages/webapp/src/**/*.{ts,tsx,vue}',
            'packages/commons/src/i18n/**/*.ts',
            'packages/commons/src/markdown/**/*.ts',
            'packages/commons/src/query/**/*.ts',
            'packages/commons/src/preferences/**/*.ts',
            'packages/commons/src/theme/**/*.ts',
            'packages/commons/src/upload/client.ts',
        ],
        ignores: ['packages/webapp/src/server.ts', 'packages/webapp/src/server/**/*.ts', 'packages/webapp/src/routes/api/**/*.ts'],
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.es2026,
            },
        },
    },
    {
        name: 'app/env-node',
        files: [
            'packages/webapp/src/server.ts',
            'packages/webapp/src/server/**/*.ts',
            'packages/webapp/src/routes/api/**/*.ts',
            'packages/webapp/scripts/**/*.ts',
            'packages/console/src/**/*.ts',
            'packages/webapp/drizzle.config.ts',
            'packages/mobile/capacitor.config.ts',
        ],
        languageOptions: {
            globals: {
                ...globals.node,
                ...globals.es2026,
            },
        },
    },
    {
        name: 'app/server-structured-logging',
        files: ['packages/webapp/src/server/**/*.ts', 'packages/webapp/src/routes/api/**/*.ts'],
        ignores: ['packages/webapp/src/server/db/seed.ts', 'packages/webapp/src/server/utils/logger.ts'],
        rules: {
            'no-console': 'error',
        },
    },
);
