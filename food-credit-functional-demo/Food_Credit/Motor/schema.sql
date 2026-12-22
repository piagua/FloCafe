CREATE TABLE settings(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), restaurant TEXT NOT NULL, method INTEGER NOT NULL CHECK(method>0),
 cut INTEGER NOT NULL CHECK(cut BETWEEN 1 AND 27),delay INTEGER NOT NULL CHECK(delay BETWEEN 0 AND 60),
 grace INTEGER NOT NULL CHECK(grace BETWEEN 0 AND 60),ttl INTEGER NOT NULL CHECK(ttl BETWEEN 5 AND 3600)
) STRICT;
CREATE TABLE credit_accounts(
 customer TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('ACTIVE','SUSPENDED','UNAUTHORIZED')),
 limit_cents INTEGER NOT NULL CHECK(limit_cents BETWEEN 0 AND 1000000000)
) STRICT;
CREATE TABLE credit_periods(
 start TEXT PRIMARY KEY, end TEXT UNIQUE NOT NULL, due TEXT NOT NULL, grace INTEGER NOT NULL, CHECK(start<=end AND end<=due)
) STRICT;
CREATE TABLE reservations(
 id TEXT PRIMARY KEY, customer TEXT NOT NULL REFERENCES credit_accounts, terminal TEXT NOT NULL, actor TEXT NOT NULL,
 order_id TEXT NOT NULL,bill TEXT NOT NULL, attempt TEXT NOT NULL,line TEXT NOT NULL, method INTEGER NOT NULL,
 cents INTEGER NOT NULL CHECK(cents BETWEEN 1 AND 1000000000), created INTEGER NOT NULL,expires INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('RESERVED','EXPIRED','RELEASED','CONFIRMED','REVERSED')),
 UNIQUE(terminal,attempt,line), CHECK(expires>created)
) STRICT;
CREATE UNIQUE INDEX one_open_line ON reservations(bill,line) WHERE state IN ('RESERVED','EXPIRED');
CREATE INDEX active_by_customer ON reservations(customer,state);
CREATE INDEX hold_deadline ON reservations(expires) WHERE state='RESERVED';
CREATE TABLE charges(
 id TEXT PRIMARY KEY,reservation TEXT NOT NULL UNIQUE REFERENCES reservations, payment TEXT NOT NULL,
 line TEXT NOT NULL,folio TEXT NOT NULL,day TEXT NOT NULL,period TEXT NOT NULL REFERENCES credit_periods,
 UNIQUE(payment,line)
) STRICT;
CREATE TABLE reversals(
 id TEXT PRIMARY KEY,charge TEXT NOT NULL REFERENCES charges,ref TEXT NOT NULL,line TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('refund.completed','order.cancelled')),cents INTEGER NOT NULL CHECK(cents>0),
 UNIQUE(ref,line)
) STRICT;
CREATE INDEX by_charge ON reversals(charge);
CREATE TABLE credit_payments(
 id TEXT PRIMARY KEY, customer TEXT NOT NULL REFERENCES credit_accounts, day TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents BETWEEN 1 AND 1000000000),
 method TEXT NOT NULL CHECK(method IN ('Efectivo','Transferencia')),bank_ref TEXT NOT NULL,target TEXT REFERENCES charges,
 CHECK(method!='Transferencia' OR length(trim(bank_ref))>0)
) STRICT;
CREATE INDEX payments_customer ON credit_payments(customer,day);
CREATE TABLE requests(key TEXT PRIMARY KEY,digest TEXT NOT NULL,answer TEXT NOT NULL) STRICT;
CREATE TABLE events(event TEXT NOT NULL,line TEXT NOT NULL,digest TEXT NOT NULL,answer TEXT NOT NULL,PRIMARY KEY(event,line)) STRICT;
CREATE TABLE audit_log(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,actor TEXT NOT NULL,operation TEXT NOT NULL,customer TEXT,reference TEXT,detail TEXT NOT NULL) STRICT;
CREATE INDEX audit_customer ON audit_log(customer,seq);
PRAGMA user_version=1;
PRAGMA application_id=1178817329;
