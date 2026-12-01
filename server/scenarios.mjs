import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {z} from 'zod';
import {safeGraphPath} from './graph-storage.mjs';

const key=z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).refine(k=>!['__proto__','constructor','prototype'].includes(k));
const scalar=z.union([z.string().max(4096),z.number().finite(),z.boolean()]);
const params=z.record(key,scalar).refine(v=>Object.keys(v).length<=100,'At most 100 parameters');
const render=z.object({mode:z.enum(['color','gray','cfa','simple']),gamma:z.number().min(.1).max(5),black:z.number().finite(),white:z.number().finite()}).strict().refine(v=>v.white>v.black,'White must exceed black');
export const scenarioInput=z.object({
 name:z.string().trim().min(1).max(120),description:z.string().max(6000).default(''),
 tags:z.array(z.string().trim().min(1).max(80)).max(20).default([]),
 settings:z.record(key,z.union([scalar,z.array(scalar).max(1024)])).default({}).refine(v=>Object.keys(v).length<=200,'At most 200 settings'),
 harnessId:z.string().max(80).default(''),
 stepParameters:z.record(key,params).default({}).refine(v=>Object.keys(v).length<=100,'At most 100 steps'),
 images:z.array(z.object({imageId:z.string().uuid(),role:z.string().max(80).default('input'),note:z.string().max(2000).default(''),render:render.optional()}).strict()).max(100).default([]),
}).strict().refine(v=>new Set(v.images.map(i=>i.imageId)).size===v.images.length,'Duplicate image IDs');
const recordSchema=z.object({id:z.string().uuid(),version:z.number().int().positive(),createdAt:z.string(),updatedAt:z.string(),config:scenarioInput});
const stateSchema=z.object({revision:z.number().int().nonnegative(),scenarios:z.array(recordSchema).max(200)});
const conflict=message=>Object.assign(Error(message),{status:409});
function file(workspace){return safeGraphPath(workspace,'.isp/scenarios.json');}
export function readScenarios(workspace){const p=file(workspace);return fs.existsSync(p)?stateSchema.parse(JSON.parse(fs.readFileSync(p,'utf8'))):{revision:0,scenarios:[]};}
export function getScenario(workspace,id){z.string().uuid().parse(id);const r=readScenarios(workspace).scenarios.find(s=>s.id===id);if(!r)throw Object.assign(Error('Scenario not found'),{status:404});return r;}
function write(workspace,state){const text=JSON.stringify(state,null,2);if(Buffer.byteLength(text)>4*1024*1024)throw Error('Scenario catalogue exceeds 4 MiB');const p=file(workspace);fs.mkdirSync(path.dirname(p),{recursive:true});const tmp=p+'.'+crypto.randomUUID()+'.tmp';try{fs.writeFileSync(tmp,text,{flag:'wx'});fs.renameSync(tmp,p);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
export function saveScenario(workspace,{id,expectedVersion,config}){
 if(id)z.string().uuid().parse(id);
 const state=readScenarios(workspace),old=id?getScenario(workspace,id):null;
 if(expectedVersion!==(old?.version??null))throw conflict('Scenario changed. Reload before saving.');
 if(!old&&state.scenarios.length>=200)throw Error('Scenario limit reached');
 const next={id:old?.id||crypto.randomUUID(),version:(old?.version||0)+1,createdAt:old?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),config:scenarioInput.parse(config)};
 if(Buffer.byteLength(JSON.stringify(next))>256*1024)throw Error('Scenario exceeds 256 KiB');
 write(workspace,{revision:state.revision+1,scenarios:old?state.scenarios.map(s=>s.id===id?next:s):[...state.scenarios,next]});return next;
}
export function deleteScenario(workspace,id,expectedVersion){const state=readScenarios(workspace),old=getScenario(workspace,id);if(expectedVersion!==old.version)throw conflict('Scenario changed. Reload before deleting.');write(workspace,{revision:state.revision+1,scenarios:state.scenarios.filter(s=>s.id!==id)});return {deleted:true};}
export function scenarioManifest(workspace,id,expectedVersion){
 const record=getScenario(workspace,id);if(expectedVersion!==undefined&&record.version!==expectedVersion)throw conflict('Scenario version changed. Review it again.');
 const index=safeGraphPath(workspace,'.isp/viewer/images.json'),images=fs.existsSync(index)?JSON.parse(fs.readFileSync(index,'utf8')):[];
 const missing=[],resolved=record.config.images.map(item=>{
  const image=images.find(i=>i.id===item.imageId),relative='.isp/viewer/'+item.imageId+'.bin',original=safeGraphPath(workspace,relative);
  if(!image||!fs.existsSync(original)){missing.push(item.imageId);return {...item,missing:true};}
  return {...item,name:image.name,spec:image.spec,sha256:image.sha256,path:relative,missing:false};
 });
 const snapshot={...record,images:resolved},hash=crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
 return {snapshot,hash,missing,instruction:'Settings are explicit ISP experiment context, not automatic code/config-file changes. Use image paths for computation. Never print image bytes/base64 to text context. Apply per-image render only to the viewer.'};
}
export function installScenarios(app,{current}){
 const workspace=()=>current().workspace;
 app.get('/api/scenarios',(_req,res)=>res.json(readScenarios(workspace())));
 app.get('/api/scenarios/:id',(req,res)=>res.json(getScenario(workspace(),req.params.id)));
 app.post('/api/scenarios',(req,res)=>res.json(saveScenario(workspace(),z.object({id:z.string().uuid().optional(),expectedVersion:z.number().int().positive().nullable(),config:scenarioInput}).strict().parse(req.body))));
 app.delete('/api/scenarios/:id',(req,res)=>res.json(deleteScenario(workspace(),req.params.id,z.number().int().positive().parse(req.body.expectedVersion))));
 app.get('/api/scenarios/:id/manifest',(req,res)=>res.json(scenarioManifest(workspace(),req.params.id)));
}
