import {createClient} from "npm:@supabase/supabase-js@2.49.4";
import {createDAVClient} from "npm:tsdav@2.5.3";
import ICAL from "npm:ical.js@2.2.1";

const origin="https://bouchard6ril-dev.github.io";
const cors={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store"};
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{...cors,"Content-Type":"application/json"}});
const db=()=>createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
const enc=new TextEncoder();
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const unb64=(s:string)=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0));
async function key(){const raw=Deno.env.get("HOP_GOOGLE_ENCRYPTION_KEY");if(!raw)throw Error("configuration_missing");return crypto.subtle.importKey("raw",unb64(raw.trim()),{name:"AES-GCM"},false,["encrypt","decrypt"])}
async function seal(value:string,owner:string){const iv=crypto.getRandomValues(new Uint8Array(12));const bytes=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode("hop-icloud:"+owner)},await key(),enc.encode(value));return b64(iv)+"."+b64(new Uint8Array(bytes))}
async function open(value:string,owner:string){const [iv,data]=value.split(".");return new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv),additionalData:enc.encode("hop-icloud:"+owner)},await key(),unb64(data)))}
const validUrl=(value:string)=>{const u=new URL(value);if(u.protocol!=="https:"||!/(^|\.)caldav\.icloud\.com$/i.test(u.hostname)||u.username||u.password||u.search||u.hash)throw Error("invalid_calendar_url");return u.href};
async function dav(appleId:string,password:string){
  const client=await createDAVClient({serverUrl:"https://caldav.icloud.com",credentials:{username:appleId,password},authMethod:"Basic",defaultAccountType:"caldav"});
  const calendars=await client.fetchCalendars();
  return {client,calendars};
}
function calendarFor(calendars:any[],url:string){return calendars.find(c=>validUrl(c.url)===url)}
const uid=(owner:string,id:string)=>"hop-"+owner+"-"+id+"@hop.local";
const escapeIcs=(value:string)=>String(value||"").replace(/\\/g,"\\\\").replace(/\r?\n/g,"\\n").replace(/,/g,"\\,").replace(/;/g,"\\;");
function ics(owner:string,id:string,body:any){
  const stamp=new Date().toISOString().replace(/[-:]|\.\d{3}/g,"");
  const start=body.start?.dateTime?new Date(body.start.dateTime):null;
  const end=body.end?.dateTime?new Date(body.end.dateTime):null;
  let dates="";
  if(start&&end&&Number.isFinite(+start)&&Number.isFinite(+end)&&+end>+start){
    dates="DTSTART:"+start.toISOString().replace(/[-:]|\.\d{3}/g,"")+"\r\nDTEND:"+end.toISOString().replace(/[-:]|\.\d{3}/g,"");
  }else if(/^\d{4}-\d{2}-\d{2}$/.test(body.start?.date||"")&&/^\d{4}-\d{2}-\d{2}$/.test(body.end?.date||"")){
    dates="DTSTART;VALUE=DATE:"+body.start.date.replaceAll("-","")+"\r\nDTEND;VALUE=DATE:"+body.end.date.replaceAll("-","");
  }else throw Error("invalid_date");
  return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Hop//iCloud//FR","CALSCALE:GREGORIAN","BEGIN:VEVENT",
    "UID:"+uid(owner,id),"DTSTAMP:"+stamp,dates,"SUMMARY:"+escapeIcs(body.summary),
    "DESCRIPTION:"+escapeIcs(body.description||""),"END:VEVENT","END:VCALENDAR",""].join("\r\n");
}
function readEvent(data:string,owner:string,id:string){
  const component=new ICAL.Component(ICAL.parse(data));
  const inner=component.getFirstSubcomponent("vevent");
  if(!inner)throw Error("invalid_icloud_event");
  const event=new ICAL.Event(inner);
  if(event.uid!==uid(owner,id)||inner.getFirstProperty("rrule"))throw Error("unsupported_icloud_event");
  const start=event.startDate;
  if(!start)throw Error("invalid_icloud_date");
  const date=start.isDate?String(start.year).padStart(4,"0")+"-"+String(start.month).padStart(2,"0")+"-"+String(start.day).padStart(2,"0"):null;
  const dateTime=start.isDate?null:start.toJSDate().toISOString();
  return {title:String(event.summary||""),note:String(event.description||"").replace(/^\[Hop-ID:[A-Za-z0-9_-]{1,100}\](?:\r?\n)?/,""),date,dateTime,allDay:!!start.isDate};
}
async function account(req:Request){const bearer=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];if(!bearer)return null;const {data,error}=await db().auth.getUser(bearer);return error?null:data.user?.id||null}
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(req.method!=="POST"||req.headers.get("origin")!==origin)return json({error:"forbidden"},403);
  const owner=await account(req);if(!owner)return json({error:"unauthorized"},401);
  try{
    const body=await req.json(), d=db(), action=body?.action;
    const {data:connection,error:connectionError}=await d.from("hop_icloud_connections").select("*").eq("owner_id",owner).maybeSingle();
    if(connectionError)throw connectionError;
    if(action==="status")return json({connected:!!connection,apple_id:connection?.apple_id||""});
    if(action==="connect"){
      const appleId=String(body.apple_id||"").trim().toLowerCase(),password=String(body.password||"").trim();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(appleId)||password.length<8||password.length>128)return json({error:"invalid_credentials"},400);
      if(connection&&connection.apple_id!==appleId)return json({error:"disconnect_first"},409);
      const {data:attempt,error:attemptError}=await d.from("hop_icloud_auth_attempts")
        .select("attempts,window_started").eq("owner_id",owner).maybeSingle();
      if(attemptError)throw attemptError;
      const active=attempt&&Date.now()-Date.parse(attempt.window_started)<600000;
      if(active&&attempt.attempts>=5)return json({error:"too_many_attempts"},429);
      const {error:rateError}=await d.from("hop_icloud_auth_attempts").upsert({
        owner_id:owner,window_started:active?attempt.window_started:new Date().toISOString(),
        attempts:active?attempt.attempts+1:1
      },{onConflict:"owner_id"});
      if(rateError)throw rateError;
      let calendars:any[];
      try{({calendars}=await dav(appleId,password))}catch{return json({error:"icloud_login_failed"},401)}
      const choices=calendars.filter(c=>String(c.displayName||"").trim()==="Hop !");
      if(choices.length!==1)return json({error:choices.length?"multiple_hop_calendars":"calendar_missing"},409);
      const url=validUrl(choices[0].url);
      const {error}=await d.from("hop_icloud_connections").upsert({owner_id:owner,apple_id:appleId,password_ciphertext:await seal(password,owner),calendar_url:url,updated_at:new Date().toISOString()},{onConflict:"owner_id"});
      if(error)throw error;
      await d.from("hop_icloud_auth_attempts").delete().eq("owner_id",owner);
      return json({connected:true,apple_id:appleId});
    }
    if(action==="disconnect"){
      if(!connection)return json({connected:false});
      const {error:linksError}=await d.from("hop_icloud_items").delete().eq("owner_id",owner);
      if(linksError)throw linksError;
      const {error}=await d.from("hop_icloud_connections").delete().eq("owner_id",owner);
      if(error)throw error;
      return json({connected:false});
    }
    if(!connection)return json({error:"not_connected"},409);
    const password=await open(connection.password_ciphertext,owner);
    const {client,calendars}=await dav(connection.apple_id,password);
    const calendar=calendarFor(calendars,connection.calendar_url);
    if(!calendar)return json({error:"calendar_unavailable"},409);
    if(action==="sync"){
      const id=String(body.hop_id||"");
      if(!/^[A-Za-z0-9_-]{1,100}$/.test(id))return json({error:"invalid_hop_id"},400);
      const {data:link,error:linkError}=await d.from("hop_icloud_items").select("*").eq("owner_id",owner).eq("hop_id",id).maybeSingle();
      if(linkError)throw linkError;
      const objectUrl=validUrl(new URL("hop-"+id+".ics",calendar.url.endsWith("/")?calendar.url:calendar.url+"/").href);
      if(!objectUrl.startsWith(validUrl(calendar.url)))throw Error("invalid_object_url");
      const auth="Basic "+btoa(String.fromCharCode(...enc.encode(connection.apple_id+":"+password)));
      const get=()=>fetch(objectUrl,{headers:{Authorization:auth},redirect:"error",signal:AbortSignal.timeout(20000)});
      const current=await get();
      if(action==="remove"||body.type==="none"){
        if(current.ok){
          if(link?.etag&&current.headers.get("etag")!==link.etag)return json({error:"icloud_conflict"},409);
          const deleted=await fetch(objectUrl,{method:"DELETE",headers:{Authorization:auth,"If-Match":current.headers.get("etag")||"*"},redirect:"error",signal:AbortSignal.timeout(20000)});
          if(!deleted.ok&&deleted.status!==404)return json({error:"icloud_delete_failed"},502);
        }else if(current.status!==404)throw Error("icloud_read_failed");
        if(link){const {error}=await d.from("hop_icloud_items").delete().eq("owner_id",owner).eq("hop_id",id);if(error)throw error}
        return json({state:"removed"});
      }
      const payload=body.event;
      if(!payload||payload.extendedProperties?.private?.hopId!==id||!String(payload.description||"").startsWith("[Hop-ID:"+id+"]"))return json({error:"invalid_event"},400);
      const data=ics(owner,id,payload);
      if(current.ok){
        const etag=current.headers.get("etag");
        if(link?.etag&&etag!==link.etag)return json({error:"icloud_conflict"},409);
        const existing=readEvent(await current.text(),owner,id);
        if(!existing)throw Error("icloud_marker_mismatch");
      }else if(current.status!==404)throw Error("icloud_read_failed");
      const headers:Record<string,string>={Authorization:auth,"Content-Type":"text/calendar; charset=utf-8",
        [current.ok?"If-Match":"If-None-Match"]:current.ok?current.headers.get("etag")||"*":"*"};
      const put=await fetch(objectUrl,{method:"PUT",headers,body:data,redirect:"error",signal:AbortSignal.timeout(20000)});
      if(!put.ok)return json({error:put.status===412?"icloud_conflict":"icloud_write_failed"},put.status===412?409:502);
      const verified=await get();
      if(!verified.ok||!verified.headers.get("etag"))throw Error("icloud_verify_failed");
      const {error}=await d.from("hop_icloud_items").upsert({owner_id:owner,hop_id:id,object_url:objectUrl,etag:verified.headers.get("etag"),updated_at:new Date().toISOString()},{onConflict:"owner_id,hop_id"});
      if(error)throw error;
      return json({state:"synced"});
    }
    if(action==="pull"){
      const {data:links,error}=await d.from("hop_icloud_items").select("hop_id,object_url,etag").eq("owner_id",owner);
      if(error)throw error;
      if(!links?.length)return json({changes:[]});
      const objects=await client.fetchCalendarObjects({calendar,objectUrls:links.map((x:any)=>x.object_url)});
      const byUrl=new Map(objects.map((x:any)=>[new URL(String(x.url),calendar.url).href,x]));
      const changes=[];
      for(const link of links){
        const item:any=byUrl.get(new URL(link.object_url).href);
        if(!item||!item.etag||item.etag===link.etag||!item.data)continue;
        const parsed=readEvent(item.data,owner,link.hop_id);
        if(!parsed.title.trim())continue;
        changes.push({hop_id:link.hop_id,etag:item.etag,old_etag:link.etag,...parsed});
      }
      return json({changes});
    }
    if(action==="ack"){
      const id=String(body.hop_id||""),etag=String(body.etag||""),old=String(body.old_etag||"");
      if(!/^[A-Za-z0-9_-]{1,100}$/.test(id)||!etag||!old)return json({error:"invalid_ack"},400);
      const {data,error}=await d.from("hop_icloud_items").update({etag,updated_at:new Date().toISOString()})
        .eq("owner_id",owner).eq("hop_id",id).eq("etag",old).select("hop_id").maybeSingle();
      if(error)throw error;
      return json({acknowledged:!!data});
    }
    return json({error:"unsupported_action"},400);
  }catch{console.error("Hop iCloud error");return json({error:"icloud_server_error"},500)}
});
