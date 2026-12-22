'use strict'
let pending=false
const caption=()=>fcI18n.text('accounts.title')
async function showEntry(){
 const existing=document.getElementById('fc-portfolio')
 if(existing&&existing.textContent!==caption())existing.textContent=caption()
 if(pending||!/^\/customers\/?$/.test(location.pathname)||document.getElementById('fc-portfolio'))return
 const heading=document.querySelector('h1.text-2xl')
 const token=localStorage.getItem('token')
 if(!heading||!token)return
 pending=true
 try{
  const r=await fetch('/api/credit/reports/summary',{headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error'})
  if(!r.ok||!heading.isConnected||localStorage.getItem('token')!==token)return
  const link=document.createElement('a')
  link.id='fc-portfolio';link.href='/cartera/';link.textContent=caption()
  link.className='text-sm font-medium text-primary underline'
  heading.after(link)
 }catch{}finally{pending=false}
}
fcI18n.subscribe(showEntry)
new MutationObserver(fcI18n.sync).observe(document.documentElement,{attributes:true,attributeFilter:['lang','dir']})
let timer
new MutationObserver(()=>{clearTimeout(timer);timer=setTimeout(()=>{fcI18n.sync();showEntry()},150)}).observe(document.body,{childList:true,subtree:true})
showEntry()