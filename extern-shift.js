// LIFF v4.03 / admin v4.06: Pharmacist Extern hands in shifts ahead of time.
//
// Shared by index.html (employee page) and admin.js (staff list). Nothing here touches
// Firestore or the DOM, so `node --test test/extern-shift.test.mjs` can run it as is.
//
// The rule (owner, 24 Dec 2026):
//   - only the department "Pharmacist Extern"; every other department is untouched
//   - shifts of a week (Monday - Sunday) are due by Friday 20:00 Thai time of the week before
//   - a shift handed in after that - including on the working day itself - is still approved
//     at once and the person can clock in, but the schedule document is marked lateSubmit
//   - the stored department stays "Pharmacist Extern"; only the label on screen says "Extern"
// Decided by the owner the same day:
//   1. changing a shift that is already on the roster is never "late"; after the deadline it
//      is marked editedAfterDeadline ("แก้เวร") and counted on its own
//   2. nothing is late during the first 7 days of the account (registrationDate / createdAt)
//   3. a day covered by a leave request that is still Pending shows "รออนุมัติลา" and is not
//      counted as missing; a rejected request makes it missing again
//   4. an admin edit of the roster keeps the hand-in marks of the document it replaces

const TH_OFFSET_MS = 7 * 3600e3;   // Thailand has no daylight saving time
const DAY_MS = 86400e3;

export const EXTERN_LABEL = 'Extern';
export const DEADLINE_LABEL = 'ศ. 20:00';
export const DAY_OFF_DETAIL = '🚫 หยุด (Day Off)';   // same text the admin roster writes for OFF
export const TH_DOW = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

// "Pharmacist Extern" and the registration value "🎓 Pharmacist Extern". Not "Pharmacist Intern (ex)".
export const isExternDept = (dept) => /pharmacist\s*extern/i.test(dept || '');

// What people read. The value in the database is never changed.
export const deptLabel = (dept) => (isExternDept(dept) ? EXTERN_LABEL : (dept || ''));

// ---- dates: plain YYYY-MM-DD strings, read as Thai calendar days ----
const dayMs = (ds) => Date.parse(ds + 'T00:00:00+07:00');
export const thaiDateStr = (ms) => new Date(ms + TH_OFFSET_MS).toISOString().slice(0, 10);
export const addDays = (ds, n) => thaiDateStr(dayMs(ds) + n * DAY_MS);
export const dowOf = (ds) => new Date(dayMs(ds) + TH_OFFSET_MS).getUTCDay();   // 0 = Sunday
export const weekMonday = (ds) => addDays(ds, -((dowOf(ds) + 6) % 7));

// Friday 20:00 (Thai time) of the week before the Monday - Sunday week that holds `ds`.
export const submitDeadlineMs = (ds) => dayMs(addDays(weekMonday(ds), -3)) + 20 * 3600e3;

// 20:00:00 sharp is still on time.
export const isLateSubmit = (ds, nowMs) => nowMs > submitDeadlineMs(ds);

// "⏰ 09:00 - 18:00" -> "09-18", "☀️ เช้า (08:30-17:00)" -> "08:30-17". No times -> "".
export function shortShift(detail) {
    const m = /(\d{1,2})[:.](\d{2})\s*[-–]\s*(\d{1,2})[:.](\d{2})/.exec(detail || '');
    if (!m) return '';
    const part = (h, min) => h.padStart(2, '0') + (min === '00' ? '' : ':' + min);
    return `${part(m[1], m[2])}-${part(m[3], m[4])}`;
}

// One schedules document (or none) -> what the day cell shows.
// The leave / day-off tests are the same ones loadHistory() in index.html uses.
export function dayState(sched) {
    if (!sched) return { state: 'miss', label: '', late: false };
    const detail = sched.shiftDetail || '';
    const leaveProbe = detail.replace(/เวลา/g, '');   // "แจ้งเวลา..." must not read as ลา
    if (/ลา|ป่วย|พักร้อน|กิจ|คลอด|บวช/.test(leaveProbe)) return { state: 'leave', label: '', late: false };
    if (/หยุด/.test(detail) || /day\s*off/i.test(detail)) return { state: 'off', label: '', late: false };
    return { state: 'ok', label: shortShift(detail), late: sched.lateSubmit === true };
}

// Today and the six days after it. `byDate` maps YYYY-MM-DD -> schedules document.
// `pending` (optional) is pendingLeaveRanges(): a day with nothing on the roster that a
// waiting leave request covers reads "pending", not "miss".
export function next7(todayStr, byDate, pending) {
    return Array.from({ length: 7 }, (_, i) => {
        const date = addDays(todayStr, i);
        const st = dayState(byDate?.[date]);
        if (st.state === 'ok' && byDate[date].unsure === true && st.label) st.unsure = true;
        const wait = st.state === 'miss' && (pending || []).find(r => r.start <= date && date <= r.end);
        return { date, dow: TH_DOW[dowOf(date)], dom: Number(date.slice(8)), isToday: i === 0, ...st, ...(wait ? { state: 'pending', leaveType: wait.type } : {}) };
    });
}

// leave_requests documents -> the date ranges still waiting for the admin. An approved request
// is on the roster already, a rejected one counts for nothing, and the auto-approved work
// schedule notice is not leave.
export function pendingLeaveRanges(requests) {
    return (requests || [])
        .filter(r => r.status === 'Pending' && r.type !== 'แจ้งเวลาปฏิบัติงาน' && r.startDate && r.endDate)
        .map(r => ({ start: r.startDate, end: r.endDate, type: r.type || '' }));
}

export const missingCount = (days) => days.filter(d => d.state === 'miss').length;

// The first unbroken run of days with nothing handed in: the range the form opens with.
// Days are filled run by run, so a day that is already in is never overwritten.
export function firstMissingRun(days) {
    const start = days.findIndex(d => d.state === 'miss');
    if (start < 0) return null;
    let end = start;
    while (end + 1 < days.length && days[end + 1].state === 'miss') end++;
    return { start: days[start].date, end: days[end].date, count: end - start + 1 };
}

// Late hand-ins among the shifts dated in the month of `monthStr` (YYYY-MM). One hand-in of
// a whole week counts once: its documents share one submitBatch.
export function lateCount(scheds, monthStr) {
    const seen = new Set();
    (scheds || []).forEach(s => {
        if (s.lateSubmit !== true || !(s.date || '').startsWith(monthStr)) return;
        seen.add(s.submitBatch != null ? 'b' + s.submitBatch : 'd' + s.date);
    });
    return seen.size;
}

// "แก้เวร": changes made after the deadline to shifts dated in that month. One change of
// several days counts once (editBatch). Never part of lateCount.
export function editCount(scheds, monthStr) {
    const seen = new Set();
    (scheds || []).forEach(s => {
        if (s.editedAfterDeadline !== true || !(s.date || '').startsWith(monthStr)) return;
        seen.add(s.editBatch != null ? 'b' + s.editBatch : 'd' + s.date);
    });
    return seen.size;
}

// When the account was created, in ms: registrationDate, else createdAt (both are written at
// registration). Firestore Timestamp, { seconds }, Date, ISO string or ms. Nothing usable -> null.
export function accountStartMs(user) {
    const v = user?.registrationDate || user?.createdAt;
    if (!v) return null;
    const ms = typeof v.toDate === 'function' ? v.toDate().getTime() : typeof v.seconds === 'number' ? v.seconds * 1000
        : v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
}
export const FIRST_WEEK_DAYS = 7;
export const inFirstWeek = (nowMs, startMs) => startMs != null && nowMs >= startMs && nowMs < startMs + FIRST_WEEK_DAYS * DAY_MS;

// The hand-in marks kept on a schedules document. The admin roster copies them over when it
// rewrites a day, so a late mark does not vanish with an admin edit.
export const STAMP_KEYS = ['lateSubmit', 'submitBatch', 'submitDeadline', 'submittedAt', 'firstWeekGrace', 'editedAfterDeadline', 'editBatch', 'editedAt'];
export function keepStamp(existing) {
    const out = {};
    STAMP_KEYS.forEach(k => { if (existing && existing[k] !== undefined) out[k] = existing[k]; });
    return out;
}

// The extra fields an Extern write puts on a schedules document (other departments add none).
// `existing` is the document already there for that day, if any. submittedAt / editedAt are
// server timestamps and are added by the page.
//   nothing there yet -> a hand-in: late after the deadline, unless the account is in its first week
//   something there   -> a change: what was handed in keeps its marks (on time stays on time,
//                        late stays late); after the deadline it is marked editedAfterDeadline
export function stampFor(ds, nowMs, existing, startMs) {
    const overdue = isLateSubmit(ds, nowMs);
    const fresh = { submitBatch: nowMs, submitDeadline: new Date(submitDeadlineMs(ds)).toISOString() };
    if (!existing) {
        const grace = overdue && inFirstWeek(nowMs, startMs);
        return { lateSubmit: overdue && !grace, ...fresh, ...(grace ? { firstWeekGrace: true } : {}) };
    }
    const kept = keepStamp(existing);
    delete kept.editedAt;   // the page writes a new one
    return {
        ...(existing.submitBatch != null ? {} : fresh), ...kept, lateSubmit: existing.lateSubmit === true,
        ...(overdue || existing.editedAfterDeadline === true ? { editedAfterDeadline: true } : {}), editBatch: nowMs
    };
}

// ---- inline picker (owner, 24 Dec 2026: pick the shift under the strip, no full-page form) ----
// A choice is { start: '09:00', end: '18:00' } or { off: true }. Choices are only kept on the
// page ("drafts", date -> choice) until the person presses the one send button.
export const QUICK_SHIFTS = [['08:00', '17:00'], ['09:00', '18:00'], ['10:00', '19:00'], ['11:00', '20:00'], ['12:00', '21:00']];
export const choiceDetail = (c) => (c.off ? DAY_OFF_DETAIL : `⏰ ${c.start} - ${c.end}`);   // the shiftDetail the form writes
export const choiceLabel = (c) => (c.off ? 'หยุด' : shortShift(choiceDetail(c)));
export const sameChoice = (a, b) => !!a && !!b && (a.off ? !!b.off : !b.off && a.start === b.start && a.end === b.end);
export const validTimes = (start, end) => /^\d\d:\d\d$/.test(start || '') && /^\d\d:\d\d$/.test(end || '') && start < end;

// Put a choice on the tapped day, or on every day that still has nothing handed in.
// A day that already has a shift, a day off or leave is never touched.
export function applyChoice(days, drafts, selDate, choice, all) {
    const out = { ...drafts };
    days.forEach(d => { if (d.state === 'miss' && (all || d.date === selDate)) out[d.date] = choice; });
    return out;
}

// After the roster is read again: forget choices for days that are no longer missing.
export function pruneDrafts(days, drafts) {
    const out = {};
    days.forEach(d => { if (d.state === 'miss' && drafts?.[d.date]) out[d.date] = drafts[d.date]; });
    return out;
}

// Neighbouring days with the same choice go out as one notice, like one date range in the form.
export function draftGroups(drafts) {
    const groups = [];
    Object.keys(drafts || {}).sort().forEach(date => {
        const g = groups[groups.length - 1];
        if (g && addDays(g.end, 1) === date && !!g.choice.unsure === !!drafts[date].unsure && sameChoice(g.choice, drafts[date])) { g.end = date; g.dates.push(date); }
        else groups.push({ start: date, end: date, choice: drafts[date], dates: [date] });
    });
    return groups;
}

// ---- line icons (from the owner-picked mock v2). Decorative: the control carries the label. ----
const PATHS = {
    cap: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.5V16c3 2.5 9 2.5 12 0v-4.5"/><path d="M22 9v6"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    cup: '<path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 10h2a2 2 0 0 1 0 5h-2"/><path d="M8 3v3M12 3v3"/>',
    clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2"/><path d="M9 2h6"/>',
    enter: '<path d="M14 4h5v16h-5"/><path d="M3 12h11M10 8l4 4-4 4"/>',
    pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
    hourglass: '<path d="M6 3h12M6 21h12"/><path d="M7 3v3c0 3 5 4 5 6s-5 3-5 6v3"/><path d="M17 3v3c0 3-5 4-5 6s5 3 5 6v3"/>'
};
export const icon = (name, size = 18) =>
    `<svg class="xs-ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] || ''}</svg>`;

const STATE_WORD = { ok: 'ส่งแล้ว', miss: 'ยังไม่ส่ง', off: 'หยุด', leave: 'ลา', pending: 'รออนุมัติลา' };
export const stateIcon = (d) => (d.state === 'ok' ? (d.late ? 'clock' : 'check') : d.state === 'miss' ? 'plus' : d.state === 'pending' ? 'hourglass' : 'cup');
// Thai sentence for screen readers, e.g. "พฤ 24 ส่งแล้ว 09-18" / "อ 29 ยังไม่ส่ง".
export const dayAria = (d) => `${d.dow} ${d.dom} ${d.unsure ? 'ยังไม่แน่ใจ ' : ''}${d.state === 'ok' && d.late ? 'ส่งช้า' : STATE_WORD[d.state]}${d.label ? ' ' + d.label : ''}`;

// Confirm by patching the original row. A stale screen must never undo an admin edit.
export function revision(old, shown, choice, now) {
    if (!old || old.unsure !== true || old.shiftDetail !== shown.shiftDetail ||
        old.submitBatch !== shown.submitBatch || old.editBatch !== shown.editBatch ||
        old.date !== shown.date || old.userId !== shown.userId) throw Error('เวรเปลี่ยนแล้ว กรุณาตรวจอีกครั้ง');
    if (!choice) return { unsure: false };
    if (!choice.off && !validTimes(choice.start, choice.end)) throw Error('เลือกกะก่อน');
    const shiftDetail = choice.off ? DAY_OFF_DETAIL : `⏰ ${choice.start} - ${choice.end}`;
    return { ...stampFor(old.date, now, old), shiftDetail, reason: shiftDetail,
        unsure: !choice.off && choice.unsure === true };
}
