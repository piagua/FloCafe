'use strict'
require('../entorno.cjs')
const fs=require('node:fs'),path=require('node:path')
const {DatabaseSync}=require('node:sqlite')
const {randomUUID:uuid,createHash}=require('node:crypto')
const {canonical,prepare,validMessage,validateReply,adapter,receiver}=require('../Contrato/v1/contrato.cjs')
const {day,money,period,balance}=require('./reglas.cjs')
const digest=x=>createHash('sha256').update(canonical(x)).digest('hex')
const id=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(s)
const review=(reason='MISMATCH')=>({decision:'REVIEW',reason})
const deny=reason=>({decision:'DENIED',reason})
function check(ok,msg){if(!ok)throw Error(msg)}
function open({test,restaurantId='LAB',methodId=1,clock=Date.now}={}){
 check(id(restaurantId)&&Number.isSafeInteger(methodId)&&methodId>0,'CONFIG')
 check(test===undefined||/^[a-z0-9-]{1,70}$/.test(test)&&typeof test==='string','TEST_ID')
 const root=path.resolve(__dirname,'../../Database',test?'Pruebas':'Food_Credit')
 fs.mkdirSync(root,{recursive:true})
 const file=path.join(root,test?test+'.db':'food_credit_c13.db')
 check(fs.realpathSync.native(root).toLowerCase()===root.toLowerCase(),'DIRECTORY')
 for(const suffix of ['','-wal','-shm','-journal']){
  const item=fs.lstatSync(file+suffix,{throwIfNoEntry:false})
  if(item)check(item.isFile()&&item.nlink===1,'UNSAFE_PATH')
 }
 const db=new DatabaseSync(file,{timeout:1200})
 const run=(q,...p)=>db.prepare(q).run(...p)
 const one=(q,...p)=>db.prepare(q).get(...p)
 const all=(q,...p)=>db.prepare(q).all(...p)
 function tx(fn){
  db.exec('BEGIN IMMEDIATE')
  try{const result=fn(clock());db.exec('COMMIT');return result}
  catch(e){db.exec('ROLLBACK');throw e}
 }
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1200; PRAGMA temp_store=MEMORY')
  tx(()=>{
   const v=one('PRAGMA user_version').user_version
   if(v===0&&!one("SELECT name FROM sqlite_master LIMIT 1")){
    db.exec(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'))
    run('INSERT INTO settings VALUES(1,?,?,15,0,0,60)',restaurantId,methodId)
   }else check(v===1&&one('PRAGMA application_id').application_id===1178817329,'SCHEMA')
   const c=one('SELECT * FROM settings')
   check(c.restaurant===restaurantId&&c.method===methodId,'CONFIG_MISMATCH')
  })
  check(one('PRAGMA journal_mode=WAL').journal_mode==='wal','WAL')
  db.exec('PRAGMA synchronous=FULL')
 }catch(e){db.close();throw e}
 function audit(at,actor,op,customer,ref,detail){
  run('INSERT INTO audit_log(at,actor,operation,customer,reference,detail) VALUES(?,?,?,?,?,?)',at,actor,op,customer,ref,JSON.stringify(detail))
 }
 function expire(now){
  for(const r of all("SELECT id,customer FROM reservations WHERE state='RESERVED' AND expires<=?",now)){
   run("UPDATE reservations SET state='EXPIRED' WHERE id=?",r.id)
   audit(now,'SYSTEM','hold.expired',r.customer,r.id,{release:false})
  }
 }
 function terms(d){
  const existing=one('SELECT * FROM credit_periods WHERE ? BETWEEN start AND end',d)
  if(existing)return existing
  const c=one('SELECT * FROM settings')
  const month=one('SELECT * FROM credit_periods WHERE substr(start,1,7)=?',d.slice(0,7))
  const cut=month?(month.start.endsWith('-01')?+month.end.slice(-2):+month.start.slice(-2)-1):c.cut
  return period(d,cut,c.delay,c.grace)
 }
 function summary(customer,now){
  const account=one('SELECT * FROM credit_accounts WHERE customer=?',customer)
  const lots=all(`SELECT c.id,p.due,p.grace,r.cents-COALESCE((SELECT sum(cents) FROM reversals WHERE charge=c.id),0) AS "left"
   FROM charges c JOIN reservations r ON c.reservation=r.id JOIN credit_periods p ON p.start=c.period
   WHERE r.customer=? ORDER BY c.day,c.rowid`,customer)
  const payments=all("SELECT p.cents,p.target FROM credit_payments p WHERE p.customer=? AND NOT EXISTS(SELECT 1 FROM audit_log a WHERE a.operation='collection.compensated' AND a.reference=p.id) ORDER BY p.day,p.rowid",customer)
  const held=one("SELECT COALESCE(sum(cents),0) AS held FROM reservations WHERE customer=? AND state IN ('RESERVED','EXPIRED')",customer).held
  return balance(account,lots,payments,held,day(now))
 }
 // Local administration methods. Caller supplies trusted administrative context.
 function admin(session){
  check(session?.authenticated===true&&session.restaurantId===restaurantId&&id(session.operatorId)&&
   Array.isArray(session.permissions)&&session.permissions.includes('credit.manage'),'FORBIDDEN')
  return session.operatorId
 }
 function account(session,customer,status,limit){
  const actor=admin(session)
  check(id(customer)&&['ACTIVE','SUSPENDED','UNAUTHORIZED'].includes(status)&&(limit===0||money(limit)),'ACCOUNT')
  return tx(now=>{
   const before=one('SELECT status,limit_cents FROM credit_accounts WHERE customer=?',customer)
   run('INSERT INTO credit_accounts VALUES(?,?,?) ON CONFLICT(customer) DO UPDATE SET status=excluded.status,limit_cents=excluded.limit_cents',customer,status,limit)
   audit(now,actor,'account',customer,null,{before,status,limit})
  })
 }
 function configure(session,{cut=15,delay=0,grace=0,ttl=60}){
  const actor=admin(session)
  check([cut,delay,grace,ttl].every(Number.isInteger),'RULES')
  return tx(now=>{
   run('UPDATE settings SET cut=?,delay=?,grace=?,ttl=?',cut,delay,grace,ttl)
   audit(now,actor,'rules',null,null,{cut,delay,grace,ttl})
  })
 }
 function pay(session,{reference,customer,cents,method,bankRef='',target=null,receipt}){
  const actor=admin(session)
  check(id(customer)&&id(reference)&&money(cents)&&['Efectivo','Transferencia'].includes(method)&&
   typeof bankRef==='string'&&bankRef.length<=100&&(method!=='Transferencia'||bankRef.trim())&&(target===null||id(target)),'PAYMENT')
  if(receipt)check(/^c17-[0-9a-f-]{36}$/.test(test||'')&&receipt.actor===actor&&/^\d{4}-\d{2}-\d{2}$/.test(receipt.businessDate)&&((method==='Efectivo'&&Number.isSafeInteger(receipt.sessionId)&&receipt.sessionId>0)||(method==='Transferencia'&&receipt.sessionId===null)),'PAYMENT')
  return tx(now=>{
   const prior=one('SELECT * FROM credit_payments WHERE id=?',reference)
   if(prior){
    check(!one("SELECT 1 FROM audit_log WHERE operation='collection.compensated' AND reference=?",reference),'CONFLICT')
    check(prior.customer===customer&&prior.cents===cents&&prior.method===method&&prior.bank_ref===bankRef&&prior.target===target,'CONFLICT')
    const entry=one("SELECT detail FROM audit_log WHERE operation='collection.receipt' AND reference=?",reference)
    check(!!entry===!!receipt,'CONFLICT')
    if(receipt){const stored=JSON.parse(entry.detail);check(stored.actor===receipt.actor&&stored.sessionId===receipt.sessionId&&stored.businessDate===receipt.businessDate,'CONFLICT')}
    return reference
   }
   if(method==='Transferencia')check(!one("SELECT id FROM credit_payments WHERE method='Transferencia' AND lower(trim(bank_ref))=lower(trim(?))",bankRef),'CONFLICT')
   const a=summary(customer,now)
   check(cents<=a.debt&&(!target||a.open.some(l=>l.id===target&&l.left>=cents)),'OVERPAYMENT')
   run('INSERT INTO credit_payments VALUES(?,?,?,?,?,?,?)',reference,customer,day(now),cents,method,bankRef,target)
   audit(now,actor,'collection',customer,reference,{cents,method,target})
   if(receipt)audit(now,actor,'collection.receipt',customer,reference,{...receipt,debtBefore:a.debt,debtAfter:a.debt-cents})
   return reference
  })
 }
 function find(m){
  return one('SELECT * FROM reservations WHERE terminal=? AND attempt=? AND line=?',m.terminalId,m.attemptId,m.lineId)
 }
 function decide(m,now){
  const {customerId:c,op,amountCents:n,lineId:l}=m
  if(op==='customer.selected'||op==='payment.methodSelected'){
   const a=summary(c,now)
   return {decision:'INFO',state:a.state,availableCents:a.available,dueDate:a.due??terms(day(now)).due}
  }
  const r=find(m)
  if(r&&(r.customer!==c||r.bill!==m.billId||r.order_id!==m.orderId||r.cents!==n||r.method!==m.methodId))return review()
  if(op==='payment.status')return {decision:'STATUS',state:r?.state??'NOT_FOUND'}
  if(op==='payment.beforeConfirm'){
   if(r)return review(r.state==='EXPIRED'?'EXPIRED':'CONFLICT')
   const a=summary(c,now)
   if(a.state!=='ACTIVE')return deny(a.state)
   if(!money(n)||n>a.available)return deny('LIMIT')
   if(one("SELECT 1 FROM reservations WHERE bill=? AND line=? AND state!='RELEASED'",m.billId,l))return review('CONFLICT')
   const expires=now+one('SELECT ttl FROM settings').ttl*1000
   const token=uuid()
   run("INSERT INTO reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'RESERVED')",token,c,m.terminalId,m.operatorId,m.orderId,m.billId,m.attemptId,l,m.methodId,n,now,expires)
   return {decision:'RESERVED',reservationId:token,expiresAtMs:expires}
  }
  if(!r||r.id!==m.reservationId)return review()
  if(op==='payment.aborted'){
   if(!['RESERVED','EXPIRED','RELEASED'].includes(r.state))return review()
   run("UPDATE reservations SET state='RELEASED' WHERE id=?",r.id)
   return {decision:'RELEASED'}
  }
  const charge=one('SELECT * FROM charges WHERE payment=? AND line=?',m.paymentId,l)
  if(charge&&(charge.reservation!==r.id||charge.folio!==m.folio))return review('CONFLICT')
  if(op==='payment.completed'){
   if(charge)return {decision:'CONFIRMED',chargeId:charge.id}
   if(r.state!=='RESERVED')return review(r.state==='EXPIRED'?'EXPIRED':'MISMATCH')
   const d=day(now),p=terms(d),chargeId=uuid()
   run('INSERT INTO credit_periods VALUES(?,?,?,?) ON CONFLICT(start) DO NOTHING',p.start,p.end,p.due,p.grace)
   run('INSERT INTO charges VALUES(?,?,?,?,?,?,?)',chargeId,r.id,m.paymentId,l,m.folio,d,p.start)
   run("UPDATE reservations SET state='CONFIRMED' WHERE id=?",r.id)
   return {decision:'CONFIRMED',chargeId}
  }
  if(!charge)return review()
  const prior=one('SELECT * FROM reversals WHERE ref=? AND line=?',m.reversalId,l)
  if(prior)return prior.charge===charge.id&&prior.cents===m.reversalCents&&prior.kind===op?
    {decision:'REVERSED',adjustmentId:prior.id}:review('CONFLICT')
  const total=one('SELECT COALESCE(sum(cents),0) AS cents FROM reversals WHERE charge=?',charge.id).cents+m.reversalCents
  if(total>n||op==='order.cancelled'&&total!==n)return review('AMBIGUOUS')
  const adjustmentId=uuid()
  run('INSERT INTO reversals VALUES(?,?,?,?,?,?)',adjustmentId,charge.id,m.reversalId,l,op,m.reversalCents)
  if(total===n)run("UPDATE reservations SET state='REVERSED' WHERE id=?",r.id)
  return {decision:'REVERSED',adjustmentId}
 }
 function processMessage(m,now){
  const h=digest(m),prior=one('SELECT * FROM requests WHERE key=?',m.key)
  const read=['customer.selected','payment.methodSelected','payment.status'].includes(m.op)
  let answer
  const {key,eventId,operatorId,...facts}=m
  const fingerprint=digest(facts)
  if(prior&&prior.digest!==h)answer=review('CONFLICT')
  else if(prior&&!read){
   answer=JSON.parse(prior.answer)
   if(answer.decision==='RESERVED'){
    const row=find(m)
    if(row?.state!=='RESERVED')answer=review(row?.state==='EXPIRED'?'EXPIRED':'CONFLICT')
    else {
     // A decision may have changed while the POS retried. Keep the hold until reconciliation.
     const current=summary(m.customerId,now)
     const limit=one('SELECT limit_cents FROM credit_accounts WHERE customer=?',m.customerId).limit_cents
     if(current.state!=='ACTIVE')answer=review(current.state)
     else if(current.held+current.debt>limit)answer=review('LIMIT')
    }
   }
  }else{
   const event=eventId&&one('SELECT * FROM events WHERE event=? AND line=?',eventId,m.lineId)
   answer=event?(event.digest===fingerprint?JSON.parse(event.answer):review('CONFLICT')):decide(m,now)
   if(!prior)run('INSERT INTO requests VALUES(?,?,?)',key,h,JSON.stringify(answer))
   if(eventId&&!event&&answer.decision!=='REVIEW')run('INSERT INTO events VALUES(?,?,?,?)',eventId,m.lineId,fingerprint,JSON.stringify(answer))
  }
  validateReply(m,{...m,result:answer})
  audit(now,operatorId,m.op,m.customerId,key,{terminal:m.terminalId,bill:m.billId,attempt:m.attemptId,line:m.lineId,cents:m.amountCents,
    reservation:m.reservationId,eventId,payment:m.paymentId,folio:m.folio,reversal:m.reversalId,reversalCents:m.reversalCents,repeated:!!prior,answer})
  return answer
 }
 function processGroup(messages){
  for(const m of messages){
   validMessage(m)
   check(m.restaurantId===restaurantId&&(m.op==='customer.selected'||m.methodId===methodId),'CONFIG_MISMATCH')
  }
  return tx(now=>{
   expire(now)
   if(messages.length===1)return [processMessage(messages[0],now)]
   const first=messages[0]
   check(['payment.beforeConfirm','payment.completed','payment.aborted'].includes(first.op)&&messages.length<=100,'GROUP')
   check(new Set(messages.map(m=>m.lineId)).size===messages.length&&new Set(messages.map(m=>m.key)).size===messages.length,'DUPLICATE')
   check(messages.every(m=>['op','terminalId','operatorId','customerId','orderId','billId','attemptId'].every(k=>m[k]===first[k])),'GROUP')
   const expected={'payment.beforeConfirm':'RESERVED','payment.completed':'CONFIRMED','payment.aborted':'RELEASED'}[first.op]
   db.exec('SAVEPOINT batch')
   const results=messages.map(m=>processMessage(m,now))
   const failure=results.find(a=>a.decision!==expected)
   if(failure){
    db.exec('ROLLBACK TO batch')
    for(const m of messages){
     run('INSERT INTO requests VALUES(?,?,?) ON CONFLICT(key) DO NOTHING',m.key,digest(m),JSON.stringify(failure))
     audit(now,m.operatorId,'batch.refused',m.customerId,m.key,{op:m.op,line:m.lineId,failure})
    }
   }
   db.exec('RELEASE batch')
   return failure?messages.map(()=>failure):results
  })
 }
 function connect(terminalId,secret){
  check(id(terminalId),'TERMINAL')
  const config={restaurantId,terminalId,methodId}
  const call=adapter(config,secret,receiver(secret,m=>processGroup([m])[0]))
  return {call, group(session,inputs){
   check(Array.isArray(inputs)&&inputs.length>0,'GROUP')
   return processGroup(inputs.map(m=>prepare(config,session,m)))
  }}
 }
 const recoverApi=require('./recuperacion.cjs').recovery({one,all,run,tx,expire,terms,audit,day,uuid,check,id,money,restaurantId,methodId})
 const exceptional=require('./excepciones-c17.cjs').exceptions({one,all,tx,audit,check,id,test,restaurantId,summary,digest});
 return {account,configure,pay,connect,...recoverApi,...exceptional,
  inspect(session,customer){admin(session);return tx(now=>{expire(now);return summary(customer,now)})},
  history(session,customer){admin(session);return all('SELECT * FROM audit_log WHERE customer=? ORDER BY seq',customer)},
  close(){db.close()}}
}
module.exports={open}
