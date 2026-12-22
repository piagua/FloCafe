'use strict'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict')
function validate(){
 const files=JSON.parse(fs.readFileSync(path.join(__dirname,'manifest.json'),'utf8'))
 for(const [name,hash] of Object.entries(files)){
   assert(/^[a-zA-Z0-9._/-]+$/.test(name)&&!name.split('/').some(v=>!v||v==='.'||v==='..'))
   const f=path.join(__dirname,name)
   assert.equal(fs.realpathSync.native(f).toLowerCase(),f.toLowerCase())
   assert(fs.lstatSync(f).isFile())
   assert.equal(crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'),hash,name)
 }
 return Object.keys(files).length
}
module.exports=validate
if(require.main===module)console.log('Source files verified:',validate())
