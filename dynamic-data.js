(function(root){
 const contentKey=r=>`${r.product}:${String(r.content_original||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase()}`;
 function merge(baseline,records){
  const result=baseline.slice(),seen=new Set(baseline.map(contentKey)),ids=new Set(baseline.filter(r=>r.id).map(r=>`${r.product}:${r.id}`));
  for(const r of records){
   if(r.enrichment_status!=='complete'||!r.content_original||!r.product)continue;
   const id=`${r.product}:${r.id}`;
   if(seen.has(contentKey(r))||(r.id&&ids.has(id)))continue;
   seen.add(contentKey(r));ids.add(id);result.push(r);
  }return result;
 }
 function weekLabel(w){const end=new Date(w.end);const day=end.getUTCDate();return `${end.getUTCMonth()+1}月第${Math.floor((day-1)/7)+1}周`;}
 root.VocDynamic={merge,weekLabel};
})(globalThis);
