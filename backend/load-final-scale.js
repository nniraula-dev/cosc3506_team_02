/* Load an equivalent scale dataset through ordinary authenticated product APIs.
 * API tokens stay in memory. Each faculty member creates and publishes their own work.
 * Safe to resume: existing people and deterministic project titles are retained.
 */
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const base=(process.argv[2]||"").replace(/\/$/,"");
if(!/^https?:\/\//.test(base))throw new Error("Pass the test deployment API URL.");
const fixture=JSON.parse(readFileSync(join(__dirname,"final_fixture","scale_fixture.json"),"utf8"));
async function api(path,body,token,method="POST"){
  const response=await fetch(base+path,{method,headers:{"Content-Type":"application/json",...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok)throw new Error(`${method} ${path}: ${response.status} ${result.error}`);
  return result;
}
async function login(email){
  const c=await api("/api/auth/request",{email});
  return(await api("/api/auth/verify",{email,challenge_code:c.challenge_code})).token;
}
async function batches(items, work) {
  for (let start = 0; start < items.length; start += 4) {
    await Promise.all(items.slice(start,start+4).map(work));
    console.log(`Scale import progress ${Math.min(start+4,items.length)}/${items.length}`);
  }
}
(async()=>{
  const staff=await login("r3.staff@algomau.ca");
  await batches(fixture.faculty, async person => {
    const email=`final.${person.fixture_id.toLowerCase()}@algomau.ca`;
    const token=await login(email);
    const me=await api("/api/me",undefined,token,"GET");
    if(!me.faculty)await api("/api/final/staff/faculty",{fixture_id:person.fixture_id,email,display_name:person.display_name},staff);
    await api(`/api/staff/faculty/${person.fixture_id}/verify`,{},staff,"PATCH");
    await api("/api/faculty/me",{display_name:person.display_name,public_profile:person.public_profile,inquiry_preference:person.inquiry_preference==="not-accepting"?"none":person.inquiry_preference,bio:`Research in ${person.areas.join(" and ")}.`},token,"PATCH");
    const existing=await api("/api/projects/mine",undefined,token,"GET");
    for(const item of fixture.opportunities.filter(x=>x.owner===person.fixture_id)){
      const found = existing.find(x=>x.title===item.title);
      if(found?.status === "published")continue;
      const created=found || await api("/api/projects",{title:item.title,description:"Synthetic opportunity for final release scale evaluation.",student_level:"Undergraduate",term:item.term,areas:item.areas},token);
      await api(`/api/projects/${created.fixture_id}/manage`,{status:"published"},token,"PATCH");
    }
  });
  await batches(fixture.students, async person => {
    const token=await login(`final.${person.fixture_id.toLowerCase()}@algomau.ca`);
    await api("/api/student/me",{fixture_id:person.fixture_id,display_name:person.display_name,public_profile:false},token,"PUT");
  });
  console.log(JSON.stringify({faculty:fixture.faculty.length,students:fixture.students.length,opportunities:fixture.opportunities.length,method:"Ordinary staff onboarding, faculty profile and project creation/publication, student profile APIs",equivalent_dataset:true}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
