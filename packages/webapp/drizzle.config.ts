import { defineConfig } from 'drizzle-kit';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const configDir: string = typeof __dirname === 'string' && __dirname ? __dirname : process.cwd();
const envPath: string = resolve(configDir, '.env');
if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
}

export default defineConfig({
    dialect: 'postgresql',
    schema: './src/server/db/schema.ts',
    out: './src/server/db/migrations',
    dbCredentials: {
        url: process.env.POSTGRES_URL!,
    },
});
