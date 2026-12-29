import {createClient} from "npm:@supabase/supabase-js@2.49.4";
const origin="https://bouchard6ril-dev.github.io", home=origin+"/Hop/";
const redirect="https://xtxefuqzkiwujiodlepy.supabase.co/functions/v1/hop-google-callback";
const scopes=["openid","email","https://www.googleapis.com/auth/calendar.app.created","https://www.googleapis.com/auth/tasks"];
const enc=new TextEncoder();
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const unb64=(s:string)=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0));
const random=()=>b64(crypto.getRandomValues(new Uint8Array(32)));
const hash=async(s:string)=>new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(s)));
const hex=async(s:string)=>Array.from(await hash(s),b=>b.toString(16).padStart(2,"0")).join("");
function env(n:string){const v=Deno.env.get(n);if(!v)throw Error("configuration missing");return v}
const db=()=>createClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false,autoRefreshToken:false}});
const cors={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store"};
const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{...cors,"Content-Type":"application/json"}});
async function owner(req:Request){const m=req.headers.get("authorization")?.match(/^Bearer (.+)$/i);if(!m)return null;const {data,error}=await db().auth.getUser(m[1]);return error?null:data.user?.id||null}
async function key(){return crypto.subtle.importKey("raw",unb64(env("HOP_GOOGLE_ENCRYPTION_KEY").trim()),{name:"AES-GCM"},false,["encrypt","decrypt"])}
async function seal(s:string,o:string){const iv=crypto.getRandomValues(new Uint8Array(12));const c=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(o)},await key(),enc.encode(s));return b64(iv)+"."+b64(new Uint8Array(c))}
async function open(s:string,o:string){const [iv,c]=s.split(".");return new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv),additionalData:enc.encode(o)},await key(),unb64(c)))}
async function token(params:Record<string,string>){const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({...params,client_id:"315393471439-rt69p6oi7gc454sd7i4v70hg7a5chpsd.apps.googleusercontent.com",client_secret:env("GOOGLE_CLIENT_SECRET")})});const j=await r.json();if(!r.ok)throw Error(j.error==="invalid_grant"?"invalid_grant":"google_token_failed");return j}
// Only import changes made after Hop! last wrote the linked Google task.
async function pullTasks(o:string,c:any,d:any,authorization:string){
  if(!c.tasklist_id)return json({error:"references_required"},409);
  // Import unlinked tasks from the dedicated Hop! Google list. The database
  // transaction records the Google ID before any device receives the task.
  let restPage="";
  do{
    const url="https://tasks.googleapis.com/tasks/v1/lists/"+encodeURIComponent(c.tasklist_id)+
      "/tasks?maxResults=100&showCompleted=false&showHidden=false&showDeleted=false"+
      (restPage?"&pageToken="+encodeURIComponent(restPage):"");
    const response=await fetch(url,{headers:{Authorization:authorization},redirect:"error",signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw Error("google_tasks_read_failed");
    const data=await response.json();
    for(const item of data.items||[]){
      if(!item.id||!item.title||!item.due||item.parent||item.notes?.startsWith("[Hop-ID:"))continue;
      const title=String(item.title),separator=title.indexOf(" : ");
      const task={org:separator<0?"":title.slice(0,separator),name:separator<0?title:title.slice(separator+3),
        status:"À faire",date:String(item.due).slice(0,10),time:"",due:"",follow:"",note:String(item.notes||""),
        dep:0,priority:false,calendarType:"task",calendar:true,subtasks:[],attachments:[]};
      const {data:id,error:importError}=await d.rpc("hop_import_google_task",{p_owner:o,p_google_id:item.id,p_task:task});
      if(importError)throw importError;
      const marker="[Hop-ID:"+id+"]";
      const notes=marker+(item.notes?"\n"+item.notes:"");
      const patched=await fetch(url.split("?")[0]+"/"+encodeURIComponent(item.id),{method:"PATCH",
        headers:{Authorization:authorization,"Content-Type":"application/json"},body:JSON.stringify({notes}),
        redirect:"error",signal:AbortSignal.timeout(20000)});
      if(!patched.ok)throw Error("google_task_link_failed");
    }
    restPage=data.nextPageToken||"";
  }while(restPage);
  const {data:links,error}=await d.from("hop_google_items")
    .select("hop_id,updated_at").eq("owner_id",o).eq("google_type","task")
    .eq("state","idle").not("google_id","is",null);
  if(error)throw error;
  if(!links?.length)return json({changes:[]});
  const known=new Map(links.map((x:any)=>[String(x.hop_id),x]));
  const changes:any[]=[],seen=new Set<string>();
  let page="";
  do{
    const r=await fetch("https://tasksmcp.googleapis.com/mcp/v1",{method:"POST",redirect:"error",
      headers:{Authorization:authorization,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:crypto.randomUUID(),method:"tools/call",params:{name:"list_tasks",
        arguments:{filter:{state:"ALL"},pageSize:100,...(page?{pageToken:page}:{})}}}),signal:AbortSignal.timeout(20000)});
    const j=await r.json().catch(()=>null);
    if(!r.ok||!j||j.error||j.result?.isError)throw Error("google_tasks_read_failed");
    let result=j.result?.structuredContent;
    if(!result){const value=j.result?.content?.find((x:any)=>x.type==="text")?.text;
      try{result=JSON.parse(value)}catch{throw Error("google_tasks_read_failed")}}
    for(const item of result.tasks||[]){
      if(item.deleted)continue;
      const marker=String(item.description||"").split("\n")[0].match(/^\[Hop-ID:([A-Za-z0-9_-]{1,100})\]$/);
      if(!marker||!known.has(marker[1]))continue;
      const id=marker[1];
      if(seen.has(id))throw Error("duplicate_google_items");
      seen.add(id);
      const modified=Date.parse(item.lastModified||"");
      if(!Number.isFinite(modified)||modified<=Date.parse(known.get(id).updated_at))continue;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(item.scheduledDate||""))continue;
      changes.push({hop_id:id,title:item.title||"",note:String(item.description||"").split("\n").slice(1).join("\n"),
        date:item.scheduledDate,time:/^\d{2}:\d{2}/.test(item.scheduledTime||"")?item.scheduledTime.slice(0,5):"",
        completed:!!item.completed,modified:item.lastModified});
    }
    page=result.nextPageToken||"";
  }while(page);
  return json({changes});
}
// Pull edits from the dedicated app-owned calendar. A deleted event never deletes its Hop.
async function pullEvents(o:string,c:any,d:any,authorization:string){
  if(!c.calendar_id)return [];
  const {data:links,error}=await d.from("hop_google_items")
    .select("hop_id,google_id,updated_at").eq("owner_id",o).eq("google_type","event")
    .eq("state","idle").not("google_id","is",null);
  if(error)throw error;
  if(!links?.length)return [];
  const known=new Map(links.map((x:any)=>[String(x.google_id),x]));
  const changes:any[]=[],seen=new Set<string>();
  let page="";
  do{
    const url="https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(c.calendar_id)+
      "/events?maxResults=250&showDeleted=true"+(page?"&pageToken="+encodeURIComponent(page):"");
    const response=await fetch(url,{headers:{Authorization:authorization},redirect:"error",signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw Error("google_calendar_read_failed");
    const result=await response.json();
    for(const item of result.items||[]){
      const link=known.get(String(item.id||""));
      if(!link||item.status==="cancelled")continue;
      if(seen.has(item.id))throw Error("duplicate_google_items");
      seen.add(item.id);
      if(item.extendedProperties?.private?.hopId &&
         String(item.extendedProperties.private.hopId)!==String(link.hop_id))continue;
      const modified=Date.parse(item.updated||"");
      if(!Number.isFinite(modified)||modified<=Date.parse(link.updated_at))continue;
      const allDay=typeof item.start?.date==="string";
      const start=allDay?item.start.date:item.start?.dateTime;
      if(typeof start!=="string"||!String(item.summary||"").trim())continue;
      if(allDay?!/^\d{4}-\d{2}-\d{2}$/.test(start):!Number.isFinite(Date.parse(start)))continue;
      const note=String(item.description||"").replace(/^\[Hop-ID:[A-Za-z0-9_-]{1,100}\](?:\r?\n)?/,"");
      changes.push({kind:"event",hop_id:String(link.hop_id),title:item.summary,
        note,start,allDay,modified:item.updated});
    }
    page=result.nextPageToken||"";
  }while(page);
  return changes;
}
// Server-owned Google sync; included in hop-google-api before the legacy API branch.
async function syncItem(b:any,o:string,c:any,d:any,headers:Record<string,string>) {
  if (!c.calendar_id || !c.tasklist_id) return json({error:"references_required"},409);
  const id=String(b.hop_id??"");
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return json({error:"invalid_hop_id"},400);
  const type=b.type==="none"?"none":b.type==="event"||b.type==="task"?b.type:null;
  if (!type || (type!=="none" && (!b.body || typeof b.body!=="object"))) return json({error:"invalid_payload"},400);
  const marker="[Hop-ID:"+id+"]";
  const body=b.body;
  if(type==="event" && (body.extendedProperties?.private?.hopId!==id || !String(body.description||"").startsWith(marker)))return json({error:"invalid_marker"},400);
  if(type==="task" && !String(body.notes||"").startsWith(marker))return json({error:"invalid_marker"},400);
  const scheduleTime=type==="task"?(b.schedule_time??""):null;
  if(type==="task" && scheduleTime!=="" && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(scheduleTime||""))return json({error:"invalid_schedule_time"},400);
  const reqId=crypto.randomUUID(), op=type==="none"?"remove":"sync";
  const {data:claim,error:claimError}=await d.rpc("hop_claim_google_item",{p_owner:o,p_hop_id:id,p_request:reqId,p_operation:op});
  if(claimError)throw claimError;
  if(claim.state==="busy")return json({error:"sync_in_progress"},409);
  const priorType=claim.google_type,priorId=claim.google_id;
  const urls={event:"https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(c.calendar_id)+"/events",
    task:"https://tasks.googleapis.com/tasks/v1/lists/"+encodeURIComponent(c.tasklist_id)+"/tasks"} as Record<string,string>;
  const gfetch=async(url:string,method="GET",value?:unknown)=>fetch(url,{method,headers,redirect:"error",
    signal:AbortSignal.timeout(20000),...(value?{body:JSON.stringify(value)}:{})});
  const read=async(kind:string,gid:string)=>{const r=await gfetch(urls[kind]+"/"+encodeURIComponent(gid));if(r.status===404||r.status===410)return null;if(!r.ok)throw Error("google_read_failed");return r.json()};
  const matches=(kind:string,item:any)=>kind==="event"?
    item.extendedProperties?.private?.hopId===id && String(item.description||"").startsWith(marker):
    String(item.notes||"").split("\n")[0]===marker;
  const search=async(kind:string)=>{
    let page="",found:any[]=[];
    do{
      const u=urls[kind]+(kind==="event"?"?privateExtendedProperty="+encodeURIComponent("hopId="+id)+"&maxResults=250":
        "?showCompleted=true&showHidden=true&showDeleted=false&maxResults=100");
      const r=await gfetch(u+(page?"&pageToken="+encodeURIComponent(page):""));
      if(!r.ok)throw Error("google_search_failed");
      const j=await r.json();
      found.push(...(j.items||[]).filter((x:any)=>x.status!=="cancelled"&&matches(kind,x)));
      if(found.length>1)throw Error("duplicate_google_items");
      page=j.nextPageToken||"";
    }while(page);
    return found[0]||null;
  };
  // The REST Tasks API discards the time in `due`. Resolve the separate MCP
  // task ID by our marker, then update the scheduled time on that same task.
  const setTaskTime=async()=>{
    let page="",matchesByMarker:any[]=[];
    do{
      const r=await fetch("https://tasksmcp.googleapis.com/mcp/v1",{method:"POST",redirect:"error",
        headers:{Authorization:headers.Authorization,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
        body:JSON.stringify({jsonrpc:"2.0",id:crypto.randomUUID(),method:"tools/call",params:{name:"list_tasks",
          arguments:{filter:{state:"ALL"},pageSize:100,...(page?{pageToken:page}:{})}}}),
        signal:AbortSignal.timeout(20000)});
      const j=await r.json().catch(()=>null);
      if(!r.ok||!j||j.error||j.result?.isError)throw Error("google_tasks_mcp_read_failed");
      let data=j.result?.structuredContent;
      if(!data){try{data=JSON.parse(j.result?.content?.find((x:any)=>x.type==="text")?.text||"")}catch{throw Error("google_tasks_mcp_read_failed")}}
      matchesByMarker.push(...(data.tasks||[]).filter((x:any)=>!x.deleted&&String(x.description||"").split("\n")[0]===marker));
      if(matchesByMarker.length>1)throw Error("duplicate_google_items");
      page=data.nextPageToken||"";
    }while(page);
    if(matchesByMarker.length!==1)throw Error("google_tasks_mcp_link_missing");
    const date=String(body.due||"").slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error("invalid_schedule_date");
    const r=await fetch("https://tasksmcp.googleapis.com/mcp/v1",{method:"POST",redirect:"error",
      headers:{Authorization:headers.Authorization,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:crypto.randomUUID(),method:"tools/call",params:{name:"update_task",
        arguments:{taskId:matchesByMarker[0].id,scheduledDate:date,scheduledTime:scheduleTime?`${scheduleTime}:00`:"",timeZone:"Europe/Paris"}}}),
      signal:AbortSignal.timeout(20000)});
    const j=await r.json().catch(()=>null);
    if(!r.ok||!j||j.error||j.result?.isError)throw Error("google_tasks_mcp_update_failed");
  };
  const finish=async(kind:string|null,gid:string|null,state="idle")=>{
    const {data:saved,error}=await d.from("hop_google_items")
      .update({google_type:kind,google_id:gid,state,request_id:null,operation:null,updated_at:new Date().toISOString()})
      .eq("owner_id",o).eq("hop_id",id).eq("request_id",reqId).select("hop_id").maybeSingle();
    if(error||!saved)throw Error("sync_fence_failed");
  };
  try{
    let existing:any=null,kind:string|null=priorType,gid:string|null=priorId;
    if(kind&&gid){
      existing=await read(kind,gid);
      if(existing&&!matches(kind,existing))throw Error("marker_mismatch");
      if(!existing){kind=null;gid=null}
    }
    // Reconcile legacy links and uncertain POSTs without trusting localStorage IDs.
    if(!existing){
      const ev=await search("event"),task=await search("task");
      if(ev&&task)throw Error("cross_type_conflict");
      if(ev||task){existing=ev||task;kind=ev?"event":"task";gid=existing.id}
    }
    if(existing && (type==="none"||type!==kind)){
      const r=await gfetch(urls[kind!]+"/"+encodeURIComponent(gid!),"DELETE");
      if(!r.ok&&r.status!==404&&r.status!==410)throw Error("google_delete_failed");
      kind=null;gid=null;existing=null;
      await finish(null,null);
      // Reservation was released: switch requires a fresh request to prevent a race.
      return json({state:"removed",retry:type!=="none"});
    }
    if(type==="none"){await finish(null,null);return json({state:"removed"})}
    if(existing){
      const r=await gfetch(urls[type]+"/"+encodeURIComponent(gid!),"PATCH",body);
      if(!r.ok)throw Error("google_patch_failed");
      if(type==="task")await setTaskTime();
      await finish(type,gid);return json({state:"synced",type,id:gid});
    }
    if(type==="task"&&claim.previous_state!=="idle"){
      await finish(null,null,"uncertain");
      return json({error:"task_creation_uncertain"},409);
    }
    // Calendar IDs accept lowercase hexadecimal (a subset of base32hex).
    const eventId=type==="event"?(await hex(o+":"+id)).slice(0,32):null;
    const payload=type==="event"?{...body,id:eventId}:body;
    const r=await gfetch(urls[type],"POST",payload);
    if(type==="event"&&r.status===409){
      const item=await read("event",eventId!);
      if(!item||!matches("event",item))throw Error("calendar_id_conflict");
      await finish("event",eventId);return json({state:"synced",type,id:eventId});
    }
    if(!r.ok)throw Error("google_create_failed");
    const made=await r.json();
    if(!made.id||!matches(type,made))throw Error("google_create_unconfirmed");
    if(type==="task")await setTaskTime();
    await finish(type,made.id);return json({state:"synced",type,id:made.id});
  }catch(e){
    // Keep reservation for reconciliation; never repeat an uncertain Tasks POST.
    const {error}=await d.from("hop_google_items")
      .update({state:"uncertain",updated_at:new Date().toISOString()})
      .eq("owner_id",o).eq("hop_id",id).eq("request_id",reqId);
    return json({error:error?"sync_state_failed":e instanceof Error?e.message:"sync_uncertain"},409);
  }
}

Deno.serve(async req=>{
if(req.method==="OPTIONS")return new Response(null,{headers:cors});
if(req.method!=="POST")return json({error:"method"},405);
try{
const o=await owner(req);if(!o)return json({error:"unauthorized"},401);
const b=await req.json();const d=db();
const {data:c,error}=await d.from("hop_google_connections").select("*").eq("owner_id",o).maybeSingle();
if(error)throw error;if(!c)return json({error:"not_connected"},409);
if(b.action==="status")return json({email:c.google_email,calendar_id:c.calendar_id,tasklist_id:c.tasklist_id});
if(b.action==="links"){const {data:items,error:e}=await d.from("hop_google_items").select("hop_id").eq("owner_id",o).not("google_id","is",null);if(e)throw e;return json({ids:items.map((x:any)=>x.hop_id)});}
const t=await token({grant_type:"refresh_token",refresh_token:await open(c.refresh_ciphertext,o)});
if(!t.access_token)throw Error("refresh failed");
if(t.refresh_token){const {error:e}=await d.from("hop_google_connections").update({refresh_ciphertext:await seal(t.refresh_token,o),updated_at:new Date().toISOString()}).eq("owner_id",o).eq("updated_at",c.updated_at);if(e)throw e}
const headers={Authorization:"Bearer "+t.access_token,"Content-Type":"application/json"};
if(b.action==="pull"){
  const tasksResponse=await pullTasks(o,c,d,headers.Authorization);
  if(!tasksResponse.ok)return tasksResponse;
  const tasksResult=await tasksResponse.json();
  const events=await pullEvents(o,c,d,headers.Authorization);
  return json({changes:[...(tasksResult.changes||[]),...events]});
}
const GC="https://www.googleapis.com/calendar/v3/",GT="https://tasks.googleapis.com/tasks/v1/";
const part=(s:string)=>encodeURIComponent(s);
const get=async(u:string)=>fetch(u,{headers,redirect:"error"});
if(b.action==="prepare"){
  if(!c.calendar_id){
    const response=await fetch(GC+"calendars",{method:"POST",headers,redirect:"error",
      body:JSON.stringify({summary:"Hop !",timeZone:"Europe/Paris"}),signal:AbortSignal.timeout(20000)});
    if(!response.ok)return json({error:"calendar_create_failed"},502);
    const created=await response.json();
    if(!created.id)throw Error("calendar_id_missing");
    const {data:saved,error:e}=await d.from("hop_google_connections")
      .update({calendar_id:created.id,updated_at:new Date().toISOString()})
      .eq("owner_id",o).is("calendar_id",null).select("calendar_id").maybeSingle();
    if(e)throw e;
    if(!saved)return json({error:"calendar_binding_conflict"},409);
    c.calendar_id=saved.calendar_id;
  }
  if(!c.tasklist_id){
    const response=await fetch(GT+"users/@me/lists",{method:"POST",headers,redirect:"error",
      body:JSON.stringify({title:"Hop !"}),signal:AbortSignal.timeout(20000)});
    if(!response.ok)return json({error:"tasklist_create_failed"},502);
    const created=await response.json();
    if(!created.id)throw Error("tasklist_id_missing");
    const {data:saved,error:e}=await d.from("hop_google_connections")
      .update({tasklist_id:created.id,updated_at:new Date().toISOString()})
      .eq("owner_id",o).is("tasklist_id",null).select("tasklist_id").maybeSingle();
    if(e)throw e;
    if(!saved)return json({error:"tasklist_binding_conflict"},409);
    c.tasklist_id=saved.tasklist_id;
  }
  return json({calendar_id:c.calendar_id,tasklist_id:c.tasklist_id});
}
if(b.action==="probe"){
if(!c.calendar_id||!c.tasklist_id)return json({error:"references_required"},409);
const [a,z]=await Promise.all([get(GC+"calendars/"+part(c.calendar_id)+"/events?maxResults=1"),get(GT+"lists/"+part(c.tasklist_id)+"/tasks?maxResults=1")]);
return json({calendar_access:a.ok,tasklist_access:z.ok},a.ok&&z.ok?200:502);
}
if(b.action==="discover"){
// Read-only discovery. Calendar list may not be available with calendar.app.created.
const lists=[];let page="";do{const r=await get(GT+"users/@me/lists?maxResults=100"+(page?"&pageToken="+part(page):""));if(!r.ok)return json({error:"tasklist_discovery_failed"},502);const j=await r.json();lists.push(...(j.items||[]).filter((x:any)=>x.title==="Hop !").map((x:any)=>({id:x.id,title:x.title})));page=j.nextPageToken||""}while(page);
const calendars=[];let calendarDiscovery=true;page="";do{const r=await get(GC+"users/me/calendarList?maxResults=250"+(page?"&pageToken="+part(page):""));if(!r.ok){calendarDiscovery=false;break}const j=await r.json();calendars.push(...(j.items||[]).filter((x:any)=>x.summary==="Hop !"&&!x.primary&&x.accessRole==="owner").map((x:any)=>({id:x.id,title:x.summary})));page=j.nextPageToken||""}while(page);
return json({calendars,lists,calendarDiscovery});
}
if(b.action==="bind"){
const cal=typeof b.calendar_id==="string"?b.calendar_id:c.calendar_id;
const list=typeof b.tasklist_id==="string"?b.tasklist_id:c.tasklist_id;
if(!cal||!list||cal.length>512||list.length>512)return json({error:"references_required"},400);
if((c.calendar_id&&c.calendar_id!==cal)||(c.tasklist_id&&c.tasklist_id!==list))return json({error:"references_already_bound"},409);
const [a,z]=await Promise.all([get(GC+"calendars/"+part(cal)),get(GT+"users/@me/lists/"+part(list))]);
if(!a.ok||!z.ok)return json({error:"references_not_accessible"},409);
const [aa,zz]=await Promise.all([a.json(),z.json()]);
if(aa.summary!=="Hop !"||zz.title!=="Hop !")return json({error:"not_hop_resources"},409);
const {data:bound,error:e}=await d.from("hop_google_connections").update({calendar_id:cal,tasklist_id:list,updated_at:new Date().toISOString()}).eq("owner_id",o).is("calendar_id",null).is("tasklist_id",null).select("calendar_id,tasklist_id").maybeSingle();
if(e)throw e;if(!bound&&!(c.calendar_id===cal&&c.tasklist_id===list))return json({error:"binding_conflict"},409);
return json({calendar_id:cal,tasklist_id:list});
}
if(b.action==="sync")return syncItem(b,o,c,d,headers);
if(b.action!=="api")return json({error:"unsupported_action"},400);
if(!c.calendar_id||!c.tasklist_id)return json({error:"references_required"},409);
const method=String(b.method||"GET").toUpperCase();
if(method!=="GET")return json({error:"legacy_write_disabled"},405);
const u=new URL(String(b.url));if(u.username||u.password||u.hash)return json({error:"invalid_url"},400);
const eb="/calendar/v3/calendars/"+part(c.calendar_id)+"/events",tb="/tasks/v1/lists/"+part(c.tasklist_id)+"/tasks";
const base=u.origin==="https://www.googleapis.com"?eb:u.origin==="https://tasks.googleapis.com"?tb:"";
if(!base||!(u.pathname===base||(u.pathname.startsWith(base+"/")&&/^[A-Za-z0-9_%.-]+$/.test(u.pathname.slice(base.length+1)))))return json({error:"resource_forbidden"},403);
const collection=u.pathname===base;if((method==="POST"&&!collection)||(["PATCH","DELETE"].includes(method)&&collection))return json({error:"method_resource"},405);
if(u.searchParams.has("access_token")||u.searchParams.has("key"))return json({error:"query_forbidden"},400);
if(["PATCH","DELETE"].includes(method)){const prior=await get(u.origin+u.pathname);if(!prior.ok)return json({error:"resource_not_found"},prior.status);const item=await prior.json();if(!(item.extendedProperties?.private?.hopId||/^\[Hop-ID:[^\]]+\]/.test(item.notes||"")))return json({error:"not_hop_item"},403)}
if(["POST","PATCH"].includes(method)){if(!b.body||!(b.body.extendedProperties?.private?.hopId||/^\[Hop-ID:[^\]]+\]/.test(b.body.notes||"")))return json({error:"missing_hop_marker"},400)}
const res=await fetch(u,{method,headers,redirect:"error",...(["POST","PATCH"].includes(method)?{body:JSON.stringify(b.body)}:{})});
return new Response(res.status===204?null:await res.text(),{status:res.status,headers:{...cors,"Content-Type":"application/json"}});
}catch(e){return json({error:e instanceof Error&&e.message==="invalid_grant"?"reconnect_required":"google_api_failed"},502)}
});
