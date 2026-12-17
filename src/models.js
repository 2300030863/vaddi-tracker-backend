import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const DEFAULT_CA = path.join(path.dirname(fileURLToPath(import.meta.url)), '../certs/isrgrootx1.pem');

const newId = () => crypto.randomBytes(12).toString('hex');

const TABLES = {
  users: {
    cols: ['_id', 'name', 'email', 'mobile', 'dob', 'village', 'mandal', 'district', 'state', 'pinCode', 'passwordHash', 'securityPinHash', 'emailVerified', 'tokenVersion', 'txnSeq', 'createdAt', 'updatedAt'],
    defaults: () => ({ mobile: '', dob: null, village: '', mandal: '', district: '', state: '', pinCode: '', securityPinHash: null, emailVerified: true, tokenVersion: 0, txnSeq: 0 }),
    normalize: (row) => (row ? { ...row, emailVerified: Boolean(row.emailVerified), tokenVersion: Number(row.tokenVersion), txnSeq: Number(row.txnSeq) } : null),
  },
  people: {
    cols: ['_id', 'userId', 'name', 'mobile', 'address', 'notes', 'createdAt', 'updatedAt'],
    defaults: () => ({ mobile: '', address: '', notes: '' }),
    normalize: (row) => row,
  },
  transactions: {
    cols: ['_id', 'userId', 'personId', 'code', 'type', 'principal', 'date', 'dueDate', 'rateType', 'ratePeriod', 'rate', 'calculationType', 'compounding', 'notes', 'status', 'revision', 'createdAt', 'updatedAt'],
    defaults: () => ({ dueDate: null, compounding: 'daily', notes: '', status: 'Active', revision: 0 }),
    normalize: (row) => (row ? { ...row, principal: Number(row.principal), rate: Number(row.rate), revision: Number(row.revision) } : null),
  },
  payments: {
    cols: ['_id', 'userId', 'personId', 'transactionId', 'amount', 'date', 'interestAllocation', 'principalAllocation', 'excessAmount', 'method', 'notes', 'excessNote', 'seq', 'voidedAt', 'createdAt', 'updatedAt'],
    defaults: () => ({ interestAllocation: 0, principalAllocation: 0, excessAmount: 0, notes: '', excessNote: '', voidedAt: null }),
    normalize: (row) => (row ? {
      ...row,
      amount: Number(row.amount),
      interestAllocation: Number(row.interestAllocation ?? 0),
      principalAllocation: Number(row.principalAllocation ?? 0),
      excessAmount: Number(row.excessAmount ?? 0),
      seq: Number(row.seq),
    } : null),
  },
  transaction_ledger: {
    cols: ['_id', 'userId', 'transactionId', 'paymentId', 'type', 'date', 'amount', 'interestAccrued', 'interestAllocation', 'principalAllocation', 'excessAmount', 'principalAfter', 'interestAfter', 'createdAt', 'updatedAt'],
    defaults: () => ({ paymentId: null, amount: 0, interestAccrued: 0, interestAllocation: 0, principalAllocation: 0, excessAmount: 0, principalAfter: 0, interestAfter: 0 }),
    normalize: (row) => (row ? {
      ...row,
      amount: Number(row.amount ?? 0),
      interestAccrued: Number(row.interestAccrued ?? 0),
      interestAllocation: Number(row.interestAllocation ?? 0),
      principalAllocation: Number(row.principalAllocation ?? 0),
      excessAmount: Number(row.excessAmount ?? 0),
      principalAfter: Number(row.principalAfter ?? 0),
      interestAfter: Number(row.interestAfter ?? 0),
    } : null),
  },
  otp_tokens: {
    cols: ['_id', 'email', 'purpose', 'otpHash', 'expiresAt', 'attempts', 'verified', 'createdAt', 'updatedAt'],
    defaults: () => ({ attempts: 0, verified: false }),
    normalize: (row) => (row ? { ...row, attempts: Number(row.attempts), verified: Boolean(row.verified) } : null),
  },
};

const DDL = [
  `CREATE TABLE IF NOT EXISTS users (
    _id VARCHAR(24) PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    email VARCHAR(160) NOT NULL UNIQUE,
    mobile VARCHAR(40) NOT NULL DEFAULT '',
    dob VARCHAR(10) NULL,
    village VARCHAR(120) NOT NULL DEFAULT '',
    mandal VARCHAR(120) NOT NULL DEFAULT '',
    district VARCHAR(120) NOT NULL DEFAULT '',
    state VARCHAR(120) NOT NULL DEFAULT '',
    pinCode VARCHAR(12) NOT NULL DEFAULT '',
    passwordHash VARCHAR(255) NOT NULL,
    securityPinHash VARCHAR(255) NULL,
    emailVerified TINYINT(1) NOT NULL DEFAULT 1,
    tokenVersion INT NOT NULL DEFAULT 0,
    txnSeq INT NOT NULL DEFAULT 0,
    createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  )`,
  `CREATE TABLE IF NOT EXISTS people (
    _id VARCHAR(24) PRIMARY KEY,
    userId VARCHAR(24) NOT NULL,
    name VARCHAR(120) NOT NULL,
    mobile VARCHAR(40) NOT NULL DEFAULT '',
    address VARCHAR(400) NOT NULL DEFAULT '',
    notes VARCHAR(1200) NOT NULL DEFAULT '',
    createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_people_user_name (userId, name)
  )`,
  `CREATE TABLE IF NOT EXISTS transactions (
    _id VARCHAR(24) PRIMARY KEY,
    userId VARCHAR(24) NOT NULL,
    personId VARCHAR(24) NOT NULL,
    code VARCHAR(40) NOT NULL,
    type VARCHAR(16) NOT NULL,
    principal DOUBLE NOT NULL,
    date VARCHAR(10) NOT NULL,
    dueDate VARCHAR(10) NULL,
    rateType VARCHAR(16) NOT NULL,
    ratePeriod VARCHAR(16) NOT NULL,
    rate DOUBLE NOT NULL,
    calculationType VARCHAR(16) NOT NULL,
    compounding VARCHAR(16) NOT NULL DEFAULT 'daily',
    notes VARCHAR(2000) NOT NULL DEFAULT '',
    status VARCHAR(32) NOT NULL DEFAULT 'Active',
    revision INT NOT NULL DEFAULT 0,
    createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_txn_user_code (userId, code),
    INDEX idx_txn_user_date (userId, date),
    INDEX idx_txn_user_person (userId, personId)
  )`,
  `CREATE TABLE IF NOT EXISTS payments (
    _id VARCHAR(24) PRIMARY KEY,
    userId VARCHAR(24) NOT NULL,
    personId VARCHAR(24) NOT NULL,
    transactionId VARCHAR(24) NOT NULL,
    amount DOUBLE NOT NULL,
    date VARCHAR(10) NOT NULL,
    interestAllocation DOUBLE NOT NULL DEFAULT 0,
    principalAllocation DOUBLE NOT NULL DEFAULT 0,
    excessAmount DOUBLE NOT NULL DEFAULT 0,
    method VARCHAR(32) NOT NULL,
    notes VARCHAR(1200) NOT NULL DEFAULT '',
    excessNote VARCHAR(1200) NOT NULL DEFAULT '',
    seq INT NOT NULL,
    voidedAt DATETIME(3) NULL,
    createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_pay_user_txn_date (userId, transactionId, date)
  )`,
  `CREATE TABLE IF NOT EXISTS transaction_ledger (
    _id VARCHAR(24) PRIMARY KEY,
    userId VARCHAR(24) NOT NULL,
    transactionId VARCHAR(24) NOT NULL,
    paymentId VARCHAR(24) NULL,
    type VARCHAR(24) NOT NULL,
    date VARCHAR(10) NOT NULL,
    amount DOUBLE NOT NULL DEFAULT 0,
    interestAccrued DOUBLE NOT NULL DEFAULT 0,
    interestAllocation DOUBLE NOT NULL DEFAULT 0,
    principalAllocation DOUBLE NOT NULL DEFAULT 0,
    excessAmount DOUBLE NOT NULL DEFAULT 0,
    principalAfter DOUBLE NOT NULL DEFAULT 0,
    interestAfter DOUBLE NOT NULL DEFAULT 0,
    createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_ledger_user_txn_date (userId, transactionId, date)
  )`,
  `CREATE TABLE IF NOT EXISTS otp_tokens (
    _id VARCHAR(24) PRIMARY KEY,
    email VARCHAR(160) NOT NULL,
    purpose VARCHAR(16) NOT NULL,
    otpHash VARCHAR(128) NOT NULL,
    expiresAt DATETIME(3) NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    verified TINYINT(1) NOT NULL DEFAULT 0,
    createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_otp_email_purpose (email, purpose)
  )`,
];

function colCheck(table, key) {
  if (!TABLES[table].cols.includes(key)) throw new Error(`Invalid column ${table}.${key}`);
  return `\`${key}\``;
}

function buildWhere(table, filter = {}) {
  const clauses = [];
  const params = [];
  for (const [k, v] of Object.entries(filter)) {
    const col = colCheck(table, k);
    if (v === null || v === undefined) clauses.push(`${col} IS NULL`);
    else {
      clauses.push(`${col} = ?`);
      params.push(k === 'email' ? String(v).toLowerCase().trim() : v);
    }
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function buildUpdate(table, update = {}) {
  const sets = [];
  const params = [];
  for (const [k, v] of Object.entries(update.$set ?? {})) {
    sets.push(`${colCheck(table, k)} = ?`);
    params.push(v === undefined ? null : v);
  }
  for (const [k, n] of Object.entries(update.$inc ?? {})) {
    const col = colCheck(table, k);
    sets.push(`${col} = ${col} + ?`);
    params.push(Number(n));
  }
  sets.push('`updatedAt` = ?');
  params.push(new Date());
  return { sql: sets.join(', '), params };
}

function queryBuilder(exec) {
  let order = null;
  let sess = null;
  const q = {
    sort(o) { order = o; return q; },
    session(s) { sess = s ?? null; return q; },
    lean: () => q,
    then(ok, fail) { return exec({ order, session: sess }).then(ok, fail); },
  };
  return q;
}

function makeModel(pool, table) {
  const { cols, defaults, normalize } = TABLES[table];
  const insertCols = cols.filter((c) => c !== 'createdAt' && c !== 'updatedAt');
  const conn = (session) => session || pool;

  const prepare = (doc) => {
    const now = new Date();
    const row = { _id: newId(), ...defaults(), ...doc, createdAt: now, updatedAt: now };
    if (row.email) row.email = String(row.email).toLowerCase().trim();
    return row;
  };

  const insertRows = async (docs, session) => {
    if (!docs.length) return [];
    const rows = docs.map(prepare);
    const colSql = cols.map((c) => `\`${c}\``).join(', ');
    const rowPh = `(${cols.map(() => '?').join(', ')})`;
    const sql = `INSERT INTO \`${table}\` (${colSql}) VALUES ${rows.map(() => rowPh).join(', ')}`;
    const params = rows.flatMap((r) => cols.map((c) => (r[c] === undefined ? null : r[c])));
    await conn(session).query(sql, params);
    return rows.map((r) => {
      const out = normalize({ ...r });
      Object.defineProperty(out, 'toObject', { value: () => ({ ...out }), enumerable: false });
      return out;
    });
  };

  return {
    find(filter = {}) {
      return queryBuilder(async ({ order, session }) => {
        const { sql: where, params } = buildWhere(table, filter);
        const orderSql = order
          ? `ORDER BY ${Object.entries(order).map(([k, d]) => `${colCheck(table, k)} ${d === -1 ? 'DESC' : 'ASC'}`).join(', ')}`
          : '';
        const [rows] = await conn(session).query(`SELECT * FROM \`${table}\` ${where} ${orderSql}`, params);
        return rows.map(normalize);
      });
    },
    findOne(filter = {}) {
      return queryBuilder(async ({ session }) => {
        const { sql: where, params } = buildWhere(table, filter);
        const [rows] = await conn(session).query(`SELECT * FROM \`${table}\` ${where} LIMIT 1`, params);
        return normalize(rows[0] ?? null);
      });
    },
    findOneAndUpdate(filter = {}, update = {}, opts = {}) {
      return queryBuilder(async ({ session }) => {
        const s = session ?? opts.session ?? null;
        const c = conn(s);
        const { sql: where, params: wParams } = buildWhere(table, filter);
        const lock = s ? 'FOR UPDATE' : '';
        const [found] = await c.query(`SELECT * FROM \`${table}\` ${where} LIMIT 1 ${lock}`, wParams);
        if (!found.length) return null;
        const { sql: setSql, params: uParams } = buildUpdate(table, update);
        await c.query(`UPDATE \`${table}\` SET ${setSql} WHERE \`_id\` = ?`, [...uParams, found[0]._id]);
        const [updated] = await c.query(`SELECT * FROM \`${table}\` WHERE \`_id\` = ? LIMIT 1`, [found[0]._id]);
        return normalize(updated[0] ?? null);
      });
    },
    countDocuments(filter = {}) {
      return queryBuilder(async ({ session }) => {
        const { sql: where, params } = buildWhere(table, filter);
        const [rows] = await conn(session).query(`SELECT COUNT(*) AS cnt FROM \`${table}\` ${where}`, params);
        return Number(rows[0]?.cnt ?? 0);
      });
    },
    async create(input, opts = {}) {
      const isArr = Array.isArray(input);
      const out = await insertRows(isArr ? input : [input], opts.session);
      return isArr ? out : out[0];
    },
    async insertMany(rows, opts = {}) {
      return insertRows(rows, opts.session);
    },
    async updateOne(filter = {}, update = {}, opts = {}) {
      const { sql: where, params: wParams } = buildWhere(table, filter);
      const { sql: setSql, params: uParams } = buildUpdate(table, update);
      await conn(opts.session).query(`UPDATE \`${table}\` SET ${setSql} ${where} LIMIT 1`, [...uParams, ...wParams]);
    },
    async deleteOne(filter = {}, opts = {}) {
      const { sql: where, params } = buildWhere(table, filter);
      await conn(opts.session).query(`DELETE FROM \`${table}\` ${where} LIMIT 1`, params);
    },
    async deleteMany(filter = {}, opts = {}) {
      const { sql: where, params } = buildWhere(table, filter);
      await conn(opts.session).query(`DELETE FROM \`${table}\` ${where}`, params);
    },
  };
}

function parseMysqlUri(uri) {
  const u = new URL(uri);
  const sslParam = u.searchParams.get('ssl');
  const isTiDB = u.hostname.endsWith('.tidbcloud.com') || u.port === '4000';
  let ssl;
  if (sslParam) {
    try { ssl = JSON.parse(sslParam); } catch { ssl = { rejectUnauthorized: sslParam !== 'false' }; }
  } else if (isTiDB) {
    ssl = {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      ...(fs.existsSync(DEFAULT_CA) ? { ca: fs.readFileSync(DEFAULT_CA, 'utf8') } : {}),
    };
  }
  return {
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, '') || 'vadditrack',
    waitForConnections: true,
    connectionLimit: 10,
    ...(ssl ? { ssl } : {}),
  };
}

export function createDb(dbUri) {
  const pool = mysql.createPool(parseMysqlUri(dbUri));
  const models = {
    User: makeModel(pool, 'users'),
    Person: makeModel(pool, 'people'),
    Transaction: makeModel(pool, 'transactions'),
    Payment: makeModel(pool, 'payments'),
    Ledger: makeModel(pool, 'transaction_ledger'),
    OtpToken: makeModel(pool, 'otp_tokens'),
  };

  async function init() {
    for (const stmt of DDL) await pool.query(stmt);
    const userMigrations = [
      "ALTER TABLE users ADD COLUMN mobile VARCHAR(40) NOT NULL DEFAULT ''",
      'ALTER TABLE users ADD COLUMN dob VARCHAR(10) NULL',
      "ALTER TABLE users ADD COLUMN village VARCHAR(120) NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN mandal VARCHAR(120) NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN district VARCHAR(120) NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN state VARCHAR(120) NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN pinCode VARCHAR(12) NOT NULL DEFAULT ''",
      'ALTER TABLE users ADD COLUMN securityPinHash VARCHAR(255) NULL',
      'ALTER TABLE users ADD COLUMN emailVerified TINYINT(1) NOT NULL DEFAULT 1',
    ];
    for (const sql of userMigrations) {
      try { await pool.query(sql); } catch (e) { if (e.errno !== 1060 && e.code !== 'ER_DUP_FIELDNAME') throw e; }
    }
  }

  async function tx(work) {
    const conn = await pool.getConnection();
    await conn.beginTransaction();
    try {
      const result = await work(conn);
      await conn.commit();
      return result;
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  return { pool, models, init, tx };
}
