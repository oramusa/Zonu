import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { createAnalysisRow, getAnalysis } from '../db.js';
import { analysisQueue } from '../queue.js';
import { requireAuth } from '../auth.js';
import { isValidPdfBuffer } from '../pdfValidation.js';

const upload = multer({ limits: { fileSize: config.maxFileSizeMb * 1024 * 1024 } });
export const analyzeRouter = Router();
analyzeRouter.use(requireAuth); // every route below requires a logged-in user

// POST /api/analyze — enqueue a single PDF for analysis. Returns immediately with an id.
analyzeRouter.post('/analyze', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    if (req.file.mimetype !== 'application/pdf') return res.status(400).json({ error: 'File must be a PDF' });
    // mimetype is client-supplied and trivially spoofable (a renamed .txt file can
    // claim application/pdf) — check the actual file signature before spending an
    // API call or queue slot on something that isn't really a PDF.
    if (!isValidPdfBuffer(req.file.buffer)) {
      return res.status(400).json({ error: 'File does not appear to be a valid PDF.' });
    }

    const userId = req.user.id;
    const analysisId = await createAnalysisRow({ userId, fileName: req.file.originalname });
    const base64Pdf = req.file.buffer.toString('base64');

    await analysisQueue.add('analyze', { analysisId, base64Pdf }, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    });

    res.json({ id: analysisId, status: 'pending' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/analyze/:id — poll for status/result
analyzeRouter.get('/analyze/:id', async (req, res) => {
  const row = await getAnalysis(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not your analysis' });
  res.json(row);
});