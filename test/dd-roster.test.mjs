// Unit tests of the staff list copied for DD. Made-up people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, isPharmacyDept, isTraineeDept, isWorkingNow, ddRosterPeople, ddRosterText } from '../dd-roster.js';

const TODAY = '2026-12-26';

// Every field a staff record can hold, filled with values that are easy to spot in the output.
const full = (over) => ({
    lineUserId: 'U-SECRET-LINE', _docId: 'DOC-SECRET', displayName: 'LINE-SECRET-NAME',
    pictureUrl: 'https://example.com/SECRET.jpg', customPhotoURL: 'https://example.com/SECRET2.jpg',
    empId: 'EMP-SECRET', phone: '0800000000', email: 'secret@example.com',
    taskClockIn: 'SECRET-IN', taskClockOut: 'SECRET-OUT', enableCash: true,
    startDate: '2026-01-01', endDate: '', registrationDate: 'SECRET-REG', createdAt: 'SECRET-CREATED',
    location: { lat: 13.5, lng: 100.5 },
    name: 'ทดสอบ หนึ่ง', dept: 'Pharmacy', status: 'Approved', ...over
});

test('cleanText: drops a leading emoji, tabs and line breaks', () => {
    assert.equal(cleanText('💊 Pharmacy'), 'Pharmacy');
    assert.equal(cleanText('  ทดสอบ\tสอง\nสาม  '), 'ทดสอบ สอง สาม');
    assert.equal(cleanText(null), '');
});

test('isPharmacyDept: pharmacy names in, the rest out', () => {
    for (const d of ['Pharmacy', '💊 Pharmacy', 'Pharmacist Extern', '🎓 Pharmacist Intern (ex)', 'เภสัชกร', 'คลังยา']) assert.equal(isPharmacyDept(d), true, d);
    for (const d of ['CAFE', 'ทั่วไป (General)', '💻 IT', 'Admin', '💰 Sales', '', undefined]) assert.equal(isPharmacyDept(d), false, String(d));
});

test('isTraineeDept: Extern and Intern in every spelling the app writes, staff out', () => {
    for (const d of ['Pharmacist Extern', '🎓 Pharmacist Extern', '🎓 Pharmacist Intern (ex)', 'pharmacist intern', 'Intern เภสัช', 'EXTERN', 'นักศึกษาเภสัช', 'เภสัช (ฝึกงาน)']) assert.equal(isTraineeDept(d), true, d);
    for (const d of ['Pharmacy', '💊 Pharmacy', 'เภสัชกร', 'คลังยา', 'Internal Pharmacy', 'External Pharmacy', 'CAFE', '', undefined]) assert.equal(isTraineeDept(d), false, String(d));
});

test('ddRosterText: leaves out Extern and Intern who are approved and still working', () => {
    const text = ddRosterText([
        full({ name: 'อยู่ในรายชื่อ' }),
        full({ name: 'นศ หนึ่ง', dept: 'Pharmacist Extern', endDate: '2027-02-28' }),
        full({ name: 'นศ สอง', dept: '🎓 Pharmacist Extern' }),
        full({ name: 'นศ สาม', dept: '🎓 Pharmacist Intern (ex)' }),
        full({ name: 'นศ สี่', dept: 'Intern เภสัช' })
    ], TODAY);
    assert.equal(text, 'อยู่ในรายชื่อ\tPharmacy');
});

test('isWorkingNow: approved only, and not past the end date', () => {
    assert.equal(isWorkingNow({ status: 'Approved' }, TODAY), true);
    assert.equal(isWorkingNow({ status: 'Approved', endDate: TODAY }, TODAY), true);      // last day still counts
    assert.equal(isWorkingNow({ status: 'Approved', endDate: '2026-12-25' }, TODAY), false);
    assert.equal(isWorkingNow({ status: 'Approved', endDate: 'not a date' }, TODAY), true);
    for (const status of ['Inactive', 'Pending', 'Rejected', undefined]) assert.equal(isWorkingNow({ status }, TODAY), false);
    assert.equal(isWorkingNow(null, TODAY), false);
});

test('ddRosterText: one line a person, name then tab then department', () => {
    const text = ddRosterText([
        full({ name: 'ทดสอบ สอง', dept: 'เภสัชกร' }),
        full({ name: 'Test One', dept: '💊 Pharmacy' }),
        full({ name: 'ทดสอบ หนึ่ง', dept: 'Pharmacy' })
    ], TODAY);
    assert.equal(text, 'Test One\tPharmacy\nทดสอบ สอง\tเภสัชกร\nทดสอบ หนึ่ง\tPharmacy');
});

test('ddRosterText: leaves out pending, archived, ended and non-pharmacy people', () => {
    const text = ddRosterText([
        full({ name: 'อยู่ในรายชื่อ' }),
        full({ name: 'รออนุมัติ', status: 'Pending' }),
        full({ name: 'เก็บเข้าคลัง', status: 'Inactive' }),
        full({ name: 'ฝึกงานจบแล้ว', dept: 'Pharmacist Extern', endDate: '2026-11-30' }),
        full({ name: 'คาเฟ่', dept: 'CAFE' }),
        full({ name: 'ไม่มีแผนก', dept: '' }),
        full({ name: '   ' })
    ], TODAY);
    assert.equal(text, 'อยู่ในรายชื่อ\tPharmacy');
});

test('ddRosterText: nothing but the name and the department gets out', () => {
    const people = ddRosterPeople([full({}), full({ name: 'Test Two' })], TODAY);
    for (const p of people) assert.deepEqual(Object.keys(p).sort(), ['dept', 'name']);
    const text = ddRosterText([full({}), full({ name: 'Test Two' })], TODAY);
    assert.doesNotMatch(text, /SECRET|example\.com|0800000000|13\.5|100\.5|2026-01-01/);
    assert.equal(text.split('\n').length, 2);
    for (const line of text.split('\n')) assert.equal(line.split('\t').length, 2);
});

test('ddRosterText: a name with a tab or a line break stays one line; duplicates are one line', () => {
    const text = ddRosterText([
        full({ name: 'ทดสอบ\tสาม\nสี่' }),
        full({ name: 'ทดสอบ สาม สี่' })
    ], TODAY);
    assert.equal(text, 'ทดสอบ สาม สี่\tPharmacy');
});

test('ddRosterText: nobody to copy is an empty text', () => {
    assert.equal(ddRosterText([], TODAY), '');
    assert.equal(ddRosterText(undefined, TODAY), '');
});
