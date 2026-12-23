/**
 * Weekly CAFE report - run with `npm test` inside functions/.
 * Fake data only (see fixtures/fake-cafe-week.js).
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { previousWeekRange, bkkDateKey } = require('../cafe-report/time');
const { isCafeRole, parseShiftTimes, classifyShift, lateMinutes, buildCafeReport } = require('../cafe-report/hours');
const { renderEmail, renderSummaryCsv, renderDailyCsv, csvCell } = require('../cafe-report/render');
const { runWeeklyCafeReport } = require('../cafe-report/run');
const fx = require('./fixtures/fake-cafe-week');

const build = (data = fx.data, now = fx.RUN_AT) => buildCafeReport({ range: previousWeekRange(now), ...data });
const person = (report, name) => report.people.find(p => p.name === name);

describe('week range (Thai time)', () => {
    test('Monday 08:00 run covers last Monday 00:00 to Sunday 23:59:59.999', () => {
        const r = previousWeekRange(fx.RUN_AT);
        assert.equal(r.startKey, '2026-12-07');
        assert.equal(r.endKey, '2026-12-13');
        assert.deepEqual(r.dates, ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
        assert.equal(r.start.toISOString(), '2026-12-06T17:00:00.000Z');
        assert.equal(r.end.toISOString(), '2026-12-13T16:59:59.999Z');
    });

    test('just after Thai midnight on Monday (still Sunday in UTC) gives the same week', () => {
        const r = previousWeekRange(fx.at('2026-12-14', '00:30'));
        assert.equal(r.startKey, '2026-12-07');
        assert.equal(r.endKey, '2026-12-13');
    });

    test('a run on Sunday night reports the week before the current one', () => {
        const r = previousWeekRange(fx.at('2026-12-13', '23:00'));
        assert.equal(r.startKey, '2026-11-30');
        assert.equal(r.endKey, '2026-12-06');
    });

    test('Thai date of an instant ignores the server time zone', () => {
        assert.equal(bkkDateKey(fx.at('2026-12-13', '23:59')), '2026-12-13');
        assert.equal(bkkDateKey(fx.at('2026-12-14', '00:00')), '2026-12-14');
    });
});

describe('rules shared with admin.js', () => {
    test('isCafeRole matches dept, position, role and department, any case, Thai or English', () => {
        assert.equal(isCafeRole('CAFE'), true);
        assert.equal(isCafeRole({ dept: 'Front', position: 'บาริสต้า คาเฟ่' }), true);
        assert.equal(isCafeRole({ department: 'cafe' }), true);
        assert.equal(isCafeRole({ role: 'Cafe lead' }), true);
        assert.equal(isCafeRole({ dept: 'Nurse' }), false);
        assert.equal(isCafeRole(null), false);
    });

    test('C7 and C8 are 9 hours, an overnight shift wraps past midnight', () => {
        assert.deepEqual(parseShiftTimes(fx.C7), { start: 450, end: 990, hours: 9 });
        assert.equal(parseShiftTimes(fx.C8).hours, 9);
        assert.equal(parseShiftTimes('⏰ 22:00 - 06:00').hours, 8);
        assert.equal(parseShiftTimes('🤒 ลาป่วย'), null);
    });

    test('roster text is classified as shift, leave or day off', () => {
        assert.equal(classifyShift(fx.C7), 'shift');
        assert.equal(classifyShift('🤒 ลาป่วย'), 'leave');
        assert.equal(classifyShift('🚫 หยุด (Day Off)'), 'off');
        assert.equal(classifyShift(''), 'none');
    });

    test('lateness uses a 5 minute grace, like calcLateMinutes', () => {
        assert.equal(lateMinutes(fx.at('2026-12-08', '07:35'), fx.C7), 0);
        assert.equal(lateMinutes(fx.at('2026-12-08', '07:36'), fx.C7), 6);
        assert.equal(lateMinutes(fx.at('2026-12-08', '09:00'), '🤒 ลาป่วย'), 0);
    });

    test('daily hours agree with admin.js calcHoursFromLogs before the ceiling', () => {
        // Load the real function from admin.js and run it in Thai time.
        const src = fs.readFileSync(path.join(__dirname, '..', '..', 'admin.js'), 'utf8');
        const m = src.match(/function calcHoursFromLogs\(logs\) \{[\s\S]*?\n\}/);
        assert.ok(m, 'calcHoursFromLogs not found in admin.js');
        const prevTz = process.env.TZ;
        process.env.TZ = 'Asia/Bangkok';
        try {
            const calcHoursFromLogs = vm.runInNewContext(`(${m[0].replace('function calcHoursFromLogs', 'function')})`);
            const report = build();
            for (const p of report.people) {
                const logs = fx.data.attendance
                    .filter(a => a.userId === `U-test-${{ 'พนักงาน ก (ทดสอบ)': 'a', 'พนักงาน ข (ทดสอบ)': 'b', 'พนักงาน ค (ทดสอบ)': 'c' }[p.name]}`)
                    .filter(a => a.timestamp >= previousWeekRange(fx.RUN_AT).start && a.timestamp <= previousWeekRange(fx.RUN_AT).end)
                    .map(a => ({ type: a.type, timestamp: a.timestamp }));
                const dashboard = calcHoursFromLogs(logs);
                const ours = p.days.reduce((s, d) => s + d.rawHours, 0);
                assert.ok(Math.abs(dashboard - ours) < 0.02, `${p.name}: dashboard ${dashboard} vs report ${ours}`);
            }
        } finally {
            if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
        }
    });
});

describe('buildCafeReport with the fake week', () => {
    const report = build();

    test('only approved CAFE staff are listed, sorted by name', () => {
        assert.deepEqual(report.people.map(p => p.name), ['พนักงาน ก (ทดสอบ)', 'พนักงาน ข (ทดสอบ)', 'พนักงาน ค (ทดสอบ)']);
    });

    test('ก: C7 hours, one late day, forgot to clock out, leave from an approved request', () => {
        const a = person(report, 'พนักงาน ก (ทดสอบ)');
        assert.equal(a.workDays, 4);
        assert.equal(a.totalHours, 26.8);            // 9.05 + 8.75 + 9 + 0 (open day earns nothing)
        assert.equal(a.scheduledHours, 36);          // 4 x C7
        assert.equal(a.diffHours, -9.2);
        assert.equal(a.lateCount, 1);
        assert.equal(a.lateMinutes, 15);             // 07:33 on Thu is inside the grace
        assert.deepEqual(a.flags.forgotOut, ['2026-12-10']);
        assert.equal(a.leaveDays, 1);
        assert.equal(a.days.find(d => d.date === '2026-12-11').kind, 'leave');
        assert.deepEqual(a.flags.noShow, []);
    });

    test('ข: C8, sick leave, the 12.5 h ceiling and a punch outside the radius', () => {
        const b = person(report, 'พนักงาน ข (ทดสอบ)');
        assert.equal(b.workDays, 4);
        assert.equal(b.totalHours, 39.32);           // 9 + 8.83 + 12.5 (13.5 capped) + 8.98
        assert.equal(b.scheduledHours, 36);          // Mon, Tue, Fri, Sat; leave and day off plan nothing
        assert.equal(b.diffHours, 3.32);
        assert.deepEqual(b.flags.capped, ['2026-12-11']);
        assert.equal(b.days.find(d => d.date === '2026-12-11').rawHours, 13.5);
        assert.equal(b.flags.outOfRadius, 1);
        assert.equal(b.lateCount, 1);
        assert.equal(b.lateMinutes, 10);
        assert.equal(b.leaveDays, 1);
        assert.equal(b.days.find(d => d.date === '2026-12-12').kind, 'shift'); // work-schedule request is not leave
    });

    test('ค: no-show, split day, overnight shift and punches outside the week', () => {
        const c = person(report, 'พนักงาน ค (ทดสอบ)');
        assert.deepEqual(c.flags.noShow, ['2026-12-07']);
        assert.equal(c.days.find(d => d.date === '2026-12-08').hours, 8); // 4 + 4, back from lunch is not late
        assert.equal(c.lateCount, 0);
        // The dashboard pairs punches within one Thai day, so Sat 20:00 -> Sun 02:00 earns
        // nothing and is flagged on both days instead of being silently dropped.
        assert.deepEqual(c.flags.forgotOut, ['2026-12-12', '2026-12-13']);
        assert.deepEqual(c.flags.orphanOut, ['2026-12-13']);
        assert.equal(c.totalHours, 8);
        assert.equal(c.workDays, 3);                 // Tue, Sat, Sun - not Sun 6 Dec or Mon 14 Dec
        assert.equal(c.leaveDays, 0);                // the pending request does not count
        assert.equal(c.scheduledHours, 18);
    });

    test('totals add up across people', () => {
        assert.equal(report.totals.totalHours, 74.12);
        assert.equal(report.totals.scheduledHours, 90);
        assert.equal(report.totals.diffHours, -15.88);
        assert.equal(report.totals.lateCount, 2);
        assert.equal(report.totals.lateMinutes, 25);
        assert.equal(report.totals.warnings, 3);
    });

    test('a week with no punches still lists the staff with zero hours', () => {
        const empty = build({ ...fx.data, attendance: [], schedules: [], leaves: [] });
        assert.equal(empty.hasAnyAttendance, false);
        assert.equal(empty.people.length, 3);
        assert.ok(empty.people.every(p => p.totalHours === 0 && p.workDays === 0));
        const email = renderEmail(empty);
        assert.match(email.html, /ไม่มีข้อมูลลงเวลา/);
    });

    test('no CAFE staff at all gives a short message instead of an empty table', () => {
        const none = build({ users: [], attendance: [], schedules: [], leaves: [] });
        assert.equal(none.people.length, 0);
        assert.match(renderEmail(none).html, /ไม่พบพนักงานแผนก CAFE/);
    });

    test('a later week in the same data is empty (data from 7-13 Dec does not leak)', () => {
        const next = build(fx.data, fx.at('2026-12-21', '08:00'));
        assert.equal(next.range.startKey, '2026-12-14');
        const c = person(next, 'พนักงาน ค (ทดสอบ)');
        assert.equal(c.workDays, 1);                 // only the Mon 14 Dec 00:10 orphan punch
        assert.equal(c.totalHours, 0);
    });
});

describe('email and CSV', () => {
    const report = build();
    const email = renderEmail(report, { generatedAt: fx.RUN_AT });

    test('subject and body carry the Thai week and the people', () => {
        assert.equal(email.subject, 'สรุปชั่วโมงทำงาน CAFE · 7 ธ.ค. – 13 ธ.ค. 2569');
        assert.match(email.html, /พนักงาน ก \(ทดสอบ\)/);
        assert.match(email.html, /ลืมกดออก 1 วัน/);
        assert.match(email.html, /เกินเพดาน 12\.5 ชม\.\/วัน ถูกตัด 1 วัน/);
        assert.match(email.html, /นอกรัศมีร้าน 1 ครั้ง/);
        assert.match(email.html, /มีกะแต่ไม่มีลงเวลา 1 วัน/);
        assert.doesNotMatch(email.html, /พนักงาน ง|พนักงาน จ/);
    });

    test('names are HTML-escaped', () => {
        const r = build({ ...fx.data, users: [{ id: 'x', name: '<b>ทดสอบ</b>', dept: 'CAFE', status: 'Approved' }] });
        assert.match(renderEmail(r).html, /&lt;b&gt;ทดสอบ&lt;\/b&gt;/);
    });

    test('CSV has a UTF-8 BOM, CRLF rows and one row per person or person-day', () => {
        const summary = renderSummaryCsv(report);
        const daily = renderDailyCsv(report);
        assert.ok(summary.startsWith('\uFEFF'));
        assert.ok(daily.startsWith('\uFEFF'));
        assert.equal(summary.trim().split('\r\n').length, 1 + 3);
        assert.equal(daily.trim().split('\r\n').length, 1 + 3 * 7);
        assert.match(summary, /พนักงาน ข \(ทดสอบ\),Front,4,1,39\.32,36,3\.32/);
        assert.equal(email.attachments.length, 2);
        assert.ok(email.attachments.every(a => a.filename.endsWith('-2026-12-07.csv')));
    });

    test('CSV cells are quoted and protected from Excel formulas', () => {
        assert.equal(csvCell('a,b'), '"a,b"');
        assert.equal(csvCell('say "hi"'), '"say ""hi"""');
        assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
        assert.equal(csvCell(-1.5), '-1.5');
    });
});

describe('runWeeklyCafeReport', () => {
    test('dry run writes the HTML and CSV files and sends nothing', async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-dry-'));
        let sent = 0;
        const res = await runWeeklyCafeReport({ data: fx.data, now: fx.RUN_AT, dryRun: true, outDir, send: async () => { sent++; }, log: () => {} });
        assert.equal(sent, 0);
        assert.equal(res.dryRun, true);
        assert.ok(fs.existsSync(path.join(outDir, 'cafe-weekly-email.html')));
        assert.ok(fs.existsSync(path.join(outDir, 'cafe-hours-summary-2026-12-07.csv')));
        assert.ok(fs.existsSync(path.join(outDir, 'cafe-hours-daily-2026-12-07.csv')));
        fs.rmSync(outDir, { recursive: true, force: true });
    });

    test('a real run hands the built email and the mail settings to the sender', async () => {
        let got;
        const mail = { from: 'sender@example.invalid', to: 'owner@example.invalid', appPassword: 'not-a-real-password' };
        const res = await runWeeklyCafeReport({ data: fx.data, now: fx.RUN_AT, mail, send: async (email, m) => { got = { email, m }; return 'id-1'; }, log: () => {} });
        assert.equal(res.messageId, 'id-1');
        assert.equal(got.m, mail);
        assert.equal(got.email.attachments.length, 2);
    });

    test('the Gmail sender refuses to run without its secrets', async () => {
        await assert.rejects(
            runWeeklyCafeReport({ data: fx.data, now: fx.RUN_AT, mail: {}, log: () => {} }),
            /Mail secrets are missing/
        );
    });

    test('the Firestore loader asks only for the week and never writes', async () => {
        const calls = [];
        const fakeDb = {
            collection(name) {
                const q = {
                    where(field, op, value) { calls.push([name, field, op, value]); return q; },
                    async get() { return { docs: [] }; },
                    set() { throw new Error('write'); }, add() { throw new Error('write'); }, doc() { throw new Error('write'); }
                };
                return q;
            }
        };
        const res = await runWeeklyCafeReport({ db: fakeDb, now: fx.RUN_AT, dryRun: true, outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-db-')), log: () => {} });
        assert.equal(res.staff, 0);
        assert.deepEqual(calls.find(c => c[0] === 'schedules' && c[2] === '>='), ['schedules', 'date', '>=', '2026-12-07']);
        assert.deepEqual(calls.find(c => c[0] === 'schedules' && c[2] === '<='), ['schedules', 'date', '<=', '2026-12-13']);
        const att = calls.filter(c => c[0] === 'attendance');
        assert.equal(att[0][3].toISOString(), '2026-12-06T17:00:00.000Z');
        assert.equal(att[1][3].toISOString(), '2026-12-13T16:59:59.999Z');
    });
});

describe('automatic clock-out (stamped at clock-in + up to 9 h)', () => {
    // LIFF v4.02 writes the capped time itself, so the report only has to pair and flag.
    const uid = fx.data.users.find(u => u.name === 'พนักงาน ก (ทดสอบ)');
    const id = uid.lineUserId || uid.id;
    const withAuto = (clockIn, clockOut) => ({
        ...fx.data,
        attendance: [
            { userId: id, type: 'เข้างาน', timestamp: fx.at('2026-12-16', clockIn), location: fx.NEAR },
            { userId: id, type: 'ออกงาน', timestamp: fx.at('2026-12-16', clockOut), auto: true, autoDayMinutes: 540 }
        ]
    });

    test('in 07:24, stamped 16:24 -> 9.00 h and the day is flagged', () => {
        const p = person(build(withAuto('07:24', '16:24'), fx.at('2026-12-21', '08:00')), 'พนักงาน ก (ทดสอบ)');
        const day = p.days.find(d => d.date === '2026-12-16');
        assert.equal(day.hours, 9);
        assert.equal(day.autoOut, true);
        assert.deepEqual(p.flags.autoOut, ['2026-12-16']);
        assert.equal(p.hasWarning, true);
    });

    test('in 15:00, stamped 23:00 -> 8.00 h', () => {
        const p = person(build(withAuto('15:00', '23:00'), fx.at('2026-12-21', '08:00')), 'พนักงาน ก (ทดสอบ)');
        assert.equal(p.days.find(d => d.date === '2026-12-16').hours, 8);
    });

    test('the email and the daily CSV say it was automatic', () => {
        const report = build(withAuto('07:24', '16:24'), fx.at('2026-12-21', '08:00'));
        assert.match(renderEmail(report, { generatedAt: fx.RUN_AT }).html, /ออกงานอัตโนมัติ 1 วัน/);
        assert.match(renderDailyCsv(report), /ออกงานอัตโนมัติ \(นับไม่เกิน 9 ชม\.\)/);
    });

    test('a normal clock-out is not flagged', () => {
        assert.ok(build().people.every(p => p.flags.autoOut.length === 0));
    });
});
