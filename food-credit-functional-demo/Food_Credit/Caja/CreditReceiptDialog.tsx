'use client';
import { useEffect, useRef, useState } from 'react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import CreditExceptionPanel from './CreditExceptionPanel';
import { amountInCents, attemptReference, type CreditAttempt, type CreditMethod, type Receipt, exactReceipt, receiptLines } from './credit-receipt-model';

type Capability = { profile:string; actor:string; canCollect:boolean; canSupervise:boolean };
type Account = { state:string; debt:number; available:number; held:number; due:string|null };
type View = Capability & { account:Account; receipts:Receipt[]; cashReady:boolean; cashSessionId:number|null; differences:{reason:string;reference:string}[]; holds:unknown[]; businessDate:string };
const root='/bills/credit-lab/receipt-ui';
const collectRoot='/bills/credit-lab/collections';
const cash=(n:number)=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(n/100);
const err=(e:unknown)=>{const v=e as {response?:{data?:{error?:string}}};return v.response?.data?.error||'No se pudo comprobar el resultado. Consulta antes de intentar nuevamente.'};
const safeCapability=(x:Capability)=>/^c17-[0-9a-f-]{36}$/.test(x?.profile||'')&&typeof x?.actor==='string'&&!!x.actor;
const labels:Record<string,string>={COMPLETE:'Conciliado',PENDING_DRAWER:'Ingreso al cajón pendiente',CONFLICT:'Conflicto: requiere revisión',COMPENSATED:'Abono compensado',COMPENSATION_REVIEW:'Compensacion pendiente de conciliar',LEGACY:'Abono histórico sin recibo'};
const accountStates:Record<string,string>={ACTIVE:'Activa',SUSPENDED:'Suspendida',OVERDUE:'Vencida',UNAUTHORIZED:'Sin autorización'};

export function useCreditReceiptCapability(){
 const {currentTenant,user}=useAuthStore();
 const [cap,setCap]=useState<Capability|null>(null);
 const allowed=tenantCan(currentTenant,'reports.financial.view')&&tenantCan(currentTenant,'customers.view');
 useEffect(()=>{let active=true;setCap(null);if(allowed&&user)api.get(root,{timeout:7000}).then(r=>{if(active&&safeCapability(r.data)&&r.data.actor===String(user.id))setCap(r.data)}).catch(()=>{});return()=>{active=false}},[allowed,user?.id,currentTenant?.id]);
 return cap;
}
type Props={capability:Capability;customer:{id:string;name:string};onClose:()=>void};
function printReceipt(r:Receipt,name:string){
 // Only the reconciled receipt is included in this same-origin print document. No HTML interpolation.
 const old=document.getElementById('fc-receipt-print-frame');old?.remove();
 const frame=document.createElement('iframe');frame.id='fc-receipt-print-frame';frame.title='Comprobante Food_Credit';
 Object.assign(frame.style,{position:'fixed',width:'1px',height:'1px',right:'0',bottom:'0',border:'0'});
 document.body.append(frame);
 const d=frame.contentDocument,w=frame.contentWindow;if(!d||!w){frame.remove();throw Error('Impresión no disponible')}
 d.title='Recibo Food_Credit';d.documentElement.lang='es-MX';
 const style=d.createElement('style');style.textContent='@page{margin:12mm}body{font:14px Arial,sans-serif;color:#111;max-width:440px;margin:0 auto}h1{font-size:22px}p{margin:7px 0;overflow-wrap:anywhere}.total{font-weight:bold;font-size:19px}';d.head.append(style);
 const title=d.createElement('h1');title.textContent='Food_Credit · Recibo de abono';d.body.append(title);
 for(const line of receiptLines(r,name)){const p=d.createElement('p');p.textContent=line;if(line.startsWith('Importe:'))p.className='total';d.body.append(p)}
 w.addEventListener('afterprint',()=>frame.remove(),{once:true});w.focus();w.print();
}
export default function CreditReceiptDialog({capability,customer,onClose}:Props){
 const storageKey='food-credit-c17-attempt:'+capability.profile+':'+capability.actor;
 const [view,setView]=useState<View|null>(null),[pending,setPending]=useState<CreditAttempt|null>(null);
 const [amount,setAmount]=useState(''),[method,setMethod]=useState<CreditMethod>('Efectivo'),[bank,setBank]=useState('');
 const [confirmed,setConfirmed]=useState(false),[recoverConfirmed,setRecoverConfirmed]=useState(false);
 const [selected,setSelected]=useState<Receipt|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[fatal,setFatal]=useState('');
 const busyRef=useRef(false),active=useRef(true);
 const currentUser=useAuthStore(s=>s.user?.id);
 function readPending(){
  const raw=localStorage.getItem(storageKey);if(!raw)return null;
  const p=JSON.parse(raw) as CreditAttempt;
  if(!p||!p.key||!p.customer_id||!Number.isSafeInteger(p.amount_cents)||p.amount_cents<=0||!['Efectivo','Transferencia'].includes(p.method)||!/^([a-f0-9]{64})$/.test(p.reference)||p.drawer_receipt!==true)throw Error('Intento local inválido');
  return p;
 }
 function clearPending(p:CreditAttempt){const stored=readPending();if(stored?.key===p.key)localStorage.removeItem(storageKey);if(active.current)setPending(readPending())}
 async function getView(){
  const {data}=await api.get<View>(root+'/'+encodeURIComponent(customer.id),{timeout:9000});
  if(data.profile!==capability.profile||data.actor!==capability.actor)throw Error('Cambió el contexto de la sesión');
  if(active.current){setView(data);setSelected(prev=>prev?data.receipts.find(r=>r.reference===prev.reference)||null:null)}
  return data;
 }
 useEffect(()=>{active.current=true;const sync=()=>{try{setPending(readPending())}catch{setFatal('No se pudo leer el intento guardado. No registres otro abono; solicita revisión.')}};
  sync();getView().catch(e=>{if(active.current)setMessage(err(e))});window.addEventListener('storage',sync);
  return()=>{active.current=false;window.removeEventListener('storage',sync)};
 },[storageKey,customer.id]);
 async function exclusive(run:()=>Promise<void>){
  if(busyRef.current||fatal||String(currentUser)!==capability.actor)return;
  busyRef.current=true;setBusy(true);setMessage('');
  try{
   if(!navigator.locks)throw Error('No se puede asegurar exclusión entre ventanas.');
   await navigator.locks.request(storageKey,{ifAvailable:true},async lock=>{if(!lock)throw Error('Hay otra ventana procesando un abono. Consulta el resultado.');await run()});
  }catch(e){if(active.current)setMessage(e instanceof Error&&!('response'in e)?e.message:err(e))}
  finally{busyRef.current=false;if(active.current)setBusy(false)}
 }
 async function submit(retry:boolean){
  await exclusive(async()=>{
   let p=readPending();
   if(retry){if(!p||p.customer_id!==customer.id)throw Error('No hay intento de este titular.')}
   else{
    if(p)throw Error('Existe un intento pendiente. Consulta su resultado.');
    const cents=amountInCents(amount);if(!view?.canCollect||!confirmed||!cents||cents>view.account.debt||view.holds.length||view.differences.length||(method==='Efectivo'&&!view.cashReady)||(method==='Transferencia'&&!bank.trim()))throw Error('Revisa importe, conciliación, turno y confirmación.');
    const key=crypto.randomUUID();p={key,reference:await attemptReference(key),customer_id:customer.id,amount_cents:cents,method,bank_ref:method==='Transferencia'?bank.trim():'',drawer_receipt:true};
    localStorage.setItem(storageKey,JSON.stringify(p));if(readPending()?.key!==key)throw Error('No se pudo conservar el intento. No se envió el abono.');setPending(p);
   }
   if(await attemptReference(p!.key)!==p!.reference)throw Error('Referencia local no válida. Solicita revisión.');
   const {key,reference,...payload}=p!;
   try{
    const {data}=await api.post(collectRoot,payload,{headers:{'Idempotency-Key':key},timeout:12000});
    if(data.reference!==reference||!exactReceipt(data.drawerReceipt,p!)||data.drawerReceipt.state!=='COMPLETE')throw Error('Resultado no verificable');
    clearPending(p!);setSelected(data.drawerReceipt);setAmount('');setBank('');setConfirmed(false);setMessage('Abono confirmado. Recibo disponible.');
    await getView();
   }catch(e){
    const d=(e as {response?:{data?:{outcome?:string;reference?:string;error?:string}}}).response?.data;
    if(d?.outcome==='not_applied'&&d.reference===reference&&!retry){clearPending(p!);setConfirmed(false);setMessage(d.error||'Abono rechazado; no registrado.');await getView().catch(()=>{});return}
    setMessage('Resultado pendiente de comprobar. Conserva la referencia y consulta o reintenta exclusivamente el mismo intento.');
    await getView().catch(()=>{});
   }
  });
 }
 async function consult(){
  await exclusive(async()=>{
   const p=readPending(),data=await getView();if(!p||p.customer_id!==customer.id){setMessage('Consulta actualizada.');return}
   if(await attemptReference(p.key)!==p.reference)throw Error('Referencia local no válida. Solicita revisión.');
   const r=data.receipts.find(x=>x.reference===p.reference);
   if(r&&exactReceipt(r,p)){setSelected(r);if(r.state==='COMPLETE'||r.state==='COMPENSATED'){clearPending(p);setAmount('');setBank('');setConfirmed(false);setMessage(r.state==='COMPENSATED'?'Abono compensado y conciliado. No lo repitas.':'Abono ya conciliado. No es necesario repetirlo.');return}setMessage('Abono confirmado en cartera; verifica el estado del cajón.');return}
   setMessage('No hay recibo confirmado para esta referencia. Si el resultado fue incierto, reintenta con la misma clave; no crees otro abono.');
  });
 }
 async function recover(r:Receipt){
  await exclusive(async()=>{
   if(!view?.canCollect||!view.cashReady||!recoverConfirmed||r.actor!==capability.actor||r.state!=='PENDING_DRAWER'||(r.businessDate!==view.businessDate||r.sessionId!==view.cashSessionId))throw Error('La recuperación necesita operador y turno original, y confirmación del efectivo recibido.');
   const {data}=await api.post(collectRoot+'/'+encodeURIComponent(r.reference)+'/recover',{}, {timeout:12000});
   if(data.reference!==r.reference||data.drawerReceipt?.state!=='COMPLETE')throw Error('La recuperación no está confirmada.');
   const p=readPending();if(p&&exactReceipt(data.drawerReceipt,p))clearPending(p);
   setSelected(data.drawerReceipt);setRecoverConfirmed(false);setConfirmed(false);setMessage('Ingreso recuperado, sin registrar otro abono.');await getView();
  });
 }
 const cents=amountInCents(amount),locked=!!pending||busy||!!fatal;
 const canSubmit=!!view?.canCollect&&!locked&&!!cents&&cents<=view.account.debt&&!view.holds.length&&!view.differences.length&&confirmed&&(method==='Efectivo'?view.cashReady:!!bank.trim());
 const preview=selected&&selected.state==='COMPLETE';
 return <Dialog open onOpenChange={v=>{if(!v&&!busyRef.current)onClose()}}>
  <DialogContent className="max-h-[90vh] w-full overflow-y-auto sm:max-w-3xl" showCloseButton={!busy} data-testid="food-credit-cobranza">
   <DialogHeader><DialogTitle>Cobranza Food_Credit · laboratorio</DialogTitle><DialogDescription>{customer.name} · Abono a cartera, no es una venta.</DialogDescription></DialogHeader>
   {fatal&&<p role="alert" className="rounded-lg border border-red-400 p-3 text-red-600">{fatal}</p>}
   {message&&<p role="status" data-testid="fc-status" className="rounded-lg border bg-muted p-3 text-sm">{message}</p>}
   {!view?<div className="flex items-center gap-3 text-sm">Consulta de cartera <Button variant="outline" disabled={busy} onClick={()=>void consult()}>Actualizar</Button></div>:<>
   <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
    <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Saldo pendiente</p><p className="text-2xl font-bold tabular-nums" data-testid="fc-debt">{cash(view.account.debt)}</p></div>
    <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Disponible</p><p className="text-xl font-semibold tabular-nums">{cash(view.account.available)}</p></div>
    <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Cuenta</p><p className="font-semibold">{accountStates[view.account.state]||view.account.state}</p><p className="text-xs text-muted-foreground">{view.account.due||'Sin vencimiento'}</p></div>
   </div>
   {(view.holds.length>0||view.differences.length>0)&&<p role="alert" className="rounded-lg border border-amber-500 p-3 text-sm">Hay {view.differences.length} diferencias y {view.holds.length} reservas. No registres otro abono hasta conciliar.</p>}
   {pending&&<div className="space-y-2 rounded-lg border border-amber-500 p-3 text-sm" data-testid="fc-attempt">
    <p className="font-semibold">Intento guardado · {cash(pending.amount_cents)} · {pending.method}</p>
    <p className="break-all font-mono text-xs">{pending.reference}</p>
    {pending.customer_id===customer.id?<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={()=>void consult()}>Consultar intento</Button><Button variant="outline" disabled={busy||!view.canCollect} onClick={()=>void submit(true)}>Reintentar mismo intento</Button></div>:<p>Corresponde a otro titular. Abre ese cliente antes de registrar otro abono.</p>}
   </div>}
   {view.canCollect&&!pending&&<form onSubmit={e=>{e.preventDefault();void submit(false)}} className="space-y-3 rounded-xl border p-4">
    <h3 className="font-semibold">Registrar abono</h3>
    <div className="grid gap-3 sm:grid-cols-2">
     <label className="space-y-1 text-sm">Importe (MXN)<input data-testid="fc-amount" inputMode="decimal" autoComplete="off" value={amount} disabled={locked} onChange={e=>{setAmount(e.target.value);setConfirmed(false)}} className="block w-full rounded-md border bg-background px-3 py-2 tabular-nums" placeholder="0.00"/></label>
     <label className="space-y-1 text-sm">Medio<select data-testid="fc-method" value={method} disabled={locked} onChange={e=>{setMethod(e.target.value as CreditMethod);setConfirmed(false)}} className="block w-full rounded-md border bg-background px-3 py-2"><option>Efectivo</option><option>Transferencia</option></select></label>
    </div>
    {method==='Transferencia'&&<label className="block space-y-1 text-sm">Referencia bancaria<input data-testid="fc-bank" value={bank} maxLength={100} disabled={locked} onChange={e=>{setBank(e.target.value);setConfirmed(false)}} className="block w-full rounded-md border bg-background px-3 py-2"/></label>}
    {method==='Efectivo'&&!view.cashReady&&<p className="text-sm text-amber-600">Se requiere turno abierto del operador. Abre el turno y actualiza la consulta.</p>}
    {!!cents&&cents>view.account.debt&&<p className="text-sm text-red-600">El abono excede el saldo.</p>}
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" data-testid="fc-confirm" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/>{method==='Efectivo'?'Confirmo que recibí y conté este efectivo.':'Confirmo que verifiqué la transferencia y su referencia.'}</label>
    <Button data-testid="fc-submit" type="submit" disabled={!canSubmit}>Registrar abono{cents?' '+cash(cents):''}</Button>
   </form>}
   {!view.canCollect&&<p className="text-sm text-muted-foreground">Consulta de recibos solamente. Sin permiso para registrar o recuperar abonos.</p>}
   <section className="space-y-2"><div className="flex justify-between items-center"><h3 className="font-semibold">Historial de abonos</h3><Button size="sm" variant="outline" disabled={busy} onClick={()=>void consult()}>Actualizar</Button></div>
    {view.receipts.length===0?<p className="text-sm text-muted-foreground">Sin abonos registrados.</p>:<div className="divide-y rounded-lg border">{view.receipts.map(r=><div key={r.reference} className="flex flex-wrap justify-between items-center gap-2 p-3 text-sm" data-testid="fc-receipt-row">
     <div><p className="font-semibold">{cash(r.amount_cents)} · {r.method}</p><p className="text-xs text-muted-foreground">{r.day} · {labels[r.state]}</p></div><Button variant="outline" size="sm" disabled={busy} onClick={()=>{setSelected(r);setRecoverConfirmed(false)}}>Ver recibo</Button>
    </div>)}</div>}
   </section>
   {view.canCollect&&<CreditExceptionPanel actor={capability.actor} customer={customer.id} canSupervise={view.canSupervise===true} receipts={view.receipts} differences={view.differences} onChanged={async()=>{await getView()}} disabled={busy||!!fatal}/>}
   {selected&&<section className="space-y-3 rounded-lg border p-4" data-testid="fc-receipt-preview">
    <div className="flex justify-between gap-2"><h3 className="font-semibold">Comprobante Food_Credit</h3><Button size="sm" variant="ghost" disabled={busy} onClick={()=>setSelected(null)}>Cerrar comprobante</Button></div>
    <p className="font-semibold">{labels[selected.state]}</p>
    {preview?<dl className="space-y-1 text-sm break-words">{receiptLines(selected,customer.name).map((line,i)=><div key={i} className={line.startsWith('Importe:')?'font-bold text-lg':'break-all'}>{line}</div>)}</dl>:<p className="break-all text-sm">Referencia: {selected.reference}. No se emite un recibo conciliado hasta resolver el estado.</p>}
    {preview&&<Button variant="outline" data-testid="fc-print" disabled={busy} onClick={()=>{try{printReceipt(selected,customer.name)}catch{setMessage('No fue posible abrir la impresión. El abono sigue registrado.')}}}>Imprimir / guardar PDF</Button>}
    {selected.state==='PENDING_DRAWER'&&view.canCollect&&selected.actor===capability.actor&&selected.businessDate===view.businessDate&&selected.sessionId===view.cashSessionId&&view.cashReady&&<div className="space-y-2">
     <label className="flex items-start gap-2 text-sm"><input type="checkbox" data-testid="fc-recover-confirm" disabled={busy} checked={recoverConfirmed} onChange={e=>setRecoverConfirmed(e.target.checked)}/>Confirmo que este efectivo ya se recibió y está en el cajón original. No voy a cobrarlo de nuevo.</label>
     <Button disabled={busy||!recoverConfirmed} data-testid="fc-recover" onClick={()=>void recover(selected)}>Recuperar ingreso pendiente</Button>
    </div>}
   </section>}
   </>}
  </DialogContent>
 </Dialog>;
}
