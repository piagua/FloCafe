import { creditAudit } from '../receivables-audit';
import { Router, type Request } from 'express';
import { getDatabase, getSettingValue } from '../db';
import { getCurrencyMinorUnitFactor, resolveTenantCurrency } from '../countries';
import { configureCredit, quoteCredit, creditBusinessDate } from '../customer-credit-policy';
import { hasPermission } from '../services/authorization';
import { getOpenSession } from '../services/shift-session-gate';
import { insertCashDrawerMovement, closedDayExists } from '../services/cash-drawer-movements';
import { postCustomerCredit } from '../customer-credit';
import { randomUUID } from 'node:crypto';

export const creditRoutes = Router();
type Action = 'charge' | 'configure' | 'collect' | 'approve';
export function creditAllowed(id: string, action: Action) {
  return (
    hasPermission(
      id,
      action === 'configure' || action === 'approve' ? 'customers.maintenance' : 'payments.take',
    ) && hasPermission(id, `credit.${action}` as const)
  );
}
function actor(req: Request) {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}
function currency() {
  return resolveTenantCurrency(getSettingValue('currency'), getSettingValue('country') || '');
}
function readAccount(customer: string, id: string) {
  const db = getDatabase();
  const unit = currency();
  const row = db
    .prepare(`SELECT a.status, a.limit_minor, a.balance_minor, a.factor,
    COALESCE(MAX(p.revision),0) AS revision, COALESCE(p.grace_days,0) AS grace_days
    FROM customer_credit_balances a LEFT JOIN customer_credit_policies p
    ON p.customer_id=a.customer_id AND p.currency=a.currency
    WHERE a.customer_id=? AND a.currency=? GROUP BY a.customer_id,a.currency`)
    .get(customer, unit) as
    | {
        status: string;
        limit_minor: number;
        balance_minor: number;
        factor: number;
        revision: number;
        grace_days: number;
      }
    | undefined;
  const canCharge = creditAllowed(id, 'charge');
  const canConfigure = creditAllowed(id, 'configure');
  const canCollect = creditAllowed(id, 'collect');
  const canApprove = creditAllowed(id, 'approve');
  if (!canCharge && !canConfigure && !canCollect && !canApprove) throw new Error('Denied');
  const quote = row && canCharge ? quoteCredit(id, customer, unit, 1) : null;
  return {
    customer,
    currency: unit,
    factor: getCurrencyMinorUnitFactor(unit),
    canConfigure,
    canCharge,
    canCollect,
    canApprove,
    row: row || null,
    quote,
    history: history(customer, unit),
    requests: requests(customer, unit, id),
  };
}
creditRoutes.get('/credit/:customer', (req, res) => {
  try {
    const data = readAccount(req.params.customer, actor(req));
    creditAudit(actor(req), 'account', req.params.customer);
    res.set('Cache-Control', 'no-store').json(data);
  } catch {
    res.status(403).json({ code: 'credit_blocked' });
  }
});
creditRoutes.post('/credit/:customer/policy', (req, res) => {
  const id = actor(req);
  if (!creditAllowed(id, 'configure')) {
    if (id) creditAudit(id, 'policy', undefined, 'business', 'denied');
    return void res.status(403).json({ code: 'credit_blocked' });
  }
  try {
    const { limitMinor, graceDays, status, expectedRevision } = req.body;
    if (req.body.currency !== currency()) throw new Error('Currency changed');
    const revision = configureCredit({
      customer: req.params.customer,
      currency: currency(),
      actor: id,
      limitMinor,
      graceDays,
      status,
      expectedRevision,
    });
    res.json({ revision });
  } catch {
    creditAudit(id, 'policy', undefined, 'business', 'failure');
    res.status(409).json({ code: 'credit_blocked' });
  }
});

function history(customer: string, unit: string) {
  return getDatabase()
    .prepare(`SELECT e.id,e.receipt_ref,e.amount_minor,e.balance_after_minor,e.factor,
    e.payment_method,e.created_at,e.business_date,e.created_by,e.cash_session_id,x.reference AS reversed
    FROM customer_ledger_entries e LEFT JOIN customer_repayment_reversals x ON x.repayment_id=e.id
    WHERE e.customer_id=? AND e.currency=? AND e.entry_type='repayment' ORDER BY e.id DESC`)
    .all(customer, unit);
}
function receipt(customer: string, unit: string, id: number) {
  return (history(customer, unit) as Array<{ id: number }>).find((r) => r.id === id);
}
function settle(
  customer: string,
  id: string,
  body: { amountMinor: number; method: string; currency: string; reference?: string },
  attempt: string,
) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(attempt)) throw Error('Missing key');
  const db = getDatabase();
  return db
    .transaction(() => {
      const { amountMinor, method } = body;
      const unit = currency();
      if (
        unit !== body.currency ||
        !Number.isSafeInteger(amountMinor) ||
        amountMinor <= 0 ||
        !['transfer', 'cash'].includes(method)
      )
        throw Error('Invalid repayment');
      const bank =
        method === 'transfer' && typeof body.reference === 'string'
          ? body.reference.trim().toUpperCase()
          : '';
      if (method === 'transfer' && (!bank || bank.length > 100)) throw Error('Invalid transfer');
      const key = 'repay-' + attempt;
      const old = db
        .prepare('SELECT * FROM customer_ledger_entries WHERE operation_key=?')
        .get(key) as
        | {
            id: number;
            created_by: string;
            customer_id: string;
            currency: string;
            amount_minor: number;
            payment_method: string;
            bank_reference: string | null;
          }
        | undefined;
      if (old) {
        if (
          old.created_by !== id ||
          old.customer_id !== customer ||
          old.currency !== unit ||
          old.amount_minor !== amountMinor ||
          old.payment_method !== method ||
          (old.bank_reference || '') !== bank
        )
          throw Error('Conflict');
        return receipt(customer, unit, old.id);
      }
      const session = getOpenSession(db, id);
      const date = creditBusinessDate();
      if (!session || closedDayExists(db, date)) throw Error('Session closed');
      const ref = 'AR-' + randomUUID();
      const source =
        method === 'cash'
          ? {
              kind: 'cash' as const,
              receipt: ref,
              movement: insertCashDrawerMovement(db, {
                businessDate: date,
                movementType: 'pay_in',
                amountCents: amountMinor,
                reason: ref,
                createdBy: id,
                cashSessionId: session.id,
              }),
            }
          : { kind: 'transfer' as const, receipt: ref, reference: bank };
      const result = postCustomerCredit({
        customer,
        currency: unit,
        actor: id,
        session: session.id,
        date,
        key,
        amountMinor,
        source,
      });
      return receipt(customer, unit, result.id);
    })
    .immediate();
}
function compensate(customer: string, id: string, repayment: number, reason: string) {
  const db = getDatabase();
  if (
    !db.inTransaction ||
    !Number.isSafeInteger(repayment) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 240
  )
    throw Error('Invalid reversal');
  const unit = currency();
  const line = db
    .prepare(`SELECT * FROM customer_ledger_entries WHERE id=? AND entry_type='repayment'
    AND customer_id=? AND currency=?`)
    .get(repayment, customer, unit) as
    | { factor: number; receipt_ref: string; payment_method: string; amount_minor: number }
    | undefined;
  if (
    !line ||
    db.prepare('SELECT 1 FROM customer_repayment_reversals WHERE repayment_id=?').get(repayment)
  )
    throw Error('Invalid repayment');
  const session = getOpenSession(db, id),
    date = creditBusinessDate();
  if (!session || closedDayExists(db, date) || line.factor !== getCurrencyMinorUnitFactor(unit))
    throw Error('Session unavailable');
  const ref = 'REV-' + line.receipt_ref;
  const movement =
    line.payment_method === 'cash'
      ? insertCashDrawerMovement(db, {
          businessDate: date,
          movementType: 'pay_out',
          amountCents: line.amount_minor,
          reason: ref,
          createdBy: id,
          cashSessionId: session.id,
        })
      : null;
  db.prepare(`INSERT INTO customer_repayment_reversals
    (repayment_id,reference,reason,actor,session_id,business_date,movement_id) VALUES (?,?,?,?,?,?,?)`).run(
    repayment,
    ref,
    reason.trim(),
    id,
    session.id,
    date,
    movement,
  );
  return receipt(customer, unit, repayment);
}
creditRoutes.post('/credit/:customer/collect', (req, res) => {
  const id = actor(req);
  if (!creditAllowed(id, 'collect')) {
    if (id) creditAudit(id, 'collect', undefined, 'business', 'denied');
    return void res.status(403).json({ code: 'credit_blocked' });
  }
  try {
    res.json(settle(req.params.customer, id, req.body, req.get('Idempotency-Key') || ''));
  } catch {
    creditAudit(id, 'collect', undefined, 'business', 'failure');
    res.status(409).json({ code: 'credit_blocked' });
  }
});
function requests(customer: string, unit: string, id: string) {
  return getDatabase()
    .prepare(`SELECT r.id,r.repayment_id,r.reason,r.requester,r.created_at,d.approver,d.decision,
    r.requester<>? AS independent FROM customer_credit_requests r JOIN customer_ledger_entries p
    ON p.id=r.repayment_id LEFT JOIN customer_credit_decisions d ON d.request_id=r.id
    WHERE p.customer_id=? AND p.currency=? ORDER BY r.created_at DESC`)
    .all(id, customer, unit);
}
creditRoutes.post('/credit/:customer/request', (req, res) => {
  const id = actor(req);
  if (!creditAllowed(id, 'collect')) {
    if (id) creditAudit(id, 'collect', undefined, 'business', 'denied');
    return void res.status(403).json({ code: 'credit_blocked' });
  }
  try {
    const db = getDatabase();
    const key = randomUUID();
    db.transaction(() => {
      const { id: line, reason } = req.body;
      if (
        typeof reason !== 'string' ||
        !Number.isSafeInteger(line) ||
        !reason.trim() ||
        reason.length > 240
      )
        throw Error();
      if (
        !db
          .prepare(`SELECT 1 FROM customer_ledger_entries p WHERE p.id=? AND p.customer_id=? AND p.currency=?
        AND p.entry_type='repayment' AND NOT EXISTS (SELECT 1 FROM customer_repayment_reversals WHERE repayment_id=p.id)`)
          .get(line, req.params.customer, currency())
      )
        throw Error();
      db.prepare(
        'INSERT INTO customer_credit_requests(id,repayment_id,requester,reason) VALUES(?,?,?,?)',
      ).run(key, line, id, reason.trim());
      creditAudit(id, 'request', req.params.customer, 'business');
    }).immediate();
    res.status(201).json({ id: key });
  } catch {
    creditAudit(id, 'request', undefined, 'business', 'failure');
    res.status(409).json({ code: 'credit_blocked' });
  }
});
creditRoutes.post('/credit/:customer/decision', (req, res) => {
  const id = actor(req);
  if (!creditAllowed(id, 'approve')) {
    if (id) creditAudit(id, 'decision', undefined, 'business', 'denied');
    return void res.status(403).json({ code: 'credit_blocked' });
  }
  try {
    const db = getDatabase();
    const result = db
      .transaction(() => {
        const { id: key, decision } = req.body;
        const pending = db
          .prepare(`SELECT r.* FROM customer_credit_requests r JOIN customer_ledger_entries p ON p.id=r.repayment_id
        WHERE r.id=? AND p.customer_id=? AND p.currency=?`)
          .get(key, req.params.customer, currency()) as
          | { requester: string; repayment_id: number; reason: string }
          | undefined;
        if (!pending || pending.requester === id || !['approve', 'reject'].includes(decision))
          throw Error();
        db.prepare(
          'INSERT INTO customer_credit_decisions(request_id,approver,decision) VALUES(?,?,?)',
        ).run(key, id, decision);
        creditAudit(id, decision, req.params.customer, 'business');
        if (decision === 'approve')
          return compensate(req.params.customer, id, pending.repayment_id, pending.reason);
        return { decision };
      })
      .immediate();
    res.json(result);
  } catch {
    creditAudit(id, 'decision', undefined, 'business', 'failure');
    res.status(409).json({ code: 'credit_blocked' });
  }
});

function canSubmitCredit(req: Request) {
  const lines = Array.isArray(req.body?.payments) ? req.body.payments : [req.body];
  return (
    !lines.some((line: { method?: string } | null) => line?.method === 'customer_credit') ||
    creditAllowed(actor(req), 'charge')
  );
}

export function requireCreditCharge(
  failure: (req: Request, point: string, message: string, code: string) => Record<string, unknown>,
): import('express').RequestHandler {
  return (req, res, next) => {
    if (canSubmitCredit(req)) return next();
    res
      .status(403)
      .json(
        failure(
          req,
          'fc.backend.payment.create.validation',
          'Credit permission required',
          'credit_blocked',
        ),
      );
  };
}
