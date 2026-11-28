/* Read-only verification. Load the equivalent Final scale dataset first. */
const assert = require('node:assert/strict');
const base = (process.argv[2] || '').replace(/\/$/, '');
if (!/^https?:\/\//.test(base)) throw new Error('Pass the API base URL.');
async function get(path) {
  const response = await fetch(base + path);
  const result = await response.json();
  assert.equal(response.status, 200, path);
  return result;
}
(async () => {
  const projects = await get('/api/projects?q=Scale%20opportunity%20160');
  assert.equal(projects.length, 1);
  assert.equal(projects[0].title, 'Scale opportunity 160');
  assert.equal((await get('/api/projects?q=zzznomatchingwork')).length, 0);
  assert.equal((await get('/api/faculty?q=Faculty%20001')).length, 1);
  const external = await get('/api/opportunities?source_type=external&q=internship');
  assert(external.length);
  assert(external.every(item => item.source_type === 'external' && /internship/i.test(item.title + ' ' + item.description)));
  const page = await get('/api/projects?limit=5');
  const next = await get('/api/projects?limit=5&offset=5');
  assert.equal(page.length, 5);
  assert.equal(next.length, 5);
  assert(!page.some(item => next.some(other => item.fixture_id === other.fixture_id)));
  console.log(JSON.stringify({result:'PASS',checks:['keyword project search','empty result','faculty search','combined source and keyword filter','bounded nonoverlapping pages'],first_page_count:page.length,first_page_bytes:Buffer.byteLength(JSON.stringify(page))}));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
