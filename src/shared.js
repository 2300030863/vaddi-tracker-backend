// VaddiTrack financial engine. Pure functions, no I/O: used by the server, the web
// client and (later) a mobile app, so every screen computes interest the same way.
import Decimal from 'decimal.js';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const HALF_PAISA = new D('0.005');
const DAY_MS = 86_400_000;

export const RUPEE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4, 5, 6, 8, 10];
export const PERCENT_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 18, 24];
export const PAYMENT_METHODS = ['Cash', 'UPI', 'Bank Transfer', 'Other'];

// ---------- calendar dates (always 'YYYY-MM-DD', no time-of-day, no timezone drift) ----------
export function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}
export function todayIST(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
/** Actual calendar days from `from` to `to`; the transaction date itself is not counted twice. */
export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}
/** k months after `date`, clamped to month end (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date, k) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + k + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + k, Math.min(d, last))).toISOString().slice(0, 10);
}

// ---------- formatting ----------
export const round2 = (v) => new D(v).toDecimalPlaces(2).toNumber();
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const formatINR = (v) => inr.format(Number(v) || 0);

export function annualRate({ rateType, ratePeriod, rate }) {
  const monthly = rateType === 'rupee' || ratePeriod === 'monthly';
  return new D(rate).times(monthly ? 12 : 1);
}
export function describeRate(t) {
  if (t.rateType === 'rupee') return `₹${t.rate} per ₹100 per month`;
  return `${t.rate}% per ${t.ratePeriod === 'monthly' ? 'month' : 'year'}`;
}
export function describeMethod(t) {
  if (t.calculationType === 'simple') return 'Simple interest';
  return `Compound interest (${t.compounding} compounding)`;
}

// ---------- accrual ----------
// acc = { principal, capitalised, pending }  (interest owed = capitalised + pending)
function accrue(acc, terms, R, from, to) {
  if (to <= from || acc.principal.plus(acc.capitalised).plus(acc.pending).lte(0)) return;
  const perDay = R.div(36500); // 365-day year, always

  if (terms.calculationType === 'simple') {
    acc.pending = acc.pending.plus(acc.principal.times(perDay).times(daysBetween(from, to)));
    return;
  }
  if (terms.compounding === 'daily') {
    const base = acc.principal.plus(acc.capitalised).plus(acc.pending);
    const growth = new D(1).plus(perDay).pow(daysBetween(from, to)).minus(1);
    acc.pending = acc.pending.plus(base.times(growth));
    return;
  }
  // Monthly compounding: interest builds day by day at R/36500 (the same 365-day basis as
  // every other method) and is added to the balance on each monthly anniversary.
  // A repayment in mid-month therefore splits the month without changing its total.
  let k = 0;
  while (addMonths(terms.date, k + 1) <= from) k += 1;
  let a = from;
  while (a < to) {
    const cycleEnd = addMonths(terms.date, k + 1);
    const b = cycleEnd < to ? cycleEnd : to;
    const base = acc.principal.plus(acc.capitalised);
    acc.pending = acc.pending.plus(base.times(perDay).times(daysBetween(a, b)));
    if (b === cycleEnd) {
      acc.capitalised = acc.capitalised.plus(acc.pending);
      acc.pending = new D(0);
      k += 1;
    }
    a = b;
  }
}

/**
 * Replays a transaction and its repayments up to `asOf`.
 * terms: { principal, date, rateType, ratePeriod, rate, calculationType, compounding, dueDate? }
 * payments: [{ id, amount, date, seq? }]
 * Each payment clears accrued interest first, then principal.
 * Full precision is kept throughout; only the returned figures are rounded to paise.
 */
export function computeState(terms, payments = [], asOf = todayIST()) {
  const R = annualRate(terms);
  const acc = { principal: new D(terms.principal), capitalised: new D(0), pending: new D(0) };
  const owedInterest = () => acc.capitalised.plus(acc.pending);
  const sorted = payments
    .filter((p) => p.date >= terms.date && p.date <= asOf)
    .sort((x, y) => x.date.localeCompare(y.date) || (x.seq ?? 0) - (y.seq ?? 0));

  let cursor = terms.date;
  let accrued = new D(0), interestPaid = new D(0), principalPaid = new D(0), excess = new D(0);
  let closedOn = null;
  const entries = [{ type: 'disbursement', date: terms.date, amount: round2(terms.principal), interestAccrued: 0, principalAfter: round2(terms.principal), interestAfter: 0 }];

  const advance = (to) => {
    const before = owedInterest();
    accrue(acc, terms, R, cursor, to);
    cursor = to;
    const added = owedInterest().minus(before);
    accrued = accrued.plus(added);
    return added;
  };

  for (const p of sorted) {
    const added = advance(p.date);
    let left = new D(p.amount);

    const toInterest = D.min(left, owedInterest());
    const fromCapitalised = D.min(toInterest, acc.capitalised);
    acc.capitalised = acc.capitalised.minus(fromCapitalised);
    acc.pending = acc.pending.minus(toInterest.minus(fromCapitalised));
    left = left.minus(toInterest);

    const toPrincipal = D.min(left, acc.principal);
    acc.principal = acc.principal.minus(toPrincipal);
    left = left.minus(toPrincipal);

    // Sub-paisa residue cannot be paid by anyone, so settle it.
    if (acc.principal.plus(owedInterest()).lt(HALF_PAISA)) {
      acc.principal = new D(0);
      acc.capitalised = new D(0);
      acc.pending = new D(0);
      closedOn ??= p.date;
    }
    const extra = left.gte(HALF_PAISA) ? left : new D(0);
    interestPaid = interestPaid.plus(toInterest);
    principalPaid = principalPaid.plus(toPrincipal);
    excess = excess.plus(extra);

    // Displayed parts always add up to the amount actually paid.
    const interestShown = round2(toInterest);
    const extraShown = round2(extra);
    entries.push({
      type: 'payment', paymentId: p.id, date: p.date, amount: round2(p.amount),
      interestAccrued: round2(added),
      interestAllocation: interestShown,
      principalAllocation: round2(new D(p.amount).minus(interestShown).minus(extraShown)),
      excessAmount: extraShown,
      principalAfter: round2(acc.principal),
      interestAfter: round2(owedInterest()),
    });
  }
  advance(asOf > cursor ? asOf : cursor);

  const principalOutstanding = round2(acc.principal);
  const interestOutstanding = round2(owedInterest());
  const totalOutstanding = round2(acc.principal.plus(owedInterest()));
  const totalPaid = sorted.reduce((s, p) => s.plus(p.amount), new D(0));

  let status = sorted.length ? 'Partially Paid' : 'Active';
  if (closedOn) status = 'Fully Paid';
  else if (terms.dueDate && terms.dueDate < asOf) status = 'Overdue';

  return {
    asOf,
    days: Math.max(0, daysBetween(terms.date, closedOn ?? asOf)),
    annualRate: R.toNumber(),
    principalOutstanding,
    interestOutstanding,
    totalOutstanding,
    interestAccrued: round2(accrued),
    interestPaid: round2(interestPaid),
    principalPaid: round2(principalPaid),
    totalPaid: round2(totalPaid),
    excessPaid: round2(excess),
    lastPaymentDate: sorted.at(-1)?.date ?? null,
    closedOn,
    status,
    entries,
  };
}

/** Human-readable working for the calculator page. */
export function formulaSteps(terms, asOf) {
  const s = computeState(terms, [], asOf);
  const R = annualRate(terms).toNumber();
  const P = formatINR(terms.principal);
  const lines = [`D = ${s.days} days (${terms.date} to ${asOf})`];
  if (R !== Number(terms.rate)) lines.push(`Annual nominal rate R = ${terms.rate} × 12 = ${R}%`);
  else lines.push(`Annual rate R = ${R}%`);
  if (terms.calculationType === 'simple') {
    if (terms.rateType === 'rupee') lines.push(`SI = P × M × 12 × D / (100 × 365) = ${P} × ${terms.rate} × 12 × ${s.days} / 36500`);
    else lines.push(`SI = P × R × D / (100 × 365) = ${P} × ${R} × ${s.days} / 36500`);
  } else if (terms.compounding === 'daily') {
    lines.push(`A = P × (1 + R / 36500)^D = ${P} × (1 + ${R} / 36500)^${s.days}`);
  } else {
    let n = 0;
    while (addMonths(terms.date, n + 1) <= asOf) n += 1;
    const rest = daysBetween(addMonths(terms.date, n), asOf);
    lines.push(`Balance on each monthly date = previous balance × (1 + R × days in that month / 36500)`);
    lines.push(`${n} complete months, then ${rest} remaining days at ${R} / 36500 per day`);
  }
  lines.push(`Interest = ${formatINR(s.interestAccrued)}`);
  lines.push(`Final amount = ${P} + ${formatINR(s.interestAccrued)} = ${formatINR(s.totalOutstanding)}`);
  return lines;
}
