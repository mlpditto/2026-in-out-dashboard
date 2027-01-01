import test from 'node:test';
import assert from 'node:assert/strict';
import { totals, readCounts, MAX_AGE, externTeam, COUNTS_ENABLED, countText } from '../shift-counts.js';
const date = '2026-12-29', now = Date.parse(date + 'T09:00:00+07:00');
const members = new Set(['a', 'b']);
const row = (userId, shiftDetail = '09:00 - 18:00', day = date) => ({
    id:userId + '_' + day, data:() => ({ userId, shiftDetail, date: day, unsure:true })
});
const sum = (...docs) => ({ ...totals(date, members, docs), at:{ toMillis:()=>now } });
test('counts two simultaneous submissions after refresh, deduplicates and filters by team', () => {
    const data = sum(row('a'), row('b'), row('a'), row('other'));
    assert.deepEqual(readCounts(data, date, now), { counts:[0,2,0,0,0], time:'09:00' });
    assert.deepEqual(Object.keys(data), ['start','days','at']);
    assert.ok(externTeam('🎓 Pharmacist Extern') && !externTeam('Pharmacy'));
});
test('rebuilt after admin edits, day off, leave, custom shift and year rollover', () => {
    const data = sum(row('b','เช้า (08:00–17:00)'), row('a','ลา 09:00 - 18:00'),
        row('a','หยุด','2026-12-30'), row('b','08:30-17:30','2026-12-30'), row('a','12:00-21:00','2027-01-04'));
    assert.equal(data.days[0], '1,0,0,0,0');
    assert.equal(data.days[1], '0,0,0,0,0');
    assert.equal(data.days[6], '0,0,0,0,1');
});
test('all verified counts including zero and one show at 59 minutes, hidden at 60 and 61', () => {
    assert.equal(COUNTS_ENABLED, true);
    const data = sum(row('a'));
    assert.deepEqual(readCounts(data,date,now+59*60000).counts, [0,1,0,0,0]);
    assert.deepEqual(readCounts(data,date,now+3600000-1).counts, [0,1,0,0,0]);
    for (const minutes of [60,61]) assert.equal(readCounts(data,date,now+minutes*60000), null);
});
test('a partial snapshot cannot supply a misleading zero', () => {
    const data = sum();
    data.days[6] = null;
    assert.equal(readCounts(data,date,now), null);
});
test('missing, expired, malformed and out of range data never become zero', () => {
    for (const data of [undefined, {}, { ...sum(),days:Array(7).fill('') }])
        assert.equal(readCounts(data,date,now), null);
    assert.equal(readCounts(sum(),date,now+MAX_AGE), null);
    assert.equal(readCounts(sum(),'2027-01-05',now), null);
});

test('slight device lag is tolerated and an empty department clears stale totals', () => {
    assert.equal(readCounts(sum(row('a')), date, now - 30000).counts[1], 1);
    assert.equal(readCounts(sum(row('a')), date, now - 61000), null);
    assert.deepEqual(totals(date, new Set(), [row('a')]).days, Array(7).fill('0,0,0,0,0'));
});

test('more than two people is 3+, never blank and never the exact number', () => {
    assert.deepEqual([0, 1, 2, 3, 12].map(countText), ['0', '1', '2', '3+', '3+']);
});
