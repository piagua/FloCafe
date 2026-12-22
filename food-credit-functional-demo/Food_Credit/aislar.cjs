const fs=require('fs'),path=require('path'),assert=require('node:assert/strict')
process.chdir(path.join(__dirname,'FloCafe'))
for(const [name,port] of [['server',4611],['kds-server',4612],['server-app',4613]]){
 const f='main/'+name+'.ts'
 let s=fs.readFileSync(f,'utf8')
 if(s.includes('C1_PORT_'+port))continue
 for(const [a,b] of [["listeningServer.listen(attemptedPort, '0.0.0.0');","if (attemptedPort !== "+port+") throw new Error('C1_PORT_"+port+"'); listeningServer.listen(attemptedPort, '127.0.0.1');"],['if (attempts >= 10) {','if (attempts >= 1) {']]){
 assert.equal(s.split(a).length,2,f)
 s=s.replace(a,b)
 }
 fs.writeFileSync(f,s)
}
const guard="if (process.env.FOOD_CREDIT_C1 !== 'isolated' || !process.env.FLO_E2E_DB_PATH || !process.env.FLO_E2E_USER_DATA_DIR) throw new Error('C1: utilizar el lanzador aislado');\n"
for(let f of ['dev-server.js','main/early-startup.ts']){
 const s=fs.readFileSync(f,'utf8')
 if(!s.includes('FOOD_CREDIT_C1'))fs.writeFileSync(f,guard+s)
}
// The LAB has a visible manual checkout; do not automatically foreground
// the developer inspector. Explicit F12 in development remains available.
const main='main/index.ts'
const prev="if (isDev && process.env.FLO_E2E_HIDDEN_WINDOW !== '1' && !isBackgroundLaunch()) {"
const next="if (isDev && process.env.FOOD_CREDIT_C1 !== 'isolated' && process.env.FLO_E2E_HIDDEN_WINDOW !== '1' && !isBackgroundLaunch()) {"
const source=fs.readFileSync(main,'utf8')
if(!source.includes(next)){
 assert.equal(source.split(prev).length,2,main)
 fs.writeFileSync(main,source.replace(prev,next))
}
