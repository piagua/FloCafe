'use strict'
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const env=process.env,id=env.FOOD_CREDIT_TEST_DB
assert.match(id,/^c17-[a-f0-9-]{36}$/)
const profile=path.resolve(__dirname,'../perfil',id)
assert.equal(env.FLO_E2E_USER_DATA_DIR,profile)
assert.equal(env.FLO_E2E_DB_PATH,path.join(profile,'demo-environment','flo.db'))
assert.equal(env.FOOD_CREDIT_C1,'isolated')
assert.equal(JSON.parse(fs.readFileSync(path.join(profile,'flo-mode.json'))).mode,'demo')
const target=require('node:url').pathToFileURL(require.resolve('../FloCafe/dist/main/routes/index.js')).href
// Only the isolated child extends the existing registerRoutes entry point.
exports.mount=app=>{
 const {financialAuth}=require('../FloCafe/dist/main/food-credit-c14')
 const {getDatabase}=require('../FloCafe/dist/main/db')
 const {hasPermission}=require('../FloCafe/dist/main/services/authorization')
 const {router}=require('./api.cjs')
 app.use('/api/credit/reports',router({id,clock:Date.now,printPolicy:()=>getDatabase().prepare('SELECT value FROM settings WHERE key=?').get('bill_language_policy')?.value,financialAuth,exportAuth:actor=>hasPermission(actor,'reports.customer-sales.export'),names:customers=>{
  const stmt=getDatabase().prepare('SELECT name FROM customers WHERE id=?')
  return customers.map(key=>stmt.get(key)?.name||key)
 }}))
 app.get(['/customers/','/auth/login/'],(req,res)=>{
  const file=req.path.startsWith('/customers')?'customers':'auth/login'
  const html=fs.readFileSync(path.resolve(__dirname,'../FloCafe/frontend/out',file,'index.html'),'utf8')
  res.set('Cache-Control','no-store').send(html.replace('</body>','<script defer src="/cartera/flo-languages.js"></script><script defer src="/cartera/messages.js"></script><script defer src="/cartera/regional.js"></script><script defer src="/cartera/i18n.js"></script><script defer src="/cartera/entry.js"></script></body>'))
 })
 for(const asset of ['flo-languages.js','regional.js','messages.js','i18n.js','entry.js','dashboard.js','dashboard.css','cartera.html','cartera.css','cartera.js']){
  app.get(asset==='cartera.html'?'/cartera/':'/cartera/'+asset,(_req,res)=>{
   res.set('Cache-Control','no-store').sendFile(path.join(__dirname,asset))
  })
 }
}
const hooks=require('node:module').registerHooks({load(url,context,next){
 const result=next(url,context)
 if(url!==target)return result
 const extra='\n;{const original=exports.registerRoutes;exports.registerRoutes=function(app){original(app);require('+JSON.stringify(__filename)+').mount(app)}}'
 return {...result,source:Buffer.from(result.source).toString()+extra}
}})
const native=env.C18_NATIVE==='1'
if(native)require('../FloCafe/dist/main/index.js')
else require('../FloCafe/dev-server.js')
hooks.deregister()

const ready=setInterval(()=>{
 const addr=require('../FloCafe/dist/main/server').getHttpServer()?.address()
 if(addr){
  assert.equal(addr.address,'127.0.0.1')
  assert.equal(addr.port,4611)
  clearInterval(ready)
  if(native)fs.writeFileSync(path.join(profile,'ready.flag'),'ready',{flag:'wx'})
  else process.send({ready:true})
 }
},150)
ready.unref()