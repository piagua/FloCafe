'use strict'
const {day}=require('../Motor/reglas.cjs')

function verify(ok){
 if(!ok)throw Error('STATEMENT_MISMATCH')
}
function plus(n,amount){
 const next=n+amount
 verify(Number.isSafeInteger(next))
 return next
}

// Monetary facts come from ledger rows. Audit supplies the first successful
// sequence and dates missing from reversals and compensation events.
function statement(all,customer,account,today,{from=null,to=today}={}){
 const events=new Map()
 const logs=all(`SELECT seq,at,operation,reference,detail FROM audit_log WHERE customer=?
  AND operation IN ('payment.completed','payment.recovered','refund.completed',
   'order.cancelled','collection','collection.compensated') ORDER BY seq`,customer)
 for(const log of logs){
  const d=JSON.parse(log.detail),answer=d.answer||d.result
  let key
  if(log.operation.startsWith('collection'))key=log.operation+':'+log.reference
  else if(answer?.decision==='CONFIRMED')key='charge:'+answer.chargeId
  else if(answer?.decision==='REVERSED')key='reverse:'+answer.adjustmentId
  if(key&&!events.has(key))events.set(key,log)
 }
 const facts=[]
 function append(key,type,amount,reference,folio,when,method){
  const log=events.get(key)
  verify(log && Number.isSafeInteger(amount)&&amount!==0)
  facts.push({seq:log.seq,day:when||day(log.at),type,amount,reference,folio,method})
 }
 const charges=all(`SELECT c.id,c.day,c.folio,c.payment,r.cents FROM charges c
  JOIN reservations r ON c.reservation=r.id WHERE r.customer=?`,customer)
 const folios=new Map(charges.map(c=>[c.id,c.folio]))
 for(const c of charges)append('charge:'+c.id,'charge',c.cents,c.payment,c.folio,c.day)
 for(const v of all(`SELECT v.* FROM reversals v JOIN charges c ON v.charge=c.id
  JOIN reservations r ON c.reservation=r.id WHERE r.customer=?`,customer)){
  append('reverse:'+v.id,v.kind==='refund.completed'?'refund':'cancel',-v.cents,v.ref,folios.get(v.charge))
 }
 for(const p of all('SELECT id,day,cents,method,target FROM credit_payments WHERE customer=?',customer)){
  verify(!p.target||folios.has(p.target))
  const folio=folios.get(p.target)||null
  append('collection:'+p.id,'payment',-p.cents,p.id,folio,p.day,p.method)
  const key='collection.compensated:'+p.id
  if(events.has(key))append(key,'compensation',p.cents,p.id,folio,null,p.method)
 }
 facts.sort((a,b)=>a.day.localeCompare(b.day)||a.seq-b.seq)
 const totals={charge:0,payment:0,refund:0,cancel:0,compensation:0}
 const movements=[]
 let opening=0,running=0,closing=0
 for(const {seq,...m} of facts){
  verify(m.day<=today)
  running=plus(running,m.amount)
  if(m.day>to)continue
  closing=running
  if(from&&m.day<from){opening=running;continue}
  totals[m.type]=plus(totals[m.type],Math.abs(m.amount))
  movements.push({...m,balance:running})
 }
 verify(running===account.debt-account.favor)
 return {from,to,opening,closing,totals,movements}
}
module.exports={statement}
