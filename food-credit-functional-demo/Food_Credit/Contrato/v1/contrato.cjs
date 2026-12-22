'use strict'
const {createHmac,randomUUID,timingSafeEqual}=require('node:crypto')
const {isDeepStrictEqual}=require('node:util')
const Ajv=require(require.resolve('ajv',{paths:[__dirname,require('node:path').resolve(__dirname,'../../FloCafe')]}))
const ajv=new Ajv({ownProperties:true,strict:true,allowUnionTypes:true})
const request=ajv.compile(require('./solicitud.json'))
const response=ajv.compile(require('./respuesta.json'))
const permissions=Object.freeze({
 'customer.selected':'credit.read','payment.methodSelected':'credit.read',
 'payment.beforeConfirm':'credit.reserve','payment.completed':'credit.confirm',
 'payment.aborted':'credit.release','payment.status':'credit.read',
 'refund.completed':'credit.refund','order.cancelled':'credit.cancel'
})
function ensure(ok,code){if(!ok)throw Object.assign(new Error(code),{code})}
function validMessage(m){
 ensure(request(m),'INVALID_REQUEST')
 if(m.reversalCents!==undefined)ensure(m.reversalCents<=m.amountCents,'INVALID_REVERSAL')
 return m
}
function validateReply(m,r){
 ensure(response(r),'INVALID_RESPONSE')
 const {result,...echo}=r
 ensure(isDeepStrictEqual(m,echo),'MISMATCH')
 if(result.decision==='RESERVED')ensure(result.expiresAtMs>Date.now(),'EXPIRED')
 if(result.dueDate!=null){
  const d=new Date(result.dueDate+'T00:00:00Z')
  ensure(Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===result.dueDate,'INVALID_DATE')
 }
 return Object.freeze({...result})
}
// Only the server creates this context. Never accept session or config in the POS body.
function prepare(config,session,input){
 ensure(session?.authenticated===true&&session.restaurantId===config.restaurantId&&
 session.terminalId===config.terminalId&&Array.isArray(session.permissions),'UNAUTHENTICATED')
 ensure(input&&Object.hasOwn(permissions,input.op)&&session.permissions.includes(permissions[input.op]),'FORBIDDEN')
 const trusted={version:'1.0',restaurantId:config.restaurantId,terminalId:config.terminalId,operatorId:session.operatorId,currency:'MXN'}
 ensure(!Object.keys(trusted).some(k=>Object.hasOwn(input,k)),'SPOOFED_CONTEXT')
 const m=validMessage({...trusted,...input})
 if(m.op!=='customer.selected')ensure(m.methodId===config.methodId,'METHOD_MISMATCH')
 return Object.freeze(m)
}
// Project only resolved credit lines. POS amounts must already be integer minor units.
function creditLines(methodId,lines){
 ensure(Number.isSafeInteger(methodId)&&methodId>0&&Array.isArray(lines),'INVALID_CONFIG')
 const seen=new Set()
 return lines.filter(l=>l.methodId===methodId).map(l=>{
  ensure(typeof l.lineId==='string'&&l.lineId.length&&!seen.has(l.lineId)&&Number.isSafeInteger(l.amountCents)&&l.amountCents>0,'INVALID_LINE')
  seen.add(l.lineId)
  return {methodId,lineId:l.lineId,amountCents:l.amountCents}
 })
}
function canonical(m){
 if(Array.isArray(m))return '['+m.map(canonical).join(',')+']'
 if(m&&typeof m==='object')return '{'+Object.keys(m).sort().map(k=>JSON.stringify(k)+':'+canonical(m[k])).join(',')+'}'
 return JSON.stringify(m)
}
function sign(secret,direction,nonce,message){
 ensure(Buffer.isBuffer(secret)&&secret.length>=32,'INVALID_SECRET')
 return createHmac('sha256',secret).update(canonical([direction,nonce,message])).digest('hex')
}
function verify(secret,direction,nonce,packet){
 ensure(packet&&typeof packet.mac==='string'&&/^[a-f0-9]{64}$/.test(packet.mac)&&packet.nonce===nonce,'BAD_SIGNATURE')
 const expected=sign(secret,direction,nonce,packet.body)
 ensure(timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(packet.mac,'hex')),'BAD_SIGNATURE')
}
function receiver(secret,handler){
 return async(packet,signal)=>{
  ensure(typeof packet?.nonce==='string'&&packet.nonce.length===36,'BAD_SIGNATURE')
  const {nonce,body}=packet
  verify(secret,'request',nonce,packet)
  const m=Object.freeze({...validMessage(body)})
  const result=await handler(m,signal)
  const reply={...m,result}
  validateReply(m,reply)
  return {nonce,body:reply,mac:sign(secret,'reply',nonce,reply)}
 }
}
function adapter(config,secret,send,timeoutMs=2000){
 ensure(Number.isInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=2000,'INVALID_TIMEOUT')
 ensure(Number.isSafeInteger(config?.methodId)&&config.methodId>0&&typeof send==='function','INVALID_CONFIG')
 ensure(Buffer.isBuffer(secret)&&secret.length>=32,'INVALID_SECRET')
 const binding=Object.freeze({...config})
 return async(session,input)=>{
  const m=prepare(binding,session,input)
  const nonce=randomUUID(),packet={nonce,body:m,mac:sign(secret,'request',nonce,m)}
  const ac=new AbortController()
  const start=performance.now()
  let timer
  try{
   const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{reject(Object.assign(new Error('TIMEOUT'),{code:'TIMEOUT'}));ac.abort()},timeoutMs)})
   const reply=await Promise.race([timeout,Promise.resolve().then(()=>send(packet,ac.signal))])
   ensure(performance.now()-start<timeoutMs,'TIMEOUT')
   verify(secret,'reply',nonce,reply)
   return validateReply(m,reply.body)
  }catch(e){
   const reason=['TIMEOUT','BAD_SIGNATURE','INVALID_RESPONSE','MISMATCH','INVALID_DATE','EXPIRED','CONFLICT'].includes(e?.code)?e.code:'UNAVAILABLE'
   return Object.freeze({decision:'REVIEW',reason,recoverWith:'payment.status'})
  }finally{clearTimeout(timer)}
 }
}
module.exports={adapter,receiver,prepare,creditLines,permissions,canonical,validMessage,validateReply}
