/**
 * Pure calculations for the weekly CAFE hours report. Nothing here touches Firestore or
 * mail, so every rule can be tested with made-up data.
 *
 * The rules deliberately mirror admin.js so the email agrees with the dashboard:
 *   - isCafeRole            -> same regex over dept/position/role/department
 *   - hours per day         -> same pairing as calcHoursFromLogs (เข้างาน then ออกงาน,
 *                              grouped by Thai calendar day, an open เข้างาน earns nothing)
 *   - 12.5 h daily ceiling  -> same MAX_HOURS_PER_DAY as the fairness report
 *   - lateness              -> same as calcLateMinutes (shift start + 5 min grace), judged on
 *                              the day's first เข้างาน like the daily attendance table
 *   - out of radius         -> same office point and 500 m radius as the fairness report
 * The fairness report's 0.8x GPS weight is NOT applied: this report shows real hours.
 */
const { toDate, bkkDateKey, bkkMinutesOfDay, bkkClock } = require('./time');

const DEFAULTS = {
    maxHoursPerDay: 12.5,
    lateGraceMin: 5,
    office: { lat: 13.7367, lng: 100.5231 },
    radiusM: 500
};

const IN = 'เข้างาน';
const OUT = 'ออกงาน';

function isCafeRole(value) {
    if (!value) return false;
    const text = typeof value === 'string'
        ? value
        : [value.dept, value.position, value.role, value.department].filter(Boolean).join(' ');
    return /cafe|คาเฟ่/i.test(text);
}

/** "☕ CAFE (07:30 - 16:30)" -> { start: 450, end: 990, hours: 9 }; null when there is no clock range. */
function parseShiftTimes(shiftDetail) {
    const m = String(shiftDetail || '').match(/(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const start = Number(m[1]) * 60 + Number(m[2]);
    let end = Number(m[3]) * 60 + Number(m[4]);
    if (end <= start) end += 24 * 60; // a shift that ends after midnight
    return { start, end, hours: (end - start) / 60 };
}

/** Same as admin.js getShiftStartMinutes: the first HH:MM in the roster text. */
function shiftStartMinutes(shiftDetail) {
    const m = String(shiftDetail || '').match(/(\d{1,2}):(\d{2})/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function lateMinutes(ts, shiftDetail, graceMin = DEFAULTS.lateGraceMin) {
    const start = shiftStartMinutes(shiftDetail);
    if (start === null || !ts) return 0;
    const late = bkkMinutesOfDay(ts) - start;
    return late > graceMin ? late : 0;
}

/** Roster text with no clock time: a leave, a day off, or something we cannot plan hours for. */
function classifyShift(shiftDetail) {
    const text = String(shiftDetail || '');
    if (!text.trim()) return 'none';
    if (parseShiftTimes(text)) return 'shift';
    if (/ลา|leave/i.test(text)) return 'leave';
    if (/หยุด|day\s*off|\bOFF\b/i.test(text)) return 'off';
    return 'other';
}

function distanceM(a, b) {
    const R = 6371e3;
    const p1 = a.lat * Math.PI / 180, p2 = b.lat * Math.PI / 180;
    const dp = (b.lat - a.lat) * Math.PI / 180, dl = (b.lng - a.lng) * Math.PI / 180;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function isOutOfRadius(location, opts) {
    if (!location || typeof location.lat !== 'number' || typeof location.lng !== 'number') return false;
    return distanceM(location, opts.office) > opts.radiusM;
}

/**
 * One Thai day of one person, paired exactly like calcHoursFromLogs.
 * logs must already be sorted by time.
 */
function pairDay(logs) {
    let inTime = null;
    let hours = 0;
    let orphanOut = false;
    logs.forEach(r => {
        if (r.type === IN) inTime = r.ts;
        else if (r.type === OUT) {
            if (inTime) {
                hours += (r.ts - inTime) / 3600000;
                inTime = null;
            } else {
                orphanOut = true;
            }
        }
    });
    return { rawHours: hours, openIn: inTime !== null, orphanOut };
}

const userKey = u => u.lineUserId || u.id;

/** Approved leave requests -> Set of `${uid}_${date}` inside the week. */
function leaveDaySet(leaves, dates) {
    const set = new Set();
    (leaves || []).forEach(l => {
        if (!l || l.status !== 'Approved' || !l.userId || !l.startDate) return;
        const type = String(l.type || l.leaveType || '');
        if (!/ลา|leave/i.test(type)) return; // work-schedule requests are not leave
        const from = String(l.startDate).slice(0, 10);
        const to = String(l.endDate || l.startDate).slice(0, 10);
        dates.forEach(d => { if (d >= from && d <= to) set.add(`${l.userId}_${d}`); });
    });
    return set;
}

const round2 = n => Math.round(n * 100) / 100;

/**
 * A clock-out the system wrote because the person never pressed the button. Since LIFF
 * v4.02 it is stamped at clock-in + up to 9 h for the day, so it needs no rule here; the
 * day is only flagged so the report can say so.
 */
const isAutoOut = a => a.type === OUT && (a.auto === true || /\(Auto /.test(a.userAgent || ''));

/**
 * Builds the whole report.
 * @param {object} input  { range, users, attendance, schedules, leaves }
 * @param {object} [options] overrides for DEFAULTS
 */
function buildCafeReport({ range, users, attendance, schedules, leaves }, options = {}) {
    const opts = { ...DEFAULTS, ...options };
    const dates = range.dates;
    const inWeek = new Set(dates);

    const staff = (users || [])
        .filter(u => u && u.status === 'Approved' && isCafeRole(u))
        .map(u => ({ uid: userKey(u), name: u.name || '(ไม่มีชื่อ)', empId: u.empId || '', dept: u.dept || u.department || '' }))
        .filter(u => u.uid);
    const staffIds = new Set(staff.map(s => s.uid));

    const logsByUserDay = {};
    (attendance || []).forEach(a => {
        if (!a || !staffIds.has(a.userId)) return;
        const ts = toDate(a.timestamp);
        if (!ts || ts < range.start || ts > range.end) return;
        const key = `${a.userId}_${bkkDateKey(ts)}`;
        (logsByUserDay[key] = logsByUserDay[key] || []).push({ type: a.type, ts, location: a.location, auto: isAutoOut(a) });
    });

    const shiftByUserDay = {};
    (schedules || []).forEach(s => {
        if (s && s.userId && inWeek.has(s.date)) shiftByUserDay[`${s.userId}_${s.date}`] = s.shiftDetail || '';
    });
    const leaveDays = leaveDaySet(leaves, dates);

    const people = staff.map(person => {
        const days = [];
        const flags = { forgotOut: [], orphanOut: [], capped: [], noShow: [], autoOut: [], outOfRadius: 0 };
        let totalHours = 0, scheduledHours = 0, lateCount = 0, lateMins = 0, workDays = 0, leaveCount = 0;

        dates.forEach(date => {
            const key = `${person.uid}_${date}`;
            const logs = (logsByUserDay[key] || []).sort((a, b) => a.ts - b.ts);
            const shiftDetail = shiftByUserDay[key] || '';
            let kind = classifyShift(shiftDetail);
            if (leaveDays.has(key) && kind !== 'shift') kind = 'leave';
            const planned = kind === 'shift' ? parseShiftTimes(shiftDetail).hours : 0;

            const { rawHours, openIn, orphanOut } = pairDay(logs);
            const firstIn = logs.find(l => l.type === IN);
            const lastOut = [...logs].reverse().find(l => l.type === OUT);
            const capped = rawHours > opts.maxHoursPerDay;
            const hours = Math.min(rawHours, opts.maxHoursPerDay);

            // Lateness is judged on the day's first เข้างาน, like the daily table in admin.js;
            // coming back from a break is not "late".
            const dayLateMins = firstIn ? lateMinutes(firstIn.ts, shiftDetail, opts.lateGraceMin) : 0;
            const dayLateCount = dayLateMins > 0 ? 1 : 0;
            const dayOut = logs.filter(l => isOutOfRadius(l.location, opts)).length;

            if (logs.length) workDays++;
            if (kind === 'leave') leaveCount++;
            if (openIn) flags.forgotOut.push(date);
            if (orphanOut) flags.orphanOut.push(date);
            if (capped) flags.capped.push(date);
            const autoOut = logs.some(l => l.auto);
            if (autoOut) flags.autoOut.push(date);
            if (kind === 'shift' && logs.length === 0) flags.noShow.push(date);
            flags.outOfRadius += dayOut;

            totalHours += hours;
            scheduledHours += planned;
            lateCount += dayLateCount;
            lateMins += dayLateMins;

            days.push({
                date,
                shiftDetail,
                kind,
                plannedHours: round2(planned),
                hours: round2(hours),
                rawHours: round2(rawHours),
                firstIn: firstIn ? bkkClock(firstIn.ts) : '',
                lastOut: lastOut ? bkkClock(lastOut.ts) : '',
                lateCount: dayLateCount,
                lateMinutes: dayLateMins,
                openIn,
                orphanOut,
                capped,
                autoOut,
                outOfRadius: dayOut
            });
        });

        return {
            ...person,
            workDays,
            leaveDays: leaveCount,
            totalHours: round2(totalHours),
            scheduledHours: round2(scheduledHours),
            diffHours: round2(totalHours - scheduledHours),
            lateCount,
            lateMinutes: lateMins,
            flags,
            hasWarning: flags.forgotOut.length + flags.orphanOut.length + flags.capped.length + flags.noShow.length + flags.autoOut.length + flags.outOfRadius > 0,
            days
        };
    }).sort((a, b) => a.name.localeCompare(b.name, 'th'));

    const totals = people.reduce((t, p) => ({
        totalHours: round2(t.totalHours + p.totalHours),
        scheduledHours: round2(t.scheduledHours + p.scheduledHours),
        lateCount: t.lateCount + p.lateCount,
        lateMinutes: t.lateMinutes + p.lateMinutes,
        warnings: t.warnings + (p.hasWarning ? 1 : 0)
    }), { totalHours: 0, scheduledHours: 0, lateCount: 0, lateMinutes: 0, warnings: 0 });
    totals.diffHours = round2(totals.totalHours - totals.scheduledHours);

    return {
        range: { startKey: range.startKey, endKey: range.endKey, dates },
        people,
        totals,
        hasAnyAttendance: people.some(p => p.workDays > 0)
    };
}

module.exports = {
    DEFAULTS,
    isCafeRole,
    parseShiftTimes,
    shiftStartMinutes,
    lateMinutes,
    classifyShift,
    pairDay,
    isAutoOut,
    distanceM,
    buildCafeReport
};
