/*
 * Run against a disposable local API with the schema and R1–R3 fixtures seeded:
 *   node backend/verify-final-match.js http://127.0.0.1:3100
 * This changes M-404 and creates a two-student proposal on O-303. Reseed R3
 * in that local database before repeating the test.
 */
const assert = require("node:assert/strict");

const origin = new URL(process.argv[2]);
if (origin.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
  throw new Error("Pass the URL of a disposable local API seeded with the R3 fixture.");
}

async function api(path, { token, body, method = body === undefined ? "GET" : "POST", status = 200 } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(new URL(path, origin), {
    method, headers, body: JSON.stringify(body), redirect: "error",
  });
  assert.equal(response.status, status, `${method} ${path} returned ${response.status}, expected ${status}`);
  return response.json();
}

async function signIn(name) {
  const email = `r3.${name}@algomau.ca`;
  const challenge = await api("/api/auth/request", { body: { email } });
  assert.equal(challenge.test_mode, true);
  const { token } = await api("/api/auth/verify", {
    body: { email, challenge_code: challenge.challenge_code },
  });
  assert.ok(token, `Missing session for fixture account ${name}`);
  return token;
}

async function officialRecovery() {
  const [s02, jordan, otherStudent] = await Promise.all(["s02", "jordan", "s11"].map(signIn));
  const matchPath = "/api/matches/M-404";
  const correctPath = `${matchPath}/correct-confirmation`;
  const reason = "I accepted the wrong proposal.";
  const original = await api(matchPath, { token: s02 });
  assert.equal(original.fixture_id, "M-404");
  assert.equal(original.state, "confirmed", "Reseed R3 on the disposable database before running.");
  assert.deepEqual(original.students.map(s => s.fixture_id), ["S02"]);
  assert.equal(original.students[0].response_state, "confirmed");

  const outcomesPath = "/api/outcomes/mine";
  const outcomes = await api(outcomesPath, { token: s02 });
  assert.deepEqual(outcomes.map(o => o.fixture_id).sort(), ["R-501", "R-503"]);
  await api(correctPath, { body: { reason }, status: 401 });
  for (const token of [jordan, otherStudent]) {
    await api(correctPath, { token, body: { reason }, status: 403 });
  }
  const corrected = await api(correctPath, { token: s02, body: { reason } });
  assert.equal(corrected.id, original.id);
  assert.equal(corrected.run_id, original.run_id);
  assert.equal(corrected.fixture_id, original.fixture_id);
  assert.equal(corrected.state, "proposed");
  assert.equal(corrected.students[0].is_self, true);
  assert.equal(corrected.students[0].response_state, "pending");
  assert.equal(corrected.students[0].responded_at, null);
  assert.equal(corrected.correction_history.length, original.correction_history.length + 1);
  const event = corrected.correction_history.find(e => e.reason === reason);
  assert.equal(event.actor_name, original.students[0].display_name);
  assert.equal(event.actor_fixture_id, "S02");
  assert.equal(event.from_state, "confirmed");
  assert.equal(event.to_state, "proposed");
  assert.ok(Number.isFinite(Date.parse(event.corrected_at)));
  await api(correctPath, { token: s02, body: { reason }, status: 409 });
  const facultyView = await api(matchPath, { token: jordan });
  assert.equal(facultyView.students[0].is_self, false);
  assert.deepEqual(facultyView.correction_history, corrected.correction_history);
  const invitations = await api("/api/student/matches", { token: s02 });
  assert.deepEqual(invitations.find(m => m.id === original.id).correction_history, corrected.correction_history);
  await api(matchPath, { token: otherStudent, status: 403 });
  const lifecycle = await api("/api/opportunities/O-306/lifecycle");
  assert.equal(lifecycle.lifecycle_state, "completed");
  assert.deepEqual(await api(outcomesPath, { token: s02 }), outcomes);
  console.log("PASS RC-03: M-404 reopened, S02 reset, one attributed correction, O-306 and its outcomes retained.");
}

async function twoStudentRecovery() {
  const [s01, s05, priya] = await Promise.all(["s01", "s05", "priya"].map(signIn));
  const match = await api("/api/opportunities/O-303/matches", {
    token: priya, body: { student_ids: ["S01", "S05"] }, status: 201,
  });
  const matchPath = `/api/matches/${match.id}`;
  const confirm = token => api(`${matchPath}/confirm`, { token, body: {} });
  assert.equal((await confirm(s01)).state, "partly-confirmed");
  const confirmed = await confirm(s05);
  assert.equal(confirmed.state, "confirmed");
  const otherVote = confirmed.students.find(s => s.fixture_id === "S05");
  const corrected = await api(`${matchPath}/correct-confirmation`, { token: s01, body: {} });
  assert.equal(corrected.state, "partly-confirmed");
  const s05After = corrected.students.find(s => s.fixture_id === "S05");
  assert.equal(s05After.response_state, "confirmed");
  assert.equal(s05After.responded_at, otherVote.responded_at);
  assert.equal(corrected.students.find(s => s.fixture_id === "S01").response_state, "pending");
  const lifecyclePath = "/api/opportunities/O-303/lifecycle";
  assert.equal((await api(lifecyclePath)).lifecycle_state, "open");
  const reconfirmed = await confirm(s01);
  assert.equal(reconfirmed.state, "confirmed");
  assert.ok(reconfirmed.students.every(s => s.response_state === "confirmed"));
  assert.deepEqual(reconfirmed.correction_history, corrected.correction_history);
  assert.equal((await api(lifecyclePath)).lifecycle_state, "matched");
  console.log("PASS current match: the second student's vote survived, discovery reopened, and a fresh confirmation restored the match.");
}

module.exports = { api, signIn, officialRecovery, twoStudentRecovery };

if (require.main === module) {
  (async () => {
    await officialRecovery();
    await twoStudentRecovery();
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
