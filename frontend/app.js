const API = window.API_BASE_URL || "http://localhost:3000";
const tokenKey = "opportunity-registry-token";
const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#039;");
const token = () => sessionStorage.getItem(tokenKey);
const headers = () => token() ? { Authorization: `Bearer ${token()}` } : {};
const checkedAreas = (form) => [...form.querySelectorAll('input[name="areas"]:checked')].map((input) => input.value);

let activeProfile = null;
let authBusy = false;
let requestedEmail = "";

function isStudentAccount(profile) {
  return Boolean(profile && !profile.user?.is_admin && !profile.faculty?.verified_faculty);
}

function updateStudentAccess() {
  const signedIn = Boolean(activeProfile);
  const student = isStudentAccount(activeProfile);
  const link = $("#student-access-link");
  link.textContent = student ? "My student profile" : "Student sign in";
  link.href = student ? "#student-workspace-heading" : "#auth-heading";
  $("#auth-heading").textContent = signedIn ? "Your account and workspace" : "Student sign in and profile";
  $("#auth-step").textContent = signedIn
    ? (student && !activeProfile.student ? "Step 3 · Create your student profile" : "Signed in · Your workspace is ready")
    : (requestedEmail ? "Step 2 · Verify your code" : "Step 1 · Get a sign-in code");
  $("#auth-code-panel").hidden = signedIn || !requestedEmail;
  $("#auth-code-note").hidden = signedIn;
  $("#auth-fields").hidden = signedIn;
  $("#auth-request").hidden = signedIn;
  $("#auth-verify").hidden = signedIn;
  $("#auth-guidance").textContent = signedIn
    ? `Signed in as ${activeProfile.user.email}. Your available tools are shown below.`
    : "Use your Algoma email to get a demo code. Verify it to create a student profile or open the workspace assigned to your account.";
  updateAuthControls();
}

$("#student-access-link").addEventListener("click", event => {
  event.preventDefault();
  const heading = $(isStudentAccount(activeProfile) ? "#student-workspace-heading" : "#auth-heading");
  heading.scrollIntoView({ behavior: "smooth", block: "start" });
  heading.focus({ preventScroll: true });
});

function show(element, value, error = false) {
  if (!element) return;
  element.textContent = value;
  element.className = error ? "error" : "success";
}

function titleCase(value) {
  return String(value || "unknown").replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statePill(value) {
  const state = String(value || "unknown");
  return `<span class="state state-${escapeHtml(state)}">${escapeHtml(({"open":"Available", "proposed":"Awaiting responses", "partly-confirmed":"Some students confirmed", "matched":"Match agreed", "awaiting-supervisor":"Awaiting a supervisor", "not-seen":"Update unavailable", "malformed":"Incomplete record", "not-contacted":"Not contacted"})[state] || titleCase(state))}</span>`;
}

function tags(items) {
  return (items || []).map((item) => `<span class="tag">${escapeHtml(item)}</span>`).join("");
}

function inquiryText(value) {
  return ({
    "listed-projects-only": "Accepting inquiries about listed projects",
    none: "Not currently accepting inquiries",
  })[value] || "Open to general research inquiries";
}

function dateText(value) {
  return value ? escapeHtml(String(value).slice(0, 10)) : "Not set";
}

function safeLinks(links) {
  if (!links || typeof links !== "object") return "";
  return Object.entries(links).flatMap(([label, value]) => {
    try {
      const url = new URL(value);
      if (!["https:", "http:"].includes(url.protocol)) return [];
      return [`<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(titleCase(label))}</a>`];
    } catch {
      return [];
    }
  }).join(" · ");
}

function safeExternalLink(value, label) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
  } catch {
    return '';
  }
}

function people(items) {
  return (items || []).map((person) => escapeHtml(person.display_name)).join(", ") || "Not publicly listed";
}

function publicProfileHash(kind, fixtureId) {
  return `#profile/${encodeURIComponent(kind)}/${encodeURIComponent(fixtureId)}`;
}

function publicProfileLink(person, kind) {
  const name = escapeHtml(person?.display_name || "Public profile");
  if (!person?.fixture_id || person.public_profile !== true) return name;
  return `<a href="${escapeHtml(publicProfileHash(kind, person.fixture_id))}">${name}</a>`;
}

function peopleWithProfileLinks(items, kind) {
  return (items || []).map((person) => publicProfileLink(person, kind)).join(", ") || "Not publicly listed";
}

function profileFromHash() {
  const match = /^#profile\/(faculty|student)\/([^/]+)$/.exec(window.location.hash);
  if (!match) return null;
  try {
    return { kind: match[1], fixtureId: decodeURIComponent(match[2]) };
  } catch {
    return null;
  }
}

function profileNameFromOutcomes(outcomes, profile) {
  const peopleForRole = profile.kind === "faculty" ? "faculty" : "students";
  for (const outcome of outcomes) {
    const person = (outcome[peopleForRole] || []).find((item) => item.fixture_id === profile.fixtureId);
    if (person?.display_name) return person.display_name;
  }
  return profile.kind === "faculty" ? "Faculty member" : "Student";
}

async function loadPublicProfile(shouldFocus = false) {
  const profile = profileFromHash();
  const section = $("#public-profile");
  if (!profile) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  $("#public-profile-heading").textContent = "Loading public completed-work profile…";
  $("#public-profile-copy").textContent = "Only faculty-confirmed outcomes that meet every participant's consent setting are shown.";
  $("#public-profile-outcomes").innerHTML = "";
  $("#public-profile-details").innerHTML = "";
  try {
    const path = profile.kind === "faculty"
      ? `/api/faculty/${encodeURIComponent(profile.fixtureId)}/outcomes`
      : `/api/students/${encodeURIComponent(profile.fixtureId)}/outcomes`;
    const profilePath = `/api/${profile.kind === "faculty" ? "faculty" : "students"}/${encodeURIComponent(profile.fixtureId)}`;
    const [outcomes, details] = await Promise.all([request(path),request(profilePath)]);
    const name = details.display_name || profileNameFromOutcomes(outcomes, profile);
    const program = [details.program,details.study_year].filter(Boolean).map(escapeHtml).join(" · ");
    $("#public-profile-details").innerHTML = `${program ? `<p class="meta">${program}</p>` : ""}${details.bio ? `<p>${escapeHtml(details.bio)}</p>` : ""}<div>${tags(details.interests || details.areas || [])}</div>`;
    $("#public-profile-heading").textContent = `${name}'s profile`;
    $("#public-profile-copy").textContent = "Only faculty-confirmed outcomes for which all participants allow public display are listed.";
    $("#public-profile-outcomes").innerHTML = outcomes.length
      ? outcomes.map(showcaseCard).join("")
      : '<p class="empty">No public completed-work outcomes are available for this profile yet.</p>';
  } catch {
    $("#public-profile-heading").textContent = "Public completed-work profile";
    $("#public-profile-copy").textContent = "This profile is private or unavailable.";
    $("#public-profile-outcomes").innerHTML = "";
  }
  if (shouldFocus) {
    section.scrollIntoView({ behavior: "smooth", block: "start" });
    $("#public-profile-heading").focus();
  }
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API}${path}`, {
      signal: AbortSignal.timeout(45000),
      ...options,
      headers: { ...headers(), ...(options.headers || {}) },
    });
  } catch (error) {
    throw new Error(error.name === "TimeoutError"
      ? "The service is taking longer than expected. Please try again in a moment."
      : "Unable to connect. Check your connection and try again.");
  }
  const body = await response.json().catch(() => null);
  if (!body) throw new Error("The service is starting up. Please try again in a moment.");
  if (!response.ok) throw new Error(body.error || "The request could not be completed. Please try again.");
  return body;
}

function jsonOptions(body) {
  return {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function isAway(person) {
  return ["departed", "graduated"].includes(person.account_status || person.faculty_account_status);
}

function availabilityText(person) {
  return isAway(person) ? "No longer available for inquiries" : escapeHtml(inquiryText(person.inquiry_preference));
}

function contactAction(facultyFixtureId, person) {
  if (!facultyFixtureId || isAway(person) || person.inquiry_preference === "none") return "";
  return `<p class="actions"><button type="button" class="secondary" data-contact-faculty="${escapeHtml(facultyFixtureId)}">Show faculty contact</button><span class="meta" data-contact-result aria-live="polite"></span></p>`;
}

function projectCard(project) {
  return `<article class="card"><p class="eyebrow">Faculty project</p><h3>${escapeHtml(project.title)}</h3><p>${escapeHtml(project.description || "No project description provided.")}</p><p class="meta"><strong>Faculty:</strong> ${escapeHtml(project.faculty_name)}</p><p class="meta">${escapeHtml(project.student_level)} · ${escapeHtml(project.term)}</p><div>${tags(project.areas)}</div><p class="preference">${availabilityText(project)}</p>${contactAction(project.faculty_fixture_id, project)}</article>`;
}

function externalOpportunityCard(item) {
  const sourceName = item.external_source_name || item.organisation_name || 'External provider';
  const providerLink = safeExternalLink(item.authoritative_url, `View / apply through ${sourceName}`);
  const lastSuccessful = dateText(item.last_successful_sync_at || item.source_synced_at);
  const changed = Array.isArray(item.changed_fields) && item.changed_fields.length
    ? `<p class="meta"><strong>Provider update:</strong> ${escapeHtml(item.changed_fields.map(field => ({application_deadline:'application deadline',authoritative_url:'provider link',source_status:'provider availability'})[field] || field.replaceAll('_',' ')).join(', '))} changed in the most recent provider update.</p>`
    : '';
  const stale = item.external_status === 'not-seen';
  const withdrawn = item.external_status === 'withdrawn';
  const freshness = withdrawn
    ? `<p class="notice"><strong>Provider withdrew this listing.</strong> Last confirmed source update: ${lastSuccessful}. Its last-known content is retained for context; the provider link is authoritative.</p>`
    : stale
    ? `<p class="notice"><strong>May be stale.</strong> This provider record was not seen in the latest provider update. Last provider update: ${lastSuccessful}. This is its last-known content, not an active provider withdrawal; check the provider link for the current listing.</p>`
    : `<p class="meta"><strong>Last checked:</strong> Last provider update ${lastSuccessful}.</p>`;
  const supportCount = Number(item.external_support_count || 0);
  const support = supportCount
    ? `<p class="meta"><strong>Algoma-local faculty support:</strong> Available (${escapeHtml(String(supportCount))} verified faculty member${supportCount === 1 ? '' : 's'}). This is not provider endorsement, selection, or eligibility.</p>`
    : '<p class="meta"><strong>Algoma-local faculty support:</strong> No faculty support has been recorded yet. This does not affect provider eligibility or applications.</p>';
  return `<article class="card external-card"><p class="eyebrow">External opportunity · ${escapeHtml(sourceName)}</p><h3>${escapeHtml(item.title)}</h3><details class="description-details"><summary>Read provider description</summary><p>${escapeHtml(item.description)}</p></details><p class="meta"><strong>Owned by:</strong> ${escapeHtml(sourceName)}. Algoma provides this discovery copy; the provider controls eligibility, decisions, and the application process.</p><p class="meta"><strong>Provider closes:</strong> ${dateText(item.application_deadline)}</p>${freshness}${changed}${support}<div>${tags(item.areas)}</div>${providerLink ? `<p class="actions">${providerLink}</p>` : '<p class="error">The provider link is unavailable. Please check the source directly.</p>'}</article>`;
}

function opportunityCard(item) {
  if (item.source_type === 'external') return externalOpportunityCard(item);
  const sourceIsFaculty = item.source_type === "faculty";
  const sourceLabel = sourceIsFaculty ? "Faculty opportunity" : "Industry opportunity";
  const sourceDetail = sourceIsFaculty
    ? "Faculty source"
    : `<strong>Organisation:</strong> ${escapeHtml(item.organisation_name)}`;
  const supervisors = (item.supervisors || [])
    .filter((person) => person.public_profile || token())
    .map((person) => publicProfileLink(person, "faculty"))
    .join(", ") || "Faculty supervisor available";
  const schedule = [item.target_term && `Target term: ${escapeHtml(item.target_term)}`, item.application_deadline && `Apply by ${dateText(item.application_deadline)}`].filter(Boolean).join(" · ");
  return `<article class="card ${sourceIsFaculty ? "faculty-card" : "industry-card"}"><p class="eyebrow">${sourceLabel}</p><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.description)}</p><p class="meta">${sourceDetail}</p><p class="meta"><strong>Capacity:</strong> ${escapeHtml(String(item.capacity || "").replaceAll("-", " "))}</p><p class="meta"><strong>Faculty support:</strong> ${supervisors}</p>${schedule ? `<p class="meta"><strong>${schedule}</strong></p>` : ""}<p class="meta">${statePill("open")} Currently available for a new match</p><div>${tags(item.areas)}</div></article>`;
}

function externalFacultyCard(item) {
  const sourceName = item.external_source_name || item.organisation_name || 'External provider';
  const sourceLink = safeExternalLink(item.authoritative_url, `Open provider record at ${sourceName}`);
  const changed = Array.isArray(item.changed_fields) && item.changed_fields.length
    ? `<p class="meta"><strong>Most recent provider update:</strong> ${escapeHtml(item.changed_fields.map(field => ({application_deadline:'application deadline',authoritative_url:'provider link',source_status:'provider availability'})[field] || field.replaceAll('_',' ')).join(', '))}.</p>`
    : '';
  const stale = item.external_status === 'withdrawn'
    ? `<p class="notice"><strong>Provider withdrew this listing.</strong> Last confirmed source update: ${dateText(item.last_successful_sync_at || item.source_synced_at)}. Its last-known content is retained for context.</p>`
    : item.external_status === 'not-seen'
    ? `<p class="notice"><strong>May be stale.</strong> Not seen in the latest provider update (${dateText(item.last_successful_sync_at || item.source_synced_at)}); last-known data is retained.</p>`
    : `<p class="meta"><strong>Last provider update:</strong> ${dateText(item.last_successful_sync_at || item.source_synced_at)}</p>`;
  return `<article class="card external-card"><p class="eyebrow">External opportunity · ${escapeHtml(sourceName)}</p><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.description)}</p>${stale}${changed}<p class="meta">Marking support is an Algoma-local statement that you are willing to support students pursuing the opportunity. Discussion still happens by email; it is not an application, provider endorsement, selection, or eligibility decision.</p><div>${tags(item.areas)}</div><div class="actions"><button type="button" data-external-interest="${escapeHtml(item.id)}" data-external-interest-value="true">I can support students pursuing this</button><button type="button" class="secondary" data-external-interest="${escapeHtml(item.id)}" data-external-interest-value="false">Remove my support</button></div>${sourceLink ? `<p class="actions">${sourceLink}</p>` : ''}</article>`;
}

function syncHealthCard(source, events = []) {
  const latest = source.last_run_status
    ? `<p class="meta"><strong>Latest run:</strong> ${escapeHtml(source.last_run_status)} · ${dateText(source.last_run_at)}</p>`
    : '<p class="meta">No sync has run yet.</p>';
  const counts = source.last_successful_run_id
    ? `<p class="meta"><strong>Latest successful classifications:</strong> New ${escapeHtml(source.last_successful_new_count)} · unchanged ${escapeHtml(source.last_successful_unchanged_count)} · changed ${escapeHtml(source.last_successful_changed_count)} · not seen ${escapeHtml(source.last_successful_not_seen_count)} · malformed skipped ${escapeHtml(source.last_successful_malformed_count)}</p>`
    : '';
  const failure = source.last_failure_at
    ? `<p class="error"><strong>Last failure:</strong> ${escapeHtml(source.last_failure_reason || 'No reason recorded.')} (${dateText(source.last_failure_at)})</p>`
    : '';
  const classifications = events.length
    ? `<p class="meta"><strong>Latest successful per-record classifications:</strong></p><ul class="list-reset">${events.map((event) => `<li><strong>${escapeHtml(event.external_id || 'Malformed record')}</strong> — ${statePill(event.classification)}${Array.isArray(event.changed_fields) && event.changed_fields.length ? ` (${escapeHtml(event.changed_fields.join(', '))})` : ''}<br><span class="meta">${escapeHtml(event.details || '')}</span></li>`).join('')}</ul>`
    : '';
  return `<article class="card external-card"><p class="eyebrow">Operator sync health</p><h3>${escapeHtml(source.display_name)}</h3><p class="meta"><strong>Last successful source data:</strong> ${dateText(source.last_successful_source_at || source.last_successful_sync_at)}</p>${latest}${counts}${failure}${classifications}</article>`;
}

function showcaseCard(outcome) {
  const links = safeLinks(outcome.links);
  return `<article class="card showcase-card"><p class="eyebrow">Completed work</p><h3>${escapeHtml(outcome.opportunity_title)}</h3><p>${escapeHtml(outcome.summary)}</p><p class="meta"><strong>Completed:</strong> ${dateText(outcome.completed_on)}</p><p class="meta"><strong>Faculty:</strong> ${peopleWithProfileLinks(outcome.faculty, "faculty")}</p><p class="meta"><strong>Students:</strong> ${peopleWithProfileLinks(outcome.students, "student")}</p>${links ? `<p class="meta"><strong>Links:</strong> ${links}</p>` : ""}</article>`;
}

const pageSize = 10;
const pageOffsets = new Map();
const pageRequests = new Map();

async function pagedList(id, path, filters, renderItems, emptyText, bind) {
  const root = $("#" + id);
  const pager = $("#" + id + "-pages");
  const offset = pageOffsets.get(id) || 0;
  const parameters = new URLSearchParams({ ...filters, offset, limit: pageSize + 1 });
  const current = Symbol();
  const session = token();
  pageRequests.set(id, current);
  const isCurrent = () => pageRequests.get(id) === current && token() === session;
  root.setAttribute("aria-busy", "true");
  try {
    const rows = await request(path + "?" + parameters);
    if (!isCurrent()) return;
    if (!rows.length && offset) {
      pageOffsets.set(id, offset - pageSize);
      return pagedList(id, path, filters, renderItems, emptyText, bind);
    }
    const visible = rows.slice(0, pageSize);
    const content = visible.length ? await renderItems(visible) : `<p class="empty">${escapeHtml(emptyText)}</p>`;
    if (!isCurrent()) return;
    root.innerHTML = content;
    pager.hidden = offset === 0 && rows.length <= pageSize;
    pager.innerHTML = `<button type="button" class="secondary" data-step="-1" ${offset === 0 ? "disabled" : ""}>Previous</button>
      <span aria-live="polite">Page ${offset / pageSize + 1}</span>
      <button type="button" class="secondary" data-step="1" ${rows.length <= pageSize ? "disabled" : ""}>Next</button>`;
    pager.querySelectorAll("button").forEach((button) => {
      button.addEventListener("click", async () => {
        pageOffsets.set(id, offset + Number(button.dataset.step) * pageSize);
        await pagedList(id, path, filters, renderItems, emptyText, bind);
        root.tabIndex = -1;
        root.focus();
      });
    });
    if (bind) bind(root);
  } catch (error) {
    if (!isCurrent()) return;
    root.innerHTML = `<p class="error">${escapeHtml(error.message)}</p><button type="button" class="secondary">Try again</button>`;
    pager.hidden = true;
    root.querySelector("button").addEventListener("click", () => pagedList(id, path, filters, renderItems, emptyText, bind));
  } finally {
    if (isCurrent()) root.removeAttribute("aria-busy");
  }
}

async function loadShowcase() {
  await pagedList("showcase", "/api/showcase", {}, rows => rows.map(showcaseCard).join(""), "No completed work is publicly displayable yet.");
}

function facultyCard(person) {
  const links = (person.external_links || []).map(url => safeExternalLink(url, url)).filter(Boolean);
  return `<article class="card faculty-card"><h3>${publicProfileLink(person, "faculty")}</h3>
    <p>${escapeHtml(person.bio || "Faculty research information available.")}</p><div>${tags(person.areas)}</div>
    <p class="preference">${availabilityText(person)}</p>
    ${links.length ? `<p class="meta">Research links: ${links.join(" · ")}</p>` : ""}
    ${contactAction(person.fixture_id, person)}</article>`;
}

let keywordFromLink = "";
let discoveryRequestNumber = 0;

async function loadDiscovery() {
  const requestNumber = ++discoveryRequestNumber;
  const area = $("#area").value;
  const source = $("#source-type").value;
  const browse = $("input[name='browse']:checked").value;
  const filters = { ...(area ? {area} : {}), ...(keywordFromLink ? {q:keywordFromLink} : {}) };
  const visible = id => browse === "all" || browse === id;
  for (const id of ["projects", "faculty", "opportunities"]) $("#" + id + "-section").hidden = !visible(id);
  $("#opportunity-type-filter").hidden = !visible("opportunities");
  $("#status").textContent = "Updating results…";
  await Promise.all([
    visible("projects") && pagedList("projects", "/api/projects", filters, rows => rows.map(projectCard).join(""), "No faculty projects match these choices.", bindContactActions),
    visible("faculty") && pagedList("faculty", "/api/faculty", filters, rows => rows.map(facultyCard).join(""), "No faculty match these choices.", bindContactActions),
    visible("opportunities") && pagedList("opportunities", "/api/opportunities", {...filters,...(source ? {source_type:source} : {})}, rows => rows.map(opportunityCard).join(""), "No available opportunities match these choices."),
    loadShowcase(),
  ]);
  if (requestNumber !== discoveryRequestNumber) return;
  const label = {all:"All results",projects:"Faculty projects",faculty:"Faculty directory",opportunities:"Opportunities"}[browse];
  $("#status").textContent = keywordFromLink
    ? `Results for “${keywordFromLink}”. Clear filters to browse everything.`
    : `${label}${area ? " in " + area : " across all research areas"}.`;
}

function bindContactActions(root) {
  root.querySelectorAll("[data-contact-faculty]").forEach((button) => {
    button.addEventListener("click", async () => {
      const result = button.parentElement?.querySelector("[data-contact-result]");
      try {
        const contact = await request(`/api/faculty/${encodeURIComponent(button.dataset.contactFaculty)}/contact`);
        const email = String(contact.email || "").trim();
        if (!email) throw new Error("Faculty contact details are unavailable.");
        const address = encodeURIComponent(email);
        result.innerHTML = ` <a href="mailto:${address}">Email ${escapeHtml(contact.display_name || email)}</a>`;
      } catch (error) {
        show(result, error.message, true);
      }
    });
  });
}

async function refreshAfterMutation() {
  await Promise.allSettled([loadDiscovery(), loadAuthenticatedWorkspace(), loadPublicProfile()]);
}

function opportunityIdentifier(item) {
  return item.submission_id || item.fixture_id || item.id;
}

async function lifecycleFor(item) {
  try {
    return await request(`/api/opportunities/${encodeURIComponent(opportunityIdentifier(item))}/lifecycle`);
  } catch {
    return {
      lifecycle_state: "unknown",
      reason: "Lifecycle details are unavailable.",
      target_term: "",
      deadline: "",
    };
  }
}

function studentList(match) {
  return `<ul class="list-reset">${(match.students || []).map((student) => `<li><strong>${escapeHtml(student.display_name)}${student.is_self ? " (you)" : ""}</strong> — ${statePill(student.response_state || "pending")}</li>`).join("")}</ul>`;
}

function correctionTime(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "time unavailable";
  const label = date.toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  return `<time datetime="${date.toISOString()}">${escapeHtml(label)}</time>`;
}

function correctionHistory(match) {
  if (!match.correction_history?.length) return "";
  const entries = match.correction_history.map((entry) => {
    const actor = entry.actor_name || entry.actor_fixture_id || "A student";
    return `<li><strong>${escapeHtml(actor)}</strong> corrected their confirmation on ${correctionTime(entry.corrected_at)}.
      <br>Student response changed from Confirmed to Pending.
      <br>Match changed from ${escapeHtml(titleCase(entry.from_state))} to ${escapeHtml(titleCase(entry.to_state))}.
      ${entry.previous_confirmed_at ? `<br>Originally confirmed on ${correctionTime(entry.previous_confirmed_at)}.` : ""}
      ${entry.reason ? `<br>Reason: ${escapeHtml(entry.reason)}` : ""}</li>`;
  });
  return `<section><h4>Correction history</h4><ul class="list-reset">${entries.join("")}</ul></section>`;
}

function correctionForm(matchId) {
  return `<details class="match-correction"><summary>Correct my confirmation</summary>
    <form data-correct-match="${escapeHtml(matchId)}">
      <p>This returns your response to Pending. The match will show Proposed if nobody else has confirmed, or Partly Confirmed if another student has confirmed.</p>
      <label>Reason (optional)<textarea name="reason" maxlength="500" rows="2"></textarea></label>
      <p class="meta">People who can view this match can read the reason in its correction history.</p>
      <button type="submit" class="secondary">Change my response to Pending</button>
      <p data-correction-result aria-live="polite"></p>
    </form></details>`;
}

function studentMatchCard(match) {
  const myResponse = (match.students || []).find((item) => item.is_self);
  const currentRun = match.is_current_run !== false;
  const acceptingResponses = currentRun && ["open", "matched"].includes(match.lifecycle_state);
  const canRespond = acceptingResponses && myResponse?.response_state === "pending" && ["proposed", "partly-confirmed"].includes(match.state);
  const canCorrect = myResponse?.response_state === "confirmed" && ["confirmed", "partly-confirmed"].includes(match.state);
  const id = match.fixture_id || match.id;
  const runNote = !currentRun ? "This invitation belongs to a previous opportunity run."
    : !acceptingResponses && myResponse?.response_state === "pending"
      ? `This opportunity is ${escapeHtml(titleCase(match.lifecycle_state))}. New invitation responses are closed.` : "";
  return `<article class="card match-card"><p class="eyebrow">Match invitation</p><h3>${escapeHtml(match.opportunity_title)}</h3>
    <p class="meta"><strong>Match reference:</strong> ${escapeHtml(id)}</p><p>${statePill(match.state)}</p>
    <p class="meta"><strong>Faculty:</strong> ${escapeHtml(match.faculty_name)}</p>
    <p class="meta"><strong>Responses so far:</strong></p>${studentList(match)}
    ${runNote ? `<p class="meta">${runNote}</p>` : ""}
    ${canRespond ? `<div class="actions"><button type="button" data-student-match-action="confirm" data-match-id="${escapeHtml(id)}">Confirm my interest</button><button type="button" class="secondary" data-student-match-action="decline" data-match-id="${escapeHtml(id)}">Decline</button></div>` : ""}
    ${canCorrect ? correctionForm(id) : ""}${correctionHistory(match)}</article>`;
}

function outcomeCard(outcome, role) {
  const id = outcome.fixture_id || outcome.id;
  const confirmed = Boolean(outcome.faculty_confirmed_by);
  const links = safeLinks(outcome.links);
  const consent = outcome.my_public_consent;
  const consentButtons = [true, false].filter(value => value !== consent).map(value =>
    `<button type="button" class="secondary" data-${role}-consent="${escapeHtml(id)}" data-consent="${value}">${value ? "Allow public display" : "Withdraw my public consent"}</button>`
  ).join("");
  const consentStatus = typeof consent === "boolean" ? `<p>Your public-display consent: ${consent ? "allowed" : "withheld"}.</p>` : "";
  const controls = `${consentStatus}<div class="actions">${consentButtons}${role === "student"
    ? `<button type="button" class="secondary" data-student-profile-hide="${escapeHtml(id)}">Hide from my profile</button><button type="button" class="secondary" data-student-profile-show="${escapeHtml(id)}">Show on my profile</button>`
    : confirmed || isAway(activeProfile?.faculty || {}) ? "" : `<button type="button" class="warn" data-faculty-confirm="${escapeHtml(id)}">Confirm outcome</button>`}</div>`;
  return `<article class="card"><p class="eyebrow">Outcome · ${escapeHtml(id)}</p><h3>${escapeHtml(outcome.opportunity_title)}</h3><p>${escapeHtml(outcome.summary)}</p><p class="meta"><strong>Completed:</strong> ${dateText(outcome.completed_on)} · ${confirmed ? statePill("confirmed") : statePill("awaiting-faculty-confirmation")}</p>${links ? `<p class="meta"><strong>Links:</strong> ${links}</p>` : ""}${controls}</article>`;
}

function facultyMatchCard(match) {
  const id = match.fixture_id || match.id;
  const canWithdraw = !isAway(activeProfile?.faculty || {}) && ["proposed", "partly-confirmed"].includes(match.state);
  const partnerAgreement = !isAway(activeProfile?.faculty || {}) && match.source_type === "industry"
    ? `<button type="button" class="secondary" data-partner-agreement="${escapeHtml(id)}">Record partner agreement in principle</button>`
    : "";
  return `<article class="card match-card"><p class="eyebrow">Match record</p><h4>${escapeHtml(match.opportunity_title)}</h4><p class="meta"><strong>Match reference:</strong> ${escapeHtml(id)}</p><p>${statePill(match.state)}</p><p class="meta"><strong>Students:</strong></p>${studentList(match)}${correctionHistory(match)}<div class="actions">${canWithdraw ? `<button type="button" class="secondary" data-withdraw-match="${escapeHtml(id)}">Withdraw proposal</button>` : ""}${partnerAgreement}</div></article>`;
}

function facultyOpportunityCard(item, lifecycle) {
  const identifier = opportunityIdentifier(item);
  const lifecycleState = lifecycle.lifecycle_state || "unknown";
  const isIndustry = item.source_type === "industry";
  const sourceLabel = isIndustry ? "Industry opportunity" : "Faculty opportunity";
  const sourceDetails = isIndustry
    ? `<p class="meta"><strong>Partner:</strong> ${escapeHtml(item.organisation_name)} · ${escapeHtml(item.contact_name)} · ${escapeHtml(item.contact_email)}</p>`
    : '<p class="meta"><strong>Source:</strong> Faculty opportunity</p>';
  const engagementDetails = isIndustry
    ? `<p class="meta"><strong>Engagement:</strong> ${escapeHtml(String(item.engagement_state || "").replaceAll("-", " "))}${item.engagement_faculty_name ? ` — ${escapeHtml(item.engagement_faculty_name)}` : ""}</p>`
    : "";
  const engagementControl = isIndustry
    ? `<select data-engagement="${escapeHtml(item.id)}" aria-label="Partner engagement for ${escapeHtml(item.title)}"><option value="not-contacted">Not contacted</option><option value="discussion-underway">Discussion underway</option><option value="partner-confirmed">Partner confirmed</option><option value="no-longer-pursuing">No longer pursuing</option></select>`
    : "";
  const partnerAgreementChoice = isIndustry
    ? '<label><input name="partner_agreed_in_principle" type="checkbox"> I record that the industry partner has agreed in principle</label>'
    : "";
  const canPropose = lifecycleState === "open";
  const canSchedule = lifecycleState === "open";
  const canRenew = ["expired", "completed"].includes(lifecycleState);
  const lifecycleChoices = ["expired", "withdrawn", "completed", "archived"].includes(lifecycleState)
    ? '<option value="open">Open / restore</option><option value="archived">Archived</option>'
    : lifecycleState === "matched"
      ? '<option value="completed">Completed</option><option value="archived">Archived</option>'
      : '<option value="withdrawn">Withdrawn</option><option value="completed">Completed</option><option value="archived">Archived</option>';
  return `<article class="card"><p class="eyebrow">${sourceLabel} · ${item.status === "supervised" ? "Student-visible" : "Awaiting faculty supervisor"}</p><h3>${escapeHtml(item.title)}</h3><p class="meta">Reference: ${escapeHtml(identifier)}</p><p>${escapeHtml(item.description)}</p>${sourceDetails}<p class="meta"><strong>Capacity:</strong> ${escapeHtml(String(item.capacity || "").replaceAll("-", " "))} · <strong>Faculty interest:</strong> ${escapeHtml(item.willingness_count)}</p>${engagementDetails}<div>${tags(item.areas)}</div><section class="notice"><p><strong>Opportunity status:</strong> ${statePill(lifecycleState)} ${lifecycle.target_term ? `· ${escapeHtml(lifecycle.target_term)}` : ""} ${lifecycle.deadline ? `· deadline ${dateText(lifecycle.deadline)}` : ""}</p><p class="meta">${escapeHtml(lifecycle.reason || "No reason has been recorded.")}</p></section><div class="actions"><button type="button" data-willing="${escapeHtml(item.id)}">I can supervise</button><button type="button" data-withdraw="${escapeHtml(item.id)}" class="secondary">Stop supervising</button>${engagementControl}</div>${canSchedule ? `<form class="fields" data-schedule-form="${escapeHtml(identifier)}"><div><label>Target term<input name="target_term" value="${escapeHtml(lifecycle.target_term || "")}" placeholder="2027W" required></label></div><div><label>Application deadline<input name="deadline" type="date" value="${escapeHtml(String(lifecycle.deadline || "").slice(0, 10))}" required></label></div><div class="wide"><p class="meta">After you add yourself as a supervisor, set the current term and application deadline before proposing a match.</p><button type="submit">Save term and deadline</button></div></form>` : ""}<form class="stack" data-lifecycle-form="${escapeHtml(identifier)}"><label>Change opportunity status<select name="lifecycle_state">${lifecycleChoices}</select></label><label>Reason (optional)<input name="reason"></label><button type="submit" class="secondary">Save status change</button></form>${canRenew ? `<form class="fields" data-renew-form="${escapeHtml(identifier)}"><div><label>Renewal term<input name="target_term" placeholder="2027W" required></label></div><div><label>New deadline<input name="deadline" type="date" required></label></div><div class="wide"><button type="submit">Renew for a later term</button></div></form>` : ""}${canPropose ? `<form class="stack" data-propose-match="${escapeHtml(identifier)}"><label>Invite students (student references or Algoma emails, comma-separated)<input name="students" required></label>${partnerAgreementChoice}<button type="submit">Propose match</button></form>` : ""}${historyButton(identifier)}</article>`;
}

function clearAuthenticatedWorkspace() {
  requestedEmail = "";
  $("#auth-code").value = "";
  $("#auth-code-value").textContent = "";
  sessionStorage.removeItem(tokenKey);
  // Clear a token from the pre-R3 storage location as well, so signing out is
  // reliable on a shared computer after an older deployment was used.
  localStorage.removeItem(tokenKey);
  activeProfile = null;
  for (const id of ["faculty-opportunities", "awaiting-opportunities", "external-faculty-opportunities", "staff-queue"]) pageOffsets.delete(id);
  $("#student-workspace").hidden = true;
  $("#faculty-workspace").hidden = true;
  $("#operator-workspace").hidden = true;
  $("#auth-sign-out").hidden = true;
  updateStudentAccess();
}

async function loadAuthenticatedWorkspace() {
  if (!token()) {
    clearAuthenticatedWorkspace();
    return;
  }
  try {
    activeProfile = await request("/api/me");
    $("#auth-sign-out").hidden = false;
    if (activeProfile.user?.is_admin) {
      await operatorWorkspace();
    } else {
      $("#operator-workspace").hidden = true;
    }
    if (activeProfile.faculty?.verified_faculty) {
      $("#student-workspace").hidden = true;
      await facultyWorkspace(activeProfile);
    } else if (activeProfile.user?.is_admin) {
      $("#student-workspace").hidden = true;
      $("#faculty-workspace").hidden = true;
    } else {
      $("#faculty-workspace").hidden = true;
      await studentWorkspace(activeProfile);
    }
    updateStudentAccess();
  } catch (error) {
    clearAuthenticatedWorkspace();
    show($("#auth-result"), error.message, true);
  }
}

async function studentWorkspace(profile) {
  const student = profile.student;
  $("#student-workspace").hidden = false;
  $("#student-name").textContent = student?.display_name || profile.user.email;
  $("#student-display-name").value = student?.display_name || profile.user.email.split("@")[0];
  $("#student-fixture-id").value = student?.fixture_id || "";
  $("#student-program").value = student?.program || "";
  $("#student-study-year").value = student?.study_year || "";
  $("#student-bio").value = student?.bio || "";
  $("#student-profile-form").querySelectorAll("input[name='interests']").forEach(input => {input.checked = (student?.interests || []).includes(input.value);});
  $("#student-public-profile").checked = Boolean(student?.public_profile);
  $("#student-profile-submit").textContent = student ? "Save profile" : "Create student profile";
  $("#student-profile-guidance").textContent = student
    ? "Update your details and research interests. You choose whether your profile is public. Match invitations and outcomes are shown below."
    : "Welcome. Add your display name to create your student profile. Your profile starts private; public display is your choice.";
  $("#student-public-profile-link").innerHTML = student?.fixture_id && student?.public_profile
    ? `View your public student profile: ${publicProfileLink(student, "student")}.`
    : "Your student profile is private. You can make it public with the option above.";

  if (!student) {
    $("#student-matches").innerHTML = '<p class="empty">Save a student profile to view invitations and outcomes.</p>';
    $("#student-outcomes").innerHTML = "";
    fillOutcomeChoices([]);
    return;
  }

  fillOutcomeChoices([]);
  await Promise.all([
    pagedList("student-matches", "/api/student/matches", {}, rows => {
      fillOutcomeChoices(rows);
      return rows.map(studentMatchCard).join("");
    }, "No match invitations yet.", bindStudentDynamicControls),
    pagedList("student-outcomes", "/api/outcomes/mine", {}, rows => rows.map(row => outcomeCard(row, "student")).join(""),
      "No outcomes recorded for you yet.", bindStudentOutcomeControls),
  ]);
}

function fillOutcomeChoices(matches) {
  const select = $("#outcome-opportunity");
  const confirmed = (matches || []).filter((match) => match.state === "confirmed" && match.is_current_run !== false);
  const choices = [...new Map(confirmed.map((match) => [match.opportunity_fixture_id || match.opportunity_id, match])).values()];
  select.innerHTML = choices.length
    ? choices.map((match) => `<option value="${escapeHtml(match.opportunity_fixture_id || match.opportunity_id)}">${escapeHtml(match.opportunity_title)}</option>`).join("")
    : '<option value="">No confirmed match available</option>';
  const submit = $("#student-outcome-form button[type='submit']");
  submit.disabled = choices.length === 0;
}

function bindStudentDynamicControls() {
  $("#student-matches").querySelectorAll("[data-correct-match]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = form.querySelector("button[type='submit']");
      if (submit.disabled) return;
      submit.disabled = true;
      const result = form.querySelector("[data-correction-result]");
      const id = form.dataset.correctMatch;
      show(result, "Saving your correction…");
      try {
        const reason = new FormData(form).get("reason").trim();
        const match = await request(`/api/matches/${encodeURIComponent(id)}/correct-confirmation`, {
          method: "POST", ...jsonOptions({ reason }),
        });
        show($("#student-match-result"), `Your response for ${id} is now Pending. Match status is ${titleCase(match.state)}.`);
        await refreshAfterMutation();
      } catch (error) {
        show(result, error.message, true);
      } finally {
        submit.disabled = false;
      }
    });
  });
  $("#student-matches").querySelectorAll("[data-student-match-action]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        const action = button.dataset.studentMatchAction;
        await request(`/api/matches/${encodeURIComponent(button.dataset.matchId)}/${action}`, {
          method: "POST",
          ...jsonOptions({}),
        });
        show($("#student-match-result"), action === "confirm" ? "Your confirmation was recorded." : "You declined this proposal.");
        await refreshAfterMutation();
      } catch (error) {
        show($("#student-match-result"), error.message, true);
      }
    });
  });
}

function bindStudentOutcomeControls() {
  $("#student-outcomes").querySelectorAll("[data-student-consent]").forEach((button) => {
    button.addEventListener("click", () => {
      const allow = button.dataset.consent === "true";
      updateStudentOutcome(button.dataset.studentConsent, { public_consent: allow }, allow ? "Your public consent was recorded." : "Your public consent was withdrawn.");
    });
  });
  $("#student-outcomes").querySelectorAll("[data-student-profile-hide]").forEach((button) => {
    button.addEventListener("click", () => updateStudentProfileVisibility(button.dataset.studentProfileHide, false));
  });
  $("#student-outcomes").querySelectorAll("[data-student-profile-show]").forEach((button) => {
    button.addEventListener("click", () => updateStudentProfileVisibility(button.dataset.studentProfileShow, true));
  });
}

async function updateStudentOutcome(id, body, message) {
  try {
    await request(`/api/outcomes/${encodeURIComponent(id)}/consent`, { method: "PATCH", ...jsonOptions(body) });
    show($("#student-outcome-result"), message);
    await refreshAfterMutation();
  } catch (error) {
    show($("#student-outcome-result"), error.message, true);
  }
}

async function updateStudentProfileVisibility(id, profileVisible) {
  try {
    await request(`/api/outcomes/${encodeURIComponent(id)}/profile-visibility`, {
      method: "PATCH",
      ...jsonOptions({ profile_visible: profileVisible }),
    });
    show($("#student-outcome-result"), profileVisible ? "This outcome can appear on your profile." : "This outcome is hidden from your profile only.");
    await refreshAfterMutation();
  } catch (error) {
    show($("#student-outcome-result"), error.message, true);
  }
}

function awaitingCard(item) {
  return `<article class="card"><h4>${escapeHtml(item.title)}</h4><p class="meta">Reference: ${escapeHtml(opportunityIdentifier(item))}</p>
    <p>${escapeHtml(item.description)}</p><div>${tags(item.areas)}</div>
    <button type="button" data-willing="${escapeHtml(item.id)}">Volunteer to supervise</button></article>`;
}

async function facultyWorkspace(profile) {
  try {
    $("#faculty-workspace").hidden = false;
    $("#faculty-name").textContent = profile.faculty?.display_name || profile.user.email;
    const faculty = profile.faculty;
    const fields = $("#faculty-profile-form").elements;
    fields.display_name.value = faculty.display_name || "";
    fields.bio.value = faculty.bio || "";
    fields.public_profile.checked = Boolean(faculty.public_profile);
    fields.inquiry_preference.value = faculty.inquiry_preference || "general";
    fields.external_links.value = (faculty.external_links || []).join("\n");
    $("#faculty-public-profile-link").innerHTML = faculty.public_profile ? publicProfileLink(faculty, "faculty") : "Your faculty profile is private.";
    const departed = faculty.account_status === "departed";
    for (const id of ["faculty-profile-form","subscription-form","faculty-opportunities","awaiting-opportunities","external-faculty-opportunities"]) {
      $("#" + id).closest("section").hidden = departed;
    }
    if (departed) {
      show($("#faculty-r3-result"), "Your account keeps your past collaborations and outcomes. Contact staff to change your availability.");
      await Promise.all([
        pagedList("faculty-matches", "/api/matches/mine", {}, rows => rows.map(facultyMatchCard).join(""), "No match records yet."),
        pagedList("faculty-outcomes", "/api/outcomes/mine", {}, rows => rows.map(row => outcomeCard(row, "faculty")).join(""), "No outcomes involving you yet.", bindFacultyDynamicControls),
      ]);
      return;
    }
    const [subscriptions, notifications] = await Promise.all([
      request("/api/faculty/me/subscriptions"), request("/api/faculty/me/notifications"),
    ]);
    $("#subscribe-all").checked = subscriptions.subscribe_all;
    $("#subscription-form").querySelectorAll('input[name="areas"]').forEach((input) => {
      input.checked = subscriptions.areas.includes(input.value);
    });
    $("#notifications").innerHTML = notifications.length
      ? notifications.map((item) => `<li>${escapeHtml(item.message)}</li>`).join("")
      : "<li>No matching intake notifications yet.</li>";
    await Promise.all([
      pagedList("faculty-opportunities", "/api/faculty/opportunities", { scope: "mine" }, async rows => {
        const details = await Promise.all(rows.map(lifecycleFor));
        return rows.map((item, i) => facultyOpportunityCard(item, details[i])).join("");
      }, "You do not supervise any opportunities yet.", bindSupervisedControls),
      pagedList("awaiting-opportunities", "/api/faculty/opportunities", { scope: "awaiting" }, rows => rows.map(awaitingCard).join(""),
        "No opportunities are waiting for a supervisor.", root => root.querySelectorAll("[data-willing]").forEach(button =>
          button.addEventListener("click", () => willingness(button.dataset.willing, true)))),
      pagedList("external-faculty-opportunities", "/api/opportunities", { source_type: "external" }, rows => rows.map(externalFacultyCard).join(""),
        "No provider listings available.", bindExternalControls),
      pagedList("faculty-matches", "/api/matches/mine", {}, rows => rows.map(facultyMatchCard).join(""), "No match records yet.", bindFacultyMatchControls),
      pagedList("faculty-outcomes", "/api/outcomes/mine", {}, rows => rows.map(row => outcomeCard(row, "faculty")).join(""),
        "No outcomes involving you yet.", bindFacultyDynamicControls),
    ]);
  } catch (error) {
    show($("#auth-result"), error.message, true);
  }
}

function bindSupervisedControls() {
  $("#faculty-opportunities").querySelectorAll("[data-willing]").forEach((button) => {
    button.addEventListener("click", () => willingness(button.dataset.willing, true));
  });
  $("#faculty-opportunities").querySelectorAll("[data-withdraw]").forEach((button) => {
    button.addEventListener("click", () => willingness(button.dataset.withdraw, false));
  });
  $("#faculty-opportunities").querySelectorAll("[data-engagement]").forEach((select) => {
    select.addEventListener("change", () => engagement(select.dataset.engagement, select.value));
  });
  $("#faculty-opportunities").querySelectorAll("[data-propose-match]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const students = String(data.get("students") || "").split(",").map((value) => value.trim()).filter(Boolean);
      try {
        await request(`/api/opportunities/${encodeURIComponent(form.dataset.proposeMatch)}/matches`, {
          method: "POST",
          ...jsonOptions({
            student_ids: students,
            partner_agreed_in_principle: data.get("partner_agreed_in_principle") === "on",
          }),
        });
        show($("#faculty-r3-result"), "Match proposed. Each invited student must respond before it becomes confirmed.");
        await refreshAfterMutation();
      } catch (error) {
        show($("#faculty-r3-result"), error.message, true);
      }
    });
  });
  $("#faculty-opportunities").querySelectorAll("[data-lifecycle-form]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      try {
        await request(`/api/opportunities/${encodeURIComponent(form.dataset.lifecycleForm)}/lifecycle`, {
          method: "PATCH",
          ...jsonOptions({ lifecycle_state: data.get("lifecycle_state"), reason: data.get("reason") }),
        });
        show($("#faculty-r3-result"), "Lifecycle state updated.");
        await refreshAfterMutation();
      } catch (error) {
        show($("#faculty-r3-result"), error.message, true);
      }
    });
  });
  $("#faculty-opportunities").querySelectorAll("[data-schedule-form]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      try {
        await request(`/api/opportunities/${encodeURIComponent(form.dataset.scheduleForm)}/schedule`, {
          method: "PATCH",
          ...jsonOptions({ target_term: data.get("target_term"), deadline: data.get("deadline") }),
        });
        show($("#faculty-r3-result"), "Term and application deadline saved for the active opportunity.");
        await refreshAfterMutation();
      } catch (error) {
        show($("#faculty-r3-result"), error.message, true);
      }
    });
  });
  $("#faculty-opportunities").querySelectorAll("[data-renew-form]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      try {
        await request(`/api/opportunities/${encodeURIComponent(form.dataset.renewForm)}/renew`, {
          method: "POST",
          ...jsonOptions({ target_term: data.get("target_term"), deadline: data.get("deadline") }),
        });
        show($("#faculty-r3-result"), "Opportunity renewed while preserving its original identity and history.");
        await refreshAfterMutation();
      } catch (error) {
        show($("#faculty-r3-result"), error.message, true);
      }
    });
  });
}

function bindFacultyMatchControls() {
  $("#faculty-matches").querySelectorAll("[data-withdraw-match]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await request(`/api/matches/${encodeURIComponent(button.dataset.withdrawMatch)}/withdraw`, { method: "POST", ...jsonOptions({}) });
        show($("#faculty-r3-result"), "Match proposal withdrawn; its record is retained.");
        await refreshAfterMutation();
      } catch (error) {
        show($("#faculty-r3-result"), error.message, true);
      }
    });
  });
  $("#faculty-matches").querySelectorAll("[data-partner-agreement]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await request(`/api/matches/${encodeURIComponent(button.dataset.partnerAgreement)}/partner-agreement`, {
          method: "PATCH",
          ...jsonOptions({ agreed_in_principle: true }),
        });
        show($("#faculty-r3-result"), "Partner agreement in principle was recorded as your faculty statement.");
        await refreshAfterMutation();
      } catch (error) {
        show($("#faculty-r3-result"), error.message, true);
      }
    });
  });
}

function bindExternalControls() {
  $("#external-faculty-opportunities").querySelectorAll("[data-external-interest]").forEach((button) => {
    button.addEventListener("click", () => externalInterest(
      button.dataset.externalInterest,
      button.dataset.externalInterestValue === "true"
    ));
  });
}

function bindFacultyDynamicControls() {
  $("#faculty-outcomes").querySelectorAll("[data-faculty-confirm]").forEach((button) => {
    button.addEventListener("click", () => confirmFacultyOutcome(button.dataset.facultyConfirm));
  });
  $("#faculty-outcomes").querySelectorAll("[data-faculty-consent]").forEach((button) => {
    button.addEventListener("click", () => facultyOutcomeConsent(button.dataset.facultyConsent, button.dataset.consent === "true"));
  });
}

async function willingness(id, willing) {
  try {
    await request(`/api/opportunities/${encodeURIComponent(id)}/willingness`, { method: "PUT", ...jsonOptions({ willing }) });
    show($("#faculty-r3-result"), willing ? "You are now supervising this opportunity." : "Your supervision ended.");
    pageOffsets.delete("faculty-opportunities");
    await refreshAfterMutation();
  } catch (error) {
    show($("#faculty-r3-result"), error.message, true);
  }
}

async function externalInterest(id, interested) {
  try {
    const result = await request(`/api/external-opportunities/${encodeURIComponent(id)}/interest`, {
      method: "PUT",
      ...jsonOptions({ interested }),
    });
    show($("#faculty-r3-result"), result.message);
    await refreshAfterMutation();
  } catch (error) {
    show($("#faculty-r3-result"), error.message, true);
  }
}

async function engagement(id, engagementState) {
  try {
    await request(`/api/opportunities/${encodeURIComponent(id)}/engagement`, {
      method: "PUT",
      ...jsonOptions({ engagement_state: engagementState }),
    });
    await loadAuthenticatedWorkspace();
  } catch (error) {
    show($("#faculty-r3-result"), error.message, true);
  }
}

async function confirmFacultyOutcome(id) {
  try {
    await request(`/api/outcomes/${encodeURIComponent(id)}/faculty-confirm`, { method: "POST", ...jsonOptions({}) });
    show($("#faculty-r3-result"), "Outcome confirmed. It becomes public only if every consent condition also permits it.");
    await refreshAfterMutation();
  } catch (error) {
    show($("#faculty-r3-result"), error.message, true);
  }
}

async function facultyOutcomeConsent(id, allow) {
  try {
    await request(`/api/outcomes/${encodeURIComponent(id)}/consent`, { method: "PATCH", ...jsonOptions({ public_consent: allow }) });
    show($("#faculty-r3-result"), allow ? "Your public consent was recorded." : "Your public consent was withdrawn.");
    await refreshAfterMutation();
  } catch (error) {
    show($("#faculty-r3-result"), error.message, true);
  }
}

function humanValue(value) {
  const words = { true: "Yes", false: "No", "not-contacted": "Not contacted", "no-longer-pursuing": "No longer pursuing" };
  const text = String(value ?? "");
  if (words[text]) return words[text];
  if (/^\d{3}$/.test(text)) return Number(text) < 400 ? "Saved" : "Could not complete";
  return /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(text) ? text : titleCase(text.replaceAll("_", " "));
}

function eventList(events, empty) {
  if (!events?.length) return `<p class="empty">${escapeHtml(empty)}</p>`;
  return `<ul class="list-reset">${events.map(e => {
    const change = [e.from_state, e.to_state].filter(v => v !== null && v !== undefined).map(v => escapeHtml(humanValue(v))).join(" → ");
    return `<li><strong>${escapeHtml(humanValue(e.action || "Status change"))}</strong>
      ${e.record_id ? ` · ${escapeHtml(e.record_id)}` : ""}
      ${change ? `<br>${change}` : ""}
      <br><span class="meta">${escapeHtml(e.actor_name || "University staff")} · ${correctionTime(e.created_at)}</span></li>`;
  }).join("")}</ul>`;
}

function historyButton(id) {
  if (!id) return "";
  return `<div class="actions"><button type="button" class="secondary" data-history="${escapeHtml(id)}" aria-expanded="false">View opportunity history</button>
    <div data-history-result hidden aria-live="polite"></div></div>`;
}

function staffQueueCard(item) {
  const ref = escapeHtml(opportunityIdentifier(item));
  const supervisors = (item.supervisors || []).map(person => `${escapeHtml(person.display_name)} (${escapeHtml(person.fixture_id)}${isAway(person) ? ", departed" : ""})`);
  return `<article class="card"><h4>${escapeHtml(item.title)}</h4>
    <p class="meta">Reference: ${ref} · ${statePill(item.lifecycle_state)}</p>
    <p>${item.supervision_paused ? "<strong>Supervision paused. Assign an active faculty member.</strong>" : ""} Supervisors: ${supervisors.join(", ") || "Awaiting a supervisor"}.</p>
    <details><summary>Manage this opportunity</summary><form data-reassign="${ref}" class="inline-form"><label>New supervisor’s faculty reference<input name="faculty_fixture_id" required></label>
      <button type="submit">Assign supervisor</button></form>
      <form data-staff-status="${ref}" class="fields"><label>Correct opportunity status<select name="lifecycle_state" required><option value="">Choose a status</option>
        <option value="open">Open</option><option value="withdrawn">Withdrawn</option><option value="completed">Completed</option><option value="archived">Archived</option></select></label>
        <label>Reason<input name="reason" required></label><div><button type="submit">Save status correction</button></div></form>
      ${item.source_type === "faculty" ? "" : `<form data-staff-engagement="${escapeHtml(item.id)}" class="inline-form"><label>Correct partner contact status<select name="engagement_state" required>
        <option value="">Choose a status</option><option value="not-contacted">Not contacted</option><option value="discussion-underway">Discussion underway</option><option value="partner-confirmed">Partner confirmed</option><option value="no-longer-pursuing">No longer pursuing</option></select></label><button type="submit">Save partner status</button></form>`}
    </details>${historyButton(opportunityIdentifier(item))}</article>`;
}

async function loadStaffOperations() {
  const toggle = $("#notification-switch");
  toggle.disabled = true;
  try {
    const { notification, lifecycle_failures, audit } = await request("/api/final/operations");
    const failure = notification.last_failure_at ? correctionTime(notification.last_failure_at) : "None recorded";
    $("#notification-health").innerHTML = `<p>Delivered: ${escapeHtml(notification.delivered_count)} · Failed: ${escapeHtml(notification.failed_count)}</p>
      <p>Most recent failure: ${failure}</p><p>${notification.simulate_failure ? "The delivery outage test is active." : "Notification delivery is enabled."}</p>`;
    toggle.dataset.enable = String(!notification.simulate_failure);
    toggle.textContent = notification.simulate_failure ? "Restore notification delivery" : "Test a delivery outage";
    toggle.disabled = false;
    $("#lifecycle-failures").innerHTML = eventList(lifecycle_failures, "No opportunity status problems reported.");
    $("#staff-audit").innerHTML = eventList(audit, "No recent changes.");
  } catch (error) {
    for (const id of ["notification-health", "lifecycle-failures", "staff-audit"]) show($("#" + id), error.message, true);
  }
}

async function operatorWorkspace() {
  $("#operator-workspace").hidden = false;
  await Promise.all([
    loadStaffOperations(),
    pagedList("staff-queue", "/api/final/staff/queue", {}, rows => rows.map(staffQueueCard).join(""), "No local opportunities to manage."),
  ]);
  try {
    const health = await request("/api/external-sync/health");
    const withEvents = await Promise.all(health.map(async (source) => ({
      source,
      events: (source.last_successful_run_id || source.last_run_id)
        ? await request(`/api/external-sync/runs/${encodeURIComponent(source.last_successful_run_id || source.last_run_id)}/events`)
        : [],
    })));
    $("#operator-workspace").hidden = false;
    $("#operator-sync-health").innerHTML = withEvents.length
      ? withEvents.map(({ source, events }) => syncHealthCard(source, events)).join("")
      : '<p class="empty">No external source has been synchronised yet.</p>';
  } catch (error) {
    $("#operator-workspace").hidden = false;
    show($("#operator-sync-result"), error.message, true);
  }
}

function bindOperatorControls() {
  $("#operator-workspace").querySelectorAll("[data-run-external-sync]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        const result = await request("/api/external-sync", {
          method: "POST",
          ...jsonOptions({ fixture: button.dataset.runExternalSync }),
        });
        const sync = result.sync || {};
        show($("#operator-sync-result"), `Sync complete: ${sync.new_count || 0} new, ${sync.unchanged_count || 0} unchanged, ${sync.changed_count || 0} changed, ${sync.not_seen_count || 0} not seen, and ${sync.malformed_count || 0} malformed records skipped.`);
        await refreshAfterMutation();
      } catch (error) {
        show($("#operator-sync-result"), error.message, true);
        await operatorWorkspace();
      }
    });
  });
  const failed = $("#operator-workspace").querySelector("[data-simulate-external-failure]");
  if (failed) failed.addEventListener("click", async () => {
    try {
      await request("/api/external-sync", {
        method: "POST",
        ...jsonOptions({ simulate_failure: true }),
      });
    } catch (error) {
      show($("#operator-sync-result"), `${error.message} Existing external opportunity data was left unchanged.`, true);
      await operatorWorkspace();
    }
  });
}

bindOperatorControls();

function handleForm(form, result, save) {
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector("button[type='submit']");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const message = await save(new FormData(form));
      show(result, message);
      await refreshAfterMutation();
    } catch (error) {
      show(result, error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

handleForm($("#faculty-profile-form"), $("#faculty-profile-result"), async data => {
  const links = String(data.get("external_links")).split(/\r?\n/).map(url => url.trim()).filter(Boolean);
  await request("/api/faculty/me", { method: "PATCH", ...jsonOptions({
    display_name: data.get("display_name").trim(), bio: data.get("bio").trim(),
    public_profile: data.has("public_profile"), inquiry_preference: data.get("inquiry_preference"), external_links: links,
  }) });
  return "Your faculty profile was saved.";
});

handleForm($("#staff-person-form"), $("#staff-person-result"), async data => {
  const ref = data.get("person").trim();
  const body = { account_status: data.get("account_status") };
  if (data.get("inquiry_preference")) body.inquiry_preference = data.get("inquiry_preference");
  await request("/api/final/staff/people/" + encodeURIComponent(ref), { method: "PATCH", ...jsonOptions(body) });
  return `Account updated for ${ref}.`;
});

handleForm($("#staff-create-form"), $("#staff-create-result"), async data => {
  const body = { fixture_id: data.get("fixture_id").trim(), email: data.get("email").trim(), display_name: data.get("display_name").trim() };
  await request("/api/final/staff/faculty", { method: "POST", ...jsonOptions(body) });
  $("#staff-verify-form").elements.person.value = body.fixture_id;
  return `Faculty profile created for ${body.display_name}. Verify their affiliation below to enable faculty tools.`;
});

handleForm($("#staff-verify-form"), $("#staff-verify-result"), async data => {
  const ref = data.get("person").trim();
  await request(`/api/staff/faculty/${encodeURIComponent(ref)}/verify`, { method: "PATCH", ...jsonOptions({}) });
  return `Faculty affiliation verified for ${ref}.`;
});

$("#notification-switch").addEventListener("click", async event => {
  const button = event.currentTarget;
  const enabled = button.dataset.enable === "true";
  button.disabled = true;
  try {
    await request("/api/final/notification-simulation", { method: "PUT", ...jsonOptions({ enabled }) });
    show($("#notification-result"), enabled ? "Outage test enabled. New submissions will exercise the failure path." : "Notification delivery restored.");
  } catch (error) {
    show($("#notification-result"), error.message, true);
  }
  await loadStaffOperations();
});

document.addEventListener("click", async event => {
  const button = event.target.closest("[data-history]");
  if (!button) return;
  const result = button.parentElement.querySelector("[data-history-result]");
  const open = result.hidden;
  button.setAttribute("aria-expanded", String(open));
  button.textContent = open ? "Hide opportunity history" : "View opportunity history";
  result.hidden = !open;
  if (!open) return;
  result.textContent = "Loading history…";
  try {
    const records = await request("/api/final/history/" + encodeURIComponent(button.dataset.history));
    result.innerHTML = eventList(records, "No changes recorded for this opportunity.");
  } catch (error) { show(result, error.message, true); }
});

$("#staff-queue").addEventListener("submit", async event => {
  const form = event.target;
  event.preventDefault();
  const button = form.querySelector("button[type='submit']");
  if (button.disabled) return;
  const data = new FormData(form);
  let path, method, payload, message;
  if (form.dataset.reassign) {
    path = `/api/final/staff/opportunities/${encodeURIComponent(form.dataset.reassign)}/reassign`;
    method = "PATCH"; payload = { faculty_fixture_id: data.get("faculty_fixture_id").trim() }; message = "Supervisor assigned.";
  } else if (form.dataset.staffStatus) {
    path = `/api/opportunities/${encodeURIComponent(form.dataset.staffStatus)}/lifecycle`;
    method = "PATCH"; payload = { lifecycle_state: data.get("lifecycle_state"), reason: data.get("reason").trim() }; message = "Opportunity status corrected.";
  } else if (form.dataset.staffEngagement) {
    path = `/api/opportunities/${encodeURIComponent(form.dataset.staffEngagement)}/engagement`;
    method = "PUT"; payload = { engagement_state: data.get("engagement_state") }; message = "Partner contact status corrected.";
  } else return;
  button.disabled = true;
  try {
    await request(path, { method, ...jsonOptions(payload) });
    show($("#staff-queue-result"), message);
    await refreshAfterMutation();
  } catch (error) {
    show($("#staff-queue-result"), error.message, true);
  } finally { button.disabled = false; }
});

function applyDiscoveryFilters() {
  ["faculty", "opportunities", "projects"].forEach(id => pageOffsets.delete(id));
  keywordFromLink = "";
  const url = new URL(window.location.href);
  url.searchParams.delete("q");
  const browse = $("input[name='browse']:checked").value;
  if (browse === "all") url.searchParams.delete("browse");
  else url.searchParams.set("browse",browse);
  for (const [key, id] of [["area","area"],["source_type","source-type"]]) {
    const value = $("#" + id).value.trim();
    if (value) url.searchParams.set(key,value);
    else url.searchParams.delete(key);
  }
  window.history.pushState({}, "", url);
  loadDiscovery();
}
function restoreDiscoveryFilters() {
  const params = new URLSearchParams(window.location.search);
  keywordFromLink = (params.get("q") || "").slice(0,120);
  const browse = params.get("browse") || "all";
  $("#discovery-form").querySelectorAll("input[name='browse']").forEach(input => {
    input.checked = input.value === (["all","projects","faculty","opportunities"].includes(browse) ? browse : "all");
  });
  for (const [key,id] of [["area","area"],["source_type","source-type"]]) $("#" + id).value = params.get(key) || "";
}
$("#discovery-form").addEventListener("submit", event => { event.preventDefault(); applyDiscoveryFilters(); });
$("#discovery-form").querySelectorAll("input[name='browse']").forEach(input => input.addEventListener("change",applyDiscoveryFilters));
$("#area").addEventListener("change", applyDiscoveryFilters);
$("#source-type").addEventListener("change", applyDiscoveryFilters);
$("#clear-search").addEventListener("click", () => {
  $("#discovery-form").reset();
  applyDiscoveryFilters();
  $("input[name='browse']:checked").focus();
});
window.addEventListener("popstate", () => {
  restoreDiscoveryFilters();
  ["faculty","opportunities","projects"].forEach(id=>pageOffsets.delete(id));
  loadDiscovery();
});
restoreDiscoveryFilters();

$("#availability-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const identifier = new FormData(event.currentTarget).get("identifier");
  try {
    const lifecycle = await request(`/api/opportunities/${encodeURIComponent(identifier)}/lifecycle`);
    show($("#availability-result"), `${lifecycle.title}: ${titleCase(lifecycle.lifecycle_state)}. ${lifecycle.reason || "No reason recorded."}`);
  } catch (error) {
    show($("#availability-result"), error.message, true);
  }
});

$("#intake-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  data.areas = checkedAreas(form);
  try {
    const saved = await request("/api/intake", { method: "POST", ...jsonOptions(data) });
    form.reset();
    show($("#intake-result"), saved.message || "Your opportunity was saved and is awaiting faculty supervisor support.");
  } catch (error) {
    show($("#intake-result"), error.message, true);
  }
});

function updateAuthControls() {
  const email = $("#auth-email").value.trim().toLowerCase();
  $("#auth-email").disabled = authBusy;
  $("#auth-code").disabled = authBusy;
  $("#auth-request").disabled = authBusy;
  $("#auth-verify").disabled = authBusy || email !== requestedEmail || !/^\d{6}$/.test($("#auth-code").value.trim());
}

$("#auth-request").addEventListener("click", async () => {
  if (authBusy) return;
  const email = $("#auth-email").value.trim().toLowerCase();
  if (!/^[^\s@]+@algomau\.ca$/.test(email)) {
    show($("#auth-result"), "Enter your Algoma email address, for example your.name@algomau.ca.", true);
    $("#auth-email").focus();
    return;
  }
  authBusy = true;
  requestedEmail = "";
  $("#auth-code").value = "";
  $("#auth-code-panel").hidden = true;
  $("#auth-request").textContent = "Getting code…";
  show($("#auth-result"), "Creating your sign-in code. The service may need a moment to wake up.");
  updateAuthControls();
  try {
    const result = await request("/api/auth/request", {method:"POST", ...jsonOptions({email})});
    requestedEmail = email;
    $("#auth-code").value = String(result.challenge_code || "");
    $("#auth-code-value").textContent = String(result.challenge_code || "");
    $("#auth-code-panel").hidden = !result.test_mode;
    $("#auth-step").textContent = "Step 2 · Verify your code";
    show($("#auth-result"), "Your demo code is ready. Verify it to continue. It expires in 10 minutes.");
  } catch (error) {
    show($("#auth-result"), error.message, true);
  } finally {
    authBusy = false;
    $("#auth-request").textContent = requestedEmail ? "Get a new code" : "Get code";
    updateAuthControls();
    if (requestedEmail) $("#auth-code").focus();
  }
});

$("#auth-verify").addEventListener("click", async () => {
  if (authBusy || $("#auth-verify").disabled) return;
  authBusy = true;
  $("#auth-verify").textContent = "Verifying…";
  show($("#auth-result"), "Verifying your code and opening your workspace…");
  updateAuthControls();
  try {
    const result = await request("/api/auth/verify", {method:"POST", ...jsonOptions({email:requestedEmail,challenge_code:$("#auth-code").value.trim()})});
    sessionStorage.setItem(tokenKey,result.token);
    await loadAuthenticatedWorkspace();
    if (!activeProfile) throw new Error("Your session could not be loaded. Please get a new code and try again.");
    show($("#auth-result"), "Signed in successfully.");
    loadDiscovery();
    const heading = $(isStudentAccount(activeProfile) ? "#student-workspace-heading" : activeProfile.user.is_admin ? "#operator-workspace-heading" : "#faculty-workspace-heading");
    heading.tabIndex = -1;
    heading.scrollIntoView({behavior:"smooth",block:"start"});
    heading.focus({preventScroll:true});
  } catch (error) {
    show($("#auth-result"),error.message,true);
  } finally {
    authBusy = false;
    $("#auth-verify").textContent = "Verify and sign in";
    updateAuthControls();
  }
});

$("#auth-email").addEventListener("input", () => {
  if ($("#auth-email").value.trim().toLowerCase() !== requestedEmail) {
    $("#auth-code-panel").hidden = true;
    $("#auth-step").textContent = "Step 1 · Get a sign-in code";
  }
  updateAuthControls();
});
$("#auth-code").addEventListener("input",updateAuthControls);
$("#auth-email").addEventListener("keydown",event=>{if(event.key === "Enter"){event.preventDefault();$("#auth-request").click();}});
$("#auth-code").addEventListener("keydown",event=>{if(event.key === "Enter"){event.preventDefault();$("#auth-verify").click();}});

$("#auth-sign-out").addEventListener("click", async () => {
  clearAuthenticatedWorkspace();
  $("#auth-request").textContent = "Get code";
  show($("#auth-result"), "Signed out successfully.");
  await loadDiscovery();
});

$("#student-profile-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form=event.currentTarget;
  const button=$("#student-profile-submit");
  if (button.disabled) return;
  const data=new FormData(form);
  button.disabled=true;
  show($("#student-profile-result"),"Saving your profile…");
  try {
    await request("/api/student/me", {method:"PUT",...jsonOptions({
      display_name:data.get("display_name"),fixture_id:data.get("fixture_id"),public_profile:data.has("public_profile"),
      program:data.get("program"),study_year:data.get("study_year"),bio:data.get("bio"),interests:data.getAll("interests"),
    })});
    await loadAuthenticatedWorkspace();
    show($("#student-profile-result"),"Your student profile was saved.");
  } catch(error) {
    show($("#student-profile-result"),error.message,true);
  } finally { button.disabled=false; }
});

$("#student-outcome-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const links = {};
  if (String(data.get("repository") || "").trim()) links.repository = data.get("repository");
  if (String(data.get("demo") || "").trim()) links.demo = data.get("demo");
  try {
    await request(`/api/opportunities/${encodeURIComponent(data.get("opportunity"))}/outcomes`, {
      method: "POST",
      ...jsonOptions({
        summary: data.get("summary"),
        completed_on: data.get("completed_on"),
        links,
      }),
    });
    form.reset();
    show($("#student-outcome-result"), "Outcome recorded for participants. It is not public until the faculty and consent conditions are satisfied.");
    await refreshAfterMutation();
  } catch (error) {
    show($("#student-outcome-result"), error.message, true);
  }
});

$("#subscription-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await request("/api/faculty/me/subscriptions", {
      method: "PUT",
      ...jsonOptions({
        subscribe_all: $("#subscribe-all").checked,
        areas: checkedAreas(event.currentTarget),
      }),
    });
    show($("#subscription-result"), "Subscriptions saved for future opportunities.");
  } catch (error) {
    show($("#subscription-result"), error.message, true);
  }
});

window.addEventListener("hashchange", () => { loadPublicProfile(true); });
loadDiscovery();
loadAuthenticatedWorkspace();
loadPublicProfile();
