// In-memory store used only with TEST_DB=memory for fast offline API tests.
import crypto from 'node:crypto';

const newId = () => crypto.randomBytes(12).toString('hex');
const same = (a, b) => (a === null || b === null || a === undefined ? (a ?? null) === (b ?? null) : String(a) === String(b));
const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => same(doc[k], k === 'email' && v != null ? String(v).toLowerCase().trim() : v));
const clone = (d) => ({ ...d });

const DEFAULTS = {
  User: () => ({ mobile: '', dob: null, village: '', mandal: '', district: '', state: '', pinCode: '', securityPinHash: null, emailVerified: true, tokenVersion: 0, txnSeq: 0 }),
  Person: () => ({ mobile: '', address: '', notes: '' }),
  Transaction: () => ({ dueDate: null, compounding: 'daily', notes: '', status: 'Active', revision: 0 }),
  Payment: () => ({ interestAllocation: 0, principalAllocation: 0, excessAmount: 0, notes: '', excessNote: '', voidedAt: null }),
  Ledger: () => ({ paymentId: null, amount: 0, interestAccrued: 0, interestAllocation: 0, principalAllocation: 0, excessAmount: 0, principalAfter: 0, interestAfter: 0 }),
  OtpToken: () => ({ attempts: 0, verified: false }),
};

function query(run) {
  let order = null;
  const q = {
    sort(o) { order = o; return q; },
    lean: () => q,
    session: () => q,
    then(ok, fail) {
      return Promise.resolve().then(() => {
        const out = run();
        if (order && Array.isArray(out)) {
          out.sort((a, b) => {
            for (const [k, dir] of Object.entries(order)) if (a[k] !== b[k]) return (a[k] > b[k] ? 1 : -1) * dir;
            return 0;
          });
        }
        return out;
      }).then(ok, fail);
    },
  };
  return q;
}

export function memoryDeps() {
  const data = {};
  const make = (name) => {
    data[name] = [];
    const insert = (input) => {
      const now = new Date();
      const plain = { _id: newId(), ...DEFAULTS[name](), ...input, createdAt: now, updatedAt: now };
      if (plain.email) plain.email = String(plain.email).toLowerCase().trim();
      data[name].push(plain);
      return { ...plain, toObject: () => clone(plain) };
    };
    const first = (f) => data[name].find((d) => matches(d, f));
    const apply = (doc, update) => {
      Object.assign(doc, update.$set, { updatedAt: new Date() });
      for (const [k, n] of Object.entries(update.$inc ?? {})) doc[k] += n;
    };
    return {
      find: (f) => query(() => data[name].filter((d) => matches(d, f)).map(clone)),
      findOne: (f) => query(() => { const d = first(f); return d ? clone(d) : null; }),
      findOneAndUpdate: (f, u) => query(() => { const d = first(f); if (!d) return null; apply(d, u); return clone(d); }),
      countDocuments: (f) => query(() => data[name].filter((d) => matches(d, f)).length),
      create: async (input) => (Array.isArray(input) ? input.map(insert) : insert(input)),
      insertMany: async (rows) => rows.map(insert),
      updateOne: async (f, u) => { const d = first(f); if (d) apply(d, u); },
      deleteOne: async (f) => { const i = data[name].findIndex((d) => matches(d, f)); if (i >= 0) data[name].splice(i, 1); },
      deleteMany: async (f) => { data[name] = data[name].filter((d) => !matches(d, f)); },
    };
  };
  const models = Object.fromEntries(Object.keys(DEFAULTS).map((n) => [n, make(n)]));

  let lock = Promise.resolve();
  const tx = (work) => {
    const run = lock.then(async () => {
      const snapshot = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.map(clone)]));
      try { return await work({}); }
      catch (e) { Object.assign(data, snapshot); throw e; }
    });
    lock = run.catch(() => {});
    return run;
  };
  return { models, tx };
}
