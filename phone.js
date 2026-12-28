// Thai phone numbers of the staff. Pure functions, no Firebase and no DOM, shared by the
// employee page, the admin page and the unit tests (test/phone.test.mjs).
//
// Owner, 28 Dec 2026: ask for a missing number before clock-in. The registration page used to
// keep the number in empId only, so an empId that looks like a number is offered to its owner
// to confirm. It is never copied without them.
// firestore.rules (validPhone) holds the same pattern: change both together.

const THAI_PHONE = /^0[0-9]{8,9}$/;

// "081-234 5678" -> "0812345678". Anything that is not a Thai number -> "".
export function cleanPhone(raw) {
    if (typeof raw !== 'string') return '';
    const s = raw.replace(/[\s\-\u2010-\u2015]/g, '');
    return THAI_PHONE.test(s) ? s : '';
}

// Clock-in asks only when the stored number is missing or malformed
export const needsPhone = (user) => !cleanPhone(user?.phone);

// What the popup starts with: the number typed at registration, else ""
export const suggestPhone = (user) => cleanPhone(user?.empId);

// The number behind the admin's call button. Reads only, nothing is written back. A phone
// that is not one single number ("-", two numbers) gives way to the empId, and to "" without one.
export const callPhone = (user) => {
    const abroad = typeof user?.phone === 'string' ? user.phone.replace(/[\s-]/g, '') : '';
    return cleanPhone(user?.phone) || (/^\+\d{9,15}$/.test(abroad) ? abroad : suggestPhone(user));
};

// Time the popup held up a clock-in, kept on the attendance record as phoneGraceMs. It is not
// lateness. The cap holds for reading too, so a record cannot claim more.
export const PHONE_GRACE_MS = 3 * 60000;
export const phoneGrace = (record) => {
    const ms = Number(record?.phoneGraceMs);
    return ms > 0 ? Math.min(ms, PHONE_GRACE_MS) : 0;
};
