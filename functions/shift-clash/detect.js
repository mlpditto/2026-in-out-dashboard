/**
 * Same-shift alert (owner, 25 Dec 2026): when a Pharmacist Extern hands in a shift that
 * another Pharmacist Extern already has on the same day, the owner gets an email at once.
 *
 * Pure functions only - no Firestore, no mail - so `npm test` can run them on made-up data.
 *
 * What counts as "the same" (CLASH_MODE):
 *   'exact'   - same start and same end on the same day (default; "ส่งเวลาซ้ำกัน")
 *   'overlap' - any shared minute on the same day
 * A day off, a leave and roster text with no clock range never clash.
 */
const { parseShiftTimes } = require('../cafe-report/hours');

const CLASH_MODE = 'exact';

// "Pharmacist Extern" and the registration value "🎓 Pharmacist Extern" (same test as extern-shift.js).
const isExternDept = (dept) => /pharmacist\s*extern/i.test(dept || '');

// Same leave / day-off tests the employee page uses (extern-shift.js dayState).
function shiftRange(shiftDetail) {
    const detail = String(shiftDetail || '');
    if (/ลา|ป่วย|พักร้อน|กิจ|คลอด|บวช/.test(detail.replace(/เวลา/g, ''))) return null;
    if (/หยุด/.test(detail) || /day\s*off/i.test(detail)) return null;
    const t = parseShiftTimes(detail);
    return t ? { start: t.start, end: t.end } : null;
}

const hhmm = (min) => `${String(Math.floor((min % 1440) / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const rangeLabel = (r) => `${hhmm(r.start)} - ${hhmm(r.end)}`;

function rangesClash(a, b, mode = CLASH_MODE) {
    if (!a || !b) return false;
    if (mode === 'overlap') return a.start < b.end && b.start < a.end;
    return a.start === b.start && a.end === b.end;
}

// The number the employee page writes on every hand-in (submitBatch) or change (editBatch).
// The admin roster copies both unchanged, so a different value means the person sent it.
function batchOf(sched) {
    if (!sched) return null;
    const nums = [sched.submitBatch, sched.editBatch].filter(n => typeof n === 'number' && Number.isFinite(n));
    return nums.length ? Math.max(...nums) : null;
}

/**
 * Is this write a hand-in (or a change) sent by the person, with a shift time that is new?
 * An admin edit, a delete, and a re-send of the very same time are not.
 */
function isUserHandIn(before, after) {
    if (!after || !after.userId || !after.date) return false;
    const batch = batchOf(after);
    if (batch === null || batch === batchOf(before)) return false;
    const now = shiftRange(after.shiftDetail);
    if (!now) return false;
    const was = shiftRange(before && before.shiftDetail);
    return !(was && was.start === now.start && was.end === now.end);
}

/**
 * @param {object[]} mine     schedules documents of one hand-in (one person, one batch)
 * @param {object[]} sameDays every schedules document dated on those days
 * @param {object}   users    userId -> users document (only Approved Pharmacist Extern count)
 * @returns {{date, range, label, mineDetail, others: {userId, name, label}[]}[]} sorted by date
 */
function findClashes(mine, sameDays, users, mode = CLASH_MODE) {
    const isExtern = (uid) => {
        const u = users && users[uid];
        return !!u && isExternDept(u.dept || u.department) && (u.status === undefined || u.status === 'Approved');
    };
    const out = [];
    (mine || []).forEach(m => {
        const range = shiftRange(m.shiftDetail);
        if (!range || !isExtern(m.userId)) return;
        const others = (sameDays || [])
            .filter(o => o.date === m.date && o.userId && o.userId !== m.userId && isExtern(o.userId))
            .map(o => ({ o, r: shiftRange(o.shiftDetail) }))
            .filter(x => rangesClash(range, x.r, mode))
            .map(x => ({ userId: x.o.userId, name: (users[x.o.userId].name || x.o.name || '(ไม่มีชื่อ)'), label: rangeLabel(x.r) }))
            .sort((a, b) => a.name.localeCompare(b.name, 'th'));
        if (others.length) out.push({ date: m.date, range, label: rangeLabel(range), others });
    });
    return out.sort((a, b) => a.date.localeCompare(b.date));
}

module.exports = { CLASH_MODE, isExternDept, shiftRange, rangeLabel, rangesClash, batchOf, isUserHandIn, findClashes };
