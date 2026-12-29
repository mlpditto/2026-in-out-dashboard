import { addDays, QUICK_SHIFTS, dayState, shortShift } from './extern-shift.js?v=4.07';

// Keep off until the owner has checked free quota and deployed the read rule.
export const COUNTS_ENABLED = false;
export const MAX_AGE = 60 * 60 * 1000;
export const externTeam = dept => ['Pharmacist Extern', '🎓 Pharmacist Extern'].includes(dept);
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

// Firestore does not store nested arrays. Validate a whole day before displaying even a zero.
export function readCounts(data, date, now = Date.now()) {
    const at = data?.at?.toMillis?.();
    if (!Number.isFinite(at) || at - now > 60000 || now - at >= MAX_AGE || !Array.isArray(data.days) ||
        data.days.length !== 7 || !/^\d{4}-\d\d-\d\d$/.test(data.start)) return null;
    const i = (Date.parse(date) - Date.parse(data.start)) / 86400000;
    const row = data.days[i];
    if (typeof row !== 'string' || !/^\d{1,6}(,\d{1,6}){4}$/.test(row)) return null;
    return { counts: row.split(',').map(Number), time: new Date(at + 7 * 3600000).toISOString().slice(11, 16) };
}
