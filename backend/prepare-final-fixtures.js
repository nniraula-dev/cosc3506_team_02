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
  await c.query("COMMIT");console.log("Final fixture initial states prepared.");
 }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();await pool.end();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
