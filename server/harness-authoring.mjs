import {z} from 'zod';
import crypto from 'node:crypto';
import {harnessStep,harnessConfig} from './harness-model.mjs';
import {validateGraph} from './model.mjs';
import {McpMutations} from './mcp-mutations.mjs';
import {safeGraphPath} from './graph-storage.mjs';

const id=z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const saveHarnessInput=z.object({revision:z.number().int().positive(),diagramId:id,name:z.string().trim().min(1).max(100),description:z.string().max(12000).optional(),config:harnessConfig.removeDefault().optional(),removeMissing:z.boolean().default(false),steps:z.array(z.object({id,name:z.string().min(1).max(100),description:z.string().max(12000).default(''),step:harnessStep,pass:id.optional(),fail:id.optional()})).min(1).max(100)}).strict();
export function saveHarness(store,raw){
 const input=saveHarnessInput.parse(raw),p=store.get(),old=p.diagrams.find(d=>d.id===input.diagramId),previous=p.blocks.filter(b=>b.diagramId===input.diagramId),ids=new Set(input.steps.map(s=>s.id));
 if(old&&old.kind!=='harness')throw Error('기존 Pipeline을 하네스로 바꿀 수 없습니다.');
 if(ids.size!==input.steps.length)throw Error('Duplicate step ID');
 if(!input.removeMissing&&previous.some(b=>!ids.has(b.id)))throw Error('기존 단계를 삭제하려면 removeMissing을 명시하세요.');
 if(p.blocks.some(b=>ids.has(b.id)&&b.diagramId!==input.diagramId))throw Error('다른 다이어그램이 사용하는 단계 ID입니다.');
 const blocks=input.steps.map((s,i)=>({...previous.find(b=>b.id===s.id),id:s.id,diagramId:input.diagramId,name:s.name,description:s.description,principle:previous.find(b=>b.id===s.id)?.principle||'',implementation:previous.find(b=>b.id===s.id)?.implementation||'',status:'draft',parameters:{},position:previous.find(b=>b.id===s.id)?.position||{x:80+(i%3)*380,y:80+Math.floor(i/3)*340},inputs:[{id:'in',name:'Start',type:'signal'}],outputs:[{id:'pass',name:'Pass',type:'signal'},{id:'fail',name:'Fail',type:'signal'}],harnessStep:s.step}));
 const edges=input.steps.flatMap(s=>['pass','fail'].filter(outcome=>s[outcome]).map(outcome=>{if(!ids.has(s[outcome]))throw Error('Unknown next step: '+s[outcome]);return {id:'edge-'+crypto.randomUUID().slice(0,8),source:s.id,sourceHandle:outcome,target:s[outcome],targetHandle:'in'};}));
 const diagram={...old,id:input.diagramId,kind:'harness',name:input.name,overview:{...old?.overview,description:input.description??old?.overview?.description??''},harness:input.config??old?.harness??{}};
 const previousIds=new Set(previous.map(b=>b.id));
 store.graph(validateGraph({...p,diagrams:[...p.diagrams.filter(d=>d.id!==input.diagramId),diagram],blocks:[...p.blocks.filter(b=>b.diagramId!==input.diagramId),...blocks],edges:[...p.edges.filter(e=>!previousIds.has(e.source)&&!previousIds.has(e.target)),...edges]}),input.revision);
 return {diagramId:input.diagramId,revision:store.get().revision,steps:blocks.length,notice:'초안을 저장했습니다. 입력값과 검증 기준을 검토하세요. 아직 실행하지 않았습니다.'};
}
export function installHarnessAuthoring(app,{current,get,interaction,launchTerminal,broadcast}){
 app.post('/api/harness/definition',(req,res)=>{const result=saveHarness(current().store,req.body);broadcast();res.json({...result,check:get().inspect(result.diagramId).errors});});
 app.post('/api/harness/compose',async(req,res)=>{
  const input=z.object({requestId:z.string().uuid(),diagramId:id.optional(),instruction:z.string().trim().min(1).max(10000),execution:z.enum(['interaction','terminal']),provider:z.enum(['claude','codex'])}).strict().parse(req.body);
  const {workspace,store}=current();if(input.diagramId&&!store.get().diagrams.some(d=>d.id===input.diagramId&&d.kind==='harness'))throw Error('Harness diagram not found');
  const prompt=`Help author an ISP Harness for the user. Read project context and the isp-block-maker skill harness-workflows.md. Use isp-workspace MCP: inspect existing graph/recipes/scenarios, use save_harness to create/update the definition with current revision and stable IDs, and save_run_recipe for real reusable commands. Fill useful editable inputs and verification steps; use existing project evidence, not invented test results. ${input.diagramId?'Edit harness '+input.diagramId+'. Preserve unrelated work and existing useful steps.':'Create a clearly named harness diagram.'} The user should review and adjust a small number of meaningful values. Do not start_harness or execute the proposed workflow. After saving, check_harness and present_board with explicit saved block_ids. Report any missing inputs. User request:\n${input.instruction}`;
  const ledger=new McpMutations(safeGraphPath(workspace,'.isp'));
  res.json(await ledger.execute('compose_harness',{...input,request_id:input.requestId},async()=>{
   if(input.execution==='terminal')return {execution:'terminal',...await launchTerminal({provider:input.provider,prompt,blockId:''})};
   const result=await interaction().send({provider:input.provider,text:prompt,diagramId:input.diagramId,blockId:''});return {execution:'interaction',chatId:result.id};
  }));
 });
}
