import { config } from './config.js';

export const SESSION_COOKIE = 'appraisal_session';

function cookieOptions() {
  return { httpOnly: true, secure: config.isProduction, sameSite: 'lax', path: '/api' };
}

export function setSessionCookie(res, token, expiresAtSeconds) {
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions(), expires: new Date(expiresAtSeconds * 1000),
  });
  res.set('Cache-Control', 'no-store');
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
  res.set('Cache-Control', 'no-store');
}

export function readSessionCookie(req) {
  const cookies = (req.headers.cookie || '').split(';');
  const matches = cookies.filter(part => part.trim().startsWith(`${SESSION_COOKIE}=`));
  if (matches.length !== 1) return null;
  try { return decodeURIComponent(matches[0].trim().slice(SESSION_COOKIE.length + 1)); }
  catch { return null; }
}

// Cookie authentication needs a CSRF check in addition to SameSite. Browser
// writes (including login) must originate from the configured frontend.
// Bearer-only API clients and signed webhooks do not rely on ambient cookies.
export function requireTrustedOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  const hasCookie = (req.headers.cookie || '').split(';')
    .some(part => part.trim().startsWith(`${SESSION_COOKIE}=`));
  if (origin && origin !== new URL(config.frontendUrl).origin) {
    return res.status(403).json({ error: 'Request origin is not allowed.' });
  }
  if (hasCookie && !origin) {
    return res.status(403).json({ error: 'Request origin is required.' });
  }
  next();
}
