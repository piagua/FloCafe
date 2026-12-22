'use strict'
// The host owns pos-settings. Reports only read its language.
;((root)=>{
 const server=typeof module==='object'&&module.exports
 const {languages,isLanguage,getBrowserLanguage}=server?require('./flo-languages.js'):root.fcLanguages
 const regional=server?require('./regional.js'):root.fcRegional
 const messages=server?require('./messages.js'):root.fcMessages
 function resolve(raw,browser=getBrowserLanguage){
  let language
  try{language=JSON.parse(raw)?.state?.language}catch{}
  const saved=isLanguage(language)
  if(!saved)language=browser()
  if(!isLanguage(language))language='en'
  const {locale,direction}=languages[language]
  const catalog=Object.hasOwn(messages,language)?language:'es'
  return Object.freeze({language,locale,direction,catalog,source:saved?'pos-settings':'browser',
   fallback:language!==catalog,format:regional(catalog).format})
 }
 const slots=value=>(value.match(/\{\w+\}/g)||[]).sort().join(',')
 function interpolate(message,params={}){
  return message.replace(/\{(\w+)\}/g,(_,name)=>{
   if(!Object.hasOwn(params,name))throw Error('Missing parameter '+name)
   return String(params[name])
  })
 }
 function audit(bundles=messages,required=Object.keys(messages.es)){
  const issues=[]
  for(const code of Object.keys(languages)){
   const bundle=bundles[code]||{}
   for(const key of required)if(!Object.hasOwn(bundle,key)||typeof bundle[key]!=='string'||!bundle[key].trim())issues.push(code+':missing:'+key)
   for(const key of required)if(typeof bundle[key]==='string'&&bundle[key].trim()&&typeof bundles.es?.[key]==='string'&&slots(bundle[key])!==slots(bundles.es[key]))issues.push(code+':parameters:'+key)
   for(const key of Object.keys(bundle))if(!required.includes(key))issues.push(code+':unexpected:'+key)
  }
  return issues
 }
 if(server){module.exports={resolve,audit,interpolate};return}
 function read(){
  let raw
  try{raw=localStorage.getItem('pos-settings')}catch{}
  return resolve(raw)
 }
 let active=read()
 const listeners=new Set()
 function sync(){
  const next=read()
  if(next.language===active.language&&next.source===active.source)return
  active=next
  for(const callback of listeners)callback(active)
 }
 function text(key,params){
  if(!Object.hasOwn(messages.es,key))throw Error('Unknown Food_Credit message '+key)
  return regional(active.catalog).t(key,params)
 }
 function apply(){
  const html=document.documentElement
  html.lang=active.catalog
  html.dir=active.direction
  html.dataset.fcLanguage=active.language
  html.dataset.fcLocale=active.locale
  html.dataset.fcFallback=String(active.fallback)
  for(const node of document.querySelectorAll('[data-fc-text]'))node.textContent=text(node.dataset.fcText)
  for(const node of document.querySelectorAll('[data-fc-aria]'))node.setAttribute('aria-label',text(node.dataset.fcAria))
  for(const node of document.querySelectorAll('[data-fc-title]'))node.title=text(node.dataset.fcTitle)+' · '+languages[active.catalog].nativeName
  const search=document.getElementById('search')
  search.placeholder=text('accounts.search')
  search.setAttribute('aria-label',text('accounts.searchLabel'))
 }
 root.fcI18n=Object.freeze({get active(){return active},text,apply,sync,
  subscribe(callback){listeners.add(callback);return ()=>listeners.delete(callback)}})
 root.addEventListener('storage',event=>{if(event.key===null||event.key==='pos-settings')sync()})
 for(const event of ['pageshow','focus','languagechange'])root.addEventListener(event,sync)
})(globalThis)
