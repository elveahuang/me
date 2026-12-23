import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..', '..', '..');

function flattenKeys(source: unknown, prefix = ''): string[] {
    if (!source || typeof source !== 'object') return [];
    return Object.entries(source as Record<string, unknown>).flatMap(([key, value]) => {
        const path = prefix ? `${prefix}.${key}` : key;
        return value && typeof value === 'object' ? flattenKeys(value, path) : [path];
    });
}

function readLocaleKeys(path: string): { keys: string[]; values: Map<string, string> } {
    const text = readFileSync(path, 'utf8');
    // 去掉 `export default` 前缀，得到纯对象字面量
    const start = text.indexOf('{');
    const literal = text.slice(start).replace(/;\s*$/, '');
    // 用 Function 解析（受控的仓库内文件，不是外部输入）
    const parsed = new Function(`return (${literal});`)() as Record<string, unknown>;
    const flat = (source: unknown, prefix = ''): Map<string, string> => {
        const out = new Map<string, string>();
        for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
            const path = prefix ? `${prefix}.${key}` : key;
            if (value && typeof value === 'object') {
                for (const [k, v] of flat(value, path)) out.set(k, v);
            } else {
                out.set(path, String(value));
            }
        }
        return out;
    };
    const values = flat(parsed);
    return { keys: [...values.keys()].sort(), values };
}

test('webapp zh-CN and en-US key sets are identical with matching placeholders', () => {
    const zh = readLocaleKeys(join(root, 'packages/webapp/src/locales/zh-CN.ts'));
    const en = readLocaleKeys(join(root, 'packages/webapp/src/locales/en-US.ts'));
    assert.deepEqual(zh.keys, en.keys, 'webapp zh/en locale keys must stay in sync');
    const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of zh.keys) {
        const zhValue = zh.values.get(key) ?? '';
        const enValue = en.values.get(key) ?? '';
        assert.ok(zhValue.trim(), `zh.${key} must not be empty`);
        assert.ok(enValue.trim(), `en.${key} must not be empty`);
        assert.deepEqual(placeholders(zhValue), placeholders(enValue), `placeholder mismatch for ${key}`);
    }
});

test('mobile zh-CN and en-US key sets are identical', () => {
    const zh = readLocaleKeys(join(root, 'packages/mobile/src/locales/zh-CN.ts'));
    const en = readLocaleKeys(join(root, 'packages/mobile/src/locales/en-US.ts'));
    assert.deepEqual(zh.keys, en.keys, 'mobile zh/en locale keys must stay in sync');
});
