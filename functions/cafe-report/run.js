/**
 * Glue: read one week from Firestore, build the report, then send it or (dry run) write it
 * to disk. Read-only against Firestore - it never writes or deletes anything.
 */
const fs = require('fs');
const path = require('path');
const { previousWeekRange } = require('./time');
const { buildCafeReport } = require('./hours');
const { renderEmail } = require('./render');

/** Reads only what the week needs. Every query uses a single field, so no new index is required. */
async function loadWeek(db, range) {
    const [usersSnap, attSnap, schedSnap, leaveSnap] = await Promise.all([
        db.collection('users').get(),
        db.collection('attendance').where('timestamp', '>=', range.start).where('timestamp', '<=', range.end).get(),
        db.collection('schedules').where('date', '>=', range.startKey).where('date', '<=', range.endKey).get(),
        db.collection('leave_requests').where('status', '==', 'Approved').get()
    ]);
    const rows = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }));
    return {
        users: rows(usersSnap),
        attendance: rows(attSnap),
        schedules: rows(schedSnap),
        leaves: rows(leaveSnap).filter(l => String(l.endDate || l.startDate || '') >= range.startKey && String(l.startDate || '') <= range.endKey)
    };
}

/** Writes the email as files so it can be checked without sending anything. */
function writeDryRun(email, outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const htmlPath = path.join(outDir, 'cafe-weekly-email.html');
    fs.writeFileSync(htmlPath, email.html, 'utf8');
    fs.writeFileSync(path.join(outDir, 'cafe-weekly-email.txt'), `Subject: ${email.subject}\n\n${email.text}\n`, 'utf8');
    email.attachments.forEach(a => fs.writeFileSync(path.join(outDir, a.filename), a.content, 'utf8'));
    return htmlPath;
}

/**
 * Sends through Gmail SMTP with an App Password. Addresses and password come from the
 * caller (Secret Manager in production) and are never logged.
 */
async function sendWithGmail(email, { from, to, appPassword }) {
    if (!from || !to || !appPassword) throw new Error('Mail secrets are missing (CAFE_REPORT_FROM / CAFE_REPORT_TO / CAFE_REPORT_GMAIL_APP_PASSWORD).');
    const nodemailer = require('nodemailer');
    const transport = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user: from, pass: appPassword.replace(/\s+/g, '') }
    });
    const info = await transport.sendMail({
        from: { name: 'MLP IN-OUT', address: from },
        to,
        subject: email.subject,
        text: email.text,
        html: email.html,
        attachments: email.attachments.map(a => ({ filename: a.filename, content: a.content, contentType: a.contentType }))
    });
    return info.messageId;
}

/**
 * @param {object} p
 * @param {object} [p.db]       Firestore (admin SDK); not needed when p.data is given
 * @param {object} [p.data]     pre-loaded { users, attendance, schedules, leaves } (tests / local dry run)
 * @param {Date}   [p.now]
 * @param {boolean}[p.dryRun]
 * @param {string} [p.outDir]   where a dry run writes its files
 * @param {object} [p.mail]     { from, to, appPassword }
 * @param {Function}[p.send]    override the sender (tests)
 */
async function runWeeklyCafeReport({ db, data, now = new Date(), dryRun = false, outDir, mail, send = sendWithGmail, log = console.log }) {
    const range = previousWeekRange(now);
    const input = data || await loadWeek(db, range);
    const report = buildCafeReport({ range, ...input });
    const email = renderEmail(report, { generatedAt: now });
    const summary = { week: `${range.startKey}..${range.endKey}`, staff: report.people.length, totalHours: report.totals.totalHours, warnings: report.totals.warnings };

    if (dryRun) {
        const file = writeDryRun(email, outDir || path.join(require('os').tmpdir(), 'cafe-report-dry-run'));
        log('CAFE weekly report dry run - nothing sent', { ...summary, file });
        return { ...summary, dryRun: true, file, report, email };
    }

    const messageId = await send(email, mail || {});
    log('CAFE weekly report sent', summary); // recipient and sender are not logged on purpose
    return { ...summary, dryRun: false, messageId, report, email };
}

module.exports = { runWeeklyCafeReport, loadWeek, writeDryRun, sendWithGmail };
