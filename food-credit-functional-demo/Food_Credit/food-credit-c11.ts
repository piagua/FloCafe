import type { getDatabase } from './db';

// C1.1 only. Synchronous, deterministic refusal inside the POS transaction.
// The isolated catalogue supplies the ID. No client-provided name is trusted.
export function checkLabCredit(db: ReturnType<typeof getDatabase>, ids: (number | undefined)[]) {
  if (!ids.some(id => id !== undefined)) return;
  const rows = db.prepare("SELECT id FROM payment_methods WHERE lower(trim(name)) = 'fiado'").all() as {id:number}[];
  if (rows.some(row => ids.includes(Number(row.id)))) {
    throw Object.assign(new Error('C1.1 - Fiado rechazado en laboratorio. Seleccione otro medio de pago.'), {
      statusCode: 422, displayCode: 'credit_lab_denied',
    });
  }
}
