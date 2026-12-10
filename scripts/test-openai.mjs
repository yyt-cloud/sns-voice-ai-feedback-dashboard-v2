// Isolated connectivity check: no review data is read or written.
const key=process.env.OPENAI_API_KEY;
if(!key)throw new Error('OPENAI_API_KEY is not configured');
async function call(endpoint,body){
 const r=await fetch('https://api.openai.com/v1/'+endpoint,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(60000)});
 const data=await r.json().catch(()=>({}));
 console.log(JSON.stringify({endpoint,status:r.status,error_type:data.error?.type,error_code:data.error?.code}));
 if(!r.ok)throw new Error(`OpenAI ${endpoint} returned HTTP ${r.status}; see status and error code above`);
 return data;
}
const models=await call('models');
const available=new Set((models.data||[]).map(m=>m.id));
// Probe only; this does not select the production review-analysis model.
const model='gpt-5-mini';
console.log(JSON.stringify({test_model:model,available:available.has(model)}));
if(!available.has(model))throw new Error('Test model unavailable. Configure an approved accessible model before inference.');
const result=await call('responses',{model,input:'Reply only with OK.',max_output_tokens:256,reasoning:{effort:'minimal'},store:false});
const output=(result.output||[]).flatMap(i=>i.content||[]).filter(c=>c.type==='output_text').map(c=>c.text).join('').trim();
console.log(JSON.stringify({response_status:result.status,nonempty_output:!!output,usage:result.usage}));
if(result.status!=='completed'||!output)throw new Error('Inference did not complete with text');
console.log('OpenAI authentication and minimal inference passed. No review records were processed.');
