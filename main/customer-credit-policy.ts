import { creditAudit } from './receivables-audit';
import {
  getDatabase,
  getSettingValue,
  localDateInTimezone,
  tenantBusinessDayStartTime,
} from './db';
import { getCurrencyMinorUnitFactor, resolveTenantCurrency } from './countries';
import { hasPermission } from './services/authorization';
import { closedDayExists, tenantTimezone } from './services/cash-drawer-movements';

export function creditBusinessDate(): string {
  return localDateInTimezone(new Date(Date.now()), tenantTimezone(), tenantBusinessDayStartTime());
}

export function fortnightDue(date: string): string {
  const instant = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid business date');
  }
  if (instant.getUTCDate() <= 15) return date.slice(0, 8) + '15';
  instant.setUTCMonth(instant.getUTCMonth() + 1, 0);
  return instant.toISOString().slice(0, 10);
}

type Policy = {
  customer: string;
  currency: string;
  actor: string;
  limitMinor: number;
  graceDays: number;
  status: 'active' | 'suspended';
  expectedRevision: number;
};
const configuredCurrency = () =>
  resolveTenantCurrency(getSettingValue('currency'), getSettingValue('country') || '');

function latestRevision(customer: string, currency: string) {
  return getDatabase()
    .prepare(`
    SELECT COALESCE(MAX(revision),0) FROM customer_credit_policies
    WHERE customer_id=? AND currency=?
  `)
    .pluck()
    .get(customer, currency) as number;
}

// Server-only. The caller supplies the identity from its authenticated session.
export function configureCredit(policy: Policy) {
  const db = getDatabase();
  const { customer, currency, actor, limitMinor, graceDays, status, expectedRevision } = policy;
  if (
    !Number.isSafeInteger(limitMinor) ||
    limitMinor < 0 ||
    !Number.isSafeInteger(graceDays) ||
    graceDays < 0 ||
    !['active', 'suspended'].includes(status)
  )
    throw new Error('Invalid credit policy');
  return db
    .transaction(() => {
      if (
        !hasPermission(actor, 'customers.maintenance') ||
        !hasPermission(actor, 'credit.configure')
      )
        throw new Error('Credit policy denied');
      if (currency !== configuredCurrency()) throw new Error('Credit currency mismatch');
      if (!customer.trim() || !db.prepare('SELECT 1 FROM customers WHERE id=?').get(customer)) {
        throw new Error('Unknown customer');
      }
      if (latestRevision(customer, currency) !== expectedRevision) throw new Error('Stale policy');
      const factor = getCurrencyMinorUnitFactor(currency);
      const changed = db
        .prepare(`
      INSERT INTO customer_credit_accounts(customer_id,currency,factor,status,limit_minor)
      VALUES (?,?,?,?,?) ON CONFLICT(customer_id,currency) DO UPDATE SET
        status=excluded.status,limit_minor=excluded.limit_minor
      WHERE factor=excluded.factor
    `)
        .run(customer, currency, factor, status, limitMinor);
      if (changed.changes !== 1) throw new Error('Credit factor mismatch');
      if (
        !db
          .prepare("SELECT date(?,'+'||?||' days','+1 day')")
          .pluck()
          .get(fortnightDue(creditBusinessDate()), graceDays)
      )
        throw new Error('Invalid grace days');
      const revision = expectedRevision + 1;
      db.prepare(`
      INSERT INTO customer_credit_policies
        (customer_id,currency,revision,status,limit_minor,grace_days,created_by)
      VALUES (?,?,?,?,?,?,?)
    `).run(customer, currency, revision, status, limitMinor, graceDays, actor);
      creditAudit(actor, 'policy', customer, 'business');
      return revision;
    })
    .immediate();
}

type Account = {
  is_active: number;
  status: string;
  balance_minor: number;
  limit_minor: number;
  factor: number;
  overdue_minor: number;
  grace_days: number;
};

// A quote never consumes capacity. The posting path calls this again inside its write transaction.
export function quoteCredit(
  actor: string,
  customer: string,
  currency: string,
  amountMinor: number,
) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
    throw new Error('Invalid minor units');
  const db = getDatabase();
  return db.transaction(() => {
    if (!hasPermission(actor, 'payments.take') || !hasPermission(actor, 'credit.charge'))
      throw new Error('Credit permission denied');
    if (!customer.trim()) throw new Error('Customer required');
    if (currency !== configuredCurrency()) throw new Error('Credit currency mismatch');
    const date = creditBusinessDate();
    const account = db
      .prepare(`
      SELECT b.*, c.is_active, COALESCE((SELECT grace_days FROM customer_credit_policies p
        WHERE p.customer_id=b.customer_id AND p.currency=b.currency
        ORDER BY p.revision DESC LIMIT 1),0) AS grace_days,
        COALESCE((SELECT SUM(o.open_minor) FROM customer_credit_outstanding o
          JOIN customer_charge_terms t ON t.charge_id=o.id
          WHERE o.customer_id=b.customer_id AND o.currency=b.currency
            AND t.overdue_from<=? AND o.open_minor>0),0) AS overdue_minor
      FROM customer_credit_balances b JOIN customers c ON c.id=b.customer_id
      WHERE b.customer_id=? AND b.currency=?
    `)
      .get(date, customer, currency) as Account | undefined;
    if (!account) throw new Error('Credit account missing');
    if (account.factor !== getCurrencyMinorUnitFactor(currency))
      throw new Error('Credit factor mismatch');
    const blocked = !account.is_active
      ? 'inactive'
      : account.status !== 'active'
        ? 'suspended'
        : closedDayExists(db, date)
          ? 'closed_day'
          : account.overdue_minor
            ? 'overdue'
            : null;
    const availableMinor = blocked ? 0 : Math.max(0, account.limit_minor - account.balance_minor);
    const reason = blocked ?? (amountMinor > availableMinor ? 'limit' : null);
    return {
      date,
      due: fortnightDue(date),
      graceDays: account.grace_days,
      revision: latestRevision(customer, currency),
      currency,
      factor: account.factor,
      balanceMinor: account.balance_minor,
      limitMinor: account.limit_minor,
      overdueMinor: account.overdue_minor,
      availableMinor,
      reason,
      allowed: reason === null,
      maxCreditMinor: Math.min(amountMinor, availableMinor),
      remainderMinor: Math.max(0, amountMinor - availableMinor),
    };
  })();
}
