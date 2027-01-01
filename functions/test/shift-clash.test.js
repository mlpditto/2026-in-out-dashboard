/**
 * Same-shift alert - run with `npm test` inside functions/.
 * Made-up people only ("(ทดสอบ)"); no Firestore, no mail.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const { shiftRange, rangesClash, batchOf, isUserHandIn, findClashes, isExternDept } = require('../shift-clash/detect');
const { handleScheduleWrite, renderClashEmail } = require('../shift-clash/run');

const EXT = '🎓 Pharmacist Extern';
const users = {
    'U-x1': { name: 'เอ็กซ์เทิร์น ก (ทดสอบ)', dept: EXT, status: 'Approved' },
    'U-x2': { name: 'เอ็กซ์เทิร์น ข (ทดสอบ)', dept: 'Pharmacist Extern', status: 'Approved' },
    'U-x3': { name: 'เอ็กซ์เทิร์น ค (ทดสอบ)', dept: EXT, status: 'Approved' },
    'U-x4': { name: 'เอ็กซ์เทิร์น ง (ทดสอบ)', dept: EXT, status: 'Pending' },
    'U-p1': { name: 'เภสัชกร จ (ทดสอบ)', dept: 'Pharmacist', status: 'Approved' },
    'U-i1': { name: 'อินเทิร์น ฉ (ทดสอบ)', dept: 'Pharmacist Intern (ex)', status: 'Approved' }
};
const S = (userId, date, shiftDetail, extra = {}) => ({ userId, date, shiftDetail, name: users[userId]?.name, ...extra });
const T = (a, b) => `⏰ ${a} - ${b}`;
const OFF = '🚫 หยุด (Day Off)';

describe('reading a shift', () => {
    test('a clock range is read; day off, leave and free text are not shifts', () => {
        assert.deepEqual(shiftRange(T('09:00', '18:00')), { start: 540, end: 1080 });
        assert.deepEqual(shiftRange('☀️ เช้า (08:30-17:00)'), { start: 510, end: 1020 });
        assert.equal(shiftRange(OFF), null);
        assert.equal(shiftRange('ลาป่วย 09:00 - 18:00'), null);
        assert.equal(shiftRange('แล้วแต่ร้าน'), null);
        assert.equal(shiftRange(undefined), null);
    });
    test('"แจ้งเวลา..." is not read as leave', () => {
        assert.deepEqual(shiftRange('แจ้งเวลา 10:00 - 19:00'), { start: 600, end: 1140 });
    });
    test('exact: only the same start and end; overlap: any shared minute', () => {
        const a = shiftRange(T('09:00', '18:00')), b = shiftRange(T('10:00', '19:00')), c = shiftRange(T('18:00', '21:00'));
        assert.equal(rangesClash(a, a, 'exact'), true);
        assert.equal(rangesClash(a, b, 'exact'), false);
        assert.equal(rangesClash(a, b, 'overlap'), true);
        assert.equal(rangesClash(a, c, 'overlap'), false);   // back to back is not shared time
        assert.equal(rangesClash(a, null), false);
    });
    test('only Pharmacist Extern is Extern', () => {
        assert.equal(isExternDept(EXT), true);
        assert.equal(isExternDept('Pharmacist Intern (ex)'), false);
        assert.equal(isExternDept('Pharmacist'), false);
    });
});

describe('which writes are a hand-in by the person', () => {
    const fresh = S('U-x1', '2026-12-28', T('09:00', '18:00'), { submitBatch: 1000 });
    test('a new hand-in is', () => assert.equal(isUserHandIn(undefined, fresh), true));
    test('a change of the time is (editBatch moves)', () => {
        assert.equal(isUserHandIn(fresh, { ...fresh, shiftDetail: T('10:00', '19:00'), editBatch: 2000 }), true);
    });
    test('sending the very same time again is not', () => {
        assert.equal(isUserHandIn(fresh, { ...fresh, editBatch: 2000 }), false);
    });
    test('an admin edit keeps the marks, so it is not', () => {
        assert.equal(isUserHandIn(fresh, { ...fresh, shiftDetail: T('10:00', '19:00') }), false);
    });
    test('a roster entry with no marks (other departments, admin roster) is not', () => {
        assert.equal(isUserHandIn(undefined, S('U-p1', '2026-12-28', T('09:00', '18:00'))), false);
    });
    test('a day off and a delete are not', () => {
        assert.equal(isUserHandIn(undefined, S('U-x1', '2026-12-28', OFF, { submitBatch: 1000 })), false);
        assert.equal(isUserHandIn(fresh, undefined), false);
    });
    test('batchOf is the newest of submitBatch / editBatch', () => {
        assert.equal(batchOf({ submitBatch: 1000, editBatch: 2000 }), 2000);
        assert.equal(batchOf({}), null);
    });
});

describe('finding the same shift', () => {
    const mine = [S('U-x1', '2026-12-28', T('09:00', '18:00'), { submitBatch: 1000 }), S('U-x1', '2026-12-29', T('09:00', '18:00'), { submitBatch: 1000 })];
    test('same day, same time, another Extern: reported with the name', () => {
        const got = findClashes(mine, [...mine, S('U-x2', '2026-12-28', T('09:00', '18:00'))], users);
        assert.equal(got.length, 1);
        assert.equal(got[0].date, '2026-12-28');
        assert.equal(got[0].label, '09:00 - 18:00');
        assert.deepEqual(got[0].others.map(o => o.userId), ['U-x2']);
    });
    test('same time written another way still counts', () => {
        assert.equal(findClashes(mine, [S('U-x2', '2026-12-28', '☀️ เช้า (09:00-18:00)')], users).length, 1);
    });
    test('another day, another time, a day off: nothing', () => {
        const others = [S('U-x2', '2026-12-30', T('09:00', '18:00')), S('U-x2', '2026-12-28', T('10:00', '19:00')), S('U-x3', '2026-12-28', OFF)];
        assert.deepEqual(findClashes(mine, others, users), []);
    });
    test('other departments, Intern and an account not approved yet are left out', () => {
        const others = ['U-p1', 'U-i1', 'U-x4', 'U-unknown'].map(u => S(u, '2026-12-28', T('09:00', '18:00')));
        assert.deepEqual(findClashes(mine, others, users), []);
    });
    test('three people on one shift: one row, both others named', () => {
        const got = findClashes(mine, [S('U-x3', '2026-12-28', T('09:00', '18:00')), S('U-x2', '2026-12-28', T('09:00', '18:00'))], users);
        assert.equal(got.length, 1);
        assert.deepEqual(got[0].others.map(o => o.userId), ['U-x2', 'U-x3']);
    });
});

// A stand-in for firestoreStore(db): same four calls, kept in memory.
function fakeStore(scheds) {
    const claimed = {};
    return {
        claimed,
        schedulesOfUser: async (uid) => scheds.filter(s => s.userId === uid),
        schedulesOnDates: async (dates) => scheds.filter(s => dates.includes(s.date)),
        usersByIds: async (ids) => Object.fromEntries(ids.filter(id => users[id]).map(id => [id, users[id]])),
        claimNewDates: async (key, meta, dates) => {
            const done = claimed[key] || [];
            const fresh = dates.filter(d => !done.includes(d));
            claimed[key] = [...done, ...fresh];
            return fresh;
        }
    };
}
const run = (store, before, after, extra = {}) => {
    const sent = [];
    return handleScheduleWrite({ store, before, after, settleMs: 0, log: () => {}, mail: { from: 'f', to: 't', appPassword: 'p' },
        send: async (email, mail) => { sent.push({ email, mail }); return 'msg-1'; }, ...extra }).then(r => ({ r, sent }));
};

describe('one write in, at most one email out', () => {
    const week = ['2026-12-28', '2026-12-29', '2026-12-30'].map(d => S('U-x1', d, T('09:00', '18:00'), { submitBatch: 5000 }));
    const other = [S('U-x2', '2026-12-28', T('09:00', '18:00'), { submitBatch: 100 }), S('U-x2', '2026-12-30', T('09:00', '18:00'), { submitBatch: 100 })];

    test('a clash sends one email with every clashing day of that press', async () => {
        const { r, sent } = await run(fakeStore([...week, ...other]), undefined, week[0]);
        assert.equal(r.sent, true);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].mail.to, 't');
        assert.match(sent[0].email.subject, /ส่งเวรซ้ำกัน 2 วัน/);
        assert.match(sent[0].email.text, /28 ธ\.ค\. 09:00 - 18:00/);
        assert.match(sent[0].email.text, /30 ธ\.ค\./);
        assert.doesNotMatch(sent[0].email.text, /29 ธ\.ค\./);
        assert.match(sent[0].email.html, /เอ็กซ์เทิร์น ข \(ทดสอบ\)/);
    });
    test('the other writes of the same press send nothing more', async () => {
        const store = fakeStore([...week, ...other]);
        const all = [];
        for (const w of week) all.push(...(await run(store, undefined, w)).sent);
        assert.equal(all.length, 1);
    });
    test('a day that lands later in the same press is reported once, on its own', async () => {
        const scheds = [week[0], ...other];
        const store = fakeStore(scheds);
        const a = await run(store, undefined, week[0]);
        scheds.push(week[2]);
        const b = await run(store, undefined, week[2]);
        assert.equal(a.sent.length, 1);
        assert.equal(b.sent.length, 1);
        assert.match(b.sent[0].email.subject, /30 ธ\.ค\./);
        assert.doesNotMatch(b.sent[0].email.text, /28 ธ\.ค\./);
    });
    test('no clash, an admin edit, another department: no email and nothing noted', async () => {
        const store = fakeStore([...week, S('U-p1', '2026-12-28', T('09:00', '18:00'))]);
        assert.equal((await run(store, undefined, week[0])).r.reason, 'no-clash');
        assert.equal((await run(store, week[0], { ...week[0], shiftDetail: T('10:00', '19:00') })).r.reason, 'not-a-hand-in');
        assert.equal((await run(store, undefined, S('U-p1', '2026-12-28', T('09:00', '18:00')))).r.reason, 'not-a-hand-in');
        assert.deepEqual(store.claimed, {});
    });
    test('changing to a time somebody else has is reported; the old batch does not hide it', async () => {
        const first = S('U-x1', '2026-12-28', T('10:00', '19:00'), { submitBatch: 5000 });
        const changed = { ...first, shiftDetail: T('09:00', '18:00'), editBatch: 6000 };
        const { sent } = await run(fakeStore([changed, other[0]]), first, changed);
        assert.equal(sent.length, 1);
        assert.match(sent[0].email.subject, /28 ธ\.ค\. 09:00 - 18:00 \(2 คน\)/);
    });
    test('dry run builds the email, sends nothing, notes nothing', async () => {
        const store = fakeStore([...week, ...other]);
        const { r, sent } = await run(store, undefined, week[0], { dryRun: true });
        assert.equal(r.reason, 'dry-run');
        assert.equal(sent.length, 0);
        assert.deepEqual(store.claimed, {});
    });
    test('a failed send is not swallowed', async () => {
        await assert.rejects(run(fakeStore([...week, ...other]), undefined, week[0], { send: async () => { throw new Error('smtp down'); } }), /smtp down/);
    });
});

describe('the email', () => {
    test('names are escaped in the HTML and the admin page is linked', () => {
        const email = renderClashEmail({ senderName: 'A <b>', clashes: [{ date: '2026-12-28', label: '09:00 - 18:00', others: [{ userId: 'u', name: 'B & C' }] }] });
        assert.match(email.html, /A &lt;b&gt;/);
        assert.match(email.html, /B &amp; C/);
        assert.match(email.html, /in-out-dashboard\.web\.app\/admin\.html/);
        assert.deepEqual(email.attachments, []);
    });
});
