'use strict'
require('./validate.cjs')()
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process')
const assert=require('node:assert/strict'),crypto=require('node:crypto')
const root=__dirname,src=path.join(root,'Food_Credit'),app=path.join(src,'FloCafe')
const sha=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const head='fe361819a1c05a1a112275b499697fba684f4574'
const archive=path.join(root,'upstream.tar.gz')
const digest='c51e186035f837c6cc4d170135510f5ddbfb85ade532cee78d3fcb0b4e84a495'
const run=(exe,args,cwd,env={})=>cp.execFileSync(exe,args,{cwd,windowsHide:true,stdio:'inherit',env:{...process.env,NODE_USE_SYSTEM_CA:'1',GIT_CEILING_DIRECTORIES:root,...env}})
const node=(args,cwd,env)=>run(process.execPath,args,cwd,env)
function prepare(){
 assert.equal(process.platform,'win32')
 assert.equal(process.versions.node.split('.')[0],'24')
 assert(!fs.existsSync(app),'Build in a fresh copy')
 require('./Food_Credit/entorno.cjs')
 if(!fs.existsSync(archive))run('curl.exe',['--proto','=https','--proto-redir','=https','-fsSL','--max-time','180','-o',archive,'https://codeload.github.com/FreeOpenSourcePOS/FloCafe/tar.gz/'+head],root)
 assert.equal(sha(archive),digest)
 fs.mkdirSync(app)
 run('tar.exe',['-xzf',archive,'-C',app,'--strip-components=1'],root)
 assert.equal(require('./Food_Credit/FloCafe/package.json').version,'3.19.5')
 assert.equal(sha(path.join(app,'LICENSE')),sha(path.join(src,'LICENSE')))
 for(const file of ['aislar.cjs','overrides','c11.cjs','c14.cjs','c15.cjs','c16.cjs']){
   if(file==='overrides'){
     for(const name of ['dev-server.js','c1-desktop.cjs'])fs.copyFileSync(path.join(src,file,name),path.join(app,name))
   }else node(['-r','./entorno.cjs',file],src)
 }
 for(const cwd of [app,path.join(app,'frontend')]){
   assert(!fs.existsSync(path.join(cwd,'.env')))
   run('cmd.exe',['/d','/c','npm.cmd ci --no-audit --no-fund --ignore-scripts --prefer-offline --registry=https://registry.npmjs.org'],cwd)
   node(['node_modules/typescript/bin/tsc','--pretty','false'],cwd)
 }
 // The upstream identity probe expects a Git checkout. A source archive has none.
 const assets=cp.spawnSync(process.execPath,['scripts/copy-runtime-assets.cjs'],{cwd:app,encoding:'utf8',windowsHide:true,env:{...process.env,GIT_CEILING_DIRECTORIES:root}})
 if(assets.error)throw assets.error
 if(assets.status!==0)throw Error(assets.stderr||'Runtime assets failed')
 if(assets.stderr&&!/^fatal: not a git repository [^\n]*\n?$/.test(assets.stderr))process.stderr.write(assets.stderr)
 node(['node_modules/next/dist/bin/next','build','--webpack'],path.join(app,'frontend'),{NEXT_BUILD_MODE:'desktop'})
 for(const f of ['frontend/out/index.html','frontend/out/customers/index.html','dist/main/food-credit-c16.js'])assert(fs.statSync(path.join(app,f)).size>0)
 fs.writeFileSync(path.join(root,'built.json'),JSON.stringify({head,digest}),{flag:'wx'})
 console.log('Food_Credit LAB 3.19.5 ready')
}
if(require.main===module)prepare()
module.exports={head,digest,sha}
