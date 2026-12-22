'use strict'
const fs=require('node:fs'),path=require('node:path')
const {DatabaseSync}=require('node:sqlite')
const {day,balance,add}=require('../Motor/reglas.cjs')
const settlements=require('./settlements.cjs')
const express=require('../FloCafe/node_modules/express')
const {Worker,workerData,parentPort,isMainThread}=require('node:worker_threads')
const root=path.resolve(__dirname,'../../Database/Pruebas')
const validDate=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) &&
 Number.isFinite(Date.parse(d)) && add(d,0)===d
function check(ok){if(!ok)throw Error('INVALID_SNAPSHOT')}
function labFile(id){
 check(typeof id==='string' && /^c17-[a-f0-9-]{36}$/.test(id))
 const file=path.join(root,id+'.db')
 check(fs.realpathSync.native(root).toLowerCase()===root.toLowerCase())
 for(const ext of ['','-wal','-shm','-journal']){
  const stat=fs.lstatSync(file+ext,{throwIfNoEntry:false})
  check(!stat ? ext!=='' : stat.isFile()&&stat.nlink===1)
 }
 return file
}
function sum(rows,key){
 return rows.reduce((s,row)=>{
  check(Number.isSafeInteger(row[key])&&row[key]>=0&&Number.isSafeInteger(s+row[key]))
  return s+row[key]
 },0)
}
function read({id,today,query:q,kind}){
 const db=new DatabaseSync(labFile(id),{readOnly:true,timeout:1200})
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN')
  const all=(sql,...args)=>db.prepare(sql).all(...args)
  check(all('PRAGMA application_id')[0].application_id===1178817329 &&
   all('PRAGMA user_version')[0].user_version===1 &&
   all("SELECT 1 FROM settings WHERE singleton=1 AND restaurant='LAB' AND method=1").length===1)
  check(!all('PRAGMA foreign_key_check').length)
  const meta={currency:'MXN',unit:'cent',today,timeZone:'America/Mexico_City'}
  const payments=all(`SELECT p.customer,p.day,p.cents,p.method,p.target,
    EXISTS(SELECT 1 FROM audit_log a WHERE a.operation='collection.compensated' AND a.reference=p.id) compensated
    FROM credit_payments p ORDER BY p.day,p.rowid`)
  if(kind==='collections'){
   const rows=payments.filter(p=>p.day>=q.from && p.day<=q.to && (!q.customer||p.customer===q.customer))
   const net=rows.filter(p=>!p.compensated)
   return {...meta,from:q.from,to:q.to,customer:q.customer||null,count:rows.length,
    gross:sum(rows,'cents'),compensated:sum(rows.filter(p=>p.compensated),'cents'),
    cash:sum(net.filter(p=>p.method==='Efectivo'),'cents'),
    transfer:sum(net.filter(p=>p.method==='Transferencia'),'cents'),net:sum(net,'cents')}
  }
  const panel=kind==='dashboard'
  const schedule=panel||kind==='settlements'?settlements.calendar(all,today,q.cut):null
  if(panel&&!q.cut)schedule.selected=schedule.periods[0]
  if(schedule&&!schedule.selected)return {invalidCut:true}
  const accounts=all('SELECT * FROM credit_accounts ORDER BY customer')
  const groups=new Map(accounts.map(a=>[a.customer,{charges:[],payments:[],holds:[]}]))
  for(const row of all(`SELECT r.customer,c.id,c.folio,c.day,c.period,p.end,p.due,p.grace,r.cents,
    r.cents-COALESCE((SELECT sum(cents) FROM reversals WHERE charge=c.id),0) AS "left"
    FROM charges c JOIN reservations r ON r.id=c.reservation JOIN credit_periods p ON p.start=c.period
    ORDER BY c.day,c.rowid`)){
   check(row.left>=0 && validDate(row.due))
   groups.get(row.customer).charges.push(row)
  }
  for(const p of payments)if(!p.compensated)groups.get(p.customer).payments.push(p)
  for(const h of all("SELECT customer,cents FROM reservations WHERE state IN ('RESERVED','EXPIRED')"))
   groups.get(h.customer).holds.push(h)
  const rows=[]
  for(const a of accounts){
   if(q.customer&&q.customer!==a.customer)continue
   const {charges,payments,holds}=groups.get(a.customer)
   sum(charges,'cents');sum(payments,'cents')
   const b=balance(a,charges,payments,sum(holds,'cents'),today)
   if(schedule){
    rows.push(settlements.settlement(all,a.customer,b,today,schedule.selected,panel))
    continue
   }
   if(q.state&&b.state!==q.state || q.overdue==='true'&&!b.late)continue
   const {open,...fields}=b
   const row={customer:a.customer,limit:a.limit_cents,...fields,current:b.debt-b.late}
   if(kind==='statement')row.statement=require('./statement.cjs').statement(all,a.customer,b,today,q)
   if(kind==='detail'||kind==='statement')row.open=open.map(l=>({folio:l.folio,day:l.day,period:l.period,due:l.due,
    grace:l.grace,outstanding:l.left,overdue:add(l.due,l.grace)<today}))
   rows.push(row)
  }
  if(schedule)return {...meta,...schedule,count:rows.length,rows,totals:panel?require('./dashboard.cjs').dashboard(rows,schedule.selected):settlements.summarize(rows)}
  const totals={}
  for(const k of ['limit','debt','current','late','available','favor','held'])totals[k]=sum(rows,k)
  return {...meta,count:rows.length,totals,...(kind==='summary'?{}:{rows})}
 }finally{db.close()}
}
if(!isMainThread&&workerData?.type==='creditReport18')parentPort.postMessage(read(workerData))
function snapshot(args){
 return new Promise((resolve,reject)=>{
  const w=new Worker(__filename,{workerData:{...args,type:'creditReport18'}})
  w.once('message',resolve)
  w.once('error',reject)
  w.once('exit',()=>reject(Error('REPORT_STOPPED')))
 })
}
// Mount after verified session middleware. financialAuth is supplied by the host.
function router({id,financialAuth,exportAuth,names,printPolicy=()=>undefined,clock=Date.now}){
 labFile(id)
 check(typeof financialAuth==='function')
 const api=express.Router()
 let writing=false
 for(const [route,kind] of [['/dashboard','dashboard'],['/settlements','settlements'],['/summary','summary'],['/accounts','accounts'],['/accounts/:customer','detail'],['/accounts/:customer/statement','statement'],['/collections','collections']]){
  api.get(route,async(req,res)=>{
   res.set('Cache-Control','no-store')
   const actor=req.user?.userId
   if(typeof actor!=='string'||!actor)return res.sendStatus(401)
   try{
    if(await financialAuth(actor)!==true)return res.sendStatus(403)
    const format=req.get('X-FC-Export')
    const downloadable=['accounts','statement','settlements'].includes(kind)
    const canExport=async()=>downloadable&&typeof exportAuth==='function'&&await exportAuth(actor)===true
    if(format!==undefined){
     if(!downloadable||!['pdf','xlsx'].includes(format))return res.sendStatus(400)
     if(!await canExport())return res.sendStatus(403)
    }
    const today=day(clock()),q={...req.query}
    const allowed=['dashboard','settlements'].includes(kind)?['cut']:kind==='statement'?['from','to']:kind==='detail'?[]:kind==='collections'?['customer','from','to']:['customer','state','overdue']
    if(Object.keys(q).some(k=>!allowed.includes(k)||typeof q[k]!=='string')||
     (q.state!==undefined&&!['ACTIVE','SUSPENDED','OVERDUE','UNAUTHORIZED'].includes(q.state))||
     (q.overdue!==undefined&&q.overdue!=='true'))return res.sendStatus(400)
    if(q.cut!==undefined&&!validDate(q.cut))return res.sendStatus(400)
    if(kind==='statement'){
     if((q.from!==undefined&&!validDate(q.from))||(q.to!==undefined&&!validDate(q.to))||
       (q.to||today)>today||q.from>(q.to||today))return res.sendStatus(400)
    }
    if(kind==='statement'||kind==='detail')q.customer=req.params.customer
    if(q.customer!==undefined&&!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(q.customer))return res.sendStatus(400)
    if(kind==='collections'){
     q.from??=today;q.to??=q.from
     if(!validDate(q.from)||!validDate(q.to)||q.from>q.to||q.to>today)return res.sendStatus(400)
    }
    const result=await snapshot({id,today,query:q,kind})
    if(result.invalidCut)return res.sendStatus(400)
    if((kind==='detail'||kind==='statement')&&!result.count)return res.sendStatus(404)
    if(await financialAuth(actor)!==true)return res.sendStatus(403)
    if(names&&result.rows){
     const labels=names(result.rows.map(r=>r.customer))
     result.rows.forEach((r,i)=>{r.name=labels[i]})
    }
    if(downloadable){
     const version=require('node:crypto').createHash('sha256').update(JSON.stringify(result)).digest('hex')
     res.set('X-FC-View',version)
     res.set('X-FC-Can-Export',await canExport()?'1':'0')
     if(format){
      const {model,generate,filters}=require('./exports.cjs')
      const language=req.get('X-FC-Language')??'es',index=req.get('X-FC-Entry')
      if(!require('./flo-languages.js').isLanguage(language))return res.sendStatus(400)
      if(index!==undefined&&(kind!=='statement'||format!=='pdf'||!/^\d{1,6}$/.test(index)))return res.sendStatus(400)
      const movement=index===undefined?null:result.rows[0].statement.movements[Number(index)]
      if(index!==undefined&&movement?.type!=='payment')return res.sendStatus(400)
      const f=filters(req.get('X-FC-Filters'),kind)
      if(!f)return res.sendStatus(400)
      if(req.get('X-FC-View')!==version)return res.sendStatus(409)
      if(writing)return res.sendStatus(429)
      writing=true
      try{
       const doc=movement?require('./documents.cjs').entry(result,movement.reference,language,printPolicy()):model(kind,result,f,language)
       const out=await generate(doc,format)
       if(await financialAuth(actor)!==true||!await canExport())return res.sendStatus(403)
       res.set('X-FC-Filename',out.file)
       res.set('X-Content-Type-Options','nosniff')
       // Chrome can divert a PDF fetch to its viewer. Transfer its bytes as base64.
       if(format==='pdf')return res.json({pdf:Buffer.from(out.bytes).toString('base64')})
       return res.type(out.type).send(out.bytes)
      }finally{writing=false}
     }
    }
    res.json(result)
   }catch{return res.status(503).json({error:'REPORT_UNAVAILABLE'})}
  })
 }
 return api
}
module.exports={router}
