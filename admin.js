import { getDeptCategoryColor, getDeptPastelColor } from './colors.js?v=4.00';
import { isExternDept, addDays, next7, missingCount, lateCount, editCount, keepStamp, pendingLeaveRanges, icon, dayAria, EXTERN_LABEL } from './extern-shift.js?v=4.07';
import { placeCheck, fmtDistance, OFFSITE_RADIUS_M } from './site-distance.js?v=4.08';
import { ddRosterPeople, ddRosterText } from './dd-roster.js?v=4.10';
import { indexSales, cashStatus, clockedOut, withoutSale, reportRows, sumRows, reportCsv, fmtBaht, FLAGS, HEAD, LOAD_FAILED } from './cafe-cash.js?v=4.11';
import { thaiDay, dayLabel, taskGrace } from './personal-tasks.js?v=4.06.1';
import { callPhone, phoneGrace } from './phone.js?v=4.05';
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getAuth, signOut, onAuthStateChanged, GoogleAuthProvider, signInWithPopup } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { COUNTS_ENABLED, totals } from './shift-counts.js?v=4';
import { getDocFromServer, runTransaction, serverTimestamp, getFirestore, collection, query, where, getDocs, getDocsFromServer, getDoc, setDoc, updateDoc, deleteDoc, doc, orderBy, addDoc, writeBatch } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";


// --- 🔴 CONFIG (Public) ---
const firebaseConfig = {
    apiKey: "AIzaSyDEe7ndwzIXokG50MbNykyMG2Ed2bYWvEI",
    authDomain: "in-out-dashboard.firebaseapp.com",
    projectId: "in-out-dashboard",
    storageBucket: "in-out-dashboard.firebasestorage.app",
    messagingSenderId: "846266395224",
    appId: "1:846266395224:web:44d1dfe11692f33ca5f82d",
    measurementId: "G-WN14VJSG17"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const provider = new GoogleAuthProvider();
let calendarObj, editModal, barChart, editAttendanceModalObj;
let userProfileMap = {};
window.allUserData = {};
let usersByDeptModal;
// LINE display names and leave reasons are written by employees and land in innerHTML all
// over this file - escape them so a name like <img src=x onerror=...> cannot run script in
// the admin panel, and so a quote cannot break out of a title="..." attribute.
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);
// For a value that ends up inside a JS string inside an attribute: onclick="f('...')".
// JS-escape first, then HTML-escape, because the parser decodes entities before JS runs.
const escJs = (v) => esc(String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
// v4.06: "Pharmacist Extern" reads "Extern" + cap icon on screen (staff list and the staff
// count card). The stored department is not changed; every other name prints as before.
const deptText = (dept) => isExternDept(dept) ? `${icon('cap', 14)} ${EXTERN_LABEL}` : esc(dept);
// v4.06 (owner, 24 Dec 2026): when the admin rewrites a roster day of a Pharmacist Extern, the
// hand-in marks of the document it replaces (late, when it was sent, "แก้เวร") are carried
// over. One extra read, for Extern only - every other department is written exactly as before.
async function externStampToKeep(uid, date, dept) {
    const known = dept ?? window.allUserData?.[uid]?.dept;
    // staff list not loaded yet: look anyway - only Extern documents carry these marks
    if (known != null && !isExternDept(known)) return {};
    const old = await getDoc(doc(db, "schedules", `${uid}_${date}`));
    return old.exists() ? keepStamp(old.data()) : {};
}

const Toast = Swal.mixin({ toast: true, position: 'top-end', showConfirmButton: false, timer: 3000, timerProgressBar: true });

// --- 🔓 AUTH ---
onAuthStateChanged(auth, async (user) => {
    if (user) {
        // v4.17: an admin is an account with a document in Firestore /admins/{uid}. No
        // e-mail address is written in this file any more (see ADMINS.md).
        let isAuthorized = false, checkFailed = false;
        try {
            const adminDoc = await getDoc(doc(db, "admins", user.uid));
            isAuthorized = adminDoc.exists();
        } catch (e) {
            // "permission-denied" is the rules saying "not an admin"; anything else (no
            // network, service down) is a check that did not finish - say so, do not call
            // it a refusal.
            if (e?.code !== 'permission-denied') { checkFailed = true; console.error("Admin check failed:", e); }
        }

        if (isAuthorized) {
            document.getElementById('loginPage').classList.add('hidden');
            document.getElementById('dashboardPage').classList.remove('hidden');
            document.getElementById('adminEmailDisplay').innerText = user.displayName || user.email;
            document.getElementById('adminProfilePic').src = user.photoURL || "https://via.placeholder.com/30";

            // Critical Sequence: Fetch users first, then load data
            await cacheUserProfiles();
            loadInitialData();

            editModal = new bootstrap.Modal(document.getElementById('editUserModal'));
            document.getElementById('chartMonth').value = new Date().toLocaleDateString('sv').slice(0, 7);

            // Intervals
            if (window.liveClockInterval) clearInterval(window.liveClockInterval);
            window.liveClockInterval = setInterval(updateLiveClock, 1000);
            updateLiveClock();

            if (window.autoRefreshInterval) clearInterval(window.autoRefreshInterval);
            window.autoRefreshInterval = setInterval(async () => {
                await cacheUserProfiles();
                loadData();
            }, 60000); // Auto refresh every 1 min
        } else {
            if (checkFailed) {
                // still signed in: a bad connection must not cost a new Google sign-in
                const again = await Swal.fire({
                    icon: 'warning', title: 'ตรวจสิทธิ์ไม่สำเร็จ', text: 'เชื่อมต่อฐานข้อมูลไม่ได้',
                    confirmButtonText: 'ลองใหม่'
                });
                if (again.isConfirmed) location.reload();
            } else {
                const uid = user.uid;
                await signOut(auth);
                // the uid is what the owner needs to add this account to the admin list
                Swal.fire({
                    icon: 'error', title: 'Access Denied',
                    html: `คุณไม่มีสิทธิ์เข้าถึงส่วนนี้<div class="small text-muted mt-2">บัญชีนี้ไม่อยู่ในรายชื่อแอดมิน<br>รหัสบัญชี (UID): <code style="user-select:all">${esc(uid)}</code></div>`
                });
            }
        }
    } else {
        document.getElementById('loginPage').classList.remove('hidden');
        document.getElementById('dashboardPage').classList.add('hidden');
    }
});

// --- 📸 PROFILE UPLOAD (base64 into Firestore, same approach as the LIFF page) ---
// Resizes to a 200px square and hands back a JPEG data URL - no third party upload
// service, so there is no API key to keep secret.
function fileToAvatarBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                const MAX_PX = 200;
                const side = Math.min(img.width, img.height);
                const sx = (img.width - side) / 2, sy = (img.height - side) / 2;
                const canvas = document.createElement('canvas');
                canvas.width = MAX_PX; canvas.height = MAX_PX;
                canvas.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, MAX_PX, MAX_PX);
                resolve(canvas.toDataURL('image/jpeg', 0.82));
            };
            img.onerror = () => reject(new Error('ไฟล์นี้ไม่ใช่รูปภาพที่อ่านได้'));
            img.src = e.target.result;
        };
        reader.onerror = () => reject(new Error('อ่านไฟล์ไม่สำเร็จ'));
        reader.readAsDataURL(file);
    });
}

// Called when the admin types a URL by hand - that wins over a pending upload
window.onProfileUrlInput = (el) => {
    const dataEl = document.getElementById('editUserPicData');
    const noteEl = document.getElementById('editUserPicNote');
    if (dataEl) dataEl.value = '';
    if (noteEl) noteEl.classList.add('d-none');
    document.getElementById('editUserImg').src = el.value || 'https://via.placeholder.com/80';
};

document.addEventListener('change', async (e) => {
    if (e.target && e.target.id === 'profileUploadInput') {
        const inputElement = e.target;
        const file = inputElement.files[0];
        if (!file) return;

        const userId = document.getElementById('editUserId').value;
        if (!userId) {
            inputElement.value = '';
            return Swal.fire('Error', 'ไม่พบรหัสผู้ใช้', 'error');
        }

        const progressContainer = document.getElementById('profileUploadProgress');
        const progressBar = progressContainer.querySelector('.progress-bar');
        progressContainer.classList.remove('d-none');
        progressBar.style.width = '30%';

        try {
            if (!file.type.startsWith('image/')) throw new Error('กรุณาเลือกไฟล์รูปภาพ');
            if (file.size > 5 * 1024 * 1024) throw new Error('ไฟล์ต้นฉบับใหญ่เกิน 5MB');

            const base64 = await fileToAvatarBase64(file);
            progressBar.style.width = '80%';

            // Firestore caps a document at 1MB - keep one avatar well under that
            const base64SizeKB = Math.round((base64.length * 3) / 4 / 1024);
            if (base64SizeKB > 500) throw new Error(`รูปหลังย่อยังใหญ่เกินไป (${base64SizeKB}KB) กรุณาเลือกรูปอื่น`);

            document.getElementById('editUserPicData').value = base64;
            document.getElementById('editUserPicUrl').value = '';
            document.getElementById('editUserImg').src = base64;
            document.getElementById('editUserPicNote').classList.remove('d-none');
            progressBar.style.width = '100%';

            Toast.fire({ icon: 'success', title: `เตรียมรูปแล้ว (~${base64SizeKB}KB) อย่าลืมกดบันทึก` });
        } catch (err) {
            console.error("Profile image error:", err);
            Swal.fire({
                icon: 'error',
                title: 'ใช้รูปนี้ไม่ได้',
                html: `<small class="text-danger">${err.message}</small>`
            });
        } finally {
            progressContainer.classList.add('d-none');
            progressBar.style.width = '0%';
            inputElement.value = '';
        }
    }
});

function updateLiveClock() {
    const now = new Date();
    const dateStr = now.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const timeStr = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

    // Update new stats card elements
    const elDate = document.getElementById('statDate');
    const elTime = document.getElementById('statTime');
    if (elDate) elDate.innerText = dateStr;
    if (elTime) elTime.innerText = timeStr;

    // Fallback/Legacy
    const el = document.getElementById('liveClock');
    if (el) el.innerHTML = `<i class="bi bi-calendar-event me-1"></i> ${dateStr} <br> <i class="bi bi-clock me-1"></i> ${timeStr}`;
}

window.loginWithGoogle = async () => { try { await signInWithPopup(auth, new GoogleAuthProvider()); } catch (e) { Swal.fire('Login Error', e.message, 'error'); } };

// v4.02 (UI/UX phase 1): the 7 icon-only tabs became 4 labelled groups.
// A group with more than one page shows a sub-tab row under the top bar.
const TAB_GROUPS = {
    daily: ['attendance'],
    shift: ['manage'],
    people: ['users', 'eval'],
    reports: ['report', 'fairness', 'survey']
};
const TAB_LABELS = {
    attendance: { icon: 'bi-clock', text: 'เวลาเข้า-ออก' },
    manage: { icon: 'bi-calendar-check', text: 'จัดการเวร & การลา' },
    users: { icon: 'bi-person-gear', text: 'พนักงาน' },
    eval: { icon: 'bi-journal-check', text: 'แบบประเมิน' },
    report: { icon: 'bi-graph-up', text: 'รายงาน & ปฏิทิน' },
    fairness: { icon: 'bi-shield-check', text: 'fair·ness' },
    survey: { icon: 'bi-clipboard-data', text: 'ผลแบบสำรวจ' }
};
const lastTabInGroup = {};
const groupOfTab = (tab) => Object.keys(TAB_GROUPS).find(g => TAB_GROUPS[g].includes(tab)) || 'daily';

function renderSubTabs(group, activeTab) {
    const bar = document.getElementById('subTabBar');
    if (!bar) return;
    const tabs = TAB_GROUPS[group] || [];
    if (tabs.length < 2) { bar.innerHTML = ''; bar.classList.add('d-none'); return; }
    bar.classList.remove('d-none');
    bar.innerHTML = tabs.map(t => {
        const lb = TAB_LABELS[t] || { icon: 'bi-dot', text: t };
        const on = t === activeTab;
        return `<button type="button" class="sub-tab${on ? ' active' : ''}" role="tab" aria-selected="${on}" data-tab="${t}" onclick="switchTab('${t}')"><i class="bi ${lb.icon}" aria-hidden="true"></i><span>${lb.text}</span></button>`;
    }).join('');
}

window.switchGroup = (group) => {
    const tabs = TAB_GROUPS[group];
    if (!tabs) return;
    window.switchTab(lastTabInGroup[group] || tabs[0]);
};

window.switchTab = (tabName) => {
    if (tabName === 'newMembers') tabName = 'users';
    document.querySelectorAll('.tab-section').forEach(el => el.classList.add('hidden'));
    const target = document.getElementById('tab' + tabName.charAt(0).toUpperCase() + tabName.slice(1));
    if (target) target.classList.remove('hidden');

    // Only target the MAIN navigation groups, not inner card tabs
    const group = groupOfTab(tabName);
    lastTabInGroup[group] = tabName;
    document.querySelectorAll('#mainTab .group-tab').forEach(btn => {
        const on = btn.dataset.group === group;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    renderSubTabs(group, tabName);

    if (tabName === 'manage') { loadSchedules(); loadLeaveRequests(); }
    if (tabName === 'report') { setTimeout(initCalendar, 200); renderCharts(); loadCafeCash(); }
    if (tabName === 'users') { renderMainUserList(); loadPendingUsers(); }
    if (tabName === 'survey') { loadSurveyResults(); }
    if (tabName === 'fairness') {
        const now = new Date();
        const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
        if (!document.getElementById('fairnessStart').value) document.getElementById('fairnessStart').valueAsDate = firstDay;
        if (!document.getElementById('fairnessEnd').value) document.getElementById('fairnessEnd').valueAsDate = now;
    }
};

window.openPendingModal = () => {
    const m = new bootstrap.Modal(document.getElementById('pendingUsersModal'));
    loadPendingUsers();
    m.show();
};

window.delAttendance = async (id) => {
    if ((await Swal.fire({ title: 'ยืนยันลบ?', text: "ข้อมูลจะหายไปถาวร", icon: 'warning', showCancelButton: true, confirmButtonColor: '#d33', confirmButtonText: 'ลบเลย' })).isConfirmed) {
        try { await deleteDoc(doc(db, "attendance", id)); Toast.fire({ icon: 'success', title: 'ลบเรียบร้อย' }); loadData(); } catch (e) { Swal.fire('Error', e.message, 'error'); }
    }
};

window.toggleCustomTime = () => {
    const v = document.getElementById('schedType').value;
    const b = document.getElementById('customTimeBox');
    if (v === 'custom') b.classList.remove('d-none'); else b.classList.add('d-none');
};

window.selectShiftChip = (btn) => {
    document.querySelectorAll('#shiftChips .shift-chip').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('schedType').value = btn.getAttribute('data-value');
    toggleCustomTime();
};

window.selectUserPick = (el) => {
    document.querySelectorAll('#userPickerList .user-pick-item').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
    commitUserPick(el.getAttribute('data-uid'), el.getAttribute('data-name'), el.getAttribute('data-dept'));
};

window.pickUserFace = (el) => {
    document.querySelectorAll('#userPickerFaces .picker-face').forEach(f => f.classList.remove('active'));
    document.querySelectorAll('#userPickerList .user-pick-item').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
    commitUserPick(el.getAttribute('data-uid'), el.getAttribute('data-name'), el.getAttribute('data-dept'));
};

// Both paths end here: a face is quick but shows no name, so the choice is spelled out
// underneath before anyone presses save.
function commitUserPick(uid, name, dept) {
    document.getElementById('userSelect').value = uid || '';
    const nameField = document.getElementById('userSelectName');
    if (nameField) nameField.value = name || '';

    const picked = document.getElementById('userPickedName');
    if (picked) {
        picked.classList.toggle('d-none', !uid);
        picked.innerHTML = uid
            ? `${window.getProfileImgHtml(uid, 22, 'rounded-circle', 'width:22px;height:22px;object-fit:cover;')}
               <span>${esc(name || '')}</span>
               ${dept ? `<span class="picker-picked-dept">${esc(dept)}</span>` : ''}`
            : '';
    }

    document.querySelectorAll('#userPickerFaces .picker-face').forEach(f => {
        f.classList.toggle('active', f.getAttribute('data-uid') === uid);
    });

}

// One rule for "does this person work CAFE hours?", used by the create-shift chips and by
// the roster cell picker. Accepts either the department string or the whole user record.
function isCafeRole(value) {
    if (!value) return false;
    const text = typeof value === 'string'
        ? value
        : [value.dept, value.position, value.role, value.department].filter(Boolean).join(' ');
    return /cafe|คาเฟ่/i.test(text);
}

window.selectManualUserPick = (el) => {
    document.querySelectorAll('#manualPickerList .user-pick-item').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
    document.getElementById('manualUserSelect').value = el.getAttribute('data-uid');
};

window.createSchedule = async (e) => {
    e.preventDefault();
    const uId = document.getElementById('userSelect').value;
    const activeItem = document.querySelector('#userPickerList .user-pick-item.active');
    const nameField = document.getElementById('userSelectName');
    const uName = (nameField && nameField.value) || (activeItem ? activeItem.getAttribute('data-name') : '');
    const date = document.getElementById('schedDate').value;
    const type = document.getElementById('schedType').value;
    if (!uId || !date) return Swal.fire('ข้อมูลไม่ครบ', 'กรุณาระบุพนักงานและวันที่', 'warning');

    let detail = type;
    if (type === 'custom') {
        const s = document.getElementById('customStart').value;
        const en = document.getElementById('customEnd').value;
        if (!s || !en) return Swal.fire('ระบุเวลา', 'กรุณาระบุเวลาให้ครบ', 'warning');
        detail = `กำหนดเอง (${s} - ${en})`;
    }

    try {
        const isLeave = type.includes('ลา') || type.includes('หยุด');
        const keptStamp = await externStampToKeep(uId, date);   // v4.06: Extern hand-in marks survive
        await setDoc(doc(db, "schedules", `${uId}_${date}`), {
            ...keptStamp,
            userId: uId,
            name: uName,
            date: date,
            shiftDetail: detail,
            timestamp: new Date(),
            // Add metadata for consistent popup display
            startDate: date,
            endDate: date,
            reason: isLeave ? detail : ''
        });
        Toast.fire({ icon: 'success', title: 'บันทึกตารางเวรแล้ว' });
        loadSchedules();
    } catch (err) { Swal.fire('Error', err.message, 'error'); }
};

// --- Schedule Pagination State ---
let schedAllData = [];
let schedCurrentPage = 1;
const SCHED_PAGE_SIZE = 20;
let nurseRosterSelectedShift = '';
let nurseRosterDraft = new Map();
let nurseRosterReady = false;
let nurseRosterViewKey = ''; // 'year-month' currently drawn, used to undo a cancelled month switch

const NURSE_ROSTER_SHIFTS = [
    { key: 'M', label: 'ช', name: '8-17', detail: '☀️ เช้า (08:00 - 17:00)', color: '#fff7b8', text: '#7a4d00' },
    { key: 'E', label: 'บ10', name: '10-19', detail: '🌤️ บ่าย (10:00 - 19:00)', color: '#ffdca8', text: '#7d3c00' },
    { key: 'E10P', label: 'บ10+', name: '10-20', detail: '☀️ บ่ายพิเศษ (10:00 - 20:00)', color: '#c3fae8', text: '#096345' },
    { key: 'E11', label: 'บ11', name: '11-20', detail: '🕛 เที่ยง (11:00 - 20:00)', color: '#a9e7fb', text: '#075985' },
    { key: 'N', label: 'ด', name: '12-21', detail: '🌙 ดึก (12:00 - 21:00)', color: '#e5dbff', text: '#4c2596' },
    { key: 'OFF', label: 'O', name: 'OFF', detail: '🚫 หยุด (Day Off)', color: '#e2e8f0', text: '#475569' },
    { key: 'LEAVE', label: 'ล', name: 'ลา', detail: '📋 ลา', color: '#ffdede', text: '#9f1239' }
];

// Combined/OT shifts. inferRosterShiftKey() can return these from existing shiftDetail
// text, so they need real labels and colours - without them getRosterShiftByKey() fell
// back to NURSE_ROSTER_SHIFTS[0] and an OT day was drawn as a plain morning shift.
const ROSTER_OT_SHIFTS = [
    { key: 'ME', label: 'ชบ', name: 'ช+บ', detail: '⏱️ ควบเช้า+บ่าย (OT)', color: '#fed7aa', text: '#7c2d12' },
    { key: 'EN', label: 'บด', name: 'บ+ด', detail: '⏱️ ควบบ่าย+ดึก (OT)', color: '#fbcfe8', text: '#831843' },
    { key: 'DN', label: 'ชด', name: 'ช+ด', detail: '⏱️ ควบเช้า+ดึก (Day+Night)', color: '#ddd6fe', text: '#5b21b6' }
];

// CAFE works its own hours. These stay out of NURSE_ROSTER_SHIFTS on purpose - the monthly
// palette paints whatever is selected onto any row, and these two belong to CAFE staff only.
// They are still listed below so the roster grid can draw and label a CAFE shift correctly
// instead of falling back to the morning shift.
const CAFE_ROSTER_SHIFTS = [
    { key: 'CAFE1', label: 'C7', name: '7:30-16:30', detail: '☕ CAFE (07:30 - 16:30)', color: '#ffb7c5', text: '#6b1030' },
    { key: 'CAFE2', label: 'C8', name: '8:30-17:30', detail: '☕ CAFE (08:30 - 17:30)', color: '#f48fb1', text: '#430a1f' }
];

const ROSTER_ALL_SHIFTS = [...NURSE_ROSTER_SHIFTS, ...ROSTER_OT_SHIFTS, ...CAFE_ROSTER_SHIFTS];

const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const TH_DAY_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

window.changeSchedMonth = (delta) => {
    const el = document.getElementById('schedMonthFilter');
    if (!el || !el.value) return;
    const [y, m] = el.value.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    el.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    loadSchedules();
};

window.schedChangePage = (delta) => {
    const totalPages = Math.ceil(schedAllData.length / SCHED_PAGE_SIZE) || 1;
    schedCurrentPage = Math.max(1, Math.min(totalPages, schedCurrentPage + delta));
    renderSchedPage();
};

function getRosterShiftByKey(key) {
    return ROSTER_ALL_SHIFTS.find(s => s.key === key) || NURSE_ROSTER_SHIFTS[0];
}

function inferRosterShiftKey(detail = '') {
    const d = String(detail || '').toLowerCase();
    if (!d) return '';
    if (d.includes('day+night') || d.includes('dn')) return 'DN';
    if ((d.includes('เช้า') && d.includes('บ่าย')) || d.includes('ชบ')) return 'ME';
    if ((d.includes('บ่าย') && d.includes('ดึก')) || d.includes('บด')) return 'EN';
    if (d.includes('หยุด') || d.includes('off')) return 'OFF';
    // strip เวลา first: "แจ้งเวลาปฏิบัติงาน" is a working day, but it contains ลา
    const dl = d.replace(/เวลา/g, '');
    if (dl.includes('ลา') || dl.includes('ป่วย') || dl.includes('พักร้อน') || dl.includes('กิจ')) return 'LEAVE';
    if (d.includes('07:30') || d.includes('7:30-16:30')) return 'CAFE1';
    if (d.includes('08:30') || d.includes('8:30-17:30')) return 'CAFE2';
    if (d.includes('10-20') || d.includes('บ10+') || d.includes('บ่ายพิเศษ')) return 'E10P';
    if (d.includes('11:00') || d.includes('11-20') || d.includes('บ11')) return 'E11';
    if (d.includes('ดึก') || d.includes('night') || d.includes('12:00') || d.includes('12-21') || d.includes('21:00') || d.includes('00:00')) return 'N';
    if (d.includes('บ่าย') || d.includes('10:00') || d.includes('10-19') || d.includes('19:00') || d.includes('16:00') || d.includes('บ10')) return 'E';
    if (d.includes('เช้า') || d.includes('08:00') || d.includes('08-17') || d.includes('17:00') || d.includes('09:00') || d.includes('09-18')) return 'M';
    return 'M';
}

function getRosterDateKey(year, month, day) {
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getRosterMonthParts() {
    const monthEl = document.getElementById('nurseRosterMonth');
    const yearEl = document.getElementById('nurseRosterYear');
    const now = new Date();
    const month = monthEl?.value ? Number(monthEl.value) : now.getMonth();
    const buddhistYear = yearEl?.value ? Number(yearEl.value) : now.getFullYear() + 543;
    return { year: buddhistYear - 543, buddhistYear, month };
}

function syncLegacyScheduleMonth() {
    const mf = document.getElementById('schedMonthFilter');
    if (!mf) return;
    const { year, month } = getRosterMonthParts();
    mf.value = `${year}-${String(month + 1).padStart(2, '0')}`;
}

// Mirror of syncLegacyScheduleMonth: pull the month back from the legacy filter so the
// grid never renders a month that schedAllData was not loaded for.
function syncRosterMonthFromLegacy() {
    const mf = document.getElementById('schedMonthFilter');
    const monthEl = document.getElementById('nurseRosterMonth');
    const yearEl = document.getElementById('nurseRosterYear');
    if (!mf || !mf.value || !monthEl || !yearEl) return;
    const [year, month] = mf.value.split('-').map(Number);
    if (!year || !month) return;
    const buddhistYear = String(year + 543);
    if (!Array.from(yearEl.options).some(o => o.value === buddhistYear)) {
        yearEl.add(new Option(buddhistYear, buddhistYear));
    }
    monthEl.value = String(month - 1);
    yearEl.value = buddhistYear;
}

function initNurseRosterControls() {
    if (nurseRosterReady || !document.getElementById('nurseRosterMonth')) return;
    const now = new Date();
    const monthEl = document.getElementById('nurseRosterMonth');
    const yearEl = document.getElementById('nurseRosterYear');
    monthEl.innerHTML = TH_MONTHS.map((m, i) => `<option value="${i}" ${i === now.getMonth() ? 'selected' : ''}>${m}</option>`).join('');
    const currentBe = now.getFullYear() + 543;
    yearEl.innerHTML = Array.from({ length: 7 }, (_, i) => currentBe - 3 + i)
        .map(y => `<option value="${y}" ${y === currentBe ? 'selected' : ''}>${y}</option>`).join('');
    renderNurseRosterPalette();
    renderRosterLegend();
    nurseRosterReady = true;
}

function renderNurseRosterPalette() {
    const el = document.getElementById('nurseRosterPalette');
    if (!el) return;
    el.innerHTML = NURSE_ROSTER_SHIFTS.map(s => `
        <button type="button" class="roster-shift-btn ${s.key === nurseRosterSelectedShift ? 'active' : ''}"
            style="background:${s.color};color:${s.text}" onclick="selectNurseRosterShift('${s.key}')">
            ${s.label}<small>${s.name}</small>
        </button>`).join('');
}

// v4.02: one legend for every code the grid can draw, OT and CAFE included
// (the palette above shows only the shifts that can be painted).
function renderRosterLegend() {
    const el = document.getElementById('rosterLegend');
    if (!el) return;
    const group = (title, list) => `<div class="roster-legend-group"><span class="roster-legend-title">${title}</span>${list.map(s =>
        `<span class="roster-legend-item"><span class="roster-legend-code" style="background:${s.color};color:${s.text}">${s.label}</span>${esc(s.detail.replace(/^\S+\s/, ''))}</span>`).join('')}</div>`;
    el.innerHTML = group('กะปกติ', NURSE_ROSTER_SHIFTS) + group('ควบกะ (OT)', ROSTER_OT_SHIFTS) + group('CAFE', CAFE_ROSTER_SHIFTS);
}

function getRosterUsers() {
    const users = Object.entries(window.allUserData || {})
        .map(([id, u]) => ({ id: u.lineUserId || u._docId || id, ...u }))
        .filter(u => {
            if ((u.status || 'Approved') !== 'Approved') return false;
            
            const uid = u.id;
            
            // Check if active in last 15 days
            const isActive = window.activeUserIdsInLast15Days && window.activeUserIdsInLast15Days.has(uid);
            
            // Check if scheduled in current month
            const hasSchedule = schedAllData.some(s => s.userId === uid);
            
            // Check if has draft changes
            const hasDraft = [...nurseRosterDraft.keys()].some(k => k.startsWith(uid + "_"));
            
            // Check if registration date is within last 15 days
            const regDate = u.registrationDate || u.createdAt;
            let isNew = false;
            if (regDate) {
                const regDateObj = regDate.toDate ? regDate.toDate() : new Date(regDate);
                const fifteenDaysAgo = new Date();
                fifteenDaysAgo.setDate(fifteenDaysAgo.getDate() - 15);
                fifteenDaysAgo.setHours(0, 0, 0, 0);
                if (regDateObj >= fifteenDaysAgo) isNew = true;
            }
            
            return isActive || hasSchedule || hasDraft || isNew;
        });
        
    const knownIds = new Set(users.map(u => u.id));
    schedAllData.forEach(s => {
        if (s.userId && !knownIds.has(s.userId)) {
            knownIds.add(s.userId);
            const userProfile = window.allUserData?.[s.userId] || Object.values(window.allUserData || {}).find(usr => usr.lineUserId === s.userId || usr._docId === s.userId);
            if (userProfile) {
                users.push({ id: s.userId, ...userProfile });
            } else {
                users.push({ id: s.userId, name: s.name || 'ไม่ทราบชื่อ', dept: s.dept || '' });
            }
        }
    });
    return users.sort(compareRosterUsers);
}

// Every list of people in the app orders names the same way: Latin before Thai, then
// alphabetically. localeCompare('th') alone puts Thai first, which split the two scripts
// differently on the roster than on the staff tab.
// Several departments and nicknames are stored with a leading emoji ("💊 Pharmacy"), and
// localeCompare ranks emoji ahead of every letter - which is why the roster grouped
// 💊 Pharmacy above CAFE. Compare the text after any leading symbol instead.
function sortKey(value) {
    return (value || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
}

function compareUserNames(a, b) {
    const ka = sortKey(a), kb = sortKey(b);
    const startsThai = (s) => /^[\u0E00-\u0E7F]/.test(s);
    const aThai = startsThai(ka), bThai = startsThai(kb);
    if (aThai !== bThai) return aThai ? 1 : -1;
    return ka.localeCompare(kb, 'th');
}

// Archive first out of the way, then group by position, then by name inside each group.
// Kept separate from getRosterUsers so the ordering can be tested on its own.
function compareRosterUsers(a, b) {
    // archived people still need a row - they may hold shifts - but they belong last
    const byActivity = Number(isRosterUserActive(b)) - Number(isRosterUserActive(a));
    if (byActivity) return byActivity;

    const byRole = sortKey(roleLabelForUser(a)).localeCompare(sortKey(roleLabelForUser(b)), 'th');
    if (byRole) return byRole;

    return compareUserNames(a.name, b.name);
}

// Same definition the พนักงาน tab uses to split Active from Archive: status Inactive is
// archived. Archived people show up here at all only because they still hold shifts this
// month, so they belong at the bottom, faded.
function isRosterUserActive(u) {
    return (u.status || "Approved") === "Approved";
}

// A past day with no record counts as a day off; the future stays blank. The grid, the
// totals and the CSV export all have to agree on that, so the rule lives here only.
function getRosterCellKey(rosterMap, userId, date, cellDate, today) {
    const key = rosterMap.get(`${userId}_${date}`)?.key;
    if (key) return key;
    return cellDate > today ? '' : 'OFF';
}

function rosterTodayStart() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return today;
}

function unsureBadge(count = 1, total = false) {
    return count ? `<span role="img" title="ยังไม่แน่ใจ" aria-label="ยังไม่แน่ใจ ${count}">🤔${total ? ' ' + count : ''}</span>` : '';
}

function getRosterExistingMap() {
    const map = new Map();
    schedAllData.forEach(v => {
        if (!v.userId || !v.date) return;
        map.set(`${v.userId}_${v.date}`, { id: v.id, unsure: v.unsure === true, key: inferRosterShiftKey(v.shiftDetail), detail: v.shiftDetail || '' });
    });
    nurseRosterDraft.forEach((v, k) => map.set(k, v));
    return map;
}

function buildRosterStats(users, days, rosterMap) {
    const today = rosterTodayStart();
    return users.map(u => {
        const counts = { M: 0, E: 0, E10P: 0, E11: 0, N: 0, ME: 0, EN: 0, DN: 0, OFF: 0, LEAVE: 0 };
        const { year, month } = getRosterMonthParts();
        for (let d = 1; d <= days; d++) {
            const date = getRosterDateKey(year, month, d);
            const key = getRosterCellKey(rosterMap, u.id, date, new Date(year, month, d), today);
            if (key && counts[key] !== undefined) counts[key]++;
        }
        return { user: u, counts, total: counts.M + counts.E + counts.E10P + counts.E11 + counts.N + counts.ME + counts.EN + counts.DN };
    });
}

function roleLabelForUser(u) {
    const raw = u.position || u.role || u.department || u.dept || 'พยาบาล';
    const clean = raw.trim();
    if (clean.toLowerCase().includes('junior pharmacy trainee')) {
        const deptPart = clean.replace(/junior pharmacy trainee/gi, '').trim();
        return `Trainee เภสัช${deptPart ? ' ' + deptPart : ''}`;
    }
    if (clean.toLowerCase() === 'pharmacist intern') return 'Intern เภสัช';
    if (clean.toLowerCase() === 'pharmacist') return 'เภสัชกร';
    return clean;
}

// v4.03: show/hide the days of this month that have already passed. The choice is kept
// per browser, like the attendance view.
let rosterHidePast = (() => { try { return localStorage.getItem('rosterHidePast') !== '0'; } catch (_) { return true; } })();
let rosterScrolledFor = '';
const TH_MONTH_SHORT_ROSTER = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

function renderNurseRoster() {
    initNurseRosterControls();
    syncRosterMonthFromLegacy();
    const head = document.getElementById('nurseRosterHead');
    const body = document.getElementById('nurseRosterBody');
    if (!head || !body) return;

    const { year, month } = getRosterMonthParts();
    const days = new Date(year, month + 1, 0).getDate();
    const users = getRosterUsers();
    const rosterMap = getRosterExistingMap();

    nurseRosterViewKey = `${year}-${month}`;
    document.getElementById('rosterDayCount').innerText = days;

    // v4.03: in the current month the days before today can be folded away, so the grid
    // opens on what still needs planning instead of a long sideways scroll. Totals still
    // count the whole month, and printing always shows every day.
    const today = rosterTodayStart();
    const isThisMonth = today.getFullYear() === year && today.getMonth() === month;
    const pastDays = isThisMonth ? today.getDate() - 1 : 0;
    const hidePast = rosterHidePast && pastDays > 0;
    const dayClass = (day, dow) => [
        dow === 0 || dow === 6 ? 'day-weekend' : '',
        day <= pastDays ? 'roster-past' : '',
        isThisMonth && day === pastDays + 1 ? 'day-today' : '',
    ].filter(Boolean).join(' ');
    document.querySelector('.nurse-roster-table')?.classList.toggle('hide-past', hidePast);
    renderRosterGridTools(pastDays, hidePast, month);

    head.innerHTML = `<tr>
        <th class="roster-sticky">ที่</th>
        <th class="roster-sticky roster-name-col">พนักงาน · ตำแหน่ง</th>
        ${Array.from({ length: days }, (_, i) => {
            const day = i + 1;
            const dt = new Date(year, month, day);
            const date = dt.toLocaleDateString('sv');
            const n = users.filter(u => rosterMap.get(`${u.id}_${date}`)?.unsure).length;
            return `<th class="${dayClass(day, dt.getDay())}"><div>${day}</div>${unsureBadge(n, true)}<small>${TH_DAY_SHORT[dt.getDay()]}</small></th>`;
        }).join('')}
        <th class="roster-total">ช<br><small>รวม</small></th><th class="roster-total">บ10<br><small>รวม</small></th><th class="roster-total">บ10+<br><small>รวม</small></th><th class="roster-total">บ11<br><small>รวม</small></th><th class="roster-total">ด<br><small>รวม</small></th><th class="roster-total">OT<br><small>รวม</small></th><th class="roster-total">O<br><small>รวม</small></th>
    </tr>`;

    body.innerHTML = users.map((u, index) => {
        let m = 0, e = 0, e10p = 0, e11 = 0, n = 0, ot = 0, off = 0;
        const cells = Array.from({ length: days }, (_, i) => {
            const date = getRosterDateKey(year, month, i + 1);
            const docKey = `${u.id}_${date}`;
            const cell = rosterMap.get(docKey) || {};
            const shiftKey = getRosterCellKey(rosterMap, u.id, date, new Date(year, month, i + 1), today);
            const shift = shiftKey ? getRosterShiftByKey(shiftKey) : null;
            
            if (shiftKey === 'M') m++;
            if (shiftKey === 'E') e++;
            if (shiftKey === 'E10P') e10p++;
            if (shiftKey === 'E11') e11++;
            if (shiftKey === 'N') n++;
            if (['ME', 'EN', 'DN'].includes(shiftKey)) ot++;
            if (shiftKey === 'OFF') off++;
            const style = shift ? `background:${shift.color};color:${shift.text}` : '';
            const isDraft = nurseRosterDraft.has(docKey);
            const isPast = i + 1 <= pastDays;
            return `<td class="roster-cell${isDraft ? ' is-draft' : ''}${isPast ? ' roster-past' : ''}" style="${style}" title="${esc(cell.detail || shift?.detail || '')}"
                onclick="setNurseRosterCell('${u.id}', '${date}')">${shift?.label || ''}${cell.unsure ? unsureBadge() : ''}</td>`;
        }).join('');
        const role = roleLabelForUser(u);
        const color = getDeptCategoryColor(role);
        const profileImgHtml = window.getProfileImgHtml(u.id, 24, 'rounded-circle', 'width:24px;height:24px;object-fit:cover;flex-shrink:0;');
        const active = isRosterUserActive(u);
        return `<tr class="${active ? '' : 'roster-row-inactive'}">
            <td class="roster-sticky">${index + 1}</td>
            <td class="roster-sticky roster-name-col fw-semibold">
                <div class="d-flex align-items-center gap-2">
                    ${profileImgHtml}
                    <div class="roster-name-stack">
                        <span class="text-truncate d-block" title="${esc(u.name || u.displayName || 'ไม่ทราบชื่อ')}${active ? '' : ' — อยู่ในกลุ่ม Archive (พ้นสภาพแล้ว)'}">${esc(u.name || u.displayName || 'ไม่ทราบชื่อ')}</span>
                        <button type="button" class="roster-role-badge" style="background:${color}" onclick="editUserRoleDirectly('${u.id}')" title="คลิกเพื่อแก้ไขตำแหน่ง" aria-label="ตำแหน่ง ${esc(role)} กดเพื่อแก้ไข">${esc(role)}</button>
                    </div>
                </div>
            </td>
            ${cells}
            <td class="fw-bold text-primary">${m}</td><td class="fw-bold text-primary">${e}</td><td class="fw-bold text-primary">${e10p}</td><td class="fw-bold text-primary">${e11}</td><td class="fw-bold text-primary">${n}</td><td class="fw-bold text-danger">${ot}</td><td class="fw-bold text-muted">${off}</td>
        </tr>`;
    }).join('') || `<tr><td colspan="${days + 9}" class="text-center text-muted py-4">ยังไม่มีข้อมูลพนักงานสำหรับจัดตารางเวร</td></tr>`;

    renderNurseRosterSummary();
    updateRosterSaveBadge();
    scrollRosterToToday(isThisMonth && !hidePast);
}

function renderRosterGridTools(pastDays, hidePast, month) {
    const box = document.getElementById('rosterGridTools');
    if (!box) return;
    if (!pastDays) { box.innerHTML = ''; return; }
    const range = pastDays === 1 ? `1 ${TH_MONTH_SHORT_ROSTER[month]}` : `1–${pastDays} ${TH_MONTH_SHORT_ROSTER[month]}`;
    box.innerHTML = `
        <button type="button" class="roster-past-toggle" aria-pressed="${hidePast}" onclick="toggleRosterPastDays()">
            <i class="bi ${hidePast ? 'bi-eye' : 'bi-eye-slash'}"></i>
            ${hidePast ? `แสดงวันที่ผ่านมา (${range})` : `ซ่อนวันที่ผ่านมา (${range})`}
        </button>
        <span class="roster-past-note">${hidePast ? `ซ่อนอยู่ ${pastDays} วัน · ยอดรวมยังนับทั้งเดือน` : 'แสดงครบทั้งเดือน'}</span>`;
}

window.toggleRosterPastDays = () => {
    rosterHidePast = !rosterHidePast;
    try { localStorage.setItem('rosterHidePast', rosterHidePast ? '1' : '0'); } catch (_) { /* private mode */ }
    rosterScrolledFor = '';
    renderNurseRoster();
};

// With every day shown, open the grid at today rather than at the 1st - once per month
// view, so painting a cell does not jump the scroll back.
function scrollRosterToToday(should) {
    const shell = document.querySelector('.roster-table-shell');
    if (!shell) return;
    // The grey "scroll sideways" bar under the grid only makes sense when it can scroll.
    const hint = document.querySelector('.roster-scroll-hint');
    if (hint && shell.offsetParent) hint.style.visibility = shell.scrollWidth > shell.clientWidth + 1 ? '' : 'hidden';
    if (!should) { if (rosterScrolledFor !== nurseRosterViewKey) { shell.scrollLeft = 0; rosterScrolledFor = nurseRosterViewKey; } return; }
    if (rosterScrolledFor === nurseRosterViewKey) return;
    const todayTh = shell.querySelector('thead th.day-today');
    const nameTh = shell.querySelector('thead th.roster-name-col');
    if (!todayTh || !nameTh) return;
    rosterScrolledFor = nurseRosterViewKey;
    shell.scrollLeft = Math.max(0, todayTh.offsetLeft - (nameTh.offsetLeft + nameTh.offsetWidth) - todayTh.offsetWidth);
}

// Keeps the save button honest about how much is still only in memory.
function updateRosterSaveBadge() {
    const btn = document.getElementById('btnSaveRoster');
    const label = document.getElementById('rosterSaveLabel');
    if (!btn || !label) return;
    const pending = nurseRosterDraft.size;
    label.textContent = pending ? `บันทึก (${pending})` : 'บันทึก';
    btn.classList.toggle('has-draft', pending > 0);
}

function renderNurseRosterSummary() {
    const { year, month } = getRosterMonthParts();
    const days = new Date(year, month + 1, 0).getDate();
    const users = getRosterUsers();
    const rosterMap = getRosterExistingMap();
    const stats = buildRosterStats(users, days, rosterMap);
    const summary = document.getElementById('nurseRosterSummary');
    const ot = document.getElementById('nurseRosterOt');
    if (summary) {
        summary.innerHTML = stats.map(r => `
            <div class="roster-summary-card">
                <strong>${esc(r.user.name || 'ไม่ทราบชื่อ')}</strong>
                <div class="small text-muted">${esc(roleLabelForUser(r.user))}</div>
                <div class="d-flex flex-wrap gap-2 mt-2 small">
                    <span>ช ${r.counts.M}</span>
                    <span>บ10 ${r.counts.E}</span>
                    <span>บ10+ ${r.counts.E10P}</span>
                    <span>บ11 ${r.counts.E11}</span>
                    <span>ด ${r.counts.N}</span>
                    <span>OT ${r.counts.ME + r.counts.EN + r.counts.DN}</span>
                    <span>OFF ${r.counts.OFF}</span>
                </div>
            </div>`).join('') || '<div class="text-muted">ยังไม่มีข้อมูล</div>';
    }
    const otRows = stats.filter(r => r.counts.ME || r.counts.EN || r.counts.DN);
    document.getElementById('rosterOtCount').innerText = otRows.length;
    if (ot) {
        ot.innerHTML = otRows.map(r => `
            <div class="roster-summary-card">
                <strong>${esc(r.user.name || 'ไม่ทราบชื่อ')}</strong>
                <div class="small text-muted">OT รวม ${r.counts.ME + r.counts.EN + r.counts.DN} วัน</div>
            </div>`).join('') || '<div class="text-muted">ยังไม่มีรายการ OT</div>';
    }
}

window.selectNurseRosterShift = (key) => {
    nurseRosterSelectedShift = key;
    renderNurseRosterPalette();
};

window.clearNurseRosterSelection = () => {
    nurseRosterSelectedShift = '';
    renderNurseRosterPalette();
};

window.setNurseRosterCell = async (userId, date) => {
    if (nurseRosterSelectedShift) {
        const shift = getRosterShiftByKey(nurseRosterSelectedShift);
        nurseRosterDraft.set(`${userId}_${date}`, { key: shift.key, detail: shift.detail, id: `${userId}_${date}` });
        renderNurseRoster();
    } else {
        const user = window.allUserData?.[userId] || getRosterUsers().find(u => u.id === userId);
        const userName = user ? user.name : 'พนักงาน';
        const dateParts = date.split('-'); // yyyy-mm-dd (getRosterDateKey format)
        const formattedDate = dateParts.length === 3 ? `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}` : date;

        const inputOptions = {};
        NURSE_ROSTER_SHIFTS.forEach(s => {
            inputOptions[s.key] = `${s.label} (${s.name})`;
        });
        // CAFE hours are offered per employee here rather than from the palette, which
        // paints whatever is selected onto whichever row gets clicked.
        if (isCafeRole(user)) {
            CAFE_ROSTER_SHIFTS.forEach(s => {
                inputOptions[s.key] = `☕ ${s.label} (${s.name})`;
            });
        }

        const { value: selectedKey } = await Swal.fire({
            title: `เลือกเวรสำหรับ ${userName}`,
            html: `<div class="text-muted small mb-2">วันที่ ${formattedDate}</div>`,
            input: 'select',
            inputOptions: inputOptions,
            inputPlaceholder: '--- เลือกเวร ---',
            showCancelButton: true,
            confirmButtonText: 'ตกลง',
            cancelButtonText: 'ยกเลิก',
            confirmButtonColor: '#0ea5c6',
            cancelButtonColor: '#6c757d',
            inputValidator: (value) => {
                if (!value) {
                    return 'กรุณาเลือกเวรก่อนตกลง!';
                }
            }
        });

        if (selectedKey) {
            const shift = getRosterShiftByKey(selectedKey);
            nurseRosterDraft.set(`${userId}_${date}`, { key: shift.key, detail: shift.detail, id: `${userId}_${date}` });
            renderNurseRoster();
        }
    }
};

function restoreRosterMonthSelects() {
    const [year, month] = nurseRosterViewKey.split('-').map(Number);
    const monthEl = document.getElementById('nurseRosterMonth');
    const yearEl = document.getElementById('nurseRosterYear');
    if (!monthEl || !yearEl || Number.isNaN(year) || Number.isNaN(month)) return;
    monthEl.value = String(month);
    yearEl.value = String(year + 543);
}

window.changeNurseRosterMonth = async () => {
    if (nurseRosterDraft.size) {
        const res = await Swal.fire({
            title: 'ทิ้งการแก้ไขที่ยังไม่บันทึก?',
            html: `มีการแก้ไข <b>${nurseRosterDraft.size}</b> ช่องที่ยังไม่ได้บันทึก<br>ถ้าเปลี่ยนเดือนตอนนี้ การแก้ไขทั้งหมดจะหายไป`,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: 'ทิ้งและเปลี่ยนเดือน',
            cancelButtonText: 'กลับไปบันทึกก่อน',
            confirmButtonColor: '#d33',
            cancelButtonColor: '#6c757d'
        });
        if (!res.isConfirmed) return restoreRosterMonthSelects();
    }
    nurseRosterDraft.clear();
    syncLegacyScheduleMonth();
    loadSchedules();
};

window.switchNurseRosterPanel = (btn) => {
    document.querySelectorAll('.roster-tabs button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.roster-panel').forEach(p => p.classList.add('d-none'));
    const panel = document.getElementById(`nurseRosterPanel${btn.dataset.rosterPanel.charAt(0).toUpperCase()}${btn.dataset.rosterPanel.slice(1)}`);
    if (panel) panel.classList.remove('d-none');
};

// Scale the requested head count per shift down to the people actually available that
// day, keeping the requested ratio, so no single shift is starved when staff run short.
function allocateShiftQuota(counts, poolSize) {
    const needed = counts.reduce((a, b) => a + b, 0);
    if (!needed || needed <= poolSize) return [...counts];
    const scaled = counts.map(c => (c * poolSize) / needed);
    const quota = scaled.map(v => Math.floor(v));
    let left = poolSize - quota.reduce((a, b) => a + b, 0);
    const order = scaled
        .map((v, i) => ({ frac: v - Math.floor(v), i }))
        .filter(o => counts[o.i] > quota[o.i])
        .sort((a, b) => b.frac - a.frac);
    for (let k = 0; left > 0 && k < order.length; k++, left--) quota[order[k].i]++;
    return quota;
}

window.autoFillNurseRoster = () => {
    const users = getRosterUsers();
    if (!users.length) return Swal.fire('ยังไม่มีพนักงาน', 'กรุณาโหลดข้อมูลพนักงานก่อนจัดเวรอัตโนมัติ', 'warning');
    const { year, month } = getRosterMonthParts();
    const days = new Date(year, month + 1, 0).getDate();
    const readCount = (id) => Math.max(0, Number(document.getElementById(id)?.value) || 0);
    const limits = {
        weekday: [readCount('rosterWeekdayMorning'), readCount('rosterWeekdayEvening'), readCount('rosterWeekdayNight')],
        holiday: [readCount('rosterHolidayMorning'), readCount('rosterHolidayEvening'), readCount('rosterHolidayNight')]
    };
    const existingMap = getRosterExistingMap();
    let shortDays = 0, minPool = Infinity, maxNeeded = 0, leaveSkips = 0;

    for (let day = 1; day <= days; day++) {
        const date = getRosterDateKey(year, month, day);
        const isHoliday = [0, 6].includes(new Date(year, month, day).getDay());
        const counts = isHoliday ? limits.holiday : limits.weekday;
        const needed = counts.reduce((a, b) => a + b, 0);

        // Approved leave is a hard constraint - never roster over it
        const pool = users.filter(u => existingMap.get(`${u.id}_${date}`)?.key !== 'LEAVE');
        leaveSkips += users.length - pool.length;
        if (!pool.length) continue;

        if (needed > pool.length) {
            shortDays++;
            minPool = Math.min(minPool, pool.length);
            maxNeeded = Math.max(maxNeeded, needed);
        }

        // quota never exceeds pool.length, so every person is used at most once per day
        const quota = allocateShiftQuota(counts, pool.length);
        let cursor = (day - 1) % pool.length;
        ['M', 'E', 'N'].forEach((key, shiftIndex) => {
            for (let i = 0; i < quota[shiftIndex]; i++) {
                const user = pool[cursor % pool.length];
                cursor++;
                const shift = getRosterShiftByKey(key);
                nurseRosterDraft.set(`${user.id}_${date}`, { key, detail: shift.detail, id: `${user.id}_${date}` });
            }
        });

        users.forEach(u => {
            const docKey = `${u.id}_${date}`;
            if (!nurseRosterDraft.has(docKey) && !existingMap.has(docKey)) {
                const shift = getRosterShiftByKey('OFF');
                nurseRosterDraft.set(docKey, { key: 'OFF', detail: shift.detail, id: docKey });
            }
        });
    }
    renderNurseRoster();

    const notes = [];
    if (shortDays) notes.push(`⚠️ มี ${shortDays} วันที่คนไม่พอ (ต้องการสูงสุด ${maxNeeded} คน/วัน แต่ว่างน้อยสุด ${minPool} คน) ระบบลดจำนวนแต่ละกะตามสัดส่วนให้แล้ว`);
    if (leaveSkips) notes.push(`📋 ข้ามการจัดเวรให้คนที่มีวันลาอนุมัติแล้ว ${leaveSkips} ครั้ง`);
    if (notes.length) {
        Swal.fire({
            icon: 'info',
            title: 'จัดเวรอัตโนมัติในหน้าจอแล้ว',
            html: `${notes.join('<br>')}<div class="text-muted small mt-2">ตรวจสอบแล้วกดบันทึกเพื่อยืนยัน</div>`,
            confirmButtonColor: '#0ea5c6'
        });
    } else {
        Toast.fire({ icon: 'success', title: 'จัดเวรอัตโนมัติในหน้าจอแล้ว กดบันทึกเพื่อยืนยัน' });
    }
};

window.saveNurseRosterDraft = async () => {
    // Only the cells the admin actually painted are written. Filling every untouched past
    // day with OFF here used to create (users x past days) documents on a single click.
    if (!nurseRosterDraft.size) return Toast.fire({ icon: 'info', title: 'ยังไม่มีรายการที่เปลี่ยนแปลง' });

    const confirm = await Swal.fire({
        title: 'บันทึกตารางเวร?',
        text: `จะบันทึก ${nurseRosterDraft.size} ช่องที่แก้ไขลงระบบ`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'บันทึก',
        cancelButtonText: 'ยกเลิก',
        confirmButtonColor: '#0ea5c6',
        cancelButtonColor: '#6c757d'
    });
    if (!confirm.isConfirmed) return;

    const userMap = new Map(getRosterUsers().map(u => [u.id, u]));
    try {
        const entries = [...nurseRosterDraft.entries()];
        // v4.06: Extern hand-in marks survive a roster save (read first, for Extern cells only)
        const keptStamps = new Map();
        await Promise.all(entries.map(async ([docKey]) => {
            const cut = docKey.lastIndexOf('_');
            const uid = docKey.slice(0, cut);
            keptStamps.set(docKey, await externStampToKeep(uid, docKey.slice(cut + 1), userMap.get(uid)?.dept));
        }));
        const CHUNK = 450; // Firestore allows 500 writes per batch
        for (let i = 0; i < entries.length; i += CHUNK) {
            const batch = writeBatch(db);
            entries.slice(i, i + CHUNK).forEach(([docKey, v]) => {
                const cut = docKey.lastIndexOf('_');
                const userId = docKey.slice(0, cut);
                const date = docKey.slice(cut + 1);
                const user = userMap.get(userId) || {};
                batch.set(doc(db, "schedules", docKey), {
                    ...keptStamps.get(docKey),
                    userId,
                    name: user.name || user.displayName || '',
                    date,
                    shiftDetail: v.detail,
                    timestamp: new Date(),
                    startDate: date,
                    endDate: date,
                    reason: v.key === 'OFF' || v.key === 'LEAVE' ? v.detail : ''
                });
            });
            await batch.commit();
        }
        nurseRosterDraft.clear();
        Toast.fire({ icon: 'success', title: `บันทึกตารางเวรแล้ว (${entries.length} ช่อง)` });
        loadSchedules();
        if (calendarObj) calendarObj.refetchEvents();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
};

window.exportNurseRosterCsv = () => {
    const { year, month } = getRosterMonthParts();
    const days = new Date(year, month + 1, 0).getDate();
    const users = getRosterUsers();
    const map = getRosterExistingMap();
    const today = rosterTodayStart();
    const rows = [['name', 'role', ...Array.from({ length: days }, (_, i) => String(i + 1))]];
    users.forEach(u => {
        rows.push([u.name || u.displayName || '', roleLabelForUser(u), ...Array.from({ length: days }, (_, i) => {
            const date = getRosterDateKey(year, month, i + 1);
            const cellKey = getRosterCellKey(map, u.id, date, new Date(year, month, i + 1), today);
            return cellKey ? getRosterShiftByKey(cellKey).label : '';
        })]);
    });
    const csv = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob(["\uFEFF" + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `nurse-roster-${year}-${String(month + 1).padStart(2, '0')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
};

window.printNurseRoster = () => window.print();

function renderSchedPage() {
    const t = document.getElementById('schedTableBody');
    if (!t) return;
    const totalPages = Math.ceil(schedAllData.length / SCHED_PAGE_SIZE) || 1;
    const start = (schedCurrentPage - 1) * SCHED_PAGE_SIZE;
    const pageData = schedAllData.slice(start, start + SCHED_PAGE_SIZE);

    let h = '';
    pageData.forEach(v => {
        let detailHtml = v.shiftDetail || '';
        const sd = detailHtml.toLowerCase();

        // Helper to get clean display without duplicate prepending
        const getDisplayShift = (text, emoji) => {
            const clean = text.replace(/🤒|🌴|📋|👶|🙏|🛑|🚫|🏖️|💼|⏰|☀️|🕛|🕙|⚙️/g, '').trim();
            return `${emoji} ${clean}`;
        };

        const tooltip = v.reason || v.shiftDetail || '';
        if (sd.includes('ลาป่วย')) {
            const displayShift = getDisplayShift(v.shiftDetail, '🤒');
            detailHtml = `<span class="badge" style="background:#dc3545;color:white;font-weight:600;font-size:0.85rem;cursor:pointer;" onclick="renderDetailModal('🤒 ลาป่วย', '#dc3545', '${v.id}')" title="${esc(tooltip)}">${displayShift}</span>`;
        } else if (sd.includes('ลาพักร้อน') || sd.includes('ลาพักผ่อน')) {
            const displayShift = getDisplayShift(v.shiftDetail, '🌴');
            detailHtml = `<span class="badge" style="background:#0d9488;color:white;font-weight:600;font-size:0.85rem;cursor:pointer;" onclick="renderDetailModal('🌴 ลาพักร้อน', '#0d9488', '${v.id}')" title="${esc(tooltip)}">${displayShift}</span>`;
        } else if (sd.includes('ลากิจ')) {
            const displayShift = getDisplayShift(v.shiftDetail, '📋');
            detailHtml = `<span class="badge" style="background:#0d6efd;color:white;font-weight:600;font-size:0.85rem;cursor:pointer;" onclick="renderDetailModal('📋 ลากิจ', '#0d6efd', '${v.id}')" title="${esc(tooltip)}">${displayShift}</span>`;
        } else if (sd.includes('ลาคลอด')) {
            const displayShift = getDisplayShift(v.shiftDetail, '👶');
            detailHtml = `<span class="badge" style="background:#e91e8c;color:white;font-weight:600;font-size:0.85rem;cursor:pointer;" onclick="renderDetailModal('👶 ลาคลอด', '#e91e8c', '${v.id}')" title="${esc(tooltip)}">${displayShift}</span>`;
        } else if (sd.includes('ลาบวช')) {
            const displayShift = getDisplayShift(v.shiftDetail, '🙏');
            detailHtml = `<span class="badge" style="background:#f59e0b;color:white;font-weight:600;font-size:0.85rem;cursor:pointer;" onclick="renderDetailModal('🙏 ลาบวช', '#f59e0b', '${v.id}')" title="${esc(tooltip)}">${displayShift}</span>`;
        } else if (sd.includes('หยุด') || sd.includes('day off')) {
            const displayShift = getDisplayShift(v.shiftDetail, '🚫');
            detailHtml = `<span class="badge" style="background:#6c757d;color:white;font-weight:600;font-size:0.85rem;cursor:pointer;" onclick="renderDetailModal('🚫 หยุด', '#6c757d', '${v.id}')" title="${esc(tooltip)}">${displayShift}</span>`;
        } else {
            detailHtml = `<span class="badge text-dark" style="background:#e9ecef;border:1px solid #dee2e6;font-weight:600;font-size:0.85rem;cursor:pointer;" onclick="renderDetailModal('⏰ เวรทำงาน', '#e9ecef', '${v.id}')" title="${esc(tooltip)}">${esc(v.shiftDetail)}</span>`;
        }
        const safeReason = (v.reason || '').replace(/'/g, "\\'").replace(/"/g, "&quot;");
        const safeLink = (v.attachLink || '').replace(/'/g, "\\'").replace(/"/g, "&quot;");
        // Store metadata in data attribute or pass directly. 
        // Or better yet, rely on lookup by ID since we fixed schedAllData population.
        // But for robustness, let's pass a safe object string or rely on ID lookup which renderDetailModal does.
        // Since schedAllData is now fully populated, ID lookup is reliable.

        h += `<tr><td class="ps-3">${esc(v.date)}</td><td>${esc(v.name)}</td><td>${detailHtml}${v.unsure === true ? unsureBadge() : ''}</td><td class="text-end pe-3"><button onclick="delSched('${v.id}')" class="btn btn-sm btn-light text-danger"><i class="bi bi-trash"></i></button></td></tr>`;
    });
    t.innerHTML = h || '<tr><td colspan="4" class="text-center text-muted py-3">ไม่พบข้อมูลในเดือนนี้</td></tr>';

    // Update pagination info
    const info = document.getElementById('schedPageInfo');
    if (info) info.textContent = schedAllData.length > 0 ? `หน้า ${schedCurrentPage}/${totalPages} (${schedAllData.length} รายการ)${schedAllData.some(v => v.unsure === true) ? ' · 🤔 ' + schedAllData.filter(v => v.unsure === true).length : ''}` : '';
    const prevBtn = document.getElementById('schedPrevBtn');
    const nextBtn = document.getElementById('schedNextBtn');
    if (prevBtn) prevBtn.disabled = schedCurrentPage <= 1;
    if (nextBtn) nextBtn.disabled = schedCurrentPage >= totalPages;
}

// Publish just one seven-day snapshot. Read the version before reading source rows.
async function refreshExternCounts() {
    const ref = doc(db, 'shiftTotals', 'extern');
    const previous = (await getDocFromServer(ref)).data()?.at?.toMillis();
    const start = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const users = await getDocsFromServer(query(collection(db, 'users'),
        where('dept', 'in', ['Pharmacist Extern', '🎓 Pharmacist Extern'])));
    const roster = await getDocsFromServer(query(collection(db, 'schedules'),
        where('date', '>=', start), where('date', '<=', addDays(start, 6))));
    if ([users, roster].some(s => s.metadata.hasPendingWrites || s.metadata.fromCache)) return;
    const members = new Set(users.docs.filter(d => d.data().status === 'Approved').map(d => d.id));
    const snapshot = totals(start, members, roster.docs);
    await runTransaction(db, async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.at?.toMillis() !== previous) return;
        tx.set(ref, { ...snapshot, at: serverTimestamp() });
    });
}

window.loadSchedules = async () => {
    const t = document.getElementById('schedTableBody');
    if (!t) return;

    // Initialize month filter if empty
    const mf = document.getElementById('schedMonthFilter');
    if (mf && !mf.value) mf.value = new Date().toLocaleDateString('sv').slice(0, 7);

    t.innerHTML = '<tr><td colspan="4" class="text-center py-3"><div class="spinner-border spinner-border-sm text-primary"></div></td></tr>';

    try {
        // Fetch active users in the last 15 days
        const fifteenDaysAgo = new Date();
        fifteenDaysAgo.setDate(fifteenDaysAgo.getDate() - 15);
        fifteenDaysAgo.setHours(0, 0, 0, 0);
        
        const qAtt = query(collection(db, "attendance"), where("timestamp", ">=", fifteenDaysAgo));
        const attSnap = await getDocs(qAtt);
        window.activeUserIdsInLast15Days = new Set();
        attSnap.forEach(d => {
            const data = d.data();
            if (data.userId) window.activeUserIdsInLast15Days.add(data.userId);
        });

        const q = query(collection(db, "schedules"), orderBy("date", "desc"));
        const s = await getDocs(q);

        // Filter by selected month
        // Filter by selected month
        const selectedMonth = mf ? mf.value : '';
        schedAllData = [];
        s.forEach(d => {
            const v = d.data();
            if (selectedMonth && v.date && !v.date.startsWith(selectedMonth)) return;
            // Ensure all fields are pushed including reason and attachLink
            schedAllData.push({
                id: d.id,
                ...v,
                reason: v.reason || '',
                attachLink: v.attachLink || ''
            });
        });

        schedCurrentPage = 1;
        renderSchedPage();
        renderNurseRoster();
        if (COUNTS_ENABLED) refreshExternCounts().catch(() => console.warn('Shift totals unavailable'));
    } catch (err) {
        console.error("Error loading schedules:", err);
        t.innerHTML = '<tr><td colspan="4" class="text-center text-danger">เกิดข้อผิดพลาดในการโหลดข้อมูล</td></tr>';
    }
};

window.delSched = async (id) => {
    if ((await Swal.fire({ title: 'ลบรายการนี้?', showCancelButton: true })).isConfirmed) {
        await deleteDoc(doc(db, "schedules", id));
        loadSchedules();
    }
};

window.openSpecialShift = () => {
    const el = document.getElementById("specialShiftModal");
    if (el) bootstrap.Modal.getOrCreateInstance(el).show();
};

window.openLeaveRequests = () => {
    const el = document.getElementById('leaveRequestsModal');
    if (!el) return switchTab('manage');
    bootstrap.Modal.getOrCreateInstance(el).show();
    loadLeaveRequests();
};

// The รออนุมัติ card holds two queues that arrive from different listeners, so each
// one records only its own number here and asks for the headline total to be redrawn.
// Neither listener knows the other's count, and either may run first or alone.
window.pendingCounts = { leave: 0, newUsers: 0 };

window.renderPendingTotal = () => {
    const el = document.getElementById('statPendingTotal');
    if (!el) return;
    const c = window.pendingCounts;
    el.innerText = (c.leave || 0) + (c.newUsers || 0);
    // v4.02: the same counts as small badges on the top-bar groups.
    const setBadge = (id, n) => {
        const b = document.getElementById(id);
        if (!b) return;
        b.textContent = n > 99 ? '99+' : String(n || 0);
        b.classList.toggle('d-none', !n);
    };
    setBadge('groupBadgeShift', c.leave || 0);
    setBadge('groupBadgePeople', c.newUsers || 0);
    renderAttTodo(); // v4.05: the รออนุมัติ card of "ต้องจัดการ" follows the same counts
};

// v4.02: Enter or Space opens a card or row that acts as a button (role="button" tabindex="0").
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target;
    if (!el || !el.matches || !el.matches('[role="button"][tabindex="0"]')) return;
    e.preventDefault();
    el.click();
});

window.loadLeaveRequests = async () => {
    const tPending = document.getElementById('leavePendingTableBody');
    const tApproved = document.getElementById('leaveApprovedTableBody');
    const tSchedApproved = document.getElementById('scheduleApprovedTableBody');

    if (tPending) tPending.innerHTML = '<tr><td colspan="5" class="text-center py-3">กำลังโหลด...</td></tr>';
    if (tApproved) tApproved.innerHTML = '<tr><td colspan="4" class="text-center py-3">กำลังโหลด...</td></tr>';
    if (tSchedApproved) tSchedApproved.innerHTML = '<tr><td colspan="4" class="text-center py-3">กำลังโหลด...</td></tr>';

    try {
        const q = query(collection(db, "leave_requests"));
        const s = await getDocs(q);
        const docs = s.docs.map(d => {
            const data = d.data();
            return { id: d.id, ...data };
        });

        // v4.03: past leave with no attendance at all is approved automatically.
        await autoApprovePastLeave(docs);
        docs.forEach(v => {
            if (v.status === 'Pending' && autoLeaveApproved.has(v.id)) { v.status = 'Approved'; v.autoApproved = true; }
        });

        // Sort locally
        docs.sort((a, b) => {
            const tA = a.requestedAt || a.timestamp || { seconds: 0 };
            const tB = b.requestedAt || b.timestamp || { seconds: 0 };
            return (tB.seconds || 0) - (tA.seconds || 0);
        });

        let hPending = "";
        let hApproved = "";
        let hSchedApproved = "";
        let pendingCount = 0;
        const pendingByType = {};
        let yCount = 0;
        let mCount = 0;
        const thisYear = new Date().getFullYear();
        const thisMonth = new Date().getMonth();

        // Loop over sorted docs
        docs.forEach(v => {
            const ts = v.requestedAt || v.timestamp;
            let dDate = new Date();
            if (ts && ts.seconds) {
                dDate = new Date(ts.seconds * 1000);
            } else if (ts instanceof Date) {
                dDate = ts;
            }

            if (v.status === 'Pending') {
                pendingCount++;
                const t = (v.type || 'อื่น ๆ').trim();
                pendingByType[t] = (pendingByType[t] || 0) + 1;
            }
            if (v.status === 'Approved') {
                if (dDate.getFullYear() === thisYear) {
                    yCount++;
                    if (dDate.getMonth() === thisMonth) mCount++;
                }
            }

            const displayType = v.type || v.leaveType || 'ไม่ระบุ';

            // Leave-type specific color + emoji
            let leaveEmoji = '📋';
            let leaveColor = '#495057';
            const lt = displayType.toLowerCase();
            let isSchedule = false;

            if (lt.includes('ป่วย')) { leaveEmoji = '🤒'; leaveColor = '#dc3545'; }
            else if (lt.includes('พักผ่อน') || lt.includes('พักร้อน')) { leaveEmoji = '🌴'; leaveColor = '#0d9488'; }
            else if (lt.includes('กิจ')) { leaveEmoji = '📋'; leaveColor = '#0d6efd'; }
            else if (lt.includes('คลอด')) { leaveEmoji = '👶'; leaveColor = '#e91e8c'; }
            else if (lt.includes('บวช')) { leaveEmoji = '🙏'; leaveColor = '#f59e0b'; }
            else if (lt.includes('เวร') || lt.includes('schedule') || lt.includes('ปฏิบัติงาน')) {
                leaveEmoji = '🕒';
                leaveColor = '#343a40'; // Darker for schedule
                isSchedule = true;
            }

            let timeBadge = "";
            if (v.reqStartTime && v.reqEndTime) {
                timeBadge = `<div class="mt-1"><span class="badge bg-light text-primary border border-primary-subtle" style="font-size:0.7rem;"><i class="bi bi-clock"></i> ${v.reqStartTime} - ${v.reqEndTime}</span></div>`;
            }
            const safeObj = JSON.stringify({
                name: v.name,
                startDate: v.startDate,
                endDate: v.endDate,
                reason: v.reason || displayType,
                attachLink: v.attachLink
            }).replace(/'/g, "\\'").replace(/"/g, "&quot;");

            const leaveBadge = `<span class="badge" style="background:${leaveColor} !important; color:white !important; border:none; font-weight:600; min-width:90px; text-align:center; font-size:0.85rem; cursor:pointer;" onclick="renderDetailModal('${leaveEmoji} ${displayType}', '${leaveColor}', null, '${safeObj}')" title="เหตุผล: ${esc(v.reason || displayType)}">${leaveEmoji} ${displayType}</span>`;

            // Get user info for display (empId instead of raw userId)
            const uData = window.allUserData?.[v.userId] || {};
            const subInfo = uData.empId || v.reason || '';

            const safeString = (str) => (str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, "&quot;").replace(/\n/g, "\\n");

            const sName = safeString(v.name);
            const sType = safeString(displayType);
            const sReason = safeString(v.reason || 'ไม่ได้ระบุเหตุผล');
            const sLink = safeString(v.attachLink);

            const profileImgHtml = window.getProfileImgHtml(v.userId, 24, 'rounded-circle', 'width:24px;height:24px;object-fit:cover;flex-shrink:0;');

            if (v.status === 'Pending') {
                const acts = `
                             <button onclick="openEditLeaveModal('${v.id}')" class="btn btn-sm btn-outline-warning me-1"><i class="bi bi-pencil"></i></button>
                             <button onclick="updLeave('${v.id}','Approved')" class="btn btn-sm btn-success me-1"><i class="bi bi-check-lg"></i></button>
                             <button onclick="updLeave('${v.id}','Rejected')" class="btn btn-sm btn-danger"><i class="bi bi-x-lg"></i></button>`;

                hPending += `<tr class="table-warning">
                     <td class="ps-3">
                         <div class="user-cell">
                             ${profileImgHtml}
                             <div>
                                 <div class="fw-bold">${esc(v.name)}</div>
                                 <small class="text-muted">${subInfo}</small>
                             </div>
                         </div>
                     </td>
                     <td>${leaveBadge}${timeBadge}</td>
                     <td>${v.startDate} ถึง ${v.endDate}</td>
                     <td>${esc(v.reason || '-')}</td>
                     <td class="text-end pe-3">${acts}</td>
                 </tr>`;
            } else {
                let statusBadge = `<span class="badge bg-secondary">${v.status}</span>`;
                if (v.status === 'Approved') statusBadge = v.autoApproved
                    ? `<span class="badge bg-success" title="วันลาผ่านไปแล้วและไม่มีบันทึกเข้างาน ระบบจึงอนุมัติให้">อนุมัติอัตโนมัติ</span>`
                    : `<span class="badge bg-success">อนุมัติแล้ว</span>`;
                if (v.status === 'Rejected') statusBadge = `<span class="badge bg-danger">ไม่อนุมัติ</span>`;

                const rowHtml = `<tr>
                     <td class="ps-3">
                         <div class="user-cell">
                             ${profileImgHtml}
                             <div>
                                 <div class="fw-bold">${esc(v.name)}</div>
                                 <small class="text-muted">${subInfo}</small>
                             </div>
                         </div>
                     </td>
                     <td>${leaveBadge}${timeBadge}</td>
                     <td>${v.startDate} ถึง ${v.endDate}</td>
                     <td>${statusBadge}</td>
                 </tr>`;

                if (isSchedule) {
                    hSchedApproved += rowHtml;
                } else {
                    hApproved += rowHtml;
                }
            }
        });

        if (tPending) tPending.innerHTML = hPending || '<tr><td colspan="5" class="text-center text-muted py-3">ไม่มีคำขอที่รออนุมัติ</td></tr>';
        if (tApproved) tApproved.innerHTML = hApproved || '<tr><td colspan="4" class="text-center text-muted py-3">ไม่มีประวัติการลา</td></tr>';
        if (tSchedApproved) tSchedApproved.innerHTML = hSchedApproved || '<tr><td colspan="4" class="text-center text-muted py-3">ไม่มีรายการแจ้งเวร</td></tr>';

        const sl = document.getElementById('statLeave'); if (sl) sl.innerText = pendingCount;
        window.pendingCounts.leave = pendingCount;
        // v4.05: "ต้องจัดการ" must not call someone absent while their leave request waits
        window.pendingLeaveDocs = docs.filter(v => v.status === 'Pending');
        window.renderPendingTotal();

        // The stat card says what is waiting without anyone opening the dialog. Nothing
        // pending means no chips at all, so the card keeps the height it always had.
        const chips = document.getElementById('leaveTypeChips');
        if (chips) {
            chips.innerHTML = Object.entries(pendingByType)
                .sort((a, b) => b[1] - a[1])
                .map(([type, n]) => `<span class="leave-chip">${esc(type)} ${n}</span>`)
                .join('');
        }
        const sm = document.getElementById('statLeaveMonth'); if (sm) sm.innerText = mCount;
        const sy = document.getElementById('statLeaveYear'); if (sy) sy.innerText = yCount;

        // Store docs globally for edit access
        window.allLeaveRequests = docs;

    } catch (err) {
        console.error("Error loading leave requests:", err);
        if (tPending) tPending.innerHTML = '<tr><td colspan="5" class="text-center text-danger">เกิดข้อผิดพลาดในการโหลดข้อมูล</td></tr>';
        if (tApproved) tApproved.innerHTML = '<tr><td colspan="4" class="text-center text-danger">เกิดข้อผิดพลาดในการโหลดข้อมูล</td></tr>';
        if (tSchedApproved) tSchedApproved.innerHTML = '<tr><td colspan="4" class="text-center text-danger">เกิดข้อผิดพลาดในการโหลดข้อมูล</td></tr>';
    }
};

window.openEditLeaveModal = (id) => {
    const v = window.allLeaveRequests.find(x => x.id === id);
    if (!v) return;

    document.getElementById('editLeaveId').value = id;

    // Attempt to match the select value (remove emojis for matching if needed, but our options have them)
    // Actually our options in HTML have emojis, so we should clean the input or match carefully.
    const cleanType = (v.type || v.leaveType || '').replace(/🤒|🌴|📋|👶|🙏|🕒|🚫/g, '').trim();
    const typeSelect = document.getElementById('editLeaveType');

    // Find matching option
    for (let opt of typeSelect.options) {
        if (opt.value.includes(cleanType)) {
            typeSelect.value = opt.value;
            break;
        }
    }

    document.getElementById('editLeaveStart').value = v.startDate || '';
    document.getElementById('editLeaveEnd').value = v.endDate || '';
    document.getElementById('editLeaveStartTime').value = v.reqStartTime || '';
    document.getElementById('editLeaveEndTime').value = v.reqEndTime || '';
    document.getElementById('editLeaveReason').value = v.reason || '';
    document.getElementById('editLeaveLink').value = v.attachLink || v.medicalCertUrl || '';

    new bootstrap.Modal(document.getElementById('editLeaveModal')).show();
};

window.submitEditLeave = async () => {
    const id = document.getElementById('editLeaveId').value;
    const type = document.getElementById('editLeaveType').value;
    const start = document.getElementById('editLeaveStart').value;
    const end = document.getElementById('editLeaveEnd').value;
    const startTime = document.getElementById('editLeaveStartTime').value;
    const endTime = document.getElementById('editLeaveEndTime').value;
    const reason = document.getElementById('editLeaveReason').value;
    const link = document.getElementById('editLeaveLink').value;

    if (!id || !start || !end) return Swal.fire('ข้อมูลไม่ครบ', 'กรุณาระบุวันที่ให้ครบถ้วน', 'warning');

    try {
        await updateDoc(doc(db, "leave_requests", id), {
            type: type,
            leaveType: type,
            startDate: start,
            endDate: end,
            reqStartTime: startTime,
            reqEndTime: endTime,
            reason: reason,
            attachLink: link,
            updatedAt: new Date()
        });

        Toast.fire({ icon: 'success', title: 'แก้ไขข้อมูลสำเร็จ' });
        bootstrap.Modal.getInstance(document.getElementById('editLeaveModal')).hide();
        loadLeaveRequests();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
};

const FALLBACK_PROFILE = "https://via.placeholder.com/45";

function getClosestShift(inDate, outDate) {
    if (!inDate || !outDate) return 'N/A';
    const shifts = [
        { label: '08:00 - 17:00', s: 8, e: 17 },
        { label: '09:00 - 18:00', s: 9, e: 18 },
        { label: '10:00 - 19:00', s: 10, e: 19 },
        { label: '11:00 - 20:00', s: 11, e: 20 },
        { label: '12:00 - 21:00', s: 12, e: 21 }
    ];
    const inMins = inDate.getHours() * 60 + inDate.getMinutes();
    const outMins = outDate.getHours() * 60 + outDate.getMinutes();

    let minDiff = 180; // 3 hours window
    let best = 'กำหนดเอง';

    // Also consider duration (approx 9h)
    const durationHrs = (outDate - inDate) / 3600000;
    if (durationHrs < 3) return 'กะสั้น/OT';

    shifts.forEach(sh => {
        const diff = Math.abs(inMins - sh.s * 60) + Math.abs(outMins - sh.e * 60);
        if (diff < minDiff) {
            minDiff = diff;
            best = sh.label;
        }
    });
    return best;
}

// LIFF v4.02: an automatic clock-out is stamped at clock-in + up to 9 h for the day (never
// after 23:00), so the pairing below needs no extra rule. These two only label such rows.
// CAFE only for now: the other departments keep the flat 23:00 stamp, which carries no
// auto flag and so gets no label.
const isAutoOut = v => v.type === 'ออกงาน' && v.auto === true;
const autoOutLabel = v => {
    const m = v.autoDayMinutes;
    if (typeof m !== 'number') return 'ออกงานอัตโนมัติ';
    return 'ออกงานอัตโนมัติ · นับ ' + (m % 60 === 0 ? `${m / 60} ชม.` : `${Math.floor(m / 60)} ชม. ${m % 60} นาที`);
};

const workHoursCache = {};
function calcHoursFromLogs(logs) {
    const byDay = {};
    logs.forEach(x => {
        const k = x.timestamp.toLocaleDateString('sv'); // YYYY-MM-DD local
        if (!byDay[k]) byDay[k] = [];
        byDay[k].push(x);
    });

    let total = 0;
    Object.keys(byDay).forEach(k => {
        const list = byDay[k];
        list.sort((a, b) => a.timestamp - b.timestamp);
        let inTime = null;
        let dayHours = 0;

        list.forEach(r => {
            if (r.type === 'เข้างาน') inTime = r.timestamp;
            else if (r.type === 'ออกงาน' && inTime) {
                dayHours += (r.timestamp - inTime) / 3600000;
                inTime = null;
            }
        });

        // Ignore open inTime (only show hours after clock out)

        total += dayHours;
    });

    return total;
}

async function calcHours(uid, startDate, endDate) {
    const qh = query(
        collection(db, "attendance"),
        where("userId", "==", uid),
        where("timestamp", ">=", startDate),
        where("timestamp", "<=", endDate),
        orderBy("timestamp")
    );
    const sh = await getDocs(qh);
    const logs = sh.docs.map(dd => {
        const v = dd.data();
        const ts = v.timestamp?.toDate ? v.timestamp.toDate() : new Date(v.timestamp.seconds * 1000);
        return { type: v.type, timestamp: ts };
    });
    return calcHoursFromLogs(logs);
}

function getHoursHtml(row, todayHours = 0) {
    const uid = row.userId;
    if (!uid) return '';
    return `<div id="hours-container-${row.id}" class="text-muted small">
        วันนี้: <span class="fw-bold text-primary">${todayHours.toFixed(2)}</span> ชม.
        <div id="hours-detail-${row.id}" class="hours-progressive-detail text-muted" style="font-size: 0.72rem; opacity: 0.65;">
            <span class="spinner-border spinner-border-sm" style="width: 8px; height: 8px; border-width: 1px;"></span> กำลังคำนวณสะสม...
        </div>
    </div>`;
}

async function getHoursDetailHtmlOnly(row, todayHours = 0) {
    const uid = row.userId;
    if (!uid) return '';

    const filterDate = document.getElementById('filterDate')?.value || new Date().toLocaleDateString('sv');
    const cacheKey = `${uid}_${filterDate}_${todayHours.toFixed(2)}`;
    if (workHoursCache[cacheKey]) return workHoursCache[cacheKey];

    const isExtern = getUserDept(uid, row.dept) === 'Pharmacist Extern';
    const end = new Date();
    end.setDate(end.getDate() - 1);
    end.setHours(23, 59, 59, 999);

    const monthStart = new Date(end.getFullYear(), end.getMonth(), 1);
    monthStart.setHours(0, 0, 0, 0);
    const yearStart = new Date(end.getFullYear(), 0, 1);
    yearStart.setHours(0, 0, 0, 0);

    // The range ends yesterday, so a past day being viewed is already inside it - its
    // hours are added on top only when it is today, or that day would count twice.
    const viewedHours = filterDate === new Date().toLocaleDateString('sv') ? todayHours : 0;

    const monthHours = await calcHours(uid, monthStart, end);
    const mTotal = monthHours + viewedHours; // Add today to month total

    let html = `เดือนนี้: <span class="fw-bold">${mTotal.toFixed(2)}</span> ชม.`;

    if (isExtern) {
        const user = window.allUserData?.[uid];
        const reg = user?.registrationDate || user?.createdAt;
        if (reg) {
            const regStart = reg.toDate ? reg.toDate() : new Date(reg);
            regStart.setHours(0, 0, 0, 0);
            const histHours = await calcHours(uid, regStart, end);
            const totalHours = histHours + viewedHours;
            html = `สะสม: <span class="fw-bold">${totalHours.toFixed(2)}</span> ชม. | ` + html;
        }
    } else {
        const yearHours = await calcHours(uid, yearStart, end);
        const yTotal = yearHours + viewedHours;
        html = html + ` | ปีนี้: <span class="fw-bold">${yTotal.toFixed(2)}</span> ชม.`;
    }

    workHoursCache[cacheKey] = html;
    return html;
}

function getUserDept(uid, fallbackDept) {
    return window.allUserData?.[uid]?.dept || fallbackDept || '';
}

window.changeDate = (days) => {
    const el = document.getElementById('filterDate');
    if (!el) return;
    const d = new Date(el.value);
    d.setDate(d.getDate() + days);
    el.valueAsDate = d;
    loadData();
};

window.changeMonth = (delta) => {
    const el = document.getElementById('chartMonth');
    if (!el.value) return;
    const parts = el.value.split('-');
    const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1 + delta, 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    el.value = `${y}-${m}`;
    renderCharts();
};

window.adjTime = (unit, delta, isEdit = false) => {
    const hhEl = document.getElementById(isEdit ? 'editLabelHH' : 'labelHH');
    const mmEl = document.getElementById(isEdit ? 'editLabelMM' : 'labelMM');
    if (!hhEl || !mmEl) return;

    let h = parseInt(hhEl.textContent);
    let m = parseInt(mmEl.textContent);

    if (unit === 'H') {
        h = (h + delta + 24) % 24;
    } else {
        m = (m + delta + 60) % 60;
    }

    hhEl.textContent = String(h).padStart(2, '0');
    mmEl.textContent = String(m).padStart(2, '0');
};

window.openManualEntry = (uid, name, type) => {
    const modal = new bootstrap.Modal(document.getElementById('manualEntryModal'));
    const hiddenUser = document.getElementById('manualUserSelect');
    const listEl = document.getElementById('manualPickerList');
    const searchInput = document.getElementById('manualSearchInput');

    hiddenUser.value = uid || "";
    searchInput.value = "";

    function renderManualPicker(filter) {
        const q = (filter || '').trim().toLowerCase();
        let users = Object.values(window.allUserData || {}).filter(u => u.status === 'Approved');
        users.sort((a, b) => a.name.localeCompare(b.name, 'th'));

        if (!q && !hiddenUser.value) {
            listEl.innerHTML = '<div class="text-muted small p-2 text-center">พิมพ์ชื่อเพื่อค้นหาพนักงาน</div>';
            return;
        }

        const filtered = users.filter(u => u.name.toLowerCase().includes(q) || (u.dept || '').toLowerCase().includes(q));
        let h = '';
        for (const u of filtered) {
            const uId = u.lineUserId || u.id;
            h += `
            <div class="user-pick-item ${hiddenUser.value === uId ? 'active' : ''}" 
                 data-uid="${uId}" onclick="selectManualUserPick(this)">
                ${window.getProfileImgHtml(uId, 28, '')}
                <div style="overflow:hidden">
                    <div class="user-pick-name">${esc(u.name)}</div>
                    ${u.dept ? `<div class="user-pick-dept">${esc(u.dept)}</div>` : ''}
                </div>
            </div>`;
        }
        listEl.innerHTML = h || '<div class="text-muted small p-2">ไม่พบพนักงาน</div>';
    }

    searchInput.oninput = () => renderManualPicker(searchInput.value);
    renderManualPicker(''); // Initial render

    const now = new Date();
    document.getElementById('manualDate').valueAsDate = now;

    // Set stepper values
    document.getElementById('labelHH').textContent = String(now.getHours()).padStart(2, '0');
    document.getElementById('labelMM').textContent = String(now.getMinutes()).padStart(2, '0');

    // Set radio buttons
    const t = type || 'เข้างาน';
    const rb = document.querySelector(`input[name="manualType"][value="${t}"]`);
    if (rb) rb.checked = true;

    modal.show();
};

window.submitManualEntry = async (e) => {
    e.preventDefault();
    const uid = document.getElementById('manualUserSelect').value;
    const dStr = document.getElementById('manualDate').value;
    const hh = document.getElementById('labelHH').textContent;
    const mm = document.getElementById('labelMM').textContent;
    const tStr = `${hh}:${mm}`;
    const typeEl = document.querySelector('input[name="manualType"]:checked');
    const type = typeEl ? typeEl.value : 'เข้างาน';

    if (!uid || !dStr || !tStr) return Swal.fire('ข้อมูลไม่ครบ', 'กรุณาระบุให้ครบถ้วน', 'warning');

    const user = window.allUserData[uid];
    if (!user) return Swal.fire('Error', 'ไม่พบข้อมูลพนักงาน', 'error');

    const dt = new Date(`${dStr}T${tStr}`);

    try {
        await addDoc(collection(db, "attendance"), {
            userId: uid,
            name: user.name,
            dept: user.dept || '',
            empId: user.empId || '',
            type: type,
            timestamp: dt,
            userAgent: 'Admin Manual Entry',
            location: { lat: 0, lng: 0 },
            mapUrl: ''
        });
        Toast.fire({ icon: 'success', title: 'บันทึกเรียบร้อย' });
        bootstrap.Modal.getInstance(document.getElementById('manualEntryModal')).hide();
        loadData();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
};

window.openEditAttendance = (id) => {
    const v = window.currentData.find(x => x.id === id);
    if (!v) return;

    if (!editAttendanceModalObj) {
        editAttendanceModalObj = new bootstrap.Modal(document.getElementById('editAttendanceModal'));
    }

    document.getElementById('editAttendId').value = id;
    document.getElementById('editAttendUserDisplay').innerText = v.name;

    const typeDisplay = document.getElementById('editAttendTypeDisplay');
    typeDisplay.innerText = v.type;
    typeDisplay.className = `badge rounded-pill mt-1 ${v.type === 'เข้างาน' ? 'bg-success' : 'bg-danger'}`;

    const ts = v.timestamp?.toDate ? v.timestamp.toDate() : new Date(v.timestamp.seconds * 1000);
    document.getElementById('editAttendDate').valueAsDate = ts;
    document.getElementById('editLabelHH').textContent = String(ts.getHours()).padStart(2, '0');
    document.getElementById('editLabelMM').textContent = String(ts.getMinutes()).padStart(2, '0');

    editAttendanceModalObj.show();
};

window.submitEditAttendance = async () => {
    const id = document.getElementById('editAttendId').value;
    const dStr = document.getElementById('editAttendDate').value;
    const hh = document.getElementById('editLabelHH').textContent;
    const mm = document.getElementById('editLabelMM').textContent;

    if (!id || !dStr) return;

    const dt = new Date(`${dStr}T${hh}:${mm}`);

    try {
        // a time set by hand is no longer the automatic clock-out: drop its label
        const edited = (window.currentData || []).find(x => x.id === id);
        await updateDoc(doc(db, "attendance", id), edited && edited.auto === true
            ? { timestamp: dt, auto: false, autoEditedAt: new Date() }
            // a time set by hand is the time to judge: the popup no longer counts
            : { timestamp: dt, ...(edited?.taskGraceMs && { taskGraceMs: 0 }), ...(edited?.phoneGraceMs && { phoneGraceMs: 0 }) });
        Toast.fire({ icon: 'success', title: 'แก้ไขเวลาเรียบร้อย' });
        editAttendanceModalObj.hide();
        loadData();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
};

window.changeDate = (offset) => {
    const d = document.getElementById('filterDate');
    if (!d || !d.value) return;
    const current = new Date(d.value);
    current.setDate(current.getDate() + offset);
    d.valueAsDate = current; // Correctly updates the input value
    loadData();
};

// Lateness is derived from the record's own timestamp, never read back from storage.
// A stored delayMin froze whatever was computed at clock-in, and submitEditAttendance
// writes only `timestamp` - so correcting a time left the old figure behind and a row
// could read "07:30" and "late 281 min" at the same time. submitManualEntry never wrote
// the fields at all, so a back-filled record could never show as late. Deriving it here
// fixes both, and fixes the records already stored.
const LATE_GRACE_MIN = 5;

function getShiftStartMinutes(shiftDetail) {
    // leave and day-off details carry no clock time, so they are never late
    const m = String(shiftDetail || '').match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
}

// v4.12: a clock-in held up by the phone popup carries phoneGraceMs. That time (3 minutes at
// the most) is not lateness, here or on the employee page. The clock-in time itself is as saved.
function calcLateMinutes(ts, shiftDetail, record) {
    const start = getShiftStartMinutes(shiftDetail);
    if (start === null || !ts) return 0;
    // minutes of the day, so taking the popup off a 00:01 clock-in cannot land on 23:59
    const at = ts.getHours() * 60 + ts.getMinutes() + ts.getSeconds() / 60 - (phoneGrace(record) + taskGrace(record)) / 60000;
    const late = Math.floor(at + 1e-6) - start;
    return late > LATE_GRACE_MIN ? late : 0;
}

// key is `${userId}_${YYYY-MM-DD}`; date is stored as a plain string, which sorts
// chronologically, so one range query covers the whole period
async function fetchShiftsByUserDate(startStr, endStr, uncertain) {
    const map = {};
    try {
        const snap = await getDocs(query(collection(db, "schedules"),
            where("date", ">=", startStr), where("date", "<=", endStr)));
        snap.forEach(d => {
            const v = d.data();
            if (v.unsure === true) uncertain?.add(v.userId);
            if (v.userId && v.date) map[`${v.userId}_${v.date}`] = v.shiftDetail || '';
        });
    } catch (e) {
        console.error('shift lookup failed, lateness will read as 0', e);
    }
    return map;
}

// v4.11: the CAFE money of a range of days. Always asked of the server: getDocs() answers an
// offline page with an empty list, which would read as "nobody handed in". Throws on failure.
async function fetchCashDocs(startStr, endStr) {
    const snap = await getDocsFromServer(query(collection(db, "cash_submissions"),
        where("date", ">=", startStr), where("date", "<=", endStr)));
    return snap.docs.map(x => ({ id: x.id, ...x.data() }));
}
const isCafePerson = (v) => isCafeRole(attUserOf(v.userId)?.dept || v.dept);
// one or more lines about the money of a person's day, for the timeline and the list
const cashHtml = (st) => st ? `<div class="cash-line cash-${st.state}">${st.lines.map(l => `<span>${esc(l)}</span>`).join('')}</div>` : '';

let loadRunNo = 0;
window.loadData = async () => {
    const run = ++loadRunNo;   // v4.11: a slower, older load must not overwrite the day picked after it
    // Refresh user profiles to get latest names/pictures before rendering attendance
    await cacheUserProfiles();
    if (run !== loadRunNo) return;

    const d = document.getElementById('filterDate').value;
    const s = new Date(d); s.setHours(0, 0, 0, 0); const e = new Date(d); e.setHours(23, 59, 59, 999);
    const t = document.getElementById('tableBody');
    t.innerHTML = '<tr><td colspan="6" class="text-center py-5"><div class="spinner-border text-primary"></div></td></tr>';

    const q = query(collection(db, "attendance"), where("timestamp", ">=", s), where("timestamp", "<=", e));
    // v4.05: "ต้องจัดการ" needs the day before as well (who clocked in and never out). Read
    // only when the date picked is today; if the read fails that card is simply left out.
    const prevStart = new Date(s); prevStart.setDate(prevStart.getDate() - 1);
    const prevEnd = new Date(s.getTime() - 1);
    const prevRead = d === new Date().toLocaleDateString('sv')
        ? getDocs(query(collection(db, "attendance"), where("timestamp", ">=", prevStart), where("timestamp", "<=", prevEnd)))
            .then(ps => ps.docs.map(x => ({ id: x.id, ...x.data() })))
            .catch(err => { console.error('previous day lookup failed, the forgotten clock-out card is skipped', err); return null; })
        : Promise.resolve(null);
    // v4.11: CAFE money of this day, and of the day before when today is open (for the cards).
    // null = the read failed; every place that uses it says so instead of "not handed in".
    // Read after the logs: the staff page files the money first and the clock-out second, so
    // every clock-out we see has its money in this later read.
    const uncertain = new Set();
    const [snap, shiftsByUserDate, prevDay] = await Promise.all([getDocs(q), fetchShiftsByUserDate(d, d, uncertain), prevRead]);
    const cash = await fetchCashDocs(d === isoDay(new Date()) ? isoDay(prevStart) : d, d).then(indexSales)
        .catch(err => { console.error('CAFE money lookup failed', err); return null; });
    if (run !== loadRunNo) return;
    const cashAlert = document.getElementById('cashAlert');
    if (cashAlert) { cashAlert.hidden = !!cash; cashAlert.textContent = cash ? '' : `${LOAD_FAILED} (CAFE)`; }

    // Sort and determine status
    window.currentData = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    window.currentData.sort((a, b) => a.timestamp.seconds - b.timestamp.seconds);

    const userTodayHours = {};
    const logsByUser = {};
    const currentStatusMap = {};
    window.currentData.forEach(v => {
        if (!logsByUser[v.userId]) logsByUser[v.userId] = [];
        const ts = v.timestamp?.toDate ? v.timestamp.toDate() : new Date(v.timestamp.seconds * 1000);
        logsByUser[v.userId].push({ type: v.type, timestamp: ts });
        currentStatusMap[v.userId] = v.type;
    });
    for (const uid in logsByUser) {
        userTodayHours[uid] = calcHoursFromLogs(logsByUser[uid]);
    }

    const lastLogId = {};
    window.currentData.forEach(v => { lastLogId[v.userId] = v.id; });
    let h = "", c = 0;
    for (const v of window.currentData) {
        if (v.type === 'เข้างาน') c++;
        const deptText = getUserDept(v.userId, v.dept);
        const bg = v.type === 'เข้างาน' ? 'bg-success' : 'bg-danger';
        // v4.02: visible words next to the icons, so tablet users don't have to guess
        const map = v.mapUrl ? `<a href="${v.mapUrl}" target="_blank" rel="noopener" class="btn btn-sm btn-light border text-primary row-act" aria-label="ดูแผนที่ของ ${esc(v.name || '')}"><i class="bi bi-geo-alt-fill" aria-hidden="true"></i> <span class="row-act-label">แผนที่</span></a>` : '-';
        // v4.08: where the stamp was made. Off-site clock-in = red badge (and a card in
        // "ต้องจัดการ"), off-site clock-out = a light badge only, no position = "ไม่มีตำแหน่ง".
        const place = placeCheck(v.location, deptText);
        const placeCell = place.state === 'none' ? '<span class="att-noloc">ไม่มีตำแหน่ง</span>' : map;
        const placeBadge = place.state !== 'out' ? ''
            : v.type === 'เข้างาน'
                ? `<div class="mt-1"><span class="att-place att-place-in" title="ห่างจากหมุด${esc(place.site.label)} ${fmtDistance(place.meters)}"><i class="bi bi-geo-alt-fill" aria-hidden="true"></i> เข้านอกร้าน · ${fmtDistance(place.meters)}</span></div>`
                : `<div class="mt-1"><span class="att-place att-place-out" title="ห่างจากหมุด${esc(place.site.label)} ${fmtDistance(place.meters)}"><i class="bi bi-geo-alt" aria-hidden="true"></i> ออกนอกร้าน · ${fmtDistance(place.meters)}</span></div>`;
        const hoursHtml = getHoursHtml(v, userTodayHours[v.userId]);

        // Highlight row if user is currently IN
        const isStillIn = (v.type === 'เข้างาน' && currentStatusMap[v.userId] === 'เข้างาน');
        const rowClass = isStillIn ? 'table-success shadow-sm' : '';

        let actionBtns = `<button onclick="delAttendance('${v.id}')" class="btn btn-sm btn-outline-danger border-0 row-act" title="ลบข้อมูล" aria-label="ลบรายการนี้"><i class="bi bi-trash" aria-hidden="true"></i> <span class="row-act-label">ลบ</span></button>`;
        actionBtns = `<button onclick="openEditAttendance('${v.id}')" class="btn btn-sm btn-outline-primary border-0 me-1 row-act" title="แก้ไขเวลา" aria-label="แก้ไขเวลา"><i class="bi bi-pencil-square" aria-hidden="true"></i> <span class="row-act-label">แก้ไข</span></button>` + actionBtns;

        if (v.type === 'เข้างาน') {
            actionBtns = `<button onclick="openManualEntry('${escJs(v.userId)}', '${escJs(v.name)}', 'ออกงาน')" class="btn btn-sm btn-outline-warning me-1 row-act" title="ลงเวลาออกงาน" aria-label="ลงเวลาออกงาน"><i class="bi bi-box-arrow-right" aria-hidden="true"></i> <span class="row-act-label">ออกงาน</span></button>` + actionBtns;
        }

        // Late indicator - computed from this record's timestamp, not from stored fields
        const vTs = v.timestamp?.toDate ? v.timestamp.toDate() : new Date(v.timestamp.seconds * 1000);
        const lateMin = v.type === 'เข้างาน'
            ? calcLateMinutes(vTs, shiftsByUserDate[`${v.userId}_${vTs.toLocaleDateString('sv')}`], v)
            : 0;
        let lateBadge = "";
        if (lateMin > 0) {
            lateBadge = `<div class="mt-1">
                <span class="badge bg-warning text-dark shadow-sm" style="font-size:0.7rem; cursor:pointer;" 
                      title="เหตุผล: ${v.lateReason || '-'}" onclick="Swal.fire('เหตุผลการมาสาย', '${(v.lateReason || 'ไม่ได้ระบุเหตุผล').replace(/'/g, "\\'")}', 'info')">
                    <i class="bi bi-clock-history"></i> สาย ${lateMin} น.
                </span>
            </div>`;
        }

        const autoBadge = isAutoOut(v)
            ? `<div class="mt-1"><span class="badge bg-secondary bg-opacity-10 text-secondary border auto-out-badge" style="font-size:0.7rem;" title="พนักงานไม่ได้กดออกงาน ระบบลงเวลาออกให้"><i class="bi bi-clock-history" aria-hidden="true"></i> ${autoOutLabel(v)}</span></div>`
            : '';

        // v4.11: the money of a CAFE person, once, on their last row of the day
        const cashLine = lastLogId[v.userId] === v.id && isCafePerson(v)
            ? cashHtml(cashStatus({ uid: v.userId, date: d, lastType: v.type, idx: cash, isToday: d === isoDay(new Date()) })) : '';

        const dColor = getDeptCategoryColor(deptText);
        h += `<tr class="${rowClass}" data-uid="${esc(v.userId || '')}" data-status="${v.type === 'เข้างาน' ? (lateMin > 0 ? 'late' : 'ontime') : 'out'}">
            <td class="ps-3 mono-font">${new Date(v.timestamp.seconds * 1000).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })}</td>
            <td class="col-user"><div class="user-cell">${getProfileImg(v.userId)}<div><h6 class="mb-0">${esc(v.name)}</h6><small class="text-muted">${esc(v.empId || '')}</small></div></div></td>
            <td><span class="badge" style="background:${dColor} !important; color:white !important; border:none; font-weight:600; min-width:80px; text-align:center;">${deptText}</span></td>
            <td>
                <span class="badge ${bg} bg-opacity-10 text-${bg.split('-')[1]} badge-pill"><span class="status-dot ${bg}"></span>${v.type}</span>
                ${lateBadge}
                ${autoBadge}
                ${placeBadge}
                ${cashLine}
                ${hoursHtml}
            </td>
            <td>${placeCell}</td>
            <td class="text-end pe-3">${actionBtns}</td>
        </tr>`;
    }

    t.innerHTML = h || `<tr><td colspan="6" class="text-center py-5 text-muted">ไม่พบข้อมูล</td></tr>`;
    window.attDayCtx = { uncertain, date: d, shifts: shiftsByUserDate, cash };
    showDayTasks(window.attDayCtx, window.currentData);
    renderAttSummary(currentStatusMap, shiftsByUserDate, d);
    window.attTodoCtx = { date: d, shifts: shiftsByUserDate, status: currentStatusMap, prevDay, cash };
    renderAttTodo();
    renderAttView();

    // Load accumulative hours asynchronously in background
    if (window.currentData && window.currentData.length > 0) {
        window.currentData.forEach(async (v) => {
            const containerId = `hours-detail-${v.id}`;
            const el = document.getElementById(containerId);
            if (!el) return;
            try {
                const detailHtml = await getHoursDetailHtmlOnly(v, userTodayHours[v.userId] || 0);
                const updatedEl = document.getElementById(containerId);
                if (updatedEl) {
                    updatedEl.innerHTML = detailHtml;
                    updatedEl.classList.add('fade-in-hours');
                }
            } catch (err) {
                console.error("Error loading hours details for", v.id, err);
                const updatedEl = document.getElementById(containerId);
                if (updatedEl) updatedEl.innerHTML = '<span class="text-danger">error</span>';
            }
        });
    }

    // STATS CALCULATION
    const uniqueUsersToday = new Set();
    let currentlyInCount = 0;
    const activeProfiles = [];

    Object.entries(currentStatusMap).forEach(([uid, status]) => {
        uniqueUsersToday.add(uid);
        if (status === 'เข้างาน') {
            currentlyInCount++;
            const u = window.allUserData[uid];
            if (u) activeProfiles.push(u);
        }
    });

    // Show currently-in vs unique users who came today
    document.getElementById('statIn').innerText = `${currentlyInCount} / ${uniqueUsersToday.size}`;

    // Render Active Profiles
    const profileContainer = document.getElementById('activeUserProfiles');
    if (profileContainer) {
        profileContainer.innerHTML = activeProfiles.slice(0, 8).map(u => {
            const uid = u.lineUserId || u.id;
            const dColor = getDeptCategoryColor(u.dept);
            const imgHtml = window.getProfileImgHtml(uid, 22, '', `width:22px;height:22px;border-radius:50%;object-fit:cover;border:2px solid ${dColor};margin-left:-6px;box-shadow:0 1px 3px rgba(0,0,0,0.1);`);
            return imgHtml.replace('<img ', `<img title="${esc(u.name)} (${esc(u.dept || '')})" `);
        }).join('') + (activeProfiles.length > 8 ? `<span class="small text-white-50 ms-1">+${activeProfiles.length - 8}</span>` : '');
    }
};

// ── v4.02: a one-line summary of the day above the table ──────────────────────────────────────────────────────
// มาตรงเวลา / สาย come from each person's first เข้างาน, ยังอยู่ / ออกแล้ว from their last log, and ยังไม่เข้า is
// everyone rostered for a working shift that day (not OFF / ลา) with no log at all. Tapping a chip narrows the
// table to those people and lists their names; tapping it again shows everyone.
let attSummaryFilter = null;
function renderAttSummary(currentStatusMap, shiftsByUserDate, dateStr) {
    const box = document.getElementById('attSummary'), namesBox = document.getElementById('attSummaryNames');
    if (!box) return;
    const users = window.allUserData || {};
    const userOf = (uid) => users[uid] || Object.values(users).find(u => u.lineUserId === uid || u._docId === uid);
    const nameOf = (uid) => userOf(uid)?.name || (window.currentData || []).find(v => v.userId === uid)?.name || uid;

    const groups = { ontime: new Set(), late: new Set(), absent: new Set(), in: new Set(), out: new Set() };
    const seenFirst = new Set();
    (window.currentData || []).forEach(v => {
        if (v.type !== 'เข้างาน' || seenFirst.has(v.userId)) return;
        seenFirst.add(v.userId);
        const lateMin = calcLateMinutes(tsOf(v), shiftsByUserDate[`${v.userId}_${dateStr}`], v);
        groups[lateMin > 0 ? 'late' : 'ontime'].add(v.userId);
    });
    Object.entries(currentStatusMap).forEach(([uid, st]) => groups[st === 'เข้างาน' ? 'in' : 'out'].add(uid));
    const suffix = `_${dateStr}`;
    Object.entries(shiftsByUserDate).forEach(([key, detail]) => {
        if (!key.endsWith(suffix)) return;
        const uid = key.slice(0, -suffix.length);
        const k = inferRosterShiftKey(detail);
        if (!k || k === 'OFF' || k === 'LEAVE' || currentStatusMap[uid]) return;
        const u = userOf(uid);
        if (!u || u.status !== 'Approved') return;
        groups.absent.add(uid);
    });

    const CHIPS = [
        { k: 'ontime', label: 'มาตรงเวลา', icon: 'bi-check-circle' },
        { k: 'late', label: 'สาย', icon: 'bi-clock-history' },
        { k: 'absent', label: 'ยังไม่เข้า', icon: 'bi-person-dash' },
        { k: 'in', label: 'ยังอยู่', icon: 'bi-door-open' },
        { k: 'out', label: 'ออกแล้ว', icon: 'bi-box-arrow-right' }
    ];
    window.attSummaryGroups = groups;
    window.attSummaryNameOf = nameOf;
    if (attSummaryFilter && !groups[attSummaryFilter]) attSummaryFilter = null;
    box.innerHTML = CHIPS.map(c => `<button type="button" class="att-chip att-chip-${c.k}${attSummaryFilter === c.k ? ' active' : ''}"
        aria-pressed="${attSummaryFilter === c.k}" onclick="toggleAttSummary('${c.k}')"
        aria-label="${c.label} ${groups[c.k].size} คน"><i class="bi ${c.icon}" aria-hidden="true"></i> ${c.label} <b>${groups[c.k].size}</b></button>`).join('');
    applyAttSummaryFilter();
    if (namesBox && !attSummaryFilter) namesBox.hidden = true;
}

function applyAttSummaryFilter() {
    const namesBox = document.getElementById('attSummaryNames');
    const rows = document.querySelectorAll('#tableBody tr[data-uid], #attDay .tl-row[data-uid]');
    const set = attSummaryFilter ? window.attSummaryGroups?.[attSummaryFilter] : null;
    rows.forEach(r => { r.hidden = !!set && !set.has(r.dataset.uid); });
    if (!namesBox) return;
    if (!set) { namesBox.hidden = true; namesBox.innerHTML = ''; return; }
    const names = [...set].map(uid => window.attSummaryNameOf(uid)).sort((a, b) => a.localeCompare(b, 'th'));
    namesBox.innerHTML = names.length
        ? names.map(n => `<span class="att-name">${esc(n)}</span>`).join('')
        : '<span class="text-muted">ไม่มีรายชื่อ</span>';
    namesBox.hidden = false;
}

window.toggleAttSummary = (k) => {
    attSummaryFilter = attSummaryFilter === k ? null : k;
    document.querySelectorAll('#attSummary .att-chip').forEach(b => {
        const on = b.classList.contains(`att-chip-${attSummaryFilter}`);
        b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    applyAttSummaryFilter();
};

// ── v4.05 (daily page redesign, stage 1): "ต้องจัดการ" above the attendance card ────────────────────────────────
// Three kinds of card, most urgent first. Nothing here writes: every button opens a dialog the page already had
// (openManualEntry, openLeaveRequests, openPendingModal) or is a plain tel: link.
//   1. น่าจะลืมออกงาน: the person's last log of the day before is เข้างาน and today does not start with ออกงาน
//      (a night shift that clocks out after midnight is therefore not listed).
//   2. ยังไม่เข้างาน: rostered today for a shift with a clock time (not หยุด / ลา), no log at all today, the start
//      time passed by more than LATE_GRACE_MIN (the same grace the "สาย" badge uses), and no leave request of
//      theirs waiting for today. Someone already on card 1 is not repeated here.
//   3. เข้างานนอกร้าน (v4.08): a clock-in today more than 500 m from the person's shop pin (site-distance.js).
//   4. ยังไม่ส่งยอด (v4.11): CAFE only, the last log of today or of yesterday is ออกงาน and there is no money
//      record of that person for that day.
//   5. รออนุมัติ: the two queues of the รออนุมัติ stat card.
// The strip is for today only: on any other date it hides.
const attUserOf = (uid) => {
    const users = window.allUserData || {};
    return users[uid] || Object.values(users).find(u => u.lineUserId === uid || u._docId === uid);
};
const fmtDuration = (min) => {
    const h = Math.floor(min / 60), m = min % 60;
    return h ? (m ? `${h} ชม. ${m} นาที` : `${h} ชม.`) : `${m} นาที`;
};
const telHref = (phone) => {
    const p = String(phone || '').replace(/[^\d+]/g, '');
    return p.length >= 9 ? `tel:${p}` : '';
};

function buildAttTodo(now = new Date()) {
    const ctx = window.attTodoCtx;
    const todayStr = isoDay(now);
    if (!ctx || ctx.date !== todayStr) return null; // another day is on screen
    const firstToday = {};
    (window.currentData || []).forEach(v => { if (!(v.userId in firstToday)) firstToday[v.userId] = v.type; });

    // 1. clocked in the day before, never out
    const lastPrev = {};
    (ctx.prevDay || []).slice().sort((a, b) => a.timestamp.seconds - b.timestamp.seconds).forEach(v => { lastPrev[v.userId] = v; });
    const forgot = Object.values(lastPrev)
        .filter(v => v.type === 'เข้างาน' && firstToday[v.userId] !== 'ออกงาน')
        .map(v => {
            const inAt = tsOf(v), u = attUserOf(v.userId);
            return { uid: v.userId, name: u?.name || v.name || v.userId, phone: u?.phone, inAt, openMin: Math.max(0, Math.floor((now - inAt) / 60000)) };
        })
        .sort((a, b) => b.openMin - a.openMin);
    const forgotUids = new Set(forgot.map(x => x.uid));

    // 2. rostered, start time passed, no log today, no leave request waiting
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const suffix = `_${todayStr}`;
    const leaveWaiting = (uid) => (window.pendingLeaveDocs || []).some(l =>
        l.userId === uid && String(l.startDate || '') <= todayStr && todayStr <= String(l.endDate || ''));
    const absent = [];
    Object.entries(ctx.shifts || {}).forEach(([key, detail]) => {
        if (!key.endsWith(suffix)) return;
        const uid = key.slice(0, -suffix.length);
        const k = inferRosterShiftKey(detail);
        if (!k || k === 'OFF' || k === 'LEAVE' || ctx.status?.[uid] || forgotUids.has(uid)) return;
        const start = getShiftStartMinutes(detail);
        if (start === null || nowMin - start <= LATE_GRACE_MIN) return;
        const u = attUserOf(uid);
        if (!u || u.status !== 'Approved' || leaveWaiting(uid)) return;
        const range = String(detail).match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
        absent.push({
            uid, name: u.name || uid, phone: u.phone, overMin: nowMin - start,
            shiftText: range ? `เวร ${range[1]}-${range[2]}` : `เวรเริ่ม ${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`
        });
    });
    absent.sort((a, b) => b.overMin - a.overMin);

    // 3. (v4.08) clocked in today more than 500 m from their shop pin. One card per person
    // (their latest such clock-in). An off-site clock-out is only a badge in the row, and a
    // record without a position is never listed. "รับทราบ" hides the card on this device.
    const acked = attOffsiteAcks(todayStr);
    const offBy = {};
    (window.currentData || []).forEach(v => {
        if (v.type !== 'เข้างาน') return;
        const u = attUserOf(v.userId);
        const p = placeCheck(v.location, u?.dept || v.dept);
        if (p.state !== 'out' || acked[v.id]) return;
        offBy[v.userId] = { id: v.id, uid: v.userId, name: u?.name || v.name || v.userId, phone: u?.phone, at: tsOf(v), meters: p.meters, site: p.site.label, mapUrl: v.mapUrl || '' };
    });
    const offsite = Object.values(offBy).sort((a, b) => b.meters - a.meters);

    // 4. (v4.11) CAFE people who clocked out without handing in the money, yesterday and today
    const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
    const outs = [[ctx.prevDay, isoDay(yesterday)], [window.currentData, todayStr]]
        .map(([logs, day]) => ({ day, people: clockedOut(logs, isCafePerson) }));
    const cashFailed = !ctx.cash;   // said even when no log came back either: "ไม่มีเรื่องต้องจัดการ" would be a guess
    const noCash = !ctx.cash ? [] : outs.flatMap(o => withoutSale(o.people, ctx.cash, o.day).map(p => {
        const u = attUserOf(p.uid);
        return { ...p, isToday: o.day === todayStr, name: u?.name || p.name || p.uid, phone: u?.phone };
    }));

    const c = window.pendingCounts || {};
    // v4.12: no phone yet, but the number typed at registration sits in empId: call that one
    [forgot, absent, offsite, noCash].flat().forEach(x => { x.phone = callPhone(attUserOf(x.uid)); });
    return { forgot, absent, offsite, noCash, cashFailed, leave: c.leave || 0, newUsers: c.newUsers || 0 };
}

// "รับทราบ" for an off-site card is remembered in this browser only (localStorage), for the
// day it was pressed. Nothing is written to the database.
function attOffsiteAcks(dayStr) {
    try {
        const all = JSON.parse(localStorage.getItem('attOffsiteAck') || '{}');
        return all && all.day === dayStr && all.ids ? all.ids : {};
    } catch (_) { return {}; }
}
window.attOffsiteAck = (id) => {
    const day = isoDay(new Date());
    const ids = attOffsiteAcks(day);
    ids[id] = 1;
    try { localStorage.setItem('attOffsiteAck', JSON.stringify({ day, ids })); } catch (_) { /* private mode: gone on reload */ }
    renderAttTodo();
};

function renderAttTodo() {
    const box = document.getElementById('attTodo');
    if (!box) return;
    const t = buildAttTodo();
    if (!t) { box.hidden = true; box.innerHTML = ''; return; }
    const callBtn = (x) => {
        const href = telHref(x.phone);
        return href
            ? `<a class="btn btn-outline-secondary att-todo-btn" href="${esc(href)}" aria-label="โทรหา ${esc(x.name)}"><i class="bi bi-telephone" aria-hidden="true"></i>โทร</a>`
            : '<span class="att-todo-nophone">ยังไม่มีเบอร์โทรในระบบ</span>';
    };
    const cards = [];
    t.forgot.forEach(x => {
        const day = x.inAt.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
        cards.push(`<article class="att-todo-card att-todo-forgot">
            <div class="att-todo-title"><i class="bi bi-exclamation-triangle" aria-hidden="true"></i><span>${esc(x.name)} · น่าจะลืมออกงาน</span></div>
            <div class="att-todo-text">เข้าเมื่อวาน (${day}) ${hhmm(x.inAt)} ยังไม่มีเวลาออก · ค้างมา ${fmtDuration(x.openMin)}</div>
            <div class="att-todo-acts">
                <button type="button" class="btn btn-primary att-todo-btn" onclick="attTodoClockOut('${escJs(x.uid)}', '${escJs(x.name)}', '${isoDay(x.inAt)}')"><i class="bi bi-box-arrow-right" aria-hidden="true"></i>ใส่เวลาออก</button>
                ${callBtn(x)}
            </div>
        </article>`);
    });
    t.absent.forEach(x => {
        cards.push(`<article class="att-todo-card att-todo-absent">
            <div class="att-todo-title"><i class="bi bi-clock" aria-hidden="true"></i><span>${esc(x.name)} · ยังไม่เข้างาน</span></div>
            <div class="att-todo-text">${esc(x.shiftText)} · เลยมา ${fmtDuration(x.overMin)} · ไม่มีใบลา</div>
            <div class="att-todo-acts">
                ${callBtn(x)}
                <button type="button" class="btn btn-outline-warning att-todo-btn" onclick="openManualEntry('${escJs(x.uid)}', '${escJs(x.name)}', 'เข้างาน')"><i class="bi bi-plus-circle" aria-hidden="true"></i>บันทึกเวลาเอง</button>
            </div>
        </article>`);
    });
    t.offsite.forEach(x => {
        const mapBtn = /^https?:\/\//.test(x.mapUrl)
            ? `<a class="btn btn-primary att-todo-btn" href="${esc(x.mapUrl)}" target="_blank" rel="noopener" aria-label="ดูแผนที่ตำแหน่งที่ ${esc(x.name)} ลงเวลาเข้า"><i class="bi bi-geo-alt" aria-hidden="true"></i>ดูแผนที่</a>` : '';
        cards.push(`<article class="att-todo-card att-todo-offsite">
            <div class="att-todo-title"><i class="bi bi-geo-alt" aria-hidden="true"></i><span>${esc(x.name)} · เข้างานนอกร้าน</span></div>
            <div class="att-todo-text">พิกัดตอนเข้า ${hhmm(x.at)} ห่างจาก${esc(x.site)}${fmtDistance(x.meters)}</div>
            <div class="att-todo-acts">
                ${mapBtn}
                <button type="button" class="btn btn-outline-secondary att-todo-btn" onclick="attOffsiteAck('${escJs(x.id)}')" title="ซ่อนการ์ดนี้ในเครื่องนี้จนถึงสิ้นวัน ไม่มีการบันทึกลงระบบ">รับทราบ</button>
            </div>
        </article>`);
    });
    t.noCash.forEach(x => {
        const day = x.outAt.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
        cards.push(`<article class="att-todo-card att-todo-cash">
            <div class="att-todo-title"><i class="bi bi-cash-coin" aria-hidden="true"></i><span>${esc(x.name)} · ยังไม่ส่งยอด CAFE</span></div>
            <div class="att-todo-text">ออกงาน${x.isToday ? 'วันนี้' : `เมื่อวาน (${day})`} ${hhmm(x.outAt)}${x.auto ? ' (ระบบลงเวลาออกให้)' : ''} ยังไม่มียอดของวันนั้น</div>
            <div class="att-todo-acts">${callBtn(x)}</div>
        </article>`);
    });
    if (t.cashFailed) cards.push(`<article class="att-todo-card att-todo-cash">
            <div class="att-todo-title"><i class="bi bi-wifi-off" aria-hidden="true"></i><span>${LOAD_FAILED} · CAFE</span></div>
            <div class="att-todo-text">ยังบอกไม่ได้ว่าใครส่งยอดแล้วหรือยัง</div>
            <div class="att-todo-acts"><button type="button" class="btn btn-outline-secondary att-todo-btn" onclick="loadData()"><i class="bi bi-arrow-clockwise" aria-hidden="true"></i>ลองใหม่</button></div>
        </article>`);
    const waiting = t.leave + t.newUsers;
    if (waiting) {
        const parts = [t.leave ? `คำขอลา ${t.leave}` : '', t.newUsers ? `สมาชิกใหม่ ${t.newUsers}` : ''].filter(Boolean).join(' · ');
        cards.push(`<article class="att-todo-card att-todo-pending">
            <div class="att-todo-title"><i class="bi bi-inbox" aria-hidden="true"></i><span>รออนุมัติ ${waiting} รายการ</span></div>
            <div class="att-todo-text">${parts}</div>
            <div class="att-todo-acts">
                ${t.leave ? `<button type="button" class="btn btn-primary att-todo-btn" onclick="openLeaveRequests()">คำขอลา ${t.leave}</button>` : ''}
                ${t.newUsers ? `<button type="button" class="btn ${t.leave ? 'btn-outline-primary' : 'btn-primary'} att-todo-btn" onclick="openPendingModal()">สมาชิกใหม่ ${t.newUsers}</button>` : ''}
            </div>
        </article>`);
    }
    const count = t.forgot.length + t.absent.length + t.offsite.length + t.noCash.length + (t.cashFailed ? 1 : 0) + (waiting ? 1 : 0);
    box.innerHTML = count
        ? `<div class="att-todo-head"><h6>ต้องจัดการ</h6><span class="att-todo-count" aria-label="${count} เรื่อง">${count}</span><small>เรียงตามความเร่งด่วน</small></div>
           <div class="att-todo-grid">${cards.join('')}</div>`
        : '<div class="att-todo-none"><i class="bi bi-check-circle" aria-hidden="true"></i>ไม่มีเรื่องต้องจัดการ</div>';
    box.hidden = false;
}

// The same dialog as the "ออกงาน" button of a table row, with the date moved back to the day
// of the clock-in. The admin still sets the time and presses save.
window.attTodoClockOut = (uid, name, day) => {
    window.openManualEntry(uid, name, 'ออกงาน');
    const el = document.getElementById('manualDate');
    if (el && /^\d{4}-\d{2}-\d{2}$/.test(day)) el.value = day;
};

// ── v4.01 (owner pick A + B): the attendance day as a timeline, the month as a calendar of faces ──────────────────────────
// 📋 list = the table above (unchanged) · ▬ day = one row per person, a bar from เข้างาน to ออกงาน (dashed = not out yet,
// or carried past midnight) · 📅 month = each day's faces + head count; tapping a day opens its timeline.
const ATT_VIEWS = ['list', 'day', 'month'];
// v4.08: the timeline is what opens first; a view the admin picked before is still remembered
let attView = (() => { try { const v = localStorage.getItem('attView'); return ATT_VIEWS.includes(v) ? v : 'day'; } catch (_) { return 'day'; } })();
const attMonthCache = {};
const tsOf = (v) => v.timestamp?.toDate ? v.timestamp.toDate() : new Date(v.timestamp.seconds * 1000);
const hhmm = (dt) => dt.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
const isoDay = (dt) => dt.toLocaleDateString('sv');

window.setAttView = (v) => {
    attView = ATT_VIEWS.includes(v) ? v : 'list';
    try { localStorage.setItem('attView', attView); } catch (_) { /* private mode */ }
    renderAttView();
};

function renderAttView() {
    document.querySelectorAll('.att-views button').forEach(b => b.classList.toggle('active', b.dataset.v === attView));
    const list = document.getElementById('attList'), day = document.getElementById('attDay'), month = document.getElementById('attMonth');
    if (!list || !day || !month) return;
    list.hidden = attView !== 'list'; day.hidden = attView !== 'day'; month.hidden = attView !== 'month';
    if (attView === 'day') renderAttDay();
    if (attView === 'month') renderAttMonth();
}

// one person's day → bars [{from, to, open}] in hours (0–24) from the day's ordered เข้างาน / ออกงาน logs
function attSegments(logs, dateStr) {
    const segs = [], todayStr = isoDay(new Date()), nowH = new Date().getHours() + new Date().getMinutes() / 60;
    let open = null;
    logs.forEach(l => {
        const h = l.ts.getHours() + l.ts.getMinutes() / 60;
        if (l.type === 'เข้างาน') { if (open) segs.push({ from: open.h, to: h, open: true, inAt: open.ts }); open = { h, ts: l.ts }; }
        else if (open) { segs.push({ from: open.h, to: h, inAt: open.ts, outAt: l.ts }); open = null; }
        else segs.push({ from: 0, to: h, outAt: l.ts, carried: true });   // out with no in today: a night shift from yesterday
    });
    if (open) segs.push({ from: open.h, to: dateStr === todayStr ? Math.max(open.h, nowH) : 24, open: true, inAt: open.ts });
    return segs;
}

// ── v4.08 (daily page redesign, stage 2): the day as one timeline for the whole shop ──────────────────────────────────
// One row per person who has a log that day, is rostered for it (a working shift or leave), or - today only - is still
// clocked in from the day before. On the 00-24 track: dashed box = rostered shift, blue = worked and clocked out,
// green = working now, orange hatch = the part past 9 hours, tick = when 9 hours are (or will be) reached, red "!" =
// clocked in more than 500 m from the shop pin. Nothing here writes; a row opens the person's statistics as before.
const TL_FULL_MIN = 9 * 60;
const hhOfHour = (h) => { const m = Math.round(h * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
// "☀️ เช้า (08:00 - 17:00)" → { from: 8, to: 17 }; a shift that ends after midnight is drawn up to 24:00
function shiftRange(detail) {
    const m = String(detail || '').match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const from = Number(m[1]) + Number(m[2]) / 60, end = Number(m[3]) + Number(m[4]) / 60;
    return { from, to: end > from ? end : 24, text: `${m[1].padStart(2, '0')}:${m[2]}–${m[3].padStart(2, '0')}:${m[4]}` };
}

function renderAttDay() {
    const box = document.getElementById('attDay'), ctx = window.attDayCtx;
    if (!box || !ctx) return;
    const now = new Date(), todayStr = isoDay(now), isToday = ctx.date === todayStr, isPast = ctx.date < todayStr;
    const nowH = now.getHours() + now.getMinutes() / 60, nowMin = now.getHours() * 60 + now.getMinutes();
    const pct = (h) => (Math.min(24, Math.max(0, h)) / 24 * 100).toFixed(2) + '%';
    const span = (from, to) => `left:${pct(from)};width:calc(${pct(to)} - ${pct(from)})`;

    const byUser = {};
    (window.currentData || []).forEach(v => { (byUser[v.userId] = byUser[v.userId] || []).push({ type: v.type, ts: tsOf(v), name: v.name, dept: v.dept, loc: v.location, phoneGraceMs: v.phoneGraceMs, taskGraceMs: v.taskGraceMs }); });
    const forgotBy = {};
    if (isToday) (buildAttTodo(now)?.forgot || []).forEach(f => { forgotBy[f.uid] = f; });
    const uids = new Set([...Object.keys(byUser), ...Object.keys(forgotBy)]);
    const suffix = `_${ctx.date}`;
    Object.entries(ctx.shifts || {}).forEach(([key, detail]) => {
        if (!key.endsWith(suffix) || !detail) return;
        const uid = key.slice(0, -suffix.length);
        if (uids.has(uid) || inferRosterShiftKey(detail) === 'OFF') return;   // a day off with no log is not a row
        const u = attUserOf(uid);
        if (u && u.status === 'Approved') uids.add(uid);
    });
    // v4.11: money handed in by someone with no log and no shift that day still gets a row
    Object.entries(ctx.cash || {}).forEach(([key, sales]) => { if (key.endsWith(suffix)) uids.add(sales[0].uid); });

    const rows = [...uids].map(uid => {
        const u = attUserOf(uid), logs = byUser[uid] || [];
        const dept = u?.dept || logs[0]?.dept || '';
        const sales = ctx.cash?.[`${uid}_${ctx.date}`];
        const cash = isCafeRole(dept) || sales ? cashStatus({ uid, date: ctx.date, lastType: logs[logs.length - 1]?.type, idx: ctx.cash, isToday }) : null;
        const detail = String(ctx.shifts?.[`${uid}_${ctx.date}`] || '');
        const kind = inferRosterShiftKey(detail);
        const shift = kind && kind !== 'OFF' && kind !== 'LEAVE' ? shiftRange(detail) : null;
        const segs = attSegments(logs, ctx.date);
        const forgot = logs.length ? null : forgotBy[uid];
        const last = logs[logs.length - 1];
        const working = !!last && last.type === 'เข้างาน';
        const unclosed = working && !isToday;                       // an older day that never got a clock-out
        const workedMin = Math.round(segs.reduce((s, x) => s + (x.to - x.from) * 60, 0));
        // the hour of the day at which the 9th worked hour is reached (fullAt), or will be (fullEta)
        let fullAt = null, acc = 0;
        if (!unclosed) for (const s of segs) {
            const len = (s.to - s.from) * 60;
            if (acc + len > TL_FULL_MIN) { fullAt = s.from + (TL_FULL_MIN - acc) / 60; break; }
            acc += len;
        }
        const fullEta = fullAt === null && working && isToday ? nowH + (TL_FULL_MIN - workedMin) / 60 : null;
        const offIn = logs.find(l => l.type === 'เข้างาน' && placeCheck(l.loc, dept).state === 'out');
        const offOut = logs.find(l => l.type === 'ออกงาน' && placeCheck(l.loc, dept).state === 'out');
        const firstIn = logs.find(l => l.type === 'เข้างาน');
        const late = firstIn ? calcLateMinutes(firstIn.ts, detail, firstIn) : 0;
        const overMin = shift && isToday ? nowMin - Math.round(shift.from * 60) : 0;

        const pills = [];
        let main = '–', sub = '', mainBad = false;
        if (forgot) {
            pills.push(['bad', 'ค้างจากเมื่อวาน']);
            main = `ค้าง ${fmtDuration(forgot.openMin)}`; mainBad = true; sub = 'ยังไม่มีเวลาออก';
        } else if (logs.length) {
            if (forgotBy[uid]) pills.push(['bad', 'ค้างจากเมื่อวาน']);
            pills.push(unclosed ? ['bad', 'ไม่มีเวลาออก'] : working ? ['ok', 'ยังอยู่'] : ['mute', 'ออกแล้ว']);
            if (late) pills.push(['warn', `สาย ${late} น.`]);
            main = unclosed ? '–' : fmtDuration(workedMin);
            sub = unclosed ? 'ไม่มีเวลาออกของวันนั้น'
                : fullAt !== null ? `เกิน 9 ชม. ${fmtDuration(workedMin - TL_FULL_MIN)}`
                : fullEta !== null && fullEta < 24 ? `ครบ 9 ชม. ${hhOfHour(fullEta)}`
                : segs.some(s => s.carried) ? 'ต่อจากเมื่อวาน' : '';
        } else if (sales && !shift && kind !== 'LEAVE') {
            pills.push(['mute', 'ไม่มีเวลาเข้า-ออก']);
        } else if (kind === 'LEAVE') {
            pills.push(['leave', 'ลา']); sub = detail.replace(/^[^\wก-๙]+/, '').trim() || 'ลา';
        } else if (isToday && shift && overMin > LATE_GRACE_MIN) {
            pills.push(['bad', 'ยังไม่เข้า']); sub = `เลยเวลาเวร ${fmtDuration(overMin)}`;
        } else if (isPast) {
            pills.push(['bad', 'ไม่มี check in']); sub = 'ไม่มีรายการลงเวลา';
        } else {
            pills.push(['mute', 'ยังไม่ถึงเวลา']); sub = shift ? `เวรเริ่ม ${hhOfHour(shift.from)}` : '';
        }
        if (offIn) pills.push(['off', 'นอกร้าน']);
        else if (offOut) pills.push(['offout', 'ออกนอกร้าน']);
        // a clock-in typed in by the admin has no position: it is not off-site, it just says so
        if (!offIn && logs.some(l => l.type === 'เข้างาน' && placeCheck(l.loc, dept).state === 'none')) pills.push(['noloc', 'ไม่มีตำแหน่ง']);

        // what is drawn on the track
        const parts = [];
        if (shift) parts.push(`<span class="tl-shift" style="${span(shift.from, shift.to)}"></span>`);
        if (forgot) parts.push(`<span class="tl-bar tl-forgot" style="${span(0, nowH)}"><b>◀ เข้าเมื่อวาน ${hhmm(forgot.inAt)} ยังไม่ออก</b></span>`);
        segs.forEach((s, i) => {
            const live = s.open && isToday && i === segs.length - 1;
            const cls = s.outAt ? 'tl-done' : live ? 'tl-live' : 'tl-open';
            parts.push(`<span class="tl-bar ${cls}" style="${span(s.from, s.to)}">${s.carried ? '<b class="l">◀</b>' : s.inAt ? `<b class="l">${hhmm(s.inAt)}</b>` : ''}${s.outAt ? `<b class="r">${hhmm(s.outAt)}</b>` : ''}</span>`);
            if (fullAt !== null && s.to > fullAt) parts.push(`<span class="tl-over" style="${span(Math.max(s.from, fullAt), s.to)}"></span>`);
        });
        if (!logs.length && !forgot && kind === 'LEAVE') parts.push(`<span class="tl-leave" style="${span(shift ? shift.from : 0, shift ? shift.to : 24)}"><b>ลา</b></span>`);
        if (!logs.length && !forgot && shift && pills[0][1] === 'ยังไม่เข้า') parts.push(`<span class="tl-miss" style="${span(shift.from, shift.to)}"><b>ยังไม่เข้า · เลย ${fmtDuration(overMin)}</b></span>`);
        if (!logs.length && !forgot && shift && pills[0][1] === 'ไม่มี check in') parts.push(`<span class="tl-miss" style="${span(shift.from, shift.to)}"><b>ไม่มี check in</b></span>`);
        const mark = fullAt !== null ? fullAt : fullEta;
        if (mark !== null && mark < 24) parts.push(`<i class="tl-full" style="left:${pct(mark)}">${fullEta !== null ? `<em>ครบ 9 ชม. ${hhOfHour(fullEta)}</em>` : ''}</i>`);
        if (offIn) parts.push(`<i class="tl-pin" style="left:${pct(offIn.ts.getHours() + offIn.ts.getMinutes() / 60)}" aria-hidden="true">!</i>`);

        if (ctx.uncertain?.has(uid)) pills.push(['warn', '🤔 ยังไม่แน่ใจ']);
        const times = forgot ? `เมื่อวาน ${hhmm(forgot.inAt)}–ยังไม่ออก`
            : segs.map(s => `${s.carried ? 'เมื่อวาน' : hhmm(s.inAt)}–${s.outAt ? hhmm(s.outAt) : isToday ? 'ยังอยู่' : 'ไม่มีเวลาออก'}`).join(' · ');
        const name = u?.name || logs[0]?.name || forgot?.name || sales?.[0].name || uid;
        const order = forgot || segs.some(s => s.carried) ? -1 : segs.length ? segs[0].from : kind === 'LEAVE' ? 30 : shift ? shift.from : 25;
        return { uid, name, dept, shift, pills, main, sub, mainBad, parts, times, order, cash };
    }).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'th'));

    const approved = Object.values(window.allUserData || {}).filter(u => (u.status || 'Approved') === 'Approved').length;
    const rest = Math.max(0, approved - rows.length);
    const ticks = []; for (let h = 0; h <= 24; h += 2) ticks.push(`<i class="${h % 4 ? 'odd' : ''}" style="left:${pct(h)}">${String(h).padStart(2, '0')}</i>`);
    const nowLine = isToday ? `<i class="tl-now" style="left:${pct(nowH)}"></i>` : '';
    const dayLabel = new Date(ctx.date + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' });
    const face = (uid, dept) => window.getProfileImgHtml(uid, 40, 'tl-face', `border-color:${getDeptCategoryColor(dept)}`);
    const km = OFFSITE_RADIUS_M >= 1000 ? `${OFFSITE_RADIUS_M / 1000} กม.` : `${OFFSITE_RADIUS_M} ม.`;
    box.innerHTML = `
        <div class="tl-head">
            <h6>${isToday ? 'วันนี้ทั้งร้าน' : `ทั้งร้าน · ${esc(dayLabel)}`} ${unsureBadge(ctx.uncertain?.size || 0, true)}</h6><small>แตะแถวเพื่อดูสถิติของคนนั้น</small>
            <div class="tl-legend" aria-hidden="true">
                <span><i class="tl-k tl-k-shift"></i>เวรตามตาราง</span><span><i class="tl-k tl-k-done"></i>ทำงาน ออกแล้ว</span>
                <span><i class="tl-k tl-k-live"></i>กำลังทำงาน</span><span><i class="tl-k tl-k-over"></i>ส่วนที่เกิน 9 ชม.</span>
                <span><i class="tl-k tl-k-full"></i>จุดครบ 9 ชม.</span><span><i class="tl-k tl-k-pin">!</i>เข้างานห่างร้านเกิน ${km}</span>
            </div>
        </div>
        <div class="tl-axis"><span class="tl-axis-l">พนักงาน · เวร</span>
            <div class="tl-ticks">${ticks.join('')}${isToday ? `<b class="tl-nowlab" style="left:clamp(44px, ${pct(nowH)}, calc(100% - 44px))">ตอนนี้ ${hhmm(now)}</b>` : ''}</div>
            <span class="tl-axis-r">ชั่วโมงวันนี้</span></div>`
        + rows.map(r => `<div class="tl-row" data-uid="${esc(r.uid)}" role="button" tabindex="0" onclick="viewUserStats('${escJs(r.uid)}')"
                onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.click()}"
                aria-label="${esc(r.name)} ${esc(r.pills.map(p => p[1]).join(' '))}${r.shift ? ` เวร ${r.shift.text}` : ''}${r.times ? ` ลงเวลา ${esc(r.times)}` : ''} ${esc(r.main === '–' ? '' : r.main)} ${esc(r.sub)}${r.cash ? ` ${esc(r.cash.lines.join(' '))}` : ''} แตะเพื่อดูสถิติ">
            <div class="tl-who">${face(r.uid, r.dept)}
                <div class="tl-id">
                    <div class="tl-name"><b>${esc(r.name)}</b>${r.dept ? `<span class="tl-dept" style="background:${getDeptCategoryColor(r.dept)}">${deptText(r.dept)}</span>` : ''}</div>
                    <div class="tl-meta">${r.pills.map(([c, t]) => `<span class="tl-pill tl-pill-${c}">${esc(t)}</span>`).join('')}${r.shift ? `<span class="tl-sh">เวร ${r.shift.text}</span>` : ''}</div>
                </div>
            </div>
            <div class="tl-track" aria-hidden="true">${r.parts.join('')}${nowLine}</div>
            <div class="tl-times" aria-hidden="true">${esc(r.times)}</div>
            <div class="tl-hrs" aria-hidden="true"><b class="${r.mainBad ? 'bad' : ''}">${esc(r.main)}</b><small>${esc(r.sub)}</small></div>
            <i class="bi bi-chevron-right tl-go" aria-hidden="true"></i>
            ${taskSummary(ctx.taskLines?.get(r.uid))}
            ${r.cash ? `<div class="tl-cash" aria-hidden="true">${cashHtml(r.cash)}</div>` : ''}
        </div>`).join('')
        + (rows.length ? '' : '<div class="text-center text-muted py-5">ไม่พบข้อมูล</div>')
        + (rest ? `<div class="tl-foot">อีก ${rest} คนไม่มีเวร${isToday ? 'วันนี้' : 'วันนั้น'}</div>` : '');
    applyAttSummaryFilter();
}

async function renderAttMonth() {
    const box = document.getElementById('attMonth'), d = document.getElementById('filterDate').value;
    if (!box || !d) return;
    const [y, m] = d.split('-').map(Number), key = `${y}-${String(m).padStart(2, '0')}`;
    // the page reloads the day every minute; the month query is re-run at most every 10 min for the current month, never for a past one
    const cached = attMonthCache[key], isNow = key === isoDay(new Date()).slice(0, 7);
    if (!cached || (isNow && Date.now() - cached.at > 10 * 60 * 1000)) {
        box.innerHTML = '<div class="text-center py-5"><div class="spinner-border text-primary"></div></div>';
        const s = new Date(y, m - 1, 1, 0, 0, 0), e = new Date(y, m, 0, 23, 59, 59, 999);
        const snap = await getDocs(query(collection(db, "attendance"), where("timestamp", ">=", s), where("timestamp", "<=", e)));
        const days = {};
        snap.docs.map(x => x.data()).sort((a, b) => a.timestamp.seconds - b.timestamp.seconds).forEach(v => {
            const ts = tsOf(v), k = isoDay(ts), u = ((days[k] = days[k] || {})[v.userId] = days[k][v.userId] || {});
            if (v.type === 'เข้างาน' && !u.in) u.in = ts;
            if (v.type === 'ออกงาน') u.out = ts;
        });
        attMonthCache[key] = { at: Date.now(), days };
    }
    if (attView !== 'month') return;
    const days = attMonthCache[key].days, last = new Date(y, m, 0).getDate(), lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;   // Monday first
    const today = isoDay(new Date()), title = new Date(y, m - 1, 1).toLocaleDateString('th-TH', { month: 'long', year: 'numeric' });
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<span></span>');
    for (let n = 1; n <= last; n++) {
        const ds = `${key}-${String(n).padStart(2, '0')}`, who = Object.keys(days[ds] || {}), wd = (lead + n - 1) % 7;
        const faces = who.slice(0, 4).map(uid => window.getProfileImgHtml(uid, 22, 'att-mface', `border-color:${getDeptCategoryColor(getUserDept(uid))}`)).join('');
        cells.push(`<button type="button" class="att-cell${wd >= 5 ? ' we' : ''}${ds === today ? ' today' : ''}${ds === d ? ' sel' : ''}" onclick="openAttDay('${ds}')" title="${who.length} คน — แตะเพื่อดูเส้นเวลา">`
            + `<b>${n}</b>${who.length ? `<i class="att-n">${who.length}</i><span class="att-stack">${faces}${who.length > 4 ? `<em>+${who.length - 4}</em>` : ''}</span>` : ''}</button>`);
    }
    box.innerHTML = `<div class="att-mhead"><button type="button" class="btn btn-sm btn-light border" onclick="shiftAttMonth(-1)" aria-label="เดือนก่อน"><i class="bi bi-chevron-left"></i></button>`
        + `<b>${title}</b><button type="button" class="btn btn-sm btn-light border" onclick="shiftAttMonth(1)" aria-label="เดือนถัดไป"><i class="bi bi-chevron-right"></i></button><small>แตะวันเพื่อดูเส้นเวลา</small></div>`
        + `<div class="att-cal">${['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'].map(w => `<span class="att-wd">${w}</span>`).join('')}${cells.join('')}</div>`;
}

window.openAttDay = (ds) => {
    document.getElementById('filterDate').value = ds;
    attView = 'day';
    try { localStorage.setItem('attView', 'day'); } catch (_) { /* private mode */ }
    loadData();
};
window.shiftAttMonth = (delta) => {
    const el = document.getElementById('filterDate'), [y, m] = el.value.split('-').map(Number);
    const t = new Date(y, m - 1 + delta, 1);
    el.value = isoDay(t);
    loadData();   // the list and the timeline follow the date too
};

// Global helper for profile image source with cache buster
window.getSafeProfileSrc = (src, size = 45) => {
    if (!src || src.includes('placeholder') || src.includes('dicebear') || src.startsWith('data:')) return src || `https://via.placeholder.com/${size}`;
    // Use per-minute cache buster to ensure "current" pictures
    const cacheBuster = `v_ref=${Math.floor(Date.now() / 60000)}`;
    return src + (src.includes('?') ? '&' : '?') + cacheBuster;
};

// Global helper for profile image rendering with nested error fallbacks
window.getProfileImgHtml = (uid, size = 45, classNames = 'profile-thumb', extraStyles = '') => {
    const u = window.allUserData ? (window.allUserData[uid] || Object.values(window.allUserData).find(usr => usr.lineUserId === uid || usr._docId === uid || usr.id === uid)) : null;
    const primary = u ? (u.pictureUrl || '') : '';
    const fallback = u ? (u.customPhotoURL || '') : '';
    
    const primarySrc = window.getSafeProfileSrc(primary, size);
    const fallbackSrc = window.getSafeProfileSrc(fallback, size);
    
    let onerrorStr = '';
    if (fallback) {
        onerrorStr = `this.onerror=function(){ this.onerror=null; this.src='https://via.placeholder.com/${size}'; }; this.src='${fallbackSrc}';`;
    } else {
        onerrorStr = `this.onerror=null; this.src='https://via.placeholder.com/${size}';`;
    }
    
    return `<img src="${primarySrc || `https://via.placeholder.com/${size}`}" class="${classNames}" onerror="${onerrorStr}" style="${extraStyles}">`;
};

async function cacheUserProfiles() {
    const s = await getDocs(collection(db, "users"));
    userProfileMap = {};
    window.allUserData = {};

    let approvedCount = 0;
    const byDept = {};

    s.forEach(d => {
        const u = d.data();
        const uid = u.lineUserId || d.id;
        if (uid) {
            u._docId = d.id; // Store actual Firestore document ID
            userProfileMap[uid] = u.pictureUrl;
            window.allUserData[uid] = u;

            if (u.status === 'Approved') {
                approvedCount++;
                const dept = u.dept || 'Unknown';
                if (!byDept[dept]) byDept[dept] = [];
                byDept[dept].push({ uid, pictureUrl: u.pictureUrl, name: u.name });
            }
        }
    });

    document.getElementById('statTotalUsers').innerText = approvedCount;
    renderDeptBreakdown(byDept);
}

function renderDeptBreakdown(byDept) {
    const el = document.getElementById('deptBreakdown');
    if (!el) return;

    const entries = Object.entries(byDept || {});
    if (!entries.length) {
        el.innerHTML = '';
        return;
    }

    entries.sort((a, b) => b[1].length - a[1].length);

    el.innerHTML = entries.map(([dept, list]) => {
        const color = getDeptCategoryColor(dept);
        const thumbs = list.slice(0, 8).map(u => {
            const uid = u.uid;
            const imgHtml = window.getProfileImgHtml(uid, 18, '', `width:18px;height:18px;border-radius:50%;object-fit:cover;border:1.5px solid ${color};box-shadow:0 1px 2px rgba(0,0,0,.15);margin-left:-6px;`);
            return imgHtml.replace('<img ', `<img title="${esc(u.name || '')}" `);
        }).join('');
        const more = list.length > 8 ? `<span class="text-muted" style="margin-left:6px;">+${list.length - 8}</span>` : '';
        return `
            <div class="d-flex justify-content-between align-items-center" style="gap:8px;">
                <div class="text-truncate" style="max-width:140px;">
                    <span class="fw-bold" style="color:${color};" title="${esc(dept)}">${deptText(dept)}</span>
                    <span class="text-muted">(${list.length})</span>
                </div>
                <div class="d-flex align-items-center" style="padding-left:6px;">
                    ${thumbs}${more}
                </div>
            </div>
        `;
    }).join('');
}

function getProfileImg(uid) {
    return window.getProfileImgHtml(uid, 45, 'profile-thumb');
}

function loadInitialData() {
    // v4.11: the local day. valueAsDate takes the UTC day, which is still yesterday before 07:00 here
    document.getElementById('filterDate').value = isoDay(new Date());

    // Default fairness range to current month
    const now = new Date();
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    const fs = document.getElementById('fairnessStart');
    const fe = document.getElementById('fairnessEnd');
    if (fs) fs.valueAsDate = firstDay;
    if (fe) fe.valueAsDate = now;

    loadData();
    loadUsersList();
    loadPendingUsers();
    // v4.02: count pending leave at start too, so the รออนุมัติ card and the
    // group badges show the full number before the เวร & ลา tab is opened.
    loadLeaveRequests();
}

window.updLeave = async (id, st) => {
    try {
        await updateDoc(doc(db, "leave_requests", id), { status: st });

        if (st === 'Approved') {
            const leaveDoc = await getDoc(doc(db, "leave_requests", id));
            if (!leaveDoc.exists()) return;
            await writeLeaveSchedules(leaveDoc.data());
        }

        Toast.fire({ icon: 'success', title: 'เรียบร้อย' });
        loadLeaveRequests();
    } catch (err) {
        Swal.fire('Error', err.message, 'error');
    }
};

// Put an approved leave on the roster: one schedules/{uid}_{date} doc per day.
// Shared by the approve button and the auto approval of past leave.
async function writeLeaveSchedules(v) {
    const uid = v.userId;
    const nm = v.name;
    const s = v.startDate;
    const e = v.endDate;
    const tp = v.type || v.leaveType || '';
    const rs = v.reason || '';
    const ln = v.attachLink || '';

    let c = new Date(s), end = new Date(e);
    const lt = tp.toLowerCase();
    let emoji = '🛑';
    if (lt.includes('ป่วย')) emoji = '🤒';
    else if (lt.includes('พักผ่อน') || lt.includes('พักร้อน')) emoji = '🌴';
    else if (lt.includes('กิจ')) emoji = '📋';
    else if (lt.includes('คลอด')) emoji = '👶';
    else if (lt.includes('บวช')) emoji = '🙏';
    else if (lt.includes('เวร') || lt.includes('ปฏิบัติงาน') || lt.includes('schedule')) emoji = '🕒';

    const cleanType = tp.replace(/🤒|🌴|📋|👶|🙏|🕒|🛑|🚫|🏖️|💼|⏰|☀️|🕛|🕙|⚙️/g, '').trim();
    const finalShiftDetail = `${emoji} ${cleanType}`;

    while (c <= end) {
        let ds = c.toLocaleDateString('sv');
        const keptStamp = await externStampToKeep(uid, ds);   // v4.06: Extern hand-in marks survive
        await setDoc(doc(db, "schedules", `${uid}_${ds}`), {
            ...keptStamp,
            userId: uid, name: nm, date: ds, shiftDetail: finalShiftDetail,
            reason: rs || cleanType, attachLink: ln || '', startDate: s, endDate: e
        });
        c.setDate(c.getDate() + 1);
    }
}

// v4.03: leave that is already over, and the person really did not come in on any of
// those days (no clock in or out at all), counts as approved without waiting for the
// admin. If there is even one attendance record in the range the request stays
// Pending, because then somebody has to look at it. Work schedule notices are left
// alone. Runs inside loadLeaveRequests and changes the docs list in place.
const autoLeaveChecked = new Set();
const autoLeaveApproved = new Set();
let autoLeaveRunning = null;

function isScheduleLeaveType(t) {
    const lt = String(t || '').toLowerCase();
    return lt.includes('เวร') || lt.includes('ปฏิบัติงาน') || lt.includes('schedule');
}

async function autoApprovePastLeave(docs) {
    if (autoLeaveRunning) return autoLeaveRunning;
    autoLeaveRunning = (async () => {
        const todayStr = new Date().toLocaleDateString('sv');
        const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
        const due = docs.filter(v =>
            v.status === 'Pending' &&
            !autoLeaveChecked.has(v.id) &&
            v.userId && isDay(v.startDate) && isDay(v.endDate) &&
            v.startDate <= v.endDate && v.endDate < todayStr &&
            !isScheduleLeaveType(v.type || v.leaveType));
        const approved = [];
        for (const v of due) {
            autoLeaveChecked.add(v.id);
            try {
                const from = new Date(`${v.startDate}T00:00:00`);
                const to = new Date(`${v.endDate}T23:59:59.999`);
                const att = await getDocs(query(
                    collection(db, "attendance"),
                    where("userId", "==", v.userId),
                    where("timestamp", ">=", from),
                    where("timestamp", "<=", to),
                    orderBy("timestamp")
                ));
                if (!att.empty) continue; // they came in: leave it for the admin

                // Re-read first, so a request that was just edited, approved or
                // rejected in another tab is not overwritten.
                const ref = doc(db, "leave_requests", v.id);
                const fresh = await getDoc(ref);
                if (!fresh.exists()) continue;
                const cur = fresh.data();
                if (cur.status !== 'Pending' || cur.startDate !== v.startDate || cur.endDate !== v.endDate) continue;

                await updateDoc(ref, {
                    status: 'Approved',
                    autoApproved: true,
                    autoApprovedAt: new Date(),
                    autoApprovedReason: 'no-attendance'
                });
                await writeLeaveSchedules(cur);
                v.status = 'Approved';
                v.autoApproved = true;
                autoLeaveApproved.add(v.id);
                approved.push(v);
            } catch (err) {
                console.warn('auto approve leave skipped', v.id, err);
            }
        }
        if (approved.length && typeof Toast !== 'undefined') {
            Toast.fire({ icon: 'info', title: `อนุมัติอัตโนมัติ ${approved.length} รายการ (วันลาผ่านไปแล้ว ไม่มีบันทึกเข้างาน)` });
        }
        return approved;
    })();
    try { return await autoLeaveRunning; } finally { autoLeaveRunning = null; }
}

window.loadPendingUsers = async () => {
    try {
        const pendingTable = document.getElementById('pendingUsersModalBody');
        if (!pendingTable) return;

        pendingTable.innerHTML = `
            <tr><td colspan="3" class="text-center py-5">
                <div class="spinner-border text-danger"></div>
                <div class="mt-2 text-muted">กำลังโหลด...</div>
            </td></tr>`;

        const s = await getDocs(query(collection(db, "users"), where("status", "==", "Pending")));
        let h = "";

        // Calculate New Members Stats (Month/Year) - based on 'createdAt' or 'joinedAt' if available
        // We might need to look at ALL users for this, not just pending.
        // We'll trust loadUsersList to handle the global stats if possible, 
        // OR we do a separate lightweight query here for "recently joined".
        // For now, let's just stick to Pending count for the main badge, 
        // and if we want "New Members This Month", we should probably calculate it in loadUsersList
        // where we have all users.

        // However, we need to populate the card content.
        // Let's assume this function ONLY updates the Modal content and valid Pending count.
        // I will add the stats calculation to 'loadUsersList' instead, as it iterates all users.

        s.forEach(d => {
            const v = d.data();
            const deptColor = getDeptCategoryColor(v.department || v.dept);
            h += `
            <tr>
                <td class="ps-3">
                    <div class="user-cell">
                        ${window.getProfileImgHtml(d.id, 45, 'profile-thumb')}
                        <div>
                            <h6 class="mb-0 fw-bold">${esc(v.name)}</h6>
                            <small class="text-muted">${esc(v.empId || 'No ID')}</small>
                        </div>
                    </div>
                </td>
                <td><span class="badge" style="background:${deptColor} !important; color:white !important; border:none; font-weight:600; min-width:80px; text-align:center;">${esc(v.department || v.dept || 'N/A')}</span></td>
                <td class="text-end pe-3">
                    <button onclick="approveUser('${d.id}')" class="btn btn-sm btn-success shadow-sm me-1"><i class="bi bi-check-lg"></i> รับเข้า</button>
                    <button onclick="rejectUser('${d.id}')" class="btn btn-sm btn-outline-danger shadow-sm"><i class="bi bi-x-lg"></i></button>
                </td>
            </tr>`;
        });

        // Update main pending count
        const sn = document.getElementById('statNewUsers');
        if (sn) sn.innerText = s.size;
        window.pendingCounts.newUsers = s.size;
        window.renderPendingTotal();

        // Calculate New Members (Approved) Stats based on createdAt or startDate
        let nm = 0, ny = 0;
        const now = new Date();
        const thisMonth = now.getMonth();
        const thisYear = now.getFullYear();

        if (window.allUserData) {
            Object.values(window.allUserData).forEach(u => {
                let joinedDate = null;
                // Prefer createdAt, fallback to startDate
                if (u.createdAt) {
                    if (u.createdAt.seconds) joinedDate = new Date(u.createdAt.seconds * 1000);
                    else joinedDate = new Date(u.createdAt);
                } else if (u.startDate) {
                    joinedDate = new Date(u.startDate);
                }

                if (joinedDate && !isNaN(joinedDate.getTime())) {
                    if (joinedDate.getFullYear() === thisYear) {
                        ny++;
                        if (joinedDate.getMonth() === thisMonth) nm++;
                    }
                }
            });
        }

        const elNm = document.getElementById('statNewMonth'); if (elNm) elNm.innerText = nm;
        const elNy = document.getElementById('statNewYear'); if (elNy) elNy.innerText = ny;

        pendingTable.innerHTML = h || `
            <tr>
                <td colspan="3" class="text-center py-5 text-muted">
                    <i class="bi bi-emoji-smile fs-1 d-block mb-2"></i>
                    ไม่มีผู้สมัครใหม่ที่รอการอนุมัติ
                </td>
            </tr>`;

        // Update stats and show notification if there are new users
        const newUserCount = s.size;
        document.getElementById('statNewUsers').innerText = newUserCount;
        window.pendingCounts.newUsers = newUserCount;
        window.renderPendingTotal();

        // Show notification badge on the tab
        const newMemberBadge = document.getElementById('newMemberBadge');
        if (newMemberBadge) {
            if (newUserCount > 0) {
                newMemberBadge.classList.remove('d-none');
                newMemberBadge.textContent = newUserCount;

                // Show popup notification if this is the first load
                if (!window.hasShownNewMemberNotification) {
                    window.hasShownNewMemberNotification = true;
                    setTimeout(() => {
                        Swal.fire({
                            title: 'มีสมาชิกใหม่รอการอนุมัติ',
                            text: `มีผู้ใช้ใหม่ ${newUserCount} คนรอการอนุมัติ`,
                            icon: 'info',
                            confirmButtonText: 'ไปที่หน้าอนุมัติ',
                            showCancelButton: true,
                            cancelButtonText: 'ปิด',
                        }).then((result) => {
                            if (result.isConfirmed) {
                                openPendingModal();
                            }
                        });
                    }, 1000);
                }
            } else {
                newMemberBadge.classList.add('d-none');
            }
        }

    } catch (error) {
        console.error('Error loading pending users:', error);
        const pt = document.getElementById('pendingUsersModalBody');
        if (pt) pt.innerHTML = `
            <tr><td colspan="3" class="text-center py-5 text-danger">
                <i class="bi bi-exclamation-triangle"></i> เกิดข้อผิดพลาดในการโหลดข้อมูล
            </td></tr>`;
    }
};

// --- RENDER CHART (Horizontal Bar + Sorted + Professional Analytics) ---
window.renderCharts = async () => {
    const m = document.getElementById('chartMonth').value; if (!m) return;
    const start = new Date(m + "-01"); start.setHours(0, 0, 0, 0); const end = new Date(m + "-01"); end.setMonth(end.getMonth() + 1); end.setDate(0); end.setHours(23, 59, 59, 999);

    // 1. Get All Users (Active Only)
    const userSnap = await getDocs(query(collection(db, "users"), where("status", "==", "Approved")));
    let uH = {};
    userSnap.forEach(doc => {
        const u = doc.data();
        uH[u.name] = { logs: [], pictureUrl: u.pictureUrl, dept: u.dept || '' };
    });

    // 2. Get Attendance
    const snap = await getDocs(query(collection(db, "attendance"), where("timestamp", ">=", start), where("timestamp", "<=", end)));
    snap.forEach(d => { const v = d.data(); if (uH[v.name]) uH[v.name].logs.push({ t: v.type, time: v.timestamp.seconds }); });

    // 3. Calc Hours (Filter 0 hours)
    let chartData = [];
    Object.keys(uH).forEach(n => {
        const l = uH[n].logs.sort((a, b) => a.time - b.time);
        let ms = 0, last = null;
        l.forEach(x => {
            if (x.t === 'เข้างาน') last = x.time;
            else if (x.t === 'ออกงาน' && last) { ms += (x.time - last); last = null; }
        });
        const hours = parseFloat((ms / 3600).toFixed(2));
        if (hours > 0) {
            chartData.push({ name: n, hours: hours, pictureUrl: uH[n].pictureUrl, dept: uH[n].dept });
        }
    });

    // 4. Sort (Highest hours first)
    chartData.sort((a, b) => b.hours - a.hours);

    const labels = chartData.map(d => d.name);
    const data = chartData.map(d => d.hours);

    if (barChart) barChart.destroy();
    const ctx = document.getElementById('workHoursChart').getContext('2d');

    // Custom plugin to draw labels and images
    const barLabelsPlugin = {
        id: 'barLabels',
        afterDatasetsDraw(chart) {
            const { ctx, data } = chart;
            ctx.save();
            const dataset = data.datasets[0];
            const meta = chart.getDatasetMeta(0);

            meta.data.forEach((bar, i) => {
                const val = dataset.data[i];
                const xPos = bar.x + 5;
                const yPos = bar.y;

                // Text: Hours
                ctx.font = 'bold 12px Sarabun';
                ctx.fillStyle = '#495057';
                ctx.textBaseline = 'middle';
                const text = val.toFixed(2);
                ctx.fillText(text, xPos, yPos);
                const textWidth = ctx.measureText(text).width;

                // Image: Profile
                const picUrl = chartData[i].pictureUrl;
                if (picUrl) {
                    if (!window.chartImageCache) window.chartImageCache = {};
                    if (!window.chartImageCache[picUrl]) {
                        const img = new Image();
                        img.crossOrigin = "anonymous";
                        img.src = picUrl;
                        img.onload = () => chart.draw();
                        img.onerror = () => {
                            console.error("Failed to load image:", picUrl);
                            img.src = 'https://via.placeholder.com/26';
                        };
                        window.chartImageCache[picUrl] = img;
                    }

                    const img = window.chartImageCache[picUrl];
                    if (img.complete && img.naturalWidth > 0) {
                        const size = 26;
                        const imgX = xPos + textWidth + 8;
                        const imgY = yPos - (size / 2);

                        ctx.save();
                        ctx.beginPath();
                        ctx.arc(imgX + size / 2, yPos, size / 2, 0, Math.PI * 2);
                        ctx.closePath();
                        ctx.clip();
                        ctx.drawImage(img, imgX, imgY, size, size);
                        ctx.restore();

                        // Optional border for image
                        ctx.strokeStyle = '#dee2e6';
                        ctx.lineWidth = 1;
                        ctx.beginPath();
                        ctx.arc(imgX + size / 2, yPos, size / 2, 0, Math.PI * 2);
                        ctx.stroke();
                    }
                }
            });
            ctx.restore();
        }
    };

    barChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: 'ชั่วโมงทำงานรวม',
                data: data,
                backgroundColor: (c) => {
                    const d = chartData[c.dataIndex]?.dept;
                    return getDeptCategoryColor(d) + 'CC'; // CC = 80% opacity
                },
                borderRadius: 6,
                barPercentage: 0.5,
                categoryPercentage: 0.8
            }]
        },
        plugins: [barLabelsPlugin],
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { right: 80 } },
            scales: {
                x: {
                    beginAtZero: true,
                    grid: { color: '#f0f0f0' },
                    title: { display: true, text: 'ชั่วโมงสะสม', font: { size: 10 } }
                },
                y: {
                    grid: { display: false },
                    ticks: { font: { family: 'Sarabun', size: 11 } }
                }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: 'rgba(0,0,0,0.8)',
                    callbacks: { label: (c) => ` ${c.raw} ชั่วโมง` }
                }
            }
        }
    });
};

window.renderMainUserList = async () => {
    const s = await getDocs(query(collection(db, "users"), where("status", "in", ["Approved", "Inactive"])));

    // Maintain consistent indexing: prefer lineUserId, fallback to doc.id
    window.allUserData = {};
    s.forEach(d => {
        const u = d.data();
        const uid = u.lineUserId || d.id;
        u._docId = d.id; // Store actual Firestore document ID for edit/delete
        window.allUserData[uid] = u;
    });

    const tabsEl = document.getElementById('mainUsersTabs');
    const contentEl = document.getElementById('mainUsersContent');
    if (!tabsEl || !contentEl) return;

    const allUsers = Object.entries(window.allUserData || {}).map(([id, u]) => ({ id, ...u }));
    const activeUsers = allUsers.filter(u => u.status === 'Approved');
    const inactiveUsers = allUsers.filter(u => u.status === 'Inactive');

    const byDept = {};
    activeUsers.forEach(u => {
        const dept = u.dept || 'Unknown';
        if (!byDept[dept]) byDept[dept] = [];
        byDept[dept].push(u);
    });

    const deptEntries = Object.entries(byDept).sort((a, b) => b[1].length - a[1].length);

    // v4.06: Pharmacist Extern hands in shifts ahead of time - one read of the roster covers
    // the next 7 days and this month's late hand-ins. Other departments are not asked to.
    const todayStr = new Date().toLocaleDateString('sv');
    const monthStr = todayStr.slice(0, 7);
    const externScheds = {};
    let externLoaded = false;
    if (activeUsers.some(u => isExternDept(u.dept))) {
        try {
            const last = addDays(todayStr, 6);
            const monthEnd = monthStr + '-31';
            const snap = await getDocs(query(collection(db, "schedules"),
                where("date", ">=", monthStr + '-01'), where("date", "<=", last > monthEnd ? last : monthEnd)));
            snap.forEach(d => { const v = d.data(); (externScheds[v.userId] ||= []).push(v); });
            externLoaded = true;
        } catch (err) { console.error('Extern shift status failed:', err); }
    }
    // leave still waiting for an answer: that day reads "รออนุมัติลา" (yellow), not missing.
    // If this read fails those days simply read "not handed in".
    const externPending = {};
    if (externLoaded) {
        try {
            const snap = await getDocs(query(collection(db, "leave_requests"), where("status", "==", "Pending")));
            snap.forEach(d => { const v = d.data(); (externPending[v.userId] ||= []).push(v); });
        } catch (err) { console.error('Pending leave lookup failed:', err); }
    }
    const ahead7Cell = (u) => {
        if (!isExternDept(u.dept)) return '<td class="xs-na">ไม่บังคับ</td>';
        if (u.status !== 'Approved' || !externLoaded) return '<td class="xs-na">—</td>';
        const mine = externScheds[u.id] || [];
        const days = next7(todayStr, Object.fromEntries(mine.map(v => [v.date, v])), pendingLeaveRanges(externPending[u.id]));
        const missing = missingCount(days);
        const waiting = days.filter(d => d.state === 'pending').length;
        const late = lateCount(mine, monthStr);
        const edits = editCount(mine, monthStr);   // changed after the deadline: shown, never counted as late
        const dots = days.map(d => `<span class="xs-dot xs-dot-${d.state === 'ok' ? (d.late ? 'late' : 'ok') : d.state === 'miss' ? 'miss' : d.state === 'pending' ? 'pend' : 'off'}" title="${esc(dayAria(d))}">${d.unsure ? '🤔' : d.dow}</span>`).join('');
        const summary = `7 วันข้างหน้า: ${days.map(dayAria).join(', ')}. ${missing ? `ยังขาด ${missing} วัน` : waiting ? 'ไม่มีวันขาด' : 'ส่งครบ'}${waiting ? `, รออนุมัติลา ${waiting} วัน` : ''}${late ? `, ส่งช้าเดือนนี้ ${late} ครั้ง` : ''}${edits ? `, แก้เวรหลังกำหนดเดือนนี้ ${edits} ครั้ง` : ''}`;
        return `<td><div class="xs-dots" role="img" aria-label="${esc(summary)}">${dots}${missing
            ? `<span class="xs-pill xs-pill-miss" title="ยังขาด ${missing} วัน">${icon('plus', 13)} ${missing}</span>`
            : waiting ? '' : `<span class="xs-pill xs-pill-ok" title="ส่งครบ 7 วัน">${icon('check', 13)}</span>`}${waiting
            ? `<span class="xs-pill xs-pill-pend" title="รออนุมัติลา ${waiting} วัน (ไม่นับว่าขาด)">${icon('hourglass', 13)} ${waiting}</span>` : ''}${late
            ? `<span class="xs-pill xs-pill-late" title="ส่งช้าเดือนนี้ ${late} ครั้ง">${icon('clock', 13)} ${late}</span>` : ''}${edits
            ? `<span class="xs-pill xs-pill-edit" title="แก้เวรหลังกำหนด เดือนนี้ ${edits} ครั้ง (ไม่นับเป็นส่งช้า)">${icon('pencil', 13)} แก้เวร ${edits}</span>` : ''}</div></td>`;
    };
    const ahead7Legend = (list) => (list || []).some(u => isExternDept(u.dept))
        ? `<div class="xs-legend">${icon('plus', 14)} = วันที่ยังไม่ส่งเวร · ${icon('hourglass', 14)} = รออนุมัติลา (ไม่นับว่าขาด) · ${icon('clock', 14)} = ส่งช้า (ครั้ง) ในเดือนนี้ · ${icon('pencil', 14)} แก้เวร = แก้หลังกำหนด (ไม่นับส่งช้า) · เวรสัปดาห์ถัดไปส่งภายใน ศ. 20:00</div>` : '';

    const makeUserRows = (list) => {
        // department first so colleagues sit together, then the shared name rule
        const sorted = (list || []).slice().sort((a, b) => {
            const byDept = sortKey(a.dept).localeCompare(sortKey(b.dept), 'th');
            if (byDept) return byDept;
            return compareUserNames(a.name, b.name);
        });
        return sorted.map(u => {
            const img = (u.pictureUrl || 'https://via.placeholder.com/45');
            const dept = u.dept || '';
            let op = u.status === 'Inactive' ? 'opacity-50' : '';
            let rowStyle = '';

            // Day counter for users with endDate
            let dayCounterHtml = '';
            if (u.endDate) {
                const end = new Date(u.endDate + 'T23:59:59');
                const now = new Date();
                const diffMs = end - now;
                const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

                if (daysLeft <= 0) {
                    dayCounterHtml = `<span class="badge bg-danger ms-2" style="font-size:0.7rem;">หมดเวลาแล้ว</span>`;
                    rowStyle = 'background-color: #fff3e0 !important;';
                } else if (daysLeft <= 7) {
                    dayCounterHtml = `<span class="badge bg-warning text-dark ms-2" style="font-size:0.7rem;">เหลือ ${daysLeft} วัน</span>`;
                    rowStyle = 'background-color: #fff8e1 !important;';
                } else if (daysLeft <= 30) {
                    dayCounterHtml = `<span class="badge bg-info text-dark ms-2" style="font-size:0.7rem;">เหลือ ${daysLeft} วัน</span>`;
                } else {
                    dayCounterHtml = `<span class="badge bg-success ms-2" style="font-size:0.7rem;">เหลือ ${daysLeft} วัน</span>`;
                }
            }

            return `<tr class="${op}" style="${rowStyle}">
                <td class="ps-3"><div class="user-cell" title="${esc(u.name)}${u.displayName ? ' (' + esc(u.displayName) + ')' : ''}">${window.getProfileImgHtml(u.id, 45, 'profile-thumb')}<div><h6 class="mb-0">${esc(u.name || '')}${dayCounterHtml}</h6>${u.displayName && u.displayName !== u.name ? `<small class="text-muted d-block" style="font-size:0.7rem;">(${esc(u.displayName)})</small>` : ''}${u.endDate ? `<small class="text-muted">สิ้นสุด: ${u.endDate}</small>` : ''}</div></div></td>
                <td><span class="badge" style="background-color:${getDeptCategoryColor(dept)} !important; color:white !important; border:none !important; font-weight:600; min-width:90px; text-align:center; padding: 0.5em 0.8em;" title="แผนก: ${esc(dept)}">${deptText(dept)}</span></td>
                ${ahead7Cell(u)}
                <td class="text-end pe-3">
                    <button onclick="viewUserStats('${u.id}')" class="btn btn-sm btn-light border me-1" title="สถิติ"><i class="bi bi-bar-chart"></i></button>
                    <button onclick="openEditUser('${u.id}')" class="btn btn-sm btn-light border me-1"><i class="bi bi-pencil"></i></button>
                    <button onclick="delUser('${u._docId || u.id}')" class="btn btn-sm btn-light border text-danger"><i class="bi bi-trash"></i></button>
                </td>
            </tr>`;
        }).join('');
    };

    const tabIdAll = 'deptTabAll';
    const tabIdArchive = 'deptTabArchive';

    // Build Tabs
    let tabsHtml = `<li class="nav-item"><button class="nav-link active" data-bs-toggle="tab" data-bs-target="#${tabIdAll}" type="button">Active <span class="badge bg-primary ms-1">${activeUsers.length}</span></button></li>`;
    tabsHtml += deptEntries.map(([dept, list], idx) => {
        const safe = `deptTab_${idx}`;
        const color = getDeptCategoryColor(dept);
        return `<li class="nav-item"><button class="nav-link" data-bs-toggle="tab" data-bs-target="#${safe}" type="button"><span class="badge me-1" style="background:${color}">${list.length}</span><span class="fw-bold" style="color:${color};" title="${esc(dept)}">${deptText(dept)}</span></button></li>`;
    }).join('');

    if (inactiveUsers.length > 0) {
        tabsHtml += `<li class="nav-item"><button class="nav-link" data-bs-toggle="tab" data-bs-target="#${tabIdArchive}" type="button"><i class="bi bi-archive me-1"></i> Archive <span class="badge bg-dark ms-1">${inactiveUsers.length}</span></button></li>`;
    }
    tabsEl.innerHTML = tabsHtml;

    // Build Content
    let contentHtml = `<div class="tab-pane fade show active" id="${tabIdAll}">
            <div class="table-responsive">
                <table class="table table-hover align-middle mb-0">
                    <thead class="table-light"><tr><th class="ps-3">ชื่อ (Active Only)</th><th>แผนก</th><th>7 วันข้างหน้า</th><th class="text-end pe-3">จัดการ</th></tr></thead>
                    <tbody>${makeUserRows(activeUsers) || ''}</tbody>
                </table>
            </div>${ahead7Legend(activeUsers)}
        </div>`;

    contentHtml += deptEntries.map(([dept, list], idx) => {
        const safe = `deptTab_${idx}`;
        return `<div class="tab-pane fade" id="${safe}">
            <div class="table-responsive">
                <table class="table table-hover align-middle mb-0">
                    <thead class="table-light"><tr><th class="ps-3">ชื่อ</th><th>แผนก</th><th>7 วันข้างหน้า</th><th class="text-end pe-3">จัดการ</th></tr></thead>
                    <tbody>${makeUserRows(list) || ''}</tbody>
                </table>
            </div>${ahead7Legend(list)}
        </div>`;
    }).join('');

    if (inactiveUsers.length > 0) {
        contentHtml += `<div class="tab-pane fade" id="${tabIdArchive}">
            <div class="table-responsive">
                <table class="table table-hover align-middle mb-0">
                    <thead class="table-light"><tr><th class="ps-3">ชื่อ (Inactive)</th><th>แผนก</th><th>7 วันข้างหน้า</th><th class="text-end pe-3">จัดการ</th></tr></thead>
                    <tbody>${makeUserRows(inactiveUsers) || ''}</tbody>
                </table>
            </div>
        </div>`;
    }
    contentEl.innerHTML = contentHtml;
};

// v4.10: the staff list for DD (the label app). Plain text on the clipboard, one person a
// line: name, then a tab and the department. dd-roster.js decides who is in it and picks the
// two fields by name - nothing else of a staff record is read here. It reads the list the
// staff tab already loaded: no database read and no write. The box shows exactly what was
// copied, and is the way to copy by hand when the browser refuses the clipboard.
window.copyDdRoster = async () => {
    const users = Object.values(window.allUserData || {});
    const today = new Date().toLocaleDateString('sv');
    const text = ddRosterText(users, today);
    const count = ddRosterPeople(users, today).length;
    if (!count) {
        Swal.fire({ icon: 'info', title: 'ไม่มีรายชื่อให้คัดลอก', text: 'ยังไม่มีพนักงานแผนกยาที่อนุมัติแล้วและยังทำงานอยู่ (ไม่นับ Extern และ Intern)' });
        return;
    }
    let copied = false;
    try {
        if (navigator.clipboard) { await navigator.clipboard.writeText(text); copied = true; }
    } catch (err) { console.error('DD list copy failed:', err.name); }
    Swal.fire({
        icon: copied ? 'success' : 'warning',
        title: copied ? `คัดลอกแล้ว ${count} คน` : 'คัดลอกอัตโนมัติไม่ได้',
        html: `<p class="dd-copy-note">${copied ? 'นำไปวางในแอป DD ได้เลย ข้อความที่คัดลอกมีเท่านี้:' : 'เลือกข้อความในกล่องแล้วคัดลอกเอง:'}</p>
            <textarea id="ddCopyOut" class="form-control dd-copy-out" readonly aria-label="รายชื่อที่คัดลอกให้ DD"></textarea>
            <p class="dd-copy-note mt-2 mb-0">มีเฉพาะชื่อและแผนก ไม่รวม Extern และ Intern ไม่มีเบอร์ รหัสพนักงาน รูป เวลาเข้างาน หรือตารางเวร</p>`,
        confirmButtonText: 'ปิด',
        didOpen: () => {
            const box = document.getElementById('ddCopyOut');
            box.value = text;
            if (!copied) { box.focus(); box.select(); }
        }
    });
};

window.loadAllUsers = async () => {
    await cacheUserProfiles();
    await renderMainUserList();
    loadUsersList();
    loadPendingUsers();
};


window.approveUser = async (id) => {
    const result = await Swal.fire({
        title: 'อนุมัติสมาชิกใหม่?',
        text: 'ต้องการรับเข้าสมาชิกคนนี้หรือไม่?',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'รับเข้า',
        cancelButtonText: 'ยกเลิก',
        confirmButtonColor: '#198754'
    });
    if (result.isConfirmed) {
        try {
            await setDoc(doc(db, "users", id), { status: "Approved" }, { merge: true });
            Toast.fire({ icon: 'success', title: 'อนุมัติสมาชิกเรียบร้อย' });
            loadAllUsers();
        } catch (err) {
            Swal.fire('Error', err.message, 'error');
        }
    }
};

window.rejectUser = async (id) => {
    const result = await Swal.fire({
        title: 'ปฏิเสธสมาชิก?',
        text: 'ต้องการปฏิเสธสมาชิกคนนี้หรือไม่? ข้อมูลจะถูกลบ',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'ปฏิเสธ',
        cancelButtonText: 'ยกเลิก',
        confirmButtonColor: '#dc3545'
    });
    if (result.isConfirmed) {
        try {
            await deleteDoc(doc(db, "users", id));
            Toast.fire({ icon: 'success', title: 'ปฏิเสธสมาชิกเรียบร้อย' });
            loadAllUsers();
        } catch (err) {
            Swal.fire('Error', err.message, 'error');
        }
    }
};
window.delUser = async (id) => { if ((await Swal.fire({ title: 'ลบพนักงาน?', icon: 'warning', showCancelButton: true })).isConfirmed) { await deleteDoc(doc(db, "users", id)); loadAllUsers(); Toast.fire('ลบสำเร็จ', '', 'success') } };
window.editUserRoleDirectly = async (uid) => {
    const u = window.allUserData ? (window.allUserData[uid] || Object.values(window.allUserData).find(usr => usr.lineUserId === uid || usr._docId === uid || usr.id === uid)) : null;
    if (!u) {
        return Swal.fire({
            title: 'ไม่พบข้อมูลพนักงาน',
            text: `ไม่พบรายชื่อสำหรับ ID: ${uid} ในฐานข้อมูล`,
            icon: 'error'
        });
    }

    const { value: newRole } = await Swal.fire({
        title: `แก้ไขตำแหน่งของ ${esc(u.name)}`,
        input: 'text',
        inputLabel: 'ระบุตำแหน่ง/แผนกใหม่ (เช่น Pharmacy, Intern เภสัช, General, IT)',
        inputValue: u.dept || '',
        showCancelButton: true,
        confirmButtonText: 'บันทึก',
        cancelButtonText: 'ยกเลิก',
        inputValidator: (value) => {
            if (!value || !value.trim()) {
                return 'กรุณาระบุชื่อตำแหน่ง!';
            }
        }
    });

    if (newRole) {
        try {
            const docId = u._docId || uid;
            await updateDoc(doc(db, "users", docId), { dept: newRole.trim() });
            Toast.fire({ icon: 'success', title: 'แก้ไขตำแหน่งสำเร็จ' });
            
            await cacheUserProfiles();
            renderNurseRoster();
            
            if (typeof loadUsersList === 'function') {
                loadUsersList();
            }
        } catch (e) {
            Swal.fire('Error', e.message, 'error');
        }
    }
};
// v4.07: edit-staff modal, display helpers only. The fields keep their ids and
// saveEditUser() below still reads the same inputs, so what is saved is unchanged.
const EDIT_DEPT_CHIPS = [
    ['Pharmacist Extern', (d) => isExternDept(d)],
    ['Pharmacy', (d) => /pharmacy/i.test(d)],
    ['General', (d) => /general|ทั่วไป/i.test(d)],
    ['CAFE', (d) => /cafe|คาเฟ่/i.test(d)]
];
// which chip a stored department belongs to ('' = none of them, the "อื่น ๆ" chip)
const editDeptChipOf = (dept) => {
    const d = String(dept || '').trim();
    if (!d || /intern/i.test(d)) return '';
    return (EDIT_DEPT_CHIPS.find(([, is]) => is(d)) || [''])[0];
};
let editDeptTyping = false;   // "อื่น ๆ" was pressed: keep the text box open while typing
window.syncEditDept = () => {
    const input = document.getElementById('editUserDept');
    const chip = editDeptTyping ? '' : editDeptChipOf(input.value);
    document.querySelectorAll('#editDeptChips .es-chip').forEach(b => {
        const on = b.dataset.dept === chip;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
    });
    document.getElementById('editDeptOther').classList.toggle('d-none', chip !== '');
    // an older record can hold the name in another spelling, such as with an emoji in front:
    // it is shown under its chip and saved as it is unless the admin picks a chip
    const saved = document.getElementById('editDeptSaved');
    const differs = chip !== '' && input.value !== chip;
    saved.classList.toggle('d-none', !differs);
    saved.textContent = differs ? `ค่าที่บันทึกอยู่: ${input.value} (กดชิปเพื่อเปลี่ยน)` : '';
};
window.pickEditDept = (value) => {
    const input = document.getElementById('editUserDept');
    if (value === null) {            // "อื่น ๆ": type a department by hand
        editDeptTyping = true;       // the current name stays until something is typed over it
        syncEditDept();
        input.focus();
        input.select();
        return;
    }
    editDeptTyping = false;
    input.value = value;             // Extern chip stores "Pharmacist Extern", as before
    syncEditDept();
};
window.syncEditUserStatus = () => {
    const on = document.getElementById('editUserStatusToggle').checked;
    const txt = document.getElementById('editUserStatusText');
    txt.innerText = on ? 'ใช้งานอยู่' : 'ปิดใช้งาน';
    txt.className = on ? 'es-state on' : 'es-state off';
};
window.syncEditUserName = () => {
    const name = document.getElementById('editUserName').value.trim();
    const show = document.getElementById('editUserNameShow');
    show.textContent = name || 'ยังไม่ได้ใส่ชื่อ';
    show.classList.toggle('es-empty', !name);
};
window.toggleEditUserMore = (open) => {
    const box = document.getElementById('editUserMore');
    const btn = document.getElementById('editUserMoreBtn');
    const show = typeof open === 'boolean' ? open : box.classList.contains('d-none');
    box.classList.toggle('d-none', !show);
    btn.setAttribute('aria-expanded', String(show));
    if (show && typeof open !== 'boolean') document.getElementById('editUserName').focus();
};
const TH_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const thaiShortDate = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? `${Number(m[3])} ${TH_MONTHS_SHORT[Number(m[2]) - 1]} ${Number(m[1]) + 543}` : '';
};
window.syncEditUserDates = () => {
    [['editStartDate', 'editStartDateShow'], ['editEndDate', 'editEndDateShow']].forEach(([id, showId]) => {
        const text = thaiShortDate(document.getElementById(id).value);
        const show = document.getElementById(showId);
        show.textContent = text || 'ยังไม่กำหนด';
        show.classList.toggle('es-empty', !text);
    });
};
window.openEditDatePicker = (el) => { try { el.showPicker(); } catch (e) { /* the browser opens its own */ } };

const taskEditor = document.getElementById('taskEditor');
const dayNames = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];
function appendTask(id, task) {
    const row = document.createElement('fieldset');
    row.className = 'task-edit';
    row.dataset.key = id;
    row.innerHTML = `
        <label class="form-check form-switch d-flex align-items-center gap-2 ps-0 mb-2">
            <input type="checkbox" class="form-check-input active-task float-none m-0" ${task.active ? 'checked' : ''}><span>เปิดใช้งาน</span>
        </label>
        <input class="form-control task-title" maxlength="80" placeholder="ชื่องาน" aria-label="ชื่องาน" value="${esc(task.title)}">
        <input class="form-control mt-2 task-detail" maxlength="200" placeholder="รายละเอียด (ไม่บังคับ)" aria-label="รายละเอียด" value="${esc(task.detail)}">
        <div class="task-days">${dayNames.map((name,i) => `<label><input type="checkbox" value="${i}" ${task.days.includes(i) ? 'checked' : ''}><span>${name}</span></label>`).join('')}</div>
        ${!id ? '<button type="button" class="btn btn-sm text-danger">ลบร่าง</button>' : ''}`;
    if (!id) row.querySelector('button').onclick = () => row.remove();
    taskEditor.append(row);
    if (!id) row.querySelector('.task-title').focus();
}
document.getElementById('newTask').onclick = () => appendTask('', { active:true, days:[] });

let originalTasks;
function editedTasks() {
    const tasks = {};
    for (const row of taskEditor.children) {
        const title = row.querySelector('.task-title').value.trim();
        const detail = row.querySelector('.task-detail').value.trim();
        const active = row.querySelector('.active-task').checked;
        const days = [...row.querySelectorAll('.task-days input:checked')].map(el => Number(el.value));
        if (!title || !days.length) throw Error('กรอกชื่องานและเลือกอย่างน้อยหนึ่งวันต่อรายการ');
        const id = row.dataset.key || crypto.randomUUID();
        const old = originalTasks[id];
        const start = old && (old.active || !active) ? old.start : thaiDay();
        // Leave unrelated assignments alone if another admin edited them.
        if (old && title === old.title && detail === old.detail && active === old.active
            && days.join() === old.days.join()) continue;
        if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('รหัสงานไม่ถูกต้อง');
        tasks['personalTasks.' + id] = { title, detail, days, active, start };
    }
    return tasks;
}

// Snapshot titles and reasons belong to the punch, not the current template.
async function showDayTasks(ctx, logs) {
    const day = thaiDay(Date.parse(ctx.date + 'T00:00:00+07:00'));
    const time = new Intl.DateTimeFormat('en-GB', { timeZone:'Asia/Bangkok', hour:'2-digit', minute:'2-digit' });
    ctx.taskLines = new Map();
    const users = new Set(logs.map(l => l.userId).filter(uid => Object.keys(attUserOf(uid)?.personalTasks || {}).length));
    await Promise.all([...users].map(async uid => {
        try {
            const snap = await getDocs(query(collection(db, 'users', uid, 'taskCycles'), where('dates','array-contains',day)));
            const lines = [];
            for (const doc of snap.docs) {
                const cycle = doc.data();
                const events = Object.values(cycle.history).filter(e => thaiDay(e.at.toMillis()) === day)
                    .sort((a,b) => a.at.toMillis() - b.at.toMillis());
                if (!events.length) continue;
                const text = events.map(e => e.result === 'pending' ? 'ยังไม่เสร็จ: ' + e.reason
                    : (e.result === 'ack' ? 'รับทราบ ' : 'เรียบร้อย ') + time.format(e.at.toDate()));
                if (events.at(-1).result !== 'done') text.push('รอยืนยัน');
                lines.push(events[0].title + ' (' + dayLabel(cycle.day) + ') · ' + text.join(' · '));
            }
            if (lines.length) ctx.taskLines.set(uid, lines);
        } catch { ctx.taskLines.set(uid, ['โหลดสถานะงานไม่ได้']); }
    }));
    if (window.attDayCtx === ctx && ctx.taskLines.size) renderAttDay();
}

function taskSummary(lines) {
    if (!lines) return '';
    const [first, ...rest] = lines.map(line => esc(line));
    return `<div class="tl-tasks">${first}${rest.length ? `<details onclick="event.stopPropagation()" onkeydown="event.stopPropagation()"><summary>อีก ${rest.length} งาน</summary>${rest.join('<br>')}</details>` : ''}</div>`;
}


window.openEditUser = (id) => {
    const u = window.allUserData[id]; if (!u) { console.warn('User not found:', id); return; }
    // Store the Firestore docId for saving, not the lineUserId key
    document.getElementById('editUserId').value = u._docId || id;
    document.getElementById('editUserName').value = u.name;
    document.getElementById('editEmpId').value = u.empId || '';
    document.getElementById('editUserPhone').value = u.phone || '';
    document.getElementById('editUserDept').value = u.dept;

    // Status handling
    const statusVal = u.status || 'Approved';
    const statusToggle = document.getElementById('editUserStatusToggle');
    const statusText = document.getElementById('editUserStatusText');
    if (statusToggle && statusText) {
        statusToggle.checked = (statusVal === 'Approved');
        syncEditUserStatus();
    }
    originalTasks = u.personalTasks || {};
    taskEditor.replaceChildren();
    Object.entries(originalTasks).forEach(([id, task]) => appendTask(id, task));
    document.getElementById('editTaskClockIn').value = u.taskClockIn || '';
    document.getElementById('editTaskClockOut').value = u.taskClockOut || '';
    document.getElementById('editEnableCash').checked = u.enableCash || false;
    document.getElementById('editStartDate').value = u.startDate || '';
    document.getElementById('editEndDate').value = u.endDate || '';
    const picUrlEl = document.getElementById('editUserPicUrl');
    const picDataEl = document.getElementById('editUserPicData');
    const picNoteEl = document.getElementById('editUserPicNote');
    const imgEl = document.getElementById('editUserImg');
    const primaryImg = u.pictureUrl || '';
    const fallbackImg = u.customPhotoURL || '';
    const isUploaded = primaryImg.startsWith('data:');
    // An uploaded avatar is a ~100KB data URL - keep it out of the text box but hold on
    // to it so saving the form again does not wipe the picture
    if (picDataEl) picDataEl.value = isUploaded ? primaryImg : '';
    if (picNoteEl) picNoteEl.classList.toggle('d-none', !isUploaded);
    if (picUrlEl) picUrlEl.value = isUploaded ? '' : primaryImg;
    if (imgEl) {
        imgEl.src = primaryImg || fallbackImg || "https://via.placeholder.com/80";
        imgEl.onerror = () => {
            imgEl.onerror = null;
            if (fallbackImg) {
                imgEl.src = fallbackImg;
            } else {
                imgEl.src = "https://via.placeholder.com/80";
            }
        };
    }
    // v4.07: bring the display parts of the new layout in line with the fields
    syncEditUserName();
    editDeptTyping = false;
    syncEditDept();
    syncEditUserDates();
    toggleEditUserMore(!u.name);   // name and picture link stay folded unless the name is empty
    editModal.show();
};
window.saveEditUser = async () => {
    try {
        const docId = document.getElementById('editUserId').value;
        await updateDoc(doc(db, "users", docId), {
            name: document.getElementById('editUserName').value,
            empId: document.getElementById('editEmpId').value,
            phone: document.getElementById('editUserPhone').value,
            dept: document.getElementById('editUserDept').value,
            status: document.getElementById('editUserStatusToggle').checked ? 'Approved' : 'Inactive',
            ...editedTasks(),
            taskClockIn: document.getElementById('editTaskClockIn').value,
            taskClockOut: document.getElementById('editTaskClockOut').value,
            enableCash: document.getElementById('editEnableCash').checked,
            startDate: document.getElementById('editStartDate').value,
            endDate: document.getElementById('editEndDate').value,
            pictureUrl: document.getElementById('editUserPicData').value || document.getElementById('editUserPicUrl').value
        });
        Toast.fire({ icon: 'success', title: 'แก้ไขสำเร็จ' });
        editModal.hide();
        loadAllUsers();
    } catch (e) { Swal.fire('Error', e.message, 'error') }
};

window.previewSpecificUser = (forceUid) => {
    let targetUid = forceUid;
    const liffModal = document.getElementById('liffPreviewModal');
    const iframe = document.getElementById('liffPreviewFrame');

    if (!targetUid) {
        const editUserId = document.getElementById('editUserId').value;
        const userObj = window.allUserData ? (window.allUserData[editUserId] || Object.values(window.allUserData).find(u => u._docId === editUserId)) : null;
        if (userObj && userObj.lineUserId) {
            targetUid = userObj.lineUserId;
        } else {
            targetUid = editUserId;
        }
        if (typeof editModal !== 'undefined' && editModal) {
            editModal.hide();
        }
    }

    if (liffModal && iframe && targetUid) {
        liffModal.classList.remove('hidden');
        iframe.src = `index.html?preview=true&uid=${targetUid}`;

        const now = new Date();
        document.getElementById('previewTime').textContent = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
};

window.logout = () => signOut(auth);
window.loadUsersList = async () => {
    const s = await getDocs(query(collection(db, "users"), where("status", "==", "Approved")));
    const listEl = document.getElementById('userPickerList');
    const searchInput = document.getElementById('userSearchInput');
    let users = [];
    s.forEach(d => {
        const u = d.data();
        users.push({ uid: u.lineUserId || d.id, name: u.name || 'ไม่ทราบชื่อ', dept: u.dept || '', pic: u.pictureUrl || '' });
    });
    // The faces carry no caption, so the order is the only thing making them findable:
    // group by department, then by name, both in Thai collation. Anyone with no
    // department recorded goes last rather than leading the row.
    users.sort((a, b) => {
        const da = (a.dept || '').trim(), db = (b.dept || '').trim();
        if (!da !== !db) return da ? -1 : 1;
        return da.localeCompare(db, 'th', { sensitivity: 'base' })
            || (a.name || '').localeCompare(b.name || '', 'th');
    });

    // Everyone on the roster, as faces, before a single keystroke.
    const facesEl = document.getElementById('userPickerFaces');
    if (facesEl) {
        facesEl.innerHTML = users.map(u => `<button type="button" class="picker-face" title="${esc(u.name)}${u.dept ? ' · ' + esc(u.dept) : ''}"
            data-uid="${u.uid}" data-name="${esc(u.name)}" data-dept="${esc(u.dept)}"
            onclick="pickUserFace(this)">${window.getProfileImgHtml(u.uid, 38, '')}</button>`).join('');
    }

    function renderPickerList(filter) {
        const q = (filter || '').trim().toLowerCase();
        if (!q) {
            listEl.innerHTML = '';
            return;
        }
        const filtered = users.filter(u => u.name.toLowerCase().includes(q) || u.dept.toLowerCase().includes(q));
        let h = '';
        for (const u of filtered) {
            h += `<div class="user-pick-item" data-uid="${u.uid}" data-name="${esc(u.name)}" data-dept="${esc(u.dept)}" onclick="selectUserPick(this)">
                ${window.getProfileImgHtml(u.uid, 28, '')}
                <div style="overflow:hidden">
                    <div class="user-pick-name">${esc(u.name)}</div>
                    ${u.dept ? `<div class="user-pick-dept">${esc(u.dept)}</div>` : ''}
                </div>
            </div>`;
        }
        listEl.innerHTML = h || '<div class="text-muted small p-2">ไม่พบพนักงาน</div>';
    }

    renderPickerList('');
    searchInput.oninput = () => renderPickerList(searchInput.value);
};
window.exportCSV = () => {
    if (!window.currentData?.length) return Toast.fire({ icon: 'warning', title: 'ไม่มีข้อมูล' });

    const esc = (v) => {
        v = (v ?? '').toString();
        if (v.includes('"')) v = v.replace(/"/g, '""');
        if (v.includes(',') || v.includes('\n') || v.includes('\r') || v.includes('"')) return `"${v}"`;
        return v;
    };

    const header = "Time,Name,EmpId,Dept,Type,MapLink\n";
    const rows = window.currentData.map(r => {
        const time = new Date(r.timestamp.seconds * 1000).toLocaleTimeString('th-TH', { hour12: false });
        const dept = getUserDept(r.userId, r.dept);
        const empId = window.allUserData?.[r.userId]?.empId || r.empId || '';
        return [time, r.name || '', empId, dept, r.type || '', r.mapUrl || ''].map(esc).join(',');
    }).join("\n");

    const a = document.createElement("a");
    a.href = "data:text/csv;charset=utf-8," + encodeURI(header + rows);
    a.download = `attendance_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
};



// ── v4.11: CAFE money by range of days, on the report page. Read only: nothing here writes, edits or deletes. ─────
const CASH_MAX_DAYS = 93;
let cashRunNo = 0, cashShown = null;
// a date was changed: what is on screen is no longer that range, so it cannot be exported
window.cashRangeChanged = () => {
    cashRunNo++; cashShown = null;
    document.getElementById('cafeCashExport').disabled = true;
    document.getElementById('cafeCashReport').innerHTML = '<div class="cash-msg" role="status">เปลี่ยนช่วงวันที่แล้ว กด "แสดง" เพื่อโหลดยอด</div>';
};
window.loadCafeCash = async () => {
    const box = document.getElementById('cafeCashReport'), exp = document.getElementById('cafeCashExport');
    const fromEl = document.getElementById('cafeCashFrom'), toEl = document.getElementById('cafeCashTo');
    if (!box || !fromEl || !toEl) return;
    if (!toEl.value) toEl.value = isoDay(new Date());
    if (!fromEl.value) fromEl.value = `${toEl.value.slice(0, 7)}-01`;
    const from = fromEl.value, to = toEl.value, run = ++cashRunNo;
    cashShown = null; exp.disabled = true;
    const say = (cls, text) => { box.innerHTML = `<div class="cash-msg ${cls}" role="status">${esc(text)}</div>`; };
    const start = new Date(`${from}T00:00:00`), end = new Date(`${to}T23:59:59.999`);
    if (from > to) return say('bad', 'วันเริ่มต้องไม่หลังวันสิ้นสุด');
    if ((end - start) / 864e5 > CASH_MAX_DAYS) return say('bad', `เลือกช่วงได้ไม่เกิน ${CASH_MAX_DAYS} วัน`);
    say('', 'กำลังโหลดยอด...');

    let docs;
    try { docs = await fetchCashDocs(from, to); }
    catch (err) {
        console.error('CAFE money report failed', err);
        if (run === cashRunNo) say('bad', LOAD_FAILED);
        return;
    }
    const [att, sch] = docs.length ? await Promise.allSettled([
        getDocsFromServer(query(collection(db, "attendance"), where("timestamp", ">=", start), where("timestamp", "<=", end))),
        getDocsFromServer(query(collection(db, "schedules"), where("date", ">=", from), where("date", "<=", to)))
    ]) : [];
    if (run !== cashRunNo) return;   // another range was picked meanwhile
    const logs = att?.status === 'fulfilled' ? att.value.docs.map(x => x.data()) : null;
    let shifts = null;
    if (sch?.status === 'fulfilled') {
        shifts = {};
        sch.value.docs.forEach(x => { const v = x.data(); if (v.userId && v.date) shifts[`${v.userId}_${v.date}`] = v.shiftDetail || ''; });
    }
    const isWorkShift = (detail) => !['', 'OFF', 'LEAVE'].includes(inferRosterShiftKey(detail));
    const rows = reportRows({ docs, logs, shifts, isWorkShift, nameOf: (uid) => attUserOf(uid)?.name });
    if (!rows.length) return say('', 'ไม่มียอดที่ส่งในช่วงนี้');

    cashShown = { rows, from, to }; exp.disabled = false;
    const sum = sumRows(rows), repeated = rows.filter(r => r.flags.includes('duplicate')).length;
    const failed = [!logs ? 'เวลาเข้า-ออก' : '', !shifts ? 'ตารางเวร' : ''].filter(Boolean).join('และ');
    const day = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' });
    // the roles keep it a table for screen readers when the phone layout turns rows into cards
    const td = (i, html, cls = '') => `<td role="cell" data-l="${HEAD[i]}" class="${cls}">${html}</td>`;
    const notes = (r) => r.flags.map(f => `<span class="cash-flag cash-flag-${f}">${FLAGS[f]}</span>`).join('') + (r.note ? `<span class="cash-note">${esc(r.note)}</span>` : '');
    box.innerHTML = `${failed ? `<div class="cash-msg bad" role="status">โหลด${failed}ไม่ได้ (ยอดเงินโหลดได้)</div>` : ''}
        ${repeated ? `<div class="cash-msg warn">มี ${repeated} รายการที่ส่งซ้ำในวันเดียวกัน ยอดรวมนับทุกรายการ</div>` : ''}
        ${sum.incomplete ? `<div class="cash-msg bad">มี ${sum.incomplete} รายการที่ไม่มีตัวเลขบางช่อง (–) ยอดรวมจึงยังไม่ครบ</div>` : ''}
        <table role="table" class="table align-middle mb-0 cash-table">
            <thead role="rowgroup" class="table-light"><tr role="row">${HEAD.map((t, i) => `<th role="columnheader" scope="col" class="${i > 5 && i < 9 ? 'num' : ''}">${t}</th>`).join('')}</tr></thead>
            <tbody role="rowgroup">${rows.map(r => `<tr role="row">${td(0, esc(day(r.date)), 'day')}${td(1, esc(r.name), 'who')}${td(2, esc(r.shift))}${td(3, esc(r.in))}${td(4, esc(r.out))}${td(5, esc(r.sent), 'sent')}${td(6, fmtBaht(r.cash), 'num')}${td(7, fmtBaht(r.transfer), 'num')}${td(8, `<b>${fmtBaht(r.total)}</b>`, 'num')}${td(9, notes(r), 'note')}</tr>`).join('')}</tbody>
            <tfoot role="rowgroup"><tr role="row"><th role="rowheader" colspan="6" scope="row">รวม ${sum.count} รายการ</th>${td(6, fmtBaht(sum.cash), 'num')}${td(7, fmtBaht(sum.transfer), 'num')}${td(8, `<b>${fmtBaht(sum.total)}</b>`, 'num')}${td(9, '', 'note')}</tr></tfoot>
        </table>`;
};
window.exportCafeCash = () => {
    if (!cashShown) return;
    const url = URL.createObjectURL(new Blob([reportCsv(cashShown.rows)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `cafe-sales_${cashShown.from}_${cashShown.to}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Calendar & Report Logic
let customCalendarMode = 'attendance'; // 'schedule' or 'attendance'

window.toggleCalendarMode = (mode) => {
    customCalendarMode = mode;

    // Update buttons
    const btnShift = document.getElementById('btnModeShift');
    const btnActual = document.getElementById('btnModeActual');

    if (btnShift && btnActual) {
        btnShift.className = mode === 'schedule' ? 'btn btn-primary' : 'btn btn-outline-secondary';
        btnActual.className = mode === 'schedule' ? 'btn btn-outline-secondary' : 'btn btn-success';
    }

    renderCalendarLegend();
    if (calendarObj) calendarObj.refetchEvents();
};

// The colours in the grid mean different things per mode, so the key has to follow the mode
function renderCalendarLegend() {
    const box = document.getElementById('calLegend');
    if (!box) return;

    const chip = (bg, fg, label) =>
        `<span class="badge rounded-pill" title="${esc(label)}" style="background:${bg};color:${fg};font-weight:600;font-size:0.72rem;">${esc(label)}</span>`;

    let html = '';
    if (customCalendarMode === 'schedule') {
        // read the shifts off the calendar itself, so the key can never disagree
        // with what is actually drawn in the grid
        const keys = new Set();
        (calendarObj ? calendarObj.getEvents() : []).forEach(e => {
            const det = e.extendedProps?.type === 'schedule' ? (e.extendedProps.detail || '') : '';
            if (det && !det.includes('แจ้งเวลา')) keys.add(inferRosterShiftKey(det));
        });
        const shifts = ROSTER_ALL_SHIFTS.filter(s => keys.has(s.key));
        html = '<span class="small text-muted me-1">กะ</span>'
            + shifts.map(s => {
                const word = s.detail.replace(/^\S+\s*/, '').replace(/\s*\(.*\)$/, '');
                return chip(s.color, s.text, word === s.name ? s.name : `${s.name} · ${word}`);
            }).join('');
        if (!shifts.length) html += '<span class="small text-muted">ยังไม่มีเวรในเดือนนี้</span>';
    } else if (customCalendarMode === 'attendance') {
        // one chip per colour, not per spelling - Pharmacy and คลังยา share a colour
        const seen = new Set();
        Object.values(window.allUserData || {}).forEach(u => {
            const d = (u.dept || '').trim();
            if (!d) return;
            const c = getDeptCategoryColor(d);
            if (seen.has(c)) return;
            seen.add(c);
            html += chip(getDeptPastelColor(d), c, d);
        });
        html = '<span class="small text-muted me-1">แผนก · ตัวเลขคือชั่วโมง</span>' + html;
    }
    box.innerHTML = html;
}
window.renderCalendarLegend = renderCalendarLegend;

window.renderCharts = async () => {
    const mStr = document.getElementById('chartMonth').value; // YYYY-MM
    const [y, m] = mStr.split('-').map(Number);

    // Fetch attendance for the whole month
    const start = new Date(y, m - 1, 1);
    const end = new Date(y, m, 0, 23, 59, 59);

    const q = query(collection(db, "attendance"),
        where("timestamp", ">=", start),
        where("timestamp", "<=", end));

    const snap = await getDocs(q);
    const userHours = {};

    // Group by User and Date to calc hours
    const logsByUserDate = {}; // { uid_date: [logs] }

    snap.forEach(d => {
        const v = d.data();
        const k = `${v.userId}_${v.timestamp.seconds}`; // unique log
        const dayKey = `${v.userId}_${new Date(v.timestamp.seconds * 1000).getDate()}`;

        if (!logsByUserDate[dayKey]) logsByUserDate[dayKey] = { uid: v.userId, logs: [] };
        logsByUserDate[dayKey].logs.push({ t: v.type, ts: v.timestamp.seconds });
    });

    // Calc total hours per user
    Object.values(logsByUserDate).forEach(item => {
        item.logs.sort((a, b) => a.ts - b.ts);
        let ms = 0, last = null;
        item.logs.forEach(x => {
            if (x.t === 'เข้างาน') last = x.ts;
            else if (x.t === 'ออกงาน' && last) { ms += (x.ts - last); last = null; }
        });
        if (!userHours[item.uid]) userHours[item.uid] = 0;
        userHours[item.uid] += ms;
    });

    // Sort users by hours descending
    const sorted = Object.entries(userHours)
        .map(([uid, secs]) => ({ uid, hrs: secs / 3600 }))
        .sort((a, b) => b.hrs - a.hrs);

    // Render HTML List
    const container = document.getElementById('topPerformersList');
    if (!container) return;

    if (sorted.length === 0) {
        container.innerHTML = '<div class="text-center text-muted py-5">ไม่มีข้อมูลชั่วโมงทำงานในเดือนนี้</div>';
        return;
    }

    const maxHrs = sorted[0].hrs || 1; // avoid div by zero

    let html = '';
    sorted.forEach((x, index) => {
        const u = window.allUserData?.[x.uid] || { name: 'Unknown', pictureUrl: '' };
        const percent = (x.hrs / maxHrs) * 85; // Max width 85% to leave room for text/img
        const barColor = index < 3 ? 'var(--color-primary)' : '#6c757d'; // Top 3 text color highlight? No, bar is blue.

        // Screenshot style:
        // Name on left (above bar or inline?) -> Screenshot shows name on LEFT column.
        // Bar grows from left to right.
        // At end of bar: Value text + Profile Pic.

        // Actually screenshot shows:
        // Name (Text)              | Bar (Green/Blue) ....................... [Value] [Img]
        // ---------------------------------------------------------------------------------

        // Let's use Flexbox.
        const deptColor = getDeptCategoryColor(u.department || u.dept);

        html += `
        <div class="mb-3 d-flex align-items-center" style="font-size: 0.9rem;">
            <div style="width: 200px; min-width: 150px;" class="text-truncate pe-2 text-end small text-muted">
                ${esc(u.name)} <span class="d-none d-md-inline">(${esc(u.empId || '')})</span>
            </div>
            <div class="flex-grow-1 position-relative" style="height: 28px; background: #f1f3f5; border-radius: 14px; overflow: visible;">
                 <div style="width: ${Math.max(percent, 2)}%; height: 100%; background: ${deptColor}; border-radius: 14px; display:flex; align-items:center; justify-content:flex-end;">
                 </div>
                 <div style="position: absolute; left: ${Math.max(percent, 2)}%; top: 50%; transform: translateY(-50%); display:flex; align-items:center; margin-left: 8px; white-space:nowrap;">
                    <span class="fw-bold me-2 small">${x.hrs.toFixed(2)}</span>
                    ${window.getProfileImgHtml(x.uid, 25, 'rounded-circle shadow-sm', 'width:25px; height:25px; border:1px solid white;')}
                 </div>
            </div>
        </div>
        `;
    });
    container.innerHTML = html;
};


function initCalendar() {
    if (calendarObj) {
        calendarObj.refetchEvents();
        calendarObj.render();
        return;
    }
    calendarObj = new FullCalendar.Calendar(document.getElementById('calendar'), {
        initialView: 'dayGridMonth',
        locale: 'th',
        // a fixed count, not `true` - `true` fits rows to the cell and stops at two.
        // Only the locale-aware date formatting comes from Intl; the button strings
        // need the separate locales bundle, so the few we use are set here instead.
        dayMaxEvents: 4,
        buttonText: { today: 'วันนี้' },
        moreLinkText: (n) => `+${n} คน`,
        headerToolbar: {
            left: 'prev,next today',
            center: 'title',
            right: ''
        },
        dateClick: function (info) {
            if (customCalendarMode === 'attendance') {
                showDayAttendanceDetail(info.dateStr);
            }
        },
        eventClick: function (info) {
            const p = info.event.extendedProps;
            if (p.type === 'attendance') {
                showDayAttendanceDetail(info.event.startStr);
                return;
            }

            const safeObj = JSON.stringify({
                id: p.id || info.event.id,
                name: p.name,
                startDate: p.startDate,
                endDate: p.endDate,
                reason: p.reason || p.detail,
                attachLink: p.link
            });
            renderDetailModal(p.detail || 'รายละเอียด', '#6c757d', p.id || info.event.id, safeObj);
        },
        // fires once the events are actually in the calendar - the key reads them
        // back, so rendering it before s(ev) found an empty calendar
        eventsSet: function () {
            renderCalendarLegend();
        },
        eventContent: function (arg) {
            const props = arg.event.extendedProps;
            const type = props.type;
            const imgHtml = window.getProfileImgHtml(props.uid, 18, '', 'width:18px;height:18px;border-radius:50%;object-fit:cover;border:1px solid #fff;flex:0 0 18px;');
            const name = props.name || arg.event.title;
            const detail = props.detail || '';

            let statusClass = 'status-soft-secondary';
            let customStyle = '';
            let valueColor = '';
            let value;

            if (type === 'attendance') {
                statusClass = ''; // Use custom colors
                customStyle = `background: ${props.pastelColor}; border-left-color: ${props.deptColor};`;
                valueColor = props.deptColor;
                // the unit sits in the legend once, not on every row of every day
                value = props.hours || '';
            } else {
                // The stored shiftDetail is a whole sentence — "☀️ เช้า (08:00 - 17:00)" wants
                // 148px inside a 160px cell. The roster already defines a short name and a real
                // colour for each of the 12 shifts, so use those rather than guessing from four
                // keywords, which dropped ดึก and CAFE into the same grey bucket as "other".
                // A bare "แจ้งเวลาปฏิบัติงาน" carries no shift time, so do not invent one.
                const isNotify = detail.includes('แจ้งเวลา');
                const shift = detail && !isNotify ? getRosterShiftByKey(inferRosterShiftKey(detail)) : null;
                value = isNotify ? 'แจ้งเวลา' : (shift ? shift.name : detail);
                if (shift) {
                    statusClass = '';
                    customStyle = `background: ${shift.color}; border-left-color: ${shift.text};`;
                    valueColor = shift.text;
                }
            }

            const tooltip = `${name}${detail ? '\n' + detail : ''}${props.reason && props.reason !== detail ? '\nหมายเหตุ: ' + props.reason : ''}`;

            return {
                html: `
                <div class="calendar-event-row ${statusClass}" style="${customStyle}" title="${esc(tooltip)}">
                    ${imgHtml}
                    <span class="calendar-event-name" style="${customStyle ? 'color: #333;' : ''}">${esc(name)}</span>
                    <span class="calendar-event-value" style="${valueColor ? `color: ${valueColor};` : ''}">${esc(value)}</span>
                </div>`
            };
        },
        events: async (info, s, f) => {
            try {
                let ev = [];

                // 1. Schedules View
                if (customCalendarMode === 'schedule') {
                    const q = query(collection(db, "schedules"));
                    const sn = await getDocs(q);
                    sn.forEach(d => {
                        const v = d.data();
                        const uid = v.userId;
                        const detail = v.shiftDetail || '';
                        // eventContent paints the row from the roster's own palette.
                        // (--color-shift-am/pm/night were referenced here but never defined
                        // anywhere, so the old value resolved to nothing.)
                        const shift = detail && !detail.includes('แจ้งเวลา')
                            ? getRosterShiftByKey(inferRosterShiftKey(detail)) : null;

                        ev.push({
                            id: d.id,
                            title: v.name,
                            start: v.date,
                            backgroundColor: shift ? shift.color : '#e2e8f0',
                            extendedProps: {
                                id: d.id,
                                type: 'schedule',
                                uid: uid,
                                name: v.name,
                                detail: v.shiftDetail,
                                reason: v.reason,
                                startDate: v.startDate,
                                endDate: v.endDate,
                                link: v.attachLink
                            }
                        })
                    });
                }

                // 2. Attendance View
                if (customCalendarMode === 'attendance') {
                    // Fetch attendance for current view range
                    // Currently fetching ALL, optimization: fetch by range info.start / info.end
                    const att = await getDocs(collection(db, "attendance"));
                    let map = {};
                    att.forEach(d => {
                        const data = d.data();
                        // Local date, not UTC - otherwise an early clock-in is grouped under the
                        // previous day and the calendar card lands on the wrong date
                        const k = `${data.userId}_${new Date(data.timestamp.seconds * 1000).toLocaleDateString('sv')}`;
                        if (!map[k]) map[k] = { n: data.name, d: data.dept, uid: data.userId, l: [] };
                        map[k].l.push({ t: data.type, ts: data.timestamp.seconds })
                    });

                    Object.keys(map).forEach(k => {
                        const i = map[k];
                        i.l.sort((a, b) => a.ts - b.ts);
                        let ms = 0, last = null;
                        i.l.forEach(x => {
                            if (x.t === 'เข้างาน') last = x.ts;
                            else if (x.t === 'ออกงาน' && last) { ms += (x.ts - last); last = null; }
                        });

                        if (ms > 0) {
                            let baseColor = getDeptCategoryColor(i.d);
                            let pastelColor = getDeptPastelColor(i.d);
                            let prof = window.allUserData?.[i.uid] || {};
                            const hrsNum = (ms / 3600).toFixed(2);
                            const hrsStr = `${hrsNum} ชม.`;
                            ev.push({
                                title: hrsStr,
                                start: k.split('_')[1],
                                backgroundColor: pastelColor, // Use pastel for grid background
                                borderColor: baseColor,      // Use solid for left border
                                extendedProps: {
                                    type: 'attendance',
                                    uid: i.uid,
                                    name: i.n,
                                    detail: hrsStr,
                                    hours: hrsNum,
                                    reason: `สรุปเวลาเข้างาน: ${hrsStr}`, // Add reason for attendance
                                    startDate: k.split('_')[1], // Add startDate for attendance
                                    endDate: k.split('_')[1],   // Add endDate for attendance
                                    deptColor: baseColor,
                                    pastelColor: pastelColor
                                }
                            })
                        }
                    });
                }

                s(ev)
            } catch (e) { console.error(e); f(e) }
        }
    });
    calendarObj.render();

    // The switch is parked over the toolbar row by CSS, not moved into it -
    // render() runs again on every tab switch and would drop a foreign child.
    toggleCalendarMode(customCalendarMode);
}

// Explicit export to window object to ensure availability
window.initCalendar = initCalendar;

window.renderDetailModal = async (title, color, schedId, rawObj) => {
    let v;
    if (rawObj) {
        if (typeof rawObj === 'string') {
            try {
                v = JSON.parse(rawObj.replace(/&quot;/g, '"'));
            } catch (e) { console.error("Parse error", e); }
        } else {
            v = rawObj;
        }
    }

    // Fallback to searching in schedAllData if not provided directly
    const found = schedAllData.find(x => x.id === (v?.id || schedId));
    if (found) v = { ...v, ...found }; // Merge found data into v for ID and full fields

    if (!v) return;

    const safeName = (v.name || '').replace(/'/g, "\\'");
    const start = v.startDate || v.date || 'ไม่ระบุ';
    const end = v.endDate || v.date || 'ไม่ระบุ';
    const safeDateRange = (start === end) ? start : `${start} ถึง ${end}`;

    let displayReason = v.reason || v.shiftDetail || 'ระบุผ่านตารางเวร';
    const safeReason = displayReason.replace(/'/g, "\\'").replace(/"/g, "&quot;");

    const safeLink = (v.attachLink || '').replace(/'/g, "\\'").replace(/"/g, "&quot;");
    let linkHtml = '';
    if (safeLink) {
        linkHtml = `<p><b>🔗 ลิงก์แนบ:</b> <a href="${safeLink}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline-info py-0">เปิดดูเอกสาร</a></p>`;
    }

    const res = await Swal.fire({
        title: title,
        html: `<div class='text-start'><p><b>👤 พนักงาน:</b> ${safeName}</p><p><b>📅 วันที่:</b> ${safeDateRange}</p><p><b>📝 เหตุผล:</b> ${safeReason}</p>${linkHtml}</div>`,
        showDenyButton: true,
        denyButtonText: 'แก้ไข',
        denyButtonColor: '#ffc107',
        confirmButtonText: 'ปิด',
        confirmButtonColor: color || '#6c757d'
    });

    if (res.isDenied) {
        openEditSchedModal(v.id);
    }
};


window.openEditSchedModal = async (id) => {
    // Try to find the document in schedules collection
    const docRef = doc(db, "schedules", id);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return Swal.fire('Error', 'ไม่พบข้อมูลเวร', 'error');

    const data = docSnap.data();
    const shifts = [
        { v: "☀️ เช้า (08:00 - 17:00)", t: "☀️ เช้า (08:00 - 17:00)" },
        { v: "🌤️ บ่าย (10:00 - 19:00)", t: "🌤️ บ่าย (10:00 - 19:00)" },
        { v: "☀️ บ่ายพิเศษ (10:00 - 20:00)", t: "☀️ บ่ายพิเศษ (10:00 - 20:00)" },
        { v: "☕ CAFE (07:30 - 16:30)", t: "☕ CAFE (07:30 - 16:30)" },
        { v: "☕ CAFE (08:30 - 17:30)", t: "☕ CAFE (08:30 - 17:30)" },
        { v: "🕛 เที่ยง (11:00 - 20:00)", t: "🕛 เที่ยง (11:00 - 20:00)" },
        { v: "🌙 ดึก (12:00 - 21:00)", t: "🌙 ดึก (12:00 - 21:00)" },
        { v: "⏰ 08:00 - 17:00", t: "☀️ เช้า (08:00 - 17:00)" },
        { v: "⏰ 09:00 - 18:00", t: "☀️ เช้า (09:00 - 18:00)" },
        { v: "⏰ 10:00 - 19:00", t: "🕙 สาย (10:00 - 19:00)" },
        { v: "⏰ 11:00 - 20:00", t: "🕛 เที่ยง (11:00 - 20:00)" },
        { v: "⏰ 12:00 - 21:00", t: "🕛 เที่ยง (12:00 - 21:00)" },
        { v: "🛑 หยุด (Day Off)", t: "🚫 หยุด (Day Off)" },
        { v: "🤒 ลาป่วย", t: "🤒 ลาป่วย" },
        { v: "🌴 ลาพักร้อน", t: "🌴 ลาพักร้อน" },
        { v: "📋 ลากิจ", t: "📋 ลากิจ" }
    ];

    const currentShift = data.shiftDetail || "";
    const isStandard = shifts.some(s => s.v === currentShift);

    const { value: formValues } = await Swal.fire({
        title: '📝 แก้ไขข้อมูลเวร',
        html: `
            <div class="text-start">
                <label class="small text-muted mb-1">กะ / รายละเอียด</label>
                <select id="swal-shift" class="form-select mb-2" onchange="document.getElementById('swal-shift-custom').classList.toggle('d-none', this.value !== 'custom')">
                    <option value="">-- เลือกกะการทำงาน --</option>
                    ${shifts.map(s => `<option value="${s.v}" ${s.v === currentShift ? 'selected' : ''}>${s.t}</option>`).join('')}
                    <option value="custom" ${!isStandard && currentShift ? 'selected' : ''}>-- อื่นๆ (ระบุเอง) --</option>
                </select>
                <input id="swal-shift-custom" class="form-control mb-2 ${isStandard || !currentShift ? 'd-none' : ''}" value="${!isStandard ? currentShift : ''}" placeholder="ระบุกะเอง เช่น 07:00 - 16:00">
                
                <div class="row g-2 mb-2">
                    <div class="col-6">
                        <label class="small text-muted mb-1">เริ่มวันที่</label>
                        <input type="date" id="swal-start" class="form-control" value="${data.startDate || data.date || ''}">
                    </div>
                    <div class="col-6">
                        <label class="small text-muted mb-1">ถึงวันที่</label>
                        <input type="date" id="swal-end" class="form-control" value="${data.endDate || data.date || ''}">
                    </div>
                </div>
                <label class="small text-muted mb-1">เหตุผล / หมายเหตุ</label>
                <textarea id="swal-reason" class="form-control" rows="2">${esc(data.reason || '')}</textarea>
            </div>
        `,
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: 'บันทึก',
        cancelButtonText: 'ยกเลิก',
        preConfirm: () => {
            const shiftSelect = document.getElementById('swal-shift').value;
            const shiftCustom = document.getElementById('swal-shift-custom').value;
            return {
                shiftDetail: shiftSelect === 'custom' ? shiftCustom : shiftSelect,
                startDate: document.getElementById('swal-start').value,
                endDate: document.getElementById('swal-end').value,
                reason: document.getElementById('swal-reason').value
            }
        }
    });

    if (formValues) {
        try {
            Swal.fire({ title: 'กำลังบันทึก...', didOpen: () => Swal.showLoading() });
            await updateDoc(docRef, {
                ...formValues,
                unsure: false,
                date: formValues.startDate
            });
            Toast.fire({ icon: 'success', title: 'แก้ไขเรียบร้อย' });
            loadSchedules();
            loadLeaveRequests();
            if (calendarObj) calendarObj.refetchEvents();
        } catch (err) {
            Swal.fire('Error', err.message, 'error');
        }
    }
};

window.openEditLeaveModal = async (id) => {
    const docRef = doc(db, "leave_requests", id);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return Swal.fire('Error', 'ไม่พบข้อมูลคำขอลา', 'error');

    const data = docSnap.data();
    const shifts = [
        { label: "08:00-17:00", s: "08:00", e: "17:00" },
        { label: "09:00-18:00", s: "09:00", e: "18:00" },
        { label: "10:00-19:00", s: "10:00", e: "19:00" },
        { label: "11:00-20:00", s: "11:00", e: "20:00" },
        { label: "12:00-21:00", s: "12:00", e: "21:00" }
    ];

    const { value: formValues } = await Swal.fire({
        title: '✏️ แก้ไขคำขอลา / แจ้งเวร',
        html: `
            <div class="text-start">
                <label class="small text-muted mb-1">ประเภทคำขอ</label>
                <select id="swal-leave-type" class="form-select mb-2">
                    <option value="ลากิจ" ${data.type?.includes('ลากิจ') || data.leaveType?.includes('ลากิจ') ? 'selected' : ''}>📋 ลากิจ</option>
                    <option value="ลาป่วย" ${data.type?.includes('ลาป่วย') || data.leaveType?.includes('ลาป่วย') ? 'selected' : ''}>🤒 ลาป่วย</option>
                    <option value="ลาพักร้อน" ${data.type?.includes('พัก') || data.leaveType?.includes('พัก') ? 'selected' : ''}>🌴 ลาพักร้อน</option>
                    <option value="ลาคลอด" ${data.type?.includes('คลอด') || data.leaveType?.includes('คลอด') ? 'selected' : ''}>👶 ลาคลอด</option>
                    <option value="ลาบวช" ${data.type?.includes('บวช') || data.leaveType?.includes('บวช') ? 'selected' : ''}>🙏 ลาบวช</option>
                    <option value="แจ้งเวลาปฏิบัติงาน" ${data.type?.includes('เวร') || data.type?.includes('ปฏิบัติงาน') ? 'selected' : ''}>🕒 แจ้งเวลาปฏิบัติงาน</option>
                </select>

                <div class="row g-2 mb-2">
                    <div class="col-6">
                        <label class="small text-muted mb-1">วันที่เริ่ม</label>
                        <input type="date" id="swal-start" class="form-control" value="${data.startDate || ''}">
                    </div>
                    <div class="col-6">
                        <label class="small text-muted mb-1">ถึงวันที่</label>
                        <input type="date" id="swal-end" class="form-control" value="${data.endDate || ''}">
                    </div>
                </div>

                <div class="mb-2">
                    <label class="small text-muted mb-1 d-block">ด่วน (กะมาตรฐาน)</label>
                    <div class="d-flex flex-wrap gap-1">
                        ${shifts.map(s => `<button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1" style="font-size:0.65rem;" onclick="document.getElementById('swal-time-start').value='${s.s}';document.getElementById('swal-time-end').value='${s.e}'">${s.label}</button>`).join('')}
                    </div>
                </div>

                <div class="row g-2 mb-2">
                    <div class="col-6">
                        <label class="small text-muted mb-1">เวลาเริ่ม</label>
                        <input type="time" id="swal-time-start" class="form-control" value="${data.reqStartTime || ''}">
                    </div>
                    <div class="col-6">
                        <label class="small text-muted mb-1">เวลาสิ้นสุด</label>
                        <input type="time" id="swal-time-end" class="form-control" value="${data.reqEndTime || ''}">
                    </div>
                </div>

                <label class="small text-muted mb-1">เหตุผล / หมายเหตุ</label>
                <textarea id="swal-reason" class="form-control" rows="2">${esc(data.reason || '')}</textarea>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: 'บันทึก',
        cancelButtonText: 'ยกเลิก',
        preConfirm: () => {
            return {
                type: document.getElementById('swal-leave-type').value,
                leaveType: document.getElementById('swal-leave-type').value,
                startDate: document.getElementById('swal-start').value,
                endDate: document.getElementById('swal-end').value,
                reqStartTime: document.getElementById('swal-time-start').value,
                reqEndTime: document.getElementById('swal-time-end').value,
                reason: document.getElementById('swal-reason').value
            }
        }
    });

    if (formValues) {
        try {
            Swal.fire({ title: 'กำลังบันทึก...', didOpen: () => Swal.showLoading() });
            await updateDoc(docRef, formValues);
            Toast.fire({ icon: 'success', title: 'แก้ไขคำขอลาเรียบร้อย' });
            loadLeaveRequests();
        } catch (err) {
            Swal.fire('Error', err.message, 'error');
        }
    }
};



// Helper function to export leftover functions to global if needed
// (Most are already assigned to window where defined)
window.logout = async () => { try { await signOut(auth); } catch (e) { Swal.fire('Error', e.message, 'error'); } };

window.loadFairnessReport = async () => {
    const dept = document.getElementById('fairnessDept').value;
    const kw = (document.getElementById('fairnessKeyword')?.value || "").toLowerCase();
    const startStr = document.getElementById('fairnessStart').value;
    const endStr = document.getElementById('fairnessEnd').value;

    if (!startStr || !endStr) {
        return Swal.fire('ข้อมูลไม่ครบ', 'กรุณาระบุช่วงวันที่ต้องการตรวจสอบ', 'warning');
    }

    const start = new Date(startStr); start.setHours(0, 0, 0, 0);
    const end = new Date(endStr); end.setHours(23, 59, 59, 999);

    Swal.fire({
        title: 'กำลังประมวลผล...',
        didOpen: () => { Swal.showLoading(); }
    });

    try {
        // 1. Get filtered users
        let filteredUsers = Object.values(window.allUserData || {}).filter(u => u.status === 'Approved');
        if (dept !== 'All') {
            filteredUsers = filteredUsers.filter(u => (u.dept || u.department || '').includes(dept));
        }
        if (kw) {
            filteredUsers = filteredUsers.filter(u =>
                (u.name || "").toLowerCase().includes(kw) ||
                (u.dept || u.department || "").toLowerCase().includes(kw) ||
                (u.empId || "").toLowerCase().includes(kw)
            );
        }

        if (filteredUsers.length === 0) {
            Swal.close();
            return Swal.fire('ไม่พบพนักงาน', 'ไม่พบสมาชิกในแผนกที่เลือก', 'info');
        }

        // 2. Get attendance for the period, plus the roster it has to be judged against
        const [attSnap, shiftsByUserDate] = await Promise.all([
            getDocs(query(collection(db, "attendance"),
                where("timestamp", ">=", start),
                where("timestamp", "<=", end))),
            fetchShiftsByUserDate(start.toLocaleDateString('sv'), end.toLocaleDateString('sv'))
        ]);

        const logsByUser = {};
        attSnap.forEach(d => {
            const v = d.data();
            const uid = v.userId;
            if (!logsByUser[uid]) logsByUser[uid] = [];
            const ts = v.timestamp?.toDate ? v.timestamp.toDate() : new Date(v.timestamp.seconds * 1000);
            logsByUser[uid].push({ ...v, ts });
        });

        // Fairness Logic Configuration
        const MAX_HOURS_PER_DAY = 12.5; // [ก] กัดเพดานชั่วโมงทำงานต่อวัน
        const GPS_WEIGHT = 0.8; // [ข] น้ำหนักลดลงหากลงเวลานอกสถานที่ (500ม.)
        // v4.08: the shop pins and the 500 m radius live in site-distance.js (pharmacy pin, or
        // the CAFE pin for CAFE staff). Until now this report measured against a sample
        // position, which put every clock-in with a position "off-site".

        // 3. Process metrics
        const report = [];
        let totalHrsSum = 0;
        let totalLateMins = 0;

        filteredUsers.forEach(u => {
            const uid = u.lineUserId || u.id;
            const uLogs = logsByUser[uid] || [];

            // Calc days worked (distinct dates)
            const daysSet = new Set(uLogs.map(l => l.ts.toLocaleDateString('sv')));
            const daysCount = daysSet.size;

            // Analyze shift distribution & metrics
            const shiftCounts = {};
            const shiftDates = {};
            const byDay = {};
            uLogs.forEach(l => {
                const k = l.ts.toLocaleDateString('sv');
                if (!byDay[k]) byDay[k] = [];
                byDay[k].push(l);
            });

            let weightedHoursTotal = 0;
            let anomaliesCount = 0;
            let outOfRangeCount = 0;

            Object.entries(byDay).forEach(([dateKey, list]) => {
                list.sort((a, b) => a.ts - b.ts);
                let dailyHrs = 0, lastIn = null;

                const firstIn = list.find(l => l.type === 'เข้างาน');
                const lastOut = [...list].reverse().find(l => l.type === 'ออกงาน');
                if (firstIn && lastOut) {
                    const matchedShift = getClosestShift(firstIn.ts, lastOut.ts);
                    shiftCounts[matchedShift] = (shiftCounts[matchedShift] || 0) + 1;
                    if (!shiftDates[matchedShift]) shiftDates[matchedShift] = [];
                    shiftDates[matchedShift].push(dateKey);
                }

                list.forEach(l => {
                    if (l.type === 'เข้างาน') lastIn = l;
                    else if (l.type === 'ออกงาน' && lastIn) {
                        const sessHrs = (l.ts - lastIn.ts) / 3600000;
                        let weight = 1.0;
                        // a clock-in without a position is not off-site, as before
                        if (placeCheck(lastIn.location, u.dept || u.department).state === 'out') {
                            weight = GPS_WEIGHT;
                            outOfRangeCount++;
                        }
                        dailyHrs += sessHrs * weight;
                        lastIn = null;
                    }
                });

                if (dailyHrs > 12) anomaliesCount++;
                weightedHoursTotal += Math.min(dailyHrs, MAX_HOURS_PER_DAY);
            });

            // Calc lates - derived per record, so this agrees with the daily table
            let lateCount = 0;
            let lateMins = 0;
            uLogs.forEach(l => {
                if (l.type !== 'เข้างาน') return;
                const mins = calcLateMinutes(l.ts, shiftsByUserDate[`${uid}_${l.ts.toLocaleDateString('sv')}`], l);
                if (mins > 0) { lateCount++; lateMins += mins; }
            });

            totalHrsSum += weightedHoursTotal;
            totalLateMins += lateMins;

            report.push({
                uid,
                name: u.name,
                pictureUrl: u.pictureUrl,
                dept: u.dept || u.department,
                days: daysCount,
                hours: weightedHoursTotal,
                avg: daysCount > 0 ? (weightedHoursTotal / daysCount) : 0,
                lateCount,
                lateMins,
                shiftCounts,
                shiftDates,
                anomaliesCount,
                outOfRangeCount
            });
        });

        // 4. Calculate Scores & Sort
        report.forEach(r => {
            // Formula: Higher weight on productivity, penalties for inconsistency and off-site
            r.score = (r.hours * 2.5) - (r.lateCount * 3) - (r.anomaliesCount * 8) - (r.outOfRangeCount * 2);
        });
        report.sort((a, b) => b.score - a.score);

        // 5. Render Table
        const tbody = document.getElementById('fairnessTableBody');
        let h = '';
        report.forEach(r => {
            const scoreColor = r.score < 10 ? 'text-danger' : (r.score < 40 ? 'text-warning' : 'text-success');
            const avgBadgeCol = r.avg > 8 ? 'bg-success' : 'bg-secondary';

            const shiftDetails = Object.entries(r.shiftCounts)
                .sort((a, b) => {
                    const getVal = (s) => parseInt(s.split(':')[0]) || 999;
                    return getVal(a[0]) - getVal(b[0]);
                })
                .map(([sh, count]) => {
                    const dates = (r.shiftDates[sh] || []).sort();
                    const dateList = dates.map(d => {
                        const dt = new Date(d);
                        return dt.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' });
                    }).join('<br>');
                    const escapedDates = dateList.replace(/'/g, "\\'");
                    const shLabel = sh.replace(/ - /g, '-').replace(/:00/g, '');
                    return `<span class="badge bg-light text-dark border-0 fw-normal" style="font-size:0.65rem; cursor:pointer;" onclick="Swal.fire({ title:'${shLabel}', html:'${escapedDates}', confirmButtonText:'ปิด', width:'320px' })">${shLabel} (${count})</span>`;
                })
                .join(' ');

            let flags = '';
            if (r.anomaliesCount > 0) flags += `<i class="bi bi-exclamation-triangle-fill text-danger me-1" title="ชั่วโมงทำงานผิดปกติ ${r.anomaliesCount} วัน"></i>`;
            if (r.outOfRangeCount > 0) flags += `<i class="bi bi-geo-alt-fill text-warning" title="ลงเวลานอกสถานที่ ${r.outOfRangeCount} ครั้ง"></i>`;

            h += `<tr class="${r.anomaliesCount > 0 ? 'table-light' : ''}"><td class="ps-3"><div class="user-cell">${window.getProfileImgHtml(r.uid, 32, 'profile-thumb', 'width:32px; height:32px;')}<div><div class="fw-bold" style="font-size:0.85rem;">${flags}${esc(r.name)}</div><small class="text-muted" style="font-size:0.7rem;">${esc(r.dept)}</small></div></div></td><td class="text-center"><div class="fw-bold">${r.days} วัน</div><div class="d-flex flex-wrap justify-content-center gap-1 mt-1">${shiftDetails || '<small class="text-muted" style="font-size:0.6rem;">ไม่มีข้อมูลกะ</small>'}</div></td><td class="text-center text-primary fw-bold" title="ชั่วโมงถ่วงน้ำหนักและจำกัดเพดาน">${r.hours.toFixed(2)}</td><td class="text-center"><span class="badge ${avgBadgeCol}">${r.avg.toFixed(2)}</span></td><td class="text-center ${r.lateCount > 0 ? 'text-danger fw-bold' : 'text-muted'}">${r.lateCount} ครั้ง</td><td class="text-center text-muted">${r.lateMins} น.</td><td class="text-end pe-3"><div class="fw-bold ${scoreColor}">${r.score.toFixed(1)}</div></td></tr>`;
        });
        tbody.innerHTML = h.trim() || '<tr><td colspan="7" class="text-center py-5">ไม่มีข้อมูลในช่วงเวลาที่เลือก</td></tr>';

        // 6. Summary Statistics & Chart
        const totalEmployees = report.length;
        const avgHrs = totalEmployees > 0 ? (totalHrsSum / totalEmployees) : 0;

        const sumEl = document.getElementById('fairnessSummary');
        sumEl.classList.remove('hidden');
        sumEl.innerHTML = `<div class="col-md-3"><div class="p-3 bg-white border rounded shadow-sm text-center"><div class="small text-muted mb-1">จำนวนบุคลากร</div><div class="h4 fw-bold mb-0">${totalEmployees} ท่าน</div></div></div><div class="col-md-3"><div class="p-3 bg-white border rounded shadow-sm text-center"><div class="small text-muted mb-1">รวมเวลาทำงาน</div><div class="h4 fw-bold mb-0 text-primary">${totalHrsSum.toFixed(1)} ชม.</div></div></div><div class="col-md-3"><div class="p-3 bg-white border rounded shadow-sm text-center"><div class="small text-muted mb-1">เฉลี่ยต่อคน</div><div class="h4 fw-bold mb-0">${avgHrs.toFixed(1)} ชม.</div></div></div><div class="col-md-3"><div class="p-3 bg-white border rounded shadow-sm text-center"><div class="small text-muted mb-1">รวมเวลามาสาย</div><div class="h4 fw-bold mb-0 text-danger">${totalLateMins} นาที</div></div></div>`;

        renderFairnessChart(report);
        Swal.close();

    } catch (err) {
        console.error(err);
        Swal.fire('Error', 'ไม่สามารถดึงข้อมูลวิเคราะห์ได้: ' + err.message, 'error');
    }
};

let fairnessChartInstance;
function renderFairnessChart(report) {
    const ctx = document.getElementById('fairnessChart');
    const box = document.getElementById('fairnessChartBox');
    if (!ctx) return;

    if (fairnessChartInstance) fairnessChartInstance.destroy();
    box.classList.remove('hidden');

    const labels = report.map(r => r.name.split(' ')[0]); // Use first name

    // Define shift labels in chronological order
    const shiftLabels = [
        '08:00 - 17:00',
        '09:00 - 18:00',
        '10:00 - 19:00',
        '11:00 - 20:00',
        '12:00 - 21:00',
        'กะสั้น/OT',
        'กำหนดเอง'
    ];

    const shiftColors = {
        '08:00 - 17:00': '#fbbf24',
        '09:00 - 18:00': '#34d399',
        '10:00 - 19:00': '#60a5fa',
        '11:00 - 20:00': '#a78bfa',
        '12:00 - 21:00': '#f472b6',
        'กะสั้น/OT': '#fb7185',
        'กำหนดเอง': '#94a3b8'
    };

    const datasets = shiftLabels.map(sh => {
        return {
            label: sh.replace(/:00/g, ''),
            data: report.map(r => r.shiftCounts[sh] || 0),
            backgroundColor: shiftColors[sh],
            borderRadius: 4
        };
    }).filter(ds => ds.data.some(v => v > 0)); // Only show shifts that are actually used

    fairnessChartInstance = new Chart(ctx, {
        type: 'bar',
        data: { labels, datasets },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: { stacked: true, beginAtZero: true, title: { display: true, text: 'จำนวนวัน (ครั้ง)' } },
                y: { stacked: true }
            },
            plugins: {
                legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 10 } } },
                tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${c.raw} วัน` } }
            }
        }
    });
}
window.copyAttendanceSummary = () => {
    const filterDate = document.getElementById('filterDate')?.value;
    if (filterDate) {
        window.copyAttendanceSummaryByDate(filterDate);
    } else {
        Toast.fire({ icon: 'warning', title: 'กรุณาเลือกวันที่ก่อนคัดลอก' });
    }
};

window.copyAttendanceSummaryByDate = async (dateStr) => {
    try {
        const start = new Date(dateStr);
        start.setHours(0, 0, 0, 0);
        const end = new Date(dateStr);
        end.setHours(23, 59, 59, 999);

        const q = query(collection(db, "attendance"), where("timestamp", ">=", start), where("timestamp", "<=", end));
        const snap = await getDocs(q);

        if (snap.empty) return Toast.fire({ icon: 'info', title: 'ไม่มีข้อมูลในวันที่เลือก' });

        const statusMap = {};
        snap.forEach(doc => {
            const data = doc.data();
            const uid = data.userId;
            if (!statusMap[uid]) {
                // Try to get latest info from window.allUserData if possible, else use doc data
                const uProfile = window.allUserData?.[uid];
                statusMap[uid] = {
                    n: uProfile ? uProfile.name : (data.name || 'พนักงาน'),
                    d: uProfile ? (uProfile.dept || 'General') : (data.dept || 'General'),
                    l: []
                };
            }
            statusMap[uid].l.push({ t: data.type, ts: data.timestamp.seconds });
        });

        const grouped = {};
        let totalIn = 0;

        Object.keys(statusMap).forEach(uid => {
            const u = statusMap[uid];
            u.l.sort((a, b) => a.ts - b.ts);

            let firstIn = null;
            let lastOut = null;
            let ms = 0;
            let lastTs = null;

            u.l.forEach(x => {
                if (x.t === 'เข้างาน') {
                    if (!firstIn) firstIn = x.ts;
                    lastTs = x.ts;
                } else if (x.t === 'ออกงาน') {
                    lastOut = x.ts;
                    if (lastTs) {
                        ms += (x.ts - lastTs);
                        lastTs = null; // Pair closed
                    }
                }
            });

            // If still clocked in (lastTs is not null), calculate pending hours based on "now" if it's today?? 
            // Better to only count closed sessions or just leave it. 
            // User requested "Total Hours", usually implies completed work. 
            // Let's stick to closed pairs for accuracy.

            if (u.l.length > 0) {
                const tIn = firstIn ? new Date(firstIn * 1000).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }) : '--:--';
                const tOut = lastOut ? new Date(lastOut * 1000).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }) : '...';
                const hrs = (ms / 3600).toFixed(2);

                if (!grouped[u.d]) grouped[u.d] = [];
                grouped[u.d].push({
                    name: u.n,
                    in: tIn,
                    out: tOut,
                    hrs: hrs
                });
                totalIn++;
            }
        });

        const d = new Date(dateStr);
        const formattedDate = d.toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' });

        let text = `📊 สรุปเวลาเข้า - ออกงาน วันที่ ${formattedDate} \n`;

        const depts = Object.keys(grouped).sort();
        depts.forEach(dept => {
            const users = grouped[dept];
            // Sort users by Name? or Check-in time? Default to check-in time if possible, or just index
            // Let's sort by Name for consistency
            // users.sort((a, b) => a.name.localeCompare(b.name)); 

            text += `\n📍 แผนก: ${dept} (${users.length} ท่าน) \n`;
            users.forEach((p, idx) => {
                text += `${idx + 1}. ${p.name} \n   ⏰ ${p.in} - ${p.out} | ⏳ ${p.hrs} ชม.\n`;
            });
        });

        text += `\n━━━━━━━━━━━━━━━\n✅ รวมทั้งหมด: ${totalIn} ท่าน`;

        if (navigator.clipboard) {
            await navigator.clipboard.writeText(text);
            Toast.fire({ icon: 'success', title: 'คัดลอกสรุปรายวันแล้ว' });
        }
    } catch (err) {
        console.error(err);
        Swal.fire('Error', 'ไม่สามารถคัดลอกได้', 'error');
    }
};

async function showDayAttendanceDetail(dateStr) {
    const d = new Date(dateStr);
    const title = d.toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' });

    Swal.fire({
        title: title,
        html: '<div id="dayAttendanceLoading" class="p-3 text-center"><div class="spinner-border text-primary"></div><p class="mt-2">กำลังโหลดข้อมูล...</p></div>',
        showCloseButton: true,
        showConfirmButton: false,
        width: '500px'
    });

    try {
        const start = new Date(dateStr);
        start.setHours(0, 0, 0, 0);
        const end = new Date(dateStr);
        end.setHours(23, 59, 59, 999);

        const att = await getDocs(query(collection(db, "attendance"), where("timestamp", ">=", start), where("timestamp", "<=", end)));
        let map = {};
        att.forEach(doc => {
            const data = doc.data();
            const uid = data.userId;
            if (!map[uid]) map[uid] = { n: data.name, d: data.dept, uid: data.userId, l: [] };
            map[uid].l.push({ t: data.type, ts: data.timestamp.seconds })
        });

        let users = [];
        Object.keys(map).forEach(uid => {
            const i = map[uid];
            i.l.sort((a, b) => a.ts - b.ts);
            let ms = 0, last = null;
            i.l.forEach(x => {
                if (x.t === 'เข้างาน') last = x.ts;
                else if (x.t === 'ออกงาน' && last) { ms += (x.ts - last); last = null; }
            });
            if (ms > 0) users.push({ ...i, hrs: ms / 3600 });
        });

        users.sort((a, b) => b.hrs - a.hrs); // Top performers first

        if (users.length === 0) {
            Swal.update({ html: '<p class="text-center py-4 text-muted">ไม่มีข้อมูลการเข้างานในวันนี้</p>' });
            return;
        }

        let html = `<div style="max-height: 400px; overflow-y: auto; padding-right: 5px;">`;

        const maxHrs = 12; // Baseline for full width

        users.forEach(u => {
            const uData = window.allUserData?.[u.uid] || {};
            const pictureUrl = uData.pictureUrl || u.pictureUrl;
            const pastel = getDeptPastelColor(u.d);
            const borderCol = getDeptCategoryColor(u.d);
            // Calculate percentage based on maxHrs (e.g., 12 hours = full width)
            const percentWidth = Math.min((u.hrs / maxHrs) * 100, 100);

            html += `
    <div class="d-flex align-items-center mb-2 p-2 position-relative shadow-sm"
style="background: #fff; border-radius: 12px; border-left: 5px solid ${borderCol}; overflow: hidden; min-height: 65px;">
                 
                <!--Progress Bar Background-->
                <div style="position: absolute; left: 0; top: 0; height: 100%; width: ${percentWidth}%; background: ${pastel}40; z-index: 0;"></div>
                
                <div class="d-flex align-items-center gap-3 w-100" style="position: relative; z-index: 1;">
                    ${window.getProfileImgHtml(u.uid, 40, 'rounded-circle border border-2 border-white shadow-sm', 'width:40px; height:40px; object-fit: cover;')}
                         
                    <div class="flex-grow-1">
                        <div class="fw-bold text-dark" style="font-size: 0.95rem;">${u.n}</div>
                        <div class="fw-bold" style="color: ${borderCol}; font-size: 0.9rem;">${u.hrs.toFixed(2)} ชม.</div>
                    </div>
                </div>
            </div>`;
        });

        html += '</div>';

        Swal.update({
            html: html,
            showCancelButton: true,
            cancelButtonText: 'ปิด',
            cancelButtonColor: '#6c757d',
            showConfirmButton: true,
            confirmButtonText: '<i class="bi bi-clipboard-check"></i> คัดลอกสรุป',
            confirmButtonColor: '#0d6efd',
            reverseButtons: true,
            preConfirm: async () => {
                await window.copyAttendanceSummaryByDate(dateStr);
                return false; // Prevent modal from closing
            }
        });

    } catch (err) {
        console.error(err);
        Swal.update({ html: '<p class="text-danger text-center">เกิดข้อผิดพลาดในการโหลดข้อมูล</p>' });
    }
}

window.viewUserStats = async (uid) => {
    const u = window.allUserData?.[uid];
    if (!u) return;

    Swal.fire({
        title: 'กำลังคำนวณสถิติ...',
        allowOutsideClick: false,
        didOpen: () => { Swal.showLoading(); }
    });

    try {
        const now = new Date();
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        const startOfYear = new Date(now.getFullYear(), 0, 1);

        let startTotal = new Date();
        startTotal.setFullYear(now.getFullYear() - 1);
        if (u.registrationDate) startTotal = u.registrationDate.toDate ? u.registrationDate.toDate() : new Date(u.registrationDate);
        else if (u.createdAt) startTotal = u.createdAt.toDate ? u.createdAt.toDate() : new Date(u.createdAt);

        const [hMonth, hYear, hTotal] = await Promise.all([
            calcHours(uid, startOfMonth, now),
            calcHours(uid, startOfYear, now),
            calcHours(uid, startTotal, now)
        ]);

        const qLeave = query(collection(db, "leave_requests"), where("userId", "==", uid), where("status", "==", "Approved"));
        const snapLeave = await getDocs(qLeave);

        let leaveSummary = {};
        let totalLeaveDays = 0;

        snapLeave.forEach(doc => {
            const data = doc.data();
            const type = data.type || data.leaveType || 'อื่นๆ';

            // Skip work schedule entries - they are NOT leave
            if (type === 'แจ้งเวลาปฏิบัติงาน') return;

            const s = new Date(data.startDate);
            const e = new Date(data.endDate);
            const days = Math.floor((e - s) / (1000 * 60 * 60 * 24)) + 1;

            if (!leaveSummary[type]) leaveSummary[type] = { days: 0, count: 0 };
            leaveSummary[type].days += days;
            leaveSummary[type].count += 1;
            totalLeaveDays += days;
        });

        let leaveHtml = '';
        if (totalLeaveDays > 0) {
            leaveHtml = `<div class="mt-3"><h6 class="fw-bold border-bottom pb-1">รายละเอียดวันลา</h6><div class="row g-2">`;
            Object.entries(leaveSummary).forEach(([type, stat]) => {
                leaveHtml += `
                <div class="col-6">
                    <div class="p-2 border rounded bg-light">
                        <div class="small text-muted">${type}</div>
                        <div class="fw-bold text-primary">${stat.days} วัน <small class="text-muted">(${stat.count} ครั้ง)</small></div>
                    </div>
                </div>`;
            });
            leaveHtml += `</div></div>`;
        } else {
            leaveHtml = `<div class="mt-3 p-3 bg-light rounded text-muted small">ไม่มีประวัติการลาที่อนุมัติ</div>`;
        }

        Swal.fire({
            title: `<div class="d-flex align-items-center gap-2 text-start">${window.getProfileImgHtml(uid, 40, '', 'width:40px;height:40px;border-radius:50%;object-fit:cover;')} <div><div style="font-size:1.1rem;">${esc(u.name)}</div><div class="text-muted" style="font-size:0.8rem;">${uid}</div></div></div>`,
            html: `
    <div class="text-start mt-3">
                <h6 class="fw-bold border-bottom pb-1">สถิติการทำงาน</h6>
                <div class="row g-2 mb-3">
                    <div class="col-4">
                        <div class="p-2 border rounded bg-light text-center">
                            <div class="small text-muted" style="font-size:0.7rem;">เดือนนี้</div>
                            <div class="fw-bold text-success" style="font-size:1.1rem;">${hMonth.toFixed(2)}</div>
                            <div class="small text-muted" style="font-size:0.7rem;">ชม.</div>
                        </div>
                    </div>
                    <div class="col-4">
                        <div class="p-2 border rounded bg-light text-center">
                            <div class="small text-muted" style="font-size:0.7rem;">ปีนี้</div>
                            <div class="fw-bold text-primary" style="font-size:1.1rem;">${hYear.toFixed(2)}</div>
                            <div class="small text-muted" style="font-size:0.7rem;">ชม.</div>
                        </div>
                    </div>
                    <div class="col-4">
                        <div class="p-2 border rounded bg-light text-center">
                            <div class="small text-muted" style="font-size:0.7rem;">ทั้งหมด</div>
                            <div class="fw-bold text-dark" style="font-size:1.1rem;">${hTotal.toFixed(2)}</div>
                            <div class="small text-muted" style="font-size:0.7rem;">ชม.</div>
                        </div>
                    </div>
                </div>

                <h6 class="fw-bold border-bottom pb-1">สรุปการลาทั้งหมด</h6>
                <div class="p-2 border rounded bg-white text-center shadow-sm">
                    <div class="h4 mb-0 fw-bold text-danger">${totalLeaveDays} วัน</div>
                    <div class="small text-muted">รวมวันลาที่ใช้ไปทั้งหมด</div>
                </div>

                ${leaveHtml}
            </div>`,
            showCloseButton: true,
            confirmButtonText: 'ปิด',
            confirmButtonColor: '#6c757d',
            width: '450px'
        });

    } catch (err) {
        console.error(err);
        Swal.fire('เกิดข้อผิดพลาด', 'ไม่สามารถโหลดข้อมูลสถิติได้', 'error');
    }
};

// --- 📋 SURVEY RESULTS DASHBOARD LOGIC ---
let surveyFavShiftChart, surveyRatingChart;

window.loadSurveyResults = async () => {
    const container = document.getElementById('surveyDataContainer');
    const emptyState = document.getElementById('surveyEmptyState');

    try {
        const snap = await getDocs(query(collection(db, "survey_responses"), orderBy("timestamp", "desc")));
        if (snap.empty) {
            emptyState.innerHTML = '<i class="bi bi-chat-dots text-muted" style="font-size: 3rem;"></i><p class="mt-3 text-muted">ยังไม่มีผู้ตอบแบบสำรวจ</p>';
            return;
        }

        const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        emptyState.classList.add('hidden');
        container.classList.remove('hidden');

        processSurveyData(data);
    } catch (err) {
        console.error("Survey Load Error:", err);
        Swal.fire('Error', 'ไม่สามารถโหลดผลแบบสำรวจได้: ' + err.message, 'error');
    }
};

function processSurveyData(responses) {
    // 1. Overall Stats
    const total = responses.length;
    const statsRow = document.getElementById('surveyStatsRow');
    statsRow.innerHTML = `
    <div class="col-md-3">
        <div class="p-3 bg-white border rounded shadow-sm text-center">
            <small class="text-muted d-block">จำนวนผู้ตอบทั้งหมด</small>
            <h3 class="fw-bold mb-0 text-primary">${total} <small class="fs-6 fw-normal">คน</small></h3>
        </div>
        </div>
        <div class="col-md-3">
            <div class="p-3 bg-white border rounded shadow-sm text-center">
                <small class="text-muted d-block">เฉลี่ยความพอใจ (วนกะ)</small>
                <h3 class="fw-bold mb-0 text-success">${calculateAvg(responses, '3').toFixed(1)} <small class="fs-6 fw-normal">/ 5</small></h3>
            </div>
        </div>
        <div class="col-md-3">
            <div class="p-3 bg-white border rounded shadow-sm text-center">
                <small class="text-muted d-block">เฉลี่ยความยุติธรรม</small>
                <h3 class="fw-bold mb-0 text-info">${calculateAvg(responses, '6').toFixed(1)} <small class="fs-6 fw-normal">/ 5</small></h3>
            </div>
        </div>
        <div class="col-md-3">
            <div class="p-3 bg-white border rounded shadow-sm text-center">
                <small class="text-muted d-block">ต้องการเน้น Preference</small>
                <h3 class="fw-bold mb-0 text-warning">${calculatePrefWeight(responses)}%</h3>
            </div>
        </div>
`;

    // 2. Favorite Shifts Chart
    const shiftCounts = {};
    responses.forEach(r => {
        const val = r.answers['1']?.[0] || 'ไม่ระบุ';
        shiftCounts[val] = (shiftCounts[val] || 0) + 1;
    });
    renderFavShiftChart(shiftCounts);

    // 3. Ratings Chart (Satisfaction vs fairness)
    renderRatingComparisonChart(responses);

    // 4. Feedback List
    const feedbackList = document.getElementById('surveyFeedbackList');
    let fbHtml = '';
    responses.forEach(r => {
        const comment = r.answers['9'] || r.answers['8'] || r.answers['3_reason'] || r.answers['6_reason'];
        if (comment) {
            fbHtml += `
    <div class="p-3 border-bottom">
                <div class="d-flex justify-content-between align-items-start mb-2">
                    <div class="fw-bold text-primary small d-flex align-items-center gap-2">
                        ${window.getProfileImgHtml(r.userId, 24, 'rounded-circle')}
                        ${esc(r.name)} <span class="badge bg-light text-dark fw-normal">${esc(r.dept)}</span>
                    </div>
                    <small class="text-muted">${r.timestamp?.toDate().toLocaleDateString('th-TH')}</small>
                </div>
                <p class="mb-1 small">${comment}</p>
                <div class="d-flex gap-2">
                    ${r.answers['3_reason'] ? `<small class="badge bg-light text-muted fw-normal" title="เหตุผลความพอใจ">💡 ${r.answers['3_reason']}</small>` : ''}
                    ${r.answers['6_reason'] ? `<small class="badge bg-light text-muted fw-normal" title="เหตุผลความยุติธรรม">⚖️ ${r.answers['6_reason']}</small>` : ''}
                </div>
            </div>`;
        }
    });
    feedbackList.innerHTML = fbHtml || '<p class="text-muted text-center p-3">ไม่มีข้อเสนอแนะเพิ่มเติม</p>';

    // 5. Full Table
    const tableBody = document.getElementById('surveyFullTableBody');
    tableBody.innerHTML = responses.map(r => `
    <tr>
            <td>${r.timestamp?.toDate().toLocaleDateString('th-TH')}</td>
            <td>
                <div class="fw-bold">${esc(r.name)}</div>
                <div class="tiny-text text-muted">${esc(r.dept)}</div>
            </td>
            <td>${r.answers['1']?.[0] || '-'}</td>
            <td class="text-center">
                <span class="badge bg-info">วนกะ: ${r.answers['3'] || 0}</span>
                <span class="badge bg-primary">เป็นธรรม: ${r.answers['6'] || 0}</span>
            </td>
            <td class="text-end">
                <button class="btn btn-sm btn-light" onclick="viewFullSurvey('${r.id}')"><i class="bi bi-eye"></i></button>
            </td>
        </tr>
    `).join('');

    // 6. Health & Constraints Summary
    const healthSummary = document.getElementById('surveyHealthSummary');
    const healthCounts = {};
    responses.forEach(r => {
        (r.answers['4'] || []).forEach(h => { healthCounts[h] = (healthCounts[h] || 0) + 1; });
    });
    healthSummary.innerHTML = Object.entries(healthCounts).map(([h, count]) => `
    <div class="col-md-6">
        <div class="p-2 border rounded bg-white d-flex justify-content-between align-items-center">
            <small>${h}</small>
            <span class="badge bg-danger rounded-pill">${count}</span>
        </div>
        </div>
    `).join('') || '<div class="col-12 text-center text-muted">ไม่มีรายงานปัญหาสุขภาพ</div>';
}

function calculateAvg(responses, qId) {
    const list = responses.map(r => parseInt(r.answers[qId]) || 0).filter(v => v > 0);
    return list.length ? (list.reduce((a, b) => a + b, 0) / list.length) : 0;
}

function calculatePrefWeight(responses) {
    let count = 0;
    responses.forEach(r => {
        const val = r.answers['10']?.[0] || '';
        if (val.includes('สูง')) count += 80;
        else if (val.includes('กลาง')) count += 50;
        else if (val.includes('ต่ำ')) count += 20;
    });
    return (count / responses.length).toFixed(0);
}

function renderFavShiftChart(counts) {
    const ctx = document.getElementById('surveyFavShiftChart').getContext('2d');
    if (surveyFavShiftChart) surveyFavShiftChart.destroy();

    surveyFavShiftChart = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: Object.keys(counts),
            datasets: [{
                data: Object.values(counts),
                backgroundColor: ['#6c5ce7', '#00b894', '#00cec9', '#fab1a0', '#ffeaa7']
            }]
        },
        options: {
            responsive: true,
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 10 } } } }
        }
    });
}

function renderRatingComparisonChart(responses) {
    const ctx = document.getElementById('surveyRatingChart').getContext('2d');
    if (surveyRatingChart) surveyRatingChart.destroy();

    const depts = [...new Set(responses.map(r => r.dept))];
    const satData = depts.map(d => calculateAvg(responses.filter(r => r.dept === d), '3'));
    const fairData = depts.map(d => calculateAvg(responses.filter(r => r.dept === d), '6'));

    surveyRatingChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: depts,
            datasets: [
                { label: 'พึงพอใจ', data: satData, backgroundColor: '#a29bfe' },
                { label: 'ยุติธรรม', data: fairData, backgroundColor: '#81ecec' }
            ]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            scales: { x: { min: 0, max: 5 } },
            plugins: { legend: { position: 'bottom' } }
        }
    });
}

window.viewFullSurvey = async (id) => {
    const docSnap = await getDoc(doc(db, "survey_responses", id));
    if (!docSnap.exists()) return;
    const r = docSnap.data();

    let html = `<div class="text-start small" style="max-height: 400px; overflow-y: auto;">`;
    const questions = [
        "1. กะที่ชอบ", "2. การเดินทาง", "3. ความพอใจ", "4. สุขภาพ",
        "5. วันหยุด", "6. ความเป็นธรรม", "7. Extern", "8. ข้อจำกัดอื่น",
        "9. ข้อเสนอแนะ", "10. Preference Weight"
    ];

    questions.forEach((q, i) => {
        const idx = (i + 1).toString();
        const ans = r.answers[idx];
        const reason = r.answers[idx + '_reason'] || r.answers[idx + '_other'] || '';
        html += `
    <div class="mb-3 border-bottom pb-2">
            <div class="fw-bold text-muted mb-1">${q}</div>
            <div class="text-dark">${Array.isArray(ans) ? ans.join(', ') : (ans || '-')}</div>
            ${reason ? `<div class="mt-1 p-2 bg-light rounded text-muted italic">"${esc(reason)}"</div>` : ''}
        </div>`;
    });
    html += `</div>`;

    Swal.fire({
        title: `ผลแบบสำรวจ: ${esc(r.name)} `,
        html: html,
        width: '500px',
        confirmButtonText: 'ปิด'
    });
};
