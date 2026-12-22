'use strict'
const $=id=>document.getElementById(id),dialog=document.querySelector('dialog')
const translate=fcI18n.text
const formatter=()=>fcRegional(fcI18n.active.catalog)
const money=n=>formatter().money(n)
const date=d=>formatter().date(d)
function dateHint(){
 const hint=$('rangeHint')
 const label=k=>translate('statement.'+k)+' '+formatter().date($(k).value,true)
 hint.textContent=dialog.open||statementData?['from','to'].filter(k=>$(k).value).map(label).join(' · '):''
}
for(const id of ['from','to'])$(id).addEventListener('input',dateHint)
const states={ACTIVE:'accounts.active',OVERDUE:'accounts.overdue',SUSPENDED:'accounts.suspended',UNAUTHORIZED:'accounts.unauthorized'}
function notice(node,key){
 if(key)node.dataset.fcNotice=key
 else delete node.dataset.fcNotice
 node.textContent=key?translate(key):''
}
let statementData=null,settlementData=null,asOf=null
const fold=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
let accounts=[],seq=0,session=null
function el(tag,parent,text='',cls=''){
 const item=document.createElement(tag)
 item.textContent=text;item.className=cls;parent.append(item);return item
}
const downloads={main:null,detail:null}
function bindExport(scope,route,res){
 const box=$(scope+'Export')
 downloads[scope]=res?.headers.get('X-FC-Can-Export')==='1'?{route,version:res.headers.get('X-FC-View')}:null
 box.hidden=!downloads[scope]
 notice(box.querySelector('span'))
 for(const button of box.querySelectorAll('button'))button.disabled=false
}
function filterValue(){
 return encodeURIComponent(JSON.stringify({term:$('search').value.trim(),state:$('state').value,late:$('late').checked}))
}
async function download(scope,format,entry){
 const source=downloads[scope],box=$(scope+'Export'),status=box.querySelector('span')
 if(!source)return
 const token=localStorage.getItem('token')
 if(!token){hide();return}
 const language=fcI18n.active.catalog
 const headers={'X-FC-Language':language,Authorization:'Bearer '+token,'X-FC-Export':format,'X-FC-View':source.version}
 if(entry!==undefined)headers['X-FC-Entry']=String(entry)
 if(source.route==='accounts')headers['X-FC-Filters']=filterValue()
 for(const button of box.querySelectorAll('button'))button.disabled=true
 notice(status,'export.preparing')
 try{
  const res=await fetch('/api/credit/reports/'+source.route,{headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(40000)})
  if(source!==downloads[scope])return
  if([401,403].includes(res.status)){
   hide();notice($('msg'),'export.denied');return
  }
  if(res.status===409){notice(status,'export.stale');return}
  if(!res.ok)throw Error()
  const file=res.headers.get('X-FC-Filename')
  if(!file||!/^[A-Za-z0-9-]+\.(pdf|xlsx)$/.test(file)||!file.endsWith('.'+format))throw Error()
  const blob=format==='pdf'
   ?new Blob([Uint8Array.from(atob((await res.json()).pdf),c=>c.charCodeAt(0))],{type:'application/pdf'})
   :await res.blob()
  if(source!==downloads[scope]||token!==localStorage.getItem('token'))return
  if(language!==fcI18n.active.catalog){notice(status,'export.changed');return}
  if(headers['X-FC-Filters']&&headers['X-FC-Filters']!==filterValue()){notice(status,'export.changed');return}
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob);link.download=file;link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  notice(status,'export.started')
 }catch{notice(status,'export.failed')}
 finally{for(const button of box.querySelectorAll('button'))button.disabled=false}
}
for(const scope of ['main','detail']){
 for(const b of $(scope+'Export').querySelectorAll('button'))b.onclick=()=>download(scope,b.dataset.format)
}
function hide(){
 $('rangeHint').textContent='';session=null;selected=null;statementData=settlementData=asOf=null
 notice($('period'));notice($('msg'));dialog.querySelector('h3').textContent=''
 financePanel.clear()
 bindExport('main');bindExport('detail')
 seq++;accounts=[];dialog.close();$('panel').hidden=true;$('views').hidden=true;$('settlements').hidden=true
 for(const k of ['cuts','cutMetrics','cutRows','ageRows','bands','terms','cutTitle','ageTitle','history','balances','period','items','rows','metrics','title','count','msg'])$(k).replaceChildren()
}
function render(){
 const term=fold($('search').value.trim()),state=$('state').value
 const list=accounts.filter(r=>(!state||state===r.state)&&(!$('late').checked||r.late>0)&&fold(r.name+' '+r.customer).includes(term))
 $('metrics').replaceChildren()
 for(const [key,label] of [['debt',translate('dashboard.debt')],['current',translate('dashboard.current')],['late',translate('dashboard.late')],['available',translate('accounts.credit')]]){
  const box=el('div',$('metrics'));el('span',box,label)
  el('strong',box,money(list.reduce((n,r)=>n+r[key],0)),key)
 }
 $('count').textContent=translate(list.length===1?'accounts.one':'accounts.many',{count:list.length})
 $('rows').replaceChildren();$('empty').hidden=!!list.length
 for(const r of list){
  const tr=el('tr',$('rows'))
  el('button',el('td',tr),r.name,'name').onclick=()=>load(r)
  el('em',el('td',tr),translate(states[r.state]),r.state)
  el('td',tr,date(r.due))
  for(const key of ['limit','debt','late','held','favor','available'])el('td',tr,money(r[key]),key==='late'&&r.late?'late':'')
 }
}
let view='accounts',cut='',dashboardCut=''
$('finance').onclick=()=>{view='dashboard';dashboardCut='';load()}
const signed=n=>n<0?translate('statement.credit',{amount:money(-n)}):money(n)
function showSettlements(data){
 settlementData=data
 const p=data.selected,until=p.closed?p.end:data.today,t=data.totals
 cut=p.end
 for(const k of ['cuts','cutMetrics','cutRows','ageRows','bands'])$(k).replaceChildren()
 for(const term of data.periods){
  const label=date(term.start)+' – '+date(term.end)+(term.closed?'':' · '+translate('dashboard.ongoing'))
  el('option',$('cuts'),label).value=term.end
 }
 $('cuts').value=cut
 $('terms').textContent=translate('cut.terms',{due:date(p.due),grace:translate(p.grace===1?'cut.oneDay':'cut.days',{count:p.grace}),last:date(p.lastOnTime)})
 $('cutTitle').textContent=translate(p.closed?'cut.final':'cut.provisional',{date:date(until)})
 $('ageTitle').textContent=translate('cut.age',{date:date(data.today)})
 function metric(parent,label,n){
  const box=el('div',$(parent));el('span',box,label);el('strong',box,money(n))
 }
 for(const [key,label] of [['debt','cut.debt'],['favor','cut.credit'],['charge','dashboard.charge'],['payment','cut.received']])metric('cutMetrics',translate(label),t.cut[key])
 for(const [key,label] of [['current',translate('dashboard.onTime')],['grace',translate('dashboard.grace')],['d1_15',translate('cut.days',{count:'1–15'})],['d16_30',translate('cut.days',{count:'16–30'})],['d31_60',translate('cut.days',{count:'31–60'})],['d61',translate('cut.over60')]])metric('bands',label,t.age[key])
 const lots=[]
 for(const r of data.rows){
  const tr=el('tr',$('cutRows'))
  el('button',el('td',tr),r.name,'name').onclick=()=>load(r,'?from='+p.start+'&to='+until)
  for(const k of ['opening','charge','payment','refund','cancel','compensation','closing'])el('td',tr,signed(r.cut[k]))
  for(const lot of r.age.lots)lots.push({...lot,name:r.name})
 }
 lots.sort((a,b)=>a.lastOnTime.localeCompare(b.lastOnTime))
 for(const lot of lots){
  const tr=el('tr',$('ageRows'))
  for(const v of [lot.name,lot.folio,date(lot.end),date(lot.due),translate(lot.grace===1?'cut.oneDay':'cut.days',{count:lot.grace}),date(lot.lastOnTime)])el('td',tr,v)
  const status=lot.days?translate(lot.days===1?'cut.oneLate':'cut.daysLate',{count:lot.days}):translate(lot.bucket==='grace'?'dashboard.grace':'dashboard.onTime')
  el('em',el('td',tr),status,lot.days?'OVERDUE':lot.bucket==='grace'?'SUSPENDED':'ACTIVE')
  el('td',tr,money(lot.outstanding))
 }
 if(!lots.length)el('td',el('tr',$('ageRows')),translate('dashboard.none')).colSpan=8
 if(!data.rows.length)el('td',el('tr',$('cutRows')),translate('dashboard.empty')).colSpan=8
 $('settlements').hidden=false
}
$('portfolio').onclick=()=>{view='accounts';load()}
$('settle').onclick=()=>{view='settlements';cut='';load()}
$('cuts').onchange=()=>{cut=$('cuts').value;load()}
let selected
function display(detail,today,translateOnly=false){
 statementData={detail,today}
 const st=detail.statement
 $('title').textContent=detail.name
 if(!translateOnly||!$('period').dataset.fcNotice){
  notice($('period'))
  $('period').textContent=translate('statement.range',{start:st.from?date(st.from):translate('statement.first'),end:date(st.to),
   total:translate(st.movements.length===1?'statement.one':'statement.many',{count:st.movements.length})})
 }
 if(!translateOnly){
  $('to').value=st.to
  $('from').value=st.from||''
  $('from').max=$('to').max=today
 }
 $('balances').replaceChildren()
 const t=st.totals
 for(const [label,value] of [['statement.opening',st.opening],['statement.charges',t.charge+t.compensation],['cut.payments',t.payment],['statement.returns',t.refund+t.cancel],['statement.closing',st.closing]]){
  const box=el('div',$('balances'))
  el('span',box,translate(label))
  el('strong',box,signed(value))
 }
 const labels={charge:'statement.sale',refund:'statement.refund',cancel:'statement.cancel',payment:'statement.payment',compensation:'statement.reversal'}
 const method=value=>value==='Efectivo'?translate('statement.cash'):value==='Transferencia'?translate('statement.transfer'):value
 $('history').replaceChildren()
 dateHint()
 for(const [index,m] of st.movements.entries()){
  const tr=el('tr',$('history'))
  el('td',tr,date(m.day))
  el('td',tr,translate(labels[m.type])+(m.method?' · '+method(m.method):''))
  el('td',tr,m.folio||'—')
  const reference=el('td',tr,m.reference)
  if(m.type==='payment'&&downloads.detail){
   const button=el('button',reference,translate('doc.proof'),'name entry')
   button.type='button';button.onclick=()=>download('detail','pdf',index)
  }
  el('td',tr,m.amount>0?money(m.amount):'—')
  el('td',tr,m.amount<0?money(-m.amount):'—','reduction')
  el('td',tr,signed(m.balance))
 }
 if(!st.movements.length)el('td',el('tr',$('history')),translate('statement.none')).colSpan=7
 dialog.querySelector('h3').textContent=translate('statement.open',{date:date(today)})
 $('items').replaceChildren()
  for(const x of detail.open){
   const tr=el('tr',$('items'))
   for(const v of [x.folio,date(x.day),date(x.due),money(x.outstanding)])el('td',tr,v)
  }
  if(!detail.open.length)el('td',el('tr',$('items')),translate('dashboard.none')).colSpan=4
}
$('range').onsubmit=e=>{
 e.preventDefault()
 const from=$('from').value,to=$('to').value
 if(from&&to&&from>to){notice($('period'),'statement.invalid');return}
 const q=new URLSearchParams()
 if(from)q.set('from',from)
 if(to)q.set('to',to)
 load(selected,'?'+q)
}
$('reset').onclick=()=>load(selected)
dialog.onclose=()=>{if(dialog.open)return;statementData=null;notice($('period'));dialog.querySelector('h3').textContent='';$('rangeHint').textContent='';bindExport('detail');if(selected){seq++;selected=null};for(const k of ['history','balances','period','items','title'])$(k).replaceChildren()}
async function load(row,query="",resume=null){
 if(!row){selected=null;hide()}
 else {bindExport('detail');selected=row;if(dialog.open)notice($('period'),'statement.loading')}
 const panel=view==='dashboard'
 financePanel.prepare(panel)
 const n=++seq,token=localStorage.getItem('token')
 session=token
 $('login').hidden=true;notice($('msg'),panel?'dashboard.loading':'accounts.loading')
 try{
  if(!token)throw 401
  const route=row?'accounts/'+encodeURIComponent(row.customer)+'/statement'+query:view+(view==='settlements'&&cut?'?cut='+encodeURIComponent(cut):panel&&dashboardCut?'?cut='+encodeURIComponent(dashboardCut):'')
  const res=await fetch('/api/credit/reports/'+route,{headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)})
  if(!res.ok)throw res.status
  const data=await res.json()
  if(n!==seq)return
  if(token!==localStorage.getItem('token'))throw 401
  bindExport(row?'detail':'main',route,res)
  asOf=data.today
  notice($('msg'))
  $('msg').textContent=translate('accounts.asOf',{date:date(asOf)})
  if(!row){
   $('views').hidden=false
   $('portfolio').setAttribute('aria-pressed',String(view==='accounts'))
   $('settle').setAttribute('aria-pressed',String(view==='settlements'))
   if(panel){
    dashboardCut=data.selected.end
    financePanel.render(data,value=>{dashboardCut=value;load()},value=>{cut=value;view='settlements';load()})
   }else if(view==='settlements')showSettlements(data)
   else{accounts=data.rows;render();$('panel').hidden=false}
   if(resume&&resume.token===token&&resume.view===view&&resume.customer){
    const previous=data.rows.find(item=>item.customer===resume.customer)
    if(previous)return load(previous,resume.query)
   }
   return
  }
  const detail=data.rows[0]
  display(detail,data.today)
  if(!dialog.open)dialog.showModal()
 }catch(e){
  if(n!==seq)return
  hide();$('login').hidden=e!==401
  notice($('msg'),e===401?(panel?'dashboard.login':'accounts.login'):e===403?'dashboard.access':panel?'dashboard.error':'accounts.error')
 }
}
for(const k of ['search','state','late'])$(k).oninput=render
$('clear').onclick=()=>{$('search').value=$('state').value='';$('late').checked=false;render()}
$('refresh').onclick=()=>load()
$('close').onclick=()=>dialog.close()
fcI18n.subscribe(()=>{
 if(session&&session!==localStorage.getItem('token')){hide();return}
 financePanel.prepare(view==='dashboard')
 for(const node of document.querySelectorAll('[data-fc-notice]'))notice(node,node.dataset.fcNotice)
 if(!session)return
 if(asOf&&!$('msg').dataset.fcNotice)$('msg').textContent=translate('accounts.asOf',{date:date(asOf)})
 if(view==='dashboard')financePanel.translate()
 else if(settlementData)showSettlements(settlementData)
 else if(!$('panel').hidden)render()
 if(statementData&&dialog.open)display(statementData.detail,statementData.today,true)
})
// Hidden tabs must clear balances. Re-open only after a new permission
// check and a match on the same session, view and account.
let resume=null
window.addEventListener('storage',e=>{
 if(!e.key||e.key==='token'){
  resume=null
  if(document.hidden)hide();else load()
 }
})
window.addEventListener('pagehide',()=>{resume=null;hide()})
window.addEventListener('pageshow',()=>load())
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){
  resume=null
  if(dialog.open&&selected&&session){
   const dates=new URLSearchParams()
   for(const k of ['from','to'])if($(k).value)dates.set(k,$(k).value)
   resume={token:session,view,customer:selected.customer,query:'?'+dates}
  }
  hide()
 }else{
  fcI18n.sync()
  const previous=resume
  resume=null
  load(null,'',previous)
 }
})
