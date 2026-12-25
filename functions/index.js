/**
 * Turns a LINE LIFF login into a real Firebase account.
 *
 * The employee page has always identified people by their LINE user id while talking
 * to Firestore as an anonymous caller, which left the security rules with nothing to
 * check. This exchanges the LIFF id token for a Firebase custom token whose uid IS the
 * LINE user id, so every existing document - all of which already carry userId - can be
 * matched against request.auth.uid in firestore.rules.
 */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');

admin.initializeApp();

// The LINE Login channel that issued the token. It is the numeric half of the LIFF id
// (2008951813-KgjInNxK) and is not a secret - it ships inside index.html. Override it
// with LINE_CHANNEL_ID in functions/.env if the channel ever changes.
const LINE_CHANNEL_ID = process.env.LINE_CHANNEL_ID || '2008951813';

// Singapore is the closest region to the shop; keep the client's getFunctions() in sync.
const REGION = 'asia-southeast1';

exports.lineLogin = onCall({ region: REGION, cors: true }, async (request) => {
    const idToken = request.data && request.data.idToken;
    if (typeof idToken !== 'string' || idToken.length === 0) {
        throw new HttpsError('invalid-argument', 'idToken is required');
    }

    // LINE verifies the signature, the audience and the expiry for us. Anything other
    // than 200 means the token is not a valid, current token for our own channel.
    const response = await fetch('https://api.line.me/oauth2/v2.1/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            id_token: idToken,
            client_id: LINE_CHANNEL_ID
        })
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        console.warn('LINE rejected an id token:', payload.error, payload.error_description);
        throw new HttpsError('unauthenticated', 'LINE could not verify this login.');
    }

    // sub is the LINE user id - the same value the app already writes as userId.
    const lineUserId = payload.sub;
    if (typeof lineUserId !== 'string' || !lineUserId.startsWith('U')) {
        throw new HttpsError('unauthenticated', 'LINE returned no user id.');
    }

    const token = await admin.auth().createCustomToken(lineUserId, { provider: 'line' });
    return { token };
});

/**
 * Weekly CAFE hours email - every Monday 08:00 Thai time, covering Monday 00:00 to
 * Sunday 23:59 of the week before. Reads Firestore only; never writes.
 *
 * This repo is public, so the sender, the recipient and the Gmail App Password live in
 * Secret Manager only (see README "สรุปชั่วโมง CAFE รายสัปดาห์" for the setup commands).
 * Set CAFE_REPORT_DRY_RUN=true in functions/.env to build the email and log a summary
 * without sending it.
 */
const CAFE_REPORT_FROM = defineSecret('CAFE_REPORT_FROM');
const CAFE_REPORT_TO = defineSecret('CAFE_REPORT_TO');
const CAFE_REPORT_GMAIL_APP_PASSWORD = defineSecret('CAFE_REPORT_GMAIL_APP_PASSWORD');

exports.weeklyCafeReport = onSchedule({
    schedule: 'every monday 08:00',
    timeZone: 'Asia/Bangkok',
    region: REGION,
    secrets: [CAFE_REPORT_FROM, CAFE_REPORT_TO, CAFE_REPORT_GMAIL_APP_PASSWORD],
    timeoutSeconds: 120,
    memory: '256MiB',
    retryCount: 1
}, async () => {
    const { runWeeklyCafeReport } = require('./cafe-report/run');
    const dryRun = String(process.env.CAFE_REPORT_DRY_RUN || '').toLowerCase() === 'true';
    await runWeeklyCafeReport({
        db: admin.firestore(),
        now: new Date(),
        dryRun,
        mail: dryRun ? undefined : {
            from: CAFE_REPORT_FROM.value(),
            to: CAFE_REPORT_TO.value(),
            appPassword: CAFE_REPORT_GMAIL_APP_PASSWORD.value()
        }
    });
});

/**
 * Same-shift alert - when a Pharmacist Extern hands in a shift that another Pharmacist Extern
 * already has on that day (same start and end), the owner gets one email right away.
 * It only reports: the hand-in is saved as usual and nothing on the roster is changed.
 *
 * Uses the same mail secrets as the weekly CAFE report (sender, owner's address, App Password).
 * Set SHIFT_CLASH_DRY_RUN=true in functions/.env to log a count without sending.
 */
exports.shiftClashAlert = onDocumentWritten({
    document: 'schedules/{schedId}',
    region: REGION,
    secrets: [CAFE_REPORT_FROM, CAFE_REPORT_TO, CAFE_REPORT_GMAIL_APP_PASSWORD],
    timeoutSeconds: 60,
    memory: '256MiB'
}, async (event) => {
    const { handleScheduleWrite, firestoreStore } = require('./shift-clash/run');
    const { sendWithGmail } = require('./cafe-report/run');
    const dryRun = String(process.env.SHIFT_CLASH_DRY_RUN || '').toLowerCase() === 'true';
    const change = event.data;
    await handleScheduleWrite({
        store: firestoreStore(admin.firestore()),
        before: change && change.before.exists ? change.before.data() : undefined,
        after: change && change.after.exists ? change.after.data() : undefined,
        dryRun,
        send: sendWithGmail,
        mail: dryRun ? undefined : {
            from: CAFE_REPORT_FROM.value(),
            to: CAFE_REPORT_TO.value(),
            appPassword: CAFE_REPORT_GMAIL_APP_PASSWORD.value()
        }
    });
});
