/**
 * Thai-time helpers for the weekly CAFE report.
 *
 * Cloud Functions run in UTC, while the dashboard groups everything by the browser's local
 * (Thai) date with toLocaleDateString('sv'). Thailand has no daylight saving, so a fixed
 * +7 hour shift gives exactly the same calendar days and clock times the admin page shows.
 */
const BKK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const TH_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const TH_DAY_SHORT = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

/** Firestore Timestamp, {seconds}, Date, number or ISO string -> Date (or null). */
function toDate(value) {
    if (!value) return null;
    if (value instanceof Date) return value;
    if (typeof value.toDate === 'function') return value.toDate();
    if (typeof value.seconds === 'number') return new Date(value.seconds * 1000);
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}

/** The Thai calendar date of an instant as YYYY-MM-DD (same as toLocaleDateString('sv') in Thailand). */
function bkkDateKey(date) {
    return new Date(date.getTime() + BKK_OFFSET_MS).toISOString().slice(0, 10);
}

/** Minutes after Thai midnight of an instant. */
function bkkMinutesOfDay(date) {
    const t = new Date(date.getTime() + BKK_OFFSET_MS);
    return t.getUTCHours() * 60 + t.getUTCMinutes();
}

/** The UTC instant of 00:00 Thai time on a YYYY-MM-DD date. */
function bkkMidnight(dateKey) {
    return new Date(Date.parse(`${dateKey}T00:00:00Z`) - BKK_OFFSET_MS);
}

function addDays(dateKey, n) {
    return new Date(Date.parse(`${dateKey}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The full Monday-Sunday week before the one that contains `now`, in Thai time.
 * Run at Monday 08:00 it returns last Monday 00:00 to yesterday (Sunday) 23:59:59.999.
 */
function previousWeekRange(now = new Date()) {
    const todayKey = bkkDateKey(now);
    const dow = new Date(`${todayKey}T00:00:00Z`).getUTCDay(); // 0 = Sunday
    const thisMonday = addDays(todayKey, -((dow + 6) % 7));
    const startKey = addDays(thisMonday, -7);
    const endKey = addDays(thisMonday, -1);
    const dates = [];
    for (let i = 0; i < 7; i++) dates.push(addDays(startKey, i));
    return {
        startKey,
        endKey,
        dates,
        start: bkkMidnight(startKey),
        end: new Date(bkkMidnight(thisMonday).getTime() - 1)
    };
}

/** "7 ธ.ค. 2569" (Buddhist year). */
function thaiDate(dateKey, { withYear = true, withDay = false } = {}) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dow = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
    const day = withDay ? `${TH_DAY_SHORT[dow]} ` : '';
    return `${day}${d} ${TH_MONTHS_SHORT[m - 1]}${withYear ? ` ${y + 543}` : ''}`;
}

/** "HH:MM" in Thai time. */
function bkkClock(date) {
    const mins = bkkMinutesOfDay(date);
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

module.exports = {
    BKK_OFFSET_MS,
    toDate,
    bkkDateKey,
    bkkMinutesOfDay,
    bkkMidnight,
    addDays,
    previousWeekRange,
    thaiDate,
    bkkClock
};
