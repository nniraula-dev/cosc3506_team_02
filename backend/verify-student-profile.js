/* Behavioral check of first-time student profiles; disposable localhost only. */
const assert = require('node:assert/strict');
const base = process.argv[2] || 'http://localhost:3106';
if (!['localhost','127.0.0.1'].includes(new URL(base).hostname)) {
  throw new Error('Use a disposable localhost API. This creates a test student.');
}
async function api(path,{body,token,method=body===undefined?'GET':'POST',status=200}={}) {
  const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const j=await r.json();assert.equal(r.status,status,`${path}: ${JSON.stringify(j)}`);return j;
}
(async()=>{
  const email=`profile-check-${Date.now()}@algomau.ca`;
  await api('/api/auth/request',{body:{email:'invalid@example.com'},status:400});
  const challenge=await api('/api/auth/request',{body:{email}});
  const session=await api('/api/auth/verify',{body:{email,challenge_code:challenge.challenge_code}});
  const token=session.token;
  assert.equal((await api('/api/me',{token})).student,null);
  await api('/api/student/me',{method:'PUT',body:{display_name:'Anonymous edit'},status:401});
  const created=await api('/api/student/me',{token,method:'PUT',body:{display_name:'Presentation Student'}});
  assert.match(created.fixture_id,/^STU-/);
  assert.equal(created.public_profile,false);
  await api('/api/auth/verify',{body:{email,challenge_code:challenge.challenge_code},status:401});
  const detailed=await api('/api/student/me',{token,method:'PUT',body:{display_name:'Presentation Student',program:'Computer Science',study_year:'Third year',bio:'Interested in accessible student tools.',interests:['Software Engineering','Human-Computer Interaction']}});
  assert.equal(detailed.fixture_id,created.fixture_id);
  assert.equal(detailed.public_profile,false);
  await api(`/api/students/${created.fixture_id}`,{status:404});
  await api('/api/student/me',{token,method:'PUT',body:{interests:['Unknown area']},status:400});
  const edited=await api('/api/student/me',{token,method:'PUT',body:{display_name:'Edited Student',public_profile:true}});
  assert.equal(edited.program,'Computer Science');
  assert.equal(edited.study_year,'Third year');
  assert.equal(edited.bio,'Interested in accessible student tools.');
  assert.deepEqual(edited.interests,['Software Engineering','Human-Computer Interaction']);
  const publicProfile=await api(`/api/students/${created.fixture_id}`);
  assert.equal(publicProfile.display_name,'Edited Student');
  assert.equal(publicProfile.email,undefined);
  assert.equal(publicProfile.user_id,undefined);
  assert.equal(edited.fixture_id,created.fixture_id);
  assert.equal(edited.display_name,'Edited Student');
  assert.equal(edited.public_profile,true);
  const me=await api('/api/me',{token});
  assert.equal(me.student.fixture_id,created.fixture_id);
  assert.equal(me.faculty,null);
  assert.equal(me.user.is_admin,false);
  assert.deepEqual(await api(`/api/students/${created.fixture_id}/outcomes`),[]);
  await api('/api/final/operations',{token,status:403});
  await api('/api/student/me',{token,method:'PUT',body:{display_name:'Edited Student',public_profile:false}});
  await api(`/api/students/${created.fixture_id}/outcomes`,{status:404});
  await api(`/api/students/${created.fixture_id}`,{status:404});
  console.log(JSON.stringify({result:'PASS',checks:['Algoma domain validation','new student sign-in','authenticated profile creation','stable generated reference','profile update persistence','private default','public profile opt-in and withdrawal','student has no staff or faculty privileges']}));
})().catch(e=>{console.error(e.message);process.exitCode=1;});
