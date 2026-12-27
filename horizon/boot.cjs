const {app}=require("electron");
const path=require("node:path"),fs=require("node:fs");
const home=path.join(app.getPath("appData"),"HorizonStudio","pilot-i","state");
for(const key of Object.keys(process.env)) if(/^(T3CODE_(HOME|HOST|PORT|LOCAL_PILOT|PILOT_PAIRING|DESKTOP_DEV_SERVER_URL)|VITE_DEV_SERVER_URL)$/.test(key)) delete process.env[key];
Object.assign(process.env,{T3CODE_HOME:home,T3CODE_DISABLE_AUTO_UPDATE:"1",T3CODE_DESKTOP_KEEP_OTHER_DEV_APPS:"1",T3CODE_DESKTOP_APP_USER_MODEL_ID:"io.thetwistytie.horizonstudio"});
app.setName("Horizon Studio");
const data=path.join(app.getPath("appData"),"Horizon Studio");
fs.mkdirSync(data,{recursive:true});app.setPath("userData",data);app.setPath("sessionData",data);
if(!app.requestSingleInstanceLock())app.quit();
else {
 const state=path.join(home,"userdata");fs.mkdirSync(state,{recursive:true});
 const client=path.join(state,"client-settings.json");
 if(!fs.existsSync(client))fs.writeFileSync(client,JSON.stringify({projectDashboardEnabled:true,onboardingCompletedAt:new Date().toISOString(),labsWarningAccepted:true,githubStarPromptDismissed:true}),{flag:"wx"});
 if(process.platform==="win32")require("./recycle.cjs").install(state,path.join(home,"projects"));
 require("./apps/desktop/dist-electron/boot.cjs");
 app.whenReady().then(()=>require("./connection.cjs").start(state));
}
