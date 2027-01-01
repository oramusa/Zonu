import { before,after,test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import multer from 'multer';
import { privateZipStorage,privateZipUploadBoundary,privateZipWorkspace,cleanupPrivateZipUpload } from '../src/middleware/privateZipUpload.js';

let root,base,server,hold,release;
const previousTmp=process.env.TMPDIR;
async function eventually(check){
  for(let i=0;i<100;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}
  assert.ok(await check(),'Expected condition did not resolve');
}
const dirs=()=>fs.readdir(root);
const clean=()=>eventually(async()=>!(await dirs()).length);
before(async()=>{
  root=await fs.mkdtemp(path.join(os.tmpdir(),'private-zip-http-'));
  process.env.TMPDIR=root;
  const app=express();
  app.post('/zip',privateZipUploadBoundary(multer({storage:privateZipStorage,limits:{fileSize:64,files:1}}).single('file'),0.000061),async(req,res,next)=>{
    try{
      const dir=privateZipWorkspace(req);
      if(!req.file)return res.status(400).json({error:'No file uploaded.'});
      assert.equal((await fs.stat(dir)).mode&0o777,0o700);
      assert.equal((await fs.stat(req.file.path)).mode&0o777,0o600);
      assert.equal(path.dirname(req.file.path),dir);
      if(hold)await hold;
      res.json({contents:await fs.readFile(req.file.path,'utf8')});
    }catch(error){next(error);}
    finally{await cleanupPrivateZipUpload(req);}
  });
  app.use((error,req,res,next)=>res.status(500).json({error:'Upload failed.'}));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  base='http://127.0.0.1:'+server.address().port+'/zip';
});
after(async()=>{
  release?.();
  await new Promise(resolve=>server.close(resolve));
  if(previousTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previousTmp;
  await fs.rm(root,{recursive:true,force:true});
});
async function upload(contents,field='file'){
  const form=new FormData();if(contents!==null)form.append(field,new Blob([contents]),'client-name.zip');
  const response=await fetch(base,{method:'POST',body:form});
  return {status:response.status,body:await response.json()};
}
test('simultaneous uploads have isolated private roots and opaque mode-0600 archive names',async()=>{
  hold=new Promise(resolve=>{release=resolve;});
  const first=upload('first'),second=upload('second');
  try{
    await eventually(async()=>{
      const entries=await dirs();if(entries.length!==2)return false;
      return (await Promise.all(entries.map(async name=>{
        const dir=path.join(root,name),files=await fs.readdir(dir);
        return files.length===1&&(await fs.stat(path.join(dir,files[0]))).size>0;
      }))).every(Boolean);
    });
    const contents=[];
    for(const name of await dirs()){
      const dir=path.join(root,name);assert.equal((await fs.stat(dir)).mode&0o777,0o700);
      const files=await fs.readdir(dir);assert.equal(files.length,1);assert.match(files[0],/^[a-f0-9-]+\.zip$/);
      const file=path.join(dir,files[0]);
      assert.equal((await fs.stat(file)).mode&0o777,0o600);
      contents.push(await fs.readFile(file,'utf8'));
    }
    assert.deepEqual(contents.sort(),['first','second']);
  }finally{release();hold=null;}
  assert.deepEqual(await Promise.all([first,second]),[{status:200,body:{contents:'first'}},{status:200,body:{contents:'second'}}]);
  await clean();
});
test('malformed, no-file, unexpected and oversized multipart cleanup owns only its own directory',async()=>{
  for(const [data,field,status] of [[null,'file',400],['wrong','other',400],['x'.repeat(65),'file',413]]){
    assert.equal((await upload(data,field)).status,status);await clean();
  }
  const malformed=await fetch(base,{method:'POST',headers:{'content-type':'multipart/form-data; boundary=broken'},body:'--broken\r\nContent-Disposition: form-data; name="file"; filename="broken.zip"\r\n\r\npartial'});
  assert.equal(malformed.status,400);await clean();
});
test('a client disconnect during disk streaming cannot leave a request workspace',async()=>{
  const boundary='synthetic-boundary';
  const request=http.request(base,{method:'POST',headers:{'content-type':'multipart/form-data; boundary='+boundary}});
  request.on('error',()=>{});
  request.write('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="partial.zip"\r\nContent-Type: application/zip\r\n\r\nabc');
  try{
    await eventually(async()=>{
      const entries=await dirs();return entries.length===1&&(await fs.readdir(path.join(root,entries[0]))).length===1;
    });
  }finally{request.destroy();}
  await clean();
  assert.equal((await upload('after-abort')).status,200);await clean();
});
