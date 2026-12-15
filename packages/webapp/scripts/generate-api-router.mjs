import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const apiRoot = join(process.cwd(), 'src/server/api');
const routesFile = join(process.cwd(), 'src/server/api-routes.ts');

const METHODS = ['get', 'post', 'patch', 'put', 'delete', 'options', 'head'];

function walk(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) out.push(...walk(full));
        else if (name.endsWith('.ts')) out.push(full);
    }
    return out;
}

const entries = [];
for (const file of walk(apiRoot)) {
    const rel = relative(apiRoot, file).split(sep).join('/');
    const noExt = rel.replace(/\.ts$/, '');
    let method = 'ALL';
    let routePart = noExt;
    for (const m of METHODS) {
        if (routePart.endsWith(`.${m}`)) {
            method = m.toUpperCase();
            routePart = routePart.slice(0, -(m.length + 1));
            break;
        }
    }
    const segments = routePart.split('/').map((seg) => {
        if (seg === 'index') return '';
        const dynamic = seg.match(/^\[(.+)\]$/);
        return dynamic ? `:${dynamic[1]}` : seg;
    });
    const path = '/api/' + segments.filter(Boolean).join('/');
    entries.push({ rel: rel.replace(/\.ts$/, ''), path, method });
}

entries.sort((a, b) => {
    const depthDiff = b.path.split('/').length - a.path.split('/').length;
    if (depthDiff !== 0) return depthDiff;
    return a.path.localeCompare(b.path) || a.method.localeCompare(b.method);
});

const lines = [];
lines.push('// 本文件由 scripts/generate-api-router.mjs 自动生成，请勿手改。');
lines.push("import type { EventHandler } from 'h3';");
lines.push('');
entries.forEach((e, i) => {
    lines.push(`import handler${i} from './api/${e.rel}';`);
});
lines.push('');
lines.push('export interface ApiRouteEntry {');
lines.push('    method: string;');
lines.push('    path: string;');
lines.push('    handler: EventHandler;');
lines.push('}');
lines.push('');
lines.push('export const API_ROUTES: ApiRouteEntry[] = [');
entries.forEach((e, i) => {
    lines.push(`    { method: ${JSON.stringify(e.method)}, path: ${JSON.stringify(e.path)}, handler: handler${i} as unknown as EventHandler },`);
});
lines.push('];');
lines.push('');

writeFileSync(routesFile, lines.join('\n'), 'utf8');
console.log(`Generated ${entries.length} API routes -> ${routesFile}`);
