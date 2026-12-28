// The money the CAFE staff hand in, as the admin page reads it. Pure functions, no Firebase
// and no DOM, so the admin page and the unit tests (test/cafe-cash.test.mjs) share them.
//
// Owner, 28 Dec 2026: show it on the daily page and in the reports, read only. A record is
// matched to a person and a day by userId + date, never by name. When the read fails the
// page says "โหลดยอดไม่ได้": a failed read must never look like 0 baht or "not handed in".

export const LOAD_FAILED = 'โหลดยอดไม่ได้';

const IN = 'เข้างาน', OUT = 'ออกงาน';
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const satang = (v) => Math.round(v * 100);
const toDate = (t) => (!t ? null : t instanceof Date ? t : t.toDate ? t.toDate() : typeof t.seconds === 'number' ? new Date(t.seconds * 1000) : null);
const dayOf = (d) => d.toLocaleDateString('sv');
const hhmm = (d) => d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
const thaiDay = (d) => d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });

// 1234.5 -> "1,234.50". An amount that is missing from the record is "–", not 0.
export const fmtBaht = (v) => (amount(v) === null ? '–' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

// cash_submissions also holds drawer counts (coins and notes, "ลิ้นชักบน / ล่าง"). Those are
// not sales: only the CAFE clock-out form writes entries.cash and entries.transfer.
export const isCafeSale = (v) => !!(v && v.userId && v.date && v.entries && (v.entries.cash || v.entries.transfer));

export function toSale(v) {
    const cash = amount(v.entries.cash?.subTotal), transfer = amount(v.entries.transfer?.subTotal), total = amount(v.totalAmount);
    return {
        id: v.id || '', uid: v.userId, name: v.name || '', date: v.date, at: toDate(v.timestamp),
        cash, transfer, total, note: String(v.note || ''),
        backfill: v.backfill === true,
        hasSatang: [cash, transfer, total].some(x => x !== null && satang(x) % 100 !== 0),
        mismatch: cash === null || transfer === null || total === null || satang(cash) + satang(transfer) !== satang(total)
    };
}

const byTime = (a, b) => (a.at?.getTime() || 0) - (b.at?.getTime() || 0);

// { "userId_YYYY-MM-DD": [sale, ...] }, oldest first
export function indexSales(docs) {
    const idx = {};
    (docs || []).filter(isCafeSale).map(toSale).sort(byTime).forEach(s => { (idx[`${s.uid}_${s.date}`] ||= []).push(s); });
    return idx;
}

// "16:35", or "28 ธ.ค. 09:10" when it was sent on another day than the one it is for
export const sentAt = (s) => (!s.at ? '–' : dayOf(s.at) === s.date ? hhmm(s.at) : `${thaiDay(s.at)} ${hhmm(s.at)}`);

export const saleText = (s) =>
    `${s.backfill ? 'ส่งยอดย้อนหลัง' : 'ส่งยอด'} ${sentAt(s)} · สด ${fmtBaht(s.cash)} · โอน ${fmtBaht(s.transfer)} · รวม ${fmtBaht(s.total)}`;

// What the row of a CAFE person says for one day. idx null = the read failed.
// lastType = the type of the person's last log that day, undefined = no log.
// Two records on one day are both shown and never added up: a second round and a repeat look
// the same in the data.
export function cashStatus({ uid, date, lastType, idx, isToday }) {
    if (!idx) return lastType ? { state: 'error', lines: [LOAD_FAILED] } : null;
    const sales = idx[`${uid}_${date}`] || [];
    if (sales.length) return { state: 'sent', lines: [...(sales.length > 1 ? [`ส่งยอด ${sales.length} ครั้งในวันเดียวกัน`] : []), ...sales.map(saleText)] };
    if (lastType === OUT) return { state: 'missing', lines: ['ออกงานแล้ว ยังไม่ส่งยอด'] };
    if (lastType === IN) return { state: 'wait', lines: [isToday ? 'ส่งยอดตอนออกงาน' : 'ไม่มีเวลาออก ยังไม่มียอด'] };
    return null;
}

// CAFE people whose last log of that day is a clock-out. Without a sale for the day they are
// the "ต้องจัดการ" cards. logs = attendance records of one day.
export function clockedOut(logs, isCafe) {
    const last = {};
    (logs || []).map(v => ({ v, at: toDate(v.timestamp) })).filter(x => x.at).sort((a, b) => a.at - b.at).forEach(x => { last[x.v.userId] = x; });
    return Object.values(last).filter(x => x.v.type === OUT && isCafe(x.v))
        .map(x => ({ uid: x.v.userId, name: x.v.name || '', outAt: x.at, auto: x.v.auto === true }));
}
export const withoutSale = (people, idx, date) => people.filter(p => !(idx[`${p.uid}_${date}`] || []).length);

// "☕ CAFE (07:30 - 16:30)" -> "07:30-16:30"; any other roster entry keeps its words
export function shiftLabel(detail) {
    const d = String(detail || '');
    const m = d.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
    return m ? `${m[1]}-${m[2]}` : d.replace(/^[^\p{L}\p{N}]+/u, '').trim();
}

export const FLAGS = {
    backfill: 'กรอกย้อนหลัง',
    duplicate: 'ส่งซ้ำวันเดียวกัน',
    noShift: 'ไม่มีเวร',
    satang: 'มีเศษสตางค์',
    mismatch: 'สด+โอน ไม่เท่ายอดรวม'
};

// The report: one row per record, by day then by the time it was sent. logs or shifts null =
// that read failed: the cells say so and nobody is marked "ไม่มีเวร" on missing knowledge.
// isWorkShift(detail) = the roster entry is a shift, not a day off or leave.
export function reportRows({ docs, logs, shifts, isWorkShift, nameOf = () => '' }) {
    const idx = indexSales(docs), times = {};
    (logs || []).forEach(v => {
        const at = toDate(v.timestamp);
        if (!at) return;
        const t = (times[`${v.userId}_${dayOf(at)}`] ||= {});
        if (v.type === IN && (!t.in || at < t.in)) t.in = at;
        if (v.type === OUT && (!t.out || at > t.out)) t.out = at;
    });
    return Object.values(idx).flat().sort((a, b) => a.date.localeCompare(b.date) || byTime(a, b)).map(s => {
        const key = `${s.uid}_${s.date}`, t = times[key] || {}, detail = shifts?.[key] || '';
        const flags = [];
        if (s.backfill) flags.push('backfill');
        if (idx[key].length > 1) flags.push('duplicate');
        if (shifts && !(detail && isWorkShift(detail))) flags.push('noShift');
        if (s.hasSatang) flags.push('satang');
        if (s.mismatch) flags.push('mismatch');
        return {
            ...s, name: nameOf(s.uid) || s.name || s.uid, flags, sent: sentAt(s),
            shift: !shifts ? 'โหลดไม่ได้' : detail ? shiftLabel(detail) : '–',
            in: !logs ? 'โหลดไม่ได้' : t.in ? hhmm(t.in) : '–',
            out: !logs ? 'โหลดไม่ได้' : t.out ? hhmm(t.out) : '–'
        };
    });
}

// Added up in satang, so 0.1 + 0.2 stays 0.30
export function sumRows(rows) {
    const add = (k) => rows.reduce((n, r) => n + (r[k] === null ? 0 : satang(r[k])), 0) / 100;
    // incomplete = records with an amount missing: the totals are then short, and say so
    const incomplete = rows.filter(r => r.cash === null || r.transfer === null || r.total === null).length;
    return { count: rows.length, cash: add('cash'), transfer: add('transfer'), total: add('total'), incomplete };
}

export const HEAD = ['วันที่', 'ผู้ส่ง', 'เวร', 'เข้า', 'ออก', 'เวลาส่ง', 'สด', 'โอน', 'รวม', 'หมายเหตุ'];

// Names and notes are typed by staff: a cell that a spreadsheet would run as a formula gets
// a leading apostrophe.
const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const plain = (v) => (v === null ? '' : v.toFixed(2));

export function reportCsv(rows) {
    const sum = sumRows(rows);
    const lines = [[...HEAD, 'เครื่องหมาย'],
        ...rows.map(r => [r.date, r.name, r.shift, r.in, r.out, r.sent, plain(r.cash), plain(r.transfer), plain(r.total), r.note, r.flags.map(f => FLAGS[f]).join(' / ')]),
        ['รวม', `${sum.count} รายการ`, '', '', '', '', plain(sum.cash), plain(sum.transfer), plain(sum.total), '', sum.incomplete ? `ยอดรวมไม่ครบ: ${sum.incomplete} รายการไม่มีตัวเลขบางช่อง` : '']];
    return '\uFEFF' + lines.map(l => l.map(cell).join(',')).join('\r\n');   // the mark in front makes Excel read Thai
}
