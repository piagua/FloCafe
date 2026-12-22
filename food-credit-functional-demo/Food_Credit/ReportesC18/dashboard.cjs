'use strict'
// The period ledger is historical. Open lots always reflect the current snapshot.
const {summarize}=require('./settlements.cjs')
function check(ok){if(!ok)throw Error('DASHBOARD_MISMATCH')}
function sum(list,fn){
 return list.reduce((n,row)=>{
  const v=fn(row)
  check(Number.isSafeInteger(v)&&Number.isSafeInteger(n+v))
  return n+v
 },0)
}
function detail(b,cut,movements){
 const collections=movements.filter(m=>m.type==='payment'||m.type==='compensation')
 const netBy=method=>sum(collections.filter(m=>m.method===method),m=>-m.amount)
 const cash=netBy('Efectivo'),transfer=netBy('Transferencia')
 const net=cut.payment-cut.compensation
 check(cash+transfer===net)
 check(sum([cut.opening,cut.charge,-cut.refund,-cut.cancel,-net],v=>v)===cut.closing)
 return {cash,transfer,net,debt:b.debt,favor:b.favor,late:b.late,held:b.held}
}
function dashboard(rows,selected){
 const {cut,age}=summarize(rows)
 const totals={cut,age}
 for(const key of ['debt','favor','late','held','cash','transfer','net'])totals[key]=sum(rows,r=>r[key])
 const lots=rows.flatMap(r=>r.age.lots)
 check(sum(lots,l=>l.outstanding)===totals.debt)
 check(sum(lots.filter(l=>l.days>0),l=>l.outstanding)===totals.late)
 const next=lots.filter(l=>l.bucket==='current').map(l=>l.due).sort()[0]||null
 totals.current=totals.debt-totals.late
 totals.nextDue=next
 totals.nextAmount=sum(lots.filter(l=>l.due===next),l=>l.outstanding)
 totals.debtors=rows.filter(r=>r.debt>0).length
 totals.overdueCount=rows.filter(r=>r.late>0).length
 totals.reversals=sum([cut.refund,cut.cancel],v=>v)
 const computed=sum([cut.opening,cut.charge,-totals.reversals,-totals.net],v=>v)
 totals.difference=computed-(cut.debt-cut.favor)
 check(totals.difference===0&&totals.cash+totals.transfer===totals.net)
 if(!selected.closed)check(cut.debt===totals.debt&&cut.favor===totals.favor)
 return totals
}
module.exports={detail,dashboard}
