/* Final recovery and operations. Each mutation uses one transaction and a safe audit event. */
module.exports = function registerFinalRoutes(app, { pool, getAuthenticatedUser }) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const text = value => typeof value === "string" ? value.trim() : "";
  async function actor(request, staff = false) {
    const user = await getAuthenticatedUser(request);
    if (!user) throw fail(401, "Sign in to continue.");
    if (staff && !user.is_admin) throw fail(403, "Staff access is required.");
    return user;
  }
  async function audit(client, user, action, record, before, after) {
    await client.query(`INSERT INTO final_audit_events(actor_user_id,action,record_id,from_state,to_state)
      VALUES($1,$2,$3,$4,$5)`, [user.id, action, String(record), before ?? null, after ?? null]);
  }
  function route(method, path, staff, work) {
    app[method](path, async (request, response) => {
      const client = await pool.connect();
      try {
        const user = await actor(request, staff);
        await client.query("BEGIN");
        const result = await work(client, user, request);
        await client.query("COMMIT");
        response.json(result);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        response.status(error.status || 500).json({ error: error.status ? error.message : "The change could not be saved. Please retry or contact staff." });
      } finally { client.release(); }
    });
  }
  route("patch", "/api/faculty/me", false, async (client, user, request) => {
    const result = await client.query("SELECT * FROM faculty WHERE user_id=$1 FOR UPDATE", [user.id]);
    const profile = result.rows[0];
    if (!profile?.verified_faculty) throw fail(403, "A verified faculty profile is required.");
    if (profile.account_status !== "active") throw fail(403, "This account is retained for past work. Contact staff to update it.");
    const body = request.body;
    if (body.verified_faculty !== undefined || body.is_admin !== undefined || body.account_status !== undefined) throw fail(403, "Only staff can change account privileges or departure status.");
    if (body.inquiry_preference !== undefined && !["general","listed-projects-only","none"].includes(body.inquiry_preference)) throw fail(400,"Choose a valid inquiry preference.");
    if (body.public_profile !== undefined && typeof body.public_profile !== "boolean") throw fail(400,"Choose a visibility setting.");
    const links = body.external_links ?? profile.external_links;
    if (!Array.isArray(links) || links.length > 10 || links.some(link => { try { return !["http:","https:"].includes(new URL(link).protocol); } catch { return true; } })) throw fail(400,"Profile links must use http or https.");
    const updated = await client.query(`UPDATE faculty SET display_name=$1,bio=$2,public_profile=$3,inquiry_preference=$4,external_links=$5,updated_at=now()
      WHERE id=$6 RETURNING fixture_id,display_name,bio,public_profile,inquiry_preference,external_links,account_status,verified_faculty`,
      [text(body.display_name ?? profile.display_name).slice(0,200),text(body.bio ?? profile.bio).slice(0,5000),body.public_profile ?? profile.public_profile,body.inquiry_preference ?? profile.inquiry_preference,links,profile.id]);
    await audit(client,user,"Profile visibility",profile.fixture_id,String(profile.public_profile),String(updated.rows[0].public_profile));
    return updated.rows[0];
  });
  route("post", "/api/final/staff/faculty", true, async (client, user, request) => {
    const { fixture_id, email, display_name } = request.body;
    if (!text(fixture_id) || !/@algomau\.ca$/.test(text(email)) || !text(display_name)) throw fail(400,"Faculty reference, Algoma email and name are required.");
    const account = await client.query(`INSERT INTO users(email) VALUES($1) ON CONFLICT(email) DO UPDATE SET email=EXCLUDED.email RETURNING id`, [email]);
    const result = await client.query(`INSERT INTO faculty(fixture_id,user_id,display_name) VALUES($1,$2,$3) RETURNING fixture_id,display_name`, [fixture_id,account.rows[0].id,display_name]);
    await audit(client,user,"Faculty profile created",fixture_id,null,"unverified");
    return result.rows[0];
  });
  route("patch", "/api/staff/faculty/:fixtureId/verify", true, async (client, user, request) => {
    const result = await client.query("UPDATE faculty SET verified_faculty=TRUE WHERE fixture_id=$1 RETURNING user_id,fixture_id,verified_faculty",[request.params.fixtureId]);
    if (!result.rows[0]) throw fail(404,"Faculty profile not found.");
    await client.query("UPDATE users SET is_verified_faculty=TRUE WHERE id=$1",[result.rows[0].user_id]);
    await audit(client,user,"Faculty verification",request.params.fixtureId,null,"verified");
    return result.rows[0];
  });
  route("put", "/api/opportunities/:id/engagement",false,async(client,user,request)=>{
    const result=await client.query("SELECT * FROM industry_opportunities WHERE id::text=$1 OR submission_id=$1 FOR UPDATE",[request.params.id]);
    const opportunity=result.rows[0];
    if(!opportunity||opportunity.source_type==='external')throw fail(404,"Local opportunity not found.");
    const owner=await client.query(`SELECT f.id,f.display_name FROM faculty f JOIN industry_opportunity_supervisors s ON s.faculty_id=f.id
      WHERE s.opportunity_id=$1 AND f.user_id=$2 AND f.account_status='active' AND f.verified_faculty=TRUE`,[opportunity.id,user.id]);
    const faculty=owner.rows[0];
    if(!user.is_admin&&(!faculty||(opportunity.engagement_faculty_id&&opportunity.engagement_faculty_id!==faculty.id)))throw fail(403,"Only the supervising coordinator or staff can change this engagement.");
    const state=request.body.engagement_state;
    if(!["not-contacted","discussion-underway","partner-confirmed","no-longer-pursuing"].includes(state))throw fail(400,"Choose a valid engagement status.");
    await client.query("UPDATE industry_opportunities SET engagement_state=$1,engagement_faculty_id=$2,updated_at=now() WHERE id=$3",[state,state==='not-contacted'?null:(faculty?.id||opportunity.engagement_faculty_id),opportunity.id]);
    await audit(client,user,"Partner engagement",opportunity.submission_id,opportunity.engagement_state,state);
    return {engagement_state:state,engagement_faculty:faculty?.display_name||"Staff"};
  });
  route("patch", "/api/final/staff/people/:fixtureId", true, async (client,user,request) => {
    const ref=request.params.fixtureId;
    const status=request.body.account_status;
    const faculty=await client.query("SELECT * FROM faculty WHERE fixture_id=$1 FOR UPDATE",[ref]);
    if (faculty.rows[0]) {
      if (!["active","departed"].includes(status)) throw fail(400,"Choose Active or Departed.");
      const old=faculty.rows[0];
      await client.query("UPDATE faculty SET account_status=$1,inquiry_preference=$2,updated_at=now() WHERE id=$3",[status,request.body.inquiry_preference ?? (status==='departed'?'none':old.inquiry_preference),old.id]);
      if(status==='departed') {
        await client.query(`UPDATE industry_opportunities o SET supervision_paused=TRUE, lifecycle_reason='Supervisor unavailable. Staff reassignment is required.'
          WHERE EXISTS(SELECT 1 FROM industry_opportunity_supervisors s WHERE s.opportunity_id=o.id AND s.faculty_id=$1)
          AND NOT EXISTS(SELECT 1 FROM industry_opportunity_supervisors s JOIN faculty f ON f.id=s.faculty_id WHERE s.opportunity_id=o.id AND f.account_status='active')`,[old.id]);
      }
      await audit(client,user,"Faculty availability",ref,old.account_status,status);
    } else {
      if (!["active","graduated"].includes(status)) throw fail(400,"Choose Active or Graduated.");
      const old=await client.query("SELECT account_status FROM student_profiles WHERE fixture_id=$1 FOR UPDATE",[ref]);
      if(!old.rows[0]) throw fail(404,"Person not found.");
      await client.query("UPDATE student_profiles SET account_status=$1 WHERE fixture_id=$2",[status,ref]);
      await audit(client,user,"Student availability",ref,old.rows[0].account_status,status);
    }
    return {fixture_id:ref,account_status:status};
  });
  route("get", "/api/final/staff/queue", true, async(client,user,request) => {
    const result=await client.query(`SELECT o.id,o.submission_id,o.title,o.lifecycle_state,o.status,o.source_type,o.engagement_state,o.supervision_paused,
      COALESCE((SELECT json_agg(json_build_object('fixture_id',f.fixture_id,'display_name',f.display_name,'account_status',f.account_status)) FROM industry_opportunity_supervisors s JOIN faculty f ON f.id=s.faculty_id WHERE s.opportunity_id=o.id),'[]') AS supervisors
      FROM industry_opportunities o WHERE source_type<>'external' ORDER BY supervision_paused DESC,o.id DESC LIMIT $1 OFFSET $2`,[request.pageLimit,request.pageOffset]);
    return result.rows;
  });
  route("patch", "/api/final/staff/opportunities/:identifier/reassign", true, async(client,user,request) => {
    const row=await client.query("SELECT * FROM industry_opportunities WHERE submission_id=$1 OR id::text=$1 FOR UPDATE",[request.params.identifier]);
    const opportunity=row.rows[0];
    if(!opportunity || opportunity.source_type==='external') throw fail(404,"Local opportunity not found.");
    const faculty=await client.query("SELECT id FROM faculty WHERE fixture_id=$1 AND verified_faculty=TRUE AND account_status='active'",[request.body.faculty_fixture_id]);
    if(!faculty.rows[0]) throw fail(400,"Choose an active verified faculty member.");
    await client.query("INSERT INTO industry_opportunity_supervisors(opportunity_id,faculty_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[opportunity.id,faculty.rows[0].id]);
    await client.query("UPDATE industry_opportunities SET supervision_paused=FALSE,status='supervised',updated_at=now() WHERE id=$1",[opportunity.id]);
    await audit(client,user,"Supervisor reassigned",opportunity.submission_id,null,request.body.faculty_fixture_id);
    return {id:opportunity.id,submission_id:opportunity.submission_id,faculty_fixture_id:request.body.faculty_fixture_id};
  });
  route("put", "/api/final/notification-simulation",true,async(client,user,request)=>{
    await client.query("UPDATE final_operations SET simulate_notification_failure=$1 WHERE singleton=TRUE",[request.body.enabled===true]);
    return {enabled:request.body.enabled===true};
  });
  route("get", "/api/final/operations",true,async(client)=>{
    const notifications=await client.query("SELECT simulate_notification_failure AS simulate_failure,failed_count,delivered_count,last_failure_at FROM final_operations WHERE singleton=TRUE");
    const events=await client.query(`SELECT a.action,a.record_id,a.from_state,a.to_state,a.created_at,COALESCE(f.display_name,sp.display_name,'Staff member') AS actor_name FROM final_audit_events a LEFT JOIN faculty f ON f.user_id=a.actor_user_id LEFT JOIN student_profiles sp ON sp.user_id=a.actor_user_id ORDER BY a.id DESC LIMIT 30`);
    return {notification:notifications.rows[0],audit:events.rows,lifecycle_failures:events.rows.filter(e=>e.action==='Action needs attention')};
  });
  route("get", "/api/final/history/:identifier",false,async(client,user,request)=>{
    const identifier=request.params.identifier;
    const owner=await client.query(`SELECT 1 FROM industry_opportunities o JOIN industry_opportunity_supervisors s ON s.opportunity_id=o.id JOIN faculty f ON f.id=s.faculty_id WHERE (o.submission_id=$1 OR o.id::text=$1) AND f.user_id=$2`,[identifier,user.id]);
    if(!user.is_admin&&!owner.rows[0]) throw fail(403,"History is available to supervisors and staff.");
    const result=await client.query(`SELECT e.from_state,e.to_state,e.created_at,'Availability change' AS action,COALESCE(f.display_name,sp.display_name,'Staff or automatic expiry') AS actor_name FROM opportunity_lifecycle_events e JOIN industry_opportunities o ON o.id=e.opportunity_id LEFT JOIN faculty f ON f.user_id=e.changed_by_user_id LEFT JOIN student_profiles sp ON sp.user_id=e.changed_by_user_id WHERE o.submission_id=$1 OR o.id::text=$1 ORDER BY e.id DESC LIMIT 30`,[identifier]);
    return result.rows;
  });
  // Record only action names and identifiers. Request bodies, contact details and tokens never enter diagnostics.
  app.use(async(request,response,next)=>{
    if(!['POST','PUT','PATCH'].includes(request.method)||request.path.startsWith('/api/auth'))return next();
    const user=await getAuthenticatedUser(request).catch(()=>null);
    response.on('finish',()=>{
      if(!user)return;
      const action=response.statusCode<400?'Record updated':'Action needs attention';
      const identifier=request.path.split('/').slice(2).join('/');
      audit(pool,user,action,identifier,null,String(response.statusCode)).catch(()=>{});
    });
    next();
  });
};
