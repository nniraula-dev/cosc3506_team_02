/* Release 2 industry intake, supervision, coordination, and notifications. */
module.exports = function registerR2Routes(app, { pool, getAuthenticatedUser }) {
  const capacityValues = new Set(["one-team-only", "multiple-teams", "not-sure"]);
  const engagementValues = new Set([
    "not-contacted",
    "discussion-underway",
    "partner-confirmed",
    "no-longer-pursuing",
  ]);

  const text = (value) => typeof value === "string" ? value.trim() : "";
  const emailIsValid = (value) => /^\S+@\S+\.\S+$/.test(value);

  async function verifiedFaculty(request, response) {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      response.status(401).json({ error: "Authentication required." });
      return null;
    }
    const result = await pool.query(
      `SELECT id, fixture_id, display_name, public_profile
       FROM faculty WHERE user_id = $1 AND verified_faculty = TRUE AND account_status = 'active'`,
      [user.id]
    );
    if (!result.rows[0]) {
      response.status(403).json({ error: "Verified faculty authorization required." });
      return null;
    }
    return result.rows[0];
  }

  async function areasFor(client, areas) {
    if (!Array.isArray(areas) || areas.length === 0 || !areas.every((area) => text(area))) {
      const error = new Error("Choose at least one research/project area.");
      error.status = 400;
      throw error;
    }
    const result = await client.query(
      "SELECT id, name FROM research_areas WHERE name = ANY($1::text[])",
      [areas.map(text)]
    );
    if (result.rows.length !== new Set(areas.map(text)).size) {
      const error = new Error("One or more selected areas are not recognized.");
      error.status = 400;
      throw error;
    }
    return result.rows;
  }

  async function recordNotifications(client, opportunityId, title, areaIds) {
    const subscribers = await client.query(
      `SELECT DISTINCT s.faculty_id
       FROM faculty_opportunity_subscriptions s
       JOIN faculty f ON f.id = s.faculty_id AND f.verified_faculty = TRUE AND f.account_status = 'active'
       LEFT JOIN faculty_opportunity_subscription_areas sa ON sa.faculty_id = s.faculty_id
       WHERE s.subscribe_all = TRUE OR sa.research_area_id = ANY($1::int[])`,
      [areaIds]
    );
    for (const subscriber of subscribers.rows) {
      await client.query(
        `INSERT INTO faculty_notifications (faculty_id, opportunity_id, message)
         VALUES ($1, $2, $3) ON CONFLICT (faculty_id, opportunity_id) DO NOTHING`,
        [subscriber.faculty_id, opportunityId, `New industry opportunity: ${title}`]
      );
    }
  }

  function visibleOpportunityQuery(includePrivate) {
    // R3 ordinary discovery has a second guard in addition to the persisted
    // lifecycle state.  It evaluates deadline-based availability against the
    // auditable fixture clock and never lets a confirmed match remain listed.
    // The explicit expiry_exception is created only by the authorized R3-13
    // restore operation, preserving the original deadline in history.
    const currentlyAvailable = `
      o.lifecycle_state = 'open' AND NOT o.supervision_paused
      AND (
        o.r3_schedule_required = FALSE
        OR (o.target_term IS NOT NULL AND o.application_deadline IS NOT NULL)
      )
      AND NOT EXISTS (
        SELECT 1 FROM match_proposals confirmed_match
        WHERE confirmed_match.opportunity_id = o.id
          AND confirmed_match.state = 'confirmed'
          -- A confirmed match closes only the run it belongs to.  Renewal
          -- retains old matches for history, but the new current run must be
          -- discoverable again.  Legacy R2 rows have no run and remain
          -- conservatively unavailable if a confirmed legacy match exists.
          AND (
            confirmed_match.run_id = (
              SELECT current_run.id
              FROM opportunity_runs current_run
              WHERE current_run.opportunity_id = o.id
                AND current_run.is_current = TRUE
            )
            OR (
              confirmed_match.run_id IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM opportunity_runs current_run
                WHERE current_run.opportunity_id = o.id
                  AND current_run.is_current = TRUE
              )
            )
          )
      )
      AND (
        o.expiry_exception = TRUE
        OR o.application_deadline IS NULL
        OR o.application_deadline >= COALESCE(
          (SELECT evaluation_date FROM r3_evaluation_settings WHERE singleton = TRUE),
          DATE '2026-11-06'
        )
      )`;
    const visibility = includePrivate
      ? `o.status = 'supervised' AND ${currentlyAvailable}`
      : `o.status = 'supervised' AND ${currentlyAvailable} AND EXISTS (
          SELECT 1 FROM industry_opportunity_supervisors public_ios
          JOIN faculty public_f ON public_f.id = public_ios.faculty_id
          WHERE public_ios.opportunity_id = o.id AND public_f.public_profile = TRUE AND public_f.account_status = 'active'
        )`;
    // R4 keeps external opportunities in ordinary discovery without applying
    // local supervisor, lifecycle, or term-expiry rules to a provider-owned
    // record.  The two branches deliberately share one response shape so a
    // student can filter local and external opportunities together.
    return `
      SELECT o.id, o.submission_id, o.organisation_name, o.title, o.description,
        o.source_type, o.capacity, o.status, o.target_term, o.application_deadline, o.created_at,
        COALESCE(array_agg(DISTINCT ra.name) FILTER (WHERE ra.name IS NOT NULL), '{}') AS areas,
        COALESCE(json_agg(DISTINCT jsonb_build_object(
          'fixture_id', f.fixture_id, 'display_name', f.display_name,
          'public_profile', f.public_profile
        )) FILTER (WHERE f.id IS NOT NULL AND f.public_profile=TRUE), '[]') AS supervisors,
        0::int AS external_support_count,
        NULL::text AS external_source_key, NULL::text AS external_source_name,
        NULL::text AS authoritative_url, NULL::text AS external_status,
        NULL::date AS source_synced_at, NULL::timestamptz AS last_successful_sync_at,
        NULL::timestamptz AS last_seen_at, NULL::timestamptz AS last_changed_at,
        '[]'::jsonb AS changed_fields
      FROM industry_opportunities o
      JOIN industry_opportunity_supervisors ios ON ios.opportunity_id = o.id
      JOIN faculty f ON f.id = ios.faculty_id AND f.verified_faculty = TRUE AND f.account_status = 'active'
      LEFT JOIN industry_opportunity_areas oa ON oa.opportunity_id = o.id
      LEFT JOIN research_areas ra ON ra.id = oa.research_area_id
      WHERE o.source_type IN ('industry', 'faculty') AND ${visibility}
      GROUP BY o.id

      UNION ALL

      SELECT o.id, o.submission_id, o.organisation_name, o.title, o.description,
        o.source_type, o.capacity, o.status, o.target_term, o.application_deadline, o.created_at,
        COALESCE(array_agg(DISTINCT ra.name) FILTER (WHERE ra.name IS NOT NULL), '{}') AS areas,
        -- Faculty support is shown only as an anonymous local-support count.
        -- It lets students tell whether support is available without exposing
        -- a faculty identity or implying provider endorsement.
        '[]'::json AS supervisors,
        COUNT(DISTINCT interest.faculty_id)::int AS external_support_count,
        source.source_key AS external_source_key,
        source.display_name AS external_source_name,
        external.authoritative_url, external.source_status AS external_status,
        external.source_synced_at, source.last_successful_sync_at,
        external.last_seen_at, external.last_changed_at, external.changed_fields
      FROM industry_opportunities o
      JOIN external_opportunities external ON external.opportunity_id = o.id
      JOIN external_sources source ON source.id = external.source_id
      LEFT JOIN industry_opportunity_areas oa ON oa.opportunity_id = o.id
      LEFT JOIN research_areas ra ON ra.id = oa.research_area_id
      LEFT JOIN external_faculty_interests interest ON interest.opportunity_id = o.id
      WHERE o.source_type = 'external'
      GROUP BY o.id, external.opportunity_id, source.id
    `;
  }

  /* R2-01 through R2-06: public, accountless intake. */
  app.post("/api/intake", async (request, response) => {
    const client = await pool.connect();
    let notificationDelayed = false;
    try {
      const organisationName = text(request.body.organisation_name);
      const contactName = text(request.body.contact_name);
      const contactEmail = text(request.body.contact_email).toLowerCase();
      const title = text(request.body.title);
      const description = text(request.body.description);
      const capacity = request.body.capacity === "one-team"
        ? "one-team-only"
        : request.body.capacity || "not-sure";
      const submissionId = text(request.body.submission_id) || null;

      if (!organisationName || !contactEmail || !title) {
        return response.status(400).json({ error: "Organisation, contact email, and title are required." });
      }
      if (!emailIsValid(contactEmail)) {
        return response.status(400).json({ error: "Provide a valid contact email." });
      }
      if (!capacityValues.has(capacity)) {
        return response.status(400).json({ error: "Choose a valid capacity indication." });
      }

      await client.query("BEGIN");
      const areas = await areasFor(client, request.body.areas);
      const inserted = await client.query(
        `INSERT INTO industry_opportunities
          (submission_id, organisation_name, contact_name, contact_email, title, description, capacity, r3_schedule_required)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
         RETURNING id, submission_id, title, status, capacity, created_at`,
        [submissionId, organisationName, contactName, contactEmail, title, description, capacity]
      );
      const opportunity = inserted.rows[0];
      for (const area of areas) {
        await client.query(
          `INSERT INTO industry_opportunity_areas (opportunity_id, research_area_id)
           VALUES ($1, $2)`, [opportunity.id, area.id]
        );
      }
      await client.query("SAVEPOINT delivery");
      try {
        const setting = await client.query("SELECT simulate_notification_failure FROM final_operations WHERE singleton=TRUE");
        if (setting.rows[0]?.simulate_notification_failure) throw new Error("simulated");
        await recordNotifications(client, opportunity.id, title, areas.map((area) => area.id));
        await client.query("UPDATE final_operations SET delivered_count=delivered_count+1 WHERE singleton=TRUE");
      } catch {
        notificationDelayed = true;
        await client.query("ROLLBACK TO SAVEPOINT delivery");
        await client.query("UPDATE final_operations SET failed_count=failed_count+1,last_failure_at=now() WHERE singleton=TRUE");
      }
      await client.query("COMMIT");
      response.status(201).json({
        submission_id: opportunity.submission_id,
        title: opportunity.title,
        status: "awaiting-supervisor",
        message: notificationDelayed
          ? "Your opportunity was saved. Notifications are delayed, and faculty can still find it in their opportunity list. No resubmission is needed."
          : "Thank you. Your opportunity is awaiting faculty supervisor support.",
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (error.code === "23505") return response.status(409).json({ error: "This submission identifier already exists." });
      response.status(error.status || 500).json({ error: error.status ? error.message : "Unable to submit the opportunity." });
    } finally {
      client.release();
    }
  });

  /* Student/public discovery intentionally excludes partner and coordination data. */
  app.get("/api/opportunities", async (request, response, next) => {
    try {
      const user = await getAuthenticatedUser(request);
      const authenticated = Boolean(user?.is_admin);
      const values = [];
      const conditions = [];
      if (request.query.area) {
        values.push(request.query.area);
        conditions.push(`$${values.length} = ANY(areas)`);
      }
      if (["faculty", "industry", "external"].includes(request.query.source_type)) {
        values.push(request.query.source_type);
        conditions.push(`source_type = $${values.length}`);
      }
      const keyword = typeof request.query.q === "string" ? request.query.q.trim().slice(0, 120) : "";
      if (keyword) {
        values.push(`%${keyword}%`);
        conditions.push(`(title ILIKE $${values.length} OR description ILIKE $${values.length} OR organisation_name ILIKE $${values.length})`);
      }
      let sql = `SELECT * FROM (${visibleOpportunityQuery(authenticated)}) visible`;
      if (conditions.length) sql += " WHERE " + conditions.join(" AND ");
      sql += ` ORDER BY created_at DESC, id DESC LIMIT ${request.pageLimit} OFFSET ${request.pageOffset}`;
      const result = await pool.query(sql, values);
      response.json(result.rows);
    } catch (error) { next(error); }
  });

  app.get("/api/opportunities/:id", async (request, response, next) => {
    try {
      const user = await getAuthenticatedUser(request);
      const authenticated = Boolean(user?.is_admin);
      const result = await pool.query(
        `SELECT * FROM (${visibleOpportunityQuery(authenticated)}) visible WHERE id = $1`,
        [request.params.id]
      );
      if (!result.rows[0]) return response.status(404).json({ error: "Opportunity not found." });
      response.json(result.rows[0]);
    } catch (error) { next(error); }
  });

  /* Faculty-only queue includes the private partner contact and coordination state. */
  app.get("/api/faculty/opportunities", async (request, response) => {
    try {
      const faculty = await verifiedFaculty(request, response);
      if (!faculty) return;
      const result = await pool.query(
        `SELECT o.id, o.submission_id, o.organisation_name,
          CASE WHEN EXISTS (SELECT 1 FROM industry_opportunity_supervisors own WHERE own.opportunity_id=o.id AND own.faculty_id=$1) THEN o.contact_name ELSE NULL END AS contact_name,
          CASE WHEN EXISTS (SELECT 1 FROM industry_opportunity_supervisors own WHERE own.opportunity_id=o.id AND own.faculty_id=$1) THEN o.contact_email ELSE NULL END AS contact_email,
          o.title, o.description, o.source_type, o.capacity, o.status, CASE WHEN EXISTS (SELECT 1 FROM industry_opportunity_supervisors own WHERE own.opportunity_id=o.id AND own.faculty_id=$1) THEN o.engagement_state ELSE NULL END AS engagement_state,
          CASE WHEN lead.id=$1 THEN lead.fixture_id ELSE NULL END AS engagement_faculty_fixture_id,
          CASE WHEN lead.id=$1 THEN lead.display_name ELSE NULL END AS engagement_faculty_name,
          COUNT(DISTINCT ios.faculty_id)::int AS willingness_count,
          COALESCE(array_agg(DISTINCT ra.name) FILTER (WHERE ra.name IS NOT NULL), '{}') AS areas
         FROM industry_opportunities o
         LEFT JOIN faculty lead ON lead.id = o.engagement_faculty_id
         LEFT JOIN industry_opportunity_supervisors ios ON ios.opportunity_id = o.id
         LEFT JOIN industry_opportunity_areas oa ON oa.opportunity_id = o.id
         LEFT JOIN research_areas ra ON ra.id = oa.research_area_id
         WHERE o.source_type IN ('industry', 'faculty')
           AND (CASE WHEN $2='mine' THEN EXISTS(SELECT 1 FROM industry_opportunity_supervisors own WHERE own.opportunity_id=o.id AND own.faculty_id=$1)
             WHEN $2='awaiting' THEN o.lifecycle_state='open' AND NOT o.supervision_paused AND NOT EXISTS(SELECT 1 FROM industry_opportunity_supervisors own WHERE own.opportunity_id=o.id AND own.faculty_id=$1)
             ELSE TRUE END)
         GROUP BY o.id, lead.id, lead.fixture_id, lead.display_name
         ORDER BY o.created_at DESC LIMIT ${request.pageLimit} OFFSET ${request.pageOffset}`, [faculty.id, request.query.scope || "all"]
      );
      response.json(result.rows);
    } catch (error) { response.status(500).json({ error: "Unable to load faculty opportunities." }); }
  });

  app.put("/api/opportunities/:id/willingness", async (request, response) => {
    const client = await pool.connect();
    try {
      const faculty = await verifiedFaculty(request, response);
      if (!faculty) return;
      const willing = request.body.willing !== false;
      await client.query("BEGIN");
      const opportunity = await client.query(
        "SELECT id, source_type FROM industry_opportunities WHERE id = $1 FOR UPDATE",
        [request.params.id]
      );
      if (!opportunity.rows[0]) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "Opportunity not found." });
      }
      if (opportunity.rows[0].source_type === "external") {
        await client.query("ROLLBACK");
        return response.status(400).json({
          error: "External opportunities use separate Algoma-local support, not local supervision.",
        });
      }
      if (willing) {
        await client.query(
          `INSERT INTO industry_opportunity_supervisors (opportunity_id, faculty_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`, [request.params.id, faculty.id]
        );
      } else {
        await client.query(
          "DELETE FROM industry_opportunity_supervisors WHERE opportunity_id = $1 AND faculty_id = $2",
          [request.params.id, faculty.id]
        );
      }
      const count = await client.query(
        "SELECT COUNT(*)::int AS count FROM industry_opportunity_supervisors WHERE opportunity_id = $1",
        [request.params.id]
      );
      const status = count.rows[0].count > 0 ? "supervised" : "awaiting-supervisor";
      await client.query("UPDATE industry_opportunities SET status = $1, updated_at = now() WHERE id = $2", [status, request.params.id]);
      await client.query("COMMIT");
      response.json({ status, willingness_count: count.rows[0].count });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      response.status(500).json({ error: "Unable to update willingness." });
    } finally { client.release(); }
  });

  app.put("/api/opportunities/:id/engagement", async (request, response) => {
    try {
      const faculty = await verifiedFaculty(request, response);
      if (!faculty) return;
      const state = request.body.engagement_state;
      if (!engagementValues.has(state)) return response.status(400).json({ error: "Invalid engagement state." });
      const result = await pool.query(
        `UPDATE industry_opportunities
         SET engagement_state = $1, engagement_faculty_id = $2, updated_at = now()
         WHERE id = $3 AND EXISTS (SELECT 1 FROM industry_opportunity_supervisors own WHERE own.opportunity_id=industry_opportunities.id AND own.faculty_id=$2) AND (engagement_faculty_id IS NULL OR engagement_faculty_id=$2) AND source_type <> 'external' RETURNING engagement_state`,
        [state, faculty.id, request.params.id]
      );
      if (!result.rows[0]) return response.status(403).json({ error: "Only the supervising coordinator can change this engagement." });
      response.json({ engagement_state: state, engagement_faculty: faculty.display_name });
    } catch (error) { response.status(500).json({ error: "Unable to update engagement." }); }
  });

  app.get("/api/faculty/me/subscriptions", async (request, response) => {
    try {
      const faculty = await verifiedFaculty(request, response);
      if (!faculty) return;
      const result = await pool.query(
        `SELECT COALESCE(s.subscribe_all, FALSE) AS subscribe_all,
          COALESCE(array_agg(ra.name) FILTER (WHERE ra.name IS NOT NULL), '{}') AS areas
         FROM faculty f
         LEFT JOIN faculty_opportunity_subscriptions s ON s.faculty_id = f.id
         LEFT JOIN faculty_opportunity_subscription_areas sa ON sa.faculty_id = f.id
         LEFT JOIN research_areas ra ON ra.id = sa.research_area_id
         WHERE f.id = $1 GROUP BY f.id, s.subscribe_all`, [faculty.id]
      );
      response.json(result.rows[0] || { subscribe_all: false, areas: [] });
    } catch (error) { response.status(500).json({ error: "Unable to load subscriptions." }); }
  });

  app.put("/api/faculty/me/subscriptions", async (request, response) => {
    const client = await pool.connect();
    try {
      const faculty = await verifiedFaculty(request, response);
      if (!faculty) return;
      const subscribeAll = request.body.subscribe_all === true;
      const areas = request.body.areas || [];
      if (!Array.isArray(areas)) return response.status(400).json({ error: "areas must be an array." });
      await client.query("BEGIN");
      const areaRows = areas.length ? await areasFor(client, areas) : [];
      await client.query(
        `INSERT INTO faculty_opportunity_subscriptions (faculty_id, subscribe_all)
         VALUES ($1, $2) ON CONFLICT (faculty_id)
         DO UPDATE SET subscribe_all = EXCLUDED.subscribe_all, updated_at = now()`, [faculty.id, subscribeAll]
      );
      await client.query("DELETE FROM faculty_opportunity_subscription_areas WHERE faculty_id = $1", [faculty.id]);
      for (const area of areaRows) await client.query(
        "INSERT INTO faculty_opportunity_subscription_areas (faculty_id, research_area_id) VALUES ($1, $2)",
        [faculty.id, area.id]
      );
      await client.query("COMMIT");
      response.json({ subscribe_all: subscribeAll, areas: areaRows.map((area) => area.name) });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      response.status(error.status || 500).json({ error: error.status ? error.message : "Unable to save subscriptions." });
    } finally { client.release(); }
  });

  app.get("/api/faculty/me/notifications", async (request, response) => {
    try {
      const faculty = await verifiedFaculty(request, response);
      if (!faculty) return;
      const result = await pool.query(
        `SELECT n.id, n.message, n.created_at, n.read_at, o.id AS opportunity_id, o.title
         FROM faculty_notifications n JOIN industry_opportunities o ON o.id = n.opportunity_id
         WHERE n.faculty_id = $1 ORDER BY n.created_at DESC LIMIT 20`, [faculty.id]
      );
      response.json(result.rows);
    } catch (error) { response.status(500).json({ error: "Unable to load notifications." }); }
  });
};
