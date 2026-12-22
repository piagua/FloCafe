const fs=require('fs'),assert=require('node:assert/strict')
process.chdir(__dirname+'/FloCafe')
function patch(file,edits){
 let s=fs.readFileSync(file,'utf8')
 if(s.includes('food-credit-c11'))return
 for(const [a,t] of edits){assert.equal(s.split(a).length,2,a);s=s.replace(a,()=>t)}
 fs.writeFileSync(file,"import { checkLabCredit } from '../food-credit-c11';\n"+s)
}
fs.copyFileSync('../food-credit-c11.ts','main/food-credit-c11.ts')
patch('main/routes/bills.ts',[
 ['  const requestedCustomerId =\n    bodyCustomerId', '  checkLabCredit(db, resolvedPayments.map(p => p.payment_method_id));\n  const requestedCustomerId =\n    bodyCustomerId'],
 ['        const oldTxId =','        checkLabCredit(db, [oldPaymentMethodId, resolvedPaymentMethodId]);\n        const oldTxId ='],
 ["displayCode === 'card_transaction_id_required'","(displayCode === 'card_transaction_id_required' || displayCode === 'credit_lab_denied')"]
])
patch('main/routes/payment-methods.ts',[
 ['    const name = req.body?.name === undefined', "    if (req.body?.name !== undefined) {\n      checkLabCredit(db, [id]);\n      if (normalizeName(req.body.name).toLowerCase() === 'fiado') return res.status(422).json({error:'Fiado reservado para C1.1'});\n    }\n    const name = req.body?.name === undefined"],
 ["        const targetName = targetType", "        checkLabCredit(db, [sourceId, targetId ?? undefined]);\n        const targetName = targetType"]
])

for (const [file,from,to] of [
 ['main/routes/bills.ts','...(displayCode ? { display_code: displayCode } : {}),',"...(displayCode ? { display_code: displayCode === 'credit_lab_denied' ? 'payment_method_unavailable' : displayCode } : {}),"],
 ['frontend/src/lib/order-attempt.ts', "  'card_transaction_id_required',", "  'credit_lab_denied',\n  'card_transaction_id_required',"],
 ['frontend/src/components/pos/PaymentModal.tsx',"        payment_method_unavailable: t('paymentMethodUnavailable'),", "        credit_lab_denied: 'C1.1 - Fiado rechazado en laboratorio. Seleccione otro medio de pago.',\n        payment_method_unavailable: t('paymentMethodUnavailable'),"]
]){
 const s=fs.readFileSync(file,'utf8')
 if(!s.includes(to)){assert.equal(s.split(from).length,2,file);fs.writeFileSync(file,s.replace(from,to))}
}
