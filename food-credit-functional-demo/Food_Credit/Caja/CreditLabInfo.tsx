'use client';
import { useEffect, useState } from 'react';
import api from '@/lib/api';
type Info = { decision:string; state?:string; availableCents?:number; dueDate?:string };
type Props = { billId:string; customerId:string; requestedCents:number; remainingCents:number; disabled:boolean; onMix:(fiado:number,cash:number)=>void };
const money = (n:number) => new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format(n/100);
export default function CreditLabInfo({billId,customerId,requestedCents,remainingCents,disabled,onMix}:Props) {
  const key = JSON.stringify([billId,customerId,requestedCents]);
  const [snapshot,setSnapshot] = useState<{key:string;info:Info}|null>(null);
  const info = snapshot?.key===key ? snapshot.info : null;
  useEffect(()=>{
    let active=true;
    api.get('/bills/'+encodeURIComponent(billId)+'/credit-lab',{ params:{customer_id:customerId} })
      .then(r=>{if(active)setSnapshot({key,info:r.data});})
      .catch(e=>{if(active)setSnapshot(e.response?.status===404?null:{key,info:{decision:'REVIEW'}});});
    return ()=>{active=false;};
  },[billId,customerId,key]);
  if(!info)return null;
  if(info.decision!=='INFO')return <p className="text-sm text-muted-foreground" role="status">Fiado no disponible. Elige otro medio.</p>;
  const available=info.availableCents??0;
  const state=info.state==='ACTIVE'?'Activa':info.state==='SUSPENDED'?'Suspendida':info.state==='OVERDUE'?'Vencida':'Sin autorización';
  const mixed=info.state==='ACTIVE' && available>0 && requestedCents>available && remainingCents>available;
  return <div className="space-y-1 rounded-lg border bg-card p-2 text-xs tabular-nums" role="status" data-testid="food-credit-info">
    <p className="font-semibold">Fiado · {state}</p>
    <p>Disponible: {money(available)} · A financiar: {money(requestedCents)}</p>
    <p>Disponible proyectado: {money(Math.max(0,available-requestedCents))}{info.dueDate?' · Vence: '+info.dueDate:''}</p>
    {mixed && <button type="button" disabled={disabled} className="touch-target rounded-md border px-2 font-semibold text-brand" onClick={()=>onMix(available,remainingCents-available)}>
      Proponer {money(available)} Fiado + {money(remainingCents-available)} efectivo
    </button>}
    <p className="text-muted-foreground">Consulta informativa. Se valida de nuevo al confirmar.</p>
  </div>;
}

export const CREDIT_DISPLAY_MESSAGES = {
  credit_lab_denied: 'C1.1 - Fiado rechazado en laboratorio. Seleccione otro medio de pago.',
  credit_c14_denied: 'Fiado no autorizado. Revisa el cupo y la alternativa mixta.',
  credit_c14_permission: 'Operador sin permiso de crédito.',
  credit_c14_review: 'Fiado requiere revisión: comprueba el folio antes de repetir.',
};
