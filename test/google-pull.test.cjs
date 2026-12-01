const {stripTypeScriptTypes}=require('node:module');
const vm=require('node:vm');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const crypto=require('node:crypto').webcrypto;
const edge=fs.readFileSync('supabase/functions/hop-google-api/index.ts','utf8');
const source=stripTypeScriptTypes(edge.slice(edge.indexOf('// Only import changes'),edge.indexOf('// Server-owned Google sync;'))+'\nthis.pullTasks=pullTasks;');
const rows=[{hop_id:'42',updated_at:'2026-11-30T10:00:00Z'},{hop_id:'43',updated_at:'2026-11-30T10:00:00Z'}];
const pages=[
  {tasks:[
    {description:'[Hop-ID:42]\nNote',title:'CAF : Déclarer',scheduledDate:'2026-12-01',scheduledTime:'09:30:00',lastModified:'2026-11-30T10:01:00Z',completed:false},
    {description:'[Hop-ID:43]',title:'Ancien',scheduledDate:'2026-12-01',lastModified:'2026-11-30T09:59:00Z'},
    {description:'Tâche personnelle',title:'À exclure',scheduledDate:'2026-12-01',lastModified:'2026-11-30T10:02:00Z'}
  ],nextPageToken:'next'},
  {tasks:[{description:'[Hop-ID:99]',title:'Sans liaison',scheduledDate:'2026-12-01',lastModified:'2026-11-30T10:02:00Z'}]}
];
let index=0;
const context={crypto,Date,JSON,Number,Set,Map,Error,AbortSignal,
  json:(body,status=200)=>({body,status}),
  fetch:async(_url,{body})=>{
    if(_url.startsWith('https://tasks.googleapis.com/'))return {ok:true,json:async()=>({items:[]})};
    const args=JSON.parse(body).params.arguments;
    assert.equal(args.pageToken,index?'next':undefined);
    return {ok:true,json:async()=>({result:{structuredContent:pages[index++]}})};
  }
};
vm.runInNewContext(source,context);
const d={from:()=>({select:()=>({eq(){return this},not:async()=>({data:rows})})})};
(async()=>{
  const result=await context.pullTasks('owner',{tasklist_id:'list'},d,'Bearer test');
  assert.equal(result.status,200);
  assert.equal(result.body.changes.length,1);
  assert.equal(result.body.changes[0].hop_id,'42');
  assert.equal(result.body.changes[0].time,'09:30');
  assert.equal(result.body.changes[0].note,'Note');
  assert.equal(index,2);
  console.log('PASS import Google modifié, exclusion des tâches anciennes et non liées');
})().catch(e=>{console.error(e);process.exitCode=1});
