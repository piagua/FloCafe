'use strict'
const states={ACTIVE:1,OVERDUE:1,SUSPENDED:1,UNAUTHORIZED:1}
const fold=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
const total=(rows,k)=>rows.reduce((n,r)=>n+r[k],0)
function filters(value,kind){
 if(!value)return {}
 if(kind!=='accounts'||value.length>3000)return null
 try{
  const f=JSON.parse(decodeURIComponent(value))
  if(!f||Array.isArray(f)||Object.keys(f).some(k=>!['term','state','late'].includes(k))||
   typeof f.term!=='string'||f.term.length>160||/[\x00-\x1f]/.test(f.term)||
   (f.state!==''&&!Object.hasOwn(states,f.state))||typeof f.state!=='string'||typeof f.late!=='boolean')return null
  return f
 }catch{return null}
}
// Both writers use the same compact model. All numeric amounts stay in cents until serialization.
function model(kind,data,f={},language='es'){
 const {date,t,method,format,direction}=require('./regional.js')(language)
 const today=date(data.today),sections=[]
 const base={today,sections,iso:data.today,language,format,direction,empty:t('doc.empty'),footer:t('doc.lab'),page:t('doc.page')}
 const list=keys=>keys.split(' ').map(key=>t(key))
 const state=code=>t({ACTIVE:'accounts.active',OVERDUE:'accounts.overdue',SUSPENDED:'accounts.suspended',UNAUTHORIZED:'accounts.unauthorized'}[code])
 const label=type=>t({charge:'statement.sale',payment:'statement.payment',refund:'statement.refund',cancel:'statement.cancel',compensation:'statement.reversal'}[type])
 const days=count=>t('cut.days',{count})
 function section(title,heads,widths,rows,note=''){
  sections.push({title,heads:list(heads),widths,rows,note})
 }
 const name=r=>r.name||r.customer
 if(kind==='accounts'){
  const rows=data.rows.filter(r=>(!f.state||r.state===f.state)&&(!f.late||r.late>0)&&fold(name(r)+' '+r.customer).includes(fold((f.term||'').trim())))
  section(t('dashboard.portfolio'),'dashboard.client accounts.status dashboard.dueDate accounts.limit cut.outstanding accounts.overdueAmount dashboard.held dashboard.favor accounts.available',[29,18,17,15,16,15,15,15,16],
   rows.map(r=>[name(r),state(r.state),date(r.due),r.limit,r.debt,r.late,r.held,r.favor,r.available]))
  return {...base,slug:'Cartera',title:t('accounts.title'),
   subtitle:[t('accounts.many',{count:rows.length}),f.term?t('doc.match')+' «'+f.term+'»':'',f.state?state(f.state):t('accounts.all'),t(f.late?'accounts.onlyLate':'doc.all')].filter(Boolean).join(' · '),
   metrics:[['cut.outstanding','debt'],['dashboard.current','current'],['accounts.overdueAmount','late'],['accounts.available','available']].map(([k,v])=>[t(k),total(rows,v)])}
 }
 if(kind==='statement'){
  const r=data.rows[0],s=r.statement,v=s.totals
  section(t('statement.transactions'),'statement.date statement.type dashboard.folio statement.reference statement.charge statement.reduction accounts.balance',[17,29,19,28,18,18,18],
   s.movements.map(m=>[date(m.day),label(m.type)+(m.method?' · '+method(m.method):''),m.folio||'—',m.reference,m.amount>0?m.amount:null,m.amount<0?-m.amount:null,m.balance]))
  section(t('statement.open',{date:today}),'dashboard.folio statement.date dashboard.dueDate cut.outstanding',[35,28,28,25],r.open.map(l=>[l.folio,date(l.day),date(l.due),l.outstanding]),t('doc.open'))
  sections[1].metrics=[[t('cut.outstanding'),r.debt],[t('dashboard.current'),r.current],[t('accounts.overdueAmount'),r.late],[t('dashboard.favor'),r.favor]]
  return {...base,slug:'Estado',title:t('statement.heading')+' · '+name(r),
   subtitle:t('statement.range',{start:s.from?date(s.from):t('statement.first'),end:date(s.to),total:t('statement.many',{count:s.movements.length})})+' · '+t('doc.creditNote'),
   metrics:[[t('cut.opening'),s.opening],[t('statement.charges'),v.charge+v.compensation],[t('cut.payments'),v.payment],[t('statement.returns'),v.refund+v.cancel],[t('cut.closing'),s.closing]]}
 }
 if(kind!=='settlements')throw Error('UNSUPPORTED_REPORT')
 const p=data.selected,v=data.totals.cut,a=data.totals.age
 section(t('cut.table'),'dashboard.client cut.opening cut.sales cut.payments cut.refunds cut.cancellations cut.reversals cut.closing',[27,17,17,17,18,18,20,17],
  data.rows.map(r=>[name(r),...['opening','charge','payment','refund','cancel','compensation','closing'].map(k=>r.cut[k])]))
 const lots=data.rows.flatMap(r=>r.age.lots.map(l=>({...l,name:name(r)}))).sort((x,y)=>x.lastOnTime.localeCompare(y.lastOnTime))
 section(t('cut.age',{date:today}),'dashboard.client dashboard.folio cut.end dashboard.dueDate cut.grace cut.last cut.status cut.outstanding',[26,19,17,17,16,18,22,17],
  lots.map(l=>[l.name,l.folio,date(l.end),date(l.due),days(l.grace),date(l.lastOnTime),l.days?t('cut.daysLate',{count:l.days}):t(l.bucket==='grace'?'dashboard.grace':'dashboard.onTime'),l.outstanding]),t('cut.all'))
 sections[1].metrics=[[t('dashboard.onTime'),a.current],[t('dashboard.grace'),a.grace],[days('1–15'),a.d1_15],[days('16–30'),a.d16_30],[days('31–60'),a.d31_60],[t('cut.over60'),a.d61]]
 return {...base,slug:'Liquidacion',title:t('dashboard.cuts'),subtitle:[date(p.start)+' – '+date(p.end),p.closed?t('doc.closed'):t('cut.provisional',{date:today}),
  t('cut.terms',{due:date(p.due),grace:days(p.grace),last:date(p.lastOnTime)}),t('doc.creditNote')].join(' · '),
  metrics:[[t('cut.debt'),v.debt],[t('cut.credit'),v.favor],[t('dashboard.charge'),v.charge],[t('cut.received'),v.payment]]}
}
async function generate(report,format){
 const file=report.slug+'-LAB-'+report.iso+'-'+report.language+'.'+format
 const pdf=format==='pdf'
 const type=pdf?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
 const bytes=await (pdf?require('./pdf.cjs'):require('./xlsx.cjs'))(report)
 return {bytes,file,type}
}
module.exports={model,filters,generate}
