#!/usr/bin/env node
import {appVersion} from '../server/app-version.mjs';
import { serverPaths } from "../server/paths.mjs";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export function connection() {
  if (process.env.ISP_API_URL && process.env.ISP_API_TOKEN)
    return { url: process.env.ISP_API_URL, token: process.env.ISP_API_TOKEN };
  let file = path.join(serverPaths(root).runtime, "connection.json");
  for (let folder=process.cwd(); ; folder=path.dirname(folder)) {
    const candidate=path.join(folder,".isp","connection.json");
    if(fs.existsSync(candidate)){ file=candidate; break; }
    if(path.dirname(folder)===folder) break;
  }
  if (!fs.existsSync(file)) file=path.join(root,".isp","connection.json");
  if (!fs.existsSync(file))
    throw new Error("ISP 서버를 먼저 시작하세요: npm run dev");
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  if (
    value.workspace &&
    fs.realpathSync(process.cwd()) !== fs.realpathSync(root)
  ) {
    const relative = path.relative(
      fs.realpathSync(value.workspace),
      fs.realpathSync(process.cwd()),
    );
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      throw new Error(
        "서버의 작업 폴더가 변경되었습니다. 현재 폴더의 서버 연결을 확인하세요.",
      );
  }
  return value;
}
export function localConnection(value) {
  const parsed = new URL(value.url);
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== "/"
  )
    throw new Error(
      "ISP bridge는 로컬 loopback HTTP 주소만 사용할 수 있습니다.",
    );
  return { ...value, url: parsed.origin };
}
function cropWaitSeconds(value){
  if(value===undefined)return undefined;
  const seconds=Number(value);
  if(!Number.isFinite(seconds)||seconds<0||seconds>600)throw new Error('--wait must be 0–600 seconds; omit it to wait until delivery or cancellation.');
  return seconds;
}
async function waitForCrop(id,seconds){
  const until=seconds===undefined?Infinity:Date.now()+seconds*1000;
  do {
    const remaining=Math.max(0,Math.min(55,(until-Date.now())/1000));
    const result=await request(`/viewer/requests/${encodeURIComponent(id)}/wait?seconds=${remaining}`,{signal:AbortSignal.timeout(Math.ceil((remaining+10)*1000))});
    if(result.status!=='pending'||Date.now()>=until)return result;
    console.error(`Still waiting for crop delivery: ${id}. Keep this command running; do not create another request.`);
  } while(true);
}
export async function request(endpoint, options = {}) {
  const started=performance.now();let connected,serverTiming;
  try {
  const { url, token } = localConnection(connection());
  connected=performance.now();
  const response = await fetch(`${url}/api${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-ISP-Client": "cli",
      ...options.headers,
    },
    signal: options.signal || AbortSignal.timeout(/^\/(?:attempts|checkpoints)/.test(endpoint) ? 120000 : 15000),
    redirect: "error",
  });
  serverTiming=response.headers.get('server-timing');
  if (!response.ok)
    throw new Error((await response.json()).error || response.statusText);
  return response.headers.get("content-type")?.includes("json")
    ? await response.json()
    : await response.text();
  } finally {
    if(process.env.ISP_TIMING==='1')console.error('[isp timing] '+JSON.stringify({phase:'request',connectionMs:Math.round((connected??performance.now())-started),requestMs:connected===undefined?null:Math.round(performance.now()-connected),serverTiming}));
  }
}
export async function registerArtifact(
  file,
  { blockId, revision, title, runId, metadata, artifactId, expectedFile } = {},
) {
  const {workspace}=await request('/workspace-info');
  const {readArtifactFile}=await import('../server/mcp-artifact-tools.mjs');
  const data=readArtifactFile(workspace,path.resolve(file));
  const {kind,content,registrationSource}=data;
  if(artifactId)return request(`/artifacts/${encodeURIComponent(artifactId)}`,{
    method:'PATCH',body:JSON.stringify({expectedFile,kind,content,registrationSource,...(title===undefined?{}:{title})}),
  });
  return request("/artifacts", {
    method: "POST",
    body: JSON.stringify({
      title: title || path.basename(file),
      blockId,
      revision,
      runId,
      metadata: {...metadata,registrationSource},
      kind,
      content,
    }),
  });
}
export async function main() {
  const [command = "help", ...args] = process.argv.slice(2);
  const option = (name) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const blockId = option("block") || process.env.ISP_BLOCK_ID;
  if (args.includes("--global") && option("block"))
    throw new Error("--global과 --block은 함께 사용할 수 없습니다.");
  let result;
  const jsonFile = file => {
    if (!file || file.startsWith('--')) throw new Error('JSON 파일 경로를 지정하세요.');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  };
  const requiredId = value => {
    if (!value || value.startsWith('--')) throw new Error('ID를 지정하세요.');
    return encodeURIComponent(value);
  };
  if (command === '--version' || command === '-v') result='isp '+appVersion;
  else if(command === 'version'){
    try{const server=await request('/version');result={cliVersion:appVersion,serverVersion:server.version,serverRoot:server.root,serverPid:server.pid,matches:server.version===appVersion};}
    catch(error){result={cliVersion:appVersion,serverVersion:null,matches:null,error:String(error.message)};}
  }
  else if (command === "workspace-info") result = await request('/workspace-info');

  else if (command === "graph-check") {
    const [{workspace},project]=await Promise.all([request('/workspace-info'),request('/project')]);
    const {graphCheck}=await import('../server/graph-check.mjs');
    result=await graphCheck(workspace,project,{blockId:option('block'),changedFiles:option('changed')?.split(',')||[]});
    const current=await request('/project');
    result={...result,revision:project.revision,stale:current.revision!==project.revision};
    if(!result.ok)process.exitCode=1;
  }
  else if (['recipes','recipe-show','recipe-save','recipe-delete','recipe-plan','recipe-run'].includes(command)) {
    if(command==='recipes')result=await request('/recipes');
    else if(command==='recipe-show')result=await request('/recipes/'+encodeURIComponent(requiredId(args[0])));
    else if(command==='recipe-delete')result=await request('/recipes/'+encodeURIComponent(requiredId(args[0])),{method:'DELETE',body:JSON.stringify({expectedHash:option('hash')})});
    else if(command==='recipe-save')result=await request('/recipes',{method:'POST',body:JSON.stringify(jsonFile(args[0]))});
    else {
      const {workspace}=await request('/workspace-info');
      const recipes=await import('../server/recipes.mjs');
      const id=decodeURIComponent(requiredId(args[0])),parameters=option('params')?jsonFile(option('params')):{};
      const options={parameters,...(option('hash')?{expectedHash:option('hash')}:{})};
      result=await (command==='recipe-plan'?recipes.planRecipeRun(workspace,id,options):recipes.runRecipe(workspace,id,options));
      if(command==='recipe-run' && result.status!=='succeeded')process.exitCode=1;
    }
  }
  else if (command === 'report-build') {
    if(!option('out'))throw Error('Usage: isp report-build FILE.json --out artifacts/generated/name.html');
    const {workspace}=await request('/workspace-info');
    const {buildReport}=await import('../server/report-builder.mjs');
    result=await buildReport(workspace,jsonFile(args[0]),option('out'));
  }
  else if (command === "skills") result=await request('/skills');
  else if (command === "skill-show") result=await request(`/skills/item/${requiredId(args[0])}`);
  else if (command === "skill-save") result=await request('/skills/save',{method:'POST',body:JSON.stringify(jsonFile(args[0]))});
  else if (command === "skill-export") {
    const output=option('out');if(!args[0]||!output)throw new Error('Usage: isp skill-export NAME,NAME --out FILE.bundle');
    const {url,token}=localConnection(connection());const response=await fetch(url+'/api/skills/export',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({names:args[0].split(',')}),redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw new Error((await response.json()).error);
    const bytes=Buffer.from(await response.arrayBuffer());fs.writeFileSync(path.resolve(output),bytes,{flag:'wx'});result={path:path.resolve(output),bytes:bytes.length};
  }
  else if (command === "skill-import-preview" || command === "skill-import") {
    if(!args[0])throw new Error('Specify a skills bundle file');const file=path.resolve(args[0]);if(fs.statSync(file).size>11*1024*1024)throw new Error('Skills bundle exceeds 11 MiB');
    const choices=command==='skill-import'?jsonFile(option('choices')):null;
    result=await request(command==='skill-import'?'/skills/import':'/skills/import/preview',{method:'POST',headers:{'Content-Type':'application/octet-stream',...(choices?{'X-Skill-Choices':encodeURIComponent(JSON.stringify(choices))}:{})},body:fs.readFileSync(file)});
  }
  else if (command === "skill-delete") result=await request(`/skills/item/${requiredId(args[0])}`,{method:'DELETE',body:JSON.stringify({version:option('version')})});
  else if (command === "attempts") result = await request('/tracking');
  else if (command === "attempt-start") result = await request('/attempts', {method:'POST', body:JSON.stringify(jsonFile(args[0]))});
  else if (command === "attempt-update") result = await request(`/attempts/${requiredId(args[0])}`, {method:'PATCH', body:JSON.stringify(jsonFile(args[1]))});
  else if (command === "attempt-accept") result = await request(`/attempts/${requiredId(args[0])}/accept`, {method:'POST', body:'{}'});
  else if (command === "checkpoints") {
    const tracking = await request('/tracking');
    result = {current:tracking.current, checkpoints:tracking.checkpoints};
  }
  else if (command === "checkpoint") {
    if (!option('title')) throw new Error('Usage: isp checkpoint --title "검증 전 구현"');
    result = await request('/checkpoints', {method:'POST', body:JSON.stringify({title:option('title')})});
  }
  else if (command === "checkpoint-compare") result = await request(`/checkpoints/compare?from=${requiredId(args[0])}&to=${requiredId(args[1])}`);
  else if (command === "checkpoint-preview") result = await request(`/checkpoints/${requiredId(args[0])}/preview`);
  else if (command === "checkpoint-restore") {
    if (!option('snapshot')) throw new Error('먼저 isp checkpoint-preview ID를 실행한 뒤 --snapshot 값을 지정하세요. 복원하면 현재 터미널이 종료됩니다.');
    result = await request(`/checkpoints/${requiredId(args[0])}/restore`, {method:'POST', body:JSON.stringify({snapshot:option('snapshot'), stopTerminals:true})});
  }
  else if (command === "viewer-list") result=await request("/viewer");
  else if(command === "viewer-open") {
    if(!args[0]||args[0].startsWith('--'))throw new Error('Usage: isp viewer-open image.raw --spec image.json [--wait 15]');
    const file=path.resolve(args[0]);
    if(!option('spec')&&path.extname(file).toLowerCase()!=='.bmp')throw new Error('RAW에는 --spec JSON이 필요합니다: format, width, height, bitDepth, pattern, group, alignment. 크기나 Bayer 배열을 추측하지 마세요.');
    const seconds=Number(option('wait')??15);if(!Number.isFinite(seconds)||seconds<0||seconds>120)throw new Error('--wait must be between 0 and 120 seconds');
    const spec=option('spec')?JSON.parse(fs.readFileSync(option('spec'),'utf8')):{format:'bmp'};
    const image=await request('/viewer/images/import',{method:'POST',body:JSON.stringify({path:file,spec,reuse:true})});
    const command=await request('/viewer/commands',{method:'POST',body:JSON.stringify({imageId:image.id,fit:true,message:`Open ${image.name}`})});
    let status=command;const until=Date.now()+seconds*1000;
    while(command.delivered>0&&status.status==='pending'&&Date.now()<until){await new Promise(r=>setTimeout(r,Math.min(500,until-Date.now())));status=await request(`/viewer/commands/${command.id}`);}
    result={image,command:status,delivered:command.delivered,displayed:status.status==='applied',next:status.status==='applied'?null:status.status==='failed'?status.error:`Viewer를 열거나 저장 중인 편집을 마친 뒤 isp viewer-command-show ${command.id}로 다시 표시하세요.`};
  }
  else if (command === "viewer-crops") result=await request('/viewer/crop-selection');
  else if (command === "viewer-crops-ack") {
    if(!option('note')?.trim()) throw new Error('Usage: isp viewer-crops-ack DELIVERY_ID --note "Analysis completed; result / input paths"');
    result=await request(`/viewer/crop-selection/${requiredId(args[0])}/ack`,{method:'POST',body:JSON.stringify({resolution:option('note')})});
  }
  else if (['viewer-pixels','viewer-stats','viewer-crop-stats'].includes(command)) {
    const id=requiredId(args[0]),levels={};
    for(const key of ['black','white']) {
      if(args.includes(`--${key}`)) {
        const value=option(key);
        if(!value?.trim()||!Number.isFinite(Number(value)))throw new Error(`--${key} requires a finite number.`);
        levels[key]=Number(value);
      }
    }
    if(command==='viewer-crop-stats') {
      result=await request(`/viewer/crop-selection/${id}/statistics`,{method:'POST',body:JSON.stringify(levels)});
    } else {
      const roi=option('roi')?.split(',');
      if(!roi||roi.length!==4||roi.some(v=>!v.trim()||!Number.isSafeInteger(Number(v))))throw new Error('Provide --roi x,y,width,height in source pixels. Use viewer-crop-stats DELIVERY_ID for a sent crop batch.');
      const [x,y,width,height]=roi.map(Number);
      if(x<0||y<0||width<1||height<1)throw new Error('ROI requires nonnegative x/y and positive width/height.');
      if(command==='viewer-pixels'&&width*height>256)throw new Error('CLI pixel output is limited to 256 source pixels. Choose a smaller ROI, or use viewer-stats / local file processing.');
      const query=new URLSearchParams(Object.entries({x,y,width,height,...levels}).map(([key,value])=>[key,String(value)]));
      result=await request(`/viewer/images/${id}/${command==='viewer-pixels'?'pixels':'statistics'}?${query}`);
    }
  }
  else if (command === "viewer-control") {
    if(!args[0])throw new Error('Usage: isp viewer-control command.json [--wait 15]');
    const seconds=Number(option('wait')??15);if(!Number.isFinite(seconds)||seconds<0||seconds>120)throw new Error('--wait must be between 0 and 120 seconds');
    result=await request('/viewer/commands',{method:'POST',body:fs.readFileSync(args[0],'utf8')});
    const delivered=result.delivered,until=Date.now()+seconds*1000;
    while(delivered>0&&result.status==='pending'&&Date.now()<until){await new Promise(r=>setTimeout(r,Math.min(500,until-Date.now())));result=await request(`/viewer/commands/${result.id}`);}
    result={...result,delivered,displayed:result.status==='applied'};
  }
  else if (command === "viewer-command") result=await request(`/viewer/commands/${encodeURIComponent(args[0])}`);
  else if (command === "viewer-command-show") result=await request(`/viewer/commands/${encodeURIComponent(args[0])}/show`,{method:'POST',body:'{}'});
  else if (command === "viewer-view") result=await request(args[0]?`/viewer/views/${encodeURIComponent(args[0])}`:'/viewer/view');
  else if (command === "viewer-image") {
    const viewId=args.find(arg=>!arg.startsWith('--'));
    // A terminal transports text, not native image blocks. Keep image bytes out
    // of stdout even when the caller has image capability.
    result=await request(!viewId||viewId==='current'?'/viewer/current/attachment':`/viewer/views/${encodeURIComponent(viewId)}/attachment`);
    if(args.includes('--vision')) result={...result,nativeImage:{path:result.live?.paths?.image||result.snapshot?.paths?.image,mimeType:'image/png'},instruction:'Open nativeImage.path using your available image-reading tool. CLI output deliberately excludes base64; integrations can request the authenticated attachment API with vision=true and forward its image block natively.'};
  }
  else if (command === "viewer-import") {
    if(!args[0]||!option("spec"))throw new Error("Usage: isp viewer-import image.raw --spec image.json");
    result=await request("/viewer/images/import",{method:"POST",body:JSON.stringify({path:path.resolve(args[0]),spec:JSON.parse(fs.readFileSync(option("spec"),"utf8")),name:option("title")})});
  } else if(command === "viewer-wait") {
    result=await waitForCrop(requiredId(args[0]),cropWaitSeconds(option("wait")));
  } else if(command === "viewer-request") {
    if(!args[0]||!option("message"))throw new Error('Usage: isp viewer-request IMAGE_ID --message "Select ROI" [--block ID] [--purpose analysis|white_balance|input]');
    if(args.includes('--wait')&&option('wait')===undefined)throw new Error('--wait needs a duration.');
    if(args.includes('--no-wait')&&args.includes('--wait'))throw new Error('Use --no-wait or --wait, not both.');
    const seconds=cropWaitSeconds(option('wait'));
    const purpose=option('purpose')||'analysis';
    if(!['analysis','white_balance','input'].includes(purpose))throw new Error('--purpose must be analysis, white_balance, or input.');
    result=await request("/viewer/requests",{method:"POST",body:JSON.stringify({imageId:args[0],prompt:option("message"),origin:"agent",purpose,blockId,show:!args.includes("--no-show")})});
    if(!args.includes('--no-wait')){console.error(`Crop request: ${result.id}. Waiting for explicit user delivery; keep this command running.`);result=await waitForCrop(result.id,seconds);}
  } else if(command === "viewer-result") {
    const id=requiredId(args[0]);
    result=args.includes('--wait')?await waitForCrop(id,cropWaitSeconds(option('wait'))):await request(`/viewer/requests/${encodeURIComponent(id)}`);
  }
  else if(command === "viewer-show") result=await request(`/viewer/requests/${encodeURIComponent(args[0])}/show`,{method:"POST",body:"{}"});
  else if(command === "viewer-cancel") result=await request(`/viewer/requests/${encodeURIComponent(args[0])}/cancel`,{method:"POST",body:"{}"});
  else if (command === "diagnostics") result = await request("/diagnostics/performance");
  else if (command === "summary") result = await request("/activity/summaries", {method:"POST",body:JSON.stringify(JSON.parse(fs.readFileSync(args[0],"utf8")))});
  else if (command === "document") {
    if (!args[0] || !/\.html?$/i.test(args[0]) || !option("revision")) throw new Error('Usage: isp document report.html --revision N [--title TEXT]');
    const project = await request("/project");
    result = await registerArtifact(path.resolve(args[0]), {blockId: project.blocks[0].id, revision: Number(option("revision")), title: option("title") || `${project.name} · SDD`, metadata: {documentType: "sdd"}});
  }
  else if (command === "context")
    result = await request(
      `/context${!args.includes("--selection") && blockId ? `?blockId=${encodeURIComponent(blockId)}` : ""}`,
    );
  else if(command==='diagrams')result=await request('/diagrams');
  else if(command==='diagram-add')result=await request('/diagrams',{method:'POST',body:JSON.stringify({revision:Number(option('revision')),diagram:jsonFile(args[0])})});
  else if(command==='diagram-select')result=await request('/diagrams/'+encodeURIComponent(requiredId(args[0]))+'/select',{method:'POST',body:'{}'});
  else if(command==='diagram-update')result=await request('/diagrams/'+encodeURIComponent(requiredId(args[0])),{method:'PATCH',body:JSON.stringify({revision:Number(option('revision')),patch:jsonFile(args[1])})});
  else if(command==='diagram-delete')result=await request('/diagrams/'+encodeURIComponent(requiredId(args[0])),{method:'DELETE',body:JSON.stringify({revision:Number(option('revision'))})});
  else if (command === "harness-check") result=await request('/harness/check/'+encodeURIComponent(requiredId(args[0])));
  else if (command === "harness-show") result=await request('/harness/runs/'+encodeURIComponent(args[0]||''));
  else if (command === "harness-step") result=await request('/harness/steps/'+encodeURIComponent(requiredId(args[0])),{method:'POST',body:JSON.stringify({revision:Number(option('revision')),step:jsonFile(args[1])})});
  else if (command === "harness-runs") result=await request('/harness/runs');
  else if (command === "harness-start") {
    if(!option('diagram'))throw Error('Usage: harness-start --diagram ID [--block ID] [--provider claude|codex] [--mode automatic|manual]');
    result=await request('/harness/runs',{method:'POST',body:JSON.stringify({diagramId:option('diagram'),targetDiagramId:option('target-diagram')||'',...(option('revision')?{revision:Number(option('revision'))}:{}),...(option('request-id')?{requestId:option('request-id')}:{}),targetBlockId:option('block')||'',mode:option('mode')||'automatic',provider:option('provider')||'claude',instruction:option('instruction')||''})});
  }
  else if (command === "harness-control") {
    if(!args[0]||!args[1])throw Error('Usage: harness-control RUN_ID pause|stop|resume|pass|fail|mode|record [--version N] [--mode automatic|manual] [--outcome pass|fail] [--note TEXT]');
    result=await request('/harness/runs/'+encodeURIComponent(args[0])+'/'+encodeURIComponent(args[1]),{method:'POST',body:JSON.stringify({...(option('version')?{version:Number(option('version'))}:{}),...(option('attempt')?{attemptId:option('attempt')}:{}),...(option('mode')?{mode:option('mode')}:{}),...(option('outcome')?{outcome:option('outcome')}:{}),...(option('note')?{note:option('note')}:{}),...(option('file')?jsonFile(option('file')):{})})});
  }
  else if (command === "harness-export") result=await request('/harness/export/'+encodeURIComponent(args[0]||''));
  else if (command === "harness-import") {
    if(!args[0]||!option('revision'))throw Error('Usage: harness-import FILE --revision N');
    result=await request('/harness/import',{method:'POST',body:JSON.stringify({bundle:JSON.parse(fs.readFileSync(args[0],'utf8')),revision:Number(option('revision'))})});
  }
  else if (command === "graph-migrate") {
    if(!option('revision'))throw Error('Usage: isp graph-migrate --revision N');
    result=await request('/graph-storage/migrate',{method:'POST',body:JSON.stringify({revision:Number(option('revision'))})});
  }
  else if (command === "block-docs") {
    const id=option('block');if(!id)throw Error('Usage: isp block-docs --block ID');
    result=await request('/blocks/'+encodeURIComponent(id)+'/documents');
  }
  else if (command === "graph-info") {
    if (!args[0] || args[0].startsWith("--")) {
      const state = await request("/graph"+(option("diagram")?"?diagramId="+encodeURIComponent(option("diagram")):""));
      result = {name:state.name,diagram:state.diagram, revision:state.revision, overview:state.overview};
    } else {
      if (!option("revision")) throw new Error("Usage: isp graph-info patch.json --revision N");
      const overview = JSON.parse(fs.readFileSync(args[0], "utf8"));
      const state=await request("/graph"+(option("diagram")?"?diagramId="+encodeURIComponent(option("diagram")):""));
      result = await request("/diagrams/"+state.diagramId, {method:"PATCH", body:JSON.stringify({revision:Number(option("revision")), patch:{overview}})});
    }
  }
  else if (command === "project") result = await request(args.includes("--all-diagrams")?"/project":"/graph"+(option("diagram")?"?diagramId="+encodeURIComponent(option("diagram")):""));
  else if (command === "requests") {
    const query = new URLSearchParams({
      status: args.includes("--all") ? "all" : "pending",
    });
    // This command intentionally ignores the terminal's pinned block.
    if (option("block")) query.set("blockId", option("block"));
    if (args.includes("--global")) query.set("scope", "global");
    result = await request(`/requests?${query}`);
  } else if (command === "jobs") {
    const query = new URLSearchParams({
      status: args.includes("--all") ? "all" : "open",
    });
    if (option("block")) query.set("blockId", option("block"));
    if (args.includes("--global")) query.set("scope", "global");
    result = await request(`/jobs?${query}`);
  } else if(['split-job','merge-jobs'].includes(command)) {
    const revision=Number(option('revision')),block=option('block'),global=args.includes('--global');
    if(!!block===global||!Number.isSafeInteger(revision)||revision<1||!option('file')||!args[0]||args[0].startsWith('--'))throw new Error(`${command} ID[,ID] --block ID / --global --revision N --file tmp/jobs.json`);
    const payload=JSON.parse(fs.readFileSync(option('file'),'utf8'));
    const jobs=command==='split-job'?payload:[payload];
    result=await request(`${global?'/global':`/blocks/${encodeURIComponent(block)}`}/jobs/${command==='split-job'?'split':'merge'}`,{method:'POST',body:JSON.stringify({revision,jobIds:args[0].split(','),jobs})});
  } else if(command==='create-job') {
    const revision=Number(option('revision')),block=option('block'),global=args.includes('--global');
    if(!!block===global||!Number.isSafeInteger(revision)||revision<1)throw new Error('create-job requires exactly one of --block ID / --global, and --revision N');
    if(!!option('title')===!!option('file'))throw new Error('Use --title "Title" [--description "Details"] or --file tmp/job.json');
    if(option('file')&&option('description'))throw new Error('With --file, put the description in the JSON object.');
    const job=option('file')?JSON.parse(fs.readFileSync(option('file'),'utf8')):{title:option('title'),description:option('description')||''};
    result=await request(`${global?'/global':`/blocks/${encodeURIComponent(block)}`}/jobs`,{method:'POST',body:JSON.stringify({title:job.title,description:job.description,revision})});
  } else if (
    ["split-request", "start-job", "complete-job", "reopen-job"].includes(
      command,
    )
  ) {
    const revision = Number(option("revision"));
    if (
      !args[0] ||
      args[0].startsWith("--") ||
      (!option("block") && !args.includes("--global")) ||
      !Number.isSafeInteger(revision) ||
      revision < 1
    )
      throw new Error(
        `${command} ID --block BLOCK_ID --revision N 이 필요합니다.`,
      );
    const base = args.includes("--global")
      ? "/global"
      : `/blocks/${encodeURIComponent(option("block"))}`;
    if (command === "split-request") {
      if (!option("file"))
        throw new Error("--file jobs.json에 JOB 배열을 지정하세요.");
      result = await request(
        `${base}/requests/${encodeURIComponent(args[0])}/jobs`,
        {
          method: "POST",
          body: JSON.stringify({
            revision,
            jobs: JSON.parse(fs.readFileSync(option("file"), "utf8")),
          }),
        },
      );
    } else {
      result = await request(`${base}/jobs/${encodeURIComponent(args[0])}`, {
        method: "PATCH",
        body: JSON.stringify({
          revision,
          status:
            command === "start-job"
              ? "in_progress"
              : command === "complete-job"
                ? "done"
                : "pending",
          resolution: option("note") || "",
        }),
      });
    }
  } else if (command === "consume-request") {
    const revision = Number(option("revision"));
    if (
      !args[0] ||
      args[0].startsWith("--") ||
      !option("block") ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      !option("note")
    )
      throw new Error(
        '사용법: isp consume-request REQUEST_ID --block BLOCK_ID --revision N --note "구현 및 검증 내용"',
      );
    result = await request(
      `/blocks/${encodeURIComponent(option("block"))}/requests/${encodeURIComponent(args[0])}/consume`,
      {
        method: "POST",
        body: JSON.stringify({ revision, resolution: option("note") }),
      },
    );
  } else if (command === "mermaid") result = await request("/mermaid"+(option("diagram")?"?diagramId="+encodeURIComponent(option("diagram")):""));
  else if (command === "present") {
    const artifactId = option("artifact");
    const ids = option("blocks") || option("block");
    const edges = option("edges") || option("edge");
    if (artifactId && (ids || edges || args.includes("--graph")))
      throw new Error("--artifact와 그래프 대상을 함께 지정할 수 없습니다.");
    if (!artifactId && !ids && !edges && !args.includes("--graph"))
      throw new Error(
        "사용법: isp present --blocks ID,ID | --edges ID,ID | --artifact ID | --graph [--message TEXT]",
      );
    result = await request("/present", {
      method: "POST",
      body: JSON.stringify({
        view: artifactId ? "artifacts" : "graph",
        artifactId,
        blockIds: ids ? ids.split(",").filter(Boolean) : [],
        edgeIds: edges ? edges.split(",").filter(Boolean) : [],
        message: option("message") || "",
      }),
    });
  } else if (
    ["add-block", "delete-block", "connect", "disconnect"].includes(command)
  ) {
    const revision = Number(option("revision"));
    if (!Number.isSafeInteger(revision) || revision < 1)
      throw new Error("--revision N에 조회한 프로젝트 revision을 지정하세요.");
    const state = await request("/graph"+(option("diagram")?"?diagramId="+encodeURIComponent(option("diagram")):""));
    if (state.revision !== revision)
      throw new Error(
        "revision 충돌: isp project로 다시 읽고 변경 내용을 재검토하세요.",
      );
    if (command === "add-block") {
      if (!args[0] || args[0].startsWith("--"))
        throw new Error("사용법: isp add-block block.json --revision N");
      const spec = JSON.parse(fs.readFileSync(args[0], "utf8"));
      const block = (await import("../server/model.mjs")).blockSchema.parse({
        diagramId: state.diagramId,
        description: "",
        principle: "",
        implementation: "",
        status: "draft",
        inputs: [],
        outputs: [],
        parameters: {},
        position: { x: 300, y: 300 },
        ...spec,
      });
      if (state.blocks.some((b) => b.id === block.id))
        throw new Error("이미 존재하는 블록 ID입니다.");
      state.blocks.push(block);
    } else if (command === "delete-block") {
      const id = args[0];
      if (!id || id.startsWith("--") || !state.blocks.some((b) => b.id === id))
        throw new Error(
          "사용법: isp delete-block ID --revision N (존재하는 ID 필요)",
        );

      const edges = state.edges.filter(
        (e) => e.source === id || e.target === id,
      );
      if (edges.length && !args.includes("--with-edges"))
        throw new Error(
          "연결된 간선이 있습니다. disconnect로 해제하거나 --with-edges를 지정하세요.",
        );
      state.blocks = state.blocks.filter((b) => b.id !== id);
      state.edges = state.edges.filter(
        (e) => e.source !== id && e.target !== id,
      );
    } else if (command === "connect") {
      const parsePort = (value) => {
        const match = /^([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)$/.exec(value || "");
        if (!match)
          throw new Error(
            "사용법: isp connect SOURCE:PORT TARGET:PORT --revision N [--id EDGE_ID]",
          );
        return match.slice(1);
      };
      const [source, sourceHandle] = parsePort(args[0]);
      const [target, targetHandle] = parsePort(args[1]);
      state.edges.push({
        id: option("id") || `edge-${crypto.randomUUID()}`,
        source,
        sourceHandle,
        target,
        targetHandle,
      });
    } else {
      if (!state.edges.some((e) => e.id === args[0]))
        throw new Error(
          "사용법: isp disconnect EDGE_ID --revision N (존재하는 ID 필요)",
        );
      state.edges = state.edges.filter((e) => e.id !== args[0]);
    }
    result = await request("/project", {
      method: "PUT",
      body: JSON.stringify(state),
    });
  } else if (command === "update") {
    if (!args[0] || args[0].startsWith("--") || !blockId || !option("revision"))
      throw new Error("사용법: isp update patch.json --block ID --revision N");
    result = await request(`/blocks/${encodeURIComponent(blockId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        revision: Number(option("revision")),
        patch: JSON.parse(fs.readFileSync(args[0], "utf8")),
      }),
    });
  } else if (command === 'artifact-update') {
    if(!args[0]||!args[1]||args[1].startsWith('--')||!option('expected-file'))throw new Error('Usage: isp artifact-update ID result.html --expected-file CURRENT_FILE [--title TITLE]');
    result=await registerArtifact(path.resolve(args[1]),{artifactId:args[0],expectedFile:option('expected-file'),title:option('title')});
  } else if (command === "artifact") {
    if (!args[0] || args[0].startsWith("--") || !blockId || !option("revision"))
      throw new Error(
        "사용법: isp artifact result.html --block ID --revision N [--title 제목] [--run ID]",
      );
    result = await registerArtifact(path.resolve(args[0]), {
      blockId,
      revision: Number(option("revision")),
      title: option("title"),
      runId: option("run"),
    });
  } else if (command === "demo") {
    const { sourceRoot } = await request('/workspace-info');
    const { runDemo } = await import(pathToFileURL(path.join(sourceRoot, "examples/denoise.mjs")).href);
    result = await runDemo();
  } else if (command === "help")
    result = `ISP Block Maker bridge — HTTP, no MCP required

isp context                     Read the terminal's pinned block and neighbors
isp --version                   Show this CLI version without connecting\nisp version                     Compare CLI and running workspace server versions\nisp workspace-info              Read workspace/sourceRoot/graphFile/dataDir/tmpDir paths
isp attempts                    Read work attempts, accepted result and current source
isp attempt-start tmp/attempt.json
isp attempt-update ATTEMPT_ID tmp/result.json
isp attempt-accept ATTEMPT_ID    Mark a completed result as accepted (does not restore code)
isp checkpoints                 List saved graph/code snapshots
isp checkpoint --title "Validated implementation"  Save source without altering Git staging
isp checkpoint-compare FROM_ID TO_ID
isp checkpoint-preview CHECKPOINT_ID
isp checkpoint-restore CHECKPOINT_ID --snapshot VALUE  Preserve current source, then restore and stop terminals
isp context --selection         Read the block currently selected in the UI
isp requests                     List pending user requests across ALL blocks
isp requests --all --block ID     Include consumed requests for a block
isp split-request ID --block BLOCK_ID --revision N --file jobs.json
isp split-job JOB_ID --global --revision N --file tmp/jobs.json
isp merge-jobs ID,ID --block BLOCK_ID --revision N --file tmp/merged-job.json
isp create-job --global --revision N --title "Work to queue" [--description "Details"]
isp create-job --block ID --revision N --file tmp/job.json
isp jobs                         List unfinished JOBs across blocks and global scope
isp requests --global            List graph-wide requests
isp jobs --global                List graph-wide JOBs
isp split-request ID --global --revision N --file jobs.json
isp complete-job ID --global --revision N --note "Validation and commit"
isp jobs --all --block ID         Include completed JOBs
isp start-job ID --block BLOCK_ID --revision N
isp complete-job ID --block BLOCK_ID --revision N --note "Implementation and validation"
isp reopen-job ID --block BLOCK_ID --revision N --note "Remaining work"
isp consume-request ID --block BLOCK_ID --revision N --note "Implemented and validated"
isp context --block ID           Read a specific block
isp diagrams                    List named diagrams and the selected ID
isp diagram-add FILE.json --revision N   Create {id,name,overview?} and select it
isp diagram-select ID           Select the default graph for reads/registration
isp diagram-update ID FILE.json --revision N  Rename or update overview
isp diagram-delete ID --revision N      Remove an empty diagram
isp project [--diagram ID|--all-diagrams] Read selected diagram or full project
isp harness-runs                List server-owned harness runs and current steps
isp harness-start --diagram ID [--block ID] [--provider claude|codex] [--mode automatic|manual]
isp harness-control RUN_ID pause|stop|resume|pass|fail|mode|record [--version N] [--mode automatic|manual] [--outcome pass|fail] [--note TEXT]
isp harness-export DIAGRAM_ID    Export a reusable definition as JSON
isp harness-import FILE --revision N  Import without executing
isp graph-migrate --revision N   Back up and migrate block metadata to folders
isp block-docs --block ID        List additional block documents
isp graph-info [--diagram ID]    Read selected diagram purpose, entry point and notes
isp graph-info patch.json --revision N  Update supplied overview fields
isp project                     Read the whole project
isp add-block block.json --revision N
isp delete-block ID --revision N [--with-edges]
isp connect SOURCE:PORT TARGET:PORT --revision N [--id EDGE_ID]
isp disconnect EDGE_ID --revision N
isp present --blocks ID,ID --message "Updated blocks"
isp present --edges EDGE_ID,EDGE_ID --message "Updated connections"
isp present --artifact ARTIFACT_ID --message "Comparison ready"
isp present --graph
isp update patch.json --block ID --revision N
isp viewer-list                 List images and crop requests
isp viewer-open image.raw --spec image.json [--wait 15]  Import/reuse, open and verify display
isp viewer-crops                Read the user's latest explicitly sent crop selection
isp viewer-crops-ack DELIVERY_ID --note "Result / input paths"  Mark a handled crop delivery consumed
isp viewer-crop-stats DELIVERY_ID [--black N] [--white N]  Compact per-region/channel crop statistics
isp viewer-stats IMAGE_ID --roi x,y,w,h [--black N] [--white N]  RAW/RGB source statistics
isp viewer-pixels IMAGE_ID --roi x,y,w,h  Exact pixel values, at most 256 source pixels
isp viewer-control command.json [--wait 15]  Set RAW pixels, zoomPercent, center, render, pixelValues and highlights
isp viewer-command COMMAND_ID    Check applied/failed acknowledgement
isp viewer-command-show COMMAND_ID  Present a stored command again
isp viewer-view [VIEW_ID]        Read live display metadata / explicitly shared screens
isp viewer-image [current|VIEW_ID] [--vision]  Display metadata / PNG path, never image bytes on stdout
isp graph-check [--block ID] [--changed FILE,FILE]  Read-only evidence and review items
isp recipes                      List reusable project execution recipes
isp recipe-show ID               Read recipe and content hash
isp recipe-delete ID --hash HASH Remove a recipe registration (keeps scripts)
isp recipe-save FILE.json        Save {recipe,expectedHash:null|HASH}; does not execute
isp recipe-plan ID [--params FILE.json] [--hash HASH]   Preview executable/argv/cwd/outputs
isp recipe-run ID [--params FILE.json] [--hash HASH]    Execute locally and write a bounded run manifest
isp report-build FILE.json --out artifacts/generated/name.html   Build local offline report; register separately
isp skills                       List project and read-only framework skills
isp skill-show NAME              Read files and current version
isp skill-save FILE.json         Create/update {name, files, version:null|HASH}
isp skill-delete NAME --version HASH   Archive a project skill
isp skill-export NAME,NAME --out FILE.bundle
isp skill-import-preview FILE.bundle
isp skill-import FILE.bundle --choices FILE.json   [{name,version}] from inspected preview
isp viewer-import image.raw --spec image.json
isp viewer-wait REQUEST_ID [--wait SECONDS]  # default: keep long polling until Send/cancel
isp viewer-request IMAGE_ID --message "Select a neutral patch" [--no-wait | --wait SECONDS] [--block ID] [--purpose analysis|white_balance|input]
isp viewer-result REQUEST_ID [--wait 120]   Read status/results, optionally wait for user selection
isp viewer-show REQUEST_ID       Present the crop request in connected browsers
isp viewer-cancel REQUEST_ID     Cancel a pending request
isp document sdd.html --revision N --title "Project SDD"
isp artifact result.html --block ID --revision N --title "Comparison"
isp artifact-update ID result.html --expected-file CURRENT_FILE [--title TITLE]  Update existing result, preserving ID and provenance
isp mermaid                     Export the graph as Mermaid
isp summary summary.json        Record work summary, verification and related IDs
isp diagnostics                 Read bounded server timing diagnostics
isp demo                        Run the synthetic flat-detection / denoise example

Outside the web terminal: npm run isp -- context
Inside an agent shell: node "$ISP_CLI" context (PowerShell: node $env:ISP_CLI context)
Register an entry HTML file. Relative HTML links within its directory and local assets are packaged. Runtime network access is blocked.`;
  else throw new Error(`알 수 없는 명령: ${command}. isp help를 실행하세요.`);
  console.log(
    typeof result === "string" ? result : JSON.stringify(result, null, 2),
  );
}
if(process.env.ISP_TIMING==='1')process.once('exit',()=>console.error('[isp timing] '+JSON.stringify({phase:'process',uptimeMs:Math.round(process.uptime()*1000)})));
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
