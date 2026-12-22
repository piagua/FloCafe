'use strict'
const {period,add}=require('../Motor/reglas.cjs')
const {statement}=require('./statement.cjs')
function verify(ok){if(!ok)throw Error('INVALID_SETTLEMENT')}
function increment(obj,key,n){
 const total=obj[key]+n
 verify(Number.isSafeInteger(total))
 obj[key]=total
}
// Use the same monthly cut as Motor. Preserve terms already recorded on a sale.
function calendar(all,today,cut){
 const terms=all('SELECT start,end,due,grace FROM credit_periods ORDER BY start')
 const existing=new Map(terms.map(p=>[p.start,p]))
 const months=new Map(terms.map(p=>[p.start.slice(0,7),p.start.endsWith('-01')?+p.end.slice(-2):+p.start.slice(-2)-1]))
 const rules=all('SELECT cut,delay,grace FROM settings WHERE singleton=1')[0]
 function at(d){
  const p=period(d,months.get(d.slice(0,7))??rules.cut,rules.delay,rules.grace)
  const t=existing.get(p.start)||p
  verify(t.end===p.end&&t.start<=d&&d<=t.end&&t.due>=t.end&&Number.isInteger(t.grace)&&t.grace>=0)
  return {...t,lastOnTime:add(t.due,t.grace),closed:t.end<today}
 }
 const current=at(today),previous=at(add(current.start,-1))
 const earliest=terms[0]?.start<previous.start?terms[0].start:previous.start
 const periods=[current,previous]
 while(periods.at(-1).start>earliest)periods.push(at(add(periods.at(-1).start,-1)))
 const selected=cut?periods.find(p=>p.end===cut):previous
 return {periods,selected}
}
const buckets=['current','grace','d1_15','d16_30','d31_60','d61']
function aging(open,today){
 const totals=Object.fromEntries(buckets.map(k=>[k,0]))
 const lots=open.map(l=>{
  const lastOnTime=add(l.due,l.grace)
  const days=Math.max(0,(Date.parse(today)-Date.parse(lastOnTime))/86400000)
  verify(Number.isInteger(days)&&Number.isSafeInteger(l.left)&&l.left>0)
  const bucket=today<=l.due?'current':!days?'grace':days<=15?'d1_15':days<=30?'d16_30':days<=60?'d31_60':'d61'
  increment(totals,bucket,l.left)
  return {folio:l.folio,start:l.period,end:l.end,due:l.due,grace:l.grace,lastOnTime,days,bucket,outstanding:l.left}
 })
 return {totals,lots}
}
function settlement(all,customer,b,today,selected,panel=false){
 const {opening,closing,totals:t,movements}=statement(all,customer,b,today,{from:selected.start,to:selected.closed?selected.end:today})
 const cut={opening,...t,closing,debt:Math.max(0,closing),favor:Math.max(0,-closing)}
 const age=aging(b.open,today)
 verify(age.totals.current+age.totals.grace===b.debt-b.late)
 verify(buckets.slice(2).reduce((n,k)=>n+age.totals[k],0)===b.late)
 return {customer,cut,age,...(panel?require('./dashboard.cjs').detail(b,cut,movements):{})}
}
function summarize(rows){
 const cut={opening:0,charge:0,payment:0,refund:0,cancel:0,compensation:0,closing:0,debt:0,favor:0}
 const age=Object.fromEntries(buckets.map(k=>[k,0]))
 for(const row of rows){
  for(const k in cut)increment(cut,k,row.cut[k])
  for(const k in age)increment(age,k,row.age.totals[k])
 }
 verify(cut.debt-cut.favor===cut.closing)
 return {cut,age}
}
module.exports={calendar,settlement,summarize,aging}
