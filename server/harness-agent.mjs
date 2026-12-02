import path from 'node:path';
import crypto from 'node:crypto';
import {z} from 'zod';

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const fail=message=>Object.assign(new Error(message),{status:409});
const fingerprint=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const reportInput=z.object({runId:z.string().uuid(),attemptId:z.string().uuid(),claimId:z.string().uuid(),submissionId:z.string().uuid(),outcome:z.enum(['completed','failed','blocked']),summary:z.string().trim().min(1).max(8000),evidence:z.array(z.string().min(1).max(1000)).max(30).default([])}).strict();
export function workerPrompt(runId){return `Work on ISP Harness run ${runId} using isp-workspace MCP. Call claim_harness_step with run_id=${runId}. Read the returned context_path before doing that step. After performing the work, call report_harness_step with the returned attempt_id and claim_id, a fresh UUID request_id, outcome completed/failed/blocked, an honest summary and evidence paths. Completion reports work performed; numerical correctness belongs to validation Runs. Never approve user gates or edit run state files. This is one assigned step: after its report is accepted, finish your response. If no step is available or the run pauses/stops, stop working. Use get_harness_run to inspect an uncertain outcome; never repeat a command merely because a response was lost.`;}

export async function executeAgentStep(h,r,b,a,signal){
 const step=b.harnessStep,provider=step.provider==='inherit'?r.provider:step.provider;
 h.context(r,b,a);
 a.assignment={state:'ready',claimId:crypto.randomUUID(),deadline:Date.now()+step.timeoutSeconds*1000,...(r.execution==='attached'?{agentId:r.agentOwner.id,label:r.agentOwner.label}:{}),source:r.execution==='attached'?r.agentOwner.source:'dispatching'};
 r.notice=r.execution==='attached'?'현재 에이전트가 단계 작업을 받기를 기다립니다.':'담당 에이전트를 시작하고 있습니다.';
 h.save(r);
 let terminal,finished=false;
 try{
  if(r.execution==='terminal'){
   if(!h.launchTerminal)throw Error('Terminal worker service unavailable');
   terminal=await h.launchTerminal({provider,prompt:workerPrompt(r.id),runId:r.id,attemptId:a.id,stepName:b.name,blockId:r.targetBlockId});
   a.terminalId=terminal.sessionId;a.assignment.source='terminal:'+terminal.sessionId;
   r.worker={...terminal,provider,execution:'terminal'};
  }else if(r.execution!=='attached'){
   const m=h.interaction(),prior=r.workers?.[provider]||(r.worker?.provider===provider?r.worker:null),existing=prior&&m.chats.find(c=>c.id===prior.chatId);
   const result=await m.send({...(existing?{chatId:existing.id}:{}),provider,text:workerPrompt(r.id),blockId:r.targetBlockId,diagramId:r.targetDiagramId,harnessRunId:r.id});
   a.chatId=result.id;a.assignment.source='chat:'+result.id;r.worker={chatId:result.id,provider,execution:'interaction'};(r.workers||={})[provider]=r.worker;
  }
  h.save(r);
  while(true){
   if(signal.aborted)throw Error('Stopped');
   if(Date.now()>a.assignment.deadline)throw Error('에이전트 단계 제한 시간이 지났습니다. 이전 작업을 확인한 뒤 재개하세요.');
   if(a.report){
    a.result={...a.report,chatId:a.chatId,terminalId:a.terminalId};
    if(a.chatId){const chat=h.interaction().chats.find(c=>c.id===a.chatId);if(chat?.busy||chat?.queue?.length){await pause(100);continue;}if(chat?.status!=='completed')throw Error('결과 제출 후 담당 대화가 정상 종료되지 않았습니다.');}
    if(a.report.outcome==='blocked')throw Error(a.report.summary);finished=true;return a.report.outcome==='completed';
   }
   if(a.assignment.agentId&&h.agentAlive&&!h.agentAlive(a.assignment.agentId))throw Error('담당 에이전트 연결이 종료되었습니다. 이전 작업을 확인한 뒤 재개하세요.');
   if(a.chatId){const chat=h.interaction().chats.find(c=>c.id===a.chatId);if(!chat||(!chat.busy&&((!chat.queue?.length&&['completed','failed','interrupted'].includes(chat.status))||(chat.queuePaused&&chat.error))))throw Error('에이전트가 단계 결과를 제출하지 않고 종료했습니다. 실행 기록을 확인하세요.');}
   if(terminal&&h.terminalAlive&&!h.terminalAlive(terminal.sessionId))throw Error('담당 터미널이 결과 제출 전에 종료되었습니다.');
   await pause(100);
  }
 }finally{
  a.assignment.state=a.report?'reported':'revoked';
  if(terminal)await h.finishTerminal?.(terminal.sessionId);
  if((signal.aborted||!finished)&&a.chatId){const m=h.interaction(),chat=m.chats.find(c=>c.id===a.chatId);if(chat){chat.queuePaused=true;chat.queue=[];if(chat.busy)await m.interrupt(chat.id).catch(()=>{});await m.save();}}
 }
}
function actorRequired(actor){if(!actor?.id)throw Object.assign(Error('An authenticated MCP agent is required'),{status:403});}
export async function claimStep(h,raw,actor){
 actorRequired(actor);const {runId,waitMs}=z.object({runId:z.string().uuid(),waitMs:z.number().int().min(0).max(25000).default(10000)}).parse(raw),end=Date.now()+waitMs;
 while(true){
  const r=h.get(runId);if(!r.workerProtocol)throw fail('Legacy run: create a new run to attach an agent.');
  if(r.execution==='attached'&&r.agentOwner?.id!==actor.id)throw fail('이 실행은 다른 에이전트가 담당하고 있습니다.');
  const a=r.attempts.at(-1);
  if(r.status!=='running')return {status:r.status,run_id:r.id,notice:r.notice||'',next_action:r.status==='waiting'?'wait_for_user':'stop'};
  if(a?.stepId===r.currentStep&&a.assignment&&!a.report&&a.status==='running'){
   const assignment=a.assignment;
   if(assignment.source==='dispatching'){if(Date.now()>=end)return {status:'dispatching',run_id:r.id};await pause(100);continue;}
   if(assignment.agentId&&assignment.agentId!==actor.id||r.execution!=='attached'&&assignment.source!==actor.source)throw fail('이 단계는 다른 세션에 할당되어 있습니다.');
   if(assignment.state==='revoked'||Date.now()>assignment.deadline)throw fail('Step assignment expired');
   assignment.agentId=actor.id;assignment.label=actor.label;assignment.state='claimed';r.notice='담당 에이전트 작업 중 · 결과 제출 대기';h.save(r);
   return {status:'assigned',run_id:r.id,attempt_id:a.id,claim_id:assignment.claimId,deadline:new Date(assignment.deadline).toISOString(),step_id:a.stepId,step_name:a.name,context_path:path.resolve(h.workspace,a.contextPath),instruction:'Read context_path; perform only this step, then report_harness_step. Do not approve gates. If stopped or expired, stop work.'};
  }
  if(Date.now()>=end)return {status:'server_running',run_id:r.id,next_action:'claim_again'};
  await pause(100);
 }
}
export function reportStep(h,raw,actor){
 actorRequired(actor);const input=reportInput.parse(raw),r=h.get(input.runId),a=r.attempts.find(a=>a.id===input.attemptId),assignment=a?.assignment;
 if(!assignment||assignment.agentId!==actor.id||assignment.claimId!==input.claimId)throw fail('이 단계의 담당 에이전트와 일치하지 않습니다.');
 const hash=fingerprint(input);
 if(a.report){if(a.reportHash!==hash)throw fail('Step result already recorded with different content');return {accepted:true,duplicate:true,run_id:r.id,attempt_id:a.id,status:r.status};}
 if(r.status!=='running'||r.currentStep!==a.stepId||r.attempts.at(-1)!==a||a.status!=='running'||assignment.state!=='claimed'||Date.now()>assignment.deadline)throw fail('단계가 중지되었거나 만료됐습니다. 결과를 적용하지 않았습니다.');
 a.report={outcome:input.outcome,summary:input.summary,evidence:input.evidence,reportedAt:new Date().toISOString(),agentId:actor.id};a.reportHash=hash;h.save(r);
 return {accepted:true,run_id:r.id,attempt_id:a.id,next_action:'The server applies this result and runs deterministic steps. For attached runs, claim again until paused, waiting or finished.'};
}
