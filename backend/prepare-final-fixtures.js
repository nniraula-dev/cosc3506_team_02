require("dotenv").config();
const { Pool }=require("pg");
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?.includes("localhost")?false:{rejectUnauthorized:false}});
(async()=>{
 const c=await pool.connect();
 try{
  await c.query("BEGIN");
  const done=await c.query("SELECT 1 FROM final_audit_events WHERE action='Final fixture initialized'");
  if(!done.rows.length){
   await c.query("UPDATE industry_opportunities SET lifecycle_state='expired',expiry_exception=FALSE WHERE submission_id='O-303'");
   await c.query("UPDATE opportunity_runs SET lifecycle_state='expired' WHERE opportunity_id=(SELECT id FROM industry_opportunities WHERE submission_id='O-303') AND is_current=TRUE");
   await c.query("UPDATE industry_opportunities SET engagement_state='partner-confirmed' WHERE submission_id='O-302'");
   await c.query("UPDATE faculty SET account_status='departed',inquiry_preference='none' WHERE fixture_id='F-ALEX'");
   await c.query("UPDATE faculty SET inquiry_preference='none' WHERE fixture_id='F-PRIYA'");
   await c.query("UPDATE student_profiles SET account_status='graduated' WHERE fixture_id='S02'");
   await c.query("UPDATE industry_opportunities SET supervision_paused=TRUE,lifecycle_reason='Supervisor unavailable. Staff reassignment is required.' WHERE submission_id IN ('O-301','O-302')");
   await c.query("INSERT INTO final_audit_events(action,record_id,to_state) VALUES('Final fixture initialized','final-v1','Instructor recovery and stale-person initial states')");
  }
  const recovery = await c.query("SELECT 1 FROM final_audit_events WHERE action='Final recovery cases staged'");
  if (!recovery.rows.length) {
    const opportunity = await c.query("SELECT id FROM industry_opportunities WHERE submission_id='O-303' FOR UPDATE");
    const id = opportunity.rows[0]?.id;
    if (id) {
      const confirmed = await c.query("SELECT 1 FROM match_proposals m JOIN opportunity_runs r ON r.id=m.run_id WHERE m.opportunity_id=$1 AND r.is_current=TRUE AND m.state='confirmed'",[id]);
      if (confirmed.rows.length) {
        // Retain previous QA collaborations and outcomes in their original run.
        await c.query("UPDATE opportunity_runs SET is_current=FALSE WHERE opportunity_id=$1 AND is_current=TRUE",[id]);
        await c.query(`INSERT INTO opportunity_runs(opportunity_id,run_number,target_term,application_deadline,lifecycle_state,lifecycle_reason,is_current)
          SELECT $1,COALESCE(MAX(run_number),0)+1,'2027W','2026-12-15','expired','Final accidental-expiry recovery case',TRUE FROM opportunity_runs WHERE opportunity_id=$1`,[id]);
      }
      await c.query("UPDATE industry_opportunities SET lifecycle_state='expired',expiry_exception=FALSE,target_term='2027W',application_deadline='2026-12-15',lifecycle_reason='Final accidental-expiry recovery case' WHERE id=$1",[id]);
      await c.query("UPDATE opportunity_runs SET lifecycle_state='expired' WHERE opportunity_id=$1 AND is_current=TRUE",[id]);
    }
    await c.query("UPDATE industry_opportunities SET lifecycle_state='withdrawn',expiry_exception=FALSE WHERE submission_id='O-305'");
    await c.query("UPDATE opportunity_runs SET lifecycle_state='withdrawn' WHERE opportunity_id=(SELECT id FROM industry_opportunities WHERE submission_id='O-305') AND is_current=TRUE");
    await c.query("INSERT INTO final_audit_events(action,record_id,to_state) VALUES('Final recovery cases staged','final-v1','Original records and prior QA history retained')");
  }
  await c.query("COMMIT");console.log("Final fixture initial states prepared.");
 }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();await pool.end();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
