import type Database from 'better-sqlite3';

// Run inside FloCafe's versioned migration transaction. One merchant per database.
export function migrateCustomerCredit(db: Database.Database): void {
  // The entry also records the idempotency key and the original result.
  const schema = `
    CREATE TABLE customer_credit_accounts (
      customer_id TEXT NOT NULL REFERENCES customers(id),
      currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
      factor INTEGER NOT NULL CHECK(factor IN (1,10,100,1000,10000)),
      status TEXT NOT NULL DEFAULT 'suspended' CHECK(status IN ('active','suspended')),
      limit_minor INTEGER NOT NULL DEFAULT 0 CHECK(limit_minor BETWEEN 0 AND 9007199254740991),
      PRIMARY KEY(customer_id,currency),
      UNIQUE(customer_id,currency,factor)
    ) STRICT;

    CREATE TABLE customer_ledger_entries (
      id INTEGER PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
      customer_id TEXT NOT NULL,
      currency TEXT NOT NULL,
      factor INTEGER NOT NULL,
      operation_key TEXT NOT NULL UNIQUE CHECK(length(trim(operation_key)) BETWEEN 1 AND 128),
      request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
      entry_type TEXT NOT NULL CHECK(entry_type IN ('charge','repayment','reversal')),
      amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 1 AND 9007199254740991),
      balance_after_minor INTEGER NOT NULL CHECK(balance_after_minor BETWEEN 0 AND 9007199254740991),
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      business_date TEXT NOT NULL CHECK(date(business_date,'+0 days') IS business_date),
      cash_session_id INTEGER NOT NULL REFERENCES cash_sessions(id),
      order_id INTEGER REFERENCES orders(id),
      bill_id INTEGER REFERENCES bills(id),
      payment_line_id TEXT UNIQUE,
      due_date TEXT CHECK(due_date IS NULL OR
        (date(due_date,'+0 days') IS due_date AND due_date >= business_date)),
      payment_method TEXT NOT NULL,
      receipt_ref TEXT UNIQUE,
      drawer_movement_id INTEGER UNIQUE REFERENCES cash_drawer_movements(id),
      bank_reference TEXT UNIQUE,
      original_entry_id INTEGER UNIQUE REFERENCES customer_ledger_entries(id),
      note TEXT,
      FOREIGN KEY(customer_id,currency,factor)
        REFERENCES customer_credit_accounts(customer_id,currency,factor),
      CHECK((entry_type='charge' AND order_id IS NOT NULL AND bill_id IS NOT NULL
        AND payment_line_id IS NOT NULL AND length(trim(payment_line_id))>0
        AND payment_method='customer_credit' AND due_date IS NOT NULL)
        OR (entry_type<>'charge' AND order_id IS NULL AND bill_id IS NULL
        AND payment_line_id IS NULL AND due_date IS NULL)),
      CHECK((entry_type='repayment' AND receipt_ref IS NOT NULL AND length(trim(receipt_ref))>0
        AND ((payment_method='cash' AND drawer_movement_id IS NOT NULL AND bank_reference IS NULL)
          OR (payment_method='transfer' AND drawer_movement_id IS NULL AND bank_reference IS NOT NULL
            AND bank_reference=upper(trim(bank_reference)) AND length(bank_reference)>0)))
        OR (entry_type<>'repayment' AND receipt_ref IS NULL AND drawer_movement_id IS NULL
          AND bank_reference IS NULL)),
      CHECK((entry_type='reversal' AND original_entry_id IS NOT NULL AND payment_method='reversal'
        AND note IS NOT NULL AND length(trim(note))>0)
        OR (entry_type<>'reversal' AND original_entry_id IS NULL))
    ) STRICT;
    CREATE INDEX customer_ledger_by_account ON customer_ledger_entries(customer_id,currency,id);
    CREATE INDEX customer_ledger_by_bill ON customer_ledger_entries(bill_id);
    CREATE TABLE customer_credit_allocations (
      repayment_id INTEGER NOT NULL REFERENCES customer_ledger_entries(id),
      charge_id INTEGER NOT NULL REFERENCES customer_ledger_entries(id),
      amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 1 AND 9007199254740991),
      PRIMARY KEY(repayment_id,charge_id)
    ) STRICT;
    CREATE INDEX customer_allocations_by_charge ON customer_credit_allocations(charge_id);

    CREATE VIEW customer_credit_balances AS
      SELECT a.customer_id,a.currency,a.factor,a.status,a.limit_minor,
        COALESCE(SUM(CASE WHEN e.entry_type='charge' THEN e.amount_minor
          WHEN e.entry_type='repayment' THEN -e.amount_minor ELSE 0 END),0) AS balance_minor
      FROM customer_credit_accounts a
      LEFT JOIN customer_ledger_entries e ON e.customer_id=a.customer_id AND e.currency=a.currency
        AND NOT EXISTS(SELECT 1 FROM customer_ledger_entries r WHERE r.original_entry_id=e.id) AND NOT EXISTS (SELECT 1 FROM customer_repayment_reversals x WHERE x.repayment_id=e.id)
      GROUP BY a.customer_id,a.currency;

    CREATE VIEW customer_credit_outstanding AS
      SELECT c.id,c.customer_id,c.currency,c.due_date,c.business_date,
        c.amount_minor - COALESCE((SELECT SUM(a.amount_minor) FROM customer_credit_allocations a
          WHERE a.charge_id=c.id AND NOT EXISTS
            (SELECT 1 FROM customer_ledger_entries r WHERE r.original_entry_id=a.repayment_id) AND NOT EXISTS (SELECT 1 FROM customer_repayment_reversals x WHERE x.repayment_id=a.repayment_id)),0)
          AS open_minor
      FROM customer_ledger_entries c WHERE c.entry_type='charge'
        AND NOT EXISTS (SELECT 1 FROM customer_ledger_entries r WHERE r.original_entry_id=c.id);

    CREATE TRIGGER customer_ledger_validate BEFORE INSERT ON customer_ledger_entries BEGIN
      SELECT RAISE(ABORT,'duplicate credit entry') WHERE EXISTS (
        SELECT 1 FROM customer_ledger_entries WHERE id=NEW.id OR operation_key=NEW.operation_key
          OR payment_line_id=NEW.payment_line_id OR receipt_ref=NEW.receipt_ref
          OR drawer_movement_id=NEW.drawer_movement_id OR bank_reference=NEW.bank_reference
          OR original_entry_id=NEW.original_entry_id);
      SELECT RAISE(ABORT,'invalid charge source') WHERE NEW.entry_type='charge' AND NOT EXISTS (
        SELECT 1 FROM bills b JOIN orders o ON o.id=b.order_id
        WHERE b.id=NEW.bill_id AND o.id=NEW.order_id AND b.customer_id=NEW.customer_id
          AND o.customer_id=NEW.customer_id AND b.payment_status IN ('partial','paid')
          AND (SELECT count(*) FROM json_each(b.payment_details) p
            WHERE json_extract(p.value,'$.transaction_id')=NEW.payment_line_id)=1
          AND EXISTS (SELECT 1 FROM json_each(b.payment_details) p
            WHERE json_extract(p.value,'$.transaction_id')=NEW.payment_line_id
              AND json_extract(p.value,'$.method')='customer_credit'
              AND json_type(p.value,'$.amount') IN ('integer','real')
              AND json_extract(p.value,'$.amount')=NEW.amount_minor*1.0/NEW.factor));
      SELECT RAISE(ABORT,'invalid drawer link') WHERE NEW.payment_method='cash' AND NOT EXISTS(
        SELECT 1 FROM cash_drawer_movements WHERE id=NEW.drawer_movement_id
          AND cash_session_id=NEW.cash_session_id AND movement_type='pay_in'
          AND business_date=NEW.business_date AND amount_cents=NEW.amount_minor
          AND created_by=NEW.created_by AND voided_at IS NULL);
      SELECT RAISE(ABORT,'invalid reversal') WHERE NEW.entry_type='reversal' AND NOT EXISTS(
        SELECT 1 FROM customer_credit_outstanding WHERE id=NEW.original_entry_id
          AND customer_id=NEW.customer_id AND currency=NEW.currency AND open_minor=NEW.amount_minor
          AND open_minor=(SELECT amount_minor FROM customer_ledger_entries WHERE id=NEW.original_entry_id));
      SELECT RAISE(ABORT,'invalid credit balance') WHERE NOT EXISTS (
        SELECT 1 FROM customer_credit_balances WHERE customer_id=NEW.customer_id
          AND currency=NEW.currency AND factor=NEW.factor
          AND NEW.balance_after_minor=balance_minor+
            CASE WHEN NEW.entry_type='charge' THEN NEW.amount_minor ELSE -NEW.amount_minor END
          AND (NEW.entry_type<>'charge' OR (status='active' AND NEW.balance_after_minor<=limit_minor)));
    END;
    CREATE TRIGGER customer_allocation_validate BEFORE INSERT ON customer_credit_allocations BEGIN
      SELECT RAISE(ABORT,'invalid credit allocation') WHERE NOT EXISTS(
        SELECT 1 FROM customer_ledger_entries p JOIN customer_credit_outstanding c
          ON p.customer_id=c.customer_id AND p.currency=c.currency
        WHERE p.id=NEW.repayment_id AND p.entry_type='repayment' AND c.id=NEW.charge_id
          AND c.id<p.id AND c.open_minor>=NEW.amount_minor
          AND NOT EXISTS(SELECT 1 FROM customer_credit_allocations
            WHERE repayment_id=p.id AND charge_id=c.id)
          AND NEW.amount_minor<=p.amount_minor-COALESCE((SELECT SUM(amount_minor)
            FROM customer_credit_allocations WHERE repayment_id=p.id),0));
    END;
  `;
  installCreditObjects(db, schema, ['customer_ledger_entries', 'customer_credit_allocations']);
}

function installCreditObjects(db: Database.Database, schema: string, tables: string[]) {
  // Older upgrade paths may replay a migration. Only accept identical objects.
  const definitions = schema.trim().split(/\n    (?=CREATE )/);
  for (const table of tables) {
    for (const action of ['UPDATE', 'DELETE']) {
      definitions.push(`CREATE TRIGGER ${table}_no_${action} BEFORE ${action} ON ${table}
        BEGIN SELECT RAISE(ABORT,'credit history is immutable'); END;`);
    }
  }
  const find = db.prepare('SELECT sql FROM sqlite_master WHERE name=?');
  for (const definition of definitions) {
    const sql = definition.trim().replace(/;$/, '');
    const name = /^CREATE (?:TABLE|VIEW|INDEX|TRIGGER) (\w+)/.exec(sql)?.[1];
    if (!name) throw new Error('Invalid credit schema declaration');
    const existing = find.get(name) as { sql: string } | undefined;
    if (!existing) db.exec(sql);
    else if (existing.sql !== sql) throw new Error('Incompatible credit schema: ' + name);
  }
}

export function migrateCreditPolicies(db: Database.Database): void {
  const schema = `
    CREATE TABLE customer_credit_policies (
      customer_id TEXT NOT NULL,
      currency TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>0),
      status TEXT NOT NULL CHECK(status IN ('active','suspended')),
      limit_minor INTEGER NOT NULL CHECK(limit_minor BETWEEN 0 AND 9007199254740991),
      grace_days INTEGER NOT NULL CHECK(grace_days>=0),
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(customer_id,currency,revision),
      FOREIGN KEY(customer_id,currency) REFERENCES customer_credit_accounts(customer_id,currency)
    ) STRICT;
    CREATE TABLE customer_charge_terms (
      charge_id INTEGER PRIMARY KEY REFERENCES customer_ledger_entries(id),
      revision INTEGER NOT NULL CHECK(revision>=0),
      grace_days INTEGER NOT NULL CHECK(grace_days>=0),
      overdue_from TEXT NOT NULL CHECK(date(overdue_from,'+0 days') IS overdue_from)
    ) STRICT;
    CREATE TRIGGER customer_policy_unique BEFORE INSERT ON customer_credit_policies BEGIN
      SELECT RAISE(ABORT,'invalid policy revision') WHERE NEW.revision<>(
        SELECT COALESCE(MAX(revision),0)+1 FROM customer_credit_policies
        WHERE customer_id=NEW.customer_id AND currency=NEW.currency);
    END;
    CREATE TRIGGER customer_terms_unique BEFORE INSERT ON customer_charge_terms BEGIN
      SELECT RAISE(ABORT,'duplicate charge terms') WHERE EXISTS(
        SELECT 1 FROM customer_charge_terms WHERE charge_id=NEW.charge_id);
    END;
    CREATE TRIGGER customer_charge_eligibility BEFORE INSERT ON customer_ledger_entries
      WHEN NEW.entry_type='charge' BEGIN
      SELECT RAISE(ABORT,'inactive customer') WHERE NOT EXISTS(
        SELECT 1 FROM customers WHERE id=NEW.customer_id AND is_active=1);
      SELECT RAISE(ABORT,'invalid credit due date') WHERE NEW.due_date IS NOT
        CASE WHEN substr(NEW.business_date,9,2)<='15' THEN substr(NEW.business_date,1,8)||'15'
        ELSE date(NEW.business_date,'start of month','+1 month','-1 day') END;
      SELECT RAISE(ABORT,'overdue balance') WHERE EXISTS(
        SELECT 1 FROM customer_credit_outstanding o
        LEFT JOIN customer_charge_terms t ON t.charge_id=o.id
        WHERE o.customer_id=NEW.customer_id AND o.currency=NEW.currency AND o.open_minor>0
          AND (t.overdue_from IS NULL OR t.overdue_from<=NEW.business_date));
    END;
    CREATE TRIGGER customer_charge_snapshot AFTER INSERT ON customer_ledger_entries
      WHEN NEW.entry_type='charge' BEGIN
      INSERT INTO customer_charge_terms(charge_id,revision,grace_days,overdue_from)
        SELECT NEW.id,COALESCE(p.revision,0),COALESCE(p.grace_days,0),
          date(NEW.due_date,'+'||COALESCE(p.grace_days,0)||' days','+1 day')
        FROM (SELECT 1) LEFT JOIN customer_credit_policies p
          ON p.customer_id=NEW.customer_id AND p.currency=NEW.currency
        ORDER BY p.revision DESC LIMIT 1;
    END;
  `;
  installCreditObjects(db, schema, ['customer_credit_policies', 'customer_charge_terms']);
  db.exec(`
    INSERT INTO customer_charge_terms(charge_id,revision,grace_days,overdue_from)
      SELECT e.id,0,0,date(e.due_date,'+1 day') FROM customer_ledger_entries e
      WHERE e.entry_type='charge' AND NOT EXISTS(
        SELECT 1 FROM customer_charge_terms t WHERE t.charge_id=e.id)
  `);
}
