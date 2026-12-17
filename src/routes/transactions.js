import { Router } from 'express';
import { HttpError, notFound, parse, paramId, newTransactionSchema, termsSchema } from '../http.js';
import { loadBook, present, rebuild, lockTransaction } from '../service.js';

const MONEY_FIELDS = ['type', 'principal', 'date', 'rateType', 'ratePeriod', 'rate', 'calculationType', 'compounding'];

export function transactionRoutes({ models, tx }) {
  const r = Router();
  const { User, Person, Transaction, Payment, Ledger } = models;

  r.get('/', async (req, res) => res.json((await loadBook(models, req.userId)).transactions));

  r.get('/:id', async (req, res) => {
    const _id = paramId(req), userId = req.userId;
    const txn = await Transaction.findOne({ _id, userId }).lean();
    if (!txn) throw notFound('Transaction');
    const [person, payments, ledger] = await Promise.all([
      Person.findOne({ _id: txn.personId, userId }).lean(),
      Payment.find({ userId, transactionId: _id }).sort({ date: 1, seq: 1 }).lean(),
      Ledger.find({ userId, transactionId: _id }).sort({ date: 1 }).lean(),
    ]);
    res.json({ ...present(txn, payments.filter((p) => !p.voidedAt), person), payments, ledger });
  });

  r.post('/', async (req, res) => {
    const userId = req.userId;
    const input = parse(newTransactionSchema, req.body);
    const txnId = await tx(async (session) => {
      let personId = input.personId;
      if (personId) {
        if (!(await Person.findOne({ _id: personId, userId }).session(session).lean())) throw notFound('Person');
      } else {
        const [person] = await Person.create([{ ...input.person, userId }], { session });
        personId = person._id;
      }
      const user = await User.findOneAndUpdate({ _id: userId }, { $inc: { txnSeq: 1 } }, { session, returnDocument: 'after' }).lean();
      const code = `VT-${String(user.txnSeq).padStart(5, '0')}`;
      const [txn] = await Transaction.create([{ ...input.terms, userId, personId, code }], { session });
      await rebuild(models, txn, session);
      return txn._id;
    });
    res.status(201).json({ _id: txnId });
  });

  r.put('/:id', async (req, res) => {
    const _id = paramId(req), userId = req.userId;
    const terms = parse(termsSchema, req.body);
    await tx(async (session) => {
      const old = await lockTransaction(models, userId, _id, session);
      const changed = MONEY_FIELDS.some((f) => old[f] !== terms[f]);
      if (changed && (await Payment.countDocuments({ userId, transactionId: _id }).session(session))) {
        throw new HttpError(409, 'This transaction has payments, so only the due date and notes can be changed');
      }
      await Transaction.updateOne({ _id, userId }, { $set: terms }, { session });
      await rebuild(models, { ...old, ...terms }, session);
    });
    res.json({ _id });
  });

  r.delete('/:id', async (req, res) => {
    const _id = paramId(req), userId = req.userId;
    await tx(async (session) => {
      await lockTransaction(models, userId, _id, session);
      await Payment.deleteMany({ userId, transactionId: _id }, { session });
      await Ledger.deleteMany({ userId, transactionId: _id }, { session });
      await Transaction.deleteOne({ _id, userId }, { session });
    });
    res.status(204).end();
  });
  return r;
}
