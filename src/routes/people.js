import { Router } from 'express';
import { HttpError, notFound, parse, paramId, personSchema } from '../http.js';
import { loadBook, summarise } from '../service.js';

export function peopleRoutes({ models }) {
  const r = Router();
  const { Person, Transaction } = models;

  r.get('/', async (req, res) => {
    const { people, transactions } = await loadBook(models, req.userId);
    res.json(people.map((p) => ({ ...p, userId: undefined, ...summarise(transactions.filter((t) => String(t.personId) === String(p._id))) })));
  });

  r.get('/:id', async (req, res) => {
    const id = paramId(req);
    const { people, transactions, payments } = await loadBook(models, req.userId);
    const person = people.find((p) => String(p._id) === id);
    if (!person) throw notFound('Person');
    const mine = transactions.filter((t) => String(t.personId) === id);
    res.json({ ...person, userId: undefined, ...summarise(mine), transactions: mine, payments: payments.filter((p) => String(p.personId) === id) });
  });

  r.post('/', async (req, res) => {
    const person = await Person.create({ ...parse(personSchema, req.body), userId: req.userId });
    res.status(201).json({ _id: person._id, name: person.name });
  });

  r.put('/:id', async (req, res) => {
    const person = await Person.findOneAndUpdate({ _id: paramId(req), userId: req.userId }, { $set: parse(personSchema, req.body) }, { returnDocument: 'after' }).lean();
    if (!person) throw notFound('Person');
    res.json({ ...person, userId: undefined });
  });

  r.delete('/:id', async (req, res) => {
    const id = paramId(req);
    if (!(await Person.findOne({ _id: id, userId: req.userId }).lean())) throw notFound('Person');
    if (await Transaction.countDocuments({ userId: req.userId, personId: id })) throw new HttpError(409, 'Delete this person’s transactions first');
    await Person.deleteOne({ _id: id, userId: req.userId });
    res.status(204).end();
  });
  return r;
}
