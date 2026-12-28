import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cleanPhone, needsPhone, suggestPhone, callPhone, phoneGrace } from '../phone.js';

test('spaces and dashes are taken out of a Thai number', () => {
    assert.equal(cleanPhone('080-000-0001'), '0800000001');
    assert.equal(cleanPhone(' 080 000 0001 '), '0800000001');
    assert.equal(cleanPhone('080\u2013000\u20130001'), '0800000001');
    assert.equal(cleanPhone('02-000-0001'), '020000001');
});

test('anything else is refused', () => {
    for (const bad of ['', null, undefined, '-', '1800000001', '08000000', '08000000011', '+66800000001',
        '080000000a', '0800000001 0800000002', 800000001, 'EMP-001', {}, ['0800000001']]) {
        assert.equal(cleanPhone(bad), '', String(bad));
    }
});

test('asks when the number is missing or malformed, not when it is there', () => {
    assert.equal(needsPhone({}), true);
    assert.equal(needsPhone({ phone: '' }), true);
    assert.equal(needsPhone({ phone: '0800' }), true);
    assert.equal(needsPhone({ empId: '0800000001' }), true); // registered, not confirmed yet
    assert.equal(needsPhone({ phone: '0800000001' }), false);
    assert.equal(needsPhone({ phone: '080-000-0001' }), false);
});

test('only an empId that looks like a number is offered', () => {
    assert.equal(suggestPhone({ empId: '0800000001' }), '0800000001');
    assert.equal(suggestPhone({ empId: 'EMP-001' }), '');
    assert.equal(suggestPhone({}), '');
});

test('the call button prefers phone and falls back to empId', () => {
    assert.equal(callPhone({ phone: '0800000001', empId: '0800000002' }), '0800000001');
    assert.equal(callPhone({ phone: '+66800000001', empId: '0800000002' }), '+66800000001');
    assert.equal(callPhone({ phone: ' ', empId: '0800000002' }), '0800000002');
    assert.equal(callPhone({ phone: '0800000001 0800000003', empId: '0800000002' }), '0800000002');
    assert.equal(callPhone({ phone: '0800000001 0800000003', empId: 'EMP-001' }), '');
    assert.equal(callPhone({ phone: ['0800000001'], empId: 'EMP-001' }), '');
    assert.equal(callPhone({ phone: '-', empId: '0800000002' }), '0800000002');
    assert.equal(callPhone({ empId: 'EMP-001' }), '');
    assert.equal(callPhone(undefined), '');
});

test('time in the popup counts for 3 minutes at the most', () => {
    assert.equal(phoneGrace({ phoneGraceMs: 30000 }), 30000);
    assert.equal(phoneGrace({ phoneGraceMs: 9e9 }), 180000);
    for (const none of [undefined, {}, { phoneGraceMs: 0 }, { phoneGraceMs: -5 }, { phoneGraceMs: 'x' }]) assert.equal(phoneGrace(none), 0);
});

test('the database rules hold the same pattern', () => {
    const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
    assert.ok(rules.includes("matches('^0[0-9]{8,9}$')"));
});
