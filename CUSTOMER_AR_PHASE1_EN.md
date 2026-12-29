# FloCafe #1448 · Phase 1 — Customer accounts receivable

**Design proposal for [issue #1448](https://github.com/FreeOpenSourcePOS/FloCafe/issues/1448) · Awaiting maintainer review**

A cashier should be able to settle all or part of a bill on a customer’s account and collect the balance later without recording a second sale. We propose keeping the receivables ledger in **FloCafe’s existing SQLite database** so that each financial operation can commit atomically.

## Decisions requested

1. Should customer receivables ship independently of supplier payables, using a native ledger?
2. Should FloCafe retain its existing revenue and tax treatment at bill finalization, with only cash received affecting expected drawer cash?
3. Should credit sales, limit changes and repayments have separate permissions? We propose enforcing configured limits without overrides in Phase 1. Would you require a supervisor PIN for limit changes?

## Proposed workflow

**Checkout.** Use the existing single and mixed payment routes. Require an attached customer and recheck the operator’s permissions, account status, currency and available credit inside the server’s write transaction. If the credit line fails, reject the entire batch and keep the order available for another payment method.

**Ledger.** Add append-only `customer_ledger_entries` using the fields proposed in #1448. Link each charge to a unique bill payment line and each reversal to its original entry. Store amounts in integer minor units using `getCurrencyMinorUnitFactor()`. Derive balances from posted entries, separately from loyalty funds. Commit the bill payment and charge together.

**Repayment.** Require an active cash session and an open business day. Apply the payment to the oldest outstanding charges first. Reject overpayments. Commit the repayment, receipt reference and any cash drawer movement together. Create exactly one linked `pay_in` for cash. A bank transfer requires a unique bank reference and creates no drawer movement.

**Retries.** Persist the operation key, normalized request fingerprint and result. An authorized retry with identical input returns the original result. Reject changed input under the same key. After a lost response, check the original operation before retrying. Reprinting a receipt has no financial effect.

## Acceptance example

Assume a zero opening float, a MXN 100 credit limit and no other activity in the same session.

| Event | Sales (MXN) | Expected cash (MXN) | Customer owes (MXN) |
|---|---:|---:|---:|
| MXN 65 cash and MXN 100 on account | 165 | 65 | 100 |
| MXN 40 cash repayment | 165 | 105 | 60 |
| Same repayment retried | 165 | 105 | 60 |

Both X and Z reports should count the drawer entry once. A repayment collected in a later session must leave the earlier close unchanged.

## Verification and scope

Use a versioned migration in `main/db.ts`. Register fresh-install, upgrade, rollback-on-failure, concurrent credit-limit, retry, permission and X/Z reconciliation tests in `package.json`. Keep supplier payables, configurable billing calendars and advanced reporting separate.

The [existing prototype](https://github.com/piagua/FloCafe/tree/food-credit-functional-demo/food-credit-functional-demo) demonstrated the example with synthetic data and two SQLite databases. The proposed single-database design has yet to be implemented or tested.
