// Exercise the page's real confirmation callbacks without loading Firebase or LIFF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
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
        window:{}, k70:{}, currentUser:{}, taskCards, readResults, console,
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
                now+=90000;
                if(params.preConfirm) assert.equal(await params.preConfirm(),true);
                return {isConfirmed:false}; // skip the post-save LIFF notification
            }
        }
    };
    runInNewContext(punch,ctx);
    return {ctx,calls};
}

test('reading time excluded from lateness and acknowledgment follows punch',async()=>{
    const {ctx,calls}=fixture();
    await ctx.window.recordTime('เข้างาน');
    assert.deepEqual(calls,['sheet',['เข้างาน',90000],'ack']);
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
