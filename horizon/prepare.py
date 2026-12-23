"""Run from a clean release checkout before compiling the Horizon Studio desktop."""
from pathlib import Path
import subprocess,re
def edit(p,a,b):
 p=Path(p);s=p.read_text('utf8');assert a in s,(p,a);p.write_text(s.replace(a,b),'utf8')
for name in subprocess.check_output(['git','ls-files','apps/web/src','apps/desktop/src','apps/server/src','packages/shared/src','apps/web/index.html','apps/web/public/manifest.webmanifest'],text=True).splitlines():
 p=Path(name)
 if p.suffix not in ('.ts','.tsx','.html','.webmanifest') or '.test.' in name:continue
 s=p.read_text('utf8')
 t=s.replace('T3 Code','Horizon Studio').replace('T3 Connect','Remote access').replace('T3 Chat Pro','Pro').replace('T3 Chat','Chat').replace('com.t3tools.t3code','io.thetwistytie.horizonstudio').replace('github.com/pingdotgg/t3code','github.com/TheTwistyTie/project-orchestration').replace('github.com/t3-oss/t3code','github.com/TheTwistyTie/project-orchestration').replace('>T3<','>Horizon<').replace('aria-label="T3"','aria-label="Horizon Studio"')
 if s!=t:p.write_text(t,'utf8')
w='apps/web/src/components/'
edit(w+'sidebar/SidebarChrome.tsx','{"Code"}','{"Horizon Studio"}')
edit(w+'ui/standalone-page.tsx','>Code</span>','>Horizon Studio</span>')
p=Path(w+'T3Wordmark.tsx')
p.write_text(p.read_text().split('    <svg')[0]+'''    <svg {...props} viewBox="0 0 32 28" xmlns="http://www.w3.org/2000/svg">
      <path d="M4 12a12 12 0 0 1 24 0Z" fill="#ffab68" />
      <path d="M0 14h32v3H0zM4 19h24v3H4zM10 24h12v3H10z" fill="#54bde7" />
    </svg>
  );
}
''')
d='apps/desktop/src/app/'
edit(d+'DesktopUserData.ts','"t3code-v2"','"Horizon Studio"')
edit(d+'DesktopEnvironment.ts','input.isPackaged && input.platform === "win32"','false')
edit(d+'DesktopEnvironment.ts','displayName: `${APP_BASE_NAME} (${stageLabel})`','displayName: APP_BASE_NAME')
edit(d+'DesktopApp.ts','DEFAULT_DESKTOP_BACKEND_PORT = 3773','DEFAULT_DESKTOP_BACKEND_PORT = 29473')
edit('apps/server/src/project/LocalPilot.ts','T3-Improvements','HorizonStudio')
subprocess.run(['node','horizon/icons.cjs'],check=True)
edit('apps/web/vite.config.ts','T3 Code','Horizon Studio')
