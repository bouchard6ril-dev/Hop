const {stripTypeScriptTypes}=require('node:module');
const vm=require('node:vm');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const crypto=require('node:crypto').webcrypto;
const edge=fs.readFileSync('supabase/functions/hop-google-api/index.ts','utf8');
const source=stripTypeScriptTypes(edge.slice(edge.indexOf('// Only import changes'),edge.indexOf('// Server-owned Google sync;'))+'\nthis.pullTasks=pullTasks;');
let linked=false,inserted=0,patched=false;
const d={rpc:async(_,args)=>{assert.equal(args.p_google_id,'google-1');inserted++;linked=true;return {data:'123'}},
  from:()=>({select:()=>({eq(){return this},not:async()=>({data:linked?[{hop_id:'123',updated_at:'2026-11-30T00:00:00Z'}]:[]})})})};
const fetch=async(url,options)=>{
  if(url.startsWith('https://tasks.googleapis.com/')){
    if(options.method==='PATCH'){patched=JSON.parse(options.body).notes.startsWith('[Hop-ID:123]');return {ok:true}}
    return {ok:true,json:async()=>({items:patched?[]:[{id:'google-1',title:'CAF : Déclarer',due:'2026-12-01T00:00:00.000Z'}]})};
  }
  return {ok:true,json:async()=>({result:{structuredContent:{tasks:patched?[{
    description:'[Hop-ID:123]',title:'CAF : Déclarer',scheduledDate:'2026-12-01',scheduledTime:'09:30:00',lastModified:'2026-12-01T10:00:00Z'
  }]:[]}}})};
};
const context={crypto,Date,JSON,Number,Set,Map,Error,AbortSignal,fetch,json:body=>({body})};
vm.runInNewContext(source,context);
(async()=>{
  const first=await context.pullTasks('owner',{tasklist_id:'list'},d,'Bearer test');
  assert.equal(inserted,1);assert.equal(patched,true);
  assert.equal(first.body.changes[0].time,'09:30');
  await context.pullTasks('owner',{tasklist_id:'list'},d,'Bearer test');
  assert.equal(inserted,1);
  console.log('PASS nouvelle tâche Google liée une seule fois');
})().catch(e=>{console.error(e);process.exitCode=1});
