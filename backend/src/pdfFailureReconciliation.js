// The analysis UUID is the queue job ID for newly submitted PDFs. Checking
// queue state rather than loading job data avoids reading raw PDF payloads.
export const PDF_TERMINAL_FAILURE = 'PDF analysis could not be completed after processing interruptions. No hosted AI was used.';

export async function reconcileTerminalPdfJob(queue, job, markFailed) {
  if (!job || !['analyze','analyze-reference'].includes(job.name) || typeof job.id !== 'string' ||
      typeof job.data?.analysisId !== 'string') return false;
  if (job.name === 'analyze-reference' && job.id !== job.data.analysisId) return false;
  if (await queue.getJobState(job.id) !== 'failed') return false;
  return markFailed(job.data.analysisId, PDF_TERMINAL_FAILURE);
}

// Bound each sweep and rotate by UUID so older unresolved rows cannot
// indefinitely starve the rest. A missed event is repaired by a later sweep.
// Unknown/missing jobs are deliberately not treated as failed: the same
// table also contains synchronous UAD and uncertain submissions.
export function createPdfFailureSweep({ listCandidates, getState, markFailed, batchSize = 25 }) {
  let cursor = null;
  let running = false;
  return async function sweep() {
    if (running) return { checked: 0, updated: 0, busy: true };
    running = true;
    try {
      const candidates = await listCandidates(cursor, batchSize);
      let updated = 0;
      for (const { id } of candidates) {
        if (await getState(id) === 'failed' && await markFailed(id, PDF_TERMINAL_FAILURE)) updated++;
        cursor = id;
      }
      if (candidates.length < batchSize) cursor = null;
      return { checked: candidates.length, updated, busy: false };
    } finally {
      running = false;
    }
  };
}
