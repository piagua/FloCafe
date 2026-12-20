# Experimental customer-credit capability (design review for #1448)

This folder is an isolated extract of the local C1.2 exploratory contract, not a FloCafe plugin, SDK, production payment method, or proposed merge. It demonstrates request validation, trusted server context, an optional payment method, lifecycle messages and a volatile synthetic provider. No POS files are changed. The adapter is not connected to checkout, SQLite, Electron APIs or any external network. The private product and its ledger are intentionally excluded.

## Run the contract tests

From this directory, use Node.js 24 and npm:

```sh
npm install --ignore-scripts
npm test
```

All identifiers, amounts and dates in the examples and fixture are invented for testing. The unlimited-use in-memory fixture is not a real credit account; its arbitrary thresholds and expiration values are not commercial policy. Random HMAC keys are generated at runtime. The demonstration transport is in-process only. Do not deploy it or reuse its signing protocol as an external SDK.

## Proposed lifecycle (subject to maintainer feedback)

| Operation | Intent |
| --- | --- |
| customer.selected | Informational eligibility |
| payment.methodSelected | Informational projection |
| payment.beforeConfirm | Server-side reserve or deny |
| payment.completed | Confirm after durable POS payment, idempotently |
| payment.aborted | Release only with verified evidence that the payment was not saved |
| payment.status | Resolve ambiguity; not an authorization |
| refund.completed | Idempotent attributable reversal |
| order.cancelled | Idempotent attributable cancellation |

Amounts are exact integer minor units. Configuration and actor identity must come from a verified server context, not a request body. Currency in this extract is fixed to MXN to match the local experiment, not a proposed global restriction. An ambiguous response is REVIEW, not a successful payment or permission to retry with a new key. The synthetic fixture is deliberately volatile; it does not prove durable idempotency, cross-register limits, atomicity or authorization in real checkout.

## FloCafe integration points to discuss

The laboratory used FloCafe 3.18.0, with the payment modal in `frontend/src/components/pos/PaymentModal.tsx` and payment routes in `main/routes/bills.ts`. Exact future hook locations and compatibility must be reviewed against the maintained version. No patch to these files is included.

- UI selection should show eligibility only. The server validates again for every credit line at confirmation, including mixed and split payments.
- The host needs a durable attempt/line identity and payment reference, a recovery path after a lost response, and a safe way to establish that a payment was not saved. An independent provider database cannot share a POS SQLite transaction.
- Refunds and cancellations need reference and attributable amount; repayments must not create duplicate sales. Cash repayments need a controlled cash-session reference and reconciliation.
- The capability should be optional, disabled by default, independently permissioned and isolated. A native AR ledger, if provided, should not be duplicated.
- Generic connector security, authentication, revocation, version negotiation and offline/multi-register behavior are open design questions.

This excerpt is provided for design discussion, not as an upstream pull request. Its contract tests cover only the isolated implementation. Two broader operational tests (two physical terminals and authenticated external API) remain deferred. No production compatibility or maintainer approval is implied.

Discussion: https://github.com/FreeOpenSourcePOS/FloCafe/issues/1448

