import { config } from './config.js';

export function passwordResetEmailConfigured() {
  return Boolean(config.resendApiKey && config.authEmailFrom);
}

// Never include provider response bodies in errors: they can echo the message,
// including the reset credential. Only the mail provider receives the link.
export async function sendPasswordResetEmail(email, resetLink, fetchImpl = fetch) {
  if (!passwordResetEmailConfigured()) throw new Error('Password reset email is not configured.');
  const url = new URL(resetLink);
  if (config.isProduction && url.protocol !== 'https:') {
    throw new Error('Password reset requires an HTTPS frontend URL.');
  }
  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: config.authEmailFrom,
        to: [email],
        subject: 'Reset your AppraisalIQ password',
        text: `Use this link to reset your AppraisalIQ password:\n\n${resetLink}\n\nThis link expires in 1 hour and can only be used once. If you did not request this, you can ignore this email.`,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Email delivery failed.');
  } catch {
    throw new Error('Password reset email delivery failed.');
  }
}

export async function sendVerificationEmail(email, verificationLink, fetchImpl = fetch) {
  if (!passwordResetEmailConfigured()) throw new Error('Email verification email is not configured.');
  const url = new URL(verificationLink);
  if (config.isProduction && url.protocol !== 'https:') {
    throw new Error('Email verification requires an HTTPS frontend URL.');
  }
  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: config.authEmailFrom,
        to: [email],
        subject: 'Verify your AppraisalIQ email',
        text: `Use this link to verify your AppraisalIQ email:\n\n${verificationLink}\n\nSign in to the same AppraisalIQ account before confirming. This link expires in 1 hour and can only be used once. If you did not request this, ignore this email.`,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Email delivery failed.');
  } catch {
    throw new Error('Email verification email delivery failed.');
  }
}
