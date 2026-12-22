import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Request, Response } from 'express';
import { getDatabase } from './db';
import { hasPermission } from './services/authorization';
import { checkLabCredit } from './food-credit-c11';

export type Db = ReturnType<typeof getDatabase>;
type Line = { payment: { payment_method_id?: number; transaction_id?: string }; amountCents: number };
type Batch = { bill: any; prepared: Line[]; existingPayments: any[]; effectiveCustomerId: string | null };
export type Facts = { customerId: string; orderId: string; billId: string; attemptId: string; lineId: string; methodId: number; amountCents: number };
type Hold = { facts: Facts; reservationId: string; expiresAtMs: number; reference: string };
type Reply = { exceptionEvents?:any[]; exceptionCase?:any; rows?:Reservation[]; chargeId?:string; reference?:string; charges?:any[]; holds?:any[]; reversals?:any[]; collections?:any[]; receipts?:any[]; debt?:number; held?:number; favor?:number; available?:number; decision: string; reason?: string; state?: string; availableCents?: number; dueDate?: string; reservationId?: string; expiresAtMs?: number };
const METHOD = 1; // Fixed solely for the isolated LAB catalogue.
const TERMINAL = 'CAJA-LAB-1';
const hash = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const id = (req: Request) => String((req as Request & { user?: { userId?: string } }).user?.userId || '');
export const creditEnabled = () => process.env.FOOD_CREDIT_C1 === 'isolated' && ['C14','C15','C16'].includes(process.env.FOOD_CREDIT_MODE || '');
function audit(operator: string, bill: string, reason: string) {
  // No customer names, tokens, or payment data.
  console.warn('[Food_Credit C1.4]', JSON.stringify({ operator, bill, reason }));
}
export function failure(message: string, code = 'credit_c14_denied', statusCode = 422) {
  return Object.assign(new Error(message), { statusCode, displayCode: code });
}
export function review() { return failure('Fiado requiere revisión; no repetir el cobro sin comprobar el folio.', 'credit_c14_review', 409); }
function catalogue(db: Db) {
  const row = db.prepare('SELECT id, name, is_active FROM payment_methods WHERE id = ?').get(METHOD) as any;
  return row && row.is_active === 1 && String(row.name).trim().toLowerCase() === 'fiado';
}
export function authorised(operator: string) {
  return !!operator && hasPermission(operator, 'payments.take') && hasPermission(operator, 'customers.view');
}
function session(operatorId: string, operation?:string) {
  const closurePermission=operation==='closure-open'?'cash.shifts.open':operation==='closure-shift'?'cash.shifts.close':operation==='closure-day'?'cash.day-close':null;
  if(closurePermission){
    if(!reconciliationEnabled()||!/^c17-[0-9a-f-]{36}$/.test(process.env.FOOD_CREDIT_TEST_DB||'')||!operatorId||!hasPermission(operatorId,closurePermission))throw failure('Cierre no autorizado.','credit_c14_permission',403);
    return {authenticated:true,restaurantId:'LAB',terminalId:TERMINAL,operatorId,permissions:['credit.reconcile']};
  }
  if(operation?.startsWith('exception-')){
    const supervise=['exception-approve','exception-apply','exception-reconcile'].includes(operation);
    if(!reconciliationEnabled()||!/^c17-[0-9a-f-]{36}$/.test(process.env.FOOD_CREDIT_TEST_DB||'')||!financialAuth(operatorId,true)||!hasPermission(operatorId,'cash.movements.manage')||(supervise&&!hasPermission(operatorId,'authorization.manage')))throw failure('Excepcion no autorizada.','credit_c14_permission',403);
    return {authenticated:true,restaurantId:'LAB',terminalId:TERMINAL,operatorId,permissions:[supervise?'credit.exception.supervise':'credit.exception.request']};
  }
  const manager=operation==='snapshot'||operation==='collect'||operation==='inspect';
  if (manager ? !financialAuth(operatorId,operation==='collect') : operation==='pending' ? !operatorId||!hasPermission(operatorId,'payments.take') : !authorised(operatorId)) throw failure('Operador sin permiso de crédito.', 'credit_c14_permission', 403);
  return { authenticated: true, restaurantId: 'LAB', terminalId: TERMINAL, operatorId,
    permissions: ['credit.read', 'credit.reserve', 'credit.confirm', 'credit.release', ...(recoveryEnabled()?['credit.recover']:[]), ...(reconciliationEnabled()&&hasPermission(operatorId,'refunds.initiate')?['credit.refund']:[]), ...(manager?['credit.manage','credit.reconcile']:[])] };
}

let worker: Worker | undefined;
export function call(operator: string, input: Record<string, unknown>, operation?:string): Promise<Reply> {
  const context = session(operator, operation);
  return new Promise(resolveReply => {
    try {
      if (!worker) {
        const instance = new Worker(resolve(__dirname, '../../../Caja/worker.cjs'), {
          workerData: { test: process.env.FOOD_CREDIT_TEST_DB || undefined },
        });
        worker = instance;
        instance.unref();
        instance.on('error', () => { if (worker === instance) worker = undefined; });
        instance.on('exit', () => { if (worker === instance) worker = undefined; });
      }
      const instance = worker;
      const requestId = randomUUID();
      const finish = (result: Reply) => { clearTimeout(timer); instance.off('message', receive); resolveReply(result); };
      const receive = (m: { id: string; result: Reply }) => { if (m.id === requestId) finish(m.result); };
      const timer = setTimeout(() => finish({ decision: 'REVIEW', reason: 'TIMEOUT' }), 2000);
      instance.on('message', receive);
      instance.postMessage({ id: requestId, session: context, input, operation });
    } catch { resolveReply({ decision: 'REVIEW', reason: 'UNAVAILABLE' }); }
  });
}

// Preserve the independent C1.1 scenario, and reject a catalogue mismatch.
export function creditPaymentGate(db: Db, ids: (number | undefined)[], currency: string) {
  if (!creditEnabled()) return checkLabCredit(db, ids);
  const fiado = db.prepare("SELECT id FROM payment_methods WHERE lower(trim(name)) = 'fiado'").all() as {id:number}[];
  if (ids.some(x => x === METHOD || fiado.some(row => row.id === x)) &&
      (currency !== "MXN" || !catalogue(db) || ids.some(x => x !== METHOD && fiado.some(row => row.id === x)))) {
    throw failure('Catálogo de Fiado no coincide con la instalación.');
  }
}
function factsFor(batch: Batch, operator: string, key: string | null | undefined): Facts | null {
  const lines = batch.prepared.filter(l => l.payment.payment_method_id === METHOD);
  if (!lines.length) return null;
  if (reconciliationEnabled() && batch.existingPayments.some(l=>Number(l.payment_method_id)===METHOD)) throw failure('Solo una linea Fiado por cuenta; use otro medio para el resto.');
  if (!authorised(operator)) throw failure('Operador sin permiso de crédito.', 'credit_c14_permission', 403);
  if (!key) throw failure('Fiado requiere una clave de intento.');
  if (lines.length !== 1 || lines[0].payment.transaction_id !== undefined) throw failure('Fiado requiere una sola línea sin referencia externa.');
  if (!batch.effectiveCustomerId) throw failure('Selecciona un titular identificado.', 'credit_c14_denied');
  const n = lines[0].amountCents;
  if (!Number.isSafeInteger(n) || n <= 0) throw failure('Importe Fiado inválido.');
  return { customerId: batch.effectiveCustomerId, orderId: String(batch.bill.order_id), billId: String(batch.bill.id),
    attemptId: hash(operator, key, batch.bill.id), lineId: 'L' + batch.existingPayments.length, methodId: METHOD, amountCents: n };
}
export function input(facts: Facts, op: string, extra: Record<string, unknown> = {}) {
  return { ...facts, op, key: op === 'payment.status' ? randomUUID() : hash(op, facts.attemptId, facts.lineId), ...extra };
}
export function reference(f: Facts) { return 'fc14-' + f.attemptId + '-' + f.lineId; }
export function readLines(bill: any): any[] {
  try { const p = typeof bill.payment_details === 'string' ? JSON.parse(bill.payment_details) : bill.payment_details; return Array.isArray(p) ? p : p ? [p] : []; }
  catch { throw review(); }
}
export function storedFacts(bill: any, line: any): Facts {
  const match = /^fc14-([a-f0-9]{64})-(L\d+)$/.exec(String(line.transaction_id ?? ''));
  if (!match || !bill.customer_id || !Number.isSafeInteger(Math.round(Number(line.amount) * 100))) throw review();
  return { customerId: String(bill.customer_id), orderId: String(bill.order_id), billId: String(bill.id),
    attemptId: match[1], lineId: match[2], methodId: METHOD, amountCents: Math.round(Number(line.amount) * 100) };
}
export async function assertCreditReplay(operator: string, result: any) {
  if (!creditEnabled() || !result?.bill) return;
  for (const line of readLines(result.bill).filter(l => l.payment_method_id === METHOD)) {
    const f = storedFacts(result.bill, line);
    if(recoveryEnabled()){await recoverStoredSale(getDatabase(),operator,f);continue;}
    const r = await call(operator, input(f, 'payment.status'));
    if (r.decision !== 'STATUS' || r.state !== 'CONFIRMED') throw review();
  }
}
export function applyCreditHold(batch: Batch, operator: string, key: string | null | undefined, hold?: Hold) {
  if (!creditEnabled()) return;
  const f = factsFor(batch, operator, key);
  if (!f) { if (hold) throw review(); return; }
  if (recoveryEnabled() && batch.bill.status === 'cancelled') throw review();
  if (!hold || JSON.stringify(f) !== JSON.stringify(hold.facts) || Date.now() >= hold.expiresAtMs) throw review();
  const line = batch.prepared.find(l => l.payment.payment_method_id === METHOD)!;
  line.payment.transaction_id = hold.reference;
}
export async function withCreditHold<T>(
  db: Db, billId:string, operator: string, key: string | null | undefined, getBatch: () => Batch,
  commit: (hold?: Hold) => T, markCommitted: () => void,
): Promise<T> {
  if (!creditEnabled()) { const result = commit(); markCommitted(); return result; }
  const action=async()=>{
  const batch = getBatch();
  let f: Facts | null;
  try { f = factsFor(batch, operator, key); } catch (e) { audit(operator, String(batch.bill.id), (e as any).displayCode || "credit_review"); throw e; }
  if(recoveryEnabled()&&(f||readLines(batch.bill).some(l=>Number(l.payment_method_id)===METHOD)))await recoverPending(db,operator,billId);
  await assertCreditReplay(operator, { bill: batch.bill });
  if (!f) { const result = commit(); markCommitted(); return result; }
  let hold: Hold | undefined;
  try {
    const decision = await call(operator, input(f, 'payment.beforeConfirm'));
    if (decision.decision === 'DENIED') {
      const messages: Record<string,string> = { LIMIT:'Cupo insuficiente. Reduce la parte Fiado y elige otro medio.', SUSPENDED:'Cuenta suspendida.', UNAUTHORIZED:'Titular sin autorización.', OVERDUE:'Cuenta vencida.' };
      throw failure(messages[decision.reason || ''] || 'Crédito no autorizado.');
    }
    if (decision.decision !== 'RESERVED' || !decision.reservationId || !decision.expiresAtMs) throw review();
    hold = { facts: f, reservationId: decision.reservationId, expiresAtMs: decision.expiresAtMs, reference: reference(f) };
    await faultForTest('after-reserve');
    let result: T;
    try { result = commit(hold); }
    catch (error) {
      if(recoveryEnabled()){await recoverPending(db,operator,billId);throw error;}
      // A rolled-back POS transaction may release only after direct persisted evidence.
      const current = db.prepare('SELECT * FROM bills WHERE id=?').get(f.billId) as any;
      const ref = db.prepare('SELECT 1 FROM payment_transaction_refs WHERE method=? AND transaction_id=?').get('custom:' + METHOD, hold.reference);
      if (!db.inTransaction && current && !ref && !readLines(current).some(l => l.transaction_id === hold!.reference)) {
        const released = await call(operator, input(f, 'payment.aborted', { reservationId: hold.reservationId, proof:'NOT_SAVED' }));
        if (released.decision !== 'RELEASED') throw review();
      } else throw review();
      throw error;
    }
    markCommitted();
    await faultForTest('after-save');
    if(recoveryEnabled()){await recoverStoredSale(db,operator,f,hold.reservationId);await faultForTest('after-confirm');return result;}
    const persisted = db.prepare('SELECT * FROM bills WHERE id=?').get(f.billId) as any;
    const ref = db.prepare('SELECT bill_id FROM payment_transaction_refs WHERE method=? AND transaction_id=?').get('custom:' + METHOD, hold.reference) as any;
    const matches = persisted && readLines(persisted).filter(l => l.payment_method_id === METHOD && l.transaction_id === hold!.reference);
    if (!persisted || String(ref?.bill_id) !== f.billId || String(persisted.customer_id) !== f.customerId ||
        !matches || matches.length !== 1 || JSON.stringify(storedFacts(persisted,matches[0])) !== JSON.stringify(f) ||
        !persisted.bill_number) throw review();
    const answer = await call(operator, input(f, 'payment.completed', { reservationId:hold.reservationId,
      paymentId: hold.reference, folio:String(persisted.bill_number), eventId:hash('completed',hold.reference) }));
    if (answer.decision !== 'CONFIRMED') throw review();
    return result;
  } catch (e) { audit(operator, f.billId, (e as any).displayCode || 'credit_review'); throw e; }
  };
  return reconciliationEnabled()?withFinanceLock(()=>withBillLock(billId,action)):recoveryEnabled()?withBillLock(billId,action):action();
}
export async function creditInfo(req: Request, res: Response) {
  if (!creditEnabled()) { res.status(404).json({ error:'Modo C1.1' }); return; }
  const db = getDatabase(), operator = id(req);
  if (!authorised(operator)) { res.status(403).json({ error:'Sin permiso de crédito' }); return; }
  if (!catalogue(db)) { res.status(503).json({ error:'Catálogo Fiado no disponible' }); return; }
  const bill = db.prepare('SELECT * FROM bills WHERE id=?').get(req.params.id as string) as any;
  if (!bill) { res.status(404).json({ error:'Cuenta no encontrada' }); return; }
  const order = db.prepare('SELECT customer_id FROM orders WHERE id=?').get(bill.order_id) as any;
  const requested = String(req.query.customer_id || '');
  const customer = String(bill.customer_id || order?.customer_id || requested || '');
  if (!customer || (requested && requested !== customer) || !db.prepare('SELECT id FROM customers WHERE id=?').get(customer)) {
    res.json({ decision:'INFO', state:'UNAUTHORIZED', availableCents:0, dueDate:null }); return;
  }
  const result = await call(operator, { op:'customer.selected', customerId:customer, key:randomUUID() });
  res.json(result);
}
export function guardCreditBill(db: Db, billId: string | number) {
  const bill = db.prepare('SELECT payment_details FROM bills WHERE id=?').get(billId) as any;
  if (bill && readLines(bill).some(l => Number(l.payment_method_id) === METHOD && String(l.transaction_id || '').startsWith('fc14-')))
    throw failure('Operación sobre Fiado pendiente de conciliación C1.6.', 'credit_c14_review', 409);
}
export function guardCreditOrder(db: Db, orderId: string | number) {
  const bills = db.prepare('SELECT id FROM bills WHERE order_id=?').all(orderId) as {id:number}[];
  for (const bill of bills) {
    if(reconciliationEnabled()&&require('./food-credit-c16').allowCancelledAfterRefund(db,bill.id))continue;
    guardCreditBill(db, bill.id);
  }
}

export function financialAuth(operator:string,collection=false){return !!operator&&hasPermission(operator,'reports.financial.view')&&hasPermission(operator,'customers.view')&&(!collection||hasPermission(operator,'payments.take'));}
type Reservation = { id:string; customer:string; order_id:string; bill:string; attempt:string; line:string; method:number; cents:number; state:string };
const activeBills = new Set<string>();
export const recoveryEnabled = () => creditEnabled() && ['C15','C16'].includes(process.env.FOOD_CREDIT_MODE || '');
export const reconciliationEnabled = () => creditEnabled() && process.env.FOOD_CREDIT_MODE === 'C16';
export function faultForTest(stage: string): Promise<never> | undefined {
  // Only the dedicated laboratory harness sets this, never a request header or body.
  if (recoveryEnabled() && /^c1[567]-[0-9a-f-]{36}$/.test(process.env.FOOD_CREDIT_TEST_DB || '') &&
      process.env.FOOD_CREDIT_FAULT === stage) {
    process.exit(86);
    // Electron can return from process.exit before shutting down. Never resume the
    // financial operation in that interval, even if the exit request is delayed.
    return new Promise<never>(() => {});
  }
}
function datesMs(timestamp: unknown) {
  if (typeof timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(timestamp)) throw review();
  const ms=Date.parse(timestamp.replace(' ','T')+'Z');
  if(!Number.isSafeInteger(ms))throw review();
  return ms;
}
function reservationFacts(r: Reservation): Facts {
  return {customerId:r.customer,orderId:r.order_id,billId:r.bill,attemptId:r.attempt,lineId:r.line,methodId:r.method,amountCents:r.cents};
}
export async function recoverStoredSale(db: Db, operator: string, f: Facts, reservationId?: string) {
  const bill = db.prepare('SELECT * FROM bills WHERE id=?').get(f.billId) as any;
  const ref = reference(f);
  const refs = db.prepare('SELECT method,bill_id FROM payment_transaction_refs WHERE transaction_id=?').all(ref) as any[];
  const possible = db.prepare('SELECT id FROM bills WHERE instr(COALESCE(payment_details,\'\'),?)>0').all(ref) as {id:number}[];
  const lines = bill && readLines(bill).filter(l=>l.transaction_id===ref);
  if (db.inTransaction || !bill || String(bill.order_id)!==f.orderId || String(bill.customer_id)!==f.customerId ||
      refs.length!==1 || refs[0].method!=='custom:'+METHOD || String(refs[0].bill_id)!==f.billId ||
      possible.length!==1 || String(possible[0].id)!==f.billId ||
      !lines || lines.length!==1 || Number(lines[0].payment_method_id)!==METHOD ||
      JSON.stringify(storedFacts(bill,lines[0]))!==JSON.stringify(f) || !bill.bill_number) throw review();
  const answer = await call(operator,{facts:f,proof:'SAVED',reservationId,paymentId:ref,folio:String(bill.bill_number),paidAtMs:datesMs(lines[0].timestamp)},'recover');
  if(answer.decision!=='CONFIRMED')throw review();
  return answer;
}
export async function recoverPending(db: Db, operator: string, billId: string) {
  if(!recoveryEnabled())return [];
  const result=await call(operator,{billId},'pending');
  if(result.decision!=='PENDING'||!Array.isArray(result.rows))throw review();
  const outcomes:{reference:string;decision:string}[]=[];
  for(const r of result.rows){
    const f=reservationFacts(r),ref=reference(f);
    const bill=db.prepare('SELECT * FROM bills WHERE id=?').get(billId) as any;
    const refs=db.prepare('SELECT method,bill_id FROM payment_transaction_refs WHERE transaction_id=?').all(ref);
    const possible=db.prepare('SELECT id FROM bills WHERE instr(COALESCE(payment_details,\'\'),?)>0').all(ref);
    if(!bill||db.inTransaction||String(bill.order_id)!==f.orderId)throw review();
    const lines=readLines(bill);
    if(refs.length||possible.length||lines.some(l=>l.transaction_id===ref)){
      const result=await recoverStoredSale(db,operator,f,r.id);
      outcomes.push({reference:ref,decision:result.decision});
    }else{
      const order=db.prepare('SELECT customer_id FROM orders WHERE id=?').get(f.orderId) as any;
      const cid=bill.customer_id||order?.customer_id;
      if(!order||(cid&&String(cid)!==f.customerId))throw review();
      const released=await call(operator,{facts:f,proof:'NOT_SAVED',reservationId:r.id},'recover');
      if(released.decision!=='RELEASED')throw review();
      outcomes.push({reference:ref,decision:released.decision});
    }
  }
  return outcomes;
}
export async function withBillLock<T>(billId:string, action:()=>Promise<T>):Promise<T>{
  if(activeBills.has(billId))throw review();
  activeBills.add(billId);
  try{return await action();}finally{activeBills.delete(billId);}
}
export async function creditRecover(req:Request,res:Response){
  if(!recoveryEnabled()){res.status(404).json({error:'Recuperación no habilitada'});return;}
  const operator=id(req),billId=String(req.params.id);
  if(!authorised(operator)){res.status(403).json({error:'Sin permiso de crédito'});return;}
  const db=getDatabase();
  if(!db.prepare('SELECT 1 FROM bills WHERE id=?').get(billId)){res.status(404).json({error:'Cuenta no encontrada'});return;}
  try{
    const recover=()=>withBillLock(billId,async()=>{const found=await recoverPending(db,operator,billId);if(reconciliationEnabled())await require('./food-credit-c16').settleCreditRefunds(db,operator,billId);return found;});
    const outcomes=await (reconciliationEnabled()?withFinanceLock(recover):recover());
    res.json({outcomes});
  }catch{res.status(409).json({error:'Revisión pendiente; no se libera el cupo sin evidencia.'});}
}

let financeBusy=false;
export async function withFinanceLock<T>(action:()=>Promise<T>):Promise<T>{if(financeBusy)throw review();financeBusy=true;try{return await action();}finally{financeBusy=false;}}
