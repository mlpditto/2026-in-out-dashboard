/**
 * Made-up data for the CAFE report tests and the local dry run. Every person here is
 * fictional ("(ทดสอบ)"); there are no real names, ids or locations of staff.
 *
 * Week under test: Monday 7 Dec 2026 - Sunday 13 Dec 2026 (Thai time),
 * as seen from the scheduled run on Monday 14 Dec 2026 08:00.
 */
const BKK = '+07:00';
const at = (date, clock) => new Date(`${date}T${clock}:00${BKK}`);

const RUN_AT = at('2026-12-14', '08:00');

const SHOP = { lat: 13.7367, lng: 100.5231 };          // same office point as admin.js
const NEAR = { lat: 13.7369, lng: 100.5233 };          // ~30 m away
const FAR = { lat: 13.7600, lng: 100.5600 };           // ~4.8 km away

const C7 = '☕ CAFE (07:30 - 16:30)';
const C8 = '☕ CAFE (08:30 - 17:30)';

const users = [
    { id: 'doc-a', lineUserId: 'U-test-a', name: 'พนักงาน ก (ทดสอบ)', empId: 'T-001', dept: 'CAFE', status: 'Approved' },
    { id: 'doc-b', lineUserId: 'U-test-b', name: 'พนักงาน ข (ทดสอบ)', empId: 'T-002', dept: 'Front', position: 'บาริสต้า คาเฟ่', status: 'Approved' },
    { id: 'doc-c', lineUserId: 'U-test-c', name: 'พนักงาน ค (ทดสอบ)', empId: 'T-003', department: 'cafe', status: 'Approved' },
    { id: 'doc-d', lineUserId: 'U-test-d', name: 'พนักงาน ง (ทดสอบ)', empId: 'T-004', dept: 'Nurse', status: 'Approved' },
    { id: 'doc-e', lineUserId: 'U-test-e', name: 'พนักงาน จ (ทดสอบ)', empId: 'T-005', dept: 'CAFE', status: 'Pending' }
];

const log = (userId, type, date, clock, location = NEAR) => ({ userId, type, timestamp: at(date, clock), location });
const IN = 'เข้างาน', OUT = 'ออกงาน';

const attendance = [
    // ก: C7 Mon-Thu, late 15 min on Tue, forgot to clock out on Thu, leave request on Fri
    log('U-test-a', IN, '2026-12-07', '07:28'), log('U-test-a', OUT, '2026-12-07', '16:31'),
    log('U-test-a', IN, '2026-12-08', '07:45'), log('U-test-a', OUT, '2026-12-08', '16:30'),
    log('U-test-a', IN, '2026-12-09', '07:30'), log('U-test-a', OUT, '2026-12-09', '16:30'),
    log('U-test-a', IN, '2026-12-10', '07:33'),                                      // no ออกงาน
    // ข: C8, sick leave on Wed, a 13.5 h Friday (capped), clocked in far from the shop on Sat
    log('U-test-b', IN, '2026-12-07', '08:30'), log('U-test-b', OUT, '2026-12-07', '17:30'),
    log('U-test-b', IN, '2026-12-08', '08:40'), log('U-test-b', OUT, '2026-12-08', '17:30'),
    log('U-test-b', IN, '2026-12-11', '08:30'), log('U-test-b', OUT, '2026-12-11', '22:00'),
    log('U-test-b', IN, '2026-12-12', '08:31', FAR), log('U-test-b', OUT, '2026-12-12', '17:30'),
    // ค: rostered C7 Mon but never came; overnight Sat 20:00 -> Sun 02:00 (crosses midnight);
    // a split day on Tue; punches just outside the week must be ignored
    log('U-test-c', IN, '2026-12-06', '23:30'),                                      // Sun before the week
    log('U-test-c', IN, '2026-12-08', '07:30'), log('U-test-c', OUT, '2026-12-08', '11:30'),
    log('U-test-c', IN, '2026-12-08', '12:30'), log('U-test-c', OUT, '2026-12-08', '16:30'),
    log('U-test-c', IN, '2026-12-12', '20:00'), log('U-test-c', OUT, '2026-12-13', '02:00'),
    log('U-test-c', IN, '2026-12-13', '23:59'), log('U-test-c', OUT, '2026-12-14', '00:10'), // Mon after the week
    // ง is Nurse and จ is not approved: both must stay out of the report
    log('U-test-d', IN, '2026-12-07', '08:00'), log('U-test-d', OUT, '2026-12-07', '17:00'),
    log('U-test-e', IN, '2026-12-07', '07:30'), log('U-test-e', OUT, '2026-12-07', '16:30')
];

const schedules = [
    ...['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map(date => ({ userId: 'U-test-a', date, shiftDetail: C7 })),
    { userId: 'U-test-b', date: '2026-12-07', shiftDetail: C8 },
    { userId: 'U-test-b', date: '2026-12-08', shiftDetail: C8 },
    { userId: 'U-test-b', date: '2026-12-09', shiftDetail: '🤒 ลาป่วย' },
    { userId: 'U-test-b', date: '2026-12-11', shiftDetail: C8 },
    { userId: 'U-test-b', date: '2026-12-12', shiftDetail: C8 },
    { userId: 'U-test-b', date: '2026-12-13', shiftDetail: '🚫 หยุด (Day Off)' },
    { userId: 'U-test-c', date: '2026-12-07', shiftDetail: C7 },
    { userId: 'U-test-c', date: '2026-12-08', shiftDetail: C7 },
    { userId: 'U-test-c', date: '2026-12-14', shiftDetail: C7 }                    // next week, ignored
];

const leaves = [
    { userId: 'U-test-a', type: '🌴 ลาพักร้อน', startDate: '2026-12-11', endDate: '2026-12-11', status: 'Approved' },
    { userId: 'U-test-c', type: '📋 ลากิจ', startDate: '2026-12-09', endDate: '2026-12-09', status: 'Pending' },   // not approved
    { userId: 'U-test-b', type: '🕒 เวลาปฏิบัติงาน', startDate: '2026-12-12', endDate: '2026-12-12', status: 'Approved' } // not leave
];

module.exports = { RUN_AT, SHOP, NEAR, FAR, C7, C8, at, data: { users, attendance, schedules, leaves } };
