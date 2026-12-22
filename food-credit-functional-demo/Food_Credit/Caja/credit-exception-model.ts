export type Resolution='NO_CASH'|'REVIEW_ONLY';
export type ExceptionState='REQUEST'|'APPROVE'|'COMPENSATE'|'RECONCILE';
export type ExceptionCase={caseId:string;reference:string;customer:string|null;cents:number|null;action:Resolution;state:ExceptionState;requester:string;approver:string|null;reason:string;evidence:string;proof:Record<string,unknown>;events:{seq:number;at:number;actor:string;operation:string;detail:string}[]};
export async function exceptionId(reference:string){
 if(!/^[a-f0-9]{64}$/.test(reference))throw Error('Referencia inválida');
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['exception',reference])));
 return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
export function caseActions(c:ExceptionCase,actor:string,supervise:boolean){
 const other=supervise&&!!actor&&actor!==c.requester;
 return {approve:other&&c.state==='REQUEST'&&!c.approver,apply:other&&c.approver===actor&&c.action==='NO_CASH'&&['APPROVE','COMPENSATE'].includes(c.state)};
}
export function validRequest(reason:string,evidence:string,action:Resolution,confirmed:boolean){
 return reason.trim().length>=8&&reason.trim().length<=500&&evidence.trim().length>=8&&evidence.trim().length<=1000&&(action==='REVIEW_ONLY'||confirmed);
}
export function matchesCase(c:ExceptionCase,id:string,ref:string,customer:string){
 return c?.caseId===id&&c.reference===ref&&(!c.customer||c.customer===customer)&&['REQUEST','APPROVE','COMPENSATE','RECONCILE'].includes(c.state)&&['NO_CASH','REVIEW_ONLY'].includes(c.action)&&Array.isArray(c.events)&&!!c.requester;
}

