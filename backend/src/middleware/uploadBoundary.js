// Report upload errors must be actionable without leaking source filenames or
// temporary paths. Multer removes partially written files before its callback.
import multer from 'multer';

export function uploadBoundary(middleware, sizeMb) {
  return (req, res, next) => middleware(req, res, err => {
    if (!err) return next();
    if (err.code === 'BULK_PDF_DISABLED') {
      return res.status(503).json({ error: 'Local bulk PDF extraction is not yet available. Use Single Upload or Batch Mode. Hosted AI is disabled. No upload allowance was consumed.' });
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: `Upload exceeds the ${sizeMb} MB file size limit. Please split the bundle or use a smaller file.` });
      }
      return res.status(400).json({ error: 'Upload contains unsupported or too many multipart fields. Select one supported file.' });
    }
    next(err);
  });
}
