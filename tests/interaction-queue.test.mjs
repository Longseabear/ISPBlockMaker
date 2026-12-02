import {initialProject} from '../server/model.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {InteractionQueue} from '../server/interaction-queue.mjs';
import {Interaction} from '../server/interaction.mjs';
function fixture(t){
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'isp-queue-'));
 const sent=[];
 const m={workspace,chats:[],async save(){},async sendNow(v){sent.push(v);this.chats.find(c=>c.id===v.chatId).busy=true;},async interrupt(id){this.chats.find(c=>c.id===id).busy=false;}};
 const queue=new InteractionQueue(m);t.after(()=>{queue.stop();fs.rmSync(workspace,{recursive:true,force:true});});return {m,queue,sent,workspace};
}
test('pending instructions remain FIFO, editable, removable and idempotent without a browser',async t=>{
 const {m,queue,sent}=fixture(t);const a=await queue.submit({text:'A'});
 const requestId=crypto.randomUUID();const b=await queue.submit({chatId:a.id,text:'B',requestId});
 await queue.submit({chatId:a.id,text:'B',requestId});
 const c=await queue.submit({chatId:a.id,text:'C'});
 const d=await queue.submit({chatId:a.id,text:'D'});
 assert.deepEqual(m.chats[0].queue.map(q=>q.text),['B','C','D']);
 await queue.edit(a.id,{id:b.queueId,text:'B edited'});await queue.edit(a.id,{id:d.queueId,remove:true});
 m.chats[0].busy=false;await queue.drain();m.chats[0].busy=false;await queue.drain();
 assert.deepEqual(sent.map(v=>v.text),['A','B edited','C']);assert.equal(m.chats[0].queue.length,0);
 assert.equal((await queue.submit({chatId:a.id,text:'B',requestId})).duplicate,true);
});
test('stop-and-send prioritizes the new instruction and retains the old queue',async t=>{
 const {m,queue,sent}=fixture(t);const a=await queue.submit({text:'A'});await queue.submit({chatId:a.id,text:'B'});
 await queue.submit({chatId:a.id,text:'urgent',stopFirst:true});
 assert.deepEqual(sent.map(v=>v.text),['A','urgent']);assert.deepEqual(m.chats[0].queue.map(q=>q.text),['B']);
});
test('failed dispatch pauses and retains pending instructions until resume',async t=>{
 const {m,queue,sent}=fixture(t);const send=m.sendNow;m.sendNow=async()=>{throw Error('offline');};
 const a=await queue.submit({text:'A'});assert.equal(m.chats[0].queuePaused,true);assert.equal(m.chats[0].queue.length,1);
 m.sendNow=send;await queue.drain();assert.equal(sent.length,0);
 await queue.edit(a.id,{resume:true});await queue.drain();assert.equal(sent[0].text,'A');
});
test('pinned context does not serialize different chats, including shared or unknown implementation paths',async t=>{
 const {m,queue,sent,workspace}=fixture(t);fs.mkdirSync(path.join(workspace,'project'));
 fs.writeFileSync(path.join(workspace,'project/graph.json'),JSON.stringify({...initialProject,edges:[],blocks:[['a','same.py'],['b','./SAME.py'],['c','other.py'],['empty','']].map(([id,implementation])=>({...initialProject.blocks[0],id,implementation}))}));
 for(const blockId of ['a','a','b','c','empty','missing',''])await queue.submit({text:'Work '+sent.length,blockId});
 assert.equal(sent.length,7);assert.ok(m.chats.every(c=>c.busy&&!c.queue.length&&!c.queueReason));
});
test('server restart preserves pending instructions but requires explicit resume',async t=>{
 const {workspace}=fixture(t);fs.mkdirSync(path.join(workspace,'.isp'));const id=crypto.randomUUID();
 fs.writeFileSync(path.join(workspace,'.isp/interaction.json'),JSON.stringify({chats:[{id,provider:'claude',items:[],busy:true,queue:[{id:crypto.randomUUID(),text:'B',state:'dispatching'}]}]}));
 const app=new Interaction({workspace,env:process.env});t.after(()=>app.close());
 assert.equal(app.chats[0].queuePaused,true);assert.equal(app.chats[0].queue[0].text,'B');assert.match(app.chats[0].queueReason,/불확실/);
 await app.queue.drain();assert.equal(app.chats[0].busy,false);
});

test('whole-project conversations run independently while each follow-up waits for its own chat',async t=>{
 const {m,queue,sent}=fixture(t);
 const a=await queue.submit({text:'Existing project work'});
 const b=await queue.submit({text:'New conversation'});
 await queue.submit({chatId:a.id,text:'A follow-up'});await queue.submit({chatId:b.id,text:'B follow-up'});
 assert.deepEqual(sent.map(v=>v.text),['Existing project work','New conversation']);
 assert.equal(m.chats[0].busy,true);assert.equal(m.chats[1].busy,true);
 assert.equal(m.chats[1].queueReason,'현재 작업 완료 후 실행');
 m.chats[1].busy=false;m.chats[1].status='completed';
 await queue.drain();
 assert.deepEqual(sent.map(v=>v.text),['Existing project work','New conversation','B follow-up']);
 assert.deepEqual(m.chats[0].queue.map(q=>q.text),['A follow-up']);
 assert.equal(m.chats[1].queueReason,'');
});
test('storage failure prevents execution and preserves the request for recovery',async t=>{
 const {m,queue,sent}=fixture(t);m.save=async()=>{throw Error('disk full');};
 await assert.rejects(queue.submit({text:'A'}),/disk full/);assert.equal(sent.length,0);assert.equal(m.chats[0].queue[0].text,'A');
});
