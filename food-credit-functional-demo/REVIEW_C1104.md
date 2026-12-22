# Food_Credit for FloCafe · Maintainer walkthrough

**Review question** — Can a cashier split a sale between cash and customer credit, then collect part of the debt without counting a second sale?

In this demo a customer buys MXN 165, pays MXN 65 in cash and puts MXN 100 on account. A later repayment of MXN 40 leaves **MXN 60 outstanding**. The cash drawer holds **MXN 105**. The sale total stays at MXN 165, even when the repayment request is retried.

[Open the three screenshots offline](REVIEW_C1104.html) after extracting the package. The illustrated walkthrough uses synthetic customers. The screenshots contain no login screen or terminal output.

## Choose a review path

| Goal | Command | What happens |
|---|---|---|
| Check the data flow | `node demo.cjs --check` | Sends HTTP requests to the local POS, checks the report, closes the shift and day, stops the server and reads both SQLite files. |
| Check the report UI | `node demo.cjs --browser` | Repeats the scenario and signs in with headless Chrome. It opens the receivables list and checks the active customer's statement. |
| Inspect the finished scenario | `node demo.cjs --open` | Runs the same scenario, then keeps the local web app available until you press Enter. |

Each command creates a **new isolated profile**. Run one command at a time. The script creates orders and takes payments over HTTP. The browser portion reviews the completed transaction. There is no need to place a new order or take another payment.

## Prepare a clean copy

Use Windows with Node.js 24, npm, curl and tar. The reference run used Node.js 24.22.1. The browser check needs Google Chrome. Use a short writable directory outside your live POS and keep ports 4611, 4612 and 4613 available on loopback. Preparation needs internet access for source, packages and fonts.

Extract the functional demo package into an empty directory. Open Command Prompt in the directory containing `prepare.cjs`. These commands apply to the functional demo package. The earlier contract-only sample has its own test instructions.

```cmd
node --version
npm --version
node validate.cjs
node prepare.cjs
node demo.cjs --check
node demo.cjs --browser
```

The preparation step downloads [FloCafe 3.19.5 at fe361819](https://github.com/FreeOpenSourcePOS/FloCafe/tree/fe361819a1c05a1a112275b499697fba684f4574). It verifies the archive, applies the lab integration in the extracted copy, installs dependencies from the two lockfiles and compiles the server and static frontend. The upstream archive SHA-256 is `c51e186035f837c6cc4d170135510f5ddbfb85ade532cee78d3fcb0b4e84a495`.

Expect `Food_Credit LAB 3.19.5 ready` once. The two test runs should end with `PASS --check` and `PASS --browser` respectively, both with exit code 0. The final summary reports money in **integer cents**. For example, debt 6000 means MXN 60.00. The manifest detects accidental changes. It does not authenticate the publisher.

## Review the statement in Chrome

1. Run `node demo.cjs --open`. Wait for the local sign-in address. Use a private browser window and only the sample credentials displayed by this run.
2. Go to **Customers → Accounts receivable**. In Spanish, choose **Clientes → Cuentas por cobrar**. The two accounts are **LAB Active** and **LAB Suspended**.
3. Select **LAB Active**. The opening balance is zero. Read the MXN 100 charge and the MXN 40 repayment in order. The balance moves from MXN 100 to MXN 60. The available credit is MXN 40.
4. Close the statement. Select **LAB Suspended** and check that there is no debt or posted movement. The attempted purchase remains unpaid.
5. Return to the portfolio and open the financial dashboard. Check the outstanding total against the active account. Period labels, dates and generated invoice numbers depend on the run.
6. Close the private window and press Enter in the original console. Wait for `PASS --open` and exit code 0. This step completes the database checks and releases the ports.

## Expected results and failure signals

| Control | Expected result | Investigate if |
|---|---|---|
| Suspended customer | A mixed request with MXN 100 on account and MXN 65 cash is rejected in full. | Either line posts or the invoice balance drops below MXN 165. |
| Credit limit | A request to finance all MXN 165 against a MXN 100 limit is rejected. | Debt or a pending hold remains after rejection. |
| Mixed sale | One invoice settles with MXN 100 in Fiado and MXN 65 cash. | The credit reference, customer, invoice or amount differs between ledgers. |
| Repayment retry | Two requests using one idempotency key produce one MXN 40 repayment, one receipt reference and one drawer entry. | The debt drops twice or the drawer records a second entry. |
| Access | A statement request without authentication is denied. | An unauthenticated client obtains customer data. |
| Shift and day | Each independently reports MXN 165 in sales, MXN 40 paid in, MXN 105 expected and counted, and zero variance. | Repayment inflates sales, or the two views disagree. Do not add the two counts together. |

The POS records the invoice and drawer movement. The separate credit ledger records the charge and repayment. After shutdown, `verify.cjs` checks integrity and foreign keys on both databases, links the payment references and verifies the cash counts. A statement entry alone cannot prove that cash reached the drawer.

## If a check fails

| Symptom | Action |
|---|---|
| Manifest mismatch, wrong Node major version or existing build | Check Node 24 and extract a trusted copy into a new directory. Run preparation only once per extraction. |
| Archive, dependency or font download failed | Check connectivity and the system certificate store. Keep TLS verification enabled. Retry from a fresh extraction. |
| Port already in use | Press Enter in the previous demo console. If another application owns the port, leave it alone and retry later. |
| Browser check cannot launch | Confirm that Chrome is installed. The HTTP check runs independently and does not establish browser coverage. |
| Amount or reconciliation mismatch | Preserve the failing directory privately. Record the command, version, expected and actual totals. Omit passwords, tokens, transaction references and raw database files. |

## Scope and questions for maintainers

The lab applies source changes to a pinned, disposable copy. It uses an isolated method ID and synthetic accounts. It has no production migration path. The web test does not qualify a desktop installer, physical printer, external authenticated API, two physical registers or every role and language. Existing native checks are separate. The sample receipt is an operational record, not a tax invoice.

- Where should the host validate the final customer and split immediately before committing a bill?
- Which stable payment and drawer identifiers should an integration use after a lost response?
- Which permissions should govern credit collections, statement access and exports?

The original FloCafe notice is in `Food_Credit/LICENSE` inside the source package. The [MIT license](LICENSE) covers original Food_Credit contributions. Third-party components retain their respective licenses. Keep the source archive separate from used directories. Never publish a generated profile, ledger, cache, console transcript or local configuration.
