'use strict'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.join(__dirname,'FloCafe'))
function patch(file,edits){
 let s=fs.readFileSync(file,'utf8')
 for(const [from,to,n=1] of edits){
  if(s.includes(to))continue
  assert.equal(s.split(from).length-1,n,file+': '+from.slice(0,80))
  s=s.split(from).join(to)
 }
 fs.writeFileSync(file,s)
}
fs.copyFileSync('../Caja/food-credit-c14.ts','main/food-credit-c14.ts')
fs.copyFileSync('../Caja/CreditLabInfo.tsx','frontend/src/components/pos/CreditLabInfo.tsx')
if(fs.existsSync('main/routes/bill-operation-failure.ts'))return
patch('main/routes/bills.ts',[
 ["import { checkLabCredit } from '../food-credit-c11';", "import { checkLabCredit } from '../food-credit-c11';\nimport { creditPaymentGate, withCreditHold, applyCreditHold, assertCreditReplay, creditInfo } from '../food-credit-c14';"],
 ['  checkLabCredit(db, resolvedPayments.map(p => p.payment_method_id));','  creditPaymentGate(db, resolvedPayments.map(p => p.payment_method_id), currency);'],
 ["displayCode === 'credit_lab_denied' ? 'payment_method_unavailable' : displayCode", "(displayCode === 'credit_lab_denied' || displayCode?.startsWith('credit_c14_')) ? 'payment_method_unavailable' : displayCode"],
 ["displayCode === 'card_transaction_id_required' || displayCode === 'credit_lab_denied'", "displayCode === 'card_transaction_id_required' || displayCode === 'credit_lab_denied' || displayCode?.startsWith('credit_c14_')"],
 ['  approverId?: unknown,\n): {\n  bill: any;', "  approverId?: unknown,\n  creditHold?: Parameters<typeof applyCreditHold>[3],\n): {\n  bill: any;"],
 ['    preparePaymentBatch(db, billId, payments, bodyCustomerId, allowOmittedAmount);','    preparePaymentBatch(db, billId, payments, bodyCustomerId, allowOmittedAmount);\n  applyCreditHold({ bill, prepared, existingPayments, effectiveCustomerId }, idempotencyUserId || "", idempotencyKey, creditHold);'],
 ['  \'/:id/payment\',','  \'/:id/payment\','], // no-op marker
 ["router.post(\n  '/:id/payment',", "router.get('/:id/credit-lab', requirePermission('payments.take'), asyncHandler(creditInfo));\n\nrouter.post(\n  '/:id/payment',"],
 ['return res.json(JSON.parse(prior.response_json));','const replay = JSON.parse(prior.response_json);\n            operationCommitted = true;\n            await assertCreditReplay(idempotencyUserId, replay);\n            return res.json(replay);',2],
 ['return res.json(sharedResult);','await assertCreditReplay(idempotencyUserId, sharedResult);\n              return res.json(sharedResult);',2],
 ['return res.json(JSON.parse(committed.response_json));','const replay = JSON.parse(committed.response_json);\n                  operationCommitted = true;\n                  await assertCreditReplay(idempotencyUserId, replay);\n                  return res.json(replay);',2],
 ['resolveAttempt?.(parsed);\n              return res.json(parsed);','await assertCreditReplay(idempotencyUserId, parsed);\n              resolveAttempt?.(parsed);\n              return res.json(parsed);',2],
 ['      const result = withTxn(() =>\n        applyPaymentBatch(\n          db,\n          billId,\n          [paymentLine],','      const result = await withCreditHold(db, idempotencyUserId, idempotencyKey,\n        () => preparePaymentBatch(db, billId, [paymentLine], paymentLine.customer_id, true),\n        (creditHold) => withTxn(() => applyPaymentBatch(\n          db,\n          billId,\n          [paymentLine],'],
 ['      const result = withTxn(() =>\n        applyPaymentBatch(\n          db,\n          billId,\n          payments,','      const result = await withCreditHold(db, idempotencyUserId, idempotencyKey,\n        () => preparePaymentBatch(db, billId, payments, bodyCustomerId, false),\n        (creditHold) => withTxn(() => applyPaymentBatch(\n          db,\n          billId,\n          payments,'],
 ['          explicitApproverId,\n        ),\n      );\n      operationCommitted = true;', '          explicitApproverId, creditHold,\n        )), () => { operationCommitted = true; },\n      );',2],
])
patch('frontend/src/lib/order-attempt.ts',[
 ["  'credit_lab_denied',","  'credit_lab_denied',\n  'credit_c14_denied',\n  'credit_c14_permission',\n  'credit_c14_review',"]
])
patch('frontend/src/components/pos/PaymentModal.tsx',[
 ["import { classifyTransportFailure } from '@/lib/transport-failure';","import { classifyTransportFailure } from '@/lib/transport-failure';\nimport CreditLabInfo from './CreditLabInfo';"],
 ["        credit_lab_denied: 'C1.1 - Fiado rechazado en laboratorio. Seleccione otro medio de pago.',","        credit_lab_denied: 'C1.1 - Fiado rechazado en laboratorio. Seleccione otro medio de pago.',\n        credit_c14_denied: 'Fiado no autorizado. Revisa el cupo y la alternativa mixta.',\n        credit_c14_permission: 'Operador sin permiso de crédito.',\n        credit_c14_review: 'Fiado requiere revisión: comprueba el folio antes de repetir.',"],
 ["              {loyaltySettings?.loyalty_enabled &&\n                effectiveCustomerId", `              {payments.filter(p=>p.payment_method_id===1 && toMinorUnits(toStoredUnit(Number(p.amount)))>0).map(p=><CreditLabInfo key={p.payment_method_id} billId={String(bill.id)} customerId={String(effectiveCustomerId||'')} requestedCents={toMinorUnits(toStoredUnit(Number(p.amount)))} remainingCents={remainingMinor} disabled={controlsDisabled} onMix={(fiado,cash)=>{setRequestFailure(current=>current?.details.outcome==='not_applied'?null:current);setPaymentsTouched(true);setAutoFilledSingleIndex(null);setWalletAmount('');setPayments(rows=>rows.map(row=>({...row,transaction_id:'',amount:row.payment_method_id===1?formatInput(toDisplayUnit(fiado/minorFactor)):row.method==='cash'&&row.payment_method_id===undefined?formatInput(toDisplayUnit(cash/minorFactor)):''})));}} />)}
              {loyaltySettings?.loyalty_enabled &&
                effectiveCustomerId`]
])
patch('main/routes/payment-methods.ts',[
 ["    if (!existing) return res.status(404).json({ error: 'Payment method not found' });\n    const used", "    if (!existing) return res.status(404).json({ error: 'Payment method not found' });\n    if (String(existing.name).trim().toLowerCase()==='fiado') return res.status(409).json({error:'Fiado protegido en el laboratorio'});\n    const used"]
])

patch('main/services/refund.ts',[
 ["export function createRefund(db: Database, req: RefundRequest): RefundResult {","import { guardCreditBill } from '../food-credit-c14';\nexport function createRefund(db: Database, req: RefundRequest): RefundResult {\n  guardCreditBill(db, req.billId);"]
])
patch('main/routes/orders.ts',[
 ["        const authUser = (req as any).user;\n        if (!authUser?.userId || !hasPermission(authUser.userId, 'orders.status.update')) {","        if (status === 'cancelled') guardCreditOrder(db, currentOrder.id);\n        const authUser = (req as any).user;\n        if (!authUser?.userId || !hasPermission(authUser.userId, 'orders.status.update')) {"],
 ["import { Router,", "import { guardCreditOrder } from '../food-credit-c14';\nimport { Router,"]
])

require('./c14-refactor.cjs')
