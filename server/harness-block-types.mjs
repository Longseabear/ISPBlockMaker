import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {scenarioManifest} from './scenarios.mjs';
import {safeGraphPath} from './graph-storage.mjs';
import {listRecipes,readRecipe} from './recipes.mjs';

const protectedKeys=new Set(['__proto__','constructor','prototype']);
export function contextValue(context,reference){
 let value=context;
 for(const key of reference.split('.')){
  if(protectedKeys.has(key)||value===null||typeof value!=='object'||!Object.hasOwn(value,key))throw Error('실행 입력을 찾을 수 없습니다: '+reference);
  value=value[key];
 }
 if(['string','number','boolean'].includes(typeof value))return value;
 if(Array.isArray(value)&&value.every(v=>['string','number','boolean'].includes(typeof v)))return JSON.stringify(value);
 throw Error('실행 인자는 단일 값 또는 값 배열이어야 합니다: '+reference);
}
export function stepParameters(step,context={},stepId){
 const parameters={...step.parameters,...context.parameterOverrides?.[stepId]};
 for(const [name,reference] of Object.entries(step.contextBindings||{})){
  if(protectedKeys.has(name))throw Error('Invalid parameter name');
  parameters[name]=contextValue(context,reference);
 }
 return Object.fromEntries(Object.entries(parameters).map(([key,value])=>[key,String(value)]));
}
export function scenarioContext(manifest,workspace){
 return {source:{type:'scenario',id:manifest.snapshot.id,version:manifest.snapshot.version,name:manifest.snapshot.config.name,hash:manifest.hash},
  values:manifest.snapshot.config.settings,parameterOverrides:manifest.snapshot.config.stepParameters,
  images:manifest.snapshot.images.map(image=>({...image,...(image.path?{absolutePath:path.resolve(workspace,image.path)}:{})}))};
}
function imageExists(workspace,id){
 z.string().uuid().parse(id);
 const index=safeGraphPath(workspace,'.isp/viewer/images.json');
 const image=(fs.existsSync(index)?JSON.parse(fs.readFileSync(index,'utf8')):[]).find(image=>image.id===id);
 if(!image||!fs.existsSync(safeGraphPath(workspace,'.isp/viewer/'+id+'.bin')))throw Error('이미지 원본을 찾을 수 없습니다: '+id);
 return image;
}
const scenarioConfig=z.object({scenarioId:z.string().uuid(),scenarioVersion:z.number().int().positive()}).strict();
const viewerConfig=z.object({imageId:z.string().uuid().optional(),imageIndex:z.number().int().min(0).max(99).default(0),message:z.string().max(2000).default('')}).strict();
const bounded=value=>{
 const text=JSON.stringify(value);if(Buffer.byteLength(text)>512*1024)throw Error('Block result exceeds 512 KiB');
 return JSON.parse(text);
};

// Extensions own their schema, form fields, preflight and execution. The scheduler
// only handles outcomes/context. Project recipes become block types without code loading.
export class HarnessBlockRegistry {
 constructor(){this.types=new Map();}
 register(type){if(this.types.has(type.id))throw Error('Duplicate block type: '+type.id);this.types.set(type.id,type);return this;}
 get(id){
  if(this.types.has(id))return this.types.get(id);
  if(id.startsWith('recipe:'))return recipeType(id.slice(7));
  throw Error('등록되지 않은 블록 종류입니다: '+id);
 }
 describe(type){return {id:type.id,title:type.title,description:type.description,version:type.version,fields:type.fields,outputs:type.outputs,group:type.group||'기능 블록',defaults:type.defaults||{},parameters:type.parameters};}
 catalogue(workspace){
  let recipes=[];const errors=[];try{recipes=listRecipes(workspace);}catch(e){errors.push('등록된 Run 목록: '+e.message);}
  return {types:[...this.types.values()].map(type=>this.describe(type)).concat(recipes.filter(entry=>entry.recipe).map(({recipe})=>this.describe(recipeType(recipe.id,recipe)))),errors};
 }
 prepare(id,args){const type=this.get(id),config=type.schema.parse(args.step.config||{});return bounded({title:type.title,...type.prepare({...args,config}),type:id,version:type.version,canFail:type.canFail!==false});}
 checkContext(id,args){return this.get(id).validateContext?.(args);}
 async execute(id,args){
  const type=this.get(id);if(args.prepared?.type!==id||args.prepared.version!==type.version)throw Error('블록 실행 규약이 바뀌었습니다. 새 실행을 생성하세요.');
  const result=bounded(await type.execute(args));
  if(typeof result.passed!=='boolean'||(args.prepared.canFail===false&&!result.passed))throw Error('Block returned an undeclared outcome');
  if(!!args.prepared.context!==!!result.activateContext)throw Error('Prepared context must be proposed for activation on pass');
  return result;
 }
}
function recipeType(id,recipe){return {
 id:'recipe:'+id,title:recipe?.title||id,description:recipe?.description||'등록된 Run을 실행합니다.',version:1,group:'등록된 Run',fields:[],outputs:['result.manifestPath','result.outputs'],parameters:recipe?.parameters,
 schema:z.object({}).strict(),
 prepare({workspace}){const saved=readRecipe(workspace,id);return {title:saved.recipe.title,recipe:{id,hash:saved.hash}};},
 async execute({workspace,prepared,parameters,timeoutMs,signal,services}){
  const result=await services.executeRecipe(workspace,prepared.recipe.id,{parameters,timeoutMs,expectedHash:prepared.recipe.hash},{signal});
  if(result.timedOut||result.status==='timed_out'||result.spawnError||result.cleanupError)throw Error(result.spawnError||result.cleanupError||'Run timed out');
  return {passed:result.status==='succeeded',result:{status:result.status,manifestPath:result.manifestPath,exitCode:result.exitCode,outputs:result.outputs}};
 }
};}
export function createHarnessBlockRegistry(){
 return new HarnessBlockRegistry().register({
  id:'scenario.load',title:'시나리오 불러오기',description:'저장한 설정과 이미지 묶음을 이후 단계의 실행 입력으로 전달합니다.',version:1,canFail:false,
  fields:[{key:'scenarioId',label:'시나리오',type:'scenario',versionKey:'scenarioVersion',required:true}],outputs:['values.<설정 이름>','images.<순서>.absolutePath','parameterOverrides'],schema:scenarioConfig,
  prepare({workspace,definition,config}){
   const manifest=scenarioManifest(workspace,config.scenarioId,config.scenarioVersion);
   if(manifest.missing.length)throw Error('시나리오 이미지 원본 누락: '+manifest.missing.join(', '));
   if(manifest.snapshot.config.harnessId&&manifest.snapshot.config.harnessId!==definition.diagram.id)throw Error('시나리오에 지정된 하네스가 다릅니다.');
   for(const id of Object.keys(manifest.snapshot.config.stepParameters)){
    const step=definition.blocks.find(b=>b.id===id)?.harnessStep;
    if(!step||(step.kind!=='run'&&!(step.kind==='action'&&step.blockType.startsWith('recipe:'))))throw Error('시나리오 Run 단계가 없습니다: '+id);
   }
   return {manifest,context:scenarioContext(manifest,workspace)};
  },
  async execute({workspace,prepared}){
   for(const image of prepared.context.images)imageExists(workspace,image.imageId);
   return {passed:true,result:{name:prepared.context.source.name,version:prepared.context.source.version,hash:prepared.context.source.hash,images:prepared.context.images.length},activateContext:true};
  }
 }).register({
  id:'viewer.show',title:'이미지 표시',description:'등록된 이미지 또는 앞 단계가 전달한 이미지 묶음을 Image Viewer에 표시합니다.',version:1,
  fields:[{key:'imageId',label:'표시할 이미지',type:'image',placeholder:'이전 단계의 이미지 묶음 사용'},{key:'imageIndex',label:'묶음 내 이미지 순서 (0부터)',type:'number',min:0,max:99},{key:'message',label:'표시 메시지',type:'string'}],
  outputs:['result.commandId','result.delivered'],defaults:{imageIndex:0,message:''},schema:viewerConfig,
  prepare({workspace,config}){if(config.imageId)imageExists(workspace,config.imageId);return {config};},
  validateContext({prepared,context}){if(!prepared.config.imageId&&!context.images?.[prepared.config.imageIndex])throw Error('표시할 이미지 입력이 없습니다. 이미지를 지정하거나 앞 단계에 이미지 자료 블록을 연결하세요.');},
  async execute({workspace,prepared,context,services}){
   const config=prepared.config,item=config.imageId?{imageId:config.imageId}:context.images?.[config.imageIndex];
   if(!item)throw Error('표시할 이미지가 없습니다. 이미지를 선택하거나 앞 단계에서 이미지 묶음을 전달하세요.');
   imageExists(workspace,item.imageId);if(!services.presentImage)throw Error('Viewer service unavailable');
   const response=await services.presentImage({imageId:item.imageId,fit:true,show:true,message:config.message,...(item.render?{render:item.render}:{})});
   return {passed:true,result:{imageId:item.imageId,...response,commandId:response.id,notice:'표시 요청을 보냈습니다. 실제 화면 적용 여부는 Viewer 명령 상태로 확인하세요.'}};
  }
 });
}

// Follow control-flow edges with each possible prepared context, including loop
// backs. Validation must not assume that a scenario executes on every branch.
export function contextPaths(definition,prepared,initial={}){
 const contexts=new Map([['',initial]]),at=new Map(),queue=[[definition.entry,'']];
 for(const [id,item] of Object.entries(prepared))if(item.context)contexts.set(id,item.context);
 for(let cursor=0;cursor<queue.length;cursor++){
  if(cursor>20000)throw Error('실행 입력 경로가 너무 많습니다. 하네스를 나누세요.');
  const [id,source]=queue[cursor];if(!at.has(id))at.set(id,new Set());if(at.get(id).has(source))continue;at.get(id).add(source);
  const step=definition.blocks.find(b=>b.id===id)?.harnessStep;
  for(const edge of definition.edges.filter(e=>e.source===id)){
   if(prepared[id]?.canFail===false&&edge.sourceHandle==='fail'&&!step.review)continue;
   queue.push([edge.target,edge.sourceHandle==='pass'&&contexts.has(id)?id:source]);
  }
 }
 return {at,contexts};
}
