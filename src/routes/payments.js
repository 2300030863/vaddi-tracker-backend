import { Router } from 'express';
import { computeState } from '../shared.js';
import { notFound, parse, paramId, paymentSchema } from '../http.js';
import { loadBook, byId, addPayment, rebuild, lockTransaction } from '../service.js';

export function paymentRoutes({ models, tx }) {
  const r = Router();
  const { Payment } = models;

  r.get('/', async (req, res) => {
    const { transactions, payments } = await loadBook(models, req.userId);
    const txns = byId(transactions);
    res.json(payments.map((p) => {
      const t = txns.get(String(p.transactionId));
      // balance left just after this payment, for the receipt
      const upto = payments.filter((x) => String(x.transactionId) === String(p.transactionId) && (x.date < p.date || (x.date === p.date && x.seq <= p.seq)));
      const balanceAfter = computeState(t, upto.map((x) => ({ id: x._id, amount: x.amount, date: x.date, seq: x.seq })), p.date).totalOutstanding;
      return { ...p, userId: undefined, code: t.code, type: t.type, personName: t.personName, balanceAfter };
    }).reverse());
  });

  r.post('/', async (req, res) => {
    const input = parse(paymentSchema, req.body);
    const paymentId = await tx((session) => addPayment(models, req.userId, input, session));
    res.status(201).json({ _id: paymentId });
  });

  // Reverses a payment. The record stays in the ledger for audit.
  r.delete('/:id', async (req, res) => {
    const _id = paramId(req), userId = req.userId;
    await tx(async (session) => {
      const payment = await Payment.findOne({ _id, userId, voidedAt: null }).session(session).lean();
      if (!payment) throw notFound('Payment');
      const txn = await lockTransaction(models, userId, payment.transactionId, session);
      await Payment.updateOne({ _id, userId }, { $set: { voidedAt: new Date() } }, { session });
      await rebuild(models, txn, session);
    });
    res.status(204).end();
  });
  return r;
}
