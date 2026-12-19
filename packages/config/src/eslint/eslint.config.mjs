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
        ignores: ['**/node_modules/', '**/vendor/', '**/dist/', '**/routeTree.gen.ts', '**/app-icons.ts', '**/auto-imports.d.ts', '**/components.d.ts'],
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
                ...globals.browser,
                ...globals.es2026,
                ...globals.node,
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
);
