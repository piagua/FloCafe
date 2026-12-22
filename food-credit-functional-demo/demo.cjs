'use strict'
require('./validate.cjs')()
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process')
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto')
const {once}=require('node:events')
const {head,digest}=require('./prepare.cjs')
const src=path.join(__dirname,'Food_Credit'),app=path.join(src,'FloCafe')
const mode=process.argv[2]||'--check'
assert(['--check','--open','--browser'].includes(mode))
assert.deepEqual(require('./built.json'),{head,digest})
assert.equal(require('./Food_Credit/FloCafe/package.json').version,'3.19.5')
assert(!fs.existsSync(path.join(app,'.env')))
require('./Food_Credit/entorno.cjs')
const {DEMO_OWNER_EMAIL:email,DEMO_PASSWORD:password}=require('./Food_Credit/FloCafe/dist/shared/demo')
const id='c17-'+randomUUID(),profile=path.join(src,'perfil',id),demo=path.join(profile,'demo-environment')
const base='http://127.0.0.1:4611'
const assertLocal=dir=>assert.equal(fs.realpathSync.native(dir).toLowerCase(),dir.toLowerCase())
function write(file,value){fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'})}
async function checkPorts(){
 for(const port of [4611,4612,4613]){
   const server=require('node:net').createServer()
   server.listen(port,'127.0.0.1')
   await once(server,'listening')
   await new Promise(resolve=>server.close(resolve))
 }
}
let token,child,motor,finished
const admin={authenticated:true,restaurantId:'LAB',terminalId:'CAJA-LAB-1',operatorId:'DEMO-ADMIN',permissions:['credit.manage','credit.recover','credit.reconcile']}
async function api(route,body,expected=[200,201],key=randomUUID(),auth=token){
 const res=await fetch(base+'/api/'+route,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15000),
   headers:{'Content-Type':'application/json','Idempotency-Key':key,...(auth?{Authorization:'Bearer '+auth}:{})},body:JSON.stringify(body)})
 const text=await res.text()
 assert(expected.includes(res.status),route+' returned '+res.status)
 return res.ok?JSON.parse(text):res.status
}
async function launch(){
 await checkPorts()
 for(const dir of [path.dirname(profile),path.join(__dirname,'Database'),path.join(__dirname,'Database','Pruebas')]){
   if(!fs.existsSync(dir))fs.mkdirSync(dir)
   assertLocal(dir)
 }
 fs.mkdirSync(profile)
 fs.mkdirSync(demo)
 assertLocal(demo)
 write(path.join(profile,'flo-mode.json'),{version:1,mode:'demo',pending:null,events:[]})
 write(path.join(demo,'demo-seed.json'),{version:1,kind:'sample',history:false,settings:{country:'MX',language:'en',business_name:'Food_Credit DEMO',business_type:'restaurant',service_model:'qsr',currency:'MXN',currency_symbol:'$',timezone:'America/Mexico_City'},staff:[],tables:{}})
 motor=require('./Food_Credit/Motor/motor.cjs').open({test:id})
 const env={}
 for(const k of ['SystemRoot','WINDIR','ComSpec','Path','PATH','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','PLAYWRIGHT_BROWSERS_PATH'])if(process.env[k])env[k]=process.env[k]
 Object.assign(env,{FOOD_CREDIT_C1:'isolated',FOOD_CREDIT_MODE:'C16',FOOD_CREDIT_TEST_DB:id,FLO_E2E_USER_DATA_DIR:profile,FLO_DEV_USER_DATA:demo,FLO_E2E_DB_PATH:path.join(demo,'flo.db'),FLO_E2E_SKIP_OPTIONAL_NETWORK:'1',FLO_E2E_HIDDEN_WINDOW:'1',PORT:'4611',KDS_PORT:'4612',SERVER_APP_PORT:'4613',HOME:profile,USERPROFILE:profile,APPDATA:profile,LOCALAPPDATA:profile,TEMP:profile,TMP:profile})
 child=cp.spawn(process.execPath,['../ReportesC18/host.cjs'],{cwd:app,env,windowsHide:true,stdio:['pipe','pipe','pipe','ipc']})
 child.stdin.on('error',()=>{})
 child.stdout.resume()
 child.stderr.resume()
 finished=once(child,'exit')
 const timer=AbortSignal.timeout(60000)
 const [message]=await Promise.race([once(child,'message',{signal:timer}),finished.then(([code])=>{throw Error('Demo server stopped before startup ('+code+')')})])
 assert.equal(message.ready,true)
 for(const port of [4611,4612,4613]){
   const response=await fetch('http://127.0.0.1:'+port+'/api/health',{redirect:'error',signal:AbortSignal.timeout(8000)})
   assert.equal(response.status,200)
   if(port===4611){
     const health=await response.json()
     assert(health.demo&&health.offline&&health.db==='ok'&&health.status==='ok')
   }else await response.body.cancel()
 }
 token=(await api('auth/login',{email,password})).access_token
 assert(token)
}
async function stop(){
 if(child&&child.exitCode===null){
   child.stdin.end('SHUTDOWN\n')
   const limit=setTimeout(()=>child.kill(),16000)
   try{const [code]=await finished;assert.equal(code,0)}finally{clearTimeout(limit)}
 }
 if(child)assert.equal(child.exitCode,0)
}
async function sale(){
 const method=(await api('payment-methods')).payment_methods.find(m=>m.name==='Fiado')||(await api('payment-methods',{name:'Fiado'})).payment_method
 assert.equal(method.id,1)
 const category=(await api('products')).products.find(p=>p.is_active!==0&&Number(p.price)>0).category_id
 const item=(await api('products',{name:'LAB 165',price:165,category_id:category,requires_kitchen:false})).product
 async function customer(name,state){
   const c=String((await api('customers',{name})).customer.id)
   motor.account(admin,c,state,10000)
   const order=(await api('orders',{type:'dine_in',guest_count:1,customer_id:c,items:[{product_id:item.id,quantity:1}]})).order
   const bill=(await api('bills/generate',{order_id:order.id})).bill
   assert.equal(Number(bill.total),165)
   return {c,bill}
 }
 const suspended=await customer('LAB Suspended','SUSPENDED')
 const active=await customer('LAB Active','ACTIVE')
 const fiado=amount=>({method:'custom',payment_method_id:1,amount})
 const pay=({bill},payments,status)=>api('bills/'+bill.id+'/payments',{payments},status)
 const pathFor=c=>'credit/reports/accounts/'+c+'/statement'
 for(const [who,amount] of [[suspended,100],[active,165]]){
   await pay(who,amount===165?[fiado(165)]:[fiado(100),{method:'cash',amount:65}],[422])
   assert.equal(Number((await api('bills/'+who.bill.id)).bill.balance),165)
   assert.equal(motor.inspect(admin,who.c).debt,0)
 }
 const {c}=active
 await pay(active,[fiado(100),{method:'cash',amount:65}])
 assert.equal(motor.inspect(admin,c).debt,10000)
 const key=randomUUID()
 const collect=()=>api('bills/credit-lab/collections',{customer_id:c,amount_cents:4000,method:'Efectivo',drawer_receipt:true},[201],key)
 const first=await collect()
 assert.deepEqual(await collect(),first)
 const receipt=first.drawerReceipt
 assert.deepEqual([receipt.state,receipt.debtBefore,receipt.debtAfter],['COMPLETE',10000,6000])
 const x=(await api('reports/x-report')).xReport
 assert.equal(x.expectedCashCents,10500)
 await api(pathFor(c),undefined,[401,403],randomUUID(),null)
 const report=await api(pathFor(c))
 const row=report.rows[0],s=row.statement
 assert.equal(report.count,1)
 assert.deepEqual([row.name,row.limit,row.debt,row.available,row.held,s.opening,s.closing],['LAB Active',10000,6000,4000,0,0,6000])
 assert.deepEqual(s.movements.map(m=>[m.type,m.amount,m.balance]),[['charge',10000,10000],['payment',-4000,6000]])
 assert.equal(s.movements[1].reference,receipt.reference)
 const other=(await api(pathFor(suspended.c))).rows[0]
 assert.deepEqual([other.state,other.debt,other.statement.movements.length],['SUSPENDED',0,0])
 const summary=await api('credit/reports/summary')
 assert.equal(summary.totals.debt,6000)
 const rec=await api('bills/credit-lab/reconciliation')
 assert.deepEqual([rec.holds.length,rec.differences.length],[0,0])
 assert.deepEqual([rec.totals.ventas,rec.totals.fiado,rec.totals.efectivoVentas,rec.totals.cobranzaEfectivo],[16500,10000,6500,4000])
 console.log('PASS suspended, limit, mixed payment, retry, statement, access, reconciliation')
 return {c,suspended:suspended.c,ref:receipt.reference,charge:s.movements[0].reference,date:x.businessDate}
}
async function closeShift(shift,date){
 const end=await api('cash-sessions/'+shift+'/close',{counted_cash_cents:10500})
 const day=(await api('cash-closures',{business_date:date,opening_float_cents:0,counted_cash_cents:10500})).zReport
 for(const cut of [end,day])assert.deepEqual([cut.expected_cash_cents,cut.variance_cents],[10500,0])
}
async function main(){
 let facts
 try{
   await launch()
   const opened=await api('cash-sessions/open',{opening_float_cents:0})
   const shift=opened.session?.id??opened.cash_session?.id??opened.id
   assert(shift)
   facts=await sale()
   await closeShift(shift,facts.date)
   if(mode==='--browser')await require('./browser.cjs')({base,email,password})
   if(mode==='--open'){
     console.log('Review the completed demo in your browser at '+base+'/auth/login/')
     console.log('Local sample sign-in only:',email,password)
     console.log('Customers > Accounts receivable > LAB Active. Press Enter here to close.')
     await new Promise(resolve=>{const input=require('node:readline').createInterface({input:process.stdin,output:process.stdout}); input.once('close',()=>{process.stdin.pause();process.stdin.unref?.();resolve()});input.once('line',()=>input.close())})
   }
 }finally{
   try{await stop()}finally{motor?.close()}
 }
 await checkPorts()
 const result=require('./verify.cjs')(id,facts)
 write(path.join(profile,'result.json'),{mode,...result})
 console.log('PASS',mode,id,JSON.stringify(result))
}
main().catch(e=>{console.error(e);process.exitCode=1})
