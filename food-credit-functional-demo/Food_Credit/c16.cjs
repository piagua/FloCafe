'use strict'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.join(__dirname,'FloCafe'))
function patch(file,edits){
 let s=fs.readFileSync(file,'utf8')
 for(const [a,b,n=1] of edits){if(s.includes(b))continue;assert.equal(s.split(a).length-1,n,file+': '+a);s=s.split(a).join(b)}
 fs.writeFileSync(file,s)
}
fs.copyFileSync('../Caja/food-credit-c14.ts','main/food-credit-c14.ts')
fs.copyFileSync('../Caja/food-credit-c16.ts','main/food-credit-c16.ts')
{const f='main/routes/bills.ts',s=fs.readFileSync(f,'utf8');if(s.includes("import { creditReport, creditAccount, creditCollection } from '../food-credit-c16';"))fs.writeFileSync(f,s.replace("import { creditReport, creditAccount, creditCollection } from '../food-credit-c16';","import { creditReport, creditAccount, creditCollection, creditReceiptRecover, creditReceiptUI, creditException } from '../food-credit-c16';"))}
{const f='main/routes/bills.ts',s=fs.readFileSync(f,'utf8');if(s.includes('creditCollection, creditReceiptRecover }'))fs.writeFileSync(f,s.replace('creditCollection, creditReceiptRecover }','creditCollection, creditReceiptRecover, creditReceiptUI, creditException }'));}
{const f='main/routes/bills.ts',s=fs.readFileSync(f,'utf8');if(s.includes('creditReceiptRecover, creditReceiptUI }'))fs.writeFileSync(f,s.replace('creditReceiptRecover, creditReceiptUI }','creditReceiptRecover, creditReceiptUI, creditException }'));}
patch('main/routes/bills.ts',[
 ["import { checkLabCredit }", "import { creditReport, creditAccount, creditCollection, creditReceiptRecover, creditReceiptUI, creditException } from '../food-credit-c16';\nimport { checkLabCredit }"],
 ["router.post('/:id/credit-lab/recover', requirePermission('payments.take'), asyncHandler(creditRecover));",
  "router.post('/:id/credit-lab/recover', requirePermission('payments.take'), asyncHandler(creditRecover));\nrouter.get('/credit-lab/reconciliation', requirePermission('reports.financial.view'), asyncHandler(creditReport));\nrouter.get('/credit-lab/accounts/:id', requirePermission('reports.financial.view'), asyncHandler(creditAccount));\nrouter.post('/credit-lab/collections', requirePermission('reports.financial.view'), asyncHandler(creditCollection));"]
])
patch('main/services/refund.ts',[
 ["import { guardCreditBill } from '../food-credit-c14';","import { guardCreditBill, reconciliationEnabled } from '../food-credit-c14';\nimport { validateCreditRefund } from '../food-credit-c16';"],
 ["  guardCreditBill(db, req.billId);","  if(!reconciliationEnabled())guardCreditBill(db, req.billId);"],
 ["  const minorFactor = getCurrencyMinorUnitFactor(currency);\n  const isStoreCreditRefund = req.method === 'wallet';","  validateCreditRefund(db, req.billId, req.method, amountCents, req.orderItemId);\n  const minorFactor = getCurrencyMinorUnitFactor(currency);\n  const isStoreCreditRefund = req.method === 'wallet';"]
])
patch('main/routes/refunds.ts',[
 ["import { createHash, randomUUID }", "import { settleCreditRefunds, withCreditRefund } from '../food-credit-c16';\nimport { createHash, randomUUID }"],
 ["return res.status(201).json(initialReplay);","operationCommitted = true; await settleCreditRefunds(db, userId, String(billId));\n      return res.status(201).json(initialReplay);"],
 ["return res.status(201).json(idempotencyReplay);","operationCommitted = true; await settleCreditRefunds(db, userId, String(billId));\n      return res.status(201).json(idempotencyReplay);"],
 ["    const result = withTxn(() => {\n      const wasReplay = Boolean(checkIdempotencyReplay());","    const result = await withCreditRefund(db,userId,String(billId),()=>withTxn(() => {\n      const wasReplay = Boolean(checkIdempotencyReplay());"],
 ["      return refundResult;\n    });\n    clearPinRateLimit(rateLimitKey);\n    operationCommitted = true;","      return refundResult;\n    }),()=>{operationCommitted=true;});\n    clearPinRateLimit(rateLimitKey);"]
])
patch('main/routes/orders.ts',[
 ["import { guardCreditOrder }", "import { prepareCreditCancellation } from '../food-credit-c16';\nimport { guardCreditOrder }"],
 ["      const { updatedOrder, orderItems, table, changed } = withTxn(() => {","      if(status==='cancelled') await prepareCreditCancellation(db,String((req as any).user?.userId||''),String(req.params.id));\n      const { updatedOrder, orderItems, table, changed } = withTxn(() => {"]
])
// Extracted cancellation coordination into the helper; omit redundant comments.
{
 const p='main/routes/orders.ts',s=fs.readFileSync(p,'utf8');
 fs.writeFileSync(p,s.replace('      // reason is optional for cancellation\n\n','').replace('      // Validate order existence before beginning authoritative transaction.\n',''));
}

// C1.7 receipt safeguards, applied after the C1.6 route integration.
patch('main/routes/bills.ts',[
 ["router.post('/credit-lab/collections', requirePermission('reports.financial.view'), asyncHandler(creditCollection));","router.post('/credit-lab/collections', requirePermission('reports.financial.view'), asyncHandler(creditCollection));\nrouter.post('/credit-lab/collections/:reference/recover', requirePermission('reports.financial.view'), asyncHandler(creditReceiptRecover));"]
])
patch('main/routes/cash-sessions.ts',[
 ["import { Router, Request, Response } from 'express';","import { Router, Request, Response } from 'express';\nimport { withCreditClosureGuard } from '../food-credit-c16';"],
 ["router.post('/open', requirePermission('cash.shifts.open'), (req: Request, res: Response) => {","router.post('/open', requirePermission('cash.shifts.open'), async (req: Request, res: Response) => {"],
 ["router.post('/:id/close', requirePermission('cash.shifts.close'), (req: Request, res: Response) => {","router.post('/:id/close', requirePermission('cash.shifts.close'), async (req: Request, res: Response) => {"],
 ["    const result = withTxn(() => {\n      // Stale auto-close:","    const result = await withCreditClosureGuard(db,openedBy,'closure-open',()=>withTxn(() => {\n      // Stale auto-close:"],
 ["      return openedSession;\n    });\n    operationCommitted = true;","      return openedSession;\n    }));\n    operationCommitted = true;"],
 ["    const result = withTxn(() => {\n      const session = db.prepare","    const result = await withCreditClosureGuard(db,closer,'closure-shift',()=>withTxn(() => {\n      const session = db.prepare"],
 ["      return closedSession;\n    });\n    operationCommitted = true;","      return closedSession;\n    }));\n    operationCommitted = true;"]
])
patch('main/routes/cash-closures.ts',[
 ["import { Router, Request, Response } from 'express';","import { Router, Request, Response } from 'express';\nimport { guardGenericDrawer, withCreditClosureGuard } from '../food-credit-c16';"],
 ["      const db = getDatabase();\n      const id = withTxn(() => {","      const db = getDatabase();\n      guardGenericDrawer(db,createdBy,reason);\n      const id = withTxn(() => {"],
 ["      const db = getDatabase();\n      withTxn(() => {\n        const movement = db.prepare","      const db = getDatabase();\n      const protectedReason=db.prepare('SELECT reason FROM cash_drawer_movements WHERE id=?').get(id) as {reason:string|null}|undefined;\n      guardGenericDrawer(db,voidedBy,protectedReason?.reason,id);\n      withTxn(() => {\n        const movement = db.prepare"],
 ["router.post('/', requirePermission('cash.day-close'), (req: Request, res: Response) => {","router.post('/', requirePermission('cash.day-close'), async (req: Request, res: Response) => {"],
 ["    const result = withTxn(() => {\n      const blockingSessions","    const result = await withCreditClosureGuard(db,closedBy,'closure-day',()=>withTxn(() => {\n      const blockingSessions"],
 ["        created_at: createdAt,\n      };\n    });\n    operationCommitted = true;","        created_at: createdAt,\n      };\n    }));\n    operationCommitted = true;"]
])

// C17 customer receipt UI, isolated capability and read-only history.
{const f='main/routes/bills.ts',s=fs.readFileSync(f,'utf8');if(!s.includes('creditReceiptUI, creditException }')){const a='creditCollection, creditReceiptRecover }';assert(s.includes(a));fs.writeFileSync(f,s.replace(a,'creditCollection, creditReceiptRecover, creditReceiptUI, creditException }'));}}
patch('main/routes/bills.ts',[
 ["router.post('/credit-lab/collections/:reference/recover', requirePermission('reports.financial.view'), asyncHandler(creditReceiptRecover));","router.post('/credit-lab/collections/:reference/recover', requirePermission('reports.financial.view'), asyncHandler(creditReceiptRecover));\nrouter.get('/credit-lab/receipt-ui', requirePermission('reports.financial.view'), asyncHandler(creditReceiptUI));\nrouter.get('/credit-lab/receipt-ui/:customer', requirePermission('reports.financial.view'), asyncHandler(creditReceiptUI));"]
])

fs.copyFileSync('../Caja/CreditReceiptDialog.tsx','frontend/src/components/customers/CreditReceiptDialog.tsx')
fs.copyFileSync('../Caja/credit-receipt-model.ts','frontend/src/components/customers/credit-receipt-model.ts')
fs.copyFileSync('../Caja/CreditExceptionPanel.tsx','frontend/src/components/customers/CreditExceptionPanel.tsx')
fs.copyFileSync('../Caja/credit-exception-model.ts','frontend/src/components/customers/credit-exception-model.ts')
patch('frontend/src/app/(dashboard)/customers/page.tsx',[
 ["import BirthdayPerkSetting from '@/components/customers/BirthdayPerkSetting';","import BirthdayPerkSetting from '@/components/customers/BirthdayPerkSetting';\nimport CreditReceiptDialog, { useCreditReceiptCapability } from '@/components/customers/CreditReceiptDialog';"],
 ["  const { currentTenant } = useAuthStore();","  const { currentTenant } = useAuthStore();\n  const creditCapability=useCreditReceiptCapability();\n  const [creditCustomer,setCreditCustomer]=useState<Customer|null>(null);"],
 ["      <BirthdayPerkSetting />","      {creditCapability&&creditCustomer&&<CreditReceiptDialog key={String(creditCustomer.id)+'-'+creditCapability.actor} capability={creditCapability} customer={{id:String(creditCustomer.id),name:creditCustomer.name}} onClose={()=>setCreditCustomer(null)} />}\n      <BirthdayPerkSetting />"],
 ["                    <History size={14} />\n                  </Button>","                    <History size={14} />\n                  </Button>\n                  {creditCapability&&<Button size=\"sm\" variant=\"outline\" data-testid={\"fc-open-\"+c.id} onClick={()=>setCreditCustomer(c)}>Cobranza</Button>}"]
])

patch('main/routes/bills.ts',[
 ["router.get('/credit-lab/receipt-ui/:customer', requirePermission('reports.financial.view'), asyncHandler(creditReceiptUI));","router.get('/credit-lab/receipt-ui/:customer', requirePermission('reports.financial.view'), asyncHandler(creditReceiptUI));\nrouter.post('/credit-lab/exceptions', requirePermission('reports.financial.view'), asyncHandler(creditException));\nrouter.get('/credit-lab/exceptions/:caseId', requirePermission('reports.financial.view'), asyncHandler(creditException));\nrouter.post('/credit-lab/exceptions/:caseId/:action', requirePermission('reports.financial.view'), asyncHandler(creditException));"]
])
