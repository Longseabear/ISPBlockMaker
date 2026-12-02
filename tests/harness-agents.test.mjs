import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {Harness} from '../server/harness.mjs';
import {claimStep,reportStep} from '../server/harness-agent.mjs';
import {saveHarness} from '../server/harness-authoring.mjs';
import {createStore} from '../server/store.mjs';
import {saveRecipe} from '../server/recipes.mjs';
import {McpAgents} from '../server/mcp-agents.mjs';
const wait=async fn=>{for(let i=0;i<300;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('timeout');};
const actor=(source='external')=>({id:crypto.randomUUID(),label:'Agent',source});
const report=(claim,extra={})=>({runId:claim.run_id,attemptId:claim.attempt_id,claimId:claim.claim_id,submissionId:crypto.randomUUID(),outcome:'completed',summary:'Implemented and inspected output',evidence:['project/output.txt'],...extra});
test('terminal run identity can retain owned resources while rotating credentials and session source',()=>{
 const agents=new McpAgents(),first=agents.issue('Step A','harness:run','terminal:a');agents.revoke(first.id);
 const second=agents.issue('Step B','harness:run','terminal:b');assert.equal(second.id,first.id);assert.equal(agents.authenticate(first.token),null);assert.equal(agents.authenticate(second.token).source,'terminal:b');agents.forget(second.id);assert.equal(agents.records.size,0);
});
function fixture(t,options={}){
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'isp-harness-agents-')),store=createStore(path.join(workspace,'.isp'),path.join(workspace,'graph.json'));
 const h=new Harness({workspace,store,interaction:()=>{throw Error('Unexpected Interaction worker');},...options});
 const save=steps=>saveHarness(store,{revision:store.get().revision,diagramId:'flow',name:'Agent-built flow',steps});
 t.after(async()=>{await h.close();fs.rmSync(workspace,{recursive:true,force:true,maxRetries:10,retryDelay:100});});return {h,store,workspace,save};
}
test('attached agent executes work, server executes real validation and user gate stays pending',async t=>{
 const {h,save,workspace}=fixture(t),owner=actor();
 saveRecipe(workspace,{version:1,id:'verify',title:'Verify',executable:process.execPath,args:['-e',"require('fs').writeFileSync(process.argv[1],'verified')",'{{runDir}}/evidence.txt'],expectedOutputs:['{{runDir}}/evidence.txt']},{expectedHash:null});
 save([{id:'work',name:'Implement',step:{kind:'agent',prompt:'Implement'},pass:'verify'},{id:'verify',name:'Verify',step:{kind:'run',recipeId:'verify'},pass:'gate'},{id:'gate',name:'Review',step:{kind:'manual'}}]);
 const r=h.start({diagramId:'flow',execution:'attached'},owner),claim=await claimStep(h,{runId:r.id},owner);
 assert.equal(claim.status,'assigned');assert.equal(JSON.parse(fs.readFileSync(claim.context_path,'utf8')).runId,r.id);
 const input=report(claim);reportStep(h,input,owner);assert.equal(reportStep(h,input,owner).duplicate,true);
 await wait(()=>r.status==='waiting');assert.equal(r.currentStep,'gate');assert.equal(fs.readFileSync(r.attempts[1].result.outputs[0].absolutePath,'utf8'),'verified');
 assert.equal((await claimStep(h,{runId:r.id},owner)).next_action,'wait_for_user');
 assert.throws(()=>reportStep(h,{...input,summary:'changed'},owner),/different/);
 await h.control(r.id,'pass');assert.equal(r.status,'completed');
});
test('assignments reject another agent, survive duplicate claims and fence stopped results',async t=>{
 const {h,save}=fixture(t),owner=actor(),other=actor();save([{id:'a',name:'Work',step:{kind:'agent',prompt:'Work'}}]);
 const input={diagramId:'flow',execution:'attached',requestId:crypto.randomUUID()},r=h.start(input,owner);
 assert.equal(h.start(input,owner).id,r.id);assert.throws(()=>h.start(input,other),/requestId/);
 const [one,two]=await Promise.all([claimStep(h,{runId:r.id},owner),claimStep(h,{runId:r.id},owner)]);assert.equal(one.claim_id,two.claim_id);
 await assert.rejects(()=>claimStep(h,{runId:r.id},other),/다른/);assert.throws(()=>reportStep(h,report(one),other),/담당/);
 await h.control(r.id,'stop');assert.throws(()=>reportStep(h,report(one),owner),/중지/);await wait(()=>!h.controllers.size);assert.equal(r.attempts[0].assignment.state,'revoked');
});
test('connection loss pauses and an explicit resumed owner gets a fresh fenced attempt',async t=>{
 let alive=true;const {h,save}=fixture(t,{agentAlive:()=>alive}),owner=actor(),next=actor();save([{id:'a',name:'Work',step:{kind:'agent',prompt:'Work'}}]);
 const r=h.start({diagramId:'flow',execution:'attached'},owner),old=await claimStep(h,{runId:r.id},owner);alive=false;
 await wait(()=>r.status==='paused'&&!h.controllers.size);assert.equal(r.attempts[0].status,'error');alive=true;
 await h.control(r.id,'resume',{version:r.version},next);const fresh=await claimStep(h,{runId:r.id},next);assert.notEqual(fresh.attempt_id,old.attempt_id);
 assert.throws(()=>reportStep(h,report(old),owner),/중지/);reportStep(h,report(fresh),next);await wait(()=>r.status==='completed');
});
test('terminal worker is launched and retired without any Interaction execution',async t=>{
 const launched=[],retired=[];const sessionId=crypto.randomUUID();const {h,save}=fixture(t,{launchTerminal:async input=>{launched.push(input);return {sessionId,agent:input.provider,blockId:input.blockId};},terminalAlive:()=>true,finishTerminal:async id=>retired.push(id)});
 save([{id:'a',name:'Work',step:{kind:'agent',prompt:'Work'}}]);const r=h.start({diagramId:'flow',execution:'terminal',provider:'codex'});
 await wait(()=>r.worker);assert.equal(launched[0].provider,'codex');assert.match(launched[0].prompt,/claim_harness_step/);
 await assert.rejects(()=>claimStep(h,{runId:r.id},actor('chat:'+sessionId)),/다른 세션/);
 const owner=actor('terminal:'+sessionId),claim=await claimStep(h,{runId:r.id},owner);reportStep(h,report(claim),owner);await wait(()=>r.status==='completed');assert.deepEqual(retired,[sessionId]);
});
test('Interaction text completion without MCP report pauses instead of inventing a pass',async t=>{
 const chats=[],{h,save}=fixture(t,{interaction:()=>({chats,async save(){},async send(){chats.push({id:'chat',busy:false,status:'completed',items:[{type:'agentMessage',text:'all done'}]});return{id:'chat'};}})});
 save([{id:'a',name:'Work',step:{kind:'agent',prompt:'Work'}}]);const r=h.start({diagramId:'flow'});await wait(()=>r.status==='paused');assert.match(r.attempts[0].error,/결과를 제출하지/);assert.equal(r.attempts[0].report,undefined);
});
test('managed Interaction waits for reported turn completion and reuses its conversation',async t=>{
 const chats=[],calls=[];const {h,save}=fixture(t,{interaction:()=>({chats,async save(){},async interrupt(){chats[0].busy=false;},async send(input){calls.push(input);if(!chats.length)chats.push({id:'managed-chat',busy:true,status:'running',items:[]});else Object.assign(chats[0],{busy:true,status:'running'});return{id:chats[0].id};}})});
 save([{id:'a',name:'First',step:{kind:'agent',prompt:'First'},pass:'b'},{id:'b',name:'Second',step:{kind:'agent',prompt:'Second'}}]);const r=h.start({diagramId:'flow'}),owner=actor('chat:managed-chat');
 let claim=await claimStep(h,{runId:r.id},owner);reportStep(h,report(claim),owner);await new Promise(r=>setTimeout(r,130));assert.equal(r.currentStep,'a');
 Object.assign(chats[0],{busy:false,status:'completed'});await wait(()=>r.currentStep==='b');claim=await claimStep(h,{runId:r.id},owner);assert.equal(calls[1].chatId,'managed-chat');
 reportStep(h,report(claim),owner);Object.assign(chats[0],{busy:false,status:'completed'});await wait(()=>r.status==='completed');
});
test('blocked report, deadline and restart preserve evidence without replaying work',async t=>{
 const {h,save,workspace,store}=fixture(t),owner=actor();save([{id:'a',name:'Work',step:{kind:'agent',prompt:'Work'}}]);
 const r=h.start({diagramId:'flow',execution:'attached'},owner),claim=await claimStep(h,{runId:r.id},owner);reportStep(h,report(claim,{outcome:'blocked',summary:'Missing dataset'}),owner);await wait(()=>r.status==='paused'&&!h.controllers.size);assert.equal(r.attempts[0].report.summary,'Missing dataset');
 await h.control(r.id,'resume',{},owner);const next=await claimStep(h,{runId:r.id},owner);r.attempts.at(-1).assignment.deadline=Date.now()-1;assert.throws(()=>reportStep(h,report(next),owner),/만료/);await wait(()=>r.status==='paused'&&!h.controllers.size);
 await h.control(r.id,'resume',{},owner);await claimStep(h,{runId:r.id},owner);const reopened=new Harness({workspace,store,interaction:()=>null});t.after(()=>reopened.close());assert.equal(reopened.get(r.id).status,'paused');assert.equal(reopened.get(r.id).attempts.at(-1).status,'interrupted');
});
test('compact authoring is revision-checked, preserves manual edits and never executes',t=>{
 const {h,save,store}=fixture(t);save([{id:'a',name:'Review',description:'Original',step:{kind:'manual'}}]);
 let p=store.get();p.blocks.find(b=>b.id==='a').detail='User notes';p.blocks.find(b=>b.id==='a').position={x:123,y:456};p.diagrams.find(d=>d.id==='flow').harness.maxVisits=17;store.graph(p,p.revision);
 const input={revision:store.get().revision,diagramId:'flow',name:'Revised',steps:[{id:'a',name:'Review updated',step:{kind:'manual'}}]};saveHarness(store,input);
 assert.equal(store.get().blocks.find(b=>b.id==='a').detail,'User notes');assert.deepEqual(store.get().blocks.find(b=>b.id==='a').position,{x:123,y:456});assert.equal(h.runs.length,0);
 assert.equal(store.get().diagrams.find(d=>d.id==='flow').harness.maxVisits,17);
 assert.throws(()=>saveHarness(store,input),/변경/);assert.throws(()=>save([{id:'b',name:'Other',step:{kind:'manual'}}]),/removeMissing/);
 const revision=store.get().revision;assert.throws(()=>save([{id:'a',name:'Review',step:{kind:'manual'},pass:'missing'}]),/Unknown/);assert.equal(store.get().revision,revision);
});
