'use strict'
const Excel=require('../FloCafe/node_modules/exceljs')
const fill=argb=>({type:'pattern',pattern:'solid',fgColor:{argb:'FF'+argb}})
const format='"$"#,##0.00;[Red]-"$"#,##0.00;"$"0.00'
function cellValue(c,v){
 if(typeof v==='number'){
  if(!Number.isSafeInteger(v)||Math.abs(v)>999999999999999)throw Error('EXCEL_PRECISION')
  c.value=v/100;c.numFmt=format
 }else c.value=v==null?null:String(v) // Explicit string cells, never formulas or hyperlinks.
}
module.exports=async report=>{
 const book=new Excel.Workbook()
 book.creator='Food_Credit LAB'
 for(const [index,s] of report.sections.entries()){
  const safe=s.title.replace(/[\\/:?*\[\]\x00-\x1f]/g,'-').replace(/^'+|'+$/g,'').trim()||'LAB'
  const short=Array.from(safe).slice(0,30).join('').replace(/'+$/,'')
  const sheet=book.addWorksheet(book.getWorksheet(short)?(index+1)+' '+short.slice(0,27):short,{pageSetup:{orientation:'landscape',paperSize:9,fitToPage:true,fitToWidth:1,fitToHeight:0}})
  sheet.columns=s.widths.map(width=>({width:Math.max(22,width)}))
  const n=s.heads.length
  function banner(i,text,color,bg,size,height){
   sheet.mergeCells(i,1,i,n)
   const c=sheet.getCell(i,1)
   c.value=text;c.fill=fill(bg);c.font={name:'Calibri',size,bold:true,color:{argb:'FF'+color}}
   c.alignment={vertical:'middle',indent:1,wrapText:true}
   sheet.getRow(i).height=height
  }
  banner(1,'FOOD_CREDIT   /   LAB     •     MXN     /     '+report.today,'D8EAFF','153269',10,21)
  banner(2,report.title,'FFFFFF','153269',17,report.title.length>75?64:34)
  banner(3,s.note||report.subtitle,'304666','EDF3FC',11,42)
  const metrics=s.metrics||report.metrics
  let row=4
  for(let i=0;i<metrics.length;i+=n){
   for(const [j,[label,amount]] of metrics.slice(i,i+n).entries()){
    const h=sheet.getCell(row,j+1),v=sheet.getCell(row+1,j+1)
    h.value=label;h.font={size:10,color:{argb:'FF475569'}}
    h.alignment={wrapText:true,vertical:'middle',horizontal:'center'}
    cellValue(v,amount);v.font={bold:true,size:11,color:{argb:'FF214ABE'}}
    v.alignment={horizontal:'center',shrinkToFit:true}
   }
   sheet.getRow(row).height=44;sheet.getRow(row+1).height=21;row+=2
  }
  banner(row++,s.title,'164478','E5ECF9',11,22)
  const header=sheet.getRow(row)
  header.values=s.heads;header.height=44
  header.eachCell(c=>{c.font={bold:true,color:{argb:'FFFFFFFF'}};c.fill=fill('2251A0');c.alignment={vertical:'middle',wrapText:true}})
  sheet.views=[{state:'frozen',rightToLeft:report.direction==='rtl',ySplit:row,xSplit:1}]
  sheet.pageSetup.printTitlesRow=row+':'+row
  if(s.rows.length)sheet.autoFilter={from:{row,column:1},to:{row:row+s.rows.length,column:n}}
  else banner(row+1,report.empty,'475569','F1F5F9',11,26)
  for(const [i,values] of s.rows.entries()){
   const r=sheet.getRow(row+1+i)
   let lines=1
   for(const [j,value] of values.entries()){
    const c=r.getCell(j+1)
    cellValue(c,value)
    if(typeof value==='string')lines=Math.max(lines,Math.ceil(value.length/(s.widths[j]*0.82)))
    c.alignment={vertical:'middle',wrapText:typeof value==='string',shrinkToFit:typeof value==='number'}
    if(i%2)c.fill=fill('F1F6FC')
   }
   r.height=Math.min(400,lines*17+7)
  }
 }
 return book.xlsx.writeBuffer()
}
