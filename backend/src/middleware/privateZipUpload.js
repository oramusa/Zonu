// One private workspace per admitted multipart request. The outer archive,
// extraction tree and nested UAD workspaces all stay under this directory.
// No periodic deletion: a crash may leave a workspace requiring review.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { uploadBoundary } from './uploadBoundary.js';

// Conservative per-process admission limit. A single ZIP reserves one unit;
// a bulk request reserves two units and runs at most two nested workers.
// Reserve before accepting report bytes; release only after cleanup. This
// bounds live work in this process, not disk residue or a multi-node fleet.
export const ZIP_WORK_CAPACITY=4;
export const BULK_ZIP_WORK_UNITS=2;
let reservedUnits=0;
const workspaces=new WeakMap();
const reservations=new WeakMap();

function reserve(req,units){
  if(reservedUnits+units>ZIP_WORK_CAPACITY)return false;
  reservedUnits+=units;
  reservations.set(req,units);
  return true;
}
function release(req){
  const units=reservations.get(req);
  if(units===undefined)return;
  reservations.delete(req);
  reservedUnits-=units;
}
const storageError=()=>new Error('ZIP upload temporary storage unavailable.');

export function privateZipWorkspace(req){
  const directory=workspaces.get(req);
  if(!directory)throw storageError();
  return directory;
}

export async function cleanupPrivateZipUpload(req){
  const directory=workspaces.get(req);
  // A second cleanup call must not release an in-progress cleanup's
  // reservation. The first call owns both the directory and reservation.
  if(!directory)return;
  workspaces.delete(req);
  try{await fs.promises.rm(directory,{recursive:true,force:true});}
  catch{console.error('ZIP upload temporary-file cleanup failed');}
  finally{release(req);}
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
export function privateZipUploadBoundary(multipart,sizeMb,units=1){
  if(!Number.isInteger(units)||units<1||units>ZIP_WORK_CAPACITY)throw new Error('Invalid ZIP work reservation');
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
    if(!reserve(req,units)){
      res.set('Retry-After','15');
      return res.status(503).json({error:'ZIP processing is busy. Please try again shortly. No upload allowance was consumed.'});
    }
    try{
      const directory=fs.mkdtempSync(path.join(os.tmpdir(),'appraisaliq-zip-'));
      workspaces.set(req,directory);
    }catch{release(req);return next(storageError());}
    boundary(req,res,next);
  };
}
