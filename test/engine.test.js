import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeState, daysBetween, addMonths, todayIST, isDate, formatINR } from '../src/shared.js';

// ---- independent reference: exact BigInt fractions, no decimal.js, no engine code ----
const toFrac = (v) => {
  const [i, f = ''] = String(v).split('.');
  return [BigInt(i + f), 10n ** BigInt(f.length)];
};
/** round(n/d) to paise, half up */
const paise = (n, d) => Number((n * 200n + d) / (2n * d)) / 100;
function refSimple(P, annual, days) {
  const [pn, pd] = toFrac(P), [rn, rd] = toFrac(annual);
  return paise(pn * rn * BigInt(days), pd * rd * 36500n);
}
function refCompound(P, annual, periods, perYear) {
  const [pn, pd] = toFrac(P), [rn, rd] = toFrac(annual);
  const base = rd * perYear;
  return paise(pn * ((base + rn) ** BigInt(periods) - base ** BigInt(periods)), pd * base ** BigInt(periods));
}

const rupee = (principal, rate, extra = {}) => ({ principal, rate, date: '2025-01-01', rateType: 'rupee', ratePeriod: 'monthly', calculationType: 'simple', compounding: 'daily', ...extra });
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const after = (terms, days, payments) => computeState(terms, payments, plus(terms.date, days));

test('₹10,000 at ₹2 per ₹100 for 30 days', () => {
  const s = after(rupee(10000, 2), 30);
  assert.equal(s.interestAccrued, 197.26);
  assert.equal(s.interestAccrued, refSimple(10000, 24, 30));
  assert.equal(s.totalOutstanding, 10197.26);
});
test('₹1,00,000 at ₹2 for 365 days is exactly ₹24,000', () => {
  assert.equal(after(rupee(100000, 2), 365).interestAccrued, 24000);
});
test('₹50,000 at 12% annual for 180 days', () => {
  const s = after(rupee(50000, 12, { rateType: 'percentage', ratePeriod: 'annual' }), 180);
  assert.equal(s.interestAccrued, 2958.9);
  assert.equal(s.interestAccrued, refSimple(50000, 12, 180));
});
test('monthly and annual percentages are never confused', () => {
  const m = after(rupee(1000, 2, { rateType: 'percentage' }), 365);
  const a = after(rupee(1000, 2, { rateType: 'percentage', ratePeriod: 'annual' }), 365);
  assert.deepEqual([m.interestAccrued, a.interestAccrued], [240, 20]);
});
test('one day, zero days, zero rate', () => {
  assert.equal(after(rupee(10000, 2), 1).interestAccrued, 6.58);
  assert.equal(after(rupee(10000, 2), 0).interestAccrued, 0);
  assert.equal(after(rupee(10000, 0), 500).totalOutstanding, 10000);
});
test('decimal rates and large principals match exact arithmetic', () => {
  for (const [P, M, d] of [[12345.67, 1.25, 97], [999999999.99, 0.75, 1234], [250000, 2.35, 3650]]) {
    assert.equal(after(rupee(P, M), d).interestAccrued, refSimple(P, (M * 12).toFixed(2), d));
  }
});
test('daily compound interest', () => {
  for (const d of [1, 30, 365, 730]) {
    const s = after(rupee(100000, 2, { calculationType: 'compound' }), d);
    assert.equal(s.interestAccrued, refCompound(100000, 24, d, 36500n));
  }
});
test('monthly compound interest uses actual days over 365', () => {
  const t = rupee(100000, 2, { calculationType: 'compound', compounding: 'monthly' });
  // Jan 2025 has 31 days: 100000 × 24 × 31 / 36500
  assert.equal(computeState(t, [], '2025-02-01').interestAccrued, 2038.36);
  const lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const num = lengths.reduce((n, d) => n * BigInt(36500 + 24 * d), 1n);
  const den = 36500n ** 12n;
  assert.equal(computeState(t, [], '2026-01-01').interestAccrued, paise(100000n * (num - den), den));
});
test('a tiny repayment in mid-month does not change the rest of the interest', () => {
  const t = rupee(100000, 2, { calculationType: 'compound', compounding: 'monthly' });
  for (const [date, end] of [['2025-01-16', '2025-02-01'], ['2025-02-15', '2025-03-01']]) {
    const plain = computeState(t, [], end).interestAccrued;
    const paid = computeState(t, [{ id: 'a', amount: 0.01, date }], end).interestAccrued;
    assert.ok(Math.abs(paid - plain) <= 0.01, `${date}: ${paid} vs ${plain}`);
  }
});
test('simple <= monthly compound <= daily compound', () => {
  for (const d of [1, 31, 90, 400, 1500]) {
    const [s, m, dd] = [{}, { calculationType: 'compound', compounding: 'monthly' }, { calculationType: 'compound' }]
      .map((extra) => after(rupee(100000, 2, extra), d).interestAccrued);
    assert.ok(s <= m && m <= dd, `${d} days: ${s} ${m} ${dd}`);
  }
});

// Second, independent implementation: walk one day at a time in ordinary floating point.
function dayByDay(t, payments, end) {
  const R = t.rate * 12;
  let principal = t.principal, added = 0, pending = 0, month = 1;
  for (let day = t.date; day < end;) {
    const base = t.calculationType === 'simple' ? principal : t.compounding === 'daily' ? principal + added + pending : principal + added;
    pending += (base * R) / 36500;
    day = plus(day, 1);
    if (t.compounding === 'monthly' && t.calculationType === 'compound' && day === addMonths(t.date, month)) { added += pending; pending = 0; month += 1; }
    for (const p of payments.filter((x) => x.date === day)) {
      let left = p.amount;
      for (const part of ['added', 'pending', 'principal']) {
        const owed = part === 'added' ? added : part === 'pending' ? pending : principal;
        const used = Math.min(left, owed);
        left -= used;
        if (part === 'added') added -= used; else if (part === 'pending') pending -= used; else principal -= used;
      }
    }
  }
  return principal + added + pending;
}
test('300 random repayment schedules agree with a day-by-day calculation', () => {
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 300; i += 1) {
    const extra = [{}, { calculationType: 'compound' }, { calculationType: 'compound', compounding: 'monthly' }][i % 3];
    const t = rupee(1000 + rand(500000), [0.5, 1.25, 2, 3, 10][rand(5)], { date: plus('2023-12-25', rand(400)), ...extra });
    const length = 1 + rand(800);
    const payments = Array.from({ length: rand(5) }, (_, j) => ({ id: `p${j}`, seq: j, date: plus(t.date, 1 + rand(length)), amount: 1 + rand(t.principal) / 2 }));
    const end = plus(t.date, length);
    const got = computeState(t, payments, end).totalOutstanding;
    const want = dayByDay(t, [...payments].sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq), end);
    assert.ok(Math.abs(got - want) <= 0.02, `case ${i}: ${got} vs ${want}`);
  }
});
test('partial repayment pays interest first; later interest is on the reduced principal', () => {
  const s = after(rupee(10000, 2), 60, [{ id: 'a', amount: 5000, date: '2025-01-31' }]);
  const e = s.entries[1];
  assert.equal(e.interestAllocation, 197.26);
  assert.equal(e.principalAllocation, 4802.74);
  assert.equal(s.principalOutstanding, 5197.26);
  assert.equal(s.interestOutstanding, 102.52); // 5197.2603 × 24 × 30 / 36500
  assert.equal(s.status, 'Partially Paid');
});
test('a payment smaller than the interest leaves principal untouched', () => {
  const s = after(rupee(10000, 2), 30, [{ id: 'a', amount: 100, date: '2025-01-31' }]);
  assert.deepEqual([s.principalOutstanding, s.interestOutstanding], [10000, 97.26]);
});
test('paying the displayed amount closes the account and stops interest', () => {
  const s = after(rupee(10000, 2), 400, [{ id: 'a', amount: 10197.26, date: '2025-01-31' }]);
  assert.deepEqual([s.status, s.totalOutstanding, s.interestAccrued, s.days], ['Fully Paid', 0, 197.26, 30]);
});
test('multiple repayments reconcile', () => {
  const pays = [['2025-02-01', 3000], ['2025-03-01', 3000], ['2025-04-01', 2000]].map(([date, amount], i) => ({ id: `p${i}`, date, amount, seq: i }));
  for (const extra of [{}, { calculationType: 'compound' }, { calculationType: 'compound', compounding: 'monthly' }]) {
    const s = computeState(rupee(10000, 2, extra), [...pays].reverse(), '2025-05-01');
    assert.equal(s.totalPaid, 8000);
    assert.ok(Math.abs(10000 + s.interestAccrued - s.totalPaid - s.totalOutstanding) <= 0.01);
  }
});
test('overpayment is reported as excess, never as negative balance', () => {
  const s = after(rupee(1000, 0), 10, [{ id: 'a', amount: 1500, date: '2025-01-05' }]);
  assert.deepEqual([s.totalOutstanding, s.excessPaid], [0, 500]);
});
test('historical and leap-year dates use actual days over a 365-day year', () => {
  assert.equal(daysBetween('2024-02-28', '2024-03-01'), 2);
  assert.equal(daysBetween('2025-02-28', '2025-03-01'), 1);
  assert.equal(daysBetween('2024-01-01', '2025-01-01'), 366);
  assert.equal(computeState(rupee(100000, 2, { date: '2024-01-01' }), [], '2025-01-01').interestAccrued, refSimple(100000, 24, 366));
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2024-01-31', 2), '2024-03-31');
});
test('overdue, Indian date and Indian number format', () => {
  assert.equal(after(rupee(100, 1, { dueDate: '2025-01-10' }), 20).status, 'Overdue');
  assert.equal(todayIST(new Date('2026-03-31T19:00:00Z')), '2026-04-01');
  assert.equal(isDate('2025-02-29'), false);
  assert.equal(formatINR(12345678.9), '₹1,23,45,678.90');
});
