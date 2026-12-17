import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { todayIST } from '../src/shared.js';
import { createApp } from '../src/app.js';

const config = { jwtSecret: 'test-secret-test-secret-test-secret-123', origins: ['http://localhost:5173'] };
let api, deps, stop = async () => {};

before(async () => {
  if (process.env.TEST_DB === 'memory') {
    deps = (await import('./memoryStore.js')).memoryDeps();
  } else {
    const { createDb } = await import('../src/models.js');
    const db = createDb(process.env.TIDB_URI || process.env.DATABASE_URL);
    await db.init();
    deps = { models: db.models, tx: db.tx };
    stop = async () => { await db.pool.end(); };
  }
  api = request(createApp({ config, ...deps }));
}, { timeout: 300_000 });
after(() => stop());

const daysAgo = (n) => new Date(Date.parse(`${todayIST()}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
const terms = (over = {}) => ({ type: 'given', principal: 10000, date: daysAgo(30), dueDate: null, rateType: 'rupee', ratePeriod: 'monthly', rate: 2, calculationType: 'simple', compounding: 'daily', ...over });
let alice, bob, txnId, personId, paymentId;
const as = (user, method, url) => api[method](url).set('Authorization', `Bearer ${user}`);

test('register, login, reject bad credentials and anonymous access', async () => {
  await api.post('/api/auth/register').send({ name: 'NoOtp', email: 'nootp@example.com', password: 'correct-horse' }).expect(400);
  const reg = async (email) => {
    const { body: sent } = await api.post('/api/auth/send-otp').send({ email, purpose: 'register' }).expect(200);
    await api.post('/api/auth/verify-otp').send({ email, otp: sent.devOtp, purpose: 'register' }).expect(200);
    return api.post('/api/auth/register').send({ name: 'Test', email, password: 'correct-horse', otp: sent.devOtp }).expect(201);
  };
  alice = (await reg('alice@example.com')).body.token;
  bob = (await reg('bob@example.com')).body.token;
  await api.post('/api/auth/send-otp').send({ email: 'ALICE@example.com', purpose: 'register' }).expect(409);
  await api.post('/api/auth/login').send({ email: 'alice@example.com', password: 'correct-horse' }).expect(200);
  await api.post('/api/auth/login').send({ email: 'alice@example.com', password: 'wrong' }).expect(401);
  await api.get('/api/transactions').expect(401);
  await api.get('/api/dashboard').set('Authorization', 'Bearer junk').expect(401);
});

test('add a person with a transaction; interest is calculated to today', async () => {
  txnId = (await as(alice, 'post', '/api/transactions').send({ person: { name: 'Ravi', mobile: '9876543210' }, terms: terms() }).expect(201)).body._id;
  const t = (await as(alice, 'get', `/api/transactions/${txnId}`).expect(200)).body;
  assert.deepEqual([t.code, t.days, t.interestAccrued, t.totalOutstanding, t.status], ['VT-00001', 30, 197.26, 10197.26, 'Active']);
  assert.equal(t.ledger.length, 1);
  personId = String(t.personId);
});

test('input validation', async () => {
  for (const bad of [{ principal: -5 }, { principal: '10000' }, { date: '2999-01-01' }, { date: '2025-02-30' }, { ratePeriod: 'annual' }, { type: { $ne: null } }]) {
    await as(alice, 'post', '/api/transactions').send({ personId, terms: terms(bad) }).expect(400);
  }
  await as(alice, 'get', '/api/transactions/not-an-id').expect(400);
});

test('another user cannot read or change the records (IDOR)', async () => {
  await as(bob, 'get', `/api/transactions/${txnId}`).expect(404);
  await as(bob, 'get', `/api/people/${personId}`).expect(404);
  await as(bob, 'put', `/api/people/${personId}`).send({ name: 'x' }).expect(404);
  await as(bob, 'delete', `/api/transactions/${txnId}`).expect(404);
  await as(bob, 'post', '/api/payments').send({ transactionId: txnId, amount: 1, date: todayIST(), method: 'Cash' }).expect(404);
  await as(bob, 'post', '/api/transactions').send({ personId, terms: terms() }).expect(404);
  await as(bob, 'get', `/api/reports?type=statement&personId=${personId}`).expect(404);
  assert.deepEqual((await as(bob, 'get', '/api/transactions').expect(200)).body, []);
});

test('partial payment goes to interest first and is written to the ledger', async () => {
  paymentId = (await as(alice, 'post', '/api/payments').send({ transactionId: txnId, amount: 5000, date: todayIST(), method: 'UPI' }).expect(201)).body._id;
  const t = (await as(alice, 'get', `/api/transactions/${txnId}`).expect(200)).body;
  assert.deepEqual([t.payments[0].interestAllocation, t.payments[0].principalAllocation], [197.26, 4802.74]);
  assert.deepEqual([t.totalOutstanding, t.status, t.ledger.length], [5197.26, 'Partially Paid', 2]);
});

test('money terms are locked once payments exist', async () => {
  await as(alice, 'put', `/api/transactions/${txnId}`).send(terms({ principal: 20000 })).expect(409);
  await as(alice, 'put', `/api/transactions/${txnId}`).send(terms({ notes: 'ok' })).expect(200);
});

test('overpayment needs confirmation and a note; reversal restores the balance', async () => {
  const pay = { transactionId: txnId, amount: 6000, date: todayIST(), method: 'Cash' };
  const first = await as(alice, 'post', '/api/payments').send(pay).expect(409);
  assert.equal(first.body.code, 'EXCESS_PAYMENT');
  assert.equal(first.body.excess, 802.74);
  await as(alice, 'post', '/api/payments').send({ ...pay, allowExcess: true }).expect(400);
  const id = (await as(alice, 'post', '/api/payments').send({ ...pay, allowExcess: true, excessNote: 'return in cash' }).expect(201)).body._id;
  let t = (await as(alice, 'get', `/api/transactions/${txnId}`)).body;
  assert.deepEqual([t.status, t.totalOutstanding, t.excessPaid], ['Fully Paid', 0, 802.74]);
  await as(alice, 'delete', `/api/payments/${id}`).expect(204);
  t = (await as(alice, 'get', `/api/transactions/${txnId}`)).body;
  assert.deepEqual([t.status, t.totalOutstanding], ['Partially Paid', 5197.26]);
  assert.equal(t.ledger.filter((l) => l.type === 'reversal').length, 1);
});

test('full repayment', async () => {
  await as(alice, 'post', '/api/payments').send({ transactionId: txnId, amount: 5197.26, date: todayIST(), method: 'Bank Transfer' }).expect(201);
  const t = (await as(alice, 'get', `/api/transactions/${txnId}`)).body;
  assert.deepEqual([t.status, t.totalOutstanding, t.principalOutstanding], ['Fully Paid', 0, 0]);
});

test('dashboard, people and every report and export format', async () => {
  await as(alice, 'post', '/api/transactions').send({ personId, terms: terms({ type: 'taken', principal: 50000, rateType: 'percentage', ratePeriod: 'annual', rate: 12, date: daysAgo(180), dueDate: daysAgo(1) }) }).expect(201);
  const d = (await as(alice, 'get', '/api/dashboard').expect(200)).body;
  assert.deepEqual([d.totalGiven, d.totalTaken, d.interestEarned, d.interestPayable, d.activeTransactions, d.totalPeople], [10000, 50000, 197.26, 2958.9, 1, 1]);
  assert.equal(d.monthly.length, 12);
  const people = (await as(alice, 'get', '/api/people').expect(200)).body;
  assert.equal(people[0].totalPayments, 10197.26);
  assert.equal((await as(alice, 'get', '/api/payments').expect(200)).body.length, 2);
  for (const type of ['daily', 'monthly', 'yearly', 'person', 'given', 'taken', 'outstanding', 'interest-earned', 'interest-payable', 'payments', 'statement']) {
    for (const format of ['json', 'csv', 'xlsx', 'pdf']) {
      const res = await as(alice, 'get', `/api/reports?type=${type}&format=${format}&personId=${personId}`).buffer(true).parse((r, cb) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); });
      assert.equal(res.status, 200, `${type} ${format}`);
      assert.ok(res.body.length > 50);
    }
  }
});

test('a person with transactions cannot be deleted; deleting a transaction removes its records', async () => {
  await as(alice, 'delete', `/api/people/${personId}`).expect(409);
  for (const t of (await as(alice, 'get', '/api/transactions')).body) await as(alice, 'delete', `/api/transactions/${t._id}`).expect(204);
  assert.deepEqual((await as(alice, 'get', '/api/payments')).body, []);
  await as(alice, 'delete', `/api/people/${personId}`).expect(204);
});

test('backup restores into an empty account with the same balances, and only there', async () => {
  const { body: carolOtp } = await api.post('/api/auth/send-otp').send({ email: 'carol@example.com', purpose: 'register' }).expect(200);
  await api.post('/api/auth/verify-otp').send({ email: 'carol@example.com', otp: carolOtp.devOtp, purpose: 'register' }).expect(200);
  const carol = (await api.post('/api/auth/register').send({ name: 'C', email: 'carol@example.com', password: 'correct-horse', otp: carolOtp.devOtp }).expect(201)).body.token;
  const id = (await as(carol, 'post', '/api/transactions').send({ person: { name: 'Meena' }, terms: terms() }).expect(201)).body._id;
  const pay = (amount) => as(carol, 'post', '/api/payments').send({ transactionId: id, amount, date: todayIST(), method: 'Cash' }).expect(201);
  await pay(1000);
  await as(carol, 'delete', `/api/payments/${(await pay(500)).body._id}`).expect(204);
  const backup = (await as(carol, 'get', '/api/export').expect(200)).body;
  await as(carol, 'post', '/api/restore').send(backup).expect(409);

  const { body: danOtp } = await api.post('/api/auth/send-otp').send({ email: 'dan@example.com', purpose: 'register' }).expect(200);
  await api.post('/api/auth/verify-otp').send({ email: 'dan@example.com', otp: danOtp.devOtp, purpose: 'register' }).expect(200);
  const dan = (await api.post('/api/auth/register').send({ name: 'D', email: 'dan@example.com', password: 'correct-horse', otp: danOtp.devOtp }).expect(201)).body.token;
  const broken = { ...backup, payments: [{ ...backup.payments[0], transactionId: 'a'.repeat(24) }] };
  await as(dan, 'post', '/api/restore').send(broken).expect(400);
  assert.deepEqual((await as(dan, 'get', '/api/people')).body, [], 'a failed restore leaves nothing behind');
  await api.post('/api/restore').send(backup).expect(401);

  await as(dan, 'post', '/api/restore').send(backup).expect(201);
  const [t] = (await as(dan, 'get', '/api/transactions')).body;
  assert.deepEqual([t.code, t.personName, t.totalOutstanding, t.totalPaid], ['VT-00001', 'Meena', 9197.26, 1000]);
  const detail = (await as(dan, 'get', `/api/transactions/${t._id}`)).body;
  assert.equal(detail.ledger.filter((l) => l.type === 'reversal').length, 1);
  await as(dan, 'post', '/api/transactions').send({ personId: t.personId, terms: terms() }).expect(201);
  assert.ok((await as(dan, 'get', '/api/transactions')).body.some((x) => x.code === 'VT-00002'));
});

test('changing the password revokes old tokens', async () => {
  await as(alice, 'put', '/api/auth/password').send({ currentPassword: 'correct-horse', newPassword: 'battery-staple' }).expect(400);
  const { body: sent } = await api.post('/api/auth/send-otp').send({ email: 'alice@example.com', purpose: 'change_password' }).expect(200);
  await api.post('/api/auth/verify-otp').send({ email: 'alice@example.com', otp: sent.devOtp, purpose: 'change_password' }).expect(200);
  const res = await as(alice, 'put', '/api/auth/password').send({ currentPassword: 'correct-horse', newPassword: 'battery-staple', otp: sent.devOtp }).expect(200);
  await as(alice, 'get', '/api/auth/me').expect(401);
  await as(res.body.token, 'get', '/api/auth/me').expect(200);
});
