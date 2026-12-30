// Disposable native SQLite fixture. Forked processes open the same WAL database.
export {};
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const child = require('node:child_process');
const assert = require('node:assert/strict');
const Module = require('node:module');
const original = Module._load;
const worker = process.argv[2] === '--contender';
const root = worker ? process.argv[3] : fs.mkdtempSync(path.join(os.tmpdir(), 'credit-policy-'));
if (worker) assert.equal(path.dirname(root), os.tmpdir());
Module._load = function (name: string, parent: unknown, main: boolean) {
  if (name === 'electron')
    return { app: { isPackaged: true, getPath: () => root, getVersion: () => 'test' } };
  return original.apply(this, arguments as any);
};
const native = require('../main/db');
const {
  configureCredit,
  quoteCredit,
  creditBusinessDate,
  fortnightDue,
} = require('../main/customer-credit-policy');
const { customerBalance, postCustomerCredit } = require('../main/customer-credit');
let time = '2028-02-15T18:00:00Z';
Date.now = () => Date.parse(time);
let checks = 0;
const eq = (a: unknown, b: unknown) => {
  assert.deepStrictEqual(a, b);
  checks++;
};
const reject = (fn: () => unknown, reason: RegExp) => {
  assert.throws(fn, reason);
  checks++;
};
const db = () => native.getDatabase();
const one = (sql: string, ...values: unknown[]) =>
  db()
    .prepare(sql)
    .pluck()
    .get(...values);
const policy = (
  customer: string,
  limitMinor: number,
  expectedRevision = 0,
  graceDays = 0,
  status = 'active',
  actor = 'owner',
) =>
  configureCredit({
    customer,
    actor,
    currency: 'MXN',
    limitMinor,
    expectedRevision,
    graceDays,
    status,
  });
const quote = (id: string, amount = 1, actor = 'cashier') => quoteCredit(actor, id, 'MXN', amount);
const common = (customer: string, key: string, amountMinor: number) => ({
  actor: 'cashier',
  customer,
  key,
  amountMinor,
  date: creditBusinessDate(),
  currency: 'MXN',
  session: 1,
});
const charge = (customer: string, n: number, amountMinor: number) => ({
  ...common(customer, 'charge-' + n, amountMinor),
  source: {
    kind: 'charge',
    bill: n,
    order: n,
    line: 'fixture-' + n,
    due: fortnightDue(creditBusinessDate()),
  },
});
const post = (input: any) =>
  db()
    .transaction(() => postCustomerCredit(input))
    .immediate();
const repay = (customer: string, n: number, minor: number) =>
  post({
    ...common(customer, 'repay-' + n, minor),
    source: { kind: 'transfer', reference: 'bank-' + n, receipt: 'receipt-' + n },
  });
function fixture(n: number, customer: string, minor: number) {
  const amount = minor / 100;
  db()
    .prepare('INSERT INTO orders(id,order_number,customer_id,total) VALUES(?,?,?,?)')
    .run(n, 'TEST-' + n, customer, amount);
  db()
    .prepare(`INSERT INTO bills(id,bill_number,order_id,customer_id,total,paid_amount,payment_status,payment_details)
    VALUES(?,?,?,?,?,?,'paid',?)`)
    .run(
      n,
      'B-' + n,
      n,
      customer,
      amount,
      amount,
      JSON.stringify([{ method: 'customer_credit', transaction_id: 'fixture-' + n, amount }]),
    );
}

// Insert both the synthetic bill and charge in one write transaction. Losing writers leave neither.
function contender() {
  time = '2028-03-05T18:00:00Z';
  native.initDatabase(false);
  const n = Number(process.argv[4]);
  const input = charge('race', n, 6000);
  process.once('message', () => {
    let result = 'accepted';
    try {
      db()
        .transaction(() => {
          fixture(n, 'race', 6000);
          postCustomerCredit(input);
        })
        .immediate();
    } catch (e) {
      result = (e as Error).message;
    }
    native.closeDatabase();
    process.send!({ result }, () => process.disconnect());
  });
  process.send!({ ready: quote('race', 6000).availableMinor });
}

async function simultaneous() {
  const workers = [90, 91].map((n) =>
    child.fork(__filename, ['--contender', root, String(n)], {
      execPath: process.execPath,
      execArgv: process.execArgv,
      windowsHide: true,
      silent: true,
    }),
  );
  const ready: number[] = [];
  const results: string[] = [];
  const timeout = setTimeout(() => workers.forEach((w) => w.kill()), 45000);
  try {
    await Promise.all(
      workers.map(
        (w) =>
          new Promise<void>((resolve, rejectWorker) => {
            let errors = '';
            w.stderr.on('data', (data: Buffer) => {
              errors += data.toString();
            });
            w.stdout.resume();
            w.on('message', (msg: any) => {
              if (msg.ready !== undefined) {
                ready.push(msg.ready);
                if (ready.length === 2) workers.forEach((c) => c.send('commit'));
              } else results.push(msg.result);
            });
            w.on('error', rejectWorker);
            w.on('exit', (code: number) =>
              code === 0 ? resolve() : rejectWorker(Error(errors || 'Worker timeout')),
            );
          }),
      ),
    );
  } finally {
    clearTimeout(timeout);
    workers.forEach((w) => {
      if (w.exitCode === null) w.kill();
    });
  }
  eq(ready, [10000, 10000]);
  eq(results.sort(), ['Credit blocked: limit', 'accepted']);
  eq(quote('race').availableMinor, 4000);
  eq(one("SELECT count(*) FROM bills WHERE customer_id='race'"), 1);
  eq(one("SELECT count(*) FROM orders WHERE customer_id='race'"), 1);
  eq(one("SELECT count(*) FROM customer_ledger_entries WHERE customer_id='race'"), 1);
  console.log(
    'WAL contention: 2 previews, 1 committed bill, 1 rejected, 4000 minor units available',
  );
}

async function main() {
  const extra = native.MIGRATIONS.splice(172);
  const migration = native.MIGRATIONS.pop();
  eq(migration.version, 172);
  native.initDatabase();
  eq(native.getCurrentSchemaVersion(), 171);
  db().exec(`
    INSERT INTO settings(key,value) VALUES ('country','MX'),('currency','MXN'),
      ('timezone','America/Mexico_City'),('business_day_start_time','04:00')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value;
    INSERT INTO users(id,name,password,role) VALUES ('owner','Owner','unused','owner'),
      ('cashier','Cashier','unused','cashier'),('chef','Chef','unused','chef');
    INSERT INTO customers(id,name) VALUES ('A','A'),('B','B'),('race','Race'),('old','Existing');
    INSERT INTO cash_sessions(id,opened_by,opened_at) VALUES (1,'cashier',CURRENT_TIMESTAMP);
  `);
  fixture(1, 'old', 1200);
  db().exec("UPDATE orders SET order_label='Pickup' WHERE id=1");
  native.closeDatabase();
  native.MIGRATIONS.push({
    ...migration,
    up: () => {
      migration.up();
      throw Error('forced v172 failure');
    },
  });
  reject(() => native.initDatabase(), /forced v172 failure/);
  native.closeDatabase();
  native.MIGRATIONS.pop();
  native.initDatabase();
  eq(native.getCurrentSchemaVersion(), 171);
  eq(one("SELECT count(*) FROM sqlite_master WHERE name='customer_charge_terms'"), 0);
  eq(one('SELECT order_label FROM orders WHERE id=1'), 'Pickup');
  native.closeDatabase();
  native.MIGRATIONS.push(migration, ...extra);
  native.initDatabase();
  eq(native.getCurrentSchemaVersion(), 172);
  eq(one('SELECT order_label FROM orders WHERE id=1'), 'Pickup');
  time = '2028-01-15T18:00:00Z';
  policy('old', 10000);
  eq(post(charge('old', 1, 1200)).balanceMinor, 1200);
  time = '2028-02-15T18:00:00Z';
  eq(one('SELECT overdue_from FROM customer_charge_terms'), '2028-01-16');
  eq(quote('old').overdueMinor, 1200);
  eq(quote('old').availableMinor, 0);
  db().transaction(() => migration.up())();
  eq(one('SELECT count(*) FROM customer_charge_terms'), 1);

  for (const [day, due] of [
    ['2027-02-01', '2027-02-15'],
    ['2027-02-15', '2027-02-15'],
    ['2027-02-16', '2027-02-28'],
    ['2028-02-16', '2028-02-29'],
    ['2028-02-29', '2028-02-29'],
    ['2028-04-16', '2028-04-30'],
    ['2028-12-31', '2028-12-31'],
  ])
    eq(fortnightDue(day), due);
  reject(() => fortnightDue('2027-02-29'), /Invalid business date/);
  time = '2028-02-16T09:59:59Z';
  eq(creditBusinessDate(), '2028-02-15');
  time = '2028-02-16T10:00:00Z';
  eq(creditBusinessDate(), '2028-02-16');
  time = '2028-02-15T18:00:00Z';
  reject(() => quote('A'), /missing/);
  reject(() => quote(''), /required/);
  reject(() => policy('A', 10000, 0, 0, 'active', 'cashier'), /policy denied/);
  reject(() => policy('A', -1), /Invalid/);
  reject(() => policy('A', 1.1), /Invalid/);
  reject(() => policy('A', Number.MAX_SAFE_INTEGER + 1), /Invalid/);
  reject(() => policy('A', 100, 0, -1), /Invalid/);
  reject(() => policy('A', 100, 0, 1.5), /Invalid/);
  reject(() => policy('unknown', 100), /Unknown customer/);
  eq(policy('A', 10000), 1);
  eq(policy('B', 0), 1);
  eq(quote('B').reason, 'limit');
  reject(() => policy('A', 5000), /Stale/);
  reject(() => quote('A', 100, 'chef'), /permission denied/);
  reject(() => quote('A', 0), /Invalid/);
  const preview = quote('A', 16500);
  eq([preview.maxCreditMinor, preview.remainderMinor, preview.allowed], [10000, 6500, false]);
  eq(quote('A', 10000).allowed, true);
  eq(quote('A', 10001).allowed, false);
  eq(one("SELECT count(*) FROM customer_ledger_entries WHERE customer_id='A'"), 0);
  fixture(2, 'A', 8000);
  const first = charge('A', 2, 8000);
  reject(() => post({ ...first, actor: 'chef' }), /permission denied/);
  reject(() => post({ ...first, source: { ...first.source, due: '2028-03-31' } }), /due date/);
  reject(() => post({ ...first, date: '2028-02-01' }), /Stale business date/);
  eq(policy('B', 10000, 1), 2);
  reject(() => post({ ...first, customer: 'B' }), /charge source/);
  eq(quote('B').balanceMinor, 0);
  reject(
    () =>
      db().transaction(() => {
        db().exec(`INSERT INTO cash_closures(scope,business_date,period_start,period_end,
      expected_cash_cents,counted_cash_cents,variance_cents,gross_collected_cents,
      refunded_cents,net_collected_cents,bill_count,refund_count,z_number,closed_by)
      VALUES('day','2028-02-15','2028-02-15','2028-02-16',0,0,0,0,0,0,0,0,1,'owner')`);
        eq(quote('A').reason, 'closed_day');
        postCustomerCredit(first);
      })(),
    /Business day closed/,
  );
  eq(policy('A', 10000, 1, 0, 'suspended'), 2);
  reject(() => post(first), /suspended/);
  eq(quote('A').availableMinor, 0);
  eq(policy('A', 10000, 2), 3);
  db().exec("UPDATE customers SET is_active=0 WHERE id='A'");
  reject(() => post(first), /inactive/);
  db().exec("UPDATE customers SET is_active=1 WHERE id='A'");
  const accepted = post(first);
  eq(accepted.balanceMinor, 8000);
  db().exec(`INSERT INTO user_permission_overrides(user_id,permission_id,effect,updated_by)
    VALUES ('cashier','payments.take','deny','owner')`);
  reject(() => post(first), /permission denied/);
  reject(() => quote('A'), /permission denied/);
  db().exec("DELETE FROM user_permission_overrides WHERE user_id='cashier'");
  eq(post(first), accepted);
  eq(quote('A').availableMinor, 2000);
  eq(policy('A', 7000, 3, 3), 4);
  eq(quote('A').availableMinor, 0);
  eq(quote('A').balanceMinor, 8000);
  eq(policy('A', 10000, 4, 3), 5);
  eq(one('SELECT revision FROM customer_charge_terms WHERE charge_id=?', accepted.id), 3);
  eq(
    one('SELECT overdue_from FROM customer_charge_terms WHERE charge_id=?', accepted.id),
    '2028-02-16',
  );
  time = '2028-02-16T09:59:59Z';
  eq(quote('A').overdueMinor, 0);
  time = '2028-02-16T10:00:00Z';
  eq(quote('A').reason, 'overdue');
  eq(quote('A').availableMinor, 0);
  eq(post(first), accepted);
  fixture(3, 'A', 1000);
  reject(() => post(charge('A', 3, 1000)), /overdue/);
  eq(repay('A', 1, 3000).balanceMinor, 5000);
  eq(quote('A').overdueMinor, 5000);
  eq(quote('A').availableMinor, 0);
  eq(repay('A', 2, 5000).balanceMinor, 0);
  eq(quote('A').availableMinor, 10000);
  eq(post(charge('A', 3, 1000)).balanceMinor, 1000);
  eq(policy('A', 10000, 5, 0), 6);
  time = '2028-03-03T18:00:00Z';
  eq(quote('A').overdueMinor, 0);
  time = '2028-03-04T18:00:00Z';
  eq(quote('A').overdueMinor, 1000);
  eq(quote('B').overdueMinor, 0);
  eq(policy('A', 10000, 6, 0, 'suspended'), 7);
  eq(repay('A', 3, 1000).balanceMinor, 0);
  eq(quote('A').reason, 'suspended');
  reject(() => db().exec('DELETE FROM customer_credit_policies'), /immutable/);
  reject(() => db().exec('UPDATE customer_charge_terms SET grace_days=88'), /immutable/);
  eq(policy('race', 10000), 1);
  time = '2028-03-05T18:00:00Z';
  await simultaneous();
  native.closeDatabase();
  native.initDatabase();
  eq(quote('race').availableMinor, 4000);
  eq(quote('A').revision, 7);
  eq(db().pragma('integrity_check', { simple: true }), 'ok');
  eq(db().pragma('foreign_key_check'), []);
  eq(
    db()
      .pragma('database_list')
      .filter((r: any) => r.file).length,
    1,
  );
  console.log(`${checks}/${checks} passed, 0 failed`);
}
if (worker) contender();
else
  main()
    .catch((e: unknown) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => native.closeDatabase());
