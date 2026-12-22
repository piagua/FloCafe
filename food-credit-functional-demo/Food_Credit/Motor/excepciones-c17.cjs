'use strict'
// Append-only exceptional ledger for the isolated synthetic C17 pairs.
function exceptions({one,all,tx,audit,check,id,test,restaurantId,summary,digest}){
 const rows=caseId=>all("SELECT seq,at,actor,operation,customer,reference,detail FROM audit_log WHERE reference=? AND operation LIKE 'exception.%' ORDER BY seq",caseId)
 const find=(caseId)=>{const events=rows(caseId),start=events.find(e=>e.operation==='exception.request');if(!start)return null;return {caseId,...JSON.parse(start.detail),requester:start.actor,customer:start.customer,state:events.at(-1).operation.split('.')[1].toUpperCase(),approver:events.find(e=>e.operation==='exception.approve')?.actor||null,events}}
 function authorize(s,action){check(/^c17-[0-9a-f-]{36}$/.test(test||'')&&s?.authenticated===true&&s.restaurantId===restaurantId&&id(s.operatorId)&&s.permissions?.includes(action==='request'?'credit.exception.request':'credit.exception.supervise'),'FORBIDDEN');return s.operatorId}
 function exception(session,input,action){
  const actor=authorize(session,action),{caseId,record,proof}=input
  check(/^[a-f0-9]{64}$/.test(caseId),'FACTS')
  return tx(now=>{
   const prior=find(caseId)
   if(action==='request'){
    check(record&&/^[a-f0-9]{64}$/.test(record.reference)&&['NO_CASH','REVIEW_ONLY'].includes(record.action)&&record.reason?.length>=8&&record.evidence?.length>=8&&record.reason.length<=500&&record.evidence.length<=1000&&caseId===digest(['exception',record.reference]),'FACTS')
    if(prior){check(prior.requester===actor&&digest(record)===digest(JSON.parse(prior.events[0].detail)),'CONFLICT');return prior}
    if(record.action==='NO_CASH'){const p=one('SELECT * FROM credit_payments WHERE id=?',record.reference),j=one("SELECT detail FROM audit_log WHERE operation='collection.receipt' AND reference=?",record.reference);check(p&&j&&p.customer===record.customer&&p.method==='Efectivo'&&p.target===null&&p.cents===record.cents&&record.proof.state==='PENDING_DRAWER'&&!one("SELECT 1 FROM audit_log WHERE operation='collection.compensated' AND reference=?",record.reference),'CONFLICT')}
    audit(now,actor,'exception.request',record.customer||null,caseId,record);return find(caseId)
   }
   check(prior&&prior.requester!==actor,'FORBIDDEN')
   if(action==='approve'){
    if(prior.approver){check(prior.approver===actor,'CONFLICT');return prior}
    check(prior.state==='REQUEST'&&digest(prior.proof)===digest(proof),'CONFLICT')
    audit(now,actor,'exception.approve',prior.customer,caseId,{proof,verified:true});return find(caseId)
   }
   check(prior.approver===actor&&prior.action==='NO_CASH','FORBIDDEN')
   if(action==='apply'){
    if(['COMPENSATE','RECONCILE'].includes(prior.state))return prior
    check(prior.state==='APPROVE'&&digest(prior.proof)===digest(proof)&&proof.state==='PENDING_DRAWER','CONFLICT')
    const p=one('SELECT * FROM credit_payments WHERE id=?',prior.reference)
    check(p&&p.customer===prior.customer&&p.cents===prior.cents&&p.method==='Efectivo'&&p.target===null&&!one("SELECT 1 FROM audit_log WHERE operation='collection.compensated' AND reference=?",p.id),'CONFLICT')
    const before=summary(p.customer,now).debt
    audit(now,actor,'collection.compensated',p.customer,p.id,{caseId,cents:p.cents,reason:prior.reason})
    const after=summary(p.customer,now).debt
    check(after-before===p.cents,'CONFLICT')
    audit(now,actor,'exception.compensate',p.customer,caseId,{reference:p.id,cents:p.cents,debtBefore:before,debtAfter:after});return find(caseId)
   }
   if(action==='reconcile'){
    if(prior.state==='RECONCILE')return prior
    check(prior.state==='COMPENSATE'&&proof.state==='COMPENSATED_NO_DRAWER'&&proof.reference===prior.reference&&proof.cents===prior.cents,'CONFLICT')
    audit(now,actor,'exception.reconcile',prior.customer,caseId,{proof});return find(caseId)
   }
   throw Error('FACTS')
  })
 }
 return {exception,exceptionCase(session,caseId){authorize(session,'request');return find(caseId)}}
}
module.exports={exceptions}
