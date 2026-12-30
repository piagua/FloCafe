import { creditAudit } from './receivables-audit';
import { createHash } from 'node:crypto';
import { getCurrencyMinorUnitFactor, resolveTenantCurrency } from './countries';
import { getDatabase, getSettingValue } from './db';

import { quoteCredit, creditBusinessDate } from './customer-credit-policy';
import { closedDayExists } from './services/cash-drawer-movements';
import { hasPermission } from './services/authorization';

type Source =
  | { kind: 'charge'; order: number; bill: number; line: string; due: string }
  | { kind: 'cash'; receipt: string; movement: number }
  | { kind: 'transfer'; receipt: string; reference: string }
  | { kind: 'reversal'; original: number; reason: string };

export type CreditPosting = {
  customer: string;
  currency: string;
  actor: string;
  session: number;
  date: string;
  key: string;
  amountMinor: number;
  source: Source;
};

export function customerBalance(customer: string, currency: string) {
  const row = getDatabase()
    .prepare(
      'SELECT factor,balance_minor FROM customer_credit_balances WHERE customer_id=? AND currency=?',
    )
    .get(customer, currency) as { factor: number; balance_minor: number } | undefined;
  if (!row) throw new Error('Credit account missing');
  return row;
}

// Internal repository only. The authenticated caller owns the transaction that
// persists the bill or drawer movement. This savepoint also rolls back failed allocations.
export function postCustomerCredit(input: CreditPosting) {
  const db = getDatabase();
  if (!db.inTransaction || !db.pragma('foreign_keys', { simple: true })) {
    throw new Error('Native transaction with foreign keys required');
  }
  const { customer, currency, actor, session, date, key, amountMinor, source: s } = input;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
    throw new Error('Invalid minor units');
  if (!Number.isSafeInteger(session) || session <= 0 || !key.trim())
    throw new Error('Invalid posting');
  const charge = s.kind === 'charge' ? s : null;
  const reversal = s.kind === 'reversal' ? s : null;
  const type = charge ? 'charge' : reversal ? 'reversal' : 'repayment';
  const fields = {
    customer,
    currency,
    actor,
    session,
    date,
    key,
    amountMinor,
    type,
    method: charge ? 'customer_credit' : s.kind,
    order: charge?.order ?? null,
    bill: charge?.bill ?? null,
    line: charge?.line ?? null,
    due: charge?.due ?? null,
    original: reversal?.original ?? null,
    note: reversal?.reason.trim() ?? null,
    receipt: s.kind === 'cash' || s.kind === 'transfer' ? s.receipt.trim() : null,
    bank: s.kind === 'transfer' ? s.reference.trim().toUpperCase() : null,
    movement: s.kind === 'cash' ? s.movement : null,
  };
  const hash = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  return db.transaction(() => {
    if (
      !hasPermission(actor, 'payments.take') ||
      !hasPermission(
        actor,
        charge ? 'credit.charge' : reversal ? 'credit.approve' : 'credit.collect',
      )
    )
      throw new Error('Credit permission denied');
    const existing = db
      .prepare(
        'SELECT id,request_hash,balance_after_minor FROM customer_ledger_entries WHERE operation_key=?',
      )
      .get(key) as { id: number; request_hash: string; balance_after_minor: number } | undefined;
    if (existing) {
      if (existing.request_hash !== hash) throw new Error('Conflicting credit operation');
      return { id: existing.id, balanceMinor: existing.balance_after_minor };
    }
    if (!db.prepare("SELECT 1 FROM cash_sessions WHERE id=? AND status='open'").get(session)) {
      throw new Error('Open session required');
    }
    if (date !== creditBusinessDate()) throw new Error('Stale business date');
    if (closedDayExists(db, date)) throw new Error('Business day closed');
    if (charge) {
      const quote = quoteCredit(actor, customer, currency, amountMinor);
      if (date !== quote.date || charge.due !== quote.due)
        throw new Error('Invalid credit due date');
      if (!quote.allowed) throw new Error('Credit blocked: ' + quote.reason);
    }
    const configured = resolveTenantCurrency(
      getSettingValue('currency'),
      getSettingValue('country') || '',
    );
    const account = customerBalance(customer, currency);
    if (currency !== configured || account.factor !== getCurrencyMinorUnitFactor(currency)) {
      throw new Error('Credit currency mismatch');
    }
    const balanceMinor = account.balance_minor + (charge ? amountMinor : -amountMinor);
    if (!Number.isSafeInteger(balanceMinor) || balanceMinor < 0) throw new Error('Invalid balance');
    const id = Number(
      db
        .prepare(`
      INSERT INTO customer_ledger_entries
        (customer_id,currency,factor,operation_key,request_hash,entry_type,amount_minor,
         balance_after_minor,created_by,business_date,cash_session_id,order_id,bill_id,
         payment_line_id,due_date,payment_method,receipt_ref,drawer_movement_id,
         bank_reference,original_entry_id,note)
      VALUES (@customer,@currency,@factor,@key,@hash,@type,@amountMinor,@balanceMinor,
        @actor,@date,@session,@order,@bill,@line,@due,@method,@receipt,@movement,@bank,@original,@note)
    `)
        .run({ ...fields, factor: account.factor, balanceMinor, hash }).lastInsertRowid,
    );
    if (type === 'repayment') {
      const charges = db
        .prepare(`
        SELECT id,open_minor FROM customer_credit_outstanding
        WHERE customer_id=? AND currency=? AND open_minor>0 ORDER BY due_date,business_date,id
      `)
        .all(customer, currency) as { id: number; open_minor: number }[];
      const allocate = db.prepare(
        'INSERT INTO customer_credit_allocations(repayment_id,charge_id,amount_minor) VALUES (?,?,?)',
      );
      let left = amountMinor;
      for (const item of charges) {
        const applied = Math.min(left, item.open_minor);
        allocate.run(id, item.id, applied);
        left -= applied;
        if (!left) break;
      }
      if (left) throw new Error('Unallocated repayment');
    }
    creditAudit(actor, type, customer, 'business');
    return { id, balanceMinor };
  })();
}
