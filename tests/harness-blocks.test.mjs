import {claimStep,reportStep} from '../server/harness-agent.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {z} from 'zod';
import {Harness} from '../server/harness.mjs';
import {createHarnessBlockRegistry,contextValue} from '../server/harness-block-types.mjs';
import {saveScenario,deleteScenario} from '../server/scenarios.mjs';
import {saveRecipe} from '../server/recipes.mjs';
import {createStore} from '../server/store.mjs';
import {initialProject} from '../server/model.mjs';
const wait=async fn=>{for(let i=0;i<300;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('timeout');};
function fixture(t){
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'isp-harness-blocks-')),store=createStore(path.join(workspace,'.isp'),path.join(workspace,'graph.json'));
 const block=(id,step)=>({...initialProject.blocks[0],id,name:id,diagramId:'flow',inputs:[{id:'in',name:'Start',type:'signal'}],outputs:[{id:'pass',name:'Pass',type:'signal'},{id:'fail',name:'Fail',type:'signal'}],harnessStep:step});
 const graph=(blocks,edges=blocks.slice(1).map((b,i)=>({id:'e'+i,source:blocks[i].id,sourceHandle:'pass',target:b.id,targetHandle:'in'})))=>store.graph({...store.get(),diagrams:[{id:'flow',name:'Flow',kind:'harness'}],blocks,edges},store.get().revision);
 const imageId=crypto.randomUUID(),folder=path.join(workspace,'.isp/viewer');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'images.json'),JSON.stringify([{id:imageId,name:'Input',spec:{width:2,height:2},sha256:'fixture'}]));fs.writeFileSync(path.join(folder,imageId+'.bin'),'pixels');
 const scenario=saveScenario(workspace,{expectedVersion:null,config:{name:'Night',settings:{gain:8},images:[{imageId}]}});
 const source=()=>block('source',{kind:'action',blockType:'scenario.load',config:{scenarioId:scenario.id,scenarioVersion:scenario.version}});
 saveRecipe(workspace,{version:1,id:'measure',title:'Measure',executable:process.execPath,args:['-e',"require('fs').writeFileSync(process.argv[1],require('fs').readFileSync(process.argv[2],'utf8')+':'+process.argv[3])",'{{runDir}}/value.txt','{{input}}','{{gain}}'],parameters:{input:{required:true},gain:{required:true}},expectedOutputs:['{{runDir}}/value.txt']},{expectedHash:null});
 const measure=()=>block('measure',{kind:'action',blockType:'recipe:measure',contextBindings:{gain:'values.gain',input:'images.0.absolutePath'}});
 const managers=[];const harness=options=>{const h=new Harness({workspace,store,interaction:()=>null,...options});managers.push(h);return h;};
 t.after(async()=>{await Promise.all(managers.map(h=>h.close()));fs.rmSync(workspace,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 return {workspace,store,block,graph,scenario,source,measure,harness,imageId};
}
test('scenario, project recipe and viewer are executable blocks in one frozen workflow',async t=>{
 const f=fixture(t),shown=[];f.graph([f.source(),f.measure(),f.block('display',{kind:'action',blockType:'viewer.show',config:{imageIndex:0}})]);
 const h=f.harness({presentImage:async command=>{shown.push(command);return{id:'display-command',delivered:0};}});
 assert.equal(h.inspect('flow').ok,true);const run=h.start({diagramId:'flow',mode:'manual'});
 deleteScenario(f.workspace,f.scenario.id,1); // Prepared blocks keep their reviewed values.
 await assert.rejects(()=>h.control(run.id,'record',{outcome:'pass',note:'skip'}),/현재 단계 실행/);
 await h.control(run.id,'resume');await wait(()=>run.status==='paused'&&run.currentStep==='measure');
 assert.equal(run.executionContext.values.gain,8);assert.equal(run.attempts[0].result.name,'Night');
 await h.control(run.id,'resume');await wait(()=>run.status==='paused'&&run.currentStep==='display');
 const output=run.attempts[1].result.outputs[0];assert.equal(fs.readFileSync(path.resolve(f.workspace,output.path),'utf8'),'pixels:8');
 await h.control(run.id,'resume');await wait(()=>run.status==='completed');assert.equal(shown[0].imageId,f.imageId);assert.equal(run.attempts[2].result.delivered,0);
 const reopened=f.harness();assert.equal(reopened.get(run.id).executionContext.values.gain,8);assert.equal(reopened.get(run.id).preparedBlocks.source.manifest.snapshot.version,1);
 assert.equal(Object.hasOwn(h.list()[0],'preparedBlocks'),false);
});
test('preflight tracks branches and loops instead of applying a scenario globally',t=>{
 const f=fixture(t);f.graph([f.source(),f.measure()]);const h=f.harness();assert.equal(h.inspect('flow').ok,true);
 const p=f.store.get();f.graph([f.block('gate',{kind:'manual'}),...p.blocks],[{id:'yes',source:'gate',sourceHandle:'pass',target:'source',targetHandle:'in'},{id:'no',source:'gate',sourceHandle:'fail',target:'measure',targetHandle:'in'},...p.edges]);
 const check=h.inspect('flow');assert.equal(check.ok,false);assert.match(check.errors.join(' '),/values.gain/);
 assert.throws(()=>h.start({diagramId:'flow',mode:'manual'}));
});
test('context activation waits for review, and rejection does not apply its data',async t=>{
 const f=fixture(t),source=f.source();source.harnessStep.review=true;
 f.graph([source,f.block('done',{kind:'manual'})],[{id:'no',source:'source',sourceHandle:'fail',target:'done',targetHandle:'in'}]);
 const h=f.harness(),run=h.start({diagramId:'flow'});await wait(()=>run.status==='waiting');assert.deepEqual(run.executionContext,{});
 await h.control(run.id,'fail');await wait(()=>run.status==='waiting'&&run.currentStep==='done');assert.deepEqual(run.executionContext,{});
});
test('a loop uses the context actually reached on that pass',async t=>{
 const f=fixture(t),second=saveScenario(f.workspace,{expectedVersion:null,config:{name:'Day',settings:{gain:2},images:[{imageId:f.imageId}]}});
 const day=f.block('day',{kind:'action',blockType:'scenario.load',config:{scenarioId:second.id,scenarioVersion:1}}),gate=f.block('gate',{kind:'manual'});
 const blocks=[f.source(),f.measure(),day,gate];f.graph(blocks,[...blocks.slice(1).map((b,i)=>({id:'p'+i,source:blocks[i].id,sourceHandle:'pass',target:b.id,targetHandle:'in'})),{id:'again',source:'gate',sourceHandle:'fail',target:'measure',targetHandle:'in'}]);
 const h=f.harness(),run=h.start({diagramId:'flow'});await wait(()=>run.status==='waiting');assert.equal(run.attempts[1].parameters.gain,'8');
 await h.control(run.id,'fail');await wait(()=>run.status==='waiting');assert.equal(run.attempts.filter(a=>a.stepId==='measure').at(-1).parameters.gain,'2');
 await h.control(run.id,'pass');assert.equal(run.status,'completed');
});
test('a new registered block can supply context to an ordinary Run without scheduler changes',async t=>{
 const f=fixture(t),registry=createHarnessBlockRegistry().register({id:'build.options',title:'Build options',version:1,schema:z.object({level:z.number()}),fields:[],outputs:['values.level'],prepare:({config})=>({context:{values:config}}),execute:async()=>({passed:true,activateContext:true,result:{ready:true}})});
 saveRecipe(f.workspace,{version:1,id:'compile',title:'Compile',executable:process.execPath,args:['-e','process.exit(0)','{{level}}'],parameters:{level:{required:true}}},{expectedHash:null});
 f.graph([f.block('options',{kind:'action',blockType:'build.options',config:{level:3}}),f.block('compile',{kind:'run',recipeId:'compile',contextBindings:{level:'values.level'}})]);
 const h=f.harness({blockTypes:registry}),run=h.start({diagramId:'flow'});await wait(()=>run.status==='completed');assert.equal(run.attempts[1].parameters.level,'3');
});
test('unknown types, stale scenario versions, missing originals and unsafe bindings fail before launch',t=>{
 const f=fixture(t),h=f.harness();f.graph([f.block('bad',{kind:'action',blockType:'not-installed'})]);assert.equal(h.inspect('flow').ok,false);
 const source=f.source();source.harnessStep.config.scenarioVersion=2;f.graph([source]);assert.match(h.inspect('flow').errors.join(' '),/changed/);
 fs.unlinkSync(path.join(f.workspace,'.isp/viewer',f.imageId+'.bin'));f.graph([f.source()]);assert.match(h.inspect('flow').errors.join(' '),/누락/);
 assert.throws(()=>contextValue({},'constructor.name'));assert.throws(()=>contextValue({values:{gain:{unsafe:true}}},'values.gain'));
 assert.equal(h.runs.length,0);
});
test('extension context producers validate their failure paths and activation contract',async t=>{
 const f=fixture(t),type={id:'options.check',title:'Check options',version:1,schema:z.object({}),fields:[],outputs:['values.gain'],prepare:()=>({context:{values:{gain:4}}}),execute:async()=>({passed:false,activateContext:true,result:{valid:false}})};
 const registry=createHarnessBlockRegistry().register(type),source=f.block('options',{kind:'action',blockType:type.id}),run=f.block('measure',{kind:'run',recipeId:'measure',contextBindings:{gain:'values.gain',input:'images.0.absolutePath'}});
 f.graph([source,run],[{id:'failure',source:'options',sourceHandle:'fail',target:'measure',targetHandle:'in'}]);
 const h=f.harness({blockTypes:registry});assert.equal(h.inspect('flow').ok,false);
 f.graph([source]);const failed=h.start({diagramId:'flow'});await wait(()=>failed.status==='failed');assert.deepEqual(failed.executionContext,{});
 type.execute=async()=>({passed:true,result:{}});
 const invalid=h.start({diagramId:'flow'});await wait(()=>invalid.status==='paused');assert.match(invalid.attempts[0].error,/activation/);assert.deepEqual(invalid.executionContext,{});
});
test('scenario block passes current settings and image references to agent context',async t=>{
 const f=fixture(t),chats=[];f.graph([f.source(),f.block('agent',{kind:'agent',prompt:'Inspect inputs'})]);
 const h=f.harness(),owner={id:'owner',source:'external',label:'Agent'},run=h.start({diagramId:'flow',execution:'attached'},owner);
 const claim=await claimStep(h,{runId:run.id},owner);reportStep(h,{runId:run.id,attemptId:claim.attempt_id,claimId:claim.claim_id,submissionId:crypto.randomUUID(),outcome:'completed',summary:'Inspected',evidence:[]},owner);
 await wait(()=>run.status==='completed');const context=JSON.parse(fs.readFileSync(path.join(f.workspace,run.attempts[1].contextPath),'utf8'));
 assert.equal(context.executionContext.values.gain,8);assert.equal(context.executionContext.images[0].imageId,f.imageId);
});
