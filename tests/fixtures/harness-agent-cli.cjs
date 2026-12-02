// Protocol fixture: exercises real PTY/MCP transport without calling a model.
(async()=>{
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{pathToFileURL}=require('node:url');
 const sdk=process.env.ISP_TEST_MCP_SDK_ROOT;
 const {Client}=await import(pathToFileURL(path.join(sdk,'client/index.js')).href),{StreamableHTTPClientTransport}=await import(pathToFileURL(path.join(sdk,'client/streamableHttp.js')).href);
 const prompt=process.argv.at(-1),file=JSON.parse(prompt.match(/from (".*") and carry/)[1]),task=fs.readFileSync(file,'utf8'),run=task.match(/Harness run ([a-f0-9-]{36})/);
 const client=new Client({name:'fixture-agent',version:'1'});await client.connect(new StreamableHTTPClientTransport(new URL(process.env.ISP_API_URL+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+process.env.ISP_MCP_AGENT_TOKEN}}}));
 const call=async(name,args)=>{const result=await client.callTool({name,arguments:args});if(result.isError)throw Error(JSON.stringify(result));return result.structuredContent;};
 console.log('MANAGED_HARNESS_PTY');
 if(run){
  const c=await call('claim_harness_step',{run_id:run[1]}),context=JSON.parse(fs.readFileSync(c.context_path,'utf8'));if(context.attemptId!==c.attempt_id)throw Error('Incorrect context');
  fs.mkdirSync(path.join(process.env.ISP_WORKSPACE,'tmp'),{recursive:true});fs.writeFileSync(path.join(process.env.ISP_WORKSPACE,'tmp/agent-worker-result.txt'),'Protocol fixture output');
  await call('report_harness_step',{request_id:crypto.randomUUID(),run_id:run[1],attempt_id:c.attempt_id,claim_id:c.claim_id,outcome:'completed',summary:'PTY worker reported through MCP',evidence:['tmp/agent-worker-result.txt']});
  console.log('REPORT_ACCEPTED');
 }else{
  const boot=await fetch(process.env.ISP_API_URL+'/api/bootstrap').then(r=>r.json());
  await call('save_harness',{request_id:crypto.randomUUID(),revision:boot.state.revision,diagramId:'agent-draft',name:'에이전트 작성 예제',steps:[{id:'draft-work',name:'입력 자료 점검',description:'등록된 자료와 작업 조건을 점검합니다.',step:{kind:'agent',prompt:'Inspect the project inputs and record evidence.'},pass:'draft-review'},{id:'draft-review',name:'결과 확인',description:'작업 근거를 확인하고 판정합니다.',step:{kind:'manual',prompt:'기록된 작업 근거를 확인하세요.'}}]});
  await call('present_board',{block_ids:['draft-work','draft-review'],message:'Protocol fixture draft ready. Review before running.'});
  console.log('DRAFT_SAVED');
 }
 setInterval(()=>{},1000);
})().catch(e=>{console.error(e);process.exit(1);});
