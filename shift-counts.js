import { addDays, QUICK_SHIFTS, dayState, shortShift } from './extern-shift.js?v=4.07';

// Release requires the aggregate read rule and owner approval (SHIFT-TOTALS.md).
export const COUNTS_ENABLED = true;
export const MAX_AGE = 60 * 60 * 1000;
export const externTeam = dept => ['Pharmacist Extern', '🎓 Pharmacist Extern'].includes(dept);
// A shift with enough people says so without the exact number (owner, 1 Jan 2027).
export const countText = n => n > 2 ? '3+' : String(n);
const labels = QUICK_SHIFTS.map(pair => shortShift(pair.join('-')));

// Rebuild, never increment. Only canonical document keys for approved members count.
export function totals(start, members, docs) {
    const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    const days = dates.map(() => labels.map(() => 0));
    const seen = new Set();
    for (const doc of docs) {
        const s = doc.data(), day = dates.indexOf(s.date);
        if (day < 0 || !members.has(s.userId) || doc.id !== s.userId + '_' + s.date || seen.has(doc.id)) continue;
        if (typeof s.shiftDetail !== 'string' || dayState(s).state !== 'ok') continue;
        const slot = labels.indexOf(shortShift(s.shiftDetail));
        if (slot < 0 || (s.shiftDetail.match(/\d{1,2}[:.]\d{2}/g) || []).length !== 2) continue;
        seen.add(doc.id);
        days[day][slot]++;
    }
    return { start, days: days.map(row => row.join(',')) };
}

// Match the rule for all seven rows. A verified zero is as useful as a one.
export function readCounts(data, date, now = Date.now()) {
    const at = typeof data?.at?.toMillis === 'function' ? data.at.toMillis() : NaN;
    if (!Number.isFinite(at) || at - now > 60000 || now - at >= MAX_AGE || !Array.isArray(data.days) ||
        data.days.length !== 7 || !/^\d{4}-\d\d-\d\d$/.test(data.start)) return null;
    const i = (Date.parse(date) - Date.parse(data.start)) / 86400000;
    if (!Number.isInteger(i) || i < 0 || i >= 7) return null;
    for (const day of data.days) {
        if (typeof day !== 'string' || !/^\d{1,6}(,\d{1,6}){4}$/.test(day)) return null;
    }
    const row = data.days[i];
    return { counts: row.split(',').map(Number), time: new Date(at + 7 * 3600000).toISOString().slice(11, 16) };
}
