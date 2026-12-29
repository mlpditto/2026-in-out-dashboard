// node --test test/extern-shift.test.mjs
// The hand-in rule for Pharmacist Extern (LIFF v4.03 / admin v4.06). No Firestore, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    revision, isExternDept, deptLabel, weekMonday, submitDeadlineMs, isLateSubmit, shortShift,
    dayState, next7, missingCount, firstMissingRun, lateCount, stampFor, keepStamp, editCount, accountStartMs, inFirstWeek, pendingLeaveRanges, dayAria, stateIcon, DAY_OFF_DETAIL,
    applyChoice, pruneDrafts, draftGroups, choiceDetail, choiceLabel, sameChoice, validTimes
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
    assert.deepEqual(stampFor('2026-12-28', now), { lateSubmit: true, submitBatch: now, submitDeadline: '2026-12-25T13:00:00.000Z' });
    assert.equal(stampFor('2027-01-04', now).lateSubmit, false);
});

// ---- inline picker ----
const WEEK = () => next7('2026-12-24', {
    '2026-12-24': { shiftDetail: '⏰ 09:00 - 18:00' },
    '2026-12-26': { shiftDetail: DAY_OFF_DETAIL },
    '2026-12-27': { shiftDetail: '🌴 ลาพักร้อน' }
});   // missing: 25, 28, 29, 30
const S0918 = { start: '09:00', end: '18:00' }, S1019 = { start: '10:00', end: '19:00' }, OFF = { off: true };

test('a choice is written exactly like the form writes it', () => {
    assert.equal(choiceDetail(S0918), '⏰ 09:00 - 18:00');
    assert.equal(choiceDetail(OFF), DAY_OFF_DETAIL);
    assert.equal(choiceLabel(S0918), '09-18');
    assert.equal(choiceLabel({ start: '08:30', end: '17:00' }), '08:30-17');
    assert.equal(choiceLabel(OFF), 'หยุด');
    assert.equal(dayState({ shiftDetail: choiceDetail(S0918) }).state, 'ok');
    assert.equal(dayState({ shiftDetail: choiceDetail(OFF) }).state, 'off');
    assert.equal(sameChoice(S0918, { start: '09:00', end: '18:00' }), true);
    assert.equal(sameChoice(S0918, S1019), false);
    assert.equal(sameChoice(OFF, { off: true }), true);
    assert.equal(sameChoice(OFF, S0918), false);
    assert.equal(validTimes('09:00', '18:00'), true);
    assert.equal(validTimes('18:00', '09:00'), false);
    assert.equal(validTimes('09:00', '09:00'), false);
    assert.equal(validTimes('', '18:00'), false);
});

test('switch on: the choice goes on every missing day, and on nothing else', () => {
    const d = applyChoice(WEEK(), {}, '2026-12-29', S0918, true);
    assert.deepEqual(Object.keys(d).sort(), ['2026-12-25', '2026-12-28', '2026-12-29', '2026-12-30']);
    assert.ok(Object.values(d).every(c => sameChoice(c, S0918)));
});

test('switch off: only the tapped day; a day that already has something is never drafted', () => {
    let d = applyChoice(WEEK(), {}, '2026-12-29', S0918, false);
    assert.deepEqual(d, { '2026-12-29': S0918 });
    d = applyChoice(WEEK(), d, '2026-12-30', OFF, false);
    assert.deepEqual(d, { '2026-12-29': S0918, '2026-12-30': OFF });
    assert.deepEqual(applyChoice(WEEK(), {}, '2026-12-24', S1019, false), {});   // has a shift
    assert.deepEqual(applyChoice(WEEK(), {}, '2026-12-27', S1019, false), {});   // on leave
});

test('choices for days that got a shift meanwhile are dropped before sending', () => {
    const drafts = { '2026-12-25': S0918, '2026-12-28': S0918 };
    const later = next7('2026-12-24', { '2026-12-25': { shiftDetail: '☀️ เช้า (08:00 - 17:00)' } });
    assert.deepEqual(pruneDrafts(later, drafts), { '2026-12-28': S0918 });
});

test('neighbouring days with the same shift are sent as one range', () => {
    const g = draftGroups({ '2026-12-30': S0918, '2026-12-25': S0918, '2026-12-28': S0918, '2026-12-29': S0918 });
    assert.deepEqual(g.map(x => [x.start, x.end, x.dates.length]), [['2026-12-25', '2026-12-25', 1], ['2026-12-28', '2026-12-30', 3]]);
    const mixed = draftGroups({ '2026-12-28': S0918, '2026-12-29': S1019, '2026-12-30': OFF, '2026-12-31': OFF });
    assert.deepEqual(mixed.map(x => [x.start, x.end, choiceLabel(x.choice)]), [['2026-12-28', '2026-12-28', '09-18'], ['2026-12-29', '2026-12-29', '10-19'], ['2026-12-30', '2026-12-31', 'หยุด']]);
    assert.deepEqual(draftGroups({}), []);
});

// ---- owner decisions 1-4 (24 Dec 2026) ----
const SAT = th('2026-12-26T10:00:00');   // after the Friday 20:00 deadline for the week of 28 Dec
const THU = th('2026-12-24T09:00:00');   // before it

test('1. changing a shift that was handed in on time is not late; after the deadline it is marked "แก้เวร"', () => {
    const onTime = { date: '2026-12-28', shiftDetail: '⏰ 09:00 - 18:00', ...stampFor('2026-12-28', THU), submittedAt: 'T1' };
    assert.equal(onTime.lateSubmit, false);
    const edited = stampFor('2026-12-28', SAT, onTime);
    assert.equal(edited.lateSubmit, false);
    assert.equal(edited.editedAfterDeadline, true);
    assert.equal(edited.editBatch, SAT);
    assert.equal(edited.submitBatch, THU);          // when it was first handed in is kept
    assert.equal(edited.submittedAt, 'T1');
    assert.equal('editedAt' in edited, false);       // the page adds a fresh server time
    // a change before the deadline is just a change
    const early = stampFor('2026-12-28', THU + 3600e3, onTime);
    assert.equal(early.lateSubmit, false);
    assert.equal('editedAfterDeadline' in early, false);
});

test('1. a late hand-in stays late when it is changed; a day the admin rostered is not late', () => {
    const late = { date: '2026-12-28', ...stampFor('2026-12-28', SAT) };
    assert.equal(late.lateSubmit, true);
    const again = stampFor('2026-12-28', SAT + 3600e3, late);
    assert.equal(again.lateSubmit, true);
    assert.equal(again.editedAfterDeadline, true);
    const overAdmin = stampFor('2026-12-28', SAT, { date: '2026-12-28', shiftDetail: '☀️ เช้า (08:00 - 17:00)' });
    assert.equal(overAdmin.lateSubmit, false);
    assert.equal(overAdmin.editedAfterDeadline, true);
    assert.equal(overAdmin.submitBatch, SAT);
});

test('1. "แก้เวร" is counted on its own, never as late', () => {
    const scheds = [
        { date: '2026-12-28', lateSubmit: false, editedAfterDeadline: true, editBatch: 7 },
        { date: '2026-12-29', lateSubmit: false, editedAfterDeadline: true, editBatch: 7 },
        { date: '2026-12-30', lateSubmit: false, editedAfterDeadline: true, editBatch: 8 },
        { date: '2026-12-21', lateSubmit: true, submitBatch: 1 },
        { date: '2026-11-30', lateSubmit: false, editedAfterDeadline: true, editBatch: 2 }
    ];
    assert.equal(editCount(scheds, '2026-12'), 2);
    assert.equal(lateCount(scheds, '2026-12'), 1);
    assert.equal(editCount([], '2026-12'), 0);
});

test('2. nothing is late in the first 7 days of the account', () => {
    const start = th('2026-12-22T14:00:00');   // registered Tuesday afternoon
    assert.deepEqual(stampFor('2026-12-24', THU, undefined, start), { lateSubmit: false, submitBatch: THU, submitDeadline: '2026-12-18T13:00:00.000Z', firstWeekGrace: true });
    assert.equal(stampFor('2026-12-28', SAT, undefined, start).lateSubmit, false);
    assert.equal(stampFor('2026-12-29', th('2026-12-29T13:59:59'), undefined, start).lateSubmit, false);   // last second of day 7
    const day8 = stampFor('2026-12-29', th('2026-12-29T14:00:00'), undefined, start);
    assert.equal(day8.lateSubmit, true);
    assert.equal('firstWeekGrace' in day8, false);
    // on time anyway: no grace mark needed
    assert.equal('firstWeekGrace' in stampFor('2027-01-04', THU, undefined, start), false);
    // an old account, or one with no usable date, follows the normal rule
    assert.equal(stampFor('2026-12-24', THU, undefined, th('2026-11-02T09:00:00')).lateSubmit, true);
    assert.equal(stampFor('2026-12-24', THU, undefined, null).lateSubmit, true);
    assert.equal(inFirstWeek(THU, THU + 1), false);   // a date in the future is not a grace period
});

test('2. the account date is read from the fields the app really writes', () => {
    const ms = th('2026-12-22T14:00:00');
    assert.equal(accountStartMs({ registrationDate: { seconds: ms / 1000 } }), ms);
    assert.equal(accountStartMs({ createdAt: { toDate: () => new Date(ms) } }), ms);
    assert.equal(accountStartMs({ registrationDate: new Date(ms).toISOString() }), ms);
    assert.equal(accountStartMs({ registrationDate: { seconds: 5 }, createdAt: { seconds: 9 } }), 5000);
    assert.equal(accountStartMs({ name: 'x' }), null);
    assert.equal(accountStartMs({ createdAt: 'not a date' }), null);
    assert.equal(accountStartMs(undefined), null);
});

test('3. a day under a Pending leave request reads "รออนุมัติลา" and is not missing', () => {
    const reqs = [
        { status: 'Pending', type: 'ลากิจ', startDate: '2026-12-29', endDate: '2026-12-30' },
        { status: 'Rejected', type: 'ลาป่วย', startDate: '2026-12-25', endDate: '2026-12-25' },
        { status: 'Approved', type: 'ลาพักผ่อน', startDate: '2026-12-26', endDate: '2026-12-26' },
        { status: 'Approved', type: 'แจ้งเวลาปฏิบัติงาน', startDate: '2026-12-27', endDate: '2026-12-27' },
        { status: 'Pending', type: 'แจ้งเวลาปฏิบัติงาน', startDate: '2026-12-27', endDate: '2026-12-27' }
    ];
    const pend = pendingLeaveRanges(reqs);
    assert.deepEqual(pend, [{ start: '2026-12-29', end: '2026-12-30', type: 'ลากิจ' }]);
    const days = next7('2026-12-24', { '2026-12-24': { shiftDetail: '⏰ 09:00 - 18:00' }, '2026-12-30': { shiftDetail: '⏰ 09:00 - 18:00' } }, pend);
    assert.deepEqual(days.map(d => d.state), ['ok', 'miss', 'miss', 'miss', 'miss', 'pending', 'ok']);   // the roster wins on the 30th
    assert.equal(missingCount(days), 4);
    assert.equal(stateIcon(days[5]), 'hourglass');
    assert.equal(dayAria(days[5]), 'อ 29 รออนุมัติลา');
    // the picker never drafts a pending day
    assert.deepEqual(Object.keys(applyChoice(days, {}, '2026-12-29', { off: true }, true)).sort(), ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28']);
    // rejected: the same day is missing again
    const after = next7('2026-12-24', {}, pendingLeaveRanges([{ ...reqs[0], status: 'Rejected' }]));
    assert.equal(after[5].state, 'miss');
    assert.equal(missingCount(after), 7);
});

test('4. an admin edit carries the hand-in marks over, and only those', () => {
    const old = { userId: 'u', date: '2026-12-28', shiftDetail: '⏰ 09:00 - 18:00', reason: 'x', attachLink: '', timestamp: 'T0',
        lateSubmit: true, submitBatch: 5, submitDeadline: 'D', submittedAt: 'T1' };
    assert.deepEqual(keepStamp(old), { lateSubmit: true, submitBatch: 5, submitDeadline: 'D', submittedAt: 'T1' });
    assert.deepEqual(keepStamp({ userId: 'u', date: '2026-12-28', shiftDetail: '☀️ เช้า (08:00 - 17:00)' }), {});   // nothing to carry
    assert.deepEqual(keepStamp(undefined), {});
    const rewritten = { userId: 'u', date: '2026-12-28', shiftDetail: '🚫 หยุด (Day Off)', ...keepStamp(old) };
    assert.equal(lateCount([rewritten], '2026-12'), 1);   // still counted after the admin made it a day off
});

const date = '2027-01-04';
const saved = { date, userId: 'demo', unsure: true, shiftDetail: '09:00 - 18:00',
    submittedAt: 123, submitBatch: 123, lateSubmit: false };
test('unsure counts as handed in, even after the reminder', () => {
    const days = next7(date, { [date]: saved });
    assert.equal(missingCount(days), 6);
    assert.equal(days[0].unsure, true);
    assert.equal(days[0].late, false);
    for (const shift of [{ shiftDetail: saved.shiftDetail }, { ...saved, shiftDetail: DAY_OFF_DETAIL }])
        assert.ok(!next7(date, { [date]: shift })[0].unsure);
});
test('separate notices for adjacent identical shifts with different certainty', () => {
    const c = { start: '09:00', end: '18:00' };
    assert.equal(draftGroups({ [date]: c, '2027-01-05': { ...c, unsure: true } }).length, 2);
});
test('confirmation and edit preserve original time and late flag after Friday and Sunday deadlines', () => {
    for (const lateSubmit of [true, false]) {
        const old = { ...saved, lateSubmit };
        assert.deepEqual(revision(old, old), { unsure: false });
        const patch = revision(old, old, { start:'08:00', end:'17:00' }, th('2027-01-03T19:00'));
        assert.equal(patch.submittedAt, 123);
        assert.equal(patch.submitBatch, 123);
        assert.equal(patch.lateSubmit, lateSubmit);
        assert.equal(patch.unsure, false);
    }
});
test('stale confirmation cannot replace an admin update or leave', () => {
    for (const latest of [null, { ...saved, unsure:false }, { ...saved, shiftDetail:'ลา' }])
        assert.throws(() => revision(latest, saved));
});
