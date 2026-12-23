import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildChatSendInput,
    extractPlainText,
    formatBytes,
    isBulletinActive,
    matchesAgentCategory,
    parseChatSegments,
    resolveDarkClass,
} from '../src/contract/index';
import { attachmentIdOf, sanitizeMediaUrl } from '../src/contract/media';
import { isAppLocale, normalizeDefaultLocale, parseLocaleFromCookieHeader } from '../src/i18n/index';
import { buildPaginatedQueryKey, queryKeys, shouldRetryQueryError } from '../src/query/index';

test('chat: parse segments and extract plain text', () => {
    const parts = [
        { type: 'text', text: 'hello' },
        { type: 'reasoning', text: 'thinking' },
        { type: 'file', url: 'https://example.com/a.png', mediaType: 'image/png', filename: 'a.png' },
    ];
    const segments = parseChatSegments(parts as never, { attachedFileLabel: '附件' });
    assert.ok(segments.some((s) => s.kind === 'text'));
    assert.ok(segments.some((s) => s.kind === 'reasoning'));
    assert.equal(extractPlainText(parts as never), 'hello');
    assert.deepEqual(buildChatSendInput('hi', []), { parts: [{ type: 'text', text: 'hi' }] });
});

test('format: bytes and bulletin window', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(1024), '1.0 KB');
    const now = new Date().toISOString();
    assert.equal(isBulletinActive({ enabled: true, startsAt: null, endsAt: null } as never), true);
    assert.equal(isBulletinActive({ enabled: true, startsAt: now, endsAt: null } as never), true);
});

test('theme: resolveDarkClass', () => {
    assert.equal(resolveDarkClass('dark', false), true);
    assert.equal(resolveDarkClass('light', true), false);
    assert.equal(resolveDarkClass('system', true), true);
    assert.equal(resolveDarkClass('system', false), false);
});

test('types: agent category matching', () => {
    const agent = { name: '编码助手', description: '写代码' };
    assert.equal(matchesAgentCategory(agent, 'coding'), true);
    assert.equal(matchesAgentCategory(agent, 'writing'), false);
});

test('media: attachment id and sanitize media url', () => {
    assert.equal(attachmentIdOf('/api/attachments/abc/raw'), 'abc');
    assert.equal(attachmentIdOf('/api/attachments/abc/other'), null);
    assert.equal(sanitizeMediaUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeMediaUrl('//evil.com/a.png'), '');
    assert.equal(sanitizeMediaUrl('https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
    assert.equal(sanitizeMediaUrl('/api/attachments/abc/raw'), '/api/attachments/abc/raw');
});

test('i18n: locale guards and cookie parsing', () => {
    assert.equal(isAppLocale('zh-CN'), true);
    assert.equal(isAppLocale('en-US'), true);
    assert.equal(isAppLocale('en'), false);
    assert.equal(normalizeDefaultLocale(undefined), 'zh-CN');
    assert.equal(parseLocaleFromCookieHeader('a=1; app_locale=en-US'), 'en-US');
    assert.equal(parseLocaleFromCookieHeader('app_locale=fr'), null);
});

test('query: retry policy and key factories', () => {
    assert.equal(shouldRetryQueryError(0, { status: 401 }), false);
    assert.equal(shouldRetryQueryError(0, { status: 500 }), true);
    assert.equal(shouldRetryQueryError(1, { status: 500 }), false);
    assert.equal(shouldRetryQueryError(0, new DOMException('aborted', 'AbortError')), false);
    const key = buildPaginatedQueryKey(queryKeys.admin.users.all, 2, 20, { role: 'admin' });
    assert.equal(key[0], 'admin');
    assert.equal(key[3] && (key[3] as { page: number }).page, 2);
});
