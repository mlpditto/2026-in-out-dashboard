// Bound both new punches and older values read by the admin timeline.
export const TASK_GRACE_MS = 60_000;
export function taskGrace(record) {
    const ms = record?.taskGraceMs;
    return Number.isFinite(ms) && ms > 0 ? Math.min(ms, TASK_GRACE_MS) : 0;
}

// A day number is a calendar date in Bangkok, independent of the device timezone.
export const thaiDay = (ms = Date.now()) => Math.floor((ms + 7 * 3600000) / 86400000);
export const weekday = day => (day + 3) % 7; // Monday = 0
export const monday = day => day - weekday(day);
export const dayLabel = day => new Date(day * 86400000).toISOString().slice(5, 10).split('-').reverse().join('/');

// Only actual attempts cross the week boundary. An unworked scheduled date
// becomes due on the next attendance in its week. One row per scheduled date.
export function dueTasks(defs, cycles, today) {
    const due = new Map();
    for (const [id, task] of Object.entries(defs || {})) {
        if (!task.active) continue;
        const add = day => due.set(id + '_' + day, { ...task, id, day });
        for (let day = Math.max(task.start, monday(today)); day <= today; day++) {
            if (task.days.includes(weekday(day))) add(day);
        }
        for (const cycle of cycles) {
            if (cycle.id !== id || cycle.day < task.start || cycle.day > today) continue;
            if (cycle.done) due.delete(id + '_' + cycle.day);
            else add(cycle.day);
        }
    }
    return [...due.values()].sort((a,b) => a.day - b.day);
}

export async function optionalTaskIO(run, ms = 2200) {
    let timer;
    try {
        return await Promise.race([run(), new Promise(resolve => {
            timer = setTimeout(() => resolve(null), ms);
        })]);
    } catch { return null; }
    finally { clearTimeout(timer); }
}

export function readResults(root, tasks) {
    return tasks.map((task, i) => {
        const choice = root.querySelector('[name="outcome' + i + '"]:checked')?.value;
        if (!choice) throw Error('เลือกผลของทุกงานก่อนออกงาน');
        const reason = choice === 'pending' ? root.querySelector('#why' + i).value.trim() : '';
        if (choice === 'pending' && !reason) throw Error('กรุณาระบุเหตุผลสั้น ๆ สำหรับงานที่ยังไม่เสร็จ');
        return { ...task, result: choice, reason };
    });
}

export function taskCards(tasks, isOut, escape) {
    return tasks.map(({title, detail, day}, i) => `
        <div class="shift-task"><fieldset class="border-0 p-0 m-0"><legend>${escape(title)} <small>· ${dayLabel(day)}</small></legend>
        ${detail ? '<div>' + escape(detail) + '</div>' : ''}
        ${isOut ? `<div class="d-flex flex-wrap gap-3 mt-1">
            <label><input type="radio" name="outcome${i}" value="done"> เรียบร้อยแล้ว</label>
            <label><input type="radio" name="outcome${i}" value="pending"> ยังไม่เสร็จ</label>
        </div><input hidden id="why${i}" class="form-control mt-2" maxlength="160" placeholder="เหตุผลสั้น ๆ" aria-label="เหตุผลที่ยังไม่เสร็จ">` : ''}
        </fieldset></div>`).join('');
}
