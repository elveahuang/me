import { defineConfig } from 'drizzle-kit';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath: string = resolve(import.meta.dirname, '.env');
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
