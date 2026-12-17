import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError, parse, registerSchema, loginSchema, sendOtpSchema, verifyOtpSchema, resetPasswordSchema, profileSchema, passwordSchema, pinVerifySchema, pinUpdateSchema, signToken } from '../http.js';
import { sendOtpEmail } from '../email.js';

const publicUser = (u) => ({
  id: String(u._id),
  name: u.name,
  email: u.email,
  mobile: u.mobile ?? '',
  dob: u.dob ?? null,
  village: u.village ?? '',
  mandal: u.mandal ?? '',
  district: u.district ?? '',
  state: u.state ?? '',
  pinCode: u.pinCode ?? '',
  emailVerified: Boolean(u.emailVerified ?? true),
  hasSecurityPin: Boolean(u.securityPinHash),
});
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);
const hashOtp = (otp) => crypto.createHash('sha256').update(otp).digest('hex');
const OTP_TTL_MS = 5 * 60_000;
const RESEND_COOLDOWN_MS = 60_000;

async function checkOtp(OtpToken, email, purpose, otp, { consume = false, requireVerified = false } = {}) {
  const rec = await OtpToken.findOne({ email, purpose }).lean();
  if (!rec || new Date(rec.expiresAt).getTime() < Date.now()) {
    throw new HttpError(400, 'OTP expired or not found. Please request a new one.');
  }
  if (rec.attempts >= 5) {
    throw new HttpError(429, 'Too many wrong OTP attempts. Please request a new OTP.');
  }
  if (requireVerified && !rec.verified) {
    throw new HttpError(400, 'Please verify your email OTP before creating your account.');
  }
  if (rec.otpHash !== hashOtp(otp)) {
    await OtpToken.updateOne({ _id: rec._id }, { $inc: { attempts: 1 } });
    throw new HttpError(400, 'Invalid OTP code');
  }
  if (consume) await OtpToken.deleteMany({ email, purpose });
  else await OtpToken.updateOne({ _id: rec._id }, { $set: { verified: true } });
}

export function authRoutes({ config, models }, auth) {
  const r = Router();
  const { User, OtpToken } = models;
  const session = (user) => ({ token: signToken(config, user), user: publicUser(user) });

  r.post('/send-otp', async (req, res) => {
    const { email, purpose } = parse(sendOtpSchema, req.body);
    const existing = await User.findOne({ email }).lean();
    if (purpose === 'register' && existing) throw new HttpError(409, 'An account with this email already exists');
    if (purpose === 'change_password' && !existing) throw new HttpError(404, 'Account not found');
    if (purpose === 'reset' && !existing) {
      return res.json({ ok: true, message: 'If an account exists for this email, an OTP has been sent.' });
    }
    const prev = await OtpToken.findOne({ email, purpose }).lean();
    if (prev && prev.createdAt) {
      const elapsed = Date.now() - new Date(prev.createdAt).getTime();
      if (elapsed < RESEND_COOLDOWN_MS) {
        const wait = Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000);
        throw new HttpError(429, `Please wait ${wait}s before requesting a new OTP.`);
      }
    }
    const otp = String(crypto.randomInt(100000, 999999));
    await OtpToken.deleteMany({ email, purpose });
    await OtpToken.create({
      email,
      purpose,
      otpHash: hashOtp(otp),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });
    const sentViaBrevo = await sendOtpEmail(config, { to: email, otp, purpose });
    if (!config.production && !sentViaBrevo) console.log(`[VaddiTrack OTP] ${purpose} for ${email}: ${otp}`);
    res.json({
      ok: true,
      message: 'Verification OTP sent to your email (expires in 5 minutes)',
      ...(!config.production && !sentViaBrevo ? { devOtp: otp } : {}),
    });
  });

  r.post('/verify-otp', async (req, res) => {
    const { email, otp, purpose } = parse(verifyOtpSchema, req.body);
    await checkOtp(OtpToken, email, purpose, otp, { consume: false });
    res.json({ ok: true, message: 'Email verified successfully' });
  });

  r.post('/reset-password', async (req, res) => {
    const { email, otp, newPassword } = parse(resetPasswordSchema, req.body);
    await checkOtp(OtpToken, email, 'reset', otp, { consume: true, requireVerified: true });
    const user = await User.findOne({ email }).lean();
    if (!user) throw new HttpError(404, 'Account not found');
    const tokenVersion = (user.tokenVersion ?? 0) + 1;
    await User.updateOne(
      { _id: user._id },
      { $set: { passwordHash: await bcrypt.hash(newPassword, 12), tokenVersion } },
    );
    res.json({ ok: true, message: 'Password reset successfully. You can now sign in.' });
  });

  r.post('/register', async (req, res) => {
    const { name, email, mobile, dob, village, mandal, district, state, pinCode, password, securityPin, otp } = parse(registerSchema, req.body);
    if (await User.findOne({ email }).lean()) throw new HttpError(409, 'An account with this email already exists');
    await checkOtp(OtpToken, email, 'register', otp, { consume: true, requireVerified: true });
    const user = await User.create({
      name,
      email,
      mobile,
      dob: dob || null,
      village,
      mandal,
      district,
      state,
      pinCode,
      passwordHash: await bcrypt.hash(password, 12),
      securityPinHash: securityPin ? await bcrypt.hash(securityPin, 10) : null,
      emailVerified: true,
    });
    res.status(201).json(session(user));
  });

  r.post('/login', async (req, res) => {
    const { email, password } = parse(loginSchema, req.body);
    const user = await User.findOne({ email }).lean();
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Wrong email or password');
    res.json(session(user));
  });

  r.get('/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));

  r.put('/me', auth, async (req, res) => {
    const data = parse(profileSchema, req.body);
    await User.updateOne({ _id: req.userId }, { $set: data });
    res.json({ user: publicUser({ ...req.user, ...data }) });
  });

  r.post('/pin/verify', auth, async (req, res) => {
    const { pin } = parse(pinVerifySchema, req.body);
    if (!req.user.securityPinHash) throw new HttpError(400, 'Security PIN is not set');
    if (!(await bcrypt.compare(pin, req.user.securityPinHash))) throw new HttpError(401, 'Wrong Security PIN');
    res.json({ ok: true });
  });

  r.put('/pin', auth, async (req, res) => {
    const { currentPassword, pin } = parse(pinUpdateSchema, req.body);
    if (!(await bcrypt.compare(currentPassword, req.user.passwordHash))) throw new HttpError(400, 'Current password is wrong');
    const securityPinHash = pin ? await bcrypt.hash(pin, 10) : null;
    await User.updateOne({ _id: req.userId }, { $set: { securityPinHash } });
    res.json({ user: publicUser({ ...req.user, securityPinHash }) });
  });

  // Changing the password requires verified email OTP and signs out every other device.
  r.put('/password', auth, async (req, res) => {
    const { currentPassword, newPassword, otp } = parse(passwordSchema, req.body);
    if (!(await bcrypt.compare(currentPassword, req.user.passwordHash))) throw new HttpError(400, 'Current password is wrong');
    await checkOtp(OtpToken, req.user.email, 'change_password', otp, { consume: true, requireVerified: true });
    const tokenVersion = req.user.tokenVersion + 1;
    await User.updateOne({ _id: req.userId }, { $set: { passwordHash: await bcrypt.hash(newPassword, 12), tokenVersion } });
    res.json(session({ ...req.user, tokenVersion }));
  });
  return r;
}
