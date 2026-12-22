export type CreditMethod='Efectivo'|'Transferencia';
export type CreditAttempt={key:string;reference:string;customer_id:string;amount_cents:number;method:CreditMethod;bank_ref:string;drawer_receipt:true};
export type Receipt={reference:string;customer:string;day:string;method:CreditMethod;amount_cents:number;bankRef?:string|null;actor?:string;businessDate?:string;sessionId?:number|null;movementId?:number|null;debtBefore?:number;debtAfter?:number;state:'COMPLETE'|'PENDING_DRAWER'|'CONFLICT'|'LEGACY'|'COMPENSATED'|'COMPENSATION_REVIEW'};
export function amountInCents(value:string):number|null{
 const v=value.trim();if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(v))return null;
 const [whole,decimal='']=v.split('.'),n=Number(whole)*100+Number(decimal.padEnd(2,'0'));return Number.isSafeInteger(n)&&n>0&&n<=1000000000?n:null;
}
export async function attemptReference(key:string):Promise<string>{
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['collection',key])));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export function exactReceipt(r:Receipt|null|undefined,p:CreditAttempt):boolean{
 return !!r&&r.reference===p.reference&&r.customer===p.customer_id&&r.amount_cents===p.amount_cents&&r.method===p.method&&(r.bankRef||'')===p.bank_ref;
}
export function receiptLines(r:Receipt,name:string):string[]{
 if(r.state!=='COMPLETE')throw Error('Recibo no conciliado');
 const money=(n:number|undefined)=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format((n??0)/100);
 if(!Number.isSafeInteger(r.debtBefore)||!Number.isSafeInteger(r.debtAfter)||r.debtBefore!-r.amount_cents!==r.debtAfter)throw Error('Recibo inconsistente');
 return ['Comprobante de abono de laboratorio - no fiscal','Titular: '+name+' ('+r.customer+')','Fecha de abono: '+r.day,'Importe: '+money(r.amount_cents),'Medio: '+r.method,...(r.bankRef?['Referencia bancaria: '+r.bankRef]:[]),'Saldo anterior: '+money(r.debtBefore),'Saldo posterior: '+money(r.debtAfter),'Operador: '+r.actor,'Día de caja: '+r.businessDate,'Turno: '+(r.sessionId??'No aplica'),'Movimiento de cajón: '+(r.movementId??'No aplica'),'Referencia: '+r.reference,'Estado: Conciliado'];
}
