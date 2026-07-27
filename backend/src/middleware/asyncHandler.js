// backend/src/middleware/asyncHandler.js
//
// Wraps async route handlers — anything thrown/rejected inside is routed
// to next(err) automatically, so the central errorHandler (errorHandler.js)
// catches it. Express 4 does not auto-catch rejections from async functions,
// so without this wrapper an unhandled rejection silently disappears (the
// request hangs with no response, or in the worst case crashes the process).
export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
