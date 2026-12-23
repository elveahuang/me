import assert from 'node:assert/strict';
import test from 'node:test';
import { isMutationOriginAllowed } from '../src/server/utils/cors';

test('mutation origin guard allows safe methods', () => {
    assert.equal(isMutationOriginAllowed(new Request('http://localhost:3000/api/threads', { method: 'GET' })), true);
});

test('mutation origin guard allows bearer token requests without origin', () => {
    const req = new Request('http://localhost:3000/api/chat', {
        method: 'POST',
        headers: { authorization: 'Bearer test-token' },
    });
    assert.equal(isMutationOriginAllowed(req), true);
});

test('mutation origin guard rejects untrusted origin and cross-site requests', () => {
    const badOrigin = new Request('http://localhost:3000/api/chat', {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
    });
    assert.equal(isMutationOriginAllowed(badOrigin), false);

    const crossSite = new Request('http://localhost:3000/api/chat', {
        method: 'POST',
        headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(isMutationOriginAllowed(crossSite), false);
});

test('mutation origin guard allows allowlisted origin', () => {
    const req = new Request('http://localhost:3000/api/chat', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
    });
    assert.equal(isMutationOriginAllowed(req), true);
});
