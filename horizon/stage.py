from pathlib import Path
import shutil,re,json
root=Path.cwd()
app=root.parent/'hz-stage3'
app.mkdir()
for component,out in [('desktop','dist-electron'),('server','dist'),('web','dist')]:
 dest=app/'apps'/component/out if component!='web' else app/'apps/server/dist/client'
 shutil.copytree(root/'apps'/component/out,dest,ignore=shutil.ignore_patterns('*.map','.vite'))
for name in ['boot.cjs','recycle.cjs','connection.cjs','connection-worker.cjs']:shutil.copyfile(root/'horizon'/name,app/name)
shutil.copyfile('LICENSE',app/'LICENSE')
shutil.copytree('third-party-licenses',app/'third-party-licenses')
(app/'package.json').write_text(json.dumps(dict(name='horizon-studio',productName='Horizon Studio',main='boot.cjs',version='0.2.0-beta.12')))
def replace(p,a,b):
 s=p.read_text('utf8');assert s.count(a)==1,a;p.write_text(s.replace(a,b),'utf8')
d=app/'apps/desktop/dist-electron'
main=d/'main.cjs'
replace(main,'electron.app.setAsDefaultProtocolClient(options.renderer.scheme);','void 0;')
replace(main,'if (!environment.isPackaged || (yield* exists(firstLaunchMarker))) return;', 'return;')
replace(main,'if (!environment.isPackaged) return yield* fail("The t3 command needs an installed app.");','return yield* fail("Global CLI installation is disabled in Horizon Studio.");')
for cmd in ['uninstall','addToPath']:
 start='const '+cmd+' = gen(function* () {'
 replace(main,start,start+' return yield* fail("Global CLI changes are disabled in Horizon Studio.");')
replace(main,'const V1_PROFILE_NAMES = ["Horizon Studio (Alpha)", "t3code"];','const V1_PROFILE_NAMES = [];')
bridge='electron.contextBridge.exposeInMainWorld("desktopBridge", {'
replace(d/'preload.cjs',bridge,bridge+'...(process.platform==="win32"?{recycleProject: input => electron.ipcRenderer.invoke("pilot:recycle-project", input)}:{}),')
replace(d/'compileCache.cjs','"t3code", "compile-cache"','"HorizonStudio", "compile-cache"')
for p in app.rglob('*'):
 if p.suffix not in ('.js','.mjs','.cjs','.html','.webmanifest','.json','.css'):continue
 s=p.read_text('utf8')
 t=s.replace("T3 Code","Horizon Studio").replace("T3 Connect","Remote access").replace("T3 Chat","Chat").replace("T3-Code","Horizon-Studio").replace("T3 Tools","Horizon Studio").replace("pingdotgg/t3code","TheTwistyTie/project-orchestration").replace("https://t3.codes/download","https://github.com/TheTwistyTie/project-orchestration/releases").replace('com.t3tools.T3Code','io.thetwistytie.horizonstudio')
 if p.name=='recycle.cjs':t=t.replace('Pilot','Horizon Studio')
 if t!=s:p.write_text(t,'utf8')
