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
Deno.serve(async req=>{
if(req.method==="OPTIONS")return new Response(null,{headers:cors});
if(req.method!=="POST")return json({error:"method"},405);
try{
const o=await owner(req);if(!o)return json({error:"unauthorized"},401);
const b=await req.json();const d=db();
const {data:c,error}=await d.from("hop_google_connections").select("*").eq("owner_id",o).maybeSingle();
if(error)throw error;if(!c)return json({error:"not_connected"},409);
if(b.action==="status")return json({email:c.google_email,calendar_id:c.calendar_id,tasklist_id:c.tasklist_id});
const t=await token({grant_type:"refresh_token",refresh_token:await open(c.refresh_ciphertext,o)});
if(!t.access_token)throw Error("refresh failed");
if(t.refresh_token){const {error:e}=await d.from("hop_google_connections").update({refresh_ciphertext:await seal(t.refresh_token,o),updated_at:new Date().toISOString()}).eq("owner_id",o).eq("updated_at",c.updated_at);if(e)throw e}
const headers={Authorization:"Bearer "+t.access_token,"Content-Type":"application/json"};
const GC="https://www.googleapis.com/calendar/v3/",GT="https://tasks.googleapis.com/tasks/v1/";
const part=(s:string)=>encodeURIComponent(s);
const get=async(u:string)=>fetch(u,{headers,redirect:"error"});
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
if(b.action!=="api")return json({error:"unsupported_action"},400);
if(!c.calendar_id||!c.tasklist_id)return json({error:"references_required"},409);
const method=String(b.method||"GET").toUpperCase();
if(!["GET","POST","PATCH","DELETE"].includes(method))return json({error:"method"},405);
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
