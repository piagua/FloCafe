import type Database from 'better-sqlite3';

export function protectCredit(db: Database.Database) {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS ar_bill_guard BEFORE UPDATE OF customer_id,order_id,payment_details,payment_status ON bills
    WHEN EXISTS(SELECT 1 FROM customer_ledger_entries e WHERE e.bill_id=OLD.id AND
      (NEW.customer_id IS NOT e.customer_id OR NEW.order_id IS NOT e.order_id OR
        NEW.payment_status NOT IN ('paid','partial') OR NOT EXISTS (
          SELECT 1 FROM json_each(NEW.payment_details) p
          WHERE json_extract(p.value,'$.method')='customer_credit'
            AND json_extract(p.value,'$.transaction_id')=e.payment_line_id
            AND json_extract(p.value,'$.amount')=e.amount_minor*1.0/e.factor)))
    BEGIN SELECT RAISE(ABORT,'Protected credit payment'); END;
    CREATE TRIGGER IF NOT EXISTS ar_order_guard BEFORE UPDATE OF customer_id ON orders
    WHEN NEW.customer_id IS NOT OLD.customer_id AND EXISTS(
      SELECT 1 FROM customer_ledger_entries WHERE order_id=OLD.id)
    BEGIN SELECT RAISE(ABORT,'Protected credit customer'); END;
  `);
}

export function migrateRepayments(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_repayment_reversals(
      repayment_id INTEGER PRIMARY KEY REFERENCES customer_ledger_entries(id),
      reference TEXT NOT NULL UNIQUE, reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 240),
      actor TEXT NOT NULL REFERENCES users(id), session_id INTEGER NOT NULL REFERENCES cash_sessions(id),
      business_date TEXT NOT NULL, movement_id INTEGER UNIQUE REFERENCES cash_drawer_movements(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS ar_guard_compensation BEFORE INSERT ON customer_repayment_reversals
    WHEN EXISTS(SELECT 1 FROM customer_repayment_reversals WHERE repayment_id=NEW.repayment_id OR reference=NEW.reference OR movement_id=NEW.movement_id)
      OR NOT EXISTS(SELECT 1 FROM customer_ledger_entries p WHERE p.id=NEW.repayment_id AND p.entry_type='repayment'
        AND ((p.payment_method='transfer' AND NEW.movement_id IS NULL) OR
        (p.payment_method='cash' AND EXISTS(SELECT 1 FROM cash_drawer_movements m WHERE m.id=NEW.movement_id
          AND m.movement_type='pay_out' AND m.amount_cents=p.amount_minor AND m.cash_session_id=NEW.session_id
          AND m.created_by=NEW.actor AND m.business_date=NEW.business_date AND m.voided_at IS NULL))))
    BEGIN SELECT RAISE(ABORT,'Invalid repayment reversal'); END;
    CREATE TRIGGER IF NOT EXISTS ar_guard_update BEFORE UPDATE ON customer_repayment_reversals
    BEGIN SELECT RAISE(ABORT,'Immutable reversal'); END;
    CREATE TRIGGER IF NOT EXISTS ar_guard_delete BEFORE DELETE ON customer_repayment_reversals
    BEGIN SELECT RAISE(ABORT,'Immutable reversal'); END;
    CREATE TRIGGER IF NOT EXISTS ar_drawer_guard BEFORE UPDATE OF voided_at,amount_cents,movement_type,cash_session_id ON cash_drawer_movements
    WHEN EXISTS (SELECT 1 FROM customer_ledger_entries WHERE drawer_movement_id=OLD.id)
      OR EXISTS (SELECT 1 FROM customer_repayment_reversals WHERE movement_id=OLD.id)
    BEGIN SELECT RAISE(ABORT,'Protected credit movement'); END;
  `);
}

export function migrateApprovals(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_credit_requests(
      id TEXT PRIMARY KEY, repayment_id INTEGER NOT NULL REFERENCES customer_ledger_entries(id),
      requester TEXT NOT NULL REFERENCES users(id), reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 240),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT;
    CREATE TABLE IF NOT EXISTS customer_credit_decisions(
      request_id TEXT PRIMARY KEY REFERENCES customer_credit_requests(id),
      approver TEXT NOT NULL REFERENCES users(id), decision TEXT NOT NULL CHECK(decision IN ('approve','reject')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS ar_double_auth BEFORE INSERT ON customer_credit_decisions
    WHEN NOT EXISTS(SELECT 1 FROM customer_credit_requests WHERE id=NEW.request_id AND requester<>NEW.approver)
      OR EXISTS(SELECT 1 FROM customer_credit_decisions WHERE request_id=NEW.request_id)
    BEGIN SELECT RAISE(ABORT,'Independent approver required'); END;
    CREATE TRIGGER IF NOT EXISTS ar_authorized_reversal BEFORE INSERT ON customer_repayment_reversals
    WHEN NOT EXISTS(SELECT 1 FROM customer_credit_requests r JOIN customer_credit_decisions d ON r.id=d.request_id
      WHERE r.repayment_id=NEW.repayment_id AND d.decision='approve' AND d.approver=NEW.actor AND r.reason=NEW.reason)
    BEGIN SELECT RAISE(ABORT,'Review required'); END;
    CREATE TRIGGER IF NOT EXISTS ar_unique_request BEFORE INSERT ON customer_credit_requests
    WHEN EXISTS(SELECT 1 FROM customer_credit_requests r LEFT JOIN customer_credit_decisions d ON r.id=d.request_id
      WHERE r.id=NEW.id OR (r.repayment_id=NEW.repayment_id AND COALESCE(d.decision,'pending')<>'reject'))
    BEGIN SELECT RAISE(ABORT,'Already requested'); END;
  `);
  for (const table of ['customer_credit_requests', 'customer_credit_decisions']) {
    for (const action of ['UPDATE', 'DELETE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_${action} BEFORE ${action} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Immutable credit audit'); END;`);
    }
  }
}
