// Unit tests of the CAFE money on the admin page. Made-up people and amounts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCafeSale, toSale, indexSales, saleText, cashStatus, clockedOut, withoutSale, shiftLabel, reportRows, sumRows, reportCsv, fmtBaht, LOAD_FAILED } from '../cafe-cash.js';

const D = '2026-12-10';
const at = (day, time) => { const d = new Date(`${day}T${time}:00`); return { seconds: d.getTime() / 1000, toDate: () => d }; };
const sale = (uid, cash, transfer, over = {}) => ({
    id: `${uid}-${cash}`, userId: uid, name: 'ทดสอบ', dept: 'CAFE', date: D, timestamp: at(D, '16:20'),
    entries: { cash: { subTotal: cash }, transfer: { subTotal: transfer } },
    totalAmount: Math.round((cash + transfer) * 100) / 100, ...over
});
const drawer = (uid) => ({ id: 'drawer', userId: uid, date: D, timestamp: at(D, '16:00'), entries: { b100: { subTotal: 5000 } }, totalAmount: 5000, drawerType: 'ลิ้นชักบน' });
const log = (uid, type, time, over = {}) => ({ userId: uid, name: 'ทดสอบ', dept: 'CAFE', type, timestamp: at(D, time), ...over });
const isWorkShift = (d) => !/หยุด|ลา/.test(d);

test('a drawer count is not a sale', () => {
    assert.equal(isCafeSale(sale('a', 1, 2)), true);
    assert.equal(isCafeSale(drawer('a')), false);
    assert.equal(isCafeSale({}), false);
    assert.deepEqual(indexSales([drawer('a')]), {});
});

test('the line of a sale, with satang; a backfill says which day it was sent', () => {
    assert.equal(saleText(toSale(sale('a', 100, 1200.5))), 'ส่งยอด 16:20 · สด 100.00 · โอน 1,200.50 · รวม 1,300.50');
    const late = saleText(toSale(sale('a', 0, 50, { backfill: true, timestamp: at('2026-12-11', '08:05') })));
    assert.match(late, /^ส่งยอดย้อนหลัง 11 .+ 08:05 · สด 0\.00 · โอน 50\.00/);
});

test('an amount that is missing reads "–", never 0', () => {
    assert.equal(fmtBaht(null), '–');
    assert.equal(fmtBaht(undefined), '–');
    assert.equal(fmtBaht(0), '0.00');
    const s = toSale({ ...sale('a', 10, 5), entries: { cash: { subTotal: 10 } } });
    assert.equal(s.transfer, null);
    assert.equal(s.mismatch, true);
});

test('cashStatus: sent, missing, waiting, no log', () => {
    const idx = indexSales([sale('a', 10, 5)]);
    const st = (uid, lastType, isToday = true) => cashStatus({ uid, date: D, lastType, idx, isToday });
    assert.equal(st('a', 'ออกงาน').state, 'sent');
    assert.deepEqual(st('b', 'ออกงาน'), { state: 'missing', lines: ['ออกงานแล้ว ยังไม่ส่งยอด'] });
    assert.deepEqual(st('b', 'เข้างาน'), { state: 'wait', lines: ['ส่งยอดตอนออกงาน'] });
    assert.deepEqual(st('b', 'เข้างาน', false).lines, ['ไม่มีเวลาออก ยังไม่มียอด']);
    assert.equal(st('b', undefined), null);
    assert.equal(cashStatus({ uid: 'a', date: '2026-12-11', lastType: 'ออกงาน', idx, isToday: false }).state, 'missing');   // another day's money does not count
});

test('cashStatus: a failed read says so, whatever the person did', () => {
    for (const lastType of ['เข้างาน', 'ออกงาน']) {
        assert.deepEqual(cashStatus({ uid: 'a', date: D, lastType, idx: null, isToday: true }), { state: 'error', lines: [LOAD_FAILED] });
    }
});

test('cashStatus: two records on one day are both shown, not added up', () => {
    const idx = indexSales([sale('a', 30, 0, { timestamp: at(D, '18:00') }), sale('a', 10, 5)]);
    const { lines } = cashStatus({ uid: 'a', date: D, lastType: 'ออกงาน', idx, isToday: true });
    assert.equal(lines.length, 3);
    assert.match(lines[0], /2 ครั้ง/);
    assert.match(lines[1], /16:20/);
    assert.match(lines[2], /18:00/);
});

test('cards: CAFE people whose last log is a clock-out and who have no sale', () => {
    const logs = [
        log('sent', 'เข้างาน', '08:00'), log('sent', 'ออกงาน', '16:30'),
        log('none', 'ออกงาน', '16:40', { auto: true }), log('none', 'เข้างาน', '08:00'),        // order of the list does not matter
        log('back', 'เข้างาน', '08:00'), log('back', 'ออกงาน', '12:00'), log('back', 'เข้างาน', '13:00'),
        log('pharm', 'ออกงาน', '17:00', { dept: 'Pharmacy' })
    ];
    const out = clockedOut(logs, v => v.dept === 'CAFE');
    assert.deepEqual(out.map(p => p.uid).sort(), ['none', 'sent']);
    const miss = withoutSale(out, indexSales([sale('sent', 1, 1), drawer('none')]), D);
    assert.deepEqual(miss.map(p => [p.uid, p.auto]), [['none', true]]);
    assert.deepEqual(clockedOut(null, () => true), []);
});

test('matching is by userId, not by name', () => {
    const idx = indexSales([sale('a', 10, 5)]);   // b has the same name
    assert.equal(cashStatus({ uid: 'b', date: D, lastType: 'ออกงาน', idx, isToday: true }).state, 'missing');
});

test('shiftLabel', () => {
    assert.equal(shiftLabel('☕ CAFE (07:30 - 16:30)'), '07:30-16:30');
    assert.equal(shiftLabel('🚫 หยุด (Day Off)'), 'หยุด (Day Off)');
    assert.equal(shiftLabel(''), '');
});

test('reportRows: order, times, shift and every mark', () => {
    const rows = reportRows({
        docs: [
            sale('b', 200, 100, { date: '2026-12-12', timestamp: at('2026-12-13', '09:00'), backfill: true }),
            sale('a', 10.25, 5), sale('a', 20, 5, { timestamp: at(D, '18:00') }),
            sale('c', 7, 3, { totalAmount: 11 }), drawer('a')
        ],
        logs: [log('a', 'เข้างาน', '07:31'), log('a', 'ออกงาน', '12:00'), log('a', 'เข้างาน', '13:00'), log('a', 'ออกงาน', '18:02')],
        shifts: { [`a_${D}`]: '☕ CAFE (07:30 - 16:30)', [`c_${D}`]: '🚫 หยุด (Day Off)', 'b_2026-12-12': '☕ CAFE (08:30 - 17:30)' },
        isWorkShift, nameOf: (uid) => (uid === 'a' ? 'ชื่อปัจจุบัน' : '')
    });
    assert.equal(rows.length, 4);
    const by = (uid) => rows.filter(r => r.uid === uid);
    assert.deepEqual(by('a').map(r => r.flags), [['duplicate', 'satang'], ['duplicate']]);
    assert.deepEqual([by('a')[0].name, by('a')[0].shift, by('a')[0].in, by('a')[0].out], ['ชื่อปัจจุบัน', '07:30-16:30', '07:31', '18:02']);
    assert.deepEqual(by('c')[0].flags, ['noShift', 'mismatch']);
    assert.deepEqual(by('b')[0].flags, ['backfill']);
    assert.equal(by('b')[0].in, '–');
    assert.equal(rows[3].uid, 'b');   // later day last
});

test('reportRows: when the roster or the logs did not load, nobody is marked "ไม่มีเวร"', () => {
    const [r] = reportRows({ docs: [sale('a', 10, 5)], logs: null, shifts: null, isWorkShift });
    assert.deepEqual([r.flags, r.shift, r.in, r.out], [[], 'โหลดไม่ได้', 'โหลดไม่ได้', 'โหลดไม่ได้']);
});

test('sumRows adds in satang', () => {
    const rows = reportRows({ docs: [sale('a', 0.1, 1), sale('b', 0.2, 2)], logs: [], shifts: {}, isWorkShift });
    assert.deepEqual(sumRows(rows), { count: 2, cash: 0.3, transfer: 3, total: 3.3, incomplete: 0 });
});

test('a record with an amount missing makes the totals say they are short', () => {
    const rows = reportRows({ docs: [sale('a', 10, 5), sale('b', 1, 2, { entries: { cash: { subTotal: 1 } } })], logs: [], shifts: {}, isWorkShift });
    assert.equal(sumRows(rows).incomplete, 1);
    assert.match(reportCsv(rows), /ยอดรวมไม่ครบ: 1 รายการ/);
});

test('reportCsv: head, total, quotes, and no cell that runs as a formula', () => {
    const rows = reportRows({ docs: [sale('a', 10, 5, { name: '=HYPERLINK("x")', note: 'ทอน, ผิด\nแก้แล้ว' })], logs: [], shifts: {}, isWorkShift });
    const csv = reportCsv(rows);
    assert.ok(csv.startsWith('\uFEFFวันที่,ผู้ส่ง,เวร,เข้า,ออก,เวลาส่ง,สด,โอน,รวม,หมายเหตุ,เครื่องหมาย\r\n'));
    assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
    assert.ok(csv.includes('"ทอน, ผิด\nแก้แล้ว"'));
    assert.ok(csv.endsWith('รวม,1 รายการ,,,,,10.00,5.00,15.00,,'));
});
