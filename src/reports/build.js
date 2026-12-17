import { describeRate, describeMethod, round2 } from '../shared.js';

export const REPORT_TYPES = ['daily', 'monthly', 'yearly', 'person', 'given', 'taken', 'outstanding', 'interest-earned', 'interest-payable', 'payments', 'statement'];

const col = (key, label, money = false) => ({ key, label, money });
const TXN_COLS = [
  col('code', 'ID'), col('date', 'Date'), col('personName', 'Person'), col('kind', 'Type'), col('rateText', 'Rate'),
  col('principal', 'Principal', true), col('interestAccrued', 'Interest', true), col('totalPaid', 'Paid', true),
  col('totalOutstanding', 'Outstanding', true), col('status', 'Status'),
];
const PAY_COLS = [
  col('date', 'Date'), col('code', 'ID'), col('personName', 'Person'), col('kind', 'Type'), col('method', 'Method'),
  col('amount', 'Amount', true), col('interestAllocation', 'To interest', true), col('principalAllocation', 'To principal', true), col('notes', 'Notes'),
];

const TITLES = {
  daily: 'Daily transactions', monthly: 'Monthly transactions', yearly: 'Yearly transactions', person: 'Person-wise summary',
  given: 'Money given', taken: 'Money taken', outstanding: 'Outstanding balances', 'interest-earned': 'Interest earned (money given)',
  'interest-payable': 'Interest payable (money taken)', payments: 'Payment history', statement: 'Transaction statement',
};

const totalsOf = (columns, rows) => Object.fromEntries(columns.filter((c) => c.money).map((c) => [c.key, round2(rows.reduce((s, r) => s + (r[c.key] || 0), 0))]));
const section = (heading, columns, rows) => ({ heading, columns, rows, totals: totalsOf(columns, rows) });

export function buildReport({ type, period, personId }, { people, transactions, payments, asOf }) {
  const txns = transactions
    .filter((t) => !personId || String(t.personId) === personId)
    .map((t) => ({ ...t, kind: t.type === 'given' ? 'Money Given' : 'Money Taken', rateText: `${describeRate(t)}, ${describeMethod(t)}` }));
  const byTxn = new Map(txns.map((t) => [String(t._id), t]));
  const pays = payments.filter((p) => byTxn.has(String(p.transactionId))).map((p) => {
    const t = byTxn.get(String(p.transactionId));
    return { ...p, code: t.code, personName: t.personName, kind: t.kind };
  });

  const length = { daily: 10, monthly: 7, yearly: 4 }[type];
  const stamp = length ? (period || asOf).slice(0, length) : period;
  const inPeriod = (row) => !stamp || row.date.startsWith(stamp);
  let sections;

  if (type === 'payments') sections = [section('Payments', PAY_COLS, pays.filter(inPeriod))];
  else if (type === 'statement') sections = [section('Transactions', TXN_COLS, txns), section('Payments', PAY_COLS, pays)];
  else if (type === 'person') {
    const columns = [col('name', 'Person'), col('mobile', 'Mobile'), col('given', 'Given', true), col('taken', 'Taken', true), col('receivable', 'To receive', true), col('payable', 'To pay', true)];
    const rows = people.filter((p) => !personId || String(p._id) === personId).map((p) => {
      const mine = txns.filter((t) => String(t.personId) === String(p._id));
      const add = (kind, key) => round2(mine.filter((t) => t.type === kind).reduce((s, t) => s + t[key], 0));
      return { name: p.name, mobile: p.mobile, given: add('given', 'principal'), taken: add('taken', 'principal'), receivable: add('given', 'totalOutstanding'), payable: add('taken', 'totalOutstanding') };
    });
    sections = [section('People', columns, rows)];
  } else {
    const keep = {
      given: (t) => t.type === 'given',
      taken: (t) => t.type === 'taken',
      outstanding: (t) => t.status !== 'Fully Paid',
      'interest-earned': (t) => t.type === 'given' && t.interestAccrued > 0,
      'interest-payable': (t) => t.type === 'taken' && t.interestOutstanding > 0,
    }[type] ?? (() => true);
    const columns = type === 'interest-payable' ? [...TXN_COLS.slice(0, 7), col('interestOutstanding', 'Unpaid interest', true), ...TXN_COLS.slice(8)] : TXN_COLS;
    sections = [section('Transactions', columns, txns.filter(keep).filter(inPeriod))];
    // Given and taken must not be netted into one misleading total.
    if (length) sections = ['given', 'taken'].map((kind) => section(kind === 'given' ? 'Money Given' : 'Money Taken', columns, txns.filter((t) => t.type === kind && inPeriod(t))));
  }

  if (type === 'outstanding') sections = [['given', 'To receive'], ['taken', 'To pay']].map(([k, h]) => section(h, TXN_COLS, txns.filter((t) => t.type === k && t.status !== 'Fully Paid' && inPeriod(t))));

  const person = personId ? people.find((p) => String(p._id) === personId) : null;
  return {
    title: TITLES[type] + (person ? ` — ${person.name}` : ''),
    subtitle: `${stamp ? `Period ${stamp}. ` : ''}Balances as on ${asOf}.`,
    person: person ? { name: person.name, mobile: person.mobile, address: person.address } : null,
    sections: sections.map((s) => ({ ...s, rows: s.rows.map((r) => Object.fromEntries(s.columns.map((c) => [c.key, r[c.key] ?? '']))) })),
  };
}
