'use strict'
// Called only by the isolated server worker; POS evidence is produced by its trusted reader.
function recovery({one,all,run,tx,expire,terms,audit,day,uuid,check,id,money,restaurantId,methodId}) {
 function permission(session,name) {
  check(session?.authenticated===true&&session.restaurantId===restaurantId&&id(session.operatorId)&&id(session.terminalId)&&
    Array.isArray(session.permissions)&&session.permissions.includes(name),'FORBIDDEN')
 }
 function pending(session,bill) {
  permission(session,'credit.recover')
  check(id(bill),'BILL')
  return tx(now=>{expire(now);return all("SELECT * FROM reservations WHERE terminal=? AND bill=? AND state IN ('RESERVED','EXPIRED') ORDER BY created",session.terminalId,bill)})
 }
 function recover(session,evidence) {
  permission(session,'credit.recover')
  const {facts:f,proof,reservationId,paymentId,folio,paidAtMs}=evidence
  check(f&&id(f.attemptId)&&id(f.lineId)&&id(f.billId)&&id(f.orderId)&&id(f.customerId)&&money(f.amountCents)&&f.methodId===methodId,'FACTS')
  check(proof==='SAVED'||proof==='NOT_SAVED','PROOF')
  return tx(now=>{
   expire(now)
   const r=one('SELECT * FROM reservations WHERE terminal=? AND attempt=? AND line=?',session.terminalId,f.attemptId,f.lineId)
   if(!r||r.customer!==f.customerId||r.bill!==f.billId||r.order_id!==f.orderId||r.cents!==f.amountCents||
     r.method!==f.methodId||(reservationId&&r.id!==reservationId))return {decision:'REVIEW',reason:'MISMATCH'}
   const charge=one('SELECT * FROM charges WHERE reservation=?',r.id)
   let result
   if(proof==='NOT_SAVED'){
    if(charge||!['RESERVED','EXPIRED','RELEASED'].includes(r.state))return {decision:'REVIEW',reason:'CONFLICT'}
    run("UPDATE reservations SET state='RELEASED' WHERE id=?",r.id)
    result={decision:'RELEASED'}
   }else{
    check(paymentId==='fc14-'+r.attempt+'-'+r.line&&id(paymentId)&&id(folio)&&Number.isSafeInteger(paidAtMs)&&paidAtMs>=r.created-1000&&paidAtMs<=now+1000,'SALE_EVIDENCE')
    const saleDay=day(paidAtMs)
    if(charge){
     if(charge.payment!==paymentId||charge.folio!==folio||charge.day!==saleDay)return {decision:'REVIEW',reason:'CONFLICT'}
     result={decision:'CONFIRMED',chargeId:charge.id,reservationId:r.id,state:r.state}
    }else{
     if(!['RESERVED','EXPIRED'].includes(r.state))return {decision:'REVIEW',reason:'CONFLICT'}
     const p=terms(saleDay),chargeId=uuid()
     run('INSERT INTO credit_periods VALUES(?,?,?,?) ON CONFLICT(start) DO NOTHING',p.start,p.end,p.due,p.grace)
     run('INSERT INTO charges VALUES(?,?,?,?,?,?,?)',chargeId,r.id,paymentId,r.line,folio,saleDay,p.start)
     run("UPDATE reservations SET state='CONFIRMED' WHERE id=?",r.id)
     result={decision:'CONFIRMED',chargeId,reservationId:r.id,state:'CONFIRMED'}
    }
   }
   audit(now,session.operatorId,'payment.recovered',r.customer,r.id,{proof,bill:r.bill,attempt:r.attempt,line:r.line,result})
   return result
  })
 }
 function snapshot(session) {
  permission(session,'credit.reconcile')
  return tx(now=>{
   expire(now)
   return {
    charges:all('SELECT c.*,r.customer,r.bill,r.order_id,r.terminal,r.attempt,r.cents,r.state FROM charges c JOIN reservations r ON r.id=c.reservation ORDER BY c.rowid'),
    holds:all("SELECT * FROM reservations WHERE state IN ('RESERVED','EXPIRED') ORDER BY created"),
    reversals:all('SELECT * FROM reversals ORDER BY rowid'),
    collections:all('SELECT * FROM credit_payments ORDER BY day,rowid'),
    receipts:all("SELECT reference,customer,detail FROM audit_log WHERE operation='collection.receipt' ORDER BY seq"),
    exceptionEvents:all("SELECT seq,at,actor,operation,customer,reference,detail FROM audit_log WHERE operation LIKE 'exception.%' OR operation='collection.compensated' ORDER BY seq")
   }
  })
 }
 return {pending,recover,snapshot}
}
module.exports={recovery}
