// Synthetic fixture only. No checkout route or external POS is started.
export {};
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const originalLoad = Module._load;
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flo-receivables-'));
let dir = fresh();
Module._load = function (name: string, parent: unknown, isMain: boolean) {
  if (name === 'electron') {
    return { app: { isPackaged: true, getPath: () => dir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};
const native = require('../main/db');
const { customerBalance, postCustomerCredit } = require('../main/customer-credit');
const { getCurrencyMinorUnitFactor } = require('../main/countries');
let checks = 0;
let db: any;
const equal = (actual: unknown, expected: unknown) => {
  assert.deepStrictEqual(actual, expected);
  checks++;
};
const rejects = (fn: () => unknown, pattern: RegExp) => {
  assert.throws(fn, pattern);
  checks++;
};
const scalar = (sql: string) => db.prepare(sql).pluck().get();
const open = () => {
  native.initDatabase();
  db = native.getDatabase();
  equal(
    db
      .pragma('database_list')
      .filter((r: any) => r.file)
      .map((r: any) => r.file),
    [path.join(dir, 'flo.db')],
  );
  equal(db.pragma('foreign_keys', { simple: true }), 1);
};
const integrity = () => {
  equal(db.pragma('integrity_check', { simple: true }), 'ok');
  equal(db.pragma('foreign_key_check'), []);
};
const state = () => [
  scalar('SELECT count(*) FROM customer_ledger_entries'),
  scalar('SELECT count(*) FROM customer_credit_allocations'),
  customerBalance('A', 'MXN').balance_minor,
  scalar(
    "SELECT COALESCE(SUM(open_minor),0) FROM customer_credit_outstanding WHERE customer_id='A' AND currency='MXN'",
  ),
];
const byCurrency = () =>
  db
    .prepare(`
  SELECT b.currency,b.factor,b.balance_minor,COALESCE(SUM(c.open_minor),0) AS outstanding
  FROM customer_credit_balances b LEFT JOIN customer_credit_outstanding c
    ON b.customer_id=c.customer_id AND b.currency=c.currency
  WHERE b.customer_id='A' GROUP BY b.currency ORDER BY b.currency
`)
    .raw()
    .all();
const expectedBalances = [
  ['JPY', 1, 123, 123],
  ['KWD', 1000, 1234, 1234],
  ['MXN', 100, 3000, 3000],
];
const date = '2026-12-29';
Date.now = () => Date.parse('2026-12-29T18:00:00Z');
const base = { customer: 'A', currency: 'MXN', actor: 'actor', session: 1, date };
const charge = (n: number, amountMinor: number, customer = 'A', currency = 'MXN') => ({
  ...base,
  customer,
  currency,
  key: 'charge-' + n,
  amountMinor,
  source: { kind: 'charge', order: n, bill: n, line: 'payment-' + n, due: '2026-12-31' },
});
const post = (args: any) => db.transaction(() => postCustomerCredit(args)).immediate();

// Seed persisted payment details to exercise the ledger independently.
function seedBill(n: number, amount: number, customer = 'A') {
  db.prepare('INSERT INTO orders (id,order_number,customer_id,total) VALUES (?,?,?,?)').run(
    n,
    'TEST-' + n,
    customer,
    amount,
  );
  const details = [{ method: 'customer_credit', transaction_id: 'payment-' + n, amount }];
  db.prepare(`INSERT INTO bills (id,bill_number,order_id,customer_id,subtotal,total,paid_amount,
    payment_status,payment_details) VALUES (?,?,?,?,?,?,?,'paid',?)`).run(
    n,
    'B-' + n,
    n,
    customer,
    amount,
    amount,
    amount,
    JSON.stringify(details),
  );
}
async function main() {
  open();
  equal(native.getCurrentSchemaVersion(), 172);
  const migration = native.MIGRATIONS.find((m: any) => m.version === 172);
  db.transaction(() => migration.up())();
  equal(scalar('SELECT count(*) FROM customer_credit_accounts'), 0);
  rejects(
    () =>
      db.transaction(() => {
        db.exec('ALTER TABLE customer_credit_accounts ADD COLUMN incompatible TEXT');
        migration.up();
      })(),
    /Incompatible credit schema/,
  );
  equal(
    scalar(
      "SELECT count(*) FROM pragma_table_info('customer_credit_accounts') WHERE name='incompatible'",
    ),
    0,
  );
  integrity();
  native.closeDatabase();

  // Build an actual v170 database with FloCafe's migration registry.
  dir = fresh();
  const extra = native.MIGRATIONS.splice(172);
  const policy = native.MIGRATIONS.pop();
  const next = native.MIGRATIONS.pop();
  equal(next.version, 171);
  open();
  equal(native.getCurrentSchemaVersion(), 170);
  db.exec(`
    INSERT INTO users (id,name,password,role) VALUES ('actor','Fixture','unused','cashier'),('supervisor','Supervisor','unused','manager');
    INSERT INTO customers (id,name) VALUES ('A','Fixture A'),('B','Fixture B');
    INSERT INTO cash_sessions (id,opened_by,opened_at) VALUES (1,'actor',CURRENT_TIMESTAMP);
    INSERT INTO settings(key,value) VALUES ('country','MX'),('currency','MXN'),('timezone','America/Mexico_City')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
  `);
  seedBill(1, 100);
  const before = db.prepare('SELECT * FROM bills WHERE id=1').get();
  native.closeDatabase();
  native.MIGRATIONS.push({
    ...next,
    up: () => {
      next.up();
      throw new Error('forced migration failure');
    },
  });
  rejects(() => native.initDatabase(), /forced migration failure/);
  native.closeDatabase();
  const probe = new (require('better-sqlite3'))(path.join(dir, 'flo.db'), { readonly: true });
  equal(probe.pragma('user_version', { simple: true }), 170);
  equal(
    probe
      .prepare(
        "SELECT count(*) FROM sqlite_master WHERE name LIKE 'customer_credit_%' OR name='customer_ledger_entries'",
      )
      .pluck()
      .get(),
    0,
  );
  equal(probe.prepare('SELECT * FROM bills WHERE id=1').get(), before);
  probe.close();
  native.MIGRATIONS.pop();
  native.MIGRATIONS.push(next, policy, ...extra);
  open();
  equal(native.getCurrentSchemaVersion(), 172);
  equal(db.prepare('SELECT * FROM bills WHERE id=1').get(), before);
  const backupDir = native.getBackupDir();
  const auto = fs.readdirSync(backupDir).find((f: string) => f.endsWith('pre-v170-to-v172.db'));
  assert.ok(auto);
  const preMigration = path.join(backupDir, auto);
  equal(scalar('SELECT count(*) FROM customer_ledger_entries'), 0);
  rejects(() => post(charge(1, 10000)), /account missing/);
  db.exec(`INSERT INTO customer_credit_accounts(customer_id,currency,factor,status,limit_minor)
    VALUES ('A','MXN',100,'active',20000),('B','MXN',100,'suspended',50000),
      ('A','JPY',1,'active',20000),('A','KWD',1000,'active',20000)`);
  const first = charge(1, 10000);
  rejects(() => postCustomerCredit(first), /transaction/);
  rejects(() => post({ ...first, amountMinor: 1.25 }), /minor units/);
  rejects(() => post({ ...first, amountMinor: 0 }), /minor units/);
  rejects(() => post({ ...first, amountMinor: Number.MAX_SAFE_INTEGER + 1 }), /minor units/);
  rejects(() => post({ ...first, amountMinor: 9999 }), /charge source/);
  rejects(() => post({ ...first, customer: 'B' }), /suspended/);
  rejects(() => post({ ...first, currency: 'JPY' }), /currency mismatch/);
  rejects(() => post({ ...first, session: 77 }), /Open session/);
  rejects(() => post({ ...first, actor: 'unknown' }), /permission denied/);
  rejects(() => post({ ...first, source: { ...first.source, due: '2026-02-30' } }), /due date/);
  equal(state(), [0, 0, 0, 0]);
  rejects(
    () =>
      db
        .transaction(() => {
          postCustomerCredit(first);
          throw new Error('simulated outer rollback');
        })
        .immediate(),
    /outer rollback/,
  );
  equal(state(), [0, 0, 0, 0]);
  const original = post(first);
  equal(original.balanceMinor, 10000);
  equal(post(first), original);
  rejects(() => post({ ...first, key: 'another' }), /duplicate/);
  rejects(() => post({ ...first, amountMinor: 5000 }), /Conflicting/);
  rejects(() => db.exec("UPDATE customer_ledger_entries SET note='overwrite'"), /immutable/);
  rejects(() => db.exec('DELETE FROM customer_ledger_entries'), /immutable/);
  rejects(
    () =>
      db.exec(
        'INSERT OR REPLACE INTO customer_ledger_entries SELECT * FROM customer_ledger_entries',
      ),
    /duplicate/,
  );
  seedBill(2, 50);
  seedBill(3, 110);
  seedBill(4, 10, 'B');
  rejects(() => post(charge(3, 11000)), /blocked: limit/);
  rejects(() => post(charge(4, 1000, 'B')), /blocked: suspended/);
  equal(post(charge(2, 5000)).balanceMinor, 15000);
  const cash = {
    ...base,
    key: 'cash',
    amountMinor: 4000,
    source: { kind: 'cash', movement: 1, receipt: 'R1' },
  };
  rejects(() => post(cash), /drawer link/);
  db.exec(`INSERT INTO cash_drawer_movements
    (id,business_date,movement_type,amount_cents,created_by,cash_session_id)
    VALUES (1,'2026-12-29','pay_in',4000,'actor',1)`);
  db.exec(
    "UPDATE customer_credit_accounts SET status='suspended' WHERE customer_id='A' AND currency='MXN'",
  );
  equal(post(cash).balanceMinor, 11000);
  equal(post(cash).balanceMinor, 11000);
  db.exec(
    "UPDATE customer_credit_accounts SET status='active' WHERE customer_id='A' AND currency='MXN'",
  );
  rejects(() => post({ ...cash, key: 'repeat' }), /duplicate/);
  const transfer = {
    ...base,
    key: 'transfer',
    amountMinor: 8000,
    source: { kind: 'transfer', reference: ' test-ref ', receipt: 'R2' },
  };
  db.exec(`CREATE TEMP TRIGGER simulated_failure BEFORE INSERT ON customer_credit_allocations
    WHEN NEW.charge_id=2 BEGIN SELECT RAISE(ABORT,'forced allocation failure'); END`);
  rejects(() => post(transfer), /forced allocation failure/);
  equal(state(), [3, 1, 11000, 11000]);
  db.exec('DROP TRIGGER simulated_failure');
  equal(post(transfer).balanceMinor, 3000);
  equal(
    post({ ...transfer, source: { ...transfer.source, reference: 'TEST-REF' } }).balanceMinor,
    3000,
  );
  equal(
    db.prepare('SELECT open_minor FROM customer_credit_outstanding ORDER BY id').pluck().all(),
    [0, 3000],
  );
  equal(post(first), original);
  equal(state(), [4, 3, 3000, 3000]);
  rejects(
    () =>
      post({
        ...transfer,
        key: 'other',
        amountMinor: 2000,
        source: { ...transfer.source, receipt: 'R3' },
      }),
    /duplicate/,
  );
  rejects(() => post({ ...transfer, key: 'too much', amountMinor: 3001 }), /Invalid balance/);
  rejects(() => db.exec('DELETE FROM customer_credit_allocations'), /immutable/);
  rejects(
    () => db.exec('INSERT INTO customer_credit_allocations VALUES (3,2,1)'),
    /invalid credit allocation/,
  );
  const reverse = {
    ...base,
    actor: 'supervisor',
    key: 'reverse',
    amountMinor: 10000,
    source: { kind: 'reversal', original: original.id, reason: 'Fixture' },
  };
  rejects(() => post({ ...reverse, actor: 'actor' }), /permission denied/);
  rejects(() => post(reverse), /Invalid balance/);
  seedBill(5, 10);
  const fifth = post(charge(5, 1000));
  rejects(
    () => post({ ...reverse, amountMinor: 500, source: { ...reverse.source, original: fifth.id } }),
    /invalid reversal/,
  );
  equal(
    post({ ...reverse, amountMinor: 1000, source: { ...reverse.source, original: fifth.id } })
      .balanceMinor,
    3000,
  );
  equal(state(), [6, 3, 3000, 3000]);
  for (const [n, currency, amount] of [
    [6, 'JPY', 123],
    [7, 'KWD', 1.234],
  ] as const) {
    db.prepare("UPDATE settings SET value=? WHERE key='currency'").run(currency);
    seedBill(n, amount);
    const minor = Math.round(amount * getCurrencyMinorUnitFactor(currency));
    equal(post(charge(n, minor, 'A', currency)).balanceMinor, minor);
  }
  equal(customerBalance('A', 'JPY').balance_minor, 123);
  equal(customerBalance('A', 'KWD').balance_minor, 1234);
  db.prepare("UPDATE settings SET value='MXN' WHERE key='currency'").run();
  equal(scalar('SELECT count(*) FROM cash_drawer_movements'), 1);
  equal(scalar('SELECT count(*) FROM loyalty_ledger'), 0);
  integrity();
  equal(byCurrency(), expectedBalances);
  const backup = path.join(dir, 'snapshot.db');
  await db.backup(backup);
  native.closeDatabase();
  dir = fresh();
  fs.copyFileSync(backup, path.join(dir, 'flo.db'));
  open();
  equal(native.getCurrentSchemaVersion(), 172);
  equal(state(), [8, 3, 3000, 3000]);
  equal(post(cash).balanceMinor, 11000);
  equal(state(), [8, 3, 3000, 3000]);
  equal(byCurrency(), expectedBalances);
  integrity();
  native.closeDatabase();
  // Recover the automatic pre-migration backup with the old registry in a new profile.
  dir = fresh();
  fs.copyFileSync(preMigration, path.join(dir, 'flo.db'));
  native.MIGRATIONS.splice(170);
  open();
  equal(native.getCurrentSchemaVersion(), 170);
  equal(db.prepare('SELECT * FROM bills WHERE id=1').get(), before);
  equal(scalar("SELECT count(*) FROM sqlite_master WHERE name='customer_ledger_entries'"), 0);
  integrity();
  native.closeDatabase();
  native.MIGRATIONS.push(next, policy, ...extra);
  console.log(`${checks}/${checks} passed, 0 failed`);
}
main()
  .catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => native.closeDatabase());
