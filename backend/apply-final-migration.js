require("dotenv").config();
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {Pool}=require("pg");
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?.includes("localhost")?false:{rejectUnauthorized:false}});
(async()=>{
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(readFileSync(join(__dirname,"final-schema.sql"),"utf8"));
    await client.query(readFileSync(join(__dirname,"..","final_match_recovery.sql"),"utf8"));
    await client.query("COMMIT");
    console.log("Final additive migrations applied.");
  }catch(error){await client.query("ROLLBACK");throw error;}
  finally{client.release();await pool.end();}
})().catch(error=>{console.error("Final migration failed",error.message);process.exitCode=1;});
