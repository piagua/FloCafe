# Food_Credit · Functional demo

[Maintainer walkthrough](REVIEW_C1104.md) · [Offline screenshots](REVIEW_C1104.html)

This Windows lab demonstrates restaurant credit using FloCafe 3.19.5. It uses synthetic customers and a new POS profile and credit ledger on every run. It does not update an installed POS.

## Download

On the [demo branch](https://github.com/piagua/FloCafe/tree/food-credit-functional-demo), choose **Code → Download ZIP**. Extract only the **food-credit-functional-demo** folder inside the archive to a short writable path outside any POS installation. Run all commands from that folder. The surrounding fork is not required. Preparation downloads the specific FloCafe revision below.

## Run

Use a short writable path, Node.js 24, npm, Windows tar and curl. Internet access is needed to prepare the build. Keep the loopback ports 4611, 4612 and 4613 free. Run the following commands in the extracted directory.

```cmd
node validate.cjs
node prepare.cjs
node demo.cjs --check
```

Preparation verifies the pinned upstream archive, applies the adapter, installs locked dependencies and builds the server and static UI. Start from another fresh extraction if preparation fails. The source manifest detects accidental changes. Keep the original download in a trusted location.

For a headless browser check, install Chrome and run `node demo.cjs --browser`. To inspect the same scenario interactively, run `node demo.cjs --open`. Open the local URL printed in the terminal and sign in using only the sample credentials shown there. Go to Customers, follow the receivables link and select LAB Active. Use a separate browser profile or private window to avoid mixing demo sessions. Press Enter in the terminal after review. Do not enter real customer information.

## What to check

- LAB Suspended cannot borrow. The declined bill stays unpaid.
- LAB Active has a MXN 100 limit. Financing MXN 165 is declined. The mixed payment accepts MXN 100 on account and MXN 65 in cash.
- The same MXN 40 collection is submitted twice with one request key. Expect one receipt and one drawer movement.
- The statement contains two entries. Debt is MXN 60, available credit is MXN 40 and both cash counts are MXN 105 with zero variance.
- The script checks the authenticated reports, rejects an anonymous request, reconciles the ledgers, closes the shift and day, stops the server and verifies both SQLite databases read-only. The interactive mode is intended for inspecting that completed scenario. Editing data may invalidate the checks.

All money in the terminal summary is expressed in cents. A successful run ends with PASS and exit code zero. Preserve the clean package separately. Never share a used directory, its profile, database, cache or terminal output.

## Scope

This is a web demonstration served by the upstream development host on loopback. It does not test a Windows installer, two physical terminals or a live external integration. FloCafe source is fetched from commit fe361819a1c05a1a112275b499697fba684f4574. Its copyright and permission notice is in Food_Credit/LICENSE.

## License

Original Food_Credit contributions are distributed under the [MIT license](LICENSE). Retain the [FloCafe notice](Food_Credit/LICENSE) for upstream code. Third-party components retain their respective licenses. This demo ships source and documentation only.
