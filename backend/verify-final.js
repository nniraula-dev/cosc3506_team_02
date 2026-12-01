const assert=require('node:assert/strict');
const base=process.argv[2]||'http://127.0.0.1:3106';
if (!new URL(base).hostname.match(/^(localhost|127\.0\.0\.1)$/)) throw new Error('Use a disposable local test instance for this mutation test.');
async function api(path,body,token,method='GET',status=200){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();assert.equal(r.status,status,`${path} ${JSON.stringify(j)}`);return j;}
async function login(email){let c=await api('/api/auth/request',{email},null,'POST');return(await api('/api/auth/verify',{email,challenge_code:c.challenge_code},null,'POST')).token;}
async function restore(reference, reason, staff){
const state=await api(`/api/opportunities/${reference}/lifecycle`);
if(state.lifecycle_state!=='open')await api(`/api/opportunities/${reference}/lifecycle`,{lifecycle_state:'open',reason},staff,'PATCH');
}
(async()=>{
const staff=await login('r3.staff@algomau.ca'), jordan=await login('r3.jordan@algomau.ca'), priya=await login('r3.priya@algomau.ca'), alex=await login('r3.alex@algomau.ca'), s02=await login('r3.s02@algomau.ca'), unrelated=await login('final.ss-001@algomau.ca');
await api('/api/final/operations',undefined,unrelated,'GET',403);
await api('/api/staff/faculty/F-JORDAN/verify',{},unrelated,'PATCH',403);
await api('/api/faculty/me',{public_profile:false},jordan,'PATCH');
assert(!(await api('/api/showcase')).some(x=>x.fixture_id==='R-501'));
await api('/api/faculty/F-JORDAN',undefined,unrelated,'GET',404);
await api('/api/faculty/me',{public_profile:true},jordan,'PATCH');
await restore('O-305','Correct accidental withdrawal',staff);
await restore('O-303','Restore staged accidental expiry before schedule verification',staff);
await api('/api/opportunities/O-303/schedule',{target_term:'2026F',deadline:'2026-01-01'},priya,'PATCH');
let l=await api('/api/opportunities/O-303/lifecycle');assert.equal(l.lifecycle_state,'expired');
await api('/api/opportunities/O-303/lifecycle',{lifecycle_state:'open',reason:'Extended by Center'},staff,'PATCH');
let q=await api('/api/final/staff/queue?limit=40',undefined,staff);let o=q.find(x=>x.submission_id==='O-302');assert(o);
await api(`/api/opportunities/${o.id}/engagement`,{engagement_state:'partner-confirmed'},staff,'PUT');
await api(`/api/opportunities/${o.id}/engagement`,{engagement_state:'not-contacted'},staff,'PUT');
let out=(await api('/api/outcomes/mine',undefined,s02)).find(x=>x.fixture_id==='R-501');assert(out);
await api(`/api/outcomes/${out.id}/consent`,{public_consent:false},s02,'PATCH');assert(!(await api('/api/showcase')).some(x=>x.fixture_id==='R-501'));
await api('/api/final/staff/people/F-ALEX',{account_status:'departed'},staff,'PATCH');
await api('/api/final/staff/people/F-PRIYA',{account_status:'active',inquiry_preference:'none'},staff,'PATCH');
await api('/api/final/staff/people/S02',{account_status:'graduated'},staff,'PATCH');
assert(!(await api('/api/faculty?limit=40')).some(x=>x.fixture_id==='F-ALEX'));
await api('/api/faculty/F-PRIYA/contact',undefined,unrelated,'GET',404);
assert((await api('/api/outcomes/mine',undefined,s02)).some(x=>x.fixture_id==='R-501'));
q=await api('/api/final/staff/queue?limit=40',undefined,staff);assert(q.find(x=>x.submission_id==='O-302').supervision_paused);
await api('/api/final/staff/opportunities/O-302/reassign',{faculty_fixture_id:'F-JORDAN'},staff,'PATCH');
await api('/api/final/notification-simulation',{enabled:true},staff,'PUT');
await api('/api/intake',{organisation_name:'Final QA',contact_name:'Evaluator',contact_email:'qa@example.com',title:'Notification fallback',description:'Test',capacity:'one-team-only',areas:['Cybersecurity']},null,'POST',201);
let ops=await api('/api/final/operations',undefined,staff);assert(ops.notification.failed_count>0);
await api('/api/final/notification-simulation',{enabled:false},staff,'PUT');
const a=await api('/api/projects?limit=20'),b=await api('/api/projects?limit=20&offset=20');assert.equal(a.length,20);assert.equal(b.length,20);assert(!a.some(x=>b.some(y=>y.fixture_id===x.fixture_id)));
console.log(JSON.stringify({result:'PASS',checks:['staff authorization','retroactive consent','private direct access','RC01 expiry','RC02 lifecycle','RC04 engagement','RC05 visibility','departed faculty','inactive inquiry','graduate history','orphan reassignment','notification fallback','bounded discovery'],page_records:a.length,page_bytes:JSON.stringify(a).length}));
})().catch(e=>{console.error(e.message);process.exitCode=1});
