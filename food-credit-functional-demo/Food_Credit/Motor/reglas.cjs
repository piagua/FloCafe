'use strict'
// Adapted from 4496 common.ts and ledger.ts. No runtime dependency on the pilot.
const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Mexico_City'})
const day=ms=>fmt.format(new Date(ms))
const add=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
const money=n=>Number.isSafeInteger(n)&&n>0&&n<=1000000000
function period(d,cut=15,delay=0,grace=0){
 const month=d.slice(0,7),mid=month+'-'+String(cut).padStart(2,'0')
 const last=new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10)
 const end=d<=mid?mid:last
 return {start:d<=mid?month+'-01':add(mid,1),end,due:add(end,delay),grace}
}
function balance(account,lots,payments,held,today){
 // Each lot is already net of reversals against its own line, oldest first.
 function apply(amount,target){
  for(const lot of lots){
   if(target&&lot.id!==target)continue
   const used=Math.min(amount,lot.left)
   lot.left-=used;amount-=used
   if(!amount)break
  }
  return amount
 }
 let free=0
 for(const p of payments)free+=apply(p.cents,p.target)
 const favor=apply(free)
 const open=lots.filter(l=>l.left>0)
 const sum=rows=>rows.reduce((s,l)=>s+l.left,0)
 const debt=sum(open),late=sum(open.filter(l=>add(l.due,l.grace)<today))
 const status=account?.status??'UNAUTHORIZED'
 const state=status==='ACTIVE'&&late?'OVERDUE':status
 const available=state==='ACTIVE'?Math.max(0,account.limit_cents-debt-held):0
 return {state,debt,late,held,favor,available,due:open[0]?.due??null,open}
}
module.exports={day,add,money,period,balance}
