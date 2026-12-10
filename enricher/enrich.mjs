import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {taxonomyFrom,validateCategories} from './rules.mjs';
import {askWithFeedback} from './retry.mjs';
import {readJSON,atomic,key,contentKey,staticRecords} from '../lib/data.mjs';

const root=process.cwd(), dataPath=path.join(root,'comments.json');
const apiKey=process.env.OPENAI_API_KEY;
if(!apiKey)throw new Error('OPENAI_API_KEY missing; enrichment cannot run');
const base=(process.env.OPENAI_BASE_URL||'https://gw.gburouter.com/v1').replace(/\/$/,'');
const model=process.env.OPENAI_MODEL||'gbu-azure-gpt-6-luna';
const prompts=Object.fromEntries(await Promise.all(['translation','summary','sentiment','taxonomy','filter','review'].map(async k=>[k,await readFile(path.join(root,'prompts',k+'.md'),'utf8')])));
const dictionary=taxonomyFrom(prompts.taxonomy);
const promptHash=createHash('sha256').update(JSON.stringify(prompts)).digest('hex');
const payload=JSON.parse(await readFile(dataPath,'utf8'));
const queuePath=path.join(root,'data/analysis-queue.json');
const queue=await readJSON(queuePath,{records:[]});
if(!Array.isArray(queue.records)||!Array.isArray(payload.records))throw new Error('Invalid record store');
const baseline=await staticRecords(root);
const publishedKeys=new Set([...payload.records,...baseline].map(key));
const publishedContents=new Set([...payload.records,...baseline].map(contentKey));
queue.records=queue.records.filter(r=>!publishedKeys.has(key(r))&&!publishedContents.has(contentKey(r)));
const limit=Number(process.env.ANALYSIS_LIMIT||100);
if(!Number.isInteger(limit)||limit<1)throw new Error('Invalid ANALYSIS_LIMIT');
const pending=queue.records.slice(0,limit);
const failed=[];let completed=0;
let currentRecord;
const diagnosticsDir=path.join(root,'data/enrichment');
await mkdir(diagnosticsDir,{recursive:true});
// Persist each failed attempt immediately so cancellation does not erase evidence.
const attemptPath=path.join(diagnosticsDir,'attempts.jsonl');
await writeFile(attemptPath,'');
const labels={Positive:'积极',Negative:'消极',Neutral:'中立',Mixed:'折中'};
async function save(){await atomic(dataPath,payload);await atomic(queuePath,queue);}
async function ask(stage,input,check,instruction=''){
 if(currentRecord.review_issues)instruction+='\n上次语义审校意见（仅供复核，仍以原文及分类字典为准）：'+currentRecord.review_issues;
 const cacheKey=createHash('sha256').update(JSON.stringify({stage,input,instruction,promptHash,model})).digest('hex');
 currentRecord.analysis_cache ||= {};
 if(Object.hasOwn(currentRecord.analysis_cache,cacheKey))return check(currentRecord.analysis_cache[cacheKey]);
 let accepted;
 const answer=await askWithFeedback({stage,input,prompt:prompts[stage]+'\n'+instruction,check:v=>{const answer=check(v);accepted=v;return answer;},
  request:async messages=>{
   const response=await fetch(base+'/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},body:JSON.stringify({model,response_format:{type:'json_object'},messages})});
   if(!response.ok){
    const detail=await response.json().catch(()=>({}));
    const message=String(detail.error?.message||'').split(apiKey).join('[REDACTED]').replace(/sk-[A-Za-z0-9_-]+/g,'[REDACTED]').slice(0,800);
    const error=new Error(`AI HTTP ${response.status}: ${message}`);
    error.fatal=[401,402,403,429].includes(response.status);throw error;
   }
   const body=await response.json();return JSON.parse(body.choices?.[0]?.message?.content||'null');
  },onFailure:async detail=>{
   await writeFile(attemptPath,JSON.stringify({id:currentRecord.id,source:currentRecord.source,source_id:currentRecord.source_id,...detail})+'\n',{flag:'a'});
   console.warn(`${stage} attempt ${detail.attempt}: ${detail.reason}`);
  }});
 currentRecord.analysis_cache[cacheKey]=accepted;await atomic(queuePath,queue);return answer;
}
function textField(key,allowEmpty=false){return v=>{if(!v||typeof v[key]!=='string'||(!allowEmpty&&!v[key].trim()))throw new Error('Invalid '+key);return v[key].trim();};}
console.log(`Latest prompts: ${dictionary.size} classification paths; ${pending.length} NEW reviews to process.`);
for(const source of pending){
 currentRecord=source;
 try{
  const original={product:source.product,content_original:source.content_original};
  const result={};
  result.content_translation=await ask('translation',{content_original:source.content_original},textField('content_translation',!source.content_original));
  result.summary=await ask('summary',original,textField('summary',true));
  result.sentiment=await ask('sentiment',original,v=>{if(!Object.hasOwn(labels,v?.sentiment))throw new Error('Invalid sentiment');return v.sentiment;});
  const categoryInput={product:source.product,summary:result.summary};
  const categories=await ask('taxonomy',categoryInput,v=>{
   if(v?.needs_original===true)return {needs_original:true};
   return validateCategories(v,dictionary);
  },'本次未提供原文。若属于需要回查原文的不确定情况，只返回 {"needs_original":true}，不要猜测；否则按既定格式输出三个分类字段。');
  Object.assign(result,categories.needs_original?await ask('taxonomy',{...categoryInput,content_original:source.content_original},v=>validateCategories(v,dictionary)):categories);
  if(source.product==='Simeji'){
   const voice=await ask('filter',{n:1,...original},v=>{
    const i=v?.items?.[0];
    if(v?.items?.length!==1||i?.n!==1||!['明确相关','不确定','不相关'].includes(i?.decision)||typeof i.reason!=='string'||!Array.isArray(i.evidence)||i.evidence.some(e=>typeof e!=='string'||!source.content_original.includes(e)))throw new Error('Invalid Simeji decision or non-verbatim evidence');
    return i;
   });
   result.voice_relevance=voice.decision;result.voice_evidence=voice.evidence;result.voice_reason=voice.reason;
   result.is_voice_related=voice.decision==='不确定'?null:voice.decision==='明确相关';
  }
  const review=await ask('review',{...original,...result},v=>{
   if(typeof v?.approved!=='boolean'||!Array.isArray(v.issues)||v.issues.some(i=>typeof i!=='string'))throw new Error('Invalid review result');return v;
  },'分类字典与口径如下；不要仅凭父级名称的字面含义额外收紧纳入条件：\n'+prompts.taxonomy);
  if(!review.approved){source.review_issues=review.issues.join('; ');source.analysis_cache={};throw new Error('Semantic review: '+review.issues.join('; '));}
  Object.assign(source,result,{sentimentLabel:labels[result.sentiment],enrichment_provider:'gbu-gpt-gateway',enrichment_model:model,enrichment_sha256:source.raw_sha256,enrichment_prompt_sha256:promptHash,enriched_at:new Date().toISOString(),enrichment_status:'complete'});
  const published={...source};delete published.analysis_cache;delete published.last_error;delete published.review_issues;
  if(!publishedKeys.has(key(source))&&!publishedContents.has(contentKey(source))){payload.records.push(published);publishedKeys.add(key(source));publishedContents.add(contentKey(source));}
  queue.records=queue.records.filter(r=>r!==source);
  payload.record_count=payload.records.length;payload.generated_at=new Date().toISOString();
  completed++;await save();console.log(`Completed ${completed}/${pending.length}; ${source.id}`);
 }catch(error){
  source.enrichment_status='pending';source.last_error=error.message;
  failed.push({id:source.id,source:source.source,source_id:source.source_id,...(error.detail||{reason:error.message})});
  await save();console.warn(`Pending review ${source.id}: ${error.message}`);
  if(error.fatal||error.detail?.fatal)break;
 }
}
await mkdir(path.join(root,'data/enrichment'),{recursive:true});
await writeFile(path.join(root,'data/enrichment/latest.json'),JSON.stringify({prompt_sha256:promptHash,total:pending.length,completed,remaining:queue.records.length,failed},null,2)+'\n');
console.log(`Completed ${completed}; pending ${failed.length}. Historical records were not processed.`);
if(failed.length)process.exitCode=1;
