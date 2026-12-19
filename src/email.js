import { HttpError } from './http.js';

export async function sendOtpEmail(config, { to, otp, purpose }) {
  if (!config.brevoApiKey) return false;

  const isReset = purpose === 'reset';
  const isChange = purpose === 'change_password';
  const subject = isReset
    ? 'VaddiTrack Password Reset OTP'
    : isChange
      ? 'VaddiTrack Password Change OTP'
      : 'Verify your VaddiTrack email';
  const heading = isReset
    ? 'Reset your password'
    : isChange
      ? 'Confirm password change'
      : 'Verify your email address';
  const intro = isReset
    ? 'Use the 6-digit code below to reset your VaddiTrack password.'
    : isChange
      ? 'Use the 6-digit code below to confirm changing your VaddiTrack password.'
      : 'Use the 6-digit code below to complete your VaddiTrack registration.';

  const htmlContent = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#f8fafc;border-radius:16px;border:1px solid #e2e8f0">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:20px">
        <span style="display:inline-block;width:36px;height:36px;line-height:36px;text-align:center;border-radius:10px;background:#059669;color:#fff;font-weight:800;font-size:18px">₹</span>
        <span style="font-size:18px;font-weight:800;color:#0b2a4a">VaddiTrack</span>
      </div>
      <h2 style="margin:0 0 8px;color:#0b2a4a;font-size:20px">${heading}</h2>
      <p style="margin:0 0 20px;color:#475569;font-size:14px;line-height:1.5">${intro}</p>
      <div style="background:#ffffff;border:1px solid #cbd5e1;border-radius:12px;padding:18px;text-align:center;margin-bottom:20px">
        <div style="font-size:30px;font-weight:800;letter-spacing:8px;color:#059669">${otp}</div>
      </div>
      <p style="margin:0;color:#64748b;font-size:12px">This code expires in <strong>5 minutes</strong>. If you didn&apos;t request this, you can safely ignore this email.</p>
    </div>
  `;

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'api-key': config.brevoApiKey,
    },
    body: JSON.stringify({
      sender: { name: config.brevoSenderName, email: config.brevoSenderEmail },
      to: [{ email: to }],
      subject,
      htmlContent,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Brevo email error:', res.status, data);
    throw new HttpError(502, data.message || 'Failed to send OTP email via Brevo');
  }
  console.log('Brevo OTP email accepted:', { to, purpose, messageId: data.messageId });
  return true;
}
