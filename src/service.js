// All reads are scoped by userId, so one user can never load another user's records.
import { computeState, todayIST, round2 } from './shared.js';
import { HttpError, notFound } from './http.js';

export const byId = (list) => new Map(list.map((x) => [String(x._id), x]));
const forEngine = (p) => ({ id: p._id, amount: p.amount, date: p.date, seq: p.seq });

export async function loadBook({ Person, Transaction, Payment }, userId) {
  const [people, transactions, payments] = await Promise.all([
    Person.find({ userId }).sort({ name: 1 }).lean(),
    Transaction.find({ userId }).sort({ date: -1 }).lean(),
    Payment.find({ userId, voidedAt: null }).sort({ date: 1, seq: 1 }).lean(),
  ]);
  const names = byId(people);
  const paid = new Map();
  for (const p of payments) {
    const k = String(p.transactionId);
    if (!paid.has(k)) paid.set(k, []);
    paid.get(k).push(p);
  }
  const asOf = todayIST();
  const rows = transactions.map((t) => present(t, paid.get(String(t._id)) ?? [], names.get(String(t.personId)), asOf));
  return { people, transactions: rows, payments, asOf };
}

export function present(t, payments, person, asOf = todayIST()) {
  const { entries, status, ...figures } = computeState(t, payments.map(forEngine), asOf);
  const { userId, revision, __v, ...fields } = t;
  return { ...fields, ...figures, status, personName: person?.name ?? 'Unknown' };
}

/** Re-derives payment allocations, ledger and status from the raw payments. Call inside a transaction. */
export async function rebuild(models, txn, session) {
  const { Payment, Ledger, Transaction } = models;
  const userId = txn.userId;
  const all = await Payment.find({ userId, transactionId: txn._id }).sort({ date: 1, seq: 1 }).session(session).lean();
  const live = all.filter((p) => !p.voidedAt);
  const state = computeState(txn, live.map(forEngine), todayIST());

  const rows = [];
  for (const e of state.entries) {
    const { paymentId = null, ...rest } = e;
    rows.push({ userId, transactionId: txn._id, paymentId, ...rest });
    if (paymentId) {
      const { interestAllocation, principalAllocation, excessAmount } = e;
      await Payment.updateOne({ _id: paymentId, userId }, { $set: { interestAllocation, principalAllocation, excessAmount } }, { session });
    }
  }
  for (const p of all.filter((x) => x.voidedAt)) {
    rows.push({ userId, transactionId: txn._id, paymentId: p._id, type: 'reversal', date: todayIST(p.voidedAt), amount: p.amount });
  }
  await Ledger.deleteMany({ userId, transactionId: txn._id }, { session });
  await Ledger.insertMany(rows, { session });
  await Transaction.updateOne({ _id: txn._id, userId }, { $set: { status: state.status } }, { session });
  return state;
}

/** Takes a write lock on the transaction document so concurrent payments cannot interleave. */
export async function lockTransaction({ Transaction }, userId, transactionId, session) {
  const txn = await Transaction.findOneAndUpdate({ _id: transactionId, userId }, { $inc: { revision: 1 } }, { session, returnDocument: 'after' }).lean();
  if (!txn) throw notFound('Transaction');
  return txn;
}

export async function addPayment(models, userId, input, session) {
  const { Payment } = models;
  const txn = await lockTransaction(models, userId, input.transactionId, session);
  if (input.date < txn.date) throw new HttpError(400, 'date: payment cannot be before the transaction date');

  const all = await Payment.find({ userId, transactionId: txn._id }).session(session).lean();
  const live = all.filter((p) => !p.voidedAt).map(forEngine);
  const seq = all.reduce((m, p) => Math.max(m, p.seq), 0) + 1;
  const today = todayIST();
  const before = computeState(txn, live, today);
  const after = computeState(txn, [...live, { id: 'new', amount: input.amount, date: input.date, seq }], today);
  const excess = round2(after.excessPaid - before.excessPaid);

  if (excess > 0) {
    if (!input.allowExcess) {
      const due = computeState(txn, live, input.date).totalOutstanding;
      throw new HttpError(409, `This payment exceeds the balance by ₹${excess.toFixed(2)}. Outstanding on ${input.date} was ₹${due.toFixed(2)}.`, { code: 'EXCESS_PAYMENT', excess });
    }
    if (!input.excessNote) throw new HttpError(400, 'excessNote: explain how the extra amount will be handled');
  }

  const { allowExcess, transactionId, ...data } = input;
  const [payment] = await Payment.create([{ ...data, userId, personId: txn.personId, transactionId: txn._id, seq }], { session });
  await rebuild(models, txn, session);
  return payment._id;
}

export function summarise(transactions) {
  const sum = (list, key) => round2(list.reduce((s, t) => s + t[key], 0));
  const given = transactions.filter((t) => t.type === 'given');
  const taken = transactions.filter((t) => t.type === 'taken');
  return {
    totalGiven: sum(given, 'principal'),
    totalTaken: sum(taken, 'principal'),
    principalReceivable: sum(given, 'principalOutstanding'),
    principalPayable: sum(taken, 'principalOutstanding'),
    totalPrincipalOutstanding: round2(sum(given, 'principalOutstanding') + sum(taken, 'principalOutstanding')),
    interestEarned: sum(given, 'interestAccrued'),
    interestReceivable: sum(given, 'interestOutstanding'),
    interestPayable: sum(taken, 'interestOutstanding'),
    totalReceivable: sum(given, 'totalOutstanding'),
    totalPayable: sum(taken, 'totalOutstanding'),
    totalPayments: sum(transactions, 'totalPaid'),
    activeTransactions: transactions.filter((t) => t.status !== 'Fully Paid').length,
    completedTransactions: transactions.filter((t) => t.status === 'Fully Paid').length,
  };
}

/** Last 12 months: money moved, interest accrued on money given, and balances at month end. */
export function monthlySeries(transactions, payments, asOf) {
  const [y, m] = asOf.split('-').map(Number);
  const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 12 + i, 1)).toISOString().slice(0, 7));
  const paid = new Map(transactions.map((t) => [String(t._id), []]));
  for (const p of payments) paid.get(String(p.transactionId))?.push(forEngine(p));

  const endOf = (month) => {
    const [yy, mm] = month.split('-').map(Number);
    const end = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
    return end > asOf ? asOf : end;
  };
  const previous = new Date(Date.UTC(y, m - 13, 1)).toISOString().slice(0, 7);
  const stateAt = (month) => {
    const end = endOf(month);
    let earned = 0, receivable = 0, payable = 0;
    for (const t of transactions) {
      if (t.date > end) continue;
      const s = computeState(t, paid.get(String(t._id)), end);
      if (t.type === 'given') { earned += s.interestAccrued; receivable += s.totalOutstanding; } else payable += s.totalOutstanding;
    }
    return { earned, receivable, payable };
  };

  let last = stateAt(previous);
  return months.map((month) => {
    const now = stateAt(month);
    const moved = (type) => round2(transactions.filter((t) => t.type === type && t.date.startsWith(month)).reduce((s, t) => s + t.principal, 0));
    const row = {
      month,
      given: moved('given'),
      taken: moved('taken'),
      interestEarned: round2(now.earned - last.earned),
      receivable: round2(now.receivable),
      payable: round2(now.payable),
    };
    last = now;
    return row;
  });
}
