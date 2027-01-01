// The staff list that the admin copies for DD (the label app). Pure functions, no Firebase
// and no DOM, so the admin page and the unit tests (test/dd-roster.test.mjs) share them.
//
// Owner, 26 Dec 2026: plain text, one person a line - the name shown on the staff tab and,
// when there is one, a tab and the department. Only people who are approved, still working
// and in the pharmacy. Nothing else of the person may leave this page: the two fields below
// are picked by name, so a field added to the staff record later can never ride along.

// "💊 Pharmacy" and "Pharmacy" are the same department: drop symbols in front, and anything
// that would break the one-person-a-line, tab-separated shape.
export function cleanText(value) {
    return String(value ?? '')
        .replace(/[\t\r\n\u2028\u2029]+/g, ' ')
        .replace(/^[^\p{L}\p{N}]+/u, '')
        .replace(/\s+/g, ' ')
        .trim();
}

// Same words the department colours use (colors.js): Pharmacy, Pharmacist Extern / Intern,
// เภสัช, คลังยา.
export const isPharmacyDept = (dept) => /pharmac|เภสัช|คลังยา/i.test(String(dept || ''));

// Owner, 26 Dec 2026, later the same day: no Extern and no Intern. DD offers these names as
// the pharmacist and the checker; a trainee is typed in DD by hand when needed.
// "Pharmacist Extern", "Pharmacist Intern (ex)", "Intern เภสัช" (the label admin.js writes), and
// a department that says นักศึกษา or ฝึกงาน. Whole words only: "Internal" is not a trainee.
export const isTraineeDept = (dept) => /(^|[^a-z])(extern|intern)([^a-z]|$)|นักศึกษา|ฝึกงาน/i.test(String(dept || ''));

// Approved, and the last working day (endDate, "YYYY-MM-DD") has not passed. The staff tab
// keeps a person whose end date is over as Approved with a red "หมดเวลาแล้ว" badge until the
// admin archives them; such a person is not working any more, so they are left out here.
export function isWorkingNow(u, today) {
    if (!u || u.status !== 'Approved') return false;
    const end = /^\d{4}-\d{2}-\d{2}$/.test(u.endDate || '') ? u.endDate : '';
    return !end || end >= today;
}

const startsThai = (s) => /^[\u0E00-\u0E7F]/.test(s);
function byName(a, b) {
    if (startsThai(a.name) !== startsThai(b.name)) return startsThai(a.name) ? 1 : -1;   // Latin first, as on the staff tab
    return a.name.localeCompare(b.name, 'th') || a.dept.localeCompare(b.dept, 'th');
}

// [{ name, dept }] - the only two things that are ever copied. No name, no line.
// The same name in the same department twice is one line.
export function ddRosterPeople(users, today) {
    const seen = new Set();
    const out = [];
    for (const u of users || []) {
        if (!isWorkingNow(u, today) || !isPharmacyDept(u.dept) || isTraineeDept(u.dept)) continue;
        const name = cleanText(u.name), dept = cleanText(u.dept);
        if (!name || seen.has(name + '\t' + dept)) continue;
        seen.add(name + '\t' + dept);
        out.push({ name, dept });
    }
    return out.sort(byName);
}

export function ddRosterText(users, today) {
    return ddRosterPeople(users, today).map(p => (p.dept ? `${p.name}\t${p.dept}` : p.name)).join('\n');
}
