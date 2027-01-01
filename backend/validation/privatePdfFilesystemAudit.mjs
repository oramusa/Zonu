// Synthetic development-only audit. Directory metadata, never source bytes.
// This is a bounded, non-atomic observation, not authorization to unlink.
import { lstat, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, resolve, join } from 'node:path';

const UUID='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NAME=new RegExp(`^(${UUID})\\.source(?:\\.(part|fence-${UUID}))?$`);
export const PRIVATE_FILE_SAMPLE_LIMIT=25;

export async function auditPrivatePdfFilesystem(db,directory){
  const invalid=()=>new Error('Private PDF directory metadata unavailable.');
  if(process.env.NODE_ENV!=='test'||typeof directory!=='string'||!isAbsolute(directory)||resolve(directory)!==directory)
    throw invalid();
  try{
    if(await realpath(directory)!==directory)throw invalid();
    const root=await lstat(directory);
    const privateRoot=stat=>stat.isDirectory()&&stat.uid===process.getuid()&&(stat.mode&0o777)===0o700&&stat.dev===root.dev&&stat.ino===root.ino;
    if(!privateRoot(root))throw invalid();
    const guard=async()=>{if(!privateRoot(await lstat(directory)))throw invalid();};
    const counts={sampleLimit:PRIVATE_FILE_SAMPLE_LIMIT,sampled:0,moreDirectoryEntries:false,
      unknownName:0,unsafeEntry:0,vanished:0,safeRecognized:0,sampledLogicalBytes:0,
      kind:{published:0,partial:0,fenceTemporary:0},
      association:{unassociated:0,readyRetained:0,notReady:0,abandonmentClaim:0,expiryClaim:0,removed:0},
      removedNonempty:0,abandonedEmptyBarrier:0,emptyOther:0};
    const entries=[];
    // Do not materialize the entire directory. Include unknown names in
    // the sample budget; read only one lookahead beyond the limit.
    const dir=await opendir(directory,{bufferSize:1});
    try{
      await guard();
      for(let i=0;i<=PRIVATE_FILE_SAMPLE_LIMIT;i++){
        const entry=await dir.read();
        if(!entry)break;
        if(i===PRIVATE_FILE_SAMPLE_LIMIT){counts.moreDirectoryEntries=true;break;}
        counts.sampled++;
        const match=NAME.exec(entry.name);
        if(!match){counts.unknownName++;continue;}
        await guard();
        let stat;
        try{stat=await lstat(join(directory,entry.name));}
        catch(error){if(error.code==='ENOENT'){counts.vanished++;continue;}throw invalid();}
        if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o777)!==0o600){
          counts.unsafeEntry++;continue;
        }
        const kind=!match[2]?'published':match[2]==='part'?'partial':'fenceTemporary';
        entries.push({ref:match[1],kind,size:stat.size});
        counts.safeRecognized++;counts.kind[kind]++;
        // Counts logical bytes per sampled name, not physical allocation.
        counts.sampledLogicalBytes+=stat.size;
      }
      await guard();
    }finally{await dir.close();}
    if(!entries.length)return counts;
    const refs=[...new Set(entries.map(entry=>entry.ref))];
    const {rows}=await db.query(`SELECT source_ref::text AS ref,
      ready_at IS NOT NULL AS ready, removed_at IS NOT NULL AS removed,
      staging_abandoned_at IS NOT NULL AS abandoned, expiry_claimed_at IS NOT NULL AS expired
      FROM private_pdf_sources WHERE source_ref=ANY($1::uuid[])`,[refs]);
    const associated=new Map(rows.map(row=>[row.ref,row]));
    for(const entry of entries){
      const row=associated.get(entry.ref);
      const association=!row?'unassociated':row.removed?'removed':
        row.abandoned?'abandonmentClaim':row.expired?'expiryClaim':row.ready?'readyRetained':'notReady';
      counts.association[association]++;
      if(row?.removed&&entry.size>0)counts.removedNonempty++;
      if(entry.size===0){
        if(row?.abandoned && !row.ready && entry.kind!=='fenceTemporary')counts.abandonedEmptyBarrier++;
        else counts.emptyOther++;
      }
    }
    await guard();
    return counts;
  }catch{throw invalid();}
}
