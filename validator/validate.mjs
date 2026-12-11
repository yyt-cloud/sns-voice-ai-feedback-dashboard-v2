import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {readJSON,atomic,staticRecords,contentKey,key,inWindow} from '../lib/data.mjs';
const root = process.cwd();
const input = JSON.parse(await readFile(path.join(root, 'data/collected.json'), 'utf8'));
let previousPayload = { records: [] };
try {
  previousPayload = JSON.parse(await readFile(path.join(root, 'comments.json'), 'utf8'));
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const previousRecords = Array.isArray(previousPayload.records) ? previousPayload.records : [];
if (!Array.isArray(previousPayload.records)) throw new Error('Invalid existing comments.json; refusing to overwrite');
const recordKey = record => `${record.source}:${record.source_id}`;
const baseline=await staticRecords(root);
const queuePath=path.join(root,'data/analysis-queue.json');
const queue=await readJSON(queuePath,{records:[]});
if(!Array.isArray(queue.records))throw new Error('Invalid analysis queue');
const required = ['source', 'source_id', 'product', 'platform', 'author', 'published_at', 'content_original', 'fetched_at', 'raw_sha256', 'evidence_ref', 'url'];
const hosts = {
  'Google Play': new Set(['play.google.com']),
  'App Store': new Set(['apps.apple.com', 'itunes.apple.com']),
  'Product Hunt': new Set(['www.producthunt.com', 'producthunt.com']),
  'X (Twitter)': new Set(['x.com', 'www.x.com']),
  Reddit: new Set(['reddit.com', 'www.reddit.com']),
  'Hacker News': new Set(['news.ycombinator.com'])
};
const seenIds = new Set([...previousRecords,...queue.records,...baseline].map(recordKey));
const seenContent = new Set([...previousRecords,...queue.records,...baseline].map(contentKey));
const verified = [];
const rejected = [];

for (const record of input.records || []) {
  const reasons = [];
  if(input.window&&!inWindow(record,input.window))reasons.push('outside:weekly_window');
  if(baseline.some(r=>r.id&&r.id===record.id&&r.product===record.product))reasons.push('duplicate:static_id');
  for (const field of required) if (!String(record[field] ?? '').trim()) reasons.push(`missing:${field}`);
  if (!/^[a-f0-9]{64}$/i.test(record.raw_sha256 || '')) reasons.push('invalid:raw_sha256');
  const testHackerNewsCandidate = process.env.TEST_MODE === 'true' && record.source === 'hacker_news' && record.verification_status === 'public_api_candidate';
  if (record.verification_status !== 'official_api_verified' && !testHackerNewsCandidate) reasons.push('invalid:verification_status');
  try {
    const hostname = new URL(record.url).hostname;
    if (!hosts[record.platform]?.has(hostname)) reasons.push('invalid:source_host');
  } catch { reasons.push('invalid:url'); }
  const compoundId = `${record.source}:${record.source_id}`;
  if (seenIds.has(compoundId)) reasons.push('duplicate:source_id');
  const currentContentKey = contentKey(record);
  if (seenContent.has(currentContentKey)) reasons.push('duplicate:content');
  try {
    const raw = JSON.parse(await readFile(path.join(root, record.evidence_ref), 'utf8'));
    const actualHash = createHash('sha256').update(JSON.stringify(raw)).digest('hex');
    if (actualHash !== record.raw_sha256) reasons.push('mismatch:evidence_hash');
  } catch { reasons.push('missing:evidence_file'); }
  if (reasons.length) rejected.push({ record, reasons });
  else {
    verified.push(record);
    seenIds.add(compoundId);
    seenContent.add(currentContentKey);
  }
}

await mkdir(path.join(root, 'data/rejected'), { recursive: true });
await writeFile(path.join(root, 'data/rejected/latest.json'), JSON.stringify(rejected, null, 2) + '\n');
// Only fully analyzed reviews enter the published file. New records remain resumable.
queue.records.push(...verified.map(r=>({...r,collection_window:input.window,enrichment_status:'pending'})));
await atomic(queuePath,queue);
await atomic(path.join(root,'data/validation.json'),{new_record_count:verified.length,rejected_count:rejected.length});
console.log(`Queued ${verified.length}; rejected ${rejected.length}. Published records unchanged.`);
