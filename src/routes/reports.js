import { Router } from 'express';
import { z } from 'zod';
import { todayIST } from '../shared.js';
import { parse, id, notFound } from '../http.js';
import { loadBook, summarise, monthlySeries, byId } from '../service.js';
import { buildReport, REPORT_TYPES } from '../reports/build.js';
import { sendExport } from '../reports/export.js';

const query = z.object({
  type: z.enum(REPORT_TYPES),
  format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
  period: z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).optional(),
  personId: id.optional(),
});

export function reportRoutes({ models }) {
  const r = Router();

  r.get('/dashboard', async (req, res) => {
    const { people, transactions, payments, asOf } = await loadBook(models, req.userId);
    res.json({
      asOf,
      ...summarise(transactions),
      totalPeople: people.length,
      monthly: monthlySeries(transactions, payments, asOf),
      recent: transactions.slice(0, 8),
    });
  });

  r.get('/reports', async (req, res) => {
    const q = parse(query, req.query);
    const book = await loadBook(models, req.userId);
    if (q.personId && !byId(book.people).has(q.personId)) throw notFound('Person');
    const report = buildReport(q, book);
    if (q.format === 'json') return res.json(report);
    await sendExport(res, q.format, report, `vadditrack-${q.type}-${todayIST()}`);
  });

  r.get('/export', async (req, res) => {
    const { people, transactions, asOf } = await loadBook(models, req.userId);
    // Reversed payments are included so that a restore keeps the full history.
    const payments = await models.Payment.find({ userId: req.userId }).sort({ date: 1, seq: 1 }).lean();
    res.json({ version: 1, asOf, people: people.map((p) => ({ ...p, userId: undefined })), transactions, payments: payments.map((p) => ({ ...p, userId: undefined })) });
  });
  return r;
}
