import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** @type {import('prettier').Options} */
const config = {
    semi: true,
    trailingComma: 'all',
    singleQuote: true,
    printWidth: 160,
    tabWidth: 4,
    jsxSingleQuote: true,
    endOfLine: 'lf',
    plugins: [require.resolve('prettier-plugin-organize-imports'), require.resolve('prettier-plugin-tailwindcss')],
};

export default config;
