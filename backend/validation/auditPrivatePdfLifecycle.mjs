// Deliberately restricted to dedicated, disposable local fixture services.
// Do not point this script at customer data or production services.
import pg from 'pg';
import IORedis from 'ioredis';
import { auditPrivatePdfLifecycle } from './privatePdfLifecycleAudit.mjs';

if(process.env.NODE_ENV!=='test' || process.argv.slice(2).join(' ')!=='--disposable-local-services'){
  console.error('Use NODE_ENV=test and --disposable-local-services with isolated synthetic fixture services.');
  process.exitCode=1;
}else{
  const db=new pg.Client({
    connectionString:'postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke',
    connectionTimeoutMillis:3000,statement_timeout:5000
  });
  const redis=new IORedis('redis://127.0.0.1:56379/15',{
    lazyConnect:true,maxRetriesPerRequest:0,connectTimeout:3000,commandTimeout:1000,retryStrategy:()=>null
  });
  redis.on('error',()=>{});
  try{
    await db.connect();
    // A Redis outage is reported as unavailable per relevant sample, not
    // mistaken for missing job proof. Do not initiate a new queue.
    await redis.connect().catch(()=>{});
    const result=await auditPrivatePdfLifecycle(db,redis);
    console.log(JSON.stringify(result));
  }catch{
    console.error('Private PDF lifecycle metadata audit unavailable.');
    process.exitCode=1;
  }finally{
    redis.disconnect();
    await db.end().catch(()=>{});
  }
}
