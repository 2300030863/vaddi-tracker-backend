import { z } from 'zod';
import jwt from 'jsonwebtoken';
import { isDate, todayIST, PAYMENT_METHODS } from './shared.js';

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
export const notFound = (what) => new HttpError(404, `${what} not found`);

export function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || 'input'}: ${i.message}`);
  }
  return r.data;
}

export const id = z.string().regex(/^[a-f\d]{24}$/i, 'invalid id');
export const paramId = (req) => parse(z.object({ id }), req.params).id;
const text = (max) => z.string().trim().max(max).default('');
const date = z.string().refine(isDate, 'use a real date as YYYY-MM-DD').refine((d) => d >= '1950-01-01' && d <= '2200-12-31', 'date out of range');
const pastDate = date.refine((d) => d <= todayIST(), 'date cannot be in the future');
const amount = z.number().positive().max(1e11).multipleOf(0.01, 'at most 2 decimal places');

export const registerSchema = z.object({
  name: z.string().trim().min(1, 'Full name is required').max(80),
  email: z.string().trim().toLowerCase().email().max(120),
  mobile: z.string().trim().regex(/^(\+?\d[\d\s-]{6,16})?$/, 'invalid mobile number').default(''),
  dob: z.string().trim().refine((v) => !v || isDate(v), 'use YYYY-MM-DD').nullable().default(null),
  village: text(120),
  mandal: text(120),
  district: text(120),
  state: text(120),
  pinCode: z.string().trim().regex(/^(\d{6})?$/, 'PIN code must be 6 digits').default(''),
  password: z.string().min(8, 'at least 8 characters').max(72),
  securityPin: z.string().trim().regex(/^(\d{4}|\d{6})?$/, 'Security PIN must be 4 or 6 digits').default(''),
  otp: z.string().trim().regex(/^\d{6}$/, 'enter 6-digit OTP'),
});
export const loginSchema = z.object({ email: z.string().trim().toLowerCase().max(120), password: z.string().max(72) });
export const sendOtpSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(120),
  purpose: z.enum(['register', 'reset', 'change_password']),
});
export const verifyOtpSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(120),
  otp: z.string().trim().regex(/^\d{6}$/, 'enter 6-digit OTP'),
  purpose: z.enum(['register', 'reset', 'change_password']),
});
export const resetPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(120),
  otp: z.string().trim().regex(/^\d{6}$/, 'enter 6-digit OTP'),
  newPassword: z.string().min(8, 'at least 8 characters').max(72),
});
export const profileSchema = z.object({
  name: z.string().trim().min(1, 'Full name is required').max(80),
  mobile: z.string().trim().regex(/^(\+?\d[\d\s-]{6,16})?$/, 'invalid mobile number').default(''),
  dob: z.string().trim().refine((v) => !v || isDate(v), 'use YYYY-MM-DD').nullable().default(null),
  village: text(120),
  mandal: text(120),
  district: text(120),
  state: text(120),
  pinCode: z.string().trim().regex(/^(\d{6})?$/, 'PIN code must be 6 digits').default(''),
});
export const pinVerifySchema = z.object({
  pin: z.string().trim().regex(/^(\d{4}|\d{6})$/, 'Security PIN must be 4 or 6 digits'),
});
export const pinUpdateSchema = z.object({
  currentPassword: z.string().max(72),
  pin: z.string().trim().regex(/^(\d{4}|\d{6})?$/, 'Security PIN must be 4 or 6 digits').default(''),
});
export const passwordSchema = z.object({
  currentPassword: z.string().max(72),
  newPassword: z.string().min(8, 'at least 8 characters').max(72),
  otp: z.string().trim().regex(/^\d{6}$/, 'enter 6-digit OTP'),
});

export const personSchema = z.object({
  name: z.string().trim().min(1, 'name is required').max(80),
  mobile: z.string().trim().regex(/^(\+?\d[\d\s-]{6,16})?$/, 'invalid mobile number').default(''),
  address: text(300),
  notes: text(1000),
});

export const termsSchema = z.object({
  type: z.enum(['given', 'taken']),
  principal: amount,
  date: pastDate,
  dueDate: date.nullable().default(null),
  rateType: z.enum(['rupee', 'percentage']),
  ratePeriod: z.enum(['monthly', 'annual']),
  rate: z.number().min(0).max(1000),
  calculationType: z.enum(['simple', 'compound']),
  compounding: z.enum(['daily', 'monthly']).default('daily'),
  notes: text(1000),
})
  .refine((t) => t.rateType !== 'rupee' || t.ratePeriod === 'monthly', { path: ['ratePeriod'], message: 'rupee rates are always per month' })
  .refine((t) => !t.dueDate || t.dueDate >= t.date, { path: ['dueDate'], message: 'due date is before the transaction date' });

export const newTransactionSchema = z.object({ personId: id.optional(), person: personSchema.optional(), terms: termsSchema })
  .refine((v) => Boolean(v.personId) !== Boolean(v.person), { message: 'choose an existing person or enter a new one' });

export const paymentSchema = z.object({
  transactionId: id,
  amount,
  date: pastDate,
  method: z.enum(PAYMENT_METHODS),
  notes: text(500),
  allowExcess: z.boolean().default(false),
  excessNote: text(500),
});

export const restoreSchema = z.object({
  people: z.array(personSchema.extend({ _id: id })).max(2000),
  transactions: z.array(z.object({ _id: id, personId: id, code: z.string().regex(/^VT-\d{1,9}$/) }).passthrough()).max(5000),
  payments: z.array(z.object({
    transactionId: id, amount, date: pastDate, method: z.enum(PAYMENT_METHODS), notes: text(500), excessNote: text(500),
    seq: z.number().int().positive(), voidedAt: z.string().datetime().nullable().default(null),
  })).max(20000),
});

export function requireAuth({ config, models }) {
  return async (req, res, next) => {
    const token = req.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    let claims;
    try { claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }); }
    catch { throw new HttpError(401, 'Please sign in again'); }
    const user = await models.User.findOne({ _id: claims.sub }).lean();
    if (!user || user.tokenVersion !== claims.v) throw new HttpError(401, 'Please sign in again');
    req.userId = user._id;
    req.user = user;
    next();
  };
}
export const signToken = (config, user) => jwt.sign({ sub: String(user._id), v: user.tokenVersion }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
