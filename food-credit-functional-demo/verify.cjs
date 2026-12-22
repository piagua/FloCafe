'use strict'
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {DatabaseSync}=require('node:sqlite')
module.exports=function verify(id,{c,suspended,ref,charge}){
 assert.match(id,/^c17-[a-f0-9-]{36}$/)
 const query=(d,sql,...p)=>d.prepare(sql).all(...p).map(Object.values)
 const db=[]
 try{
   for(const file of ['Food_Credit/perfil/'+id+'/demo-environment/flo.db','Database/Pruebas/'+id+'.db']){
     const p=path.resolve(__dirname,file)
     assert.equal(fs.realpathSync.native(p).toLowerCase(),p.toLowerCase())
     assert.equal(fs.lstatSync(p).nlink,1)
     const d=new DatabaseSync(p,{readOnly:true})
     db.push(d)
     d.exec('PRAGMA query_only=ON')
     assert.deepEqual(query(d,'PRAGMA integrity_check'),[['ok']])
     assert.deepEqual(query(d,'PRAGMA foreign_key_check'),[])
   }
   const [pos,ledger]=db
   assert.deepEqual(query(pos,'PRAGMA user_version'),[[164]])
   assert.deepEqual(query(ledger,'PRAGMA user_version'),[[1]])
   assert.deepEqual(query(pos,'SELECT total,balance,paid_amount FROM bills WHERE customer_id=?',suspended),[[165,165,0]])
   const rows=query(pos,'SELECT id,total,balance,payment_details FROM bills WHERE customer_id=?',c)
   assert.equal(rows.length,1)
   const [[bill,total,balance,raw]]=rows
   assert.deepEqual([total,balance],[165,0])
   const lines=JSON.parse(raw)
   assert.deepEqual(lines.map(l=>[l.method,l.amount]),[['Fiado',100],['cash',65]])
   assert.equal(lines[0].transaction_id,charge)
   assert(lines.every(l=>l.collected_by&&l.cash_session_id===lines[0].cash_session_id))
   assert.deepEqual(query(ledger,'SELECT r.customer,r.bill,r.cents,r.state,c.payment FROM charges c JOIN reservations r ON c.reservation=r.id'),[[c,String(bill),10000,'CONFIRMED',charge]])
   assert.deepEqual(query(ledger,'SELECT customer,cents,id,method FROM credit_payments'),[[c,4000,ref,'Efectivo']])
   assert.deepEqual(query(ledger,"SELECT reference FROM audit_log WHERE operation='collection.receipt'"),[[ref]])
   assert.deepEqual(query(ledger,"SELECT count(*) FROM reservations WHERE state IN ('RESERVED','EXPIRED')"),[[0]])
   assert.deepEqual(query(pos,"SELECT amount_cents,reason,cash_session_id,voided_at FROM cash_drawer_movements WHERE movement_type='pay_in'"),[[4000,'FOOD_CREDIT COLLECTION:'+ref,lines[0].cash_session_id,null]])
   assert.deepEqual(query(pos,'SELECT scope,gross_collected_cents,pay_in_cents,expected_cash_cents,counted_cash_cents,variance_cents FROM cash_closures ORDER BY id'),['session','day'].map(k=>[k,16500,4000,10500,10500,0]))
   return {integrity:['ok','ok'],foreignKeyViolations:0,sale:16500,cash:6500,credit:10000,payment:4000,receipts:1,debt:6000,available:4000,drawer:10500,variance:0}
 }finally{for(const d of db)d.close()}
}
