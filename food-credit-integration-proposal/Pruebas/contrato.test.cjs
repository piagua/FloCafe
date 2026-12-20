'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto')
const {adapter,receiver,prepare,creditLines,permissions,validMessage,validateReply}=require('../Contrato/v1/contrato.cjs')
const ex=require('../Contrato/v1/ejemplos.json')
const fixture=require('./doble.cjs')
const config={restaurantId:'LAB',terminalId:'A',methodId:1}
const session={restaurantId:'LAB',terminalId:'A',operatorId:'OP',authenticated:true,permissions:Object.values(permissions)}
const {version,restaurantId,terminalId,operatorId,currency,...input}=ex.solicitud
const reserve={...input}
const status={...input,op:'payment.status',key:'S'}
const complete={...input,op:'payment.completed',reservationId:'R1',key:'K3',paymentId:'P1',eventId:'E1',folio:'F1'}
const abort={...input,op:'payment.aborted',reservationId:'R1',key:'K4',proof:'NOT_SAVED'}
const refund={...complete,op:'refund.completed',key:'K5',eventId:'E2',reversalId:'V1',reversalCents:6500}
const cancel={...refund,op:'order.cancelled',key:'K6',eventId:'E3',reversalId:'V2',reversalCents:10000}
function lab(){
 const secret=randomBytes(32),{handle,stats}=fixture(),send=receiver(secret,handle),call=adapter(config,secret,send)
 return {secret,send,stats,run:m=>call(session,m)}
}
test('version y ejemplos',()=>{
 assert.deepEqual(prepare(config,session,input),ex.solicitud)
 for(const r of [ex.aprobacion,ex.rechazo]){const {result,...m}=r;assert.deepEqual(validateReply(validMessage(m),r),result)}
})
for(const [name,patch] of Object.entries({
 fraccion:{amountCents:1.5},cero:{amountCents:0},negativo:{amountCents:-1},desborde:{amountCents:Number.MAX_SAFE_INTEGER+1},
 texto:{amountCents:'16500'},sinCliente:{customerId:null},sinClave:{key:''},sinPedido:{orderId:''},
 sinLinea:{lineId:''},sinCuenta:{billId:''},sinIntento:{attemptId:''},otroMetodo:{methodId:2},nombre:{method:'Fiado'},
 suplantacion:{operatorId:'admin'},divisa:{currency:'USD'},pin:{pin:'test'},telefono:{phone:'x'},operacion:{op:'admin.override'}
}))test('rechazar '+name,()=>assert.throws(()=>prepare(config,session,{...input,...patch})))
test('version desconocida',()=>assert.throws(()=>validMessage({...ex.solicitud,version:'2.0'})))
for(const [name,patch] of Object.entries({anonimo:{authenticated:false},comercio:{restaurantId:'EXT'},caja:{terminalId:'EXT'},permiso:{permissions:['credit.read']}}))
 test('acceso '+name,()=>assert.throws(()=>prepare(config,{...session,...patch},input)))
test('solo la linea fiada por ID',()=>{
 const x={methodId:1,lineId:'F',amountCents:6500}
 assert.deepEqual(creditLines(1,[{methodId:2,lineId:'E',amountCents:10000},x]),[x])
 assert.throws(()=>creditLines(1,[x,x]))
})
test('consulta informativa sin reserva',async()=>{
 const {run,stats}=lab()
 for(const m of [{op:'customer.selected',customerId:'C1',key:'lookup'},{...input,op:'payment.methodSelected'}])assert.equal((await run(m)).decision,'INFO')
 assert.equal(stats.reserves,0)
})
test('reserva, reintento y conflicto',async()=>{
 const {run,stats}=lab()
 const [a,b]=await Promise.all([run(reserve),run(reserve)])
 assert.equal(a.decision,'RESERVED');assert.deepEqual(a,b);assert.equal(stats.reserves,1)
 assert.equal((await run({...reserve,amountCents:200})).reason,'CONFLICT')
 assert.equal((await run(status)).state,'RESERVED')
})
test('rechazo por limite ficticio',async()=>assert.deepEqual(await lab().run({...input,amountCents:99900}),ex.rechazo.result))
test('evento y conciliacion convergen en un cargo',async()=>{
 const {run,stats}=lab();await run(reserve)
 const a=await run(complete);assert.equal(a.decision,'CONFIRMED')
 assert.deepEqual(await run(complete),a)
 assert.deepEqual(await run({...complete,key:'sync',eventId:'sync1'}),a)
 assert.equal(stats.charges,1);assert.equal((await run(abort)).decision,'REVIEW')
 assert.equal((await run(status)).state,'CONFIRMED')
 assert.equal((await run(reserve)).decision,'REVIEW')
})
test('reserva ajena y cliente cambiado',async()=>{
 const {run}=lab();await run(reserve)
 for(const patch of [{reservationId:'R2'},{customerId:'C2'},{billId:'B2'},{lineId:'L2'}])assert.equal((await run({...complete,...patch})).decision,'REVIEW')
})
test('liberar exige prueba de venta no guardada',async()=>{
 const {run}=lab();await run(reserve)
 await assert.rejects(run({...abort,proof:'UNKNOWN'}))
 assert.equal((await run(abort)).decision,'RELEASED')
 assert.equal((await run(complete)).decision,'REVIEW')
})
test('devolucion parcial, duplicado, exceso y cancelacion del remanente',async()=>{
 const {run,stats}=lab();await run(reserve);await run(complete)
 const first=await run(refund);assert.equal(first.decision,'REVERSED')
 assert.deepEqual(await run({...refund,key:'sync',eventId:'sync2'}),first)
 await assert.rejects(run({...cancel,reversalCents:19000}))
 assert.equal((await run({...cancel,reversalCents:11000})).decision,'REVIEW')
 assert.equal((await run(cancel)).decision,'REVERSED')
 assert.equal(stats.reversals,2);assert.equal((await run(status)).state,'REVERSED')
})
test('firma de solicitud incorrecta',async()=>{
 const {send,stats}=lab()
 const call=adapter(config,randomBytes(32),send)
 assert.equal((await call(session,reserve)).reason,'BAD_SIGNATURE')
 assert.equal(stats.reserves,0)
})
test('respuesta alterada o repetida',async()=>{
 const {secret,send}=lab()
 let old
 const call=adapter(config,secret,async p=>old??=await send(p))
 assert.equal((await call(session,reserve)).decision,'RESERVED')
 assert.equal((await call(session,reserve)).reason,'BAD_SIGNATURE')
 const corrupt=adapter(config,secret,async p=>{const r=await send(p);r.body.key='changed';return r})
 assert.equal((await corrupt(session,reserve)).decision,'REVIEW')
})
test('no aceptar respuesta para otra cuenta o reserva vencida',()=>{
 assert.throws(()=>validateReply(ex.solicitud,{...ex.aprobacion,billId:'B2'}),/MISMATCH/)
 assert.throws(()=>validateReply(ex.solicitud,{...ex.aprobacion,result:{...ex.aprobacion.result,expiresAtMs:1}}),/EXPIRED/)
 assert.throws(()=>validateReply(ex.solicitud,{...ex.aprobacion,result:{decision:'CONFIRMED',chargeId:'D1'}}))
})
test('servicio caido y respuesta tardia',async()=>{
 const secret=randomBytes(32)
 assert.throws(()=>adapter(config,secret,()=>{},2001))
 const broken=adapter(config,secret,async()=>{throw Error('down')})
 assert.equal((await broken(session,reserve)).reason,'UNAVAILABLE')
 const slow=adapter(config,secret,()=>new Promise(()=>{}),15)
 assert.deepEqual(await slow(session,reserve),{decision:'REVIEW',reason:'TIMEOUT',recoverWith:'payment.status'})
})
test('respuesta perdida al confirmar requiere consulta',async()=>{
 const {secret,send,run,stats}=lab();await run(reserve)
 const lost=adapter(config,secret,async p=>{await send(p);throw Error('lost')})
 assert.equal((await lost(session,complete)).decision,'REVIEW')
 assert.equal((await run(status)).state,'CONFIRMED')
 assert.equal(stats.charges,1)
})

test('configuracion incompleta y secreto debil',()=>{
 assert.throws(()=>adapter({...config,methodId:0},randomBytes(32),()=>{}),/INVALID_CONFIG/)
 assert.throws(()=>adapter(config,Buffer.alloc(0),()=>{}),/INVALID_SECRET/)
})
test('permisos independientes para confirmar y revertir',()=>{
 for(const op of [complete,refund,cancel,abort])assert.throws(()=>prepare(config,{...session,permissions:['credit.reserve']},op),/FORBIDDEN/)
})
test('fecha informativa imposible y campo extra en respuesta',()=>{
 const m=prepare(config,session,{op:'customer.selected',customerId:'C1',key:'query'})
 const result={decision:'INFO',state:'ACTIVE',dueDate:'2027-02-30',availableCents:1}
 assert.throws(()=>validateReply(m,{...m,result}),/INVALID_DATE/)
 assert.throws(()=>validateReply(m,{...m,result,extra:true}),/INVALID_RESPONSE/)
})
test('la clave no cambia de operacion',async()=>{
 const {run}=lab();await run(reserve)
 assert.equal((await run({...complete,key:reserve.key})).reason,'CONFLICT')
})
