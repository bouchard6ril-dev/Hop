const {stripTypeScriptTypes}=require('node:module');
const vm=require('node:vm');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const crypto=require('node:crypto').webcrypto;
const edge=fs.readFileSync('supabase/functions/hop-google-api/index.ts','utf8');
const source=stripTypeScriptTypes(edge.slice(edge.indexOf('// Server-owned Google sync;'),edge.indexOf('Deno.serve(async req=>{')))+'\nthis.syncItem=syncItem;';
async function scenario(kind,options={}){
  const rows=new Map(),items=new Map(),calls=[];
  let postCount=0;
  const json=(v,status=200)=>({status,body:v});
  const d={
    rpc:async(_,{p_hop_id,p_request,p_operation})=>{
      const row=rows.get(p_hop_id)||{state:'idle',google_type:null,google_id:null};
      if(row.state==='pending')return {data:{state:'busy'}};
      const data={state:'claimed',previous_state:row.state,google_type:row.google_type,google_id:row.google_id};
      rows.set(p_hop_id,{...row,state:'pending',request_id:p_request,operation:p_operation});
      return {data};
    },
    from:()=>({update:patch=>({
      eq:(_key,value)=>({
        eq:(_key2,id)=>({
          eq:(_key3,request)=>({
            select:()=>({maybeSingle:async()=>{const row=rows.get(id);if(row.request_id!==request)return {data:null};Object.assign(row,patch);return {data:{hop_id:id}}}}),
            then:fn=>{const row=rows.get(id);if(row.request_id===request)Object.assign(row,patch);return Promise.resolve({error:null}).then(fn)}
          })
        })
      })
    })})
  };
  const fetch=async(url,{method='GET',body}={})=>{
    calls.push({url,method});
    if(url.includes('tasksmcp.googleapis.com')){
      const request=JSON.parse(body),args=request.params.arguments;
      if(request.params.name==='list_tasks')return {ok:true,status:200,json:async()=>({result:{structuredContent:{tasks:[...items.values()].filter(x=>x.notes?.startsWith('[Hop-ID:42]')).map(x=>({id:'mcp_'+x.id,taskListId:'list',description:x.notes}))}}})};
      const task=items.get(args.taskId.replace(/^mcp_/,''));
      if(task)Object.assign(task,{scheduledDate:args.scheduledDate,scheduledTime:args.scheduledTime,timeZone:args.timeZone});
      return {ok:!!task,status:task?200:404,json:async()=>({result:{structuredContent:{task}}})};
    }
    const id=decodeURIComponent(url.split('?')[0].split('/').at(-1));
    if(method==='POST'){
      postCount++;
      const payload=JSON.parse(body);
      const created={...payload,id:payload.id||'task_1'};
      items.set(created.id,created);
      if(options.lostPost)throw Error('timeout');
      return {ok:true,status:200,json:async()=>created};
    }
    if(method==='PATCH'){
      const original=items.get(id);
      if(!original)return {ok:false,status:404};
      const next={...original,...JSON.parse(body)};items.set(id,next);
      return {ok:true,status:200,json:async()=>next};
    }
    if(method==='DELETE'){items.delete(id);return {ok:true,status:204}}
    if(url.includes('?')){
      const list=[...items.values()].filter(x=>url.includes('/events')?x.extendedProperties?.private?.hopId==='42':x.notes?.startsWith('[Hop-ID:42]'));
      return {ok:true,status:200,json:async()=>({items:list})};
    }
    const item=items.get(id);
    return item?{ok:true,status:200,json:async()=>item}:{ok:false,status:404};
  };
  const hex=async s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
  const context={json,crypto,fetch,hex,encodeURIComponent,AbortSignal,Error,Date,console};
  vm.runInNewContext(source,context);
  const b={hop_id:'42',type:kind,body:kind==='event'?{
    summary:'Test',description:'[Hop-ID:42]',extendedProperties:{private:{hopId:'42'}},
    start:{date:'2026-12-01'},end:{date:'2026-12-02'}
  }:{title:'Test',notes:'[Hop-ID:42]',due:'2026-12-01T00:00:00.000Z'}};
  const c={calendar_id:'cal',tasklist_id:'list'};
  const run=(payload=b)=>context.syncItem(payload,'00000000-0000-0000-0000-000000000001',c,d,{'Content-Type':'application/json'});
  return {run,items,rows,calls,get postCount(){return postCount},b};
}
(async()=>{
  const ev=await scenario('event');
  const [a,b]=await Promise.all([ev.run(),ev.run()]);
  assert.equal([a.status,b.status].filter(x=>x===200).length,1);
  assert.equal(ev.postCount,1);
  assert.equal((await ev.run()).status,200);
  assert.equal(ev.postCount,1);
  ev.b.type='none';ev.b.body=null;
  assert.equal((await ev.run()).body.state,'removed');
  assert.equal(ev.items.size,0);
  const task=await scenario('task',{lostPost:true});
  assert.equal((await task.run()).status,409);
  assert.equal(task.postCount,1);
  assert.equal((await task.run()).status,200);
  assert.equal(task.postCount,1);
  const uncertain=await scenario('task',{lostPost:true});
  assert.equal((await uncertain.run()).status,409);
  uncertain.items.clear();
  assert.equal((await uncertain.run()).body.error,'task_creation_uncertain');
  assert.equal(uncertain.postCount,1);
  const switcher=await scenario('event');
  assert.equal((await switcher.run()).status,200);
  const next={hop_id:'42',type:'task',body:{title:'Nouvelle tâche',notes:'[Hop-ID:42]',due:'2026-12-01T00:00:00.000Z'}};
  assert.equal((await switcher.run(next)).body.retry,true);
  assert.equal((await switcher.run(next)).body.state,'synced');
  assert.equal(switcher.items.size,1);
  const timed=await scenario('task');
  timed.b.schedule_time='09:30';
  assert.equal((await timed.run()).body.state,'synced');
  assert.equal(timed.items.get('task_1').scheduledTime,'09:30:00');
  timed.b.schedule_time='14:45';
  assert.equal((await timed.run()).body.state,'synced');
  assert.equal(timed.items.get('task_1').scheduledTime,'14:45:00');
  assert.equal(timed.postCount,1);
  timed.b.schedule_time='';
  assert.equal((await timed.run()).body.state,'synced');
  assert.equal(timed.items.get('task_1').scheduledTime,'');
  const bad=await scenario('event');
  bad.b.body.extendedProperties.private.hopId='another';
  assert.equal((await bad.run()).body.error,'invalid_marker');
  assert.equal(bad.postCount,0);
  console.log('PASS concurrence, reprise après POST perdu, suppression et marqueurs');
})().catch(e=>{console.error(e);process.exitCode=1});
