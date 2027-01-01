// This audit is advisory only. A terminal queue state is not proof that a
// user's report reached a safe terminal database state. Never load job data
// (which may contain an original PDF) or return identifiers in audit output.
export const FAILED_PDF_RETENTION_SECONDS = 24 * 60 * 60;
export const RETENTION_AUDIT_BATCH_SIZE = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function auditPdfRetention({ listTerminal, getReportMetadata, now = Date.now() }) {
  if (!Number.isFinite(now)) throw new TypeError('Invalid audit time.');
  const result = {};
  for (const state of ['completed', 'failed']) {
    const { total, entries } = await listTerminal(state, RETENTION_AUDIT_BATCH_SIZE);
    if (entries.length > RETENTION_AUDIT_BATCH_SIZE) throw new Error('Audit batch exceeds limit.');
    const counts = { total, sampled: entries.length, withinRetention: 0, legacyOrUnknownId: 0,
      unresolvedReport: 0, inconsistentMetadata: 0, terminalCandidates: 0 };
    for (const { id, finishedAt } of entries) {
      if (!Number.isFinite(finishedAt) || finishedAt <= 0 || finishedAt > now) {
        counts.inconsistentMetadata++;
        continue;
      }
      if (state === 'failed' && now - finishedAt < FAILED_PDF_RETENTION_SECONDS * 1000) {
        counts.withinRetention++;
        continue;
      }
      if (!UUID.test(id)) {
        counts.legacyOrUnknownId++;
        continue;
      }
      const row = await getReportMetadata(id);
      if (!row) {
        counts.unresolvedReport++;
        continue;
      }
      const saved = row.status === 'done' && row.hasResult && row.hasCompletion && !row.hasError;
      const failed = row.status === 'error' && !row.hasResult && row.hasCompletion && row.hasError && !row.hasScoreOrRecommendation;
      if (saved || (state === 'failed' && failed)) counts.terminalCandidates++;
      else counts.unresolvedReport++;
    }
    result[state] = counts;
  }
  return result;
}

// Read only the two terminal sorted sets, not BullMQ hashes or payloads.
// The result is a bounded sample, not a full inventory or permission to delete.
export function createRetentionReaders(redis, db, queuePrefix = 'bull:appraisal-analysis') {
  return {
    async listTerminal(state, limit) {
      if (!['completed', 'failed'].includes(state) || limit !== RETENTION_AUDIT_BATCH_SIZE) {
        throw new Error('Unsupported retention audit scope.');
      }
      const key = queuePrefix + ':' + state;
      const response = await redis.multi().zcard(key).zrange(key, 0, limit - 1, 'WITHSCORES').exec();
      if (!response || response.some(([error]) => error)) throw new Error('Retention metadata unavailable.');
      const [[, total], [, flat]] = response;
      const entries = [];
      for (let i = 0; i < flat.length; i += 2) entries.push({ id: flat[i], finishedAt: Number(flat[i + 1]) });
      return { total, entries };
    },
    async getReportMetadata(id) {
      const { rows } = await db.query(
        `SELECT status, result_json IS NOT NULL AS "hasResult",
          completed_at IS NOT NULL AS "hasCompletion", error_message IS NOT NULL AS "hasError",
          (quality_score IS NOT NULL OR recommendation IS NOT NULL) AS "hasScoreOrRecommendation"
         FROM analyses WHERE id = $1`, [id]);
      return rows[0];
    },
  };
}
