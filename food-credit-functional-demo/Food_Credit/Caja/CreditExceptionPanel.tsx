'use client';
import { useEffect,useRef,useState } from 'react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { exceptionId,caseActions,validRequest,matchesCase,type ExceptionCase,type Resolution } from './credit-exception-model';
import type { Receipt } from './credit-receipt-model';
type Props={actor:string;customer:string;canSupervise:boolean;receipts:Receipt[];differences:{reference:string;reason:string}[];onChanged:()=>Promise<unknown>;disabled?:boolean};
const root='/bills/credit-lab/exceptions';
const states={REQUEST:'Solicitada',APPROVE:'Aprobada, sin aplicar',COMPENSATE:'Compensada, pendiente de conciliación',RECONCILE:'Compensada y conciliada'};
const operations:Record<string,string>={'exception.request':'Solicitud','exception.approve':'Aprobación','exception.compensate':'Compensación','exception.reconcile':'Conciliación'};
const money=(n:number)=>new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(n/100);
export default function CreditExceptionPanel({actor,customer,canSupervise,receipts,differences,onChanged,disabled}:Props){
 const [reference,setReference]=useState('');
 const [record,setRecord]=useState<ExceptionCase|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [reason,setReason]=useState(''),[evidence,setEvidence]=useState(''),[action,setAction]=useState<Resolution>('REVIEW_ONLY'),[confirmed,setConfirmed]=useState(false),[verified,setVerified]=useState(false);
 const current=useAuthStore(s=>s.user?.id),running=useRef(false),generation=useRef(0);
 const candidates=Array.from(new Set([...receipts.map(r=>r.reference),...differences.map(d=>d.reference)])).filter(v=>/^[a-f0-9]{64}$/.test(v));
 const receipt=receipts.find(r=>r.reference===reference),diff=differences.find(d=>d.reference===reference);
 const noCash=receipt?.state==='PENDING_DRAWER'&&receipt.method==='Efectivo';
 const rights=record?caseActions(record,actor,canSupervise):{approve:false,apply:false};
 const resetConfirmation=()=>{setVerified(false);setConfirmed(false)};
 async function query(ref:string,seq:number){
  const id=await exceptionId(ref);
  try{
   const {data}=await api.get<ExceptionCase>(root+'/'+id,{timeout:10000});
   if(!matchesCase(data,id,ref,customer))throw Error('Expediente no coincide con la referencia.');
   if(generation.current===seq){setRecord(data);setLoaded(true)}return data;
  }catch(e){if((e as {response?:{status?:number}}).response?.status===404){if(generation.current===seq){setRecord(null);setLoaded(true)}return null}throw e}
 }
 async function consult(ref:string){
  if(!ref||running.current||String(current)!==actor)return;
  running.current=true;setBusy(true);setLoaded(false);setRecord(null);setMessage('');resetConfirmation();
  const seq=++generation.current;
  try{await query(ref,seq)}catch{if(generation.current===seq)setMessage('No se pudo comprobar el expediente. Actualiza antes de realizar una acción.')}
  finally{running.current=false;if(generation.current===seq)setBusy(false)}
 }
 useEffect(()=>{return()=>{generation.current++}},[]);
 async function perform(kind:'request'|'approve'|'apply'){
  if(running.current||disabled||!loaded||!reference||String(current)!==actor)return;
  if(kind==='request'&&(record||!diff||!validRequest(reason,evidence,action,confirmed)||(action==='NO_CASH'&&!noCash)))return;
  if(kind==='approve'&&(!rights.approve||!verified)||kind==='apply'&&(!rights.apply||!verified))return;
  running.current=true;setBusy(true);setMessage('');setLoaded(false);const seq=++generation.current;
  try{
   const id=await exceptionId(reference);
   // Refresh immutable case immediately before a mutation. Server revalidates current evidence.
   const prior=await query(reference,seq);
   if(kind==='request'&&prior)throw Error('El expediente ya existe. Consulta su estado.');
   if(kind!=='request'&&(!prior||prior.state!==record?.state||!caseActions(prior,actor,canSupervise)[kind]))throw Error('El expediente cambió. Consulta y confirma de nuevo.');
   const payload=kind==='request'?{reference,resolution:action,reason:reason.trim(),evidence:evidence.trim(),confirmedNoCash:confirmed}:{verified:true};
   const response=await api.post(kind==='request'?root:root+'/'+id+'/'+kind,payload,{timeout:15000});
   if(!matchesCase(response.data,id,reference,customer))throw Error('Respuesta no verificable');
   const final=await query(reference,seq);
   if(!final||final.state!==response.data.state)throw Error('Resultado no comprobado');
   if(generation.current===seq)setMessage(kind==='request'?'Solicitud registrada. Requiere otra cuenta autorizada.':kind==='approve'?'Aprobada. Aún no se ha compensado el abono.':'Resultado comprobado: '+states[final.state]);
  }catch(e){
   if(generation.current===seq){setLoaded(false);setMessage('No se confirmó la operación. Consulta el expediente antes de volver a actuar. '+((e as {response?:{data?:{error?:string}}}).response?.data?.error||''))}
  }finally{
   resetConfirmation();try{await onChanged()}catch{}running.current=false;if(generation.current===seq)setBusy(false);
  }
 }
 return <section className="space-y-3 rounded-xl border p-4" data-testid="fc-exceptions">
  <div><h3 className="font-semibold">Incidencias y doble autorización</h3><p className="text-xs text-muted-foreground">Solicitar revisión no cambia saldos. La aprobación y la compensación son operaciones distintas.</p></div>
  <label className="block space-y-1 text-sm">Referencia de abono o diferencia
   <select data-testid="fc-exception-reference" className="block w-full rounded-md border bg-background p-2" value={reference} disabled={busy||disabled} onChange={e=>{const ref=e.target.value;setReference(ref);setRecord(null);setLoaded(false);setMessage('');setReason('');setEvidence('');setAction('REVIEW_ONLY');resetConfirmation();if(ref)void consult(ref)}}>
    <option value="">Selecciona una referencia</option>{candidates.map(ref=>{const r=receipts.find(x=>x.reference===ref);return <option key={ref} value={ref}>{r?money(r.amount_cents)+' · '+r.method+' · '+r.day:'Diferencia'} · {ref.slice(0,12)}</option>})}
   </select>
  </label>
  {reference&&<><p className="break-all font-mono text-xs">{reference}</p><Button variant="outline" size="sm" disabled={busy||disabled} onClick={()=>void consult(reference)}>Consultar expediente</Button></>}
  {message&&<p role="status" className="rounded-md border bg-muted p-2 text-sm" data-testid="fc-exception-status">{message}</p>}
  {loaded&&!record&&diff&&<div className="space-y-3">
   <p className="text-sm text-amber-700 dark:text-amber-300">Diferencia pendiente: {diff.reason}</p>
   <label className="block text-sm">Resolución solicitada<select data-testid="fc-exception-resolution" className="block w-full rounded-md border bg-background p-2" disabled={busy||disabled} value={action} onChange={e=>{setAction(e.target.value as Resolution);setConfirmed(false)}}><option value="REVIEW_ONLY">Solo revisión (no modifica saldo)</option>{noCash&&<option value="NO_CASH">Compensar efectivo no recibido</option>}</select></label>
   <label className="block text-sm">Motivo<textarea data-testid="fc-exception-reason" className="block w-full rounded-md border bg-background p-2" rows={2} maxLength={500} disabled={busy||disabled} value={reason} onChange={e=>setReason(e.target.value)}/></label>
   <label className="block text-sm">Evidencia de la comprobación<textarea data-testid="fc-exception-evidence" className="block w-full rounded-md border bg-background p-2" rows={3} maxLength={1000} disabled={busy||disabled} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
   {action==='NO_CASH'&&<label className="flex gap-2 text-sm"><input data-testid="fc-exception-confirm" type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/>Confirmo que el efectivo nunca se recibió y que no ingresó al cajón. No se debe registrar un ingreso ficticio.</label>}
   <Button data-testid="fc-exception-request" disabled={busy||disabled||!validRequest(reason,evidence,action,confirmed)} onClick={()=>void perform('request')}>Registrar solicitud</Button>
  </div>}
  {loaded&&!record&&!diff&&reference&&<p className="text-sm text-muted-foreground">No hay expediente ni diferencia activa para esta referencia.</p>}
  {loaded&&record&&<div className="space-y-3" data-testid="fc-exception-case">
   <div className="flex flex-wrap justify-between gap-2"><strong data-testid="fc-exception-state">{states[record.state]}</strong><span>{record.cents!==null?money(record.cents):'Importe por comprobar'}</span></div>
   <dl className="grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">Solicitante</dt><dd className="break-all">{record.requester}</dd></div><div><dt className="text-muted-foreground">Supervisor</dt><dd className="break-all">{record.approver||'Sin aprobación'}</dd></div><div className="sm:col-span-2"><dt className="text-muted-foreground">Motivo</dt><dd className="whitespace-pre-wrap break-words">{record.reason}</dd></div><div className="sm:col-span-2"><dt className="text-muted-foreground">Evidencia</dt><dd className="whitespace-pre-wrap break-words">{record.evidence}</dd></div><div className="sm:col-span-2"><dt className="text-muted-foreground">Identificador del caso</dt><dd className="break-all font-mono text-xs">{record.caseId}</dd></div></dl>
   <details className="text-xs"><summary className="cursor-pointer">Evidencia técnica del caso</summary><pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-2">{JSON.stringify(record.proof,null,2)}</pre></details>
   <ol className="space-y-1 text-xs">{record.events.map(e=><li key={e.seq} className="break-all border-l-2 pl-2">{operations[e.operation]||e.operation} · {new Date(e.at).toLocaleString('es-MX')} · {e.actor}</li>)}</ol>
   {record.action==='REVIEW_ONLY'&&<p className="text-sm">Solo revisión: no hay compensación ejecutable. Si la diferencia continúa, el cierre permanece bloqueado.</p>}
   {record.requester===actor&&record.state!=='RECONCILE'&&<p className="text-sm">Tu cuenta realizó la solicitud. Debe intervenir otro operador autorizado.</p>}
   {(rights.approve||rights.apply)&&<div className="space-y-2 rounded-md border border-amber-500 p-3">
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" data-testid="fc-exception-verify" disabled={busy||disabled} checked={verified} onChange={e=>setVerified(e.target.checked)}/>{rights.approve?'Verifiqué de forma independiente el motivo, la evidencia y el estado de la operación.':'Confirmo ejecutar la compensación autorizada y conciliar; no se registrará efectivo ni se borrará el abono original.'}</label>
    {rights.approve&&<Button data-testid="fc-exception-approve" disabled={!verified||busy||disabled} onClick={()=>void perform('approve')}>Aprobar solicitud</Button>}
    {rights.apply&&<Button data-testid="fc-exception-apply" variant="destructive" disabled={!verified||busy||disabled} onClick={()=>void perform('apply')}>{record.state==='COMPENSATE'?'Completar conciliación':'Aplicar compensación'}</Button>}
   </div>}
  </div>}
 </section>
}

