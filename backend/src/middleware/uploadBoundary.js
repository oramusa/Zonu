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
        return res.status(413).json({ error: `Upload exceeds the ${sizeMb} MB file size limit. Please use a smaller file.` });
      }
      return res.status(400).json({ error: 'Upload contains unsupported or too many multipart fields. Select one supported file.' });
    }
    // Busboy reports malformed multipart framing as ordinary Error objects,
    // not MulterError. Match only known parser errors; do not mask I/O or
    // database failures as invalid client input.
    if (['Multipart: Boundary not found', 'Unexpected end of form', 'Unexpected end of file', 'Malformed part header'].includes(err.message)) {
      return res.status(400).json({ error: 'Invalid or incomplete multipart upload. Select the file again.' });
    }
    next(err);
  });
}
