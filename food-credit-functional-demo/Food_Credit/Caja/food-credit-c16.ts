import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { getDatabase, localDateInTimezone, tenantBusinessDayStartTime } from './db';
import { closedDayExists, insertCashDrawerMovement, tenantTimezone } from './services/cash-drawer-movements';
import { getOpenSession } from './services/shift-session-gate';
import { hasPermission } from './services/authorization';
import { recordAudit } from './services/audit-log';
import { call, financialAuth, reconciliationEnabled, authorised, failure, review, readLines, storedFacts, recoverStoredSale, input, reference, withBillLock, withFinanceLock, recoverPending, type Db } from './food-credit-c14';

const hash=(...v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const user=(req:Request)=>String((req as Request&{user?:{userId?:string}}).user?.userId||'');
const dayFmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Mexico_City'});
function dayOf(value:string){
  const ms=Date.parse(value.replace(' ','T')+'Z');
  if(!Number.isFinite(ms))throw review();
  return dayFmt.format(new Date(ms));
}
const cents=(amount:unknown)=>{
  const n=Number(amount),i=Math.round(n*100);
  if(!Number.isSafeInteger(i)||i<=0||Math.abs(n*100-i)>1e-5)throw review();
  return i;
};
const creditLine=(l:any)=>Number(l.payment_method_id)===1;
const isFiado=(method:unknown)=>typeof method==='string'&&method.trim().toLowerCase()==='fiado';
const billRow=(db:Db,billId:string|number)=>db.prepare('SELECT * FROM bills WHERE id=?').get(billId) as any;
const refunds=(db:Db,billId:string|number)=>db.prepare('SELECT * FROM refunds WHERE bill_id=? ORDER BY id').all(billId) as any[];
const reject=(message:string)=>failure(message,'credit_c14_review',409);
function tenderCap(lines:any[],method:string){
  if(method==='Fiado')return lines.filter(creditLine).reduce((n,l)=>n+cents(l.amount),0);
  if(method==='cash')return lines.filter(l=>!l.payment_method_id&&l.method==='cash').reduce((n,l)=>n+cents(l.amount),0);
  return 0;
}
function validateRefundRows(bill:any,rows:any[]){
  const lines=readLines(bill),credit=lines.filter(creditLine);
  if(!credit.length){
    if(rows.some(r=>isFiado(r.method)))throw reject('Devolución Fiado sin una venta Fiado.');
    return null;
  }
  if(credit.length!==1)throw reject('Más de una línea Fiado: atribución ambigua.');
  const facts=storedFacts(bill,credit[0]);
  const totals:Record<string,number>={};
  for(const r of rows){
    if(!['Fiado','cash'].includes(r.method)||!Number.isSafeInteger(r.amount_cents)||r.amount_cents<=0||
        (r.order_item_id!=null&&lines.length!==1))throw reject('Devolución sin atribución fiable al medio de pago.');
    totals[r.method]=(totals[r.method]||0)+r.amount_cents;
    if(totals[r.method]>tenderCap(lines,r.method))throw reject('La devolución excede lo cobrado por ese medio.');
  }
  return facts;
}
export function validateCreditRefund(db:Db,billId:string|number,method:unknown,amountCents:number,orderItemId:unknown){
  if(!reconciliationEnabled())return;
  const bill=billRow(db,billId);
  if(!bill)return;
  const credit=readLines(bill).some(creditLine);
  if(!credit&&!isFiado(method))return;
  validateRefundRows(bill,[...refunds(db,billId),{method,amount_cents:amountCents,order_item_id:orderItemId??null}]);
}
export async function settleCreditRefunds(db:Db,operator:string,billId:string){
  if(!reconciliationEnabled())return;
  const bill=billRow(db,billId);
  if(!bill)throw review();
  const rows=refunds(db,billId), facts=validateRefundRows(bill,rows);
  if(!facts)return;
  if(!authorised(operator)||!hasPermission(operator,'refunds.initiate'))throw failure('Operador sin permiso de devolución Fiado.','credit_c14_permission',403);
  const charge=await recoverStoredSale(db,operator,facts);
  if(!charge.reservationId)throw review();
  for(const r of rows.filter(r=>r.method==='Fiado')){
    const ref='refund-'+r.id;
    const answer=await call(operator,input(facts,'refund.completed',{key:hash('refund',r.id,operator),eventId:ref,
      reservationId:charge.reservationId,paymentId:reference(facts),folio:String(bill.bill_number),reversalId:ref,reversalCents:r.amount_cents}));
    if(answer.decision!=='REVERSED')throw review();
  }
}
export async function withCreditRefund<T>(db:Db,operator:string,billId:string,commit:()=>T,mark:()=>void):Promise<T>{
  if(!reconciliationEnabled()){const result=commit();mark();return result;}
  const bill=billRow(db,billId);
  if(!bill||!readLines(bill).some(creditLine)){const result=commit();mark();return result;}
  return withFinanceLock(()=>withBillLock(billId,async()=>{
    await recoverPending(db,operator,billId);
    await settleCreditRefunds(db,operator,billId);
    const result=commit();mark();
    const {faultForTest}=require('./food-credit-c14');
    await faultForTest('after-refund');
    await settleCreditRefunds(db,operator,billId);
    return result;
  }));
}
export async function prepareCreditCancellation(db:Db,operator:string,orderId:string){
  if(!reconciliationEnabled())return;
  for(const row of db.prepare('SELECT id,payment_details FROM bills WHERE order_id=?').all(orderId) as any[]){
    await withBillLock(String(row.id),async()=>{
      await recoverPending(db,operator,String(row.id));
      if(readLines(row).some(creditLine))await settleCreditRefunds(db,operator,String(row.id));
    });
  }
}
export function allowCancelledAfterRefund(db:Db,billId:string|number){
  const bill=billRow(db,billId);
  if(!bill)return false;
  const lines=readLines(bill),rows=refunds(db,billId);
  if(!lines.some(creditLine))return false;
  validateRefundRows(bill,rows);
  const original=lines.reduce((n,l)=>n+cents(l.amount),0);
  const returned=rows.reduce((n,r)=>n+r.amount_cents,0);
  const fiado=rows.filter(r=>r.method==='Fiado').reduce((n,r)=>n+r.amount_cents,0);
  return original===returned&&fiado===tenderCap(lines,'Fiado');
}
type Range={from:string;to:string};
function range(req:Request):Range{
  const today=dayFmt.format(new Date());
  const from=String(req.query.from||today),to=String(req.query.to||from);
  const valid=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
  if(!valid(from)||!valid(to)||from>to||Date.parse(to)-Date.parse(from)>366*86400000)throw failure('Rango de fechas inválido.','credit_c14_denied',400);
  return {from,to};
}
// Receipt metadata is committed with the abono in the motor audit transaction.
const receiptEnabled=()=>reconciliationEnabled()&&/^c17-[0-9a-f-]{36}$/.test(process.env.FOOD_CREDIT_TEST_DB||'');
const receiptReason=(ref:string)=>'FOOD_CREDIT COLLECTION:'+ref;
function receiptProof(db:Db,c:any,meta:any){
  const rows=db.prepare('SELECT * FROM cash_drawer_movements WHERE reason=?').all(receiptReason(c.id)) as any[];
  if(c.method==='Transferencia')return {state:rows.length?'CONFLICT':'COMPLETE',movementId:null};
  if(rows.length===0)return {state:'PENDING_DRAWER',movementId:null};
  const x=rows[0];
  const exact=rows.length===1&&!x.voided_at&&x.movement_type==='pay_in'&&x.amount_cents===c.cents&&x.cash_session_id===meta.sessionId&&x.business_date===meta.businessDate&&x.created_by===meta.actor;
  return {state:exact?'COMPLETE':'CONFLICT',movementId:exact?x.id:null};
}
function receiptRecord(db:Db,c:any,meta:any,events:any[]=[]){
  const raw=receiptProof(db,c,meta),comp=events.find(e=>e.operation==='collection.compensated'&&e.reference===c.id);
  let proof=raw,compensation:any=null;
  if(comp){
    const detail=JSON.parse(comp.detail),done=events.some(e=>e.operation==='exception.reconcile'&&e.reference===detail.caseId);
    compensation={caseId:detail.caseId,cents:detail.cents,actor:comp.actor,at:comp.at};
    proof={state:raw.state==='PENDING_DRAWER'?(done?'COMPENSATED':'COMPENSATION_REVIEW'):'CONFLICT',movementId:null};
  }
  return {reference:c.id,customer:c.customer,day:c.day,method:c.method,amount_cents:c.cents,bankRef:c.bank_ref||null,...meta,...proof,...(compensation?{compensation}:{})};
}
function businessDate(db:Db){return localDateInTimezone(new Date(),tenantTimezone(),tenantBusinessDayStartTime(db));}
function currentSession(db:Db,op:string,date:string){const s=getOpenSession(db,op);if(!s||!s.id||closedDayExists(db,date))throw failure('Se requiere turno abierto y dia no cerrado.','credit_c14_denied',409);return s.id;}
type ClosureOperation='closure-open'|'closure-shift'|'closure-day';
export async function reconcileReport(db:Db,operator:string,{from,to}:Range,operation:'snapshot'|ClosureOperation='snapshot'){
  const snapshot=await call(operator,{},operation);
  if(snapshot.decision!=='SNAPSHOT'||!snapshot.charges||!snapshot.reversals||!snapshot.collections||!snapshot.holds)throw review();
  const charges=snapshot.charges,reversals=snapshot.reversals,collections=snapshot.collections;
  const differences:{bill:string;customer:string;reference:string;reason:string;cashMovementId?:number}[]=[];
  const seen=new Set<string>(),seenReviews=new Set<string>();
  const movements:{bill:string;folio:string;day:string;shift:string;method:string;kind:string;cents:number;reference:string}[]=[];
  const diff=(bill:any,ref:string,reason:string)=>differences.push({bill:String(bill?.id??bill?.bill??''),customer:String(bill?.customer_id??bill?.customer??''),reference:ref,reason});
  const add=(row:typeof movements[number])=>{if(row.day>=from&&row.day<=to)movements.push(row);};
  for(const bill of db.prepare('SELECT id,order_id,bill_number,customer_id,payment_details FROM bills').all() as any[]){
    let lines:any[];
    try{lines=readLines(bill);}catch{diff(bill,'','DETALLE_INVALIDO');continue;}
    const credit=lines.filter(creditLine);
    for(const l of lines){
      let amount:number,date:string;
      try{amount=cents(l.amount);date=dayOf(l.timestamp);}catch{diff(bill,String(l.transaction_id||''),'LINEA_INVALIDA');continue;}
      const method=creditLine(l)?'Fiado':String(l.method||'otro'),ref=String(l.transaction_id||'');
      add({bill:String(bill.id),folio:String(bill.bill_number),day:date,shift:String(l.cash_session_id??0),method,kind:'venta',cents:amount,reference:ref});
      if(!creditLine(l))continue;
      const c=charges.filter(c=>c.payment===ref);
      if(c.length!==1||String(c[0].bill)!==String(bill.id)||c[0].folio!==bill.bill_number||c[0].customer!==String(bill.customer_id)||c[0].cents!==amount||c[0].day!==date)diff(bill,ref,'CARGO_NO_CONCILIADO');
      else seen.add(c[0].id);
    }
    for(const r of refunds(db,bill.id)){
      const ref='refund-'+r.id;
      add({bill:String(bill.id),folio:String(bill.bill_number),day:dayOf(r.created_at),shift:String(r.cash_session_id??0),method:r.method,kind:'devolucion',cents:r.amount_cents,reference:ref});
      if(!isFiado(r.method))continue;
      const c=credit.length===1?charges.find(c=>c.payment===credit[0].transaction_id):null;
      const rv=reversals.filter(x=>x.ref===ref);
      if(!c||rv.length!==1||rv[0].charge!==c.id||rv[0].cents!==r.amount_cents||rv[0].kind!=='refund.completed')diff(bill,ref,'DEVOLUCION_NO_CONCILIADA');
      else seenReviews.add(rv[0].id);
    }
    if(credit.length){try{validateRefundRows(bill,refunds(db,bill.id));}catch{diff(bill,'','ATRIBUCION_AMBIGUA');}}
  }
  for(const c of charges)if(!seen.has(c.id))diff(c,c.payment,'CARGO_SIN_EVIDENCIA_POS');
  for(const r of reversals)if(!seenReviews.has(r.id))diff(charges.find(c=>c.id===r.charge),r.ref,'REVERSO_SIN_EVIDENCIA_POS');
  const scoped=collections.filter(c=>c.day>=from&&c.day<=to);
  const compensationCents=(snapshot.exceptionEvents||[]).filter(e=>e.operation==='collection.compensated'&&dayFmt.format(new Date(e.at))>=from&&dayFmt.format(new Date(e.at))<=to).reduce((n,e)=>n+Number(JSON.parse(e.detail).cents),0);
  const sum=(kind:string,method?:string)=>movements.filter(m=>m.kind===kind&&(!method||m.method===method)).reduce((n,m)=>n+m.cents,0);
  const turns:Record<string,{ventas:number;efectivo:number;fiado:number;devoluciones:number;devolucionesEfectivo:number;devolucionesFiado:number}>={};
  for(const m of movements){
    const t=turns[m.shift]??={ventas:0,efectivo:0,fiado:0,devoluciones:0,devolucionesEfectivo:0,devolucionesFiado:0};
    if(m.kind==='venta'){t.ventas+=m.cents;if(m.method==='cash')t.efectivo+=m.cents;if(m.method==='Fiado')t.fiado+=m.cents;}
    else{t.devoluciones+=m.cents;if(m.method==='cash')t.devolucionesEfectivo+=m.cents;if(m.method==='Fiado')t.devolucionesFiado+=m.cents;}
  }
  const receiptRows=(snapshot.receipts||[]).map(x=>{const c=collections.find(y=>y.id===x.reference);if(!c)throw review();return receiptRecord(db,c,JSON.parse(x.detail),snapshot.exceptionEvents);});
  for(const r of receiptRows)if(!['COMPLETE','COMPENSATED'].includes(r.state))diff({customer:r.customer},r.reference,'COLLECTION_'+r.state);
  // A POS movement bearing the reserved canonical reference must have a motor receipt.
  // Include voided rows: a manual void does not repair a mismatched ledger.
  if(receiptEnabled()){
    const prefix='FOOD_CREDIT COLLECTION:';const receiptRefs=new Set(receiptRows.map(r=>r.reference));
    for(const row of db.prepare('SELECT id,reason FROM cash_drawer_movements WHERE substr(reason,1,?)=?').all(prefix.length,prefix) as any[]){
      const ref=String(row.reason).slice(prefix.length);if(!receiptRefs.has(ref))differences.push({bill:'',customer:collections.find(c=>c.id===ref)?.customer||'',reference:ref,reason:'COLLECTION_ORPHAN_DRAWER',cashMovementId:row.id});
    }
  }
  return {from,to,unit:'centavos MXN',totals:{ventas:sum('venta'),fiado:sum('venta','Fiado'),efectivoVentas:sum('venta','cash'),devoluciones:sum('devolucion'),
    devolucionesFiado:sum('devolucion','Fiado'),devolucionesEfectivo:sum('devolucion','cash'),
    cobranzaEfectivo:scoped.filter(c=>c.method==='Efectivo').reduce((n,c)=>n+c.cents,0),cobranzaTransferencia:scoped.filter(c=>c.method==='Transferencia').reduce((n,c)=>n+c.cents,0),...(compensationCents?{compensacionCobranzaEfectivo:compensationCents,cobranzaEfectivoNeta:scoped.filter(c=>c.method==='Efectivo').reduce((n,c)=>n+c.cents,0)-compensationCents}:{})},
    movements,turns,collections:scoped.map(c=>({reference:c.id,customer:c.customer,day:c.day,method:c.method,cents:c.cents,drawerReceipt:receiptRows.find(r=>r.reference===c.id)||null})),
    differences,holds:snapshot.holds.map(r=>({bill:r.bill,customer:r.customer,state:r.state,cents:r.cents})),
    drawerNote:'Cobranza separada de ventas; recibos vinculados por referencia. Turno 0 representa sin turno.'};
}
// Only the C17 synthetic isolated profile activates these preventive gates.
const reservedDrawerReason=(reason:unknown)=>typeof reason==='string'&&reason.trim().toUpperCase().startsWith('FOOD_CREDIT COLLECTION');
export function guardGenericDrawer(db:Db,operator:string,reason:unknown,movementId?:number){
  if(!receiptEnabled()||!reservedDrawerReason(reason))return;
  recordAudit({db,action:movementId===undefined?'cash_movement.recorded':'cash_movement.voided',entityId:movementId,actor:{type:'staff',id:operator},outcome:'denied',events:null,details:{food_credit:'reserved_collection_reference'}});
  throw Object.assign(reject('Movimiento reservado a Food_Credit; no crear ni anular desde el cajon.'),{diagnosticCode:'food_credit_drawer_protected'});
}
export async function withCreditClosureGuard<T>(db:Db,operator:string,operation:ClosureOperation,commit:()=>T):Promise<T>{
  if(!receiptEnabled())return commit();
  return withFinanceLock(async()=>{
    const today=dayFmt.format(new Date());
    let report;
    try{report=await reconcileReport(db,operator,{from:today,to:today},operation);}
    catch{
      recordAudit({db,action:operation==='closure-open'?'cash_session.opened':operation==='closure-shift'?'cash_session.closed':'cash_day.closed',actor:{type:'staff',id:operator},outcome:'denied',events:null,details:{food_credit:'reconciliation_unavailable'}});
      throw Object.assign(reject('Food_Credit: conciliacion no disponible; operacion de caja bloqueada.'),{diagnosticCode:'food_credit_reconciliation_unavailable'});
    }
    if(report.differences.length||report.holds.length){
      recordAudit({db,action:operation==='closure-open'?'cash_session.opened':operation==='closure-shift'?'cash_session.closed':'cash_day.closed',actor:{type:'staff',id:operator},outcome:'denied',events:null,details:{food_credit:'reconciliation_pending',differences:report.differences.length,holds:report.holds.length}});
      throw Object.assign(reject('Food_Credit: diferencias o reservas pendientes; resolver antes de cerrar o abrir turno.'),{diagnosticCode:'food_credit_reconciliation_pending'});
    }
    // Keep the same finance lock until the synchronous POS transaction commits.
    return commit();
  });
}
function commitReceiptDrawer(db:Db,c:any,saved:any,op:string){
  if(c.method!=='Efectivo')return;
  db.transaction(()=>{
    const proof=receiptProof(db,c,saved);
    if(proof.state==='COMPLETE')return;
    if(proof.state==='CONFLICT'||businessDate(db)!==saved.businessDate||currentSession(db,op,saved.businessDate)!==saved.sessionId)throw reject('Abono confirmado; ingreso pendiente o en conflicto. Conserve referencia '+c.id);
    const movementId=insertCashDrawerMovement(db,{businessDate:saved.businessDate,movementType:'pay_in',amountCents:c.cents,reason:receiptReason(c.id),createdBy:op,cashSessionId:saved.sessionId});
    recordAudit({db,action:'cash_movement.recorded',entityId:movementId,actor:{type:'staff',id:op},amount:c.cents/100,events:null,details:{food_credit:'collection_receipt',reference:c.id,session_id:saved.sessionId,business_date:saved.businessDate,amount_cents:c.cents}});
  }).immediate();
}
export async function creditReceiptRecover(req:Request,res:Response){
  if(!receiptEnabled()){res.status(404).json({error:'Recibo LAB no habilitado'});return;}
  const op=user(req);if(!financialAuth(op,true)||!hasPermission(op,'cash.movements.manage')){res.status(403).json({error:'Sin permiso de cobranza y cajon'});return;}
  try{
    const ref=String(req.params.reference||'');if(!/^[a-f0-9]{64}$/.test(ref))throw failure('Referencia invalida.','credit_c14_denied',422);
    const db=getDatabase();
    await withFinanceLock(async()=>{
      const snapshot=await call(op,{},'snapshot');if(snapshot.decision!=='SNAPSHOT')throw review();
      const c=snapshot.collections?.find(x=>x.id===ref),j=snapshot.receipts?.find(x=>x.reference===ref);
      if(!c||!j){res.status(404).json({error:'Recibo no encontrado; no se genera abono'});return;}
      if(snapshot.exceptionEvents?.some(e=>e.operation==='collection.compensated'&&e.reference===ref))throw reject('Abono compensado; no recuperar efectivo.');
      const saved=JSON.parse(j.detail);if(saved.actor!==op)throw review();
      const today=dayFmt.format(new Date()),report=await reconcileReport(db,op,{from:today,to:today});
      if(report.holds.some(h=>h.customer===c.customer)||report.differences.some(d=>d.customer===c.customer&&!(d.reference===ref&&d.reason==='COLLECTION_PENDING_DRAWER')))throw reject('Incidencia requiere revision; no se registra otro abono.');
      const before=receiptProof(db,c,saved);if(before.state==='CONFLICT')throw review();
      commitReceiptDrawer(db,c,saved,op);
      const receipt=receiptRecord(db,c,saved);if(receipt.state!=='COMPLETE')throw review();
      res.json({reference:ref,drawerReceipt:receipt});
    });
  }catch(e){routeError(res,e);}
}
function routeError(res:Response,e:any){res.status(e?.statusCode||409).json({error:e?.message||'Revisión pendiente'});}
export async function creditReport(req:Request,res:Response){
  if(!reconciliationEnabled()){res.status(404).json({error:'C1.6 no habilitada'});return;}
  const op=user(req);if(!financialAuth(op)){res.status(403).json({error:'Sin permiso financiero'});return;}
  try{res.json(await reconcileReport(getDatabase(),op,range(req)));}catch(e){routeError(res,e);}
}
export async function creditAccount(req:Request,res:Response){
  if(!reconciliationEnabled()){res.status(404).json({error:'C1.6 no habilitada'});return;}
  const op=user(req);if(!financialAuth(op)){res.status(403).json({error:'Sin permiso financiero'});return;}
  try{
    const customer=String(req.params.id),db=getDatabase();
    if(!db.prepare('SELECT id FROM customers WHERE id=?').get(customer)){res.status(404).json({error:'Titular no encontrado'});return;}
    const r=await call(op,{customer},'inspect');if(r.decision!=='ACCOUNT')throw review();
    res.json(r);
  }catch(e){routeError(res,e);}
}
// UI capabilities and receipt history are available only in the C17 isolated profile.
export async function creditReceiptUI(req:Request,res:Response){
  if(!receiptEnabled()){res.status(404).json({error:'Cobranza LAB no habilitada'});return;}
  const op=user(req);if(!financialAuth(op)){res.status(403).json({error:'Sin permiso financiero'});return;}
  const canCollect=financialAuth(op,true)&&hasPermission(op,'cash.movements.manage');
  const capability={profile:process.env.FOOD_CREDIT_TEST_DB!,actor:op,canCollect,canSupervise:canCollect&&hasPermission(op,'authorization.manage')};
  res.set('Cache-Control','no-store');
  const customer=String(req.params.customer||'');
  if(!customer){res.json(capability);return;}
  try{
    const db=getDatabase();
    if(!db.prepare('SELECT id FROM customers WHERE id=?').get(customer)){res.status(404).json({error:'Titular no encontrado'});return;}
    await withFinanceLock(async()=>{
      const date=businessDate(db),today=dayFmt.format(new Date());
      const report=await reconcileReport(db,op,{from:today,to:today});
      const snapshot=await call(op,{},'snapshot'),account=await call(op,{customer},'inspect');
      if(snapshot.decision!=='SNAPSHOT'||account.decision!=='ACCOUNT'||!snapshot.collections)throw review();
      const receipts=snapshot.collections.filter(c=>c.customer===customer).map(c=>{
        const j=snapshot.receipts?.find(x=>x.reference===c.id);
        return j?receiptRecord(db,c,JSON.parse(j.detail),snapshot.exceptionEvents):{reference:c.id,customer:c.customer,day:c.day,method:c.method,amount_cents:c.cents,state:'LEGACY'};
      }).reverse();
      let cashSessionId:number|null=null;if(canCollect)try{cashSessionId=currentSession(db,op,date);}catch{}
      res.json({...capability,account,receipts,cashReady:cashSessionId!==null,cashSessionId,
        differences:report.differences.filter(d=>d.customer===customer||!d.customer),
        holds:report.holds.filter(h=>h.customer===customer),businessDate:date});
    });
  }catch(e){routeError(res,e);}
}
export async function creditCollection(req:Request,res:Response){
  if(!reconciliationEnabled()){res.status(404).json({error:'C1.6 no habilitada'});return;}
  const op=user(req);if(!financialAuth(op,true)){res.status(403).json({error:'Sin permiso de cobranza'});return;}
  try{
    const db=getDatabase(),{customer_id,amount_cents,method,bank_ref,target,drawer_receipt}=req.body||{},customer=String(customer_id||'');
    const key=req.get('Idempotency-Key')||'';
    if(!key||key.length>128||!Number.isSafeInteger(amount_cents)||amount_cents<=0||!['Efectivo','Transferencia'].includes(method)||
      !db.prepare('SELECT id FROM customers WHERE id=?').get(customer))throw failure('Cobranza inválida.','credit_c14_denied',422);
    if(drawer_receipt!==undefined&&drawer_receipt!==true)throw failure('Modo de recibo invalido.','credit_c14_denied',422);
    if(drawer_receipt&&(!receiptEnabled()||!hasPermission(op,'cash.movements.manage')))throw failure('Recibo LAB no autorizado.','credit_c14_permission',403);
    await withFinanceLock(async()=>{
    const reference=hash('collection',key);
    const today=dayFmt.format(new Date()),r=await reconcileReport(db,op,{from:today,to:today});
    if(r.holds.some(h=>h.customer===customer)||r.differences.some(d=>d.customer===customer&&!(drawer_receipt&&d.reference===reference&&d.reason==='COLLECTION_PENDING_DRAWER')))throw reject('Titular con diferencias pendientes de conciliación.');
    const payload={reference,customer,cents:amount_cents,method,bankRef:typeof bank_ref==='string'?bank_ref.trim():'',target:target??null};
    if(drawer_receipt){
      const snapshot=await call(op,{},'snapshot');if(snapshot.decision!=='SNAPSHOT')throw review();
      const prior=snapshot.collections?.find(x=>x.id===reference),journal=snapshot.receipts?.find(x=>x.reference===reference);
      if(snapshot.exceptionEvents?.some(e=>e.operation==='collection.compensated'&&e.reference===reference))throw reject('Referencia compensada; no repetir.');
      if(prior&&!journal)throw failure('Abono previo sin recibo: revision requerida.','credit_c14_denied',409);
      if(!prior&&db.prepare('SELECT 1 FROM cash_drawer_movements WHERE reason=?').get(receiptReason(reference)))throw failure('Referencia de cajon sin abono: revision requerida.','credit_c14_review',409);
      const date=businessDate(db);
      let meta:any;
      try{meta=journal?JSON.parse(journal.detail):{actor:op,businessDate:date,sessionId:method==='Efectivo'?currentSession(db,op,date):null};}
      catch(e:any){if(!prior&&e?.statusCode===409){res.status(409).json({error:e.message,outcome:'not_applied',reference});return;}throw e;}
      if(meta.actor!==op)throw review();
      const result=await call(op,{...payload,receipt:{actor:meta.actor,businessDate:meta.businessDate,sessionId:meta.sessionId}},'collect');
      if(result.decision!=='COLLECTED'){
        if(!prior&&['OVERPAYMENT','CONFLICT','PAYMENT','FORBIDDEN'].includes(result.reason||'')){res.status(409).json({error:'Cobranza rechazada: '+result.reason,outcome:'not_applied',reference});return;}
        throw failure('Cobranza no confirmada: '+(result.reason||'REVIEW')+'. Consultar y conservar referencia '+reference,'credit_c14_review',409);
      }
      const confirmed=await call(op,{},'snapshot');
      const c=confirmed.collections?.find(x=>x.id===reference),j=confirmed.receipts?.find(x=>x.reference===reference);
      if(!c||!j)throw failure('Abono en revision. Conserve referencia '+reference,'credit_c14_review',409);
      const saved=JSON.parse(j.detail);
      await require('./food-credit-c14').faultForTest('after-collection');
      if(method==='Efectivo'){
        try{
        commitReceiptDrawer(db,c,saved,op);
        }catch(e){throw failure('Abono confirmado; ingreso pendiente o en conflicto. No repetir con otra clave. Referencia '+reference,'credit_c14_review',409);}
      }
      await require('./food-credit-c14').faultForTest('after-drawer');
      const receipt=receiptRecord(db,c,saved);
      if(receipt.state!=='COMPLETE')throw review();
      res.status(201).json({reference,amount_cents,method,drawerReceipt:receipt});return;
    }
    const result=await call(op,payload,'collect');
    if(result.decision!=='COLLECTED')throw failure('Cobranza rechazada: '+(result.reason||'REVIEW'),'credit_c14_denied',409);
    res.status(201).json({reference:result.reference,amount_cents,method,drawerReceipt:null});
    });
  }catch(e){routeError(res,e);}
}

// Exceptional review: request and supervisor are distinct; finite supported compensation only.
const exceptionRequestAllowed=(op:string)=>financialAuth(op,true)&&hasPermission(op,'cash.movements.manage');
function exceptionCaseId(ref:string){return hash('exception',ref);}
export async function creditException(req:Request,res:Response){
  if(!receiptEnabled()){res.status(404).json({error:'Excepciones LAB no habilitadas'});return}
  const op=user(req),action=req.method==='GET'?'case':String(req.params.action||'request');
  if(!['request','case','approve','apply'].includes(action)){res.status(404).json({error:'Operacion no encontrada'});return}
  if(!exceptionRequestAllowed(op)||(['approve','apply'].includes(action)&&!hasPermission(op,'authorization.manage'))){res.status(403).json({error:'Sin permiso de excepciones'});return}
  try{
    const db=getDatabase();
    await withFinanceLock(async()=>{
      const caseId=action==='request'?exceptionCaseId(String(req.body?.reference||'')):String(req.params.caseId||'');
      if(!/^[a-f0-9]{64}$/.test(caseId))throw failure('Caso invalido','credit_c14_denied',422);
      async function invoke(a:string,input:any){const reply=await call(op,{caseId,...input},'exception-'+a);if(reply.decision!=='EXCEPTION')throw reject('Excepcion rechazada: '+(reply.reason||'REVIEW'));return reply.exceptionCase}
      const current=await invoke('case',{});
      res.set('Cache-Control','no-store');
      if(action==='case'){if(!current){res.status(404).json({error:'Caso no encontrado'});return}res.json(current);return}
      const ref=action==='request'?String(req.body?.reference||''):current?.reference;
      if(!/^[a-f0-9]{64}$/.test(ref||''))throw failure('Referencia no valida','credit_c14_denied',422);
      if(action!=='request'&&(!current||current.requester===op||!exceptionRequestAllowed(current.requester))){res.status(403).json({error:'Se requiere solicitante distinto y autorizado'});return}
      const today=dayFmt.format(new Date()),snapshot=await call(op,{},'snapshot');
      if(snapshot.decision!=='SNAPSHOT')throw review();
      const report=await reconcileReport(db,op,{from:today,to:today});
      const c=snapshot.collections?.find(x=>x.id===ref),j=snapshot.receipts?.find(x=>x.reference===ref);
      const differences=report.differences.filter(d=>d.reference===ref);
      const choice=action==='request'?String(req.body?.resolution||''):current.action;
      let proof:any;
      if(choice==='NO_CASH'){
        if(!c||!j||c.method!=='Efectivo'||c.target!==null)throw reject('No es un abono efectivo sin destino especifico');
        const saved=JSON.parse(j.detail),raw=receiptProof(db,c,saved);
        if(raw.state!=='PENDING_DRAWER'||report.holds.some(h=>h.customer===c.customer)||report.differences.some(d=>d.customer===c.customer&&d.reference!==ref))throw reject('La evidencia no permite compensacion automatizada');
        const comp=snapshot.exceptionEvents?.find(e=>e.operation==='collection.compensated'&&e.reference===ref);
        proof={state:comp?'COMPENSATED_NO_DRAWER':'PENDING_DRAWER',reference:ref,customer:c.customer,cents:c.cents,actor:saved.actor,businessDate:saved.businessDate,sessionId:saved.sessionId};
      } else if(choice==='REVIEW_ONLY'){
        if(!differences.length)throw reject('Diferencia no encontrada');
        proof={state:'REVIEW_ONLY',reference:ref,differences};
      }else throw failure('Resolucion no valida','credit_c14_denied',422);
      if(action==='request'){
        const reason=String(req.body?.reason||'').trim(),evidence=String(req.body?.evidence||'').trim();
        if(reason.length<8||reason.length>500||evidence.length<8||evidence.length>1000||(choice==='NO_CASH'&&req.body?.confirmedNoCash!==true))throw failure('Motivo, evidencia y declaracion requeridos','credit_c14_denied',422);
        if(current&&current.state!=='REQUEST')throw reject('Caso ya tramitado; consultar referencia');
        const record={reference:ref,action:choice,customer:c?.customer||differences[0]?.customer||null,cents:c?.cents||null,reason,evidence,proof};
        res.status(201).json(await invoke('request',{record}));return;
      }
      if(req.body?.verified!==true)throw failure('Confirmacion del supervisor requerida','credit_c14_denied',422);
      if(action==='approve'){
        if(choice==='NO_CASH'&&proof.state!=='PENDING_DRAWER')throw reject('Ya existe compensacion');
        res.json(await invoke('approve',{proof}));return;
      }
      if(current.action!=='NO_CASH'||current.approver!==op||!['APPROVE','COMPENSATE','RECONCILE'].includes(current.state))throw reject('No existe autorizacion ejecutable');
      if(current.state==='APPROVE'){
        if(proof.state!=='PENDING_DRAWER')throw reject('La evidencia cambio');
        await invoke('apply',{proof});
        await require('./food-credit-c14').faultForTest('after-compensation');
      }
      const after=await call(op,{},'snapshot');if(after.decision!=='SNAPSHOT')throw review();
      const committed=after.exceptionEvents?.find(e=>e.operation==='collection.compensated'&&e.reference===ref&&JSON.parse(e.detail).caseId===caseId);
      if(!committed||receiptProof(db,c,JSON.parse(j.detail)).state!=='PENDING_DRAWER')throw review();
      const result=await invoke('reconcile',{proof:{...proof,state:'COMPENSATED_NO_DRAWER'}});
      const final=await reconcileReport(db,op,{from:today,to:today});if(final.differences.some(d=>d.reference===ref))throw review();
      res.json(result);
    });
  }catch(e){routeError(res,e)}
}
