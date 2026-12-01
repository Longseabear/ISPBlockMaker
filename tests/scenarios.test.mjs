import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {saveScenario,readScenarios,getScenario,deleteScenario,scenarioManifest} from '../server/scenarios.mjs';
import {Harness} from '../server/harness.mjs';
import {createStore} from '../server/store.mjs';
import {initialProject} from '../server/model.mjs';
import {saveRecipe} from '../server/recipes.mjs';
import {excluded,packBundle,unpackBundle} from '../server/bundles.mjs';
function fixture(t){const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'isp-scenarios-'));t.after(()=>fs.rmSync(workspace,{recursive:true,force:true,maxRetries:10,retryDelay:100}));return workspace;}
test('scenario revisions reject stale edits/deletes and clones have separate identity',t=>{
 const workspace=fixture(t),a=saveScenario(workspace,{expectedVersion:null,config:{name:'Low light',settings:{lux:2,gain:4,ccm:[1,0,0]}}});
 assert.equal(a.version,1);assert.equal(readScenarios(workspace).revision,1);
 const b=saveScenario(workspace,{id:a.id,expectedVersion:1,config:{...a.config,settings:{gain:8}}});
 assert.throws(()=>saveScenario(workspace,{id:a.id,expectedVersion:1,config:a.config}),/changed/);
 assert.throws(()=>deleteScenario(workspace,a.id,1),/changed/);
 const copy=saveScenario(workspace,{expectedVersion:null,config:b.config});assert.notEqual(copy.id,a.id);
 deleteScenario(workspace,a.id,2);assert.equal(getScenario(workspace,copy.id).config.settings.gain,8);
 assert.throws(()=>saveScenario(workspace,{expectedVersion:null,config:{name:'invalid',settings:{gain:Infinity}}}));
 const safe=saveScenario(workspace,{expectedVersion:null,config:{name:'safe',settings:JSON.parse('{"__proto__":"bad"}')}});assert.equal(Object.hasOwn(safe.config.settings,'__proto__'),false);
 assert.equal(excluded('.isp/scenarios.json'),false);assert.equal(excluded('.isp/mcp-settings.json'),true);
});
test('ordered image handoff preserves role, spec, hash and rendering without bytes; missing originals explicit',t=>{
 const workspace=fixture(t),imageId=crypto.randomUUID(),folder=path.join(workspace,'.isp/viewer');fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(folder,'images.json'),JSON.stringify([{id:imageId,name:'Input',spec:{width:2,height:2},sha256:'source-hash'}]));fs.writeFileSync(path.join(folder,imageId+'.bin'),'private-image-bytes');
 const config={name:'Images',images:[{imageId,role:'reference',note:'baseline',render:{mode:'gray',gamma:2.2,black:0,white:255}}]};
 const s=saveScenario(workspace,{expectedVersion:null,config});const m=scenarioManifest(workspace,s.id,1);
 assert.deepEqual(m.missing,[]);assert.equal(m.snapshot.images[0].role,'reference');assert.equal(m.snapshot.images[0].path,'.isp/viewer/'+imageId+'.bin');assert.ok(!JSON.stringify(m).includes('private-image-bytes'));
 assert.throws(()=>saveScenario(workspace,{expectedVersion:null,config:{...config,images:[...config.images,...config.images]}}),/Duplicate/);
 fs.unlinkSync(path.join(folder,imageId+'.bin'));assert.deepEqual(scenarioManifest(workspace,s.id).missing,[imageId]);
 assert.throws(()=>scenarioManifest(workspace,s.id,2),/changed/);
});
test('harness freezes reviewed scenario and effective Run parameters; edits and deletions do not alter history',async t=>{
 const workspace=fixture(t),store=createStore(path.join(workspace,'.isp'),path.join(workspace,'graph.json'));
 const block={...initialProject.blocks[0],id:'run-step',diagramId:'flow',inputs:[{id:'in',name:'Start',type:'signal'}],outputs:[{id:'pass',name:'Pass',type:'signal'},{id:'fail',name:'Fail',type:'signal'}],harnessStep:{kind:'run',recipeId:'simulate',parameters:{gain:1},prompt:'Run'}};
 store.graph({...store.get(),diagrams:[{id:'flow',name:'Flow',kind:'harness'}],blocks:[block],edges:[]},store.get().revision);
 saveRecipe(workspace,{version:1,id:'simulate',title:'Simulate',executable:process.execPath,args:['-e','process.exit(0)','{{gain}}'],parameters:{gain:{required:true}}},{expectedHash:null});
 const s=saveScenario(workspace,{expectedVersion:null,config:{name:'Night',harnessId:'flow',settings:{lux:1},stepParameters:{'run-step':{gain:8}}}}),calls=[];
 const h=new Harness({workspace,store,interaction:()=>null,executeRecipe:async(...args)=>{calls.push(args);return {status:'succeeded'};}});t.after(()=>h.close());
 const run=h.start({diagramId:'flow',scenarioId:s.id,scenarioVersion:1,mode:'manual'});
 const contextPath=h.context(run,run.definition.blocks[0],{id:crypto.randomUUID()}).match(/from (".*") before working/)[1];
 assert.equal(JSON.parse(fs.readFileSync(JSON.parse(contextPath),'utf8')).scenario.snapshot.config.settings.lux,1);
 assert.equal(run.definition.blocks[0].harnessStep.parameters.gain,8);assert.equal(store.get().blocks[0].harnessStep.parameters.gain,1);
 saveScenario(workspace,{id:s.id,expectedVersion:1,config:{...s.config,settings:{lux:100},stepParameters:{'run-step':{gain:2}}}});
 assert.throws(()=>h.start({diagramId:'flow',scenarioId:s.id,scenarioVersion:1,mode:'manual'}),/changed/);
 assert.throws(()=>h.start({diagramId:'flow',scenarioId:s.id,mode:'manual'}),/together/);
 deleteScenario(workspace,s.id,2);assert.equal(run.scenario.snapshot.config.settings.lux,1);
 await h.control(run.id,'resume',{version:run.version});for(let i=0;i<100&&run.status==='running';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(run.status,'completed');assert.equal(calls[0][2].parameters.gain,'8');
 const reopened=new Harness({workspace,store,interaction:()=>null});assert.equal(reopened.get(run.id).scenario.hash,run.scenario.hash);await reopened.close();
});

test('scenario preflight rejects missing images, mismatched workflows, unknown steps and recipe parameters',async t=>{
 const workspace=fixture(t),store=createStore(path.join(workspace,'.isp'),path.join(workspace,'graph.json'));
 const block={...initialProject.blocks[0],id:'run-step',diagramId:'flow',inputs:[{id:'in',name:'Start',type:'signal'}],outputs:[{id:'pass',name:'Pass',type:'signal'},{id:'fail',name:'Fail',type:'signal'}],harnessStep:{kind:'run',recipeId:'simulate',parameters:{gain:1}}};
 store.graph({...store.get(),diagrams:[{id:'flow',name:'Flow',kind:'harness'}],blocks:[block],edges:[]},store.get().revision);
 saveRecipe(workspace,{version:1,id:'simulate',title:'Simulate',executable:process.execPath,args:['-e','process.exit(0)','{{gain}}'],parameters:{gain:{required:true}}},{expectedHash:null});
 const h=new Harness({workspace,store,interaction:()=>null});t.after(()=>h.close());
 for(const config of [{images:[{imageId:crypto.randomUUID()}]},{harnessId:'other'},{stepParameters:{unknown:{gain:1}}},{stepParameters:{'run-step':{undeclared:1}}}]){
  const s=saveScenario(workspace,{expectedVersion:null,config:{name:'Invalid',...config}});
  const check=h.inspect('flow',scenarioManifest(workspace,s.id,1));assert.equal(check.ok,false);assert.ok(check.errors.length);
  assert.throws(()=>h.start({diagramId:'flow',scenarioId:s.id,scenarioVersion:1,mode:'manual'}));
 }
 assert.equal(h.list().length,0);
});

test('bundle round trip preserves scenario image links and reports deliberately omitted originals',async t=>{
 const workspace=fixture(t),imageId=crypto.randomUUID(),folder=path.join(workspace,'.isp/viewer');fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(workspace,'graph.json'),JSON.stringify(initialProject));
 fs.writeFileSync(path.join(folder,'images.json'),JSON.stringify([{id:imageId,name:'RAW',spec:{width:2,height:2},sha256:'registered-hash'}]));
 fs.writeFileSync(path.join(folder,imageId+'.bin'),'image-data');
 const s=saveScenario(workspace,{expectedVersion:null,config:{name:'Portable',settings:{gain:2},images:[{imageId,role:'input'}]}});
 for(const includeImages of [true,false]){
  const bundle=path.join(fixture(t),'scenario.bundle'),destination=path.join(fixture(t),'imported');
  await packBundle(workspace,bundle,{includeImages,includeSource:false});await unpackBundle(bundle,destination);
  const manifest=scenarioManifest(destination,s.id,1);assert.equal(manifest.snapshot.config.settings.gain,2);
  assert.deepEqual(manifest.missing,includeImages?[]:[imageId]);
 }
});
