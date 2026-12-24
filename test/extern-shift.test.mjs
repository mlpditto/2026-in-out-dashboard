// node --test test/extern-shift.test.mjs
// The hand-in rule for Pharmacist Extern (LIFF v4.03 / admin v4.06). No Firestore, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    isExternDept, deptLabel, weekMonday, submitDeadlineMs, isLateSubmit, shortShift,
    dayState, next7, missingCount, firstMissingRun, lateCount, submitStamp, dayAria, stateIcon, DAY_OFF_DETAIL
} from '../extern-shift.js';

const th = (s) => Date.parse(s + '+07:00');   // Thai wall clock -> ms

test('only Pharmacist Extern is in scope; the stored name is not what is shown', () => {
    assert.equal(isExternDept('Pharmacist Extern'), true);
    assert.equal(isExternDept('🎓 Pharmacist Extern'), true);
    for (const d of ['Pharmacy', 'CAFE', 'General', 'IT', 'Admin', 'Pharmacist Intern (ex)', '🎓 Pharmacist Intern (ex)', '', undefined, null])
        assert.equal(isExternDept(d), false, String(d));
    assert.equal(deptLabel('Pharmacist Extern'), 'Extern');
    assert.equal(deptLabel('Pharmacy'), 'Pharmacy');
    assert.equal(deptLabel('CAFE'), 'CAFE');
});

test('a week runs Monday to Sunday', () => {
    assert.equal(weekMonday('2026-12-28'), '2026-12-28');   // Monday
    assert.equal(weekMonday('2026-12-31'), '2026-12-28');   // Thursday
    assert.equal(weekMonday('2027-01-03'), '2026-12-28');   // Sunday, across the new year
    assert.equal(weekMonday('2027-01-04'), '2027-01-04');
});

test('deadline is Friday 20:00 Thai time of the week before', () => {
    const want = th('2026-12-25T20:00:00');
    for (const d of ['2026-12-28', '2026-12-30', '2027-01-03']) assert.equal(submitDeadlineMs(d), want, d);
    assert.equal(submitDeadlineMs('2027-01-04'), th('2027-01-01T20:00:00'));
});

test('handed in before Friday 20:00 -> on time', () => {
    assert.equal(isLateSubmit('2026-12-28', th('2026-12-24T09:00:00')), false);
    assert.equal(isLateSubmit('2027-01-03', th('2026-12-25T19:59:59')), false);
    assert.equal(isLateSubmit('2026-12-28', th('2026-12-25T20:00:00')), false);   // 20:00 sharp still counts
});

test('handed in after Friday 20:00 -> late', () => {
    assert.equal(isLateSubmit('2026-12-28', th('2026-12-25T20:00:01')), true);
    assert.equal(isLateSubmit('2026-12-30', th('2026-12-26T08:00:00')), true);
    assert.equal(isLateSubmit('2027-01-03', th('2026-12-27T23:00:00')), true);
});

test('handed in on the working day itself -> late', () => {
    assert.equal(isLateSubmit('2026-12-24', th('2026-12-24T08:55:00')), true);
    assert.equal(isLateSubmit('2026-12-28', th('2026-12-28T00:05:00')), true);
    // later in the current week is late too: its deadline was last Friday
    assert.equal(isLateSubmit('2026-12-26', th('2026-12-24T09:00:00')), true);
});

test('the result does not depend on the time zone of the device', () => {
    // 25 Dec 2026 13:00:00 UTC is 20:00:00 in Thailand
    assert.equal(isLateSubmit('2026-12-28', Date.UTC(2026, 11, 25, 13, 0, 0)), false);
    assert.equal(isLateSubmit('2026-12-28', Date.UTC(2026, 11, 25, 13, 0, 1)), true);
});

test('what a day shows: shift, day off, leave, nothing', () => {
    assert.deepEqual(dayState({ shiftDetail: '⏰ 09:00 - 18:00' }), { state: 'ok', label: '09-18', late: false });
    assert.deepEqual(dayState({ shiftDetail: '⏰ 09:00 - 18:00', lateSubmit: true }), { state: 'ok', label: '09-18', late: true });
    assert.equal(dayState({ shiftDetail: '☀️ เช้า (08:30 - 17:00)' }).label, '08:30-17');
    assert.equal(dayState({ shiftDetail: DAY_OFF_DETAIL }).state, 'off');
    assert.equal(dayState({ shiftDetail: '🛑 หยุด (Day Off)' }).state, 'off');
    for (const leave of ['🌴 ลาพักร้อน', '🤒 ลาป่วย', '📋 ลากิจ', 'ลาคลอด', 'ลาบวช']) assert.equal(dayState({ shiftDetail: leave }).state, 'leave', leave);
    assert.equal(dayState({ shiftDetail: 'แจ้งเวลาปฏิบัติงาน 10:00 - 19:00' }).state, 'ok');   // เวลา is not ลา
    assert.equal(dayState(undefined).state, 'miss');
    assert.equal(shortShift('ไม่มีเวลา'), '');
});

test('leave and days off are not "missing"; the form opens on the first gap only', () => {
    const days = next7('2026-12-24', {
        '2026-12-24': { shiftDetail: '⏰ 09:00 - 18:00' },
        '2026-12-25': { shiftDetail: '⏰ 09:00 - 18:00', lateSubmit: true },
        '2026-12-26': { shiftDetail: DAY_OFF_DETAIL },
        '2026-12-27': { shiftDetail: '🌴 ลาพักร้อน' },
        '2026-12-28': { shiftDetail: '⏰ 10:00 - 19:00' }
    });
    assert.deepEqual(days.map(d => d.date), ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30']);
    assert.deepEqual(days.map(d => d.dow), ['พฤ', 'ศ', 'ส', 'อา', 'จ', 'อ', 'พ']);
    assert.deepEqual(days.map(d => d.state), ['ok', 'ok', 'off', 'leave', 'ok', 'miss', 'miss']);
    assert.deepEqual(days.map(stateIcon), ['check', 'clock', 'cup', 'cup', 'check', 'plus', 'plus']);
    assert.equal(days[0].isToday, true);
    assert.equal(missingCount(days), 2);
    assert.deepEqual(firstMissingRun(days), { start: '2026-12-29', end: '2026-12-30', count: 2 });
    assert.equal(dayAria(days[0]), 'พฤ 24 ส่งแล้ว 09-18');
    assert.equal(dayAria(days[1]), 'ศ 25 ส่งช้า 09-18');
    assert.equal(dayAria(days[5]), 'อ 29 ยังไม่ส่ง');

    const gaps = next7('2026-12-24', { '2026-12-25': { shiftDetail: '⏰ 09:00 - 18:00' } });
    assert.equal(missingCount(gaps), 6);
    assert.deepEqual(firstMissingRun(gaps), { start: '2026-12-24', end: '2026-12-24', count: 1 });   // never over the 25th
    assert.equal(firstMissingRun(next7('2026-12-24', Object.fromEntries(gaps.map(d => [d.date, { shiftDetail: DAY_OFF_DETAIL }])))), null);
});

test('late hand-ins this month: one hand-in of several days counts once', () => {
    const scheds = [
        { date: '2026-12-21', lateSubmit: true, submitBatch: 111 },
        { date: '2026-12-22', lateSubmit: true, submitBatch: 111 },
        { date: '2026-12-24', lateSubmit: true, submitBatch: 222 },
        { date: '2026-12-25', lateSubmit: false, submitBatch: 333 },
        { date: '2026-12-26' },                                    // written by the admin roster
        { date: '2026-11-30', lateSubmit: true, submitBatch: 99 }  // another month
    ];
    assert.equal(lateCount(scheds, '2026-12'), 2);
    assert.equal(lateCount(scheds, '2026-11'), 1);
    assert.equal(lateCount([], '2026-12'), 0);
});

test('fields added to an Extern schedule document', () => {
    const now = th('2026-12-26T10:00:00');
    assert.deepEqual(submitStamp('2026-12-28', now), { lateSubmit: true, submitBatch: now, submitDeadline: '2026-12-25T13:00:00.000Z' });
    assert.equal(submitStamp('2027-01-04', now).lateSubmit, false);
});
