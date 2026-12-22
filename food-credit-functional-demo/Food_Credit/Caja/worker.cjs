'use strict'
const {parentPort,workerData}=require('node:worker_threads')
const {randomBytes}=require('node:crypto')
const {open}=require('../Motor/motor.cjs')
// Dedicated acceptance test: the actual worker terminates before opening the ledger.
if(process.env.FOOD_CREDIT_C1==='isolated' && /^c17-[0-9a-f-]{36}$/.test(workerData.test||'') && process.env.FOOD_CREDIT_FAULT==='motor-offline')process.exit(87)
let motor,connection
parentPort.on('message',async ({id,session,input,operation})=>{
 try {
  if(!motor){
   motor=open({methodId:1,...(workerData.test?{test:workerData.test}:{})})
   connection=motor.connect('CAJA-LAB-1',randomBytes(32))
  }
  let result
  switch(operation){
   case 'pending': result={decision:'PENDING',rows:motor.pending(session,input.billId)};break
   case 'recover': result=motor.recover(session,input);break
   case 'closure-open': case 'closure-shift': case 'closure-day':
    if(process.env.FOOD_CREDIT_C1!=='isolated'||!/^c17-[0-9a-f-]{36}$/.test(workerData.test||''))throw Error('FORBIDDEN');
    result={decision:'SNAPSHOT',...motor.snapshot(session)};break
   case 'exception-request': case 'exception-approve': case 'exception-apply': case 'exception-reconcile':
    result={decision:'EXCEPTION',exceptionCase:motor.exception(session,input,operation.slice(10))};break;
   case 'exception-case': result={decision:'EXCEPTION',exceptionCase:motor.exceptionCase(session,input.caseId)};break;
   case 'snapshot': result={decision:'SNAPSHOT',...motor.snapshot(session)};break
   case 'collect': result={decision:'COLLECTED',reference:motor.pay(session,input)};break
   case 'inspect': result={decision:'ACCOUNT',...motor.inspect(session,input.customer)};break
   default: result=await connection.call(session,input)
  }
  parentPort.postMessage({id,result})
 } catch(e) {
  parentPort.postMessage({id,result:{decision:'REVIEW',reason:['OVERPAYMENT','CONFLICT','PAYMENT','FORBIDDEN','SALE_EVIDENCE','FACTS'].includes(e?.message)?e.message:'UNAVAILABLE'}})
 }
})
