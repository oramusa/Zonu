import { useState } from 'react';

export default function EmailVerification({ user, token, apiFetch, onVerified }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (user.emailVerified) return null;
  async function submit(confirm) {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await apiFetch(confirm ? '/auth/verify-email' : '/auth/request-email-verification', {
        method: 'POST', body: JSON.stringify(confirm ? { token } : {}),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Email verification failed.');
      setMessage(body.message);
      if (confirm) onVerified();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <section aria-label="Email verification" style={{ padding: 16, marginBottom: 18, border: '1px solid #D8DEE7', borderRadius: 6 }}>
    <strong>Verify your email to read reports shared with you</strong>
    <p>Your own reports remain available. Sign in to the account that requested the verification link.</p>
    {token ? <button disabled={busy} onClick={() => submit(true)}>Confirm email ownership</button> : null}
    <button disabled={busy} onClick={() => submit(false)}>{busy ? 'Please wait…' : 'Send verification email'}</button>
    {message ? <p role="status">{message}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
