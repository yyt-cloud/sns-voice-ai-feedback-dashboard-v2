import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,cp,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {weeklyWindow,inWindow} from '../lib/data.mjs';
import '../dynamic-data.js';
const repo=path.resolve(import.meta.dirname,'..');
const read=async p=>JSON.parse(await readFile(p,'utf8'));
async function fixture(){
 const dir=await mkdtemp(path.join(tmpdir(),'voc-regression-'));await mkdir(path.join(dir,'data/raw'),{recursive:true});
 await cp(path.join(repo,'prompts'),path.join(dir,'prompts'),{recursive:true});
 const baseline={id:'static',product:'Test',content_original:'already static'};
 await writeFile(path.join(dir,'index.html'),'const allData = '+JSON.stringify([baseline])+';');
 const old={id:'old',source:'test',source_id:'old',product:'Test',content_original:'immutable',summary:'preserve me',enrichment_status:'complete'};
 await writeFile(path.join(dir,'comments.json'),JSON.stringify({records:[old]}));
 return {dir,old,baseline};
}
function run(dir,script,extra={}){return spawnSync(process.execPath,[...(extra.preload?['--import',extra.preload]:[]),path.join(repo,script)],{cwd:dir,env:{...process.env,OPENAI_API_KEY:'test-only',MOCK_DIR:dir,...extra.env},encoding:'utf8'});}
test('Wednesday Beijing 09:00 window excludes end and includes start',()=>{
 const w=weeklyWindow(new Date('2026-12-10T00:00:00Z'));
 assert.equal(w.end,'2026-12-09T01:00:00.000Z');assert.equal(w.start,'2026-12-02T01:00:00.000Z');
 assert.ok(inWindow({published_at:w.start},w));assert.ok(!inWindow({published_at:w.end},w));
 assert.equal(weeklyWindow(new Date('2026-12-09T00:59:00Z')).end,'2026-12-02T01:00:00.000Z');
});
test('validator excludes static duplicates, queues new, preserves nonempty published data and deduplicates replay',async()=>{
 const {dir,old}=await fixture();const raw={text:'evidence'};const hash=createHash('sha256').update(JSON.stringify(raw)).digest('hex');
 await writeFile(path.join(dir,'data/raw/proof.json'),JSON.stringify(raw));
 const base={source:'test',source_id:'new',product:'Test',platform:'Google Play',author:'test',published_at:'2026-12-04T00:00:00Z',fetched_at:'now',raw_sha256:hash,evidence_ref:'data/raw/proof.json',url:'https://play.google.com/test',verification_status:'official_api_verified',content_original:'new comment'};
 await writeFile(path.join(dir,'data/collected.json'),JSON.stringify({window:weeklyWindow(new Date('2026-12-10')),records:[base,{...base,source_id:'static-copy',content_original:'already static'},{...base,source_id:'late',published_at:'2026-12-09T01:00:00Z'}]}));
 assert.equal(run(dir,'validator/validate.mjs').status,0);
 assert.deepEqual((await read(path.join(dir,'comments.json'))).records,[old]);
 assert.equal((await read(path.join(dir,'data/analysis-queue.json'))).records.length,1);
 assert.equal(run(dir,'validator/validate.mjs').status,0);
 assert.equal((await read(path.join(dir,'data/analysis-queue.json'))).records.length,1);
});
test('frontend merge retains baseline, omits pending and deduplicates dynamic records',()=>{
 const a={product:'A',id:'old',content_original:'keep'};
 const b={product:'A',id:'new',content_original:'new',enrichment_status:'complete'};
 assert.deepEqual(VocDynamic.merge([a],[{...a,enrichment_status:'complete'},b,b,{...b,id:'pending',content_original:'pending',enrichment_status:'pending'}]),[a,b]);
 assert.equal(a.enrichment_status,undefined);
});
test('fatal pause checkpoints completed stages; resume publishes once and preserves old record',async()=>{
 const {dir,old}=await fixture();
 await writeFile(path.join(dir,'data/analysis-queue.json'),JSON.stringify({records:[{id:'new',source:'test',source_id:'new',product:'Test',content_original:'good',raw_sha256:'hash'}]}));
 const preload=path.join(dir,'mock.mjs');
 await writeFile(preload,`
 import {readFileSync,appendFileSync} from 'node:fs';
 const dir=process.env.MOCK_DIR;
 const prompts=Object.fromEntries(['translation','summary','sentiment','taxonomy','filter','review'].map(k=>[k,readFileSync(dir+'/prompts/'+k+'.md','utf8')]));
 globalThis.fetch=async (url,options)=>{
 const body=JSON.parse(options.body),stage=Object.keys(prompts).find(k=>body.messages[0].content.startsWith(prompts[k]));
 appendFileSync(dir+'/calls.log',stage+'\\n');
 if(stage===process.env.FAIL_STAGE)return {ok:false,status:401,json:async()=>({error:{message:'unauthorized'}})};
 const v={translation:{content_translation:'好用'},summary:{summary:'用户称赞产品。'},sentiment:{sentiment:'Positive'},taxonomy:{category_lvl1:'综合使用评价',category_lvl2:'整体评价与信任',category_lvl3:'综合使用评价'},review:{approved:true,issues:[]}}[stage];
 return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(v)}}]})};};
 `);
 const first=run(dir,'enricher/enrich.mjs',{preload,env:{FAIL_STAGE:'sentiment'}});assert.equal(first.status,1,first.stderr);
 assert.deepEqual((await read(path.join(dir,'comments.json'))).records,[old]);
 assert.equal((await readFile(path.join(dir,'calls.log'),'utf8')).trim(),'translation\nsummary\nsentiment');
 const second=run(dir,'enricher/enrich.mjs',{preload});assert.equal(second.status,0,second.stderr);
 const published=await read(path.join(dir,'comments.json'));assert.deepEqual(published.records[0],old);assert.equal(published.records.length,2);
 assert.equal((await read(path.join(dir,'data/analysis-queue.json'))).records.length,0);
 assert.equal((await readFile(path.join(dir,'calls.log'),'utf8')).split('\n').filter(x=>x==='translation').length,1);
 assert.equal(run(dir,'enricher/enrich.mjs',{preload}).status,0);
 assert.deepEqual((await read(path.join(dir,'comments.json'))).records,published.records);
});
test('one semantic failure does not prevent other records from being published; failed record remains queued',async()=>{
 const {dir,old}=await fixture();
 await writeFile(path.join(dir,'data/analysis-queue.json'),JSON.stringify({records:['bad','good'].map(id=>({id,source:'test',source_id:id,product:'Test',content_original:id,raw_sha256:id}))}));
 const preload=path.join(dir,'mock.mjs');
 await writeFile(preload,`
 import {readFileSync} from 'node:fs';
 const dir=process.env.MOCK_DIR;
 const prompts=Object.fromEntries(['translation','summary','sentiment','taxonomy','filter','review'].map(k=>[k,readFileSync(dir+'/prompts/'+k+'.md','utf8')]));
 globalThis.fetch=async (url,options)=>{
 const body=JSON.parse(options.body),stage=Object.keys(prompts).find(k=>body.messages[0].content.startsWith(prompts[k]));
 const bad=body.messages[1].content.includes('"content_original":"bad"');
 const v={translation:{content_translation:'好用'},summary:{summary:'用户称赞产品。'},sentiment:{sentiment:'Positive'},taxonomy:{category_lvl1:'综合使用评价',category_lvl2:'整体评价与信任',category_lvl3:'综合使用评价'},review:{approved:!bad,issues:bad?['Unsupported claim']:[]}}[stage];
 return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(v)}}]})};};
 `);
 const result=run(dir,'enricher/enrich.mjs',{preload});assert.equal(result.status,1);
 const stored=await read(path.join(dir,'comments.json'));assert.deepEqual(stored.records[0],old);assert.equal(stored.records.length,2);assert.equal(stored.records[1].id,'good');
 const queued=await read(path.join(dir,'data/analysis-queue.json'));assert.equal(queued.records.length,1);assert.equal(queued.records[0].id,'bad');
});
