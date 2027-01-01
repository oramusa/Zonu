// One private workspace per admitted multipart request. The outer archive,
// extraction tree and nested UAD workspaces all stay under this directory.
// No periodic deletion: a crash may leave a workspace requiring review.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { uploadBoundary } from './uploadBoundary.js';

const workspaces=new WeakMap();
const storageError=()=>new Error('ZIP upload temporary storage unavailable.');

export function privateZipWorkspace(req){
  const directory=workspaces.get(req);
  if(!directory)throw storageError();
  return directory;
}

export async function cleanupPrivateZipUpload(req){
  const directory=workspaces.get(req);
  if(!directory)return;
  workspaces.delete(req);
  try{await fs.promises.rm(directory,{recursive:true,force:true});}
  catch{console.error('ZIP upload temporary-file cleanup failed');}
}

// Keep Multer's built-in disk stream and abort handling. Create an opaque
// mode-0600 file exclusively before the engine opens its write stream.
// Both destination and filename callbacks complete synchronously so no
// late asynchronous directory/file creation can race abort cleanup.
export const privateZipStorage=multer.diskStorage({
  destination(req,file,callback){
    let directory;
    try{directory=privateZipWorkspace(req);}
    catch{return callback(storageError());}
    callback(null,directory);
  },
  filename(req,file,callback){
    const name=randomUUID()+'.zip';
    try{
      const fd=fs.openSync(path.join(privateZipWorkspace(req),name),'wx',0o600);
      fs.closeSync(fd);
    }catch{return callback(storageError());}
    callback(null,name);
  }
});

// Cleanup errors before responding to malformed/oversized multipart and
// let the handler own the workspace after successful multipart parsing.
// Neither a client filename nor a payload field is used as a directory.
export function privateZipUploadBoundary(multipart,sizeMb){
  const boundary=uploadBoundary((req,res,next)=>{
    try{
      multipart(req,res,error=>{
        if(error)return void cleanupPrivateZipUpload(req).then(()=>next(error));
        next();
      });
    }catch(error){
      void cleanupPrivateZipUpload(req).then(()=>next(error));
    }
  },sizeMb);
  return (req,res,next)=>{
    if(req.destroyed)return next(storageError());
    try{
      const directory=fs.mkdtempSync(path.join(os.tmpdir(),'appraisaliq-zip-'));
      workspaces.set(req,directory);
    }catch{return next(storageError());}
    boundary(req,res,next);
  };
}
