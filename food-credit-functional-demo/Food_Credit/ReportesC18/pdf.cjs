'use strict'
const {chromium}=require('../FloCafe/frontend/node_modules/playwright')
const regional=require('./regional.js')
const esc=value=>String(value??'—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function reportHTML(report){
const {money}=regional(report.language)
const metrics=items=>'<div class="metrics">'+items.map(([key,n])=>'<div>'+esc(key)+'<b>'+esc(money(n))+'</b></div>').join('')+'</div>'
function table(s){
 const row=values=>'<tr>'+values.map(v=>typeof v==='number'?'<td class="num">'+esc(money(v))+'</td>':'<td>'+esc(v)+'</td>').join('')+'</tr>'
 return '<h2>'+esc(s.title)+'</h2>'+(s.metrics?.length===6?'<p>'+esc(s.note)+'</p>'+metrics(s.metrics):'')+
  '<table><colgroup>'+s.widths.map(w=>'<col style="width:'+(100*w/s.widths.reduce((a,b)=>a+b,0))+'%">').join('')+'</colgroup><thead><tr>'+s.heads.map(h=>'<th>'+esc(h)+'</th>').join('')+
  '</tr></thead><tbody>'+(s.rows.length?s.rows.map(row).join(''):'<tr><td colspan="'+s.heads.length+'">'+esc(report.empty)+'</td></tr>')+'</tbody></table>'
}
  return `<!doctype html><html lang="${report.format}" dir="${report.direction}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><style>
  *{box-sizing:border-box}body{font:13px/1.4 "Segoe UI",sans-serif;color:#172c4a;margin:0;overflow-wrap:anywhere}
  header{font-size:12px;letter-spacing:1.5px;color:#2452b4;font-weight:700;border-bottom:2px solid #254cc7;padding-bottom:8px}header span{float:inline-end}
  h1{margin:14px 0 3px;font-size:25px}p{color:#455875;margin:0 0 12px}h2{font-size:16px;margin:14px 0 7px;break-after:avoid}
  .metrics{display:flex;gap:8px;break-inside:avoid}.metrics div{flex:1;min-width:0;padding:9px 14px;background:#eef4fc;border-radius:7px;color:#465772;font-size:12px}
  b{display:block;font-size:16px;color:#153b91}.metrics div:first-child{background:#234eb2;color:white}.metrics div:first-child b{color:white}
  table{margin-top:6px;width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px}th{text-align:start;background:#193863;color:white;font-weight:600}
  td{unicode-bidi:isolate}td,th{padding:5px 6px}tr{break-inside:avoid}td{border-bottom:1px solid #dce4ee}tr:nth-child(even) td{background:#f4f7fb}.num{text-align:end;font-variant-numeric:tabular-nums}
  </style><header>FOOD_CREDIT &nbsp; / &nbsp; LAB <span>MXN &nbsp; · &nbsp; ${esc(report.today)}</span></header>
  <h1>${esc(report.title)}</h1><p>${esc(report.subtitle)}</p>${metrics(report.metrics)}${report.sections.map(table).join('')}</html>`
}
function receiptHTML(report){
 return '<!doctype html><html><meta charset="utf-8"><style>body{font:15px/1.5 "Segoe UI",sans-serif;color:#142c47}article{break-inside:avoid;max-width:165mm;margin:0 auto 8mm;border-top:4px solid #2452b4}h1{font-size:22px}p{display:flex;justify-content:space-between;gap:8mm;border-bottom:1px solid #d9e5ef;padding:4px;margin:0}bdi{max-width:65%;overflow-wrap:anywhere}small{display:block;margin-top:6mm;color:#415779}</style>'+
 report.pages.map(p=>'<article lang="'+p.format+'" dir="'+p.direction+'"><h1>Food_Credit · '+esc(p.title)+'</h1>'+
 p.fields.map(([label,value])=>'<p><span>'+esc(label)+'</span><bdi>'+esc(value)+'</bdi></p>').join('')+
 '<small>'+esc(p.note)+' · MXN</small></article>').join('')+'</html>'
}
module.exports=async report=>{
 const browser=await chromium.launch({channel:'chrome',headless:true,timeout:15000})
 try{
  const page=await browser.newPage({javaScriptEnabled:false,offline:true})
  await page.route('**/*',r=>r.abort())
  const body=report.pages?receiptHTML(report):reportHTML(report)
  await page.setContent(body,{timeout:8000})
  await page.evaluate(()=>document.fonts.ready)
  return await page.pdf({format:'A4',landscape:!report.pages,printBackground:true,displayHeaderFooter:!report.pages,headerTemplate:'<span></span>',
   footerTemplate:'<div style="width:100%;font:10px Arial;color:#516481;margin:0 12mm">Food_Credit · '+esc(report.footer)+' <span style="float:right">'+esc(report.page)+' <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
   margin:{top:'11mm',bottom:'15mm',left:'12mm',right:'12mm'}})
 }finally{await browser.close()}
}

module.exports.html=r=>r.pages?receiptHTML(r):reportHTML(r)
