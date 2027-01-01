// Keep API submissions bounded even while Redis is recovering. The worker's
// blocking connection deliberately keeps retrying independently.
export const PDF_QUEUE_SUBMISSION_TIMEOUT_MS = 6000;

export async function submitQueueJob(queue, connection, name, data, options, timeoutMs = PDF_QUEUE_SUBMISSION_TIMEOUT_MS) {
  if (connection.status !== 'ready') throw new Error('Queue connection is not ready.');
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Queue acknowledgement timed out.')), timeoutMs);
    });
    // Redis may have accepted the command before an acknowledgement was lost.
    // The caller must treat a timeout as uncertain, not as a cancelled job.
    return await Promise.race([queue.add(name, data, options), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
