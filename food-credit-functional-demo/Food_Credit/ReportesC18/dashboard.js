'use strict'
const financePanel=(()=>{
 const by=id=>document.getElementById(id)
 const root=by('dashboard')
 let redraw=null
 const words=()=>Object.fromEntries(Object.keys(fcMessages.es).filter(key=>key.startsWith('dashboard.')).map(key=>[key.slice(10),fcI18n.text(key)]))
 function node(tag,parent,text='',cls=''){
  const n=document.createElement(tag)
  n.textContent=text;n.className=cls;parent.append(n);return n
 }
 function prepare(active){
  fcI18n.apply()
  const c=words(),chrome=c
  document.querySelector('h1').textContent=active?c.title:fcI18n.text('accounts.title')
  document.title=document.querySelector('h1').textContent+' | Food_Credit LAB'
  document.querySelector('nav a').textContent=chrome.back
  by('portfolio').textContent=chrome.portfolio;by('settle').textContent=chrome.cuts
  by('refresh').textContent=chrome.refresh;by('login').textContent=chrome.login
  by('finance').textContent=c.title
  by('finance').setAttribute('aria-pressed',String(active))
  return c
 }
 function clear(){redraw=null;root.hidden=true;root.replaceChildren()}
 function render(data,choose,openCut,expanded=new Set()){
  clear()
  const c=prepare(true)
  redraw=()=>render(data,choose,openCut,new Set(expanded))
  const {money,date,number,format:locale}=fcRegional(fcI18n.active.catalog)
  const t=data.totals,p=data.selected,until=p.closed?p.end:data.today
  by('msg').textContent=c.lab+' · '+date(data.today)+' · MXN'
  const heading=node('div',root,'','line dashhead')
  node('h2',heading,c.asOf+' '+date(data.today))
  node('span',heading,c.all+' · '+c.held+' '+money(t.held)+' · '+c.favor+' '+money(t.favor))
  const cards=node('div',root,'','dashcards')
  function card(label,amount,caption,key){
   const box=node('div',cards,'','dashcard')
   node('span',box,label);node('strong',box,money(amount)).id='dash-'+key;node('div',box,caption)
  }
  card(c.debt,t.debt,c.debtors+' · '+number(t.debtors),'debt')
  card(c.late,t.late,c.overdue+' · '+number(t.overdueCount),'late')
  card(c.current,t.current,c.grace+' · '+money(t.age.grace),'current')
  card(c.due,t.nextAmount,t.nextDue?date(t.nextDue):c.noDue,'due')
  const bar=node('div',root,'','filters financeFilter')
  const select=node('select',node('label',bar,c.period+' '))
  select.id='dashboardCut'
  for(const term of data.periods)node('option',select,date(term.start)+' – '+date(term.end)+(term.closed?'':' · '+c.ongoing)).value=term.end
  select.value=p.end;select.onchange=()=>choose(select.value)
  const link=node('button',bar,c.cut,'name')
  link.id='dashCutLink';link.onclick=()=>openCut(p.end)
  const grid=node('div',root,'','dashgrid')
  const activity=node('article',grid),aging=node('article',grid)
  function line(container,title,value,cls=''){
   const item=node('div',container,'','dashline '+cls)
   node('span',item,title);node('b',item,money(value))
   return item
  }
  node('h2',activity,c.activity)
  node('p',activity,date(p.start)+' – '+date(until))
  line(activity,c.opening,t.cut.opening)
  line(activity,c.charge,t.cut.charge)
  line(activity,c.returns,t.reversals)
  line(activity,c.payment,t.cut.payment)
  line(activity,c.compensation,t.cut.compensation)
  line(activity,c.net,t.net,'sum').id='dash-net'
  const methods=node('div',activity,'','methods')
  line(methods,c.cash,t.cash);line(methods,c.transfer,t.transfer)
  line(activity,c.closing,t.cut.closing,'sum').id='dash-close'
  node('h2',aging,c.age);node('p',aging,c.all+' · '+date(data.today))
  for(const [key,label] of [['current',c.onTime],['grace',c.grace],['d1_15',number(1)+'–'+number(15)+' '+c.days],['d16_30',number(16)+'–'+number(30)+' '+c.days],['d31_60',number(31)+'–'+number(60)+' '+c.days],['d61',number(61)+'+ '+c.days]]){
   line(aging,label,t.age[key])
   const progress=node('progress',aging,'',key)
   progress.max=t.debt||1;progress.value=t.age[key];progress.setAttribute('aria-label',label)
  }
  line(aging,c.check,t.difference,'check').id='dash-diff'
  node('p',aging,c.help,'hint')
  const detail=node('article',root,'','dashdetail')
  node('h2',detail,c.detail)
  node('p',detail,c.selected+' · '+date(p.start)+' – '+date(until))
  function table(parent,columns){
   const table=node('table',node('div',parent,'','scroll'))
   const tr=node('tr',node('thead',table))
   for(const label of columns)node('th',tr,label).scope='col'
   return node('tbody',table)
  }
  const body=table(detail,[c.client,c.opening,c.charge,c.returns,c.net,c.closingShort,c.today,c.late])
  body.id='dashboardRows'
  if(!data.rows.length)node('td',node('tr',body),c.empty).colSpan=8
  for(const r of data.rows.sort((a,b)=>b.late-a.late||b.debt-a.debt||a.name.localeCompare(b.name,locale))){
   const tr=node('tr',body),button=node('button',node('td',tr),r.name,'name')
   const x=r.cut
   for(const value of [x.opening,x.charge,x.refund+x.cancel,r.net,x.closing,r.debt,r.late])node('td',tr,money(value))
   const extra=node('tr',body,'','dashExtra');extra.hidden=true
   const cell=node('td',extra);cell.colSpan=8
   button.setAttribute('aria-expanded','false');button.title=c.more
   button.onclick=()=>{
    extra.hidden=!extra.hidden;button.setAttribute('aria-expanded',String(!extra.hidden))
    if(extra.hidden)expanded.delete(r.customer);else expanded.add(r.customer)
    if(cell.childElementCount)return
    const values=node('div',cell,'','dashfacts')
    for(const [key,v] of [[c.payment,x.payment],[c.compensation,x.compensation],[c.cash,r.cash],[c.transfer,r.transfer],[c.held,r.held],[c.favor,r.favor]])line(values,key,v)
    node('b',cell,c.open+' · '+date(data.today))
    if(!r.age.lots.length){node('p',cell,c.none);return}
    const lots=table(cell,[c.folio,c.dueDate,c.daysLate,c.today])
    for(const lot of r.age.lots){
     const line=node('tr',lots)
     for(const v of [lot.folio,date(lot.due),number(lot.days),money(lot.outstanding)])node('td',line,v)
    }
   }
   if(expanded.has(r.customer))button.click()
  }
  root.hidden=false
 }
 return {prepare,render,clear,translate:()=>redraw?.()}
})()
