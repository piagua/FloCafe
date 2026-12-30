export {};
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'credit-checkout-'));
const Module = require('node:module');
const original = Module._load;
Module._load = function (id: string, p: unknown, m: boolean) {
  if (id === 'electron')
    return { app: { isPackaged: true, getPath: () => root, getVersion: () => 'test' } };
  return original.apply(this, arguments as any);
};
const assert = require('node:assert/strict');
const h = require('./helpers/test-setup');
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { creditBusinessDate } = require('../main/customer-credit-policy');
let checks = 0;
function eq(a: unknown, b: unknown) {
  assert.deepStrictEqual(a, b);
  checks++;
}
async function run() {
  const db = h.initTestDb();
  const owner = h.seedOwnerUser(db),
    manager = h.seedManagerUser(db);
  db.exec(`INSERT INTO settings(key,value) VALUES ('country','MX'),('currency','MXN'),('timezone','America/Mexico_City')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value;`);
  h.seedCategory(db, 'cat', 'Fixture');
  h.seedProduct(db, 'item', 'cat', 'Lab', 165);
  h.seedCustomer(db, 'A', 'Test A', '9876543210');
  h.seedCustomer(db, 'B', 'Test B', '9876543211');
  const session = db
    .prepare('INSERT INTO cash_sessions(opened_by,opened_at) VALUES(?,?)')
    .run(owner.userId, h.now()).lastInsertRowid;
  const { baseUrl, server } = await h.startServer(
    h.createApp({
      '/api/orders': orderRoutes,
      '/api/bills': billRoutes,
      '/api/cash-closures': require('../main/routes/cash-closures').cashClosureRoutes,
      '/api/cash-sessions': require('../main/routes/cash-sessions').cashSessionRoutes,
      '/api/reports': require('../main/routes/reports').reportRoutes,
    }),
  );
  const one = (sql: string, ...v: unknown[]) =>
    db
      .prepare(sql)
      .pluck()
      .get(...v);
  const request = (path: string, body?: any, key?: string, user = owner) =>
    h.api(baseUrl, '/api/' + path, {
      method: body ? 'POST' : 'GET',
      body,
      headers: { ...user.authHeader, ...(key ? { 'Idempotency-Key': key } : {}) },
    });
  const ok = async (...args: Parameters<typeof request>) => {
    const r = await request(...args);
    assert.ok(
      [200, 201].includes(r.status),
      args[0] + ' ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 400),
    );
    checks++;
    return r.data;
  };
  const denied = async (...args: Parameters<typeof request>) => {
    const r = await request(...args);
    assert.ok(
      r.status >= 400 && r.status < 500,
      args[0] + ' ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 260),
    );
    checks++;
  };
  const create = async (customer = 'A') => {
    const { order } = await ok('orders', {
      type: 'takeaway',
      customer_id: customer,
      items: [{ product_id: 'item', quantity: 1 }],
    });
    const { bill } = await ok('bills/generate', { order_id: order.id });
    eq(Number(bill.total), 165);
    return bill.id;
  };
  const account = 'bills/credit/A';
  const policy = (limitMinor: number, expectedRevision: number, status = 'active') =>
    ok(account + '/policy', {
      limitMinor,
      expectedRevision,
      status,
      graceDays: 0,
      currency: 'MXN',
    });
  const credit = (amount: number) => ({ method: 'customer_credit', amount });
  const owed = () =>
    one("SELECT balance_minor FROM customer_credit_balances WHERE customer_id='A'");
  try {
    eq((await ok(account)).quote, null);
    await policy(10000, 0);
    eq((await ok(account)).quote.availableMinor, 10000);
    const id = await create();
    const path = 'bills/' + id + '/payments';
    const mix = { customer_id: 'A', payments: [{ method: 'cash', amount: 65 }, credit(100)] };
    await denied(path, mix);
    const operationId = require('node:crypto').randomUUID();
    const refused = await h.api(baseUrl, '/api/' + path, {
      method: 'POST',
      body: { customer_id: 'A', payments: [credit(165)] },
      headers: {
        ...owner.authHeader,
        'Idempotency-Key': 'all-credit',
        'X-Operation-Id': operationId,
      },
    });
    eq(refused.status, 409);
    eq(refused.data.operation, 'payment.create');
    eq(refused.data.stage, 'validation');
    eq(refused.data.reason_code, 'payment.invalid');
    eq(refused.data.classification, 'expected_rejection');
    eq(refused.data.display_code, 'credit_blocked');
    eq(refused.data.correlation_id, operationId);
    eq(refused.data.outcome, 'not_applied');
    const { classifyOrderRequestFailure } = require('../frontend/src/lib/order-attempt');
    const classify = (data: unknown) =>
      classifyOrderRequestFailure(
        { response: { status: 409, data } },
        { operation: 'payment.create', correlationId: operationId },
      );
    eq(classify(refused.data).trusted, true);
    eq(classify(refused.data).displayCode, 'credit_blocked');
    for (const invalid of [
      {},
      { outcome: 'not_applied', display_code: 'credit_blocked' },
      { ...refused.data, correlation_id: require('node:crypto').randomUUID() },
      { ...refused.data, operation: 'order.create' },
      { ...refused.data, display_code: 'other' },
      { ...refused.data, outcome: 'unknown' },
    ]) {
      eq(classify(invalid).trusted, false);
      eq(classify(invalid).outcome, 'unknown');
    }
    eq(
      classifyOrderRequestFailure(new Error('offline'), {
        operation: 'payment.create',
        correlationId: operationId,
      }).outcome,
      'unknown',
    );
    eq(one('SELECT COUNT(*) FROM cash_drawer_movements'), 0);
    eq(owed(), 0);
    await denied(path, { ...mix, customer_id: 'B' }, 'wrong');
    await denied(path, { ...mix, payments: [{ method: 'cash', amount: 64 }, credit(101)] }, 'over');
    eq(one('SELECT paid_amount FROM bills WHERE id=?', id), 0);
    eq(one('SELECT COUNT(*) FROM customer_ledger_entries'), 0);
    await policy(10000, 1, 'suspended');
    eq((await ok(account)).quote.availableMinor, 0);
    await denied(path, mix, 'suspended');
    eq(owed(), 0);
    await policy(10000, 2);
    await ok(path, mix, 'mixed');
    eq(owed(), 10000);
    eq((await ok(account)).quote.availableMinor, 0);
    await ok(path, mix, 'mixed');
    eq(one('SELECT COUNT(*) FROM customer_ledger_entries'), 1);
    eq(one('SELECT paid_amount FROM bills WHERE id=?', id), 165);
    eq(one('SELECT payment_status FROM bills WHERE id=?', id), 'paid');
    eq(one('SELECT json_array_length(payment_details) FROM bills WHERE id=?', id), 2);
    await denied(path, { ...mix, payments: [credit(10)] }, 'mixed');
    eq(one('SELECT COUNT(*) FROM bills'), 1);
    eq(one('SELECT COUNT(*) FROM cash_drawer_movements'), 0);
    const cash = { currency: 'MXN', amountMinor: 4000, method: 'cash' };
    const collect = account + '/collect';
    const totals = require('../main/routes/cash-closures');
    const drawer = () =>
      totals.expectedCashFromAggregates(totals.computeDayAggregates(db, creditBusinessDate()));
    eq(drawer(), 6500);
    await denied(collect, { ...cash, amountMinor: 10001 }, 'too-much');
    eq(drawer(), 6500);
    const receipt = await ok(collect, cash, 'repayment');
    eq(owed(), 6000);
    eq(drawer(), 10500);
    eq((await ok(collect, cash, 'repayment')).receipt_ref, receipt.receipt_ref);
    await denied(collect, { ...cash, amountMinor: 50 }, 'repayment');
    eq(one('SELECT count(*) FROM cash_drawer_movements'), 1);
    eq(one('SELECT SUM(total) FROM bills'), 165);
    const transfer = { ...cash, method: 'transfer', amountMinor: 1000, reference: 'TR-123' };
    const tr = await ok(collect, transfer, 'tr');
    await denied(collect, { ...transfer, reference: ' tr-123 ' }, 'tr2');
    eq(owed(), 5000);
    eq(drawer(), 10500);
    const live = await ok('reports/x-report?date=' + creditBusinessDate());
    eq(live.xReport.expectedCashCents, 10500);
    eq(live.xReport.billCount, 1);
    const current = db.prepare('SELECT * FROM cash_sessions WHERE id=?').get(session);
    eq(totals.sessionExpectedCash(db, current, new Date(Date.now() + 10000).toISOString()), 10500);
    const reversal = { id: receipt.id, reason: 'Fixture correction' };
    const now = await ok(account);
    eq(now.canCharge, true);
    for (const [perm, action] of [
      ['charge', 'canCharge'],
      ['configure', 'canConfigure'],
      ['collect', 'canCollect'],
      ['approve', 'canApprove'],
    ]) {
      db.prepare(
        "INSERT INTO user_permission_overrides(user_id,permission_id,effect,updated_by) VALUES (?,?,'deny',?)",
      ).run(manager.userId, 'credit.' + perm, owner.userId);
      const restricted = await ok(account, undefined, undefined, manager);
      eq(restricted[action], false);
      if (perm === 'charge') {
        eq(restricted.canCollect, true);
        eq(restricted.row.balance_minor, 5000);
        eq(restricted.quote, null);
        eq(now.quote.availableMinor, 5000);
        const forbidden = await request(path, mix, 'no-permission', manager);
        eq(forbidden.status, 403);
        eq(forbidden.data.display_code, 'credit_blocked');
        eq(forbidden.data.outcome, 'not_applied');
      }
      if (perm === 'collect') await denied(collect, cash, 'denied', manager);
      if (perm === 'configure')
        await denied(
          account + '/policy',
          { currency: 'MXN', limitMinor: 200, expectedRevision: 3, status: 'active', graceDays: 0 },
          undefined,
          manager,
        );
      db.prepare('DELETE FROM user_permission_overrides WHERE user_id=?').run(manager.userId);
    }
    const rq = await ok(account + '/request', reversal);
    await denied(account + '/decision', { id: rq.id, decision: 'approve' });
    await denied(account + '/request', reversal);
    await ok(account + '/decision', { id: rq.id, decision: 'reject' }, undefined, manager);
    eq(owed(), 5000);
    eq(drawer(), 10500);
    const retry = await ok(account + '/request', reversal);
    db.prepare(
      "INSERT INTO user_permission_overrides(user_id,permission_id,effect,updated_by) VALUES (?,'credit.approve','deny',?)",
    ).run(manager.userId, owner.userId);
    await denied(account + '/decision', { id: retry.id, decision: 'approve' }, undefined, manager);
    db.prepare('DELETE FROM user_permission_overrides WHERE user_id=?').run(manager.userId);
    await ok(account + '/decision', { id: retry.id, decision: 'approve' }, undefined, manager);
    await denied(account + '/decision', { id: retry.id, decision: 'approve' }, undefined, manager);
    eq(one('SELECT count(*) FROM customer_credit_decisions'), 2);
    eq(
      one(
        'SELECT count(*) FROM customer_credit_decisions d JOIN customer_credit_requests r ON r.id=d.request_id WHERE d.approver=r.requester',
      ),
      0,
    );
    eq(owed(), 9000);
    eq(drawer(), 6500);
    eq(one("SELECT COUNT(*) FROM cash_drawer_movements WHERE movement_type='pay_out'"), 1);
    eq((await ok(account)).history.length, 2);
    eq(one('SELECT SUM(total) FROM bills'), 165);
    eq(one('SELECT COUNT(*) FROM customer_repayment_reversals'), 1);
    await policy(60000, 3);
    const part = await create();
    const partial = 'bills/' + part + '/payment';
    await ok(partial, { ...credit(30), customer_id: 'A' }, 'partial');
    eq(one('SELECT balance FROM bills WHERE id=?', part), 135);
    await ok(partial, { method: 'cash', amount: 135, customer_id: 'A' }, 'finish');
    eq(one('SELECT payment_status FROM bills WHERE id=?', part), 'paid');
    const all = await create();
    await ok('bills/' + all + '/payment', { ...credit(165), customer_id: 'A' }, 'full');
    eq(one('SELECT SUM(total) FROM bills'), 495);
    eq(one('SELECT SUM(paid_amount) FROM bills'), 495);
    eq(one("SELECT COUNT(*) FROM customer_ledger_entries WHERE entry_type='charge'"), 3);
    const day = creditBusinessDate();
    const endCash = 20000;
    eq(drawer(), endCash);
    const beforeClose = await ok('reports/x-report?date=' + day);
    eq(beforeClose.xReport.expectedCashCents, endCash);
    eq(beforeClose.xReport.billCount, 3);
    await ok('cash-sessions/' + session + '/close', { counted_cash_cents: endCash });
    await ok('cash-closures', {
      business_date: day,
      opening_float_cents: 0,
      counted_cash_cents: endCash,
    });
    const final = await ok('reports/z-report?date=' + day);
    eq(one("SELECT expected_cash_cents FROM cash_closures WHERE scope='day'"), endCash);
    eq(one("SELECT variance_cents FROM cash_closures WHERE scope='day'"), 0);
    eq((await ok(collect, cash, 'repayment')).receipt_ref, receipt.receipt_ref);
    await denied(collect, cash, 'closed');
    eq((await ok('reports/z-report?date=' + day)).zReport, final.zReport);
    eq(one("SELECT COUNT(*) FROM cash_closures WHERE scope='day'"), 1);
    eq(one('SELECT COUNT(*) FROM customer_repayment_reversals'), 1);
    eq(db.pragma('integrity_check', { simple: true }), 'ok');
    eq(db.pragma('foreign_key_check'), []);
    eq(db.pragma('database_list').filter((x: any) => x.file).length, 1);
    console.log(checks + '/' + checks + ' passed, 0 failed');
  } finally {
    server.close();
    h.closeDatabase();
  }
}
run().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
