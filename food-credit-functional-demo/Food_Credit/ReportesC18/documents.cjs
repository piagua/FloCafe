'use strict'
const regional=require('./regional.js')
const {parseStoredLanguagePolicy,BILL_LANGUAGE_POLICY_KEY}=require('../FloCafe/dist/main/lib/print-language-settings.js')
const {resolveReceiptLanguages}=require('../FloCafe/dist/shared/print/policy.js')
function printLanguages(language,stored){
 const policy=parseStoredLanguagePolicy(BILL_LANGUAGE_POLICY_KEY,stored)
 return resolveReceiptLanguages(policy,language)
}
function entry(data,reference,language,stored){
 const row=data.rows[0],matches=row.statement.movements.filter(m=>m.type==='payment'&&m.reference===reference)
 if(matches.length!==1||matches[0].amount>=0)throw Error('INVALID_MOVEMENT')
 const m=matches[0]
 return receipt({day:m.day,customer:row.customer,reference,amount_cents:-m.amount,method:m.method,
  debtAfter:m.balance,debtBefore:m.balance-m.amount},row.name,language,stored,true)
}
function receipt(r,name,language,stored,ledger=false){
 if(!ledger&&(r.state!=='COMPLETE'||!r.actor||!r.businessDate||
   (r.method==='Efectivo'&&(!Number.isSafeInteger(r.movementId)||r.movementId<=0||!Number.isSafeInteger(r.sessionId)||r.sessionId<=0))))throw Error('UNCONFIRMED_RECEIPT')
 if(!r.customer||!r.reference||!r.day||!['Efectivo','Transferencia'].includes(r.method)||
   ![r.debtBefore,r.debtAfter,r.amount_cents].every(Number.isSafeInteger)||r.amount_cents<=0||
   r.debtBefore-r.amount_cents!==r.debtAfter)throw Error('INCONSISTENT_RECEIPT')
 const pages=printLanguages(language,stored).map(code=>{
  const {date,t,money,method,direction,format}=regional(code)
  const fields=[['dashboard.client',(name||r.customer)+' ('+r.customer+')'],['statement.date',date(r.day)],
   ['doc.amount',money(r.amount_cents)],['doc.method',method(r.method)],
   ['statement.opening',money(r.debtBefore)],['statement.closing',money(r.debtAfter)],['statement.reference',r.reference]]
  if(!ledger){
   if(r.bankRef)fields.push(['doc.bank',r.bankRef])
   fields.push(['doc.operator',r.actor],['doc.business',date(r.businessDate)])
   if(r.sessionId!=null)fields.push(['doc.shift',r.sessionId])
   if(r.movementId!=null)fields.push(['doc.drawer',r.movementId])
  }
  return {code,format,direction,title:t(ledger?'doc.entry':'doc.receipt'),note:t(ledger?'doc.ledger':'doc.disclaimer'),
   fields:fields.map(([k,value])=>[t(k),String(value)])}
 })
 return {slug:ledger?'Entry':'Receipt',iso:r.day,language:pages[0].code,pages}
}
module.exports={entry,receipt,printLanguages}
