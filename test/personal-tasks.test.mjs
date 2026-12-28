import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thaiDay, monday, weekday, dueTasks, optionalTaskIO, readResults, taskCards } from '../personal-tasks.js';

const mon = thaiDay(Date.parse('2026-12-28T00:00:00+07:00'));
const task = {title:'งานตัวอย่าง', active:true, days:[0], start:mon};
const open = {id:'a', day:mon, done:false};
const days = (today, cycles = [], change = {}) =>
    dueTasks({a:{...task,...change}}, cycles, today).map(t => t.day);

test('Bangkok midnight and Monday week boundary over New Year', () => {
    assert.equal(thaiDay(Date.parse('2026-12-27T16:59:59Z')), mon - 1);
    assert.equal(weekday(mon),0);
    assert.equal(monday(thaiDay(Date.parse('2027-01-03T23:59:59+07:00'))),mon);
    assert.equal(monday(thaiDay(Date.parse('2027-01-04T00:00:00+07:00'))),mon+7);
});

test('Monday, absence until Wednesday, no phantom missed weeks', () => {
    assert.deepEqual(days(mon),[mon]);
    assert.deepEqual(days(mon+2),[mon]);
    assert.deepEqual(days(mon+7),[mon+7]);
    assert.deepEqual(days(mon+2,[],{start:mon+1}),[]);
});

test('each scheduled day once even with two reads and multiple shifts', () => {
    assert.deepEqual(days(mon+2,[open,open],{days:[0,2]}),[mon,mon+2]);
    assert.deepEqual(days(mon+2,[{...open,done:true}],{days:[0,2]}),[mon+2]);
    assert.equal(dueTasks({a:task,b:task},[],mon).length,2);
});

test('unconfirmed after automatic checkout or unfinished work survives next week', () => {
    for (const result of ['ack','pending']) {
        const state = {...open,history:{punch:{result}}};
        assert.deepEqual(days(mon+1,[state]),[mon]);
        assert.deepEqual(days(mon+7,[state]),[mon,mon+7]);
        assert.deepEqual(days(mon+7,[state],{active:false}),[]);
        assert.deepEqual(days(mon+7,[{...state,done:true}]),[mon+7]);
    }
});

test('missing rules and stalled task requests fail open', async () => {
    assert.equal(await optionalTaskIO(async()=>{throw Error('permission-denied')}),null);
    assert.equal(await optionalTaskIO(()=>new Promise(()=>{}),5),null);
    assert.deepEqual(await optionalTaskIO(async()=>[]),[]);
});

test('outcome required for each task and only pending needs a reason', () => {
    const root = (choice,reason) => ({querySelector:s => ({value:s.startsWith('#') ? reason : choice})});
    assert.throws(()=>readResults(root(),[task]));
    assert.throws(()=>readResults(root('pending','  '),[task]));
    assert.equal(readResults(root('pending',' รอตรวจ '),[task])[0].reason,'รอตรวจ');
    assert.equal(readResults(root('done','ignored'),[task])[0].reason,'');
});

test('task titles and details use supplied HTML escaping', () => {
    const html = taskCards([{title:'<img>',detail:'<script>',day:mon}],true,s=>s.replaceAll('<','&lt;'));
    assert.ok(!html.includes('<img>') && !html.includes('<script>'));
    assert.match(html,/28\/12/);
});
