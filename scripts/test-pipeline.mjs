import {mkdtemp,cp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=process.cwd(), dir=await mkdtemp(path.join(tmpdir(),'voc-pipeline-'));
const out=path.join(root,'pipeline-results');await mkdir(out,{recursive:true});
const report={};
const run=script=>{const p=spawnSync(process.execPath,[path.join(root,script)],{cwd:dir,env:process.env,stdio:'inherit',timeout:600000});if(p.status!==0)throw new Error(`${script} failed (${p.status}): ${p.error?.message||''}`);};
try {
 for(const f of ['config','prompts','comments.json'])await cp(path.join(root,f),path.join(dir,f),{recursive:true});
 const old=JSON.parse(await readFile(path.join(dir,'comments.json'),'utf8'));
 run('collector/collect.mjs');run('validator/validate.mjs');
 const verified=JSON.parse(await readFile(path.join(dir,'comments.json'),'utf8'));
 report.collected=JSON.parse(await readFile(path.join(dir,'data/collected.json'),'utf8')).records.length;
 report.validated_new=verified.new_record_count;
 const newKeys=new Set(verified.new_record_keys);
 const candidates=verified.records.filter(r=>newKeys.has(`${r.source}:${r.source_id}`));
 const chosen=[],counts={};
 for(const r of candidates)if((counts[r.product]||0)<2&&chosen.length<10){chosen.push(r);counts[r.product]=(counts[r.product]||0)+1;}
 for(const r of candidates)if(chosen.length<10&&!chosen.includes(r))chosen.push(r);
 assert.ok(chosen.length>0,'No new review available for test');
 report.selected=chosen.length;report.products=chosen.map(r=>r.product);
 const sample={...verified,records:[...old.records,...chosen],new_record_keys:chosen.map(r=>`${r.source}:${r.source_id}`),new_record_count:chosen.length,record_count:old.records.length+chosen.length};
 await writeFile(path.join(dir,'comments.json'),JSON.stringify(sample));
 run('enricher/enrich.mjs');
 const enriched=JSON.parse(await readFile(path.join(dir,'comments.json'),'utf8'));
 assert.deepEqual(enriched.records.slice(0,old.records.length),old.records);
 assert.ok(enriched.records.slice(old.records.length).every(r=>r.enrichment_status==='complete'));
 report.ai_completed=chosen.length;report.old_records_unchanged=true;
 const collected=JSON.parse(await readFile(path.join(dir,'data/collected.json'),'utf8'));
 await writeFile(path.join(dir,'data/collected.json'),JSON.stringify({...collected,records:chosen}));
 run('validator/validate.mjs');
 const again=JSON.parse(await readFile(path.join(dir,'comments.json'),'utf8'));
 assert.deepEqual(again.records,enriched.records);assert.equal(again.new_record_count,0);
 report.duplicate_replay_appended=0;report.saved_and_read_back=true;
 await writeFile(path.join(out,'reviews.json'),JSON.stringify(enriched.records.slice(old.records.length),null,2));
 report.result='sample_pipeline_passed';
} catch(e){report.result='failed';report.error=e.message;process.exitCode=1;}
finally {
 for(const [from,to] of [['data/enrichment','diagnostics'],['comments.json','test-comments.json'],['data/weekly','weekly']]){
  try{await cp(path.join(dir,from),path.join(out,to),{recursive:true});}catch{}
 }
 report.production_data_written=false;
 await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
