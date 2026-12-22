const {app,BrowserWindow}=require('electron')
const path=require('node:path'),fs=require('node:fs')
const root=path.resolve(__dirname,'../perfil'),test=process.env.FOOD_CREDIT_TEST_DB||''
const p=/^c17-[0-9a-f-]{36}$/.test(test)?path.join(root,test):root
if(process.env.FOOD_CREDIT_C1!=='isolated'||process.env.FLO_E2E_USER_DATA_DIR!==p) throw Error('Usar C1')
app.setName('Food_Credit C1')
app.setPath('userData',p)
app.setPath('sessionData',path.join(p,'demo-environment'))
app.setAppLogsPath(path.join(p,'logs'))
app.disableHardwareAcceleration()
const smoke=process.env.FLO_E2E_HIDDEN_WINDOW==='1'
const manual=process.env.FOOD_CREDIT_MANUAL_UI==='1'
if(manual){
 if(smoke||!/^c17-[0-9a-f-]{36}$/.test(test)||process.env.FOOD_CREDIT_MODE!=='C16'||require(path.join(p,'flo-mode.json')).mode!=='demo')throw Error('Solo ventana manual LAB')
 app.on('browser-window-created',(_,w)=>{
  const wc=w.webContents
  let surfaced=false
  const surface=async()=>{
   if(surfaced||w.isDestroyed()||wc.isDestroyed())return
   let url
   try{url=new URL(wc.getURL())}catch{return}
   if(url.protocol!=='http:'||!['localhost','127.0.0.1'].includes(url.hostname)||url.port!=='4611')return
   surfaced=true
   try{
    if(w.isMinimized())w.restore()
    w.setSkipTaskbar(false)
    w.show()
    w.focus()
    wc.focus()
    await new Promise(r=>setTimeout(r,600))
    if(w.isDestroyed()||wc.isDestroyed())throw Error('Ventana cerrada')
    const status={visible:w.isVisible(),minimized:w.isMinimized(),focused:w.isFocused(),bounds:w.getBounds(),devTools:wc.isDevToolsOpened(),origin:url.origin,path:url.pathname}
    fs.writeFileSync(path.join(p,'manual-window.json'),JSON.stringify(status,null,2))
    console.log('[C17] Ventana LAB:',JSON.stringify(status))
   }catch(e){fs.writeFileSync(path.join(p,'manual-window.json'),JSON.stringify({visible:false,error:e.message}));console.error('[C17] Ventana LAB:',e.message)}
  }
  wc.on('did-finish-load',()=>setTimeout(surface,800))
 })
}
let timer
if(smoke){
 timer=setTimeout(()=>app.quit(),55000)
 app.on('browser-window-created',(_,w)=>{
  w.webContents.on('did-finish-load',()=>{
   if(new URL(w.webContents.getURL()).port==='4611'){
    setTimeout(async()=>{
     if(w.isDestroyed()||new URL(w.webContents.getURL()).port!=='4611')return
     const info={url:w.webContents.getURL(),title:w.getTitle(),profile:app.getPath('userData'),version:process.versions.electron}
     const img=await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})
     fs.writeFileSync(test?path.join(p,'ventana.png'):path.resolve(__dirname,'../ventana.png'),img.toPNG())
     fs.writeFileSync(test?path.join(p,'ventana.json'):path.resolve(__dirname,'../ventana.json'),JSON.stringify(info))
    },2200)
   }
  })
 })
}
setInterval(()=>{if(fs.existsSync(path.join(p,'cerrar.flag'))){clearTimeout(timer);app.quit()}},400).unref()
require('./dist/main/index.js')
