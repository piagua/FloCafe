const path=require('node:path'),fs=require('node:fs')
const base=path.resolve(__dirname,'..','Dependencias')
for(const [name,folder] of Object.entries({TEMP:'Trabajo',TMP:'Trabajo',TMPDIR:'Trabajo',npm_config_cache:'npm',electron_config_cache:'electron',ELECTRON_CACHE:'electron',PLAYWRIGHT_BROWSERS_PATH:'Navegadores',XDG_CACHE_HOME:'Cache',LOCALAPPDATA:'Local',APPDATA:'Roaming'})){
 const p=path.join(base,folder)
 fs.mkdirSync(p,{recursive:true})
 if(fs.realpathSync.native(p).toLowerCase()!==p.toLowerCase())throw Error('Ruta externa '+p)
 process.env[name]=p
}
process.env.NEXT_TELEMETRY_DISABLED='1'
