/**
 * Turns a built report into the email (subject, HTML, plain text) and CSV attachments.
 * Inline styles only: Gmail drops most <style> rules.
 */
const { thaiDate } = require('./time');

const ADMIN_URL = 'https://mlpditto.github.io/2026-in-out-dashboard/admin.html';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const h2 = n => Number(n || 0).toFixed(2);
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(2);
const shortDates = list => list.map(d => thaiDate(d, { withYear: false, withDay: true })).join(', ');

function weekLabel(range) {
    return `${thaiDate(range.startKey, { withYear: false })} – ${thaiDate(range.endKey)}`;
}

function subjectFor(report) {
    return `สรุปชั่วโมงทำงาน CAFE · ${weekLabel(report.range)}`;
}

/** Human sentences for everything that needs a second look. */
function warningLines(p) {
    const f = p.flags;
    const out = [];
    if (f.forgotOut.length) out.push(`ลืมกดออก ${f.forgotOut.length} วัน (${shortDates(f.forgotOut)}) ชั่วโมงวันนั้นไม่ถูกนับ`);
    if (f.autoOut && f.autoOut.length) out.push(`ออกงานอัตโนมัติ ${f.autoOut.length} วัน (${shortDates(f.autoOut)}) นับไม่เกิน 9 ชม./วัน`);
    if (f.orphanOut.length) out.push(`มีเวลาออกแต่ไม่มีเวลาเข้า ${f.orphanOut.length} วัน (${shortDates(f.orphanOut)})`);
    if (f.capped.length) out.push(`เกินเพดาน 12.5 ชม./วัน ถูกตัด ${f.capped.length} วัน (${shortDates(f.capped)})`);
    if (f.outOfRadius) out.push(`ลงเวลานอกรัศมีร้าน ${f.outOfRadius} ครั้ง`);
    if (f.noShow.length) out.push(`มีกะแต่ไม่มีลงเวลา ${f.noShow.length} วัน (${shortDates(f.noShow)})`);
    return out;
}

function warningIcons(p) {
    const f = p.flags;
    const icons = [];
    if (f.forgotOut.length || f.orphanOut.length || (f.autoOut && f.autoOut.length)) icons.push('⏰');
    if (f.capped.length) icons.push('✂️');
    if (f.outOfRadius) icons.push('📍');
    if (f.noShow.length) icons.push('❓');
    return icons.length ? `⚠️ ${icons.join(' ')}` : '';
}

const TH = 'padding:8px 6px;font-size:12px;color:#6b4f3a;font-weight:600;border-bottom:2px solid #e7d7c9;';
const TD = 'padding:8px 6px;font-size:13px;color:#2b2118;border-bottom:1px solid #f0e6dc;';

function card(label, value, color = '#2b2118') {
    return `<td style="padding:4px;width:33%;">
      <div style="background:#fff;border:1px solid #eadccf;border-radius:10px;padding:10px 12px;">
        <div style="font-size:11px;color:#8a6d57;">${esc(label)}</div>
        <div style="font-size:18px;font-weight:700;color:${color};margin-top:2px;">${value}</div>
      </div></td>`;
}

function renderHtml(report, { generatedAt = new Date() } = {}) {
    const { people, totals, range } = report;
    const diffColor = n => (n < 0 ? '#b42318' : n > 0 ? '#1d7a46' : '#2b2118');

    const rows = people.map((p, i) => `
      <tr style="background:${i % 2 ? '#fffaf5' : '#ffffff'};">
        <td style="${TD}text-align:left;"><div style="font-weight:600;">${esc(p.name)}</div>${p.empId ? `<div style="font-size:11px;color:#8a6d57;">${esc(p.empId)}</div>` : ''}</td>
        <td style="${TD}text-align:center;">${p.workDays}${p.leaveDays ? `<div style="font-size:11px;color:#8a6d57;">ลา ${p.leaveDays}</div>` : ''}</td>
        <td style="${TD}text-align:right;font-weight:700;">${h2(p.totalHours)}</td>
        <td style="${TD}text-align:right;">${h2(p.scheduledHours)}</td>
        <td style="${TD}text-align:right;color:${diffColor(p.diffHours)};">${signed(p.diffHours)}</td>
        <td style="${TD}text-align:center;">${p.lateCount ? `${p.lateCount} / ${p.lateMinutes} น.` : '–'}</td>
        <td style="${TD}text-align:center;white-space:nowrap;">${warningIcons(p) || '–'}</td>
      </tr>`).join('');

    const flagged = people.filter(p => p.hasWarning);
    const warnBlock = flagged.length ? `
      <h3 style="font-size:15px;color:#6b4f3a;margin:22px 0 8px;">⚠️ รายการที่ควรตรวจ</h3>
      ${flagged.map(p => `
        <div style="background:#fff8eb;border-left:4px solid #e9a23b;border-radius:6px;padding:8px 12px;margin-bottom:8px;">
          <div style="font-weight:600;font-size:13px;color:#2b2118;">${esc(p.name)}</div>
          <ul style="margin:4px 0 0 18px;padding:0;font-size:12px;color:#5c4636;">
            ${warningLines(p).map(l => `<li>${esc(l)}</li>`).join('')}
          </ul>
        </div>`).join('')}` : `
      <p style="font-size:13px;color:#1d7a46;margin:18px 0 0;">✅ ไม่มีรายการผิดปกติในสัปดาห์นี้</p>`;

    const body = people.length === 0
        ? `<p style="font-size:14px;color:#5c4636;">ไม่พบพนักงานแผนก CAFE ที่อนุมัติแล้วในระบบ</p>`
        : `${report.hasAnyAttendance ? '' : `<p style="background:#fff8eb;border-radius:8px;padding:10px 12px;font-size:13px;color:#7a4d00;">สัปดาห์นี้ไม่มีข้อมูลลงเวลาของพนักงาน CAFE เลย</p>`}
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:0 -4px 14px;">
        <tr>${card('พนักงาน CAFE', `${people.length} คน`)}${card('ชั่วโมงรวม', h2(totals.totalHours))}${card('ชั่วโมงตามกะ', h2(totals.scheduledHours))}</tr>
        <tr>${card('ต่างจากกะ', signed(totals.diffHours), diffColor(totals.diffHours))}${card('มาสาย', `${totals.lateCount} ครั้ง / ${totals.lateMinutes} น.`)}${card('คนที่มี ⚠️', `${totals.warnings} คน`, totals.warnings ? '#b45309' : '#1d7a46')}</tr>
      </table>
      <table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;background:#fff;border:1px solid #eadccf;border-radius:10px;">
        <thead><tr>
          <th style="${TH}text-align:left;">พนักงาน</th>
          <th style="${TH}text-align:center;">วันทำงาน</th>
          <th style="${TH}text-align:right;">ชม.รวม</th>
          <th style="${TH}text-align:right;">ตามกะ</th>
          <th style="${TH}text-align:right;">ต่าง</th>
          <th style="${TH}text-align:center;">สาย (ครั้ง/นาที)</th>
          <th style="${TH}text-align:center;">⚠️</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${warnBlock}`;

    return `<!doctype html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(subjectFor(report))}</title></head>
<body style="margin:0;padding:0;background:#f6efe8;font-family:'Sarabun','Noto Sans Thai','Leelawadee UI',Tahoma,Arial,sans-serif;">
  <div style="max-width:760px;margin:0 auto;padding:20px 14px;">
    <div style="background:#6b4f3a;color:#fff;border-radius:14px 14px 0 0;padding:16px 20px;">
      <div style="font-size:12px;opacity:.85;">☕ MLP IN-OUT · รายงานประจำสัปดาห์</div>
      <div style="font-size:20px;font-weight:700;margin-top:4px;">สรุปชั่วโมงทำงานแผนก CAFE</div>
      <div style="font-size:13px;opacity:.9;margin-top:2px;">จันทร์ ${esc(thaiDate(range.startKey))} – อาทิตย์ ${esc(thaiDate(range.endKey))}</div>
    </div>
    <div style="background:#fbf6f1;border:1px solid #eadccf;border-top:0;border-radius:0 0 14px 14px;padding:16px 16px 18px;">
      ${body}
      <div style="margin-top:20px;padding-top:12px;border-top:1px dashed #e0cfc0;font-size:11px;color:#8a6d57;line-height:1.6;">
        ชั่วโมงคิดจากคู่ เข้างาน→ออกงาน ในวันเดียวกัน (เหมือนหน้า admin) ตัดเพดาน 12.5 ชม./วัน ไม่ใช้ตัวคูณ GPS ·
        ชั่วโมงตามกะคิดจากตารางเวรที่มีเวลา เช่น C7 07:30–16:30 = 9 ชม. · สายเมื่อเข้าเกินเวลาเริ่มกะ 5 นาที ·
        ⏰ ลืมกดเข้า/ออก ✂️ ถูกตัดเพดาน 📍 นอกรัศมี 500 ม. ❓ มีกะแต่ไม่ลงเวลา · ไฟล์ CSV แนบรายคนและรายวัน<br>
        <a href="${ADMIN_URL}" style="color:#8a5a2b;">เปิดหน้า admin</a> · สร้างเมื่อ ${esc(generatedAt.toISOString().replace('T', ' ').slice(0, 16))} UTC
      </div>
    </div>
  </div>
</body></html>`;
}

function renderText(report) {
    const lines = [subjectFor(report), ''];
    if (!report.people.length) lines.push('ไม่พบพนักงานแผนก CAFE ที่อนุมัติแล้วในระบบ');
    report.people.forEach(p => {
        lines.push(`${p.name}: ทำงาน ${p.workDays} วัน · ${h2(p.totalHours)} ชม. (ตามกะ ${h2(p.scheduledHours)}, ต่าง ${signed(p.diffHours)}) · สาย ${p.lateCount} ครั้ง/${p.lateMinutes} นาที`);
        warningLines(p).forEach(w => lines.push(`  ⚠️ ${w}`));
    });
    lines.push('', `รวม ${h2(report.totals.totalHours)} ชม. · ตามกะ ${h2(report.totals.scheduledHours)} ชม.`);
    return lines.join('\n');
}

// --- CSV (UTF-8 with BOM so Excel shows Thai, CRLF rows) ---

function csvCell(v) {
    if (typeof v === 'number') return String(v);
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keep Excel from running a name as a formula
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows) {
    return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function renderSummaryCsv(report) {
    const header = ['รหัสพนักงาน', 'ชื่อ', 'แผนก', 'วันทำงาน', 'วันลา', 'ชั่วโมงรวม', 'ชั่วโมงตามกะ', 'ต่าง',
        'สาย (ครั้ง)', 'สาย (นาที)', 'ลืมกดออก (วัน)', 'ออกแต่ไม่มีเข้า (วัน)', 'ถูกตัดเพดาน (วัน)', 'นอกรัศมี (ครั้ง)', 'มีกะไม่ลงเวลา (วัน)', 'หมายเหตุ'];
    const rows = report.people.map(p => [p.empId, p.name, p.dept, p.workDays, p.leaveDays, p.totalHours, p.scheduledHours, p.diffHours,
        p.lateCount, p.lateMinutes, p.flags.forgotOut.length, p.flags.orphanOut.length, p.flags.capped.length, p.flags.outOfRadius, p.flags.noShow.length,
        warningLines(p).join(' | ')]);
    return toCsv([header, ...rows]);
}

const KIND_TH = { shift: 'มีกะ', leave: 'ลา', off: 'หยุด', other: 'อื่น ๆ', none: '' };

function renderDailyCsv(report) {
    const header = ['วันที่', 'รหัสพนักงาน', 'ชื่อ', 'ตารางเวร', 'ประเภทวัน', 'เข้า (แรก)', 'ออก (สุดท้าย)', 'ชั่วโมง', 'ชั่วโมงก่อนตัดเพดาน',
        'ชั่วโมงตามกะ', 'สาย (นาที)', 'หมายเหตุ'];
    const rows = [];
    report.people.forEach(p => p.days.forEach(d => {
        const notes = [];
        if (d.openIn) notes.push('ลืมกดออก');
        if (d.autoOut) notes.push('ออกงานอัตโนมัติ (นับไม่เกิน 9 ชม.)');
        if (d.orphanOut) notes.push('ออกแต่ไม่มีเข้า');
        if (d.capped) notes.push('ถูกตัดเพดาน');
        if (d.outOfRadius) notes.push(`นอกรัศมี ${d.outOfRadius} ครั้ง`);
        if (d.kind === 'shift' && !d.firstIn && !d.lastOut) notes.push('มีกะแต่ไม่ลงเวลา');
        rows.push([d.date, p.empId, p.name, d.shiftDetail, KIND_TH[d.kind] || '', d.firstIn, d.lastOut, d.hours, d.rawHours,
            d.plannedHours, d.lateMinutes, notes.join(' | ')]);
    }));
    return toCsv([header, ...rows]);
}

function renderEmail(report, opts = {}) {
    const tag = report.range.startKey;
    return {
        subject: subjectFor(report),
        html: renderHtml(report, opts),
        text: renderText(report),
        attachments: [
            { filename: `cafe-hours-summary-${tag}.csv`, content: renderSummaryCsv(report), contentType: 'text/csv; charset=utf-8' },
            { filename: `cafe-hours-daily-${tag}.csv`, content: renderDailyCsv(report), contentType: 'text/csv; charset=utf-8' }
        ]
    };
}

module.exports = { renderEmail, renderHtml, renderText, renderSummaryCsv, renderDailyCsv, warningLines, csvCell, subjectFor };
