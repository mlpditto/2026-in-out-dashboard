/**
 * Glue for the same-shift alert: one schedules write comes in, and if the person who sent it
 * now has the same shift as another Pharmacist Extern, one email goes to the owner.
 *
 * Reads `schedules` and `users`. The only thing it writes is its own note in
 * `shift_clash_alerts` (which days were already reported for a hand-in), so a week handed in
 * with one press - seven writes, seven triggers - gives one email, not seven.
 * It never changes a shift and never blocks a hand-in.
 */
const { thaiDate } = require('../cafe-report/time');
const { isUserHandIn, batchOf, findClashes, CLASH_MODE } = require('./detect');

const ADMIN_URL = 'https://in-out-dashboard.web.app/admin.html';
const SETTLE_MS = 4000;   // the other days of the same press are written a moment apart

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dayLabel = d => thaiDate(d, { withYear: false, withDay: true });

/** @returns {{subject, text, html, attachments: []}} */
function renderClashEmail({ senderName, clashes }) {
    const first = clashes[0];
    const people = new Set(clashes.flatMap(c => c.others.map(o => o.userId))).size + 1;
    const subject = clashes.length === 1
        ? `[MLP IN-OUT] Extern ส่งเวรซ้ำกัน: ${dayLabel(first.date)} ${first.label} (${first.others.length + 1} คน)`
        : `[MLP IN-OUT] Extern ส่งเวรซ้ำกัน ${clashes.length} วัน (${people} คน)`;
    const who = c => c.others.map(o => o.name).join(', ');
    const lines = clashes.map(c => `- ${dayLabel(c.date)} ${c.label}: ${senderName} ซ้ำกับ ${who(c)}`);
    const note = 'ระบบบันทึกเวรนี้ตามปกติ ไม่ได้ปฏิเสธการส่ง หากต้องปรับ แก้ได้ที่หน้าตารางเวรของแอดมิน';
    const text = [`${senderName} ส่งเวรเวลาเดียวกับ Extern คนอื่น`, '', ...lines, '', note, ADMIN_URL].join('\n');
    const td = 'padding:8px 10px;border-bottom:1px solid #e3e7ef;text-align:left;vertical-align:top;';
    const rows = clashes.map(c => `<tr><td style="${td}white-space:nowrap;">${esc(dayLabel(c.date))}</td><td style="${td}white-space:nowrap;font-weight:700;">${esc(c.label)}</td><td style="${td}">${esc(senderName)}</td><td style="${td}">${esc(who(c))}</td></tr>`).join('');
    const html = `<div style="font-family:Arial,'Noto Sans Thai',sans-serif;color:#1c2333;font-size:15px;line-height:1.5;max-width:640px;">
<p style="margin:0 0 10px;"><b>${esc(senderName)}</b> ส่งเวรเวลาเดียวกับ Extern คนอื่น</p>
<table role="presentation" cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;border-top:2px solid #b32020;">
<tr style="background:#fdeaea;"><th style="${td}">วัน</th><th style="${td}">เวลา</th><th style="${td}">ผู้ส่งล่าสุด</th><th style="${td}">ซ้ำกับ</th></tr>
${rows}
</table>
<p style="margin:12px 0 4px;color:#5a6478;font-size:13px;">${esc(note)}</p>
<p style="margin:0;"><a href="${ADMIN_URL}">เปิดหน้าแอดมิน</a></p>
</div>`;
    return { subject, text, html, attachments: [] };
}

/** The real Firestore behind the four reads / writes below. Every query uses one field: no new index. */
function firestoreStore(db) {
    const rows = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }));
    return {
        schedulesOfUser: async (userId) => rows(await db.collection('schedules').where('userId', '==', userId).get()),
        schedulesOnDates: async (dates) => {
            const out = [];
            for (let i = 0; i < dates.length; i += 30) {   // "in" takes at most 30 values
                out.push(...rows(await db.collection('schedules').where('date', 'in', dates.slice(i, i + 30)).get()));
            }
            return out;
        },
        usersByIds: async (ids) => {
            const out = {};
            if (!ids.length) return out;
            const snaps = await db.getAll(...ids.map(id => db.collection('users').doc(id)));
            snaps.forEach(s => { if (s.exists) out[s.id] = s.data(); });
            return out;
        },
        // Keeps only the days not reported yet for this hand-in, and notes them as reported.
        claimNewDates: (key, meta, dates) => db.runTransaction(async tx => {
            const ref = db.collection('shift_clash_alerts').doc(key);
            const snap = await tx.get(ref);
            const done = snap.exists ? (snap.data().dates || []) : [];
            const fresh = dates.filter(d => !done.includes(d));
            if (fresh.length) tx.set(ref, { ...meta, dates: [...done, ...fresh].sort(), updatedAt: new Date() }, { merge: true });
            return fresh;
        })
    };
}

/**
 * @param {object}   p
 * @param {object}   p.store    firestoreStore(db), or a stand-in (tests)
 * @param {object}   [p.before] schedules document before the write (undefined when new)
 * @param {object}   [p.after]  schedules document after the write (undefined when deleted)
 * @param {object}   [p.mail]   { from, to, appPassword }
 * @param {Function} p.send     (email, mail) => messageId
 * @param {boolean}  [p.dryRun] build the email, claim nothing, send nothing
 */
async function handleScheduleWrite({ store, before, after, mail, send, dryRun = false, settleMs = SETTLE_MS, sleep = ms => new Promise(r => setTimeout(r, ms)), log = console.log }) {
    if (!isUserHandIn(before, after)) return { sent: false, reason: 'not-a-hand-in' };
    const batch = batchOf(after);
    if (settleMs > 0) await sleep(settleMs);

    const mine = (await store.schedulesOfUser(after.userId)).filter(s => batchOf(s) === batch);
    const dates = [...new Set(mine.map(s => s.date).filter(Boolean))].sort();
    if (!dates.length) return { sent: false, reason: 'gone' };
    const sameDays = await store.schedulesOnDates(dates);
    const users = await store.usersByIds([...new Set(sameDays.map(s => s.userId).filter(Boolean))]);
    const clashes = findClashes(mine, sameDays, users);
    if (!clashes.length) return { sent: false, reason: 'no-clash' };

    const senderName = (users[after.userId] && users[after.userId].name) || after.name || '(ไม่มีชื่อ)';
    if (dryRun) {
        const email = renderClashEmail({ senderName, clashes });
        log('Shift clash dry run - nothing sent', { days: clashes.length, mode: CLASH_MODE });
        return { sent: false, reason: 'dry-run', clashes, email };
    }

    const fresh = await store.claimNewDates(`${after.userId}_${batch}`, { userId: after.userId, batch }, clashes.map(c => c.date));
    const report = clashes.filter(c => fresh.includes(c.date));
    if (!report.length) return { sent: false, reason: 'already-reported' };

    const email = renderClashEmail({ senderName, clashes: report });
    const messageId = await send(email, mail || {});
    log('Shift clash email sent', { days: report.length, mode: CLASH_MODE }); // no names or addresses in the log
    return { sent: true, messageId, clashes: report, email };
}

module.exports = { handleScheduleWrite, renderClashEmail, firestoreStore, ADMIN_URL, SETTLE_MS };
