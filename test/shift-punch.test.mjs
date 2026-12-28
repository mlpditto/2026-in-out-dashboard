// Exercise the page's real confirmation callbacks without loading Firebase or LIFF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as tasksApi from '../personal-tasks.js';
import { phoneGrace } from '../phone.js';
import { taskCards, readResults, thaiDay } from '../personal-tasks.js';

process.env.TZ = 'Asia/Bangkok';
const html = readFileSync(new URL('../index.html', import.meta.url),'utf8');
function section(start,end) {
    const a = html.indexOf(start), b = html.indexOf(end,a);
    assert.ok(a >= 0 && b > a);
    return html.slice(a,b);
}
const punch = section('window.recordTime = async','async function loadHistory()');
const noop = () => {};
const sample = {title:'งานตัวอย่าง',day:thaiDay(Date.parse('2026-12-28T10:56:00+07:00'))};
function fixture({tasks=[sample],cafe=false,sales=null}={}) {
    const calls = [];
    let now = Date.parse('2026-12-28T10:56:00+07:00');
    const ctx = {
        window:{}, k70:{}, currentUser:{}, taskGrace:tasksApi.taskGrace, taskCards, readResults, console,
        Date:class extends Date {
            constructor(...args){super(...(args.length ? args : [now]));}
            static now(){return now;}
        },
        isCafeUser:()=>cafe, readCafeSales:()=>sales, parseBaht:()=>({}),
        document:{getElementById:()=>({focus:()=>calls.push('focus')})},
        moneyBox:()=>'', fmtHM:()=>'', escHtml:String, needsPhone:()=>false,
        getShiftInfo:async()=>({}), loadTasks:async()=>tasks,
        setSheetSaving:noop, getPosition:async()=>({}), markSalesOut:noop,
        writeCafeSales:async()=>calls.push('sales'),
        writeAttendance:async(type,pos,info)=>{calls.push([type,info.taskGraceMs]);return {id:'sample'};},
        saveTasks:async(id,answers)=>{calls.push(answers[0].result || 'ack');return true;},
        Swal:{
            getPopup:()=>({querySelector:()=>({value:'done'})}),
            fire:async params=>{
                calls.push('sheet');
                now+=3600000;
                if(params.preConfirm) assert.equal(await params.preConfirm(),true);
                return {isConfirmed:false}; // skip the post-save LIFF notification
            }
        }
    };
    runInNewContext(punch,ctx);
    return {ctx,calls};
}

test('one hour on the confirmation sheet deducts only one minute',async()=>{
    const {ctx,calls}=fixture();
    await ctx.window.recordTime('เข้างาน');
    assert.deepEqual(calls,['sheet',['เข้างาน',60000],'ack']);
});

test('the saved record and delay both enforce the cap independently',async()=>{
    const {ctx}=fixture();
    Object.assign(ctx,{db:{},collection:noop,navigator:{},serverTimestamp:noop,addDoc:async(_,row)=>row});
    runInNewContext(section('async function writeAttendance(', 'function setSheetSaving('),ctx);
    const info={late:true,schedTime:ctx.Date.now()-3600000,taskGraceMs:3600000};
    const row=await ctx.writeAttendance('เข้างาน',{},info,'');
    assert.deepEqual([row.taskGraceMs,row.delayMin],[60000,59]);
    const held = await ctx.writeAttendance('เข้างาน',{}, {...info, late:false, readingTasks:true},true);
    assert.deepEqual([held.isLate,held.delayMin,held.lateReason],[true,59,'']);
});

test('admin ignores excess task grace even on an old record',()=>{
    const src=readFileSync(new URL('../admin.js',import.meta.url),'utf8');
    const ctx={phoneGrace,taskGrace:tasksApi.taskGrace};
    runInNewContext(src.slice(src.indexOf('const LATE_GRACE_MIN'),src.indexOf('// key is ')),ctx);
    const at=new Date('2026-12-28T11:00:00+07:00');
    assert.equal(ctx.calcLateMinutes(at,'10:00 - 19:00',{taskGraceMs:3600000}),59);
});

test('task grace is finite, positive and bounded',()=>{
    assert.equal(tasksApi.TASK_GRACE_MS,60000);
    for(const taskGraceMs of [-1,NaN,Infinity,'invalid','3600000',null,undefined,true]){
        assert.equal(tasksApi.taskGrace({taskGraceMs}),0);
    }
    assert.equal(tasksApi.taskGrace({taskGraceMs:27000}),27000);
    assert.equal(tasksApi.taskGrace({taskGraceMs:3600000}),60000);
});

test('task reads keep the short timeout while writes wait six seconds',async()=>{
    const timeouts=[];
    const ctx={optionalTaskIO:(_,ms)=>timeouts.push(ms)};
    runInNewContext(section('function loadTasks()', 'let pendingRevision'),ctx);
    ctx.loadTasks();
    ctx.saveTasks('sample',[]);
    assert.deepEqual(timeouts,[undefined,6000]);
    const timers=[];
    const source=readFileSync(new URL('../personal-tasks.js',import.meta.url),'utf8');
    const io=source.slice(source.indexOf('async function optionalTaskIO'),source.indexOf('export function readResults'));
    const clock={setTimeout:(_,ms)=>timers.push(ms),clearTimeout:noop};
    runInNewContext(io,clock);
    await clock.optionalTaskIO(async()=>true);
    assert.deepEqual(timers,[2200]);
});

test('CAFE requires sales first and saves once before punch and result',async()=>{
    const missing=fixture({cafe:true});
    await missing.ctx.window.recordTime('ออกงาน');
    assert.deepEqual(missing.calls,['focus']);
    const {ctx,calls}=fixture({cafe:true,sales:{}});
    await ctx.window.recordTime('ออกงาน');
    assert.deepEqual(calls,['sheet','sales',['ออกงาน',undefined],'done']);
});

test('unavailable tasks do not block either punch',async()=>{
    for(const type of ['เข้างาน','ออกงาน']){
        const {ctx,calls}=fixture({tasks:null});
        await ctx.window.recordTime(type);
        assert.deepEqual(calls,['sheet',[type,type==='เข้างาน'?0:undefined]]);
    }
});

test('23:00 and retroactive auto checkout only write attendance',async()=>{
    const {ctx,calls}=fixture();
    Object.assign(ctx,{
        AUTO_OUT:{capMs:9*3600000},db:{},collection:(_,name)=>name,loadHistory:noop,
        navigator:{geolocation:{getCurrentPosition:fn=>fn({coords:{}})}},
        addDoc:async(name,data)=>calls.push([name,data.autoTrigger,data.timestamp.getHours()])
    });
    runInNewContext(section('async function writeAutoOut(', 'async function closeForgottenShift(')
        + section('async function performAutoCheckoutLegacy(', 'async function loadSchedule()'),ctx);
    await ctx.performAutoCheckoutLegacy();
    await ctx.writeAutoOut({at:new Date('2026-12-27T21:00:00+07:00'),dayMs:0},'next-open');
    assert.deepEqual(calls,['sheet',['attendance',undefined,23],['attendance','next-open',21]]);
});
