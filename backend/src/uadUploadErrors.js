// Public ZIP errors are fixed strings. Do not forward arbitrary archive,
// filesystem, XML-parser, or SQL errors that may contain source data or paths.
const resourceMessages = new Set([
  'ZIP has too many entries',
  'ZIP exceeds extraction size limit',
  'UAD ZIP exceeds the local file size limit',
  'UAD XML exceeds the local parsing size limit',
]);
const unsafeMessages = new Set([
  'Unsafe ZIP entry path',
  'ZIP symbolic links are not supported',
  'ZIP contains duplicate file paths',
]);
export function publicUadUploadError(err) {
  if (err?.status === 413 && resourceMessages.has(err.message)) return {status:413,message:err.message};
  if (unsafeMessages.has(err?.message)) return {status:400,message:'ZIP contains unsafe or duplicate entries. Check the delivery package.'};
  return {status:500,message:'The UAD ZIP could not be processed. Check History and the delivery package before uploading again.'};
}
