'use strict'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.join(__dirname,'FloCafe'))
function patch(file,edits){
 let s=fs.readFileSync(file,'utf8')
 for(const [a,b,n=1] of edits){if(s.includes(b))continue;assert.equal(s.split(a).length-1,n,file+': '+a);s=s.split(a).join(b)}
 fs.writeFileSync(file,s)
}
fs.copyFileSync('../Caja/food-credit-c14.ts','main/food-credit-c14.ts')
patch('main/routes/bills.ts',[
 ["assertCreditReplay, creditInfo }", "assertCreditReplay, creditInfo, creditRecover }"],
 ["router.get('/:id/credit-lab', requirePermission('payments.take'), asyncHandler(creditInfo));",
  "router.get('/:id/credit-lab', requirePermission('payments.take'), asyncHandler(creditInfo));\nrouter.post('/:id/credit-lab/recover', requirePermission('payments.take'), asyncHandler(creditRecover));"],
 ["withCreditHold(db, idempotencyUserId, idempotencyKey,", "withCreditHold(db, billId, idempotencyUserId, idempotencyKey,",2]
])
