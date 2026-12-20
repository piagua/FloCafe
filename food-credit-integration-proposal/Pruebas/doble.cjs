'use strict'
// Volatile contract fixture. Never import from a checkout route.
const {canonical}=require('../Contrato/v1/contrato.cjs')
module.exports=function fixture(){
 const keys=new Map(),attempts=new Map(),charges=new Map(),reversals=new Map()
 const conflict=()=>{throw Object.assign(new Error('CONFLICT'),{code:'CONFLICT'})}
 const review={decision:'REVIEW',reason:'MISMATCH'}
 const stats={charges:0,reversals:0,reserves:0}
 function handle(m){
  const key=canonical([m.restaurantId,m.key])
  const payload=canonical(m)
  const old=keys.get(key)
  if(old&&old.payload!==payload)conflict()
  const identity=canonical([m.restaurantId,m.terminalId,m.orderId,m.billId,m.attemptId,m.lineId])
  const match=canonical([m.customerId,m.methodId,m.amountCents])
  const a=attempts.get(identity)
  if(a&&a.match!==match)conflict()
  if(m.op==='payment.status')return {decision:'STATUS',state:a?.state||'NOT_FOUND'}
  if(old){
   if(old.result.decision==='RESERVED'&&a?.state!=='RESERVED')return review
   return old.result
  }
  const remember=result=>{keys.set(key,{payload,result});return result}
  if(['customer.selected','payment.methodSelected'].includes(m.op))return {decision:'INFO',state:'ACTIVE',availableCents:20000,dueDate:'2027-01-15'}
  if(m.op==='payment.beforeConfirm'){
   if(a)return review
   if(m.amountCents>20000)return remember({decision:'DENIED',reason:'LIMIT'})
   const reservationId='R'+(++stats.reserves)
   attempts.set(identity,{match,reservationId,state:'RESERVED',reversed:0})
   return remember({decision:'RESERVED',reservationId,expiresAtMs:Date.now()+60000})
  }
  if(!a||a.reservationId!==m.reservationId)return review
  if(m.op==='payment.aborted'){
   if(a.state!=='RESERVED')return review
   a.state='RELEASED'
   return remember({decision:'RELEASED'})
  }
  const payment=canonical([m.restaurantId,m.paymentId,m.lineId])
  if(m.op==='payment.completed'){
   const existing=charges.get(payment)
   if(existing){
    if(existing.identity!==identity||a.folio!==m.folio)conflict()
    return remember(existing.result)
   }
   if(a.state!=='RESERVED')return review
   const result={decision:'CONFIRMED',chargeId:'D'+(++stats.charges)}
   charges.set(payment,{identity,result})
   Object.assign(a,{state:'CONFIRMED',payment,folio:m.folio})
   return remember(result)
  }
  if(a.payment!==payment||a.folio!==m.folio)return review
  const ref=canonical([m.restaurantId,m.reversalId,m.lineId])
  const prior=reversals.get(ref)
  if(prior){
   if(prior.payment!==payment||prior.amount!==m.reversalCents||prior.op!==m.op)conflict()
   return remember(prior.result)
  }
  if(a.state!=='CONFIRMED'||a.reversed+m.reversalCents>m.amountCents)return review
  a.reversed+=m.reversalCents
  if(a.reversed===m.amountCents)a.state='REVERSED'
  const result={decision:'REVERSED',adjustmentId:'J'+(++stats.reversals)}
  reversals.set(ref,{payment,amount:m.reversalCents,result,op:m.op})
  return remember(result)
 }
 return {handle,stats}
}
