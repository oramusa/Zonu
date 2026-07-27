// backend/src/middleware/errorHandler.js
//
// Central error handler — must be mounted in server.js AFTER all routes.
// Express recognizes this as error-handling middleware by its 4-parameter
// signature (err, req, res, next).
export function errorHandler(err, req, res, next) {
  // If a response has already been sent (e.g. mid-stream), defer to
  // Express's default handler — calling res.json() a second time crashes.
  if (res.headersSent) {
    return next(err);
  }

  console.error(`[${new Date().toISOString()}] ${req.method} ${req.path} —`, err);

  const status = err.status || err.statusCode || 500;

  // Known/expected errors (status < 500) are generally safe to show as-is
  // (e.g. "Invalid credentials"). For 500s, return a generic message —
  // don't leak err.message (could contain internals: DB errors, file
  // paths, etc.) to the client.
  const clientMessage = status < 500
    ? err.message
    : 'An unexpected error occurred. Please try again.';

  res.status(status).json({ error: clientMessage });
}
