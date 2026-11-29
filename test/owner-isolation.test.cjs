const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('index.html','utf8');
const start=html.indexOf('function activateOwner(owner){');
const end=html.indexOf('hopAccount.onclick=',start);
assert(start>0&&end>start,'owner activation present');
const local=new Map([
  ['hop-test-tasks',JSON.stringify([{id:11,name:'Ancien compte'}])],
  ['hop-orgs-v1',JSON.stringify([{name:'Privé A'}])],
  ['hop-notifications','1']
]);
const localStorage={
  getItem:k=>local.has(k)?local.get(k):null,
  setItem:(k,v)=>local.set(k,String(v))
};
const ctx={
  localStorage,legacyOwner:'A',activeOwner:null,tasks:[],theme:'immersive',
  orgs:[],orgDefaults:[{name:'Défaut'}],notificationEnabled:false,notifiedKeys:new Set(),
  syncReady:false,syncOwner:null,syncRevision:null,syncBaseline:null,
  settingsOwner:null,settingsBaseline:null,settingsProblem:'',
  trashOwner:null,trashPreviousTasks:[],attachDraft:[],gQueue:Promise.resolve(),
  ownerKey:(key,owner=ctx.activeOwner)=>owner?key+':'+owner:null,
  setTheme:()=>{},render:()=>{},updateAlerts:()=>{},syncHop:()=>{},
  queueMicrotask:()=>{},structuredClone
};
vm.runInNewContext(html.slice(start,end)+'\nthis.activate=activateOwner;',ctx);
ctx.activate('A');
assert.equal(ctx.tasks[0].name,'Ancien compte');
assert.equal(ctx.orgs[0].name,'Privé A');
ctx.tasks=[{id:22,name:'Modification A'}];
ctx.activate(null);
assert.equal(ctx.tasks.length,0,'sign-out clears in-memory tasks');
ctx.activate('B');
assert.equal(ctx.tasks.length,0,'new owner never inherits old tasks');
assert.equal(ctx.orgs[0].name,'Défaut');
assert.equal(ctx.notificationEnabled,false);
assert.equal(localStorage.getItem('hop-test-tasks:B'),null);
assert.equal(localStorage.getItem('hop-orgs-v1:B'),null);
ctx.activate('A');
assert.equal(ctx.tasks[0].name,'Ancien compte');
assert.equal(localStorage.getItem('hop-test-tasks'),JSON.stringify([{id:11,name:'Ancien compte'}]));
console.log('PASS migration liée au propriétaire, changement de compte et déconnexion');
