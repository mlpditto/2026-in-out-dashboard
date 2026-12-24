// How far from the shop a clock-in or clock-out was made. Pure functions, no Firebase and
// no DOM, so the admin page and the unit tests (test/site-distance.test.mjs) share them.
//
// Owner, 24 Dec 2026: two pins. Staff of the CAFE department are measured against the CAFE
// pin, everybody else against the pharmacy pin. More than 500 m away counts as "นอกร้าน".
// A record without a position (typed in by the admin, or stamped by the system) is never
// off-site: it reads "ไม่มีตำแหน่ง".

export const SITES = {
    pharmacy: { key: 'pharmacy', label: 'ร้านยา', lat: 13.8098993, lng: 100.6223041 },
    cafe: { key: 'cafe', label: 'CAFE', lat: 13.7108912, lng: 100.4041574 }
};
export const OFFSITE_RADIUS_M = 500;

const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

// A usable position: both numbers present, inside the globe, and not the 0,0 that the
// admin's manual entry writes as "no position".
export function hasLocation(loc) {
    if (!loc) return false;
    const lat = num(loc.lat), lng = num(loc.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
    return !(lat === 0 && lng === 0);
}

// Great-circle distance in metres (haversine). null when either end is not a position.
export function distanceM(a, b) {
    if (!hasLocation(a) || !hasLocation(b)) return null;
    const rad = Math.PI / 180, R = 6371e3;
    const p1 = num(a.lat) * rad, p2 = num(b.lat) * rad;
    const dp = (num(b.lat) - num(a.lat)) * rad, dl = (num(b.lng) - num(a.lng)) * rad;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// Same rule as isCafeRole in admin.js: the department name says CAFE / คาเฟ่.
export const isCafeDept = (dept) => /cafe|คาเฟ่/i.test(String(dept || ''));
export const siteForDept = (dept) => (isCafeDept(dept) ? SITES.cafe : SITES.pharmacy);

// state: 'none' = no position on the record, 'in' = within the radius (500 m itself is
// still in), 'out' = further away. meters is null for 'none'.
export function placeCheck(loc, dept, radius = OFFSITE_RADIUS_M) {
    const site = siteForDept(dept);
    const meters = distanceM(loc, site);
    if (meters === null) return { state: 'none', meters: null, site };
    return { state: meters > radius ? 'out' : 'in', meters, site };
}

// "ราว 650 ม." below one kilometre (to the nearest 10 m), "ราว 1.2 กม." above.
export function fmtDistance(meters) {
    if (meters === null || meters === undefined || !Number.isFinite(meters)) return '';
    if (meters < 1000) return `ราว ${Math.round(meters / 10) * 10} ม.`;
    const km = meters / 1000;
    return `ราว ${km < 10 ? km.toFixed(1) : Math.round(km)} กม.`;
}
