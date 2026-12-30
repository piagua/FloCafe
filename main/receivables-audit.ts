import { recordAudit, recordStandaloneAudit } from './services/audit-log';
import { getDatabase } from './db';
export function creditAudit(
  id: string,
  operation: string,
  entityId?: string | number,
  format = 'json',
  outcome: 'success' | 'failure' | 'denied' = 'success',
) {
  const action =
    format === 'business' ? ('customer.updated' as const) : ('customer.reviewed' as const);
  const verbs = [
    'policy',
    'charge',
    'repayment',
    'request',
    'approve',
    'reject',
    'reversal',
    'account',
    'collect',
    'decision',
  ];
  if (!verbs.includes(operation) || !['json', 'business'].includes(format))
    throw Error('Invalid audit action');
  const detail = { receivables: true, operation_id: 'ar.' + operation, format_id: format };
  const entry = {
    actor: { type: 'staff' as const, id },
    action,
    entityId,
    details: detail,
    outcome,
    events: null,
  };
  if (outcome !== 'success') {
    recordStandaloneAudit(entry);
    return;
  }
  const db = getDatabase();
  if (db.inTransaction) recordAudit(entry);
  else db.transaction(() => recordAudit(entry))();
}
