'use strict'
;((root)=>{
 const server=typeof module==='object'&&module.exports
 const registry=server?require('./flo-languages.js'):root.fcLanguages
 const messages=server?require('./messages.js'):root.fcMessages
 const cache=new Map()
 function regional(code){
  if(!registry.isLanguage(code)||!Object.hasOwn(messages,code))throw Error('UNKNOWN_LANGUAGE')
  if(cache.has(code))return cache.get(code)
  const {direction,locale}=registry.languages[code]
  const format=code==='es'?'es-MX':code==='en'?'en-US':locale
  const moneyFormat=new Intl.NumberFormat(format,{style:'currency',currency:'MXN'})
  const num=new Intl.NumberFormat(format)
  const plural=new Intl.PluralRules(format)
  const calendar={calendar:'gregory',timeZone:'UTC',year:'numeric',month:'2-digit',day:'2-digit'}
  const normal=new Intl.DateTimeFormat(format,calendar),long=new Intl.DateTimeFormat(format,{...calendar,month:'long'})
  function date(d,expanded=false){
   if(!d)return '—'
   const value=new Date(d+'T00:00:00Z')
   if(value.toISOString().slice(0,10)!==d)throw Error('INVALID_DATE')
   return (expanded?long:normal).format(value)
  }
  function t(key,params={}){
   let phrase=messages[code][key]
   if(!Object.hasOwn(messages[code],key))throw Error('Unknown Food_Credit message '+key)
   if(typeof params.count==='number'&&plural.select(params.count)==='one'){
    const singular={'cut.days':'cut.oneDay','cut.daysLate':'cut.oneLate','accounts.many':'accounts.one','statement.many':'statement.one'}[key]
    if(singular)phrase=messages[code][singular]
   }
   return phrase.replace(/\{(\w+)\}/g,(_,name)=>{
    if(!Object.hasOwn(params,name))throw Error('Missing parameter '+name)
    if(name==='count'&&typeof params[name]==='string')return params[name].replace(/\d+/g,n=>num.format(Number(n)))
    return typeof params[name]==='number'?num.format(params[name]):String(params[name])
   })
  }
  const result=Object.freeze({code,format,direction,date,t,number:n=>num.format(n),
   money:n=>{if(!Number.isSafeInteger(n))throw Error('INVALID_CENTS');return moneyFormat.format(n/100)},
   method:v=>v==='Efectivo'?t('statement.cash'):v==='Transferencia'?t('statement.transfer'):v})
  cache.set(code,result)
  return result
 }
 if(server)module.exports=regional
 else root.fcRegional=regional
})(globalThis)
