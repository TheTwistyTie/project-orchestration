const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");

function inside(base, target) {
  const rel = path.relative(base, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

// The renderer supplies an identity and expected path, never the authority to trash a path.
function inspect(state, input, sandbox) {
  const db = new DatabaseSync(path.join(state, "statev2.sqlite"), {readOnly:true});
  try {
    db.exec("PRAGMA busy_timeout=2500");
    const project = db.prepare("SELECT workspace_root AS root,title FROM projection_projects WHERE project_id=? AND deleted_at IS NULL").get(input.id);
    if (!project || project.root !== input.root || input.environmentId !== fs.readFileSync(path.join(state,"environment-id"),"utf8").trim())
      throw Error("The local project changed. Refresh Projects and try again.");
    const root = project.root;
    const parent = path.dirname(root);
    const managed = path.join(path.dirname(state), "projects");
    const owned = path.relative(parent, managed) === "" || path.relative(parent, sandbox) === "";
    const user = os.homedir();
    const privateRoots = [state, sandbox, path.join(user,"AppData"), process.env.LOCALAPPDATA, process.env.APPDATA,
      process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramData,
      ...[".t3",".ssh",".git",".codex",".claude"].map(name=>path.join(user,name))].filter(Boolean);
    const protectedPaths = [user, managed, process.execPath, ...privateRoots,
      ...["Desktop","Documents","Downloads","Pictures","Videos","Music","OneDrive"].map(name=>path.join(user,name))];
    if (!path.isAbsolute(root) || root !== path.resolve(root) || root.startsWith("\\") ||
        /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(root) ||
        path.dirname(parent) === parent || protectedPaths.some(p=>inside(root,p)) ||
        (!owned && privateRoots.some(p=>inside(p,root))))
      throw Error("This folder is protected or redirected. Use Remove project to keep its files.");
    const stat = fs.lstatSync(root,{bigint:true,throwIfNoEntry:false});
    if (!stat && !owned) throw Error("Folder unavailable. Use Remove project to remove only the entry.");
    if (stat && (stat.isSymbolicLink() || path.relative(fs.realpathSync.native(root),root) !== ""))
      throw Error("This folder is protected or redirected. Use Remove project to keep its files.");
    if (stat && (!stat.isDirectory() || path.basename(root).startsWith(".") ||
        (fs.existsSync(path.join(root,".git")) && !fs.lstatSync(path.join(root,".git")).isDirectory()) ||
        fs.existsSync(path.join(root,".git","worktrees"))))
      throw Error("Choose a regular project folder without linked worktrees.");
    for (const other of db.prepare("SELECT workspace_root AS root FROM projection_projects WHERE project_id<>? AND deleted_at IS NULL").all(input.id)) {
      const actual = fs.existsSync(other.root) ? fs.realpathSync.native(other.root) : other.root;
      if (inside(root,actual) || inside(actual,root)) throw Error("Another Pilot project overlaps this folder. Remove the shared entry first.");
    }
    const busy = db.prepare(`SELECT 1 FROM orchestration_v2_projection_threads t
      WHERE t.project_id=? AND t.deleted_at IS NULL AND
      (json_extract(t.payload_json,'$.pendingRestriction') IS NOT NULL OR EXISTS
      (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id
       AND r.status IN ('queued','preparing','starting','running','waiting'))) LIMIT 1`).get(input.id);
    if (busy) throw Object.assign(Error("Finish or stop active and queued work before deleting this project. Leaving the dashboard does not stop agents. If you just pressed Stop, wait for shutdown and try again."),{code:"PROJECT_BUSY"});
    const linked = db.prepare(`SELECT 1 FROM project_ownership_members m JOIN project_ownership o USING(logical_id)
      WHERE m.project_id=? AND (json_array_length(o.record,'$.members')>1 OR json_extract(o.record,'$.pending') IS NOT NULL)`).get(input.id);
    if (linked) throw Error("Resolve the linked workspaces or pending transfer first.");
    return {root,owned,missing:!stat,identity:stat ? stat.dev+":"+stat.ino : null};
  } finally {db.close();}
}

async function recycle(state, input, sandbox, confirm, trash) {
  // Wait only before confirmation. Work appearing after confirmation must abort deletion.
  const deadline = performance.now() + 3000;
  let before;
  while (!before) {
    try { before = inspect(state,input,sandbox); }
    catch (error) {
      if (error.code !== "PROJECT_BUSY" || performance.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve,250));
    }
  }
  if (!await confirm(before)) return false;
  for (const delay of [0, 300, 900, 1800]) {
    if (delay) await new Promise(resolve => setTimeout(resolve,delay));
    const after = inspect(state,input,sandbox);
    if (before.identity !== after.identity) throw Error("The folder changed during confirmation.");
    if (after.missing) return true;
    try {
      await trash(after.root);
      if (fs.lstatSync(after.root,{throwIfNoEntry:false})) throw Error("The folder is still present.");
      return true;
    } catch (cause) {
      const transient = ["EBUSY","EPERM","EACCES"].includes(cause.code) ||
        (!cause.code && /^(failed to move|failed to trash|unable to move)/i.test(cause.message) && !/cancel/i.test(cause.message));
      if (delay === 1800 || !transient)
        throw Error("Windows could not recycle this folder. Close terminals, editors or previews using it, then retry. " + cause.message,{cause});
    }
  }
}

function install(state,sandbox) {
  const {ipcMain, BrowserWindow, dialog, shell} = require("electron");
  let busy = false;
  ipcMain.handle("pilot:recycle-project",async (event,input)=>{
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (busy) throw Error("A deletion dialog is already open. Finish or cancel it first.");
    if (!owner || event.senderFrame !== event.sender.mainFrame || !event.sender.getURL().startsWith("t3code://app/")) throw Error("Open the local Pilot window to delete a project.");
    busy=true;
    try {
      return await recycle(state,input,sandbox,async ({root,owned,missing})=>{
        if (missing) {
          const choice = await dialog.showMessageBox(owner,{
            type:"warning",buttons:["Cancel","Remove project and threads"],defaultId:0,cancelId:0,noLink:true,
            message:"This project folder is already missing.",
            detail:root+"\n\nRemove the remaining Pilot entry and its threads? No files will be moved."
          });
          return choice.response===1;
        }
        if (!owned) {
          const picked = await dialog.showOpenDialog(owner,{title:"Select the original project folder to confirm deletion",defaultPath:path.dirname(root),properties:["openDirectory"]});
          if (picked.canceled || picked.filePaths.length!==1 || path.relative(picked.filePaths[0],root)!=="") return false;
        }
        const response = await dialog.showMessageBox(owner,{
          type:"warning",buttons:["Cancel","Delete project and files"],defaultId:0,cancelId:0,noLink:true,
          message:"Move this entire folder to the Recycle Bin?",
          detail:root+"\n\nIncludes source files, unsaved Git changes, local history and every subfolder. Other apps using these files will lose access. Pilot will also remove the project and its threads. Restoring files will not restore threads."
        });
        return response.response===1;
      },root=>shell.trashItem(root));
    } catch (error) {
      try { fs.appendFileSync(path.join(state,"logs","project-recycle.log"),JSON.stringify({
        at:new Date().toISOString(),code:error.cause?.code ?? error.code,reason:error.message
      })+"\n"); } catch {}
      throw error;
    } finally {busy=false;}
  });
}
module.exports={install,recycle};
