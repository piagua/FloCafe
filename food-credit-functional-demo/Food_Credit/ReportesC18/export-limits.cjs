'use strict'
require('../entorno.cjs')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const {generate,model}=require('./exports.cjs')
const out=path.resolve(__dirname,'../../Evidencias')
const id=process.argv[2]
assert.match(id,/^c18-[a-f0-9-]{36}$/)
const name='=SUM(1,2) <b>Ángela</b>'
const data={today:'2027-01-16',rows:Array.from({length:96},(_,i)=>({name:i?'LAB '+i:name,state:'ACTIVE',due:'2027-01-31',limit:50000,debt:12345,current:12345,late:0,available:37655,held:0,favor:0}))}
async function run(){
 const report=model('accounts',data)
 for(const fmt of ['xlsx','pdf']){
  const {bytes}=await generate(report,fmt)
  fs.writeFileSync(path.join(out,id+'-ui-multi.'+fmt),bytes,{flag:'wx'})
 }
}
run().catch(e=>{console.error(e);process.exitCode=1})
