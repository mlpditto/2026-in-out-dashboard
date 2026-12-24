// node --test test/site-distance.test.mjs
// Distance from the shop pins and which pin a department is measured against.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SITES, OFFSITE_RADIUS_M, hasLocation, distanceM, isCafeDept, siteForDept, placeCheck, fmtDistance } from '../site-distance.js';

// a point `m` metres north of a pin (1 degree of latitude is about 111 195 m on this sphere)
const north = (site, m) => ({ lat: site.lat + m / 111194.93, lng: site.lng });
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test('the pins are the two places the owner confirmed', () => {
    assert.deepEqual([SITES.pharmacy.lat, SITES.pharmacy.lng], [13.8098993, 100.6223041]);
    assert.deepEqual([SITES.cafe.lat, SITES.cafe.lng], [13.7108912, 100.4041574]);
    assert.equal(OFFSITE_RADIUS_M, 500);
});

test('distance: zero at the pin, right size for known offsets', () => {
    assert.equal(distanceM(SITES.pharmacy, SITES.pharmacy), 0);
    near(distanceM(north(SITES.pharmacy, 40), SITES.pharmacy), 40, 0.5);
    near(distanceM(north(SITES.pharmacy, 1200), SITES.pharmacy), 1200, 1);
    // one degree of longitude at this latitude: 111 195 m x cos(13.81 deg)
    const east = { lat: SITES.pharmacy.lat, lng: SITES.pharmacy.lng + 1 };
    near(distanceM(east, SITES.pharmacy), 111194.93 * Math.cos(SITES.pharmacy.lat * Math.PI / 180), 60);
});

test('distance: the same both ways, and the two shops are about 26 km apart', () => {
    const d = distanceM(SITES.pharmacy, SITES.cafe);
    assert.equal(d, distanceM(SITES.cafe, SITES.pharmacy));
    assert.ok(d > 25500 && d < 26500, String(d));
});

test('a record without a usable position has no distance', () => {
    for (const loc of [undefined, null, {}, { lat: 0, lng: 0 }, { lat: 13.8 }, { lat: 'x', lng: 'y' }, { lat: null, lng: null }, { lat: 95, lng: 100 }, { lat: '', lng: '' }]) {
        assert.equal(hasLocation(loc), false, JSON.stringify(loc));
        assert.equal(distanceM(loc, SITES.pharmacy), null);
        assert.deepEqual(placeCheck(loc, 'Pharmacy').state, 'none');
        assert.equal(placeCheck(loc, 'CAFE').meters, null);
    }
});

test('numbers stored as text still count as a position', () => {
    const loc = { lat: String(SITES.pharmacy.lat), lng: String(SITES.pharmacy.lng) };
    assert.equal(hasLocation(loc), true);
    assert.equal(placeCheck(loc, 'Pharmacy').state, 'in');
});

test('which pin: CAFE staff against the CAFE pin, everyone else against the pharmacy', () => {
    for (const d of ['CAFE', 'cafe', 'Cafe', '☕ CAFE', 'คาเฟ่', 'CAFE (part time)']) {
        assert.equal(isCafeDept(d), true, d);
        assert.equal(siteForDept(d).key, 'cafe', d);
    }
    for (const d of ['Pharmacy', '💊 Pharmacy', 'Pharmacist Extern', '🎓 Pharmacist Extern', 'Pharmacist Intern (ex)', 'General', 'ทั่วไป (General)', 'IT', '', undefined, null]) {
        assert.equal(isCafeDept(d), false, String(d));
        assert.equal(siteForDept(d).key, 'pharmacy', String(d));
    }
});

test('500 m is still at the shop, just over is off-site', () => {
    assert.equal(placeCheck(north(SITES.pharmacy, 40), 'Pharmacy').state, 'in');
    assert.equal(placeCheck(north(SITES.pharmacy, 499), 'Pharmacy').state, 'in');
    assert.equal(placeCheck(north(SITES.pharmacy, 501), 'Pharmacy').state, 'out');
    assert.equal(placeCheck(north(SITES.pharmacy, 1200), 'General').state, 'out');
    // the edge itself: a distance of exactly the radius is "in"
    const edge = north(SITES.cafe, 300);
    assert.equal(placeCheck(edge, 'CAFE', distanceM(edge, SITES.cafe)).state, 'in');
});

test('a clock-in at one shop is off-site for staff of the other', () => {
    const atPharmacy = north(SITES.pharmacy, 20), atCafe = north(SITES.cafe, 20);
    assert.equal(placeCheck(atPharmacy, 'Pharmacy').state, 'in');
    assert.equal(placeCheck(atPharmacy, 'CAFE').state, 'out');
    assert.equal(placeCheck(atCafe, 'CAFE').state, 'in');
    assert.equal(placeCheck(atCafe, 'Pharmacist Extern').state, 'out');
    assert.equal(placeCheck(atCafe, 'CAFE').site.label, 'CAFE');
    assert.equal(placeCheck(atCafe, 'General').site.label, 'ร้านยา');
});

test('distance wording', () => {
    assert.equal(fmtDistance(38), 'ราว 40 ม.');
    assert.equal(fmtDistance(654), 'ราว 650 ม.');
    assert.equal(fmtDistance(1234), 'ราว 1.2 กม.');
    assert.equal(fmtDistance(25800), 'ราว 26 กม.');
    assert.equal(fmtDistance(null), '');
    assert.equal(fmtDistance(NaN), '');
});
