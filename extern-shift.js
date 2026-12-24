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
export function next7(todayStr, byDate) {
    return Array.from({ length: 7 }, (_, i) => {
        const date = addDays(todayStr, i);
        return { date, dow: TH_DOW[dowOf(date)], dom: Number(date.slice(8)), isToday: i === 0, ...dayState(byDate?.[date]) };
    });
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

// The extra fields an Extern hand-in adds to a schedules document. Other departments add none.
export function submitStamp(ds, nowMs) {
    return { lateSubmit: isLateSubmit(ds, nowMs), submitBatch: nowMs, submitDeadline: new Date(submitDeadlineMs(ds)).toISOString() };
}

// ---- line icons (from the owner-picked mock v2). Decorative: the control carries the label. ----
const PATHS = {
    cap: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11.5V16c3 2.5 9 2.5 12 0v-4.5"/><path d="M22 9v6"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    cup: '<path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 10h2a2 2 0 0 1 0 5h-2"/><path d="M8 3v3M12 3v3"/>',
    clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2"/><path d="M9 2h6"/>',
    enter: '<path d="M14 4h5v16h-5"/><path d="M3 12h11M10 8l4 4-4 4"/>'
};
export const icon = (name, size = 18) =>
    `<svg class="xs-ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] || ''}</svg>`;

const STATE_WORD = { ok: 'ส่งแล้ว', miss: 'ยังไม่ส่ง', off: 'หยุด', leave: 'ลา' };
export const stateIcon = (d) => (d.state === 'ok' ? (d.late ? 'clock' : 'check') : d.state === 'miss' ? 'plus' : 'cup');
// Thai sentence for screen readers, e.g. "พฤ 24 ส่งแล้ว 09-18" / "อ 29 ยังไม่ส่ง".
export const dayAria = (d) => `${d.dow} ${d.dom} ${d.state === 'ok' && d.late ? 'ส่งช้า' : STATE_WORD[d.state]}${d.label ? ' ' + d.label : ''}`;
