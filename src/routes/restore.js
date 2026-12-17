import { Router } from 'express';
import { HttpError, parse, restoreSchema, termsSchema } from '../http.js';
import { rebuild } from '../service.js';

const bad = (message) => new HttpError(400, `Backup file: ${message}`);

/** Restores a backup into an empty account, all or nothing. Balances are recalculated, not trusted. */
export function restoreRoutes({ models, tx }) {
  const r = Router();
  const { User, Person, Transaction, Payment } = models;

  r.post('/', async (req, res) => {
    const userId = req.userId;
    const data = parse(restoreSchema, req.body);
    const transactions = data.transactions.map((t) => ({ ...t, terms: parse(termsSchema, t) }));

    await tx(async (session) => {
      // Writing the user record first makes two simultaneous restores conflict.
      await User.updateOne({ _id: userId }, { $inc: { txnSeq: 0 } }, { session });
      for (const model of [Person, Transaction]) {
        if (await model.countDocuments({ userId }).session(session)) {
          throw new HttpError(409, 'Restore works only in an empty account, so that nothing is duplicated or overwritten');
        }
      }
      // New ids throughout: ids in the file are only used to link records to each other.
      const people = new Map();
      for (const { _id, ...fields } of data.people) {
        const [person] = await Person.create([{ ...fields, userId }], { session });
        people.set(_id, person._id);
      }
      let lastCode = 0;
      const codes = new Set();
      for (const t of transactions) {
        const personId = people.get(t.personId);
        if (!personId) throw bad(`${t.code} refers to a missing person`);
        if (codes.has(t.code)) throw bad(`${t.code} appears twice`);
        codes.add(t.code);
        lastCode = Math.max(lastCode, Number(t.code.slice(3)));
        const [doc] = await Transaction.create([{ ...t.terms, userId, personId, code: t.code }], { session });
        const payments = data.payments.filter((p) => p.transactionId === t._id);
        for (const { transactionId, voidedAt, ...p } of payments) {
          if (p.date < t.terms.date) throw bad(`a payment on ${t.code} is dated before the transaction`);
          await Payment.create([{ ...p, voidedAt: voidedAt && new Date(voidedAt), userId, personId, transactionId: doc._id }], { session });
        }
        await rebuild(models, doc, session);
      }
      const known = new Set(transactions.map((t) => t._id));
      if (data.payments.some((p) => !known.has(p.transactionId))) throw bad('a payment refers to a missing transaction');
      await User.updateOne({ _id: userId }, { $set: { txnSeq: lastCode } }, { session });
    });
    res.status(201).json({ people: data.people.length, transactions: transactions.length, payments: data.payments.length });
  });
  return r;
}
