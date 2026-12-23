import sys,shutil,json
from pathlib import Path
repo=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2]).resolve()
desktop,server=repo/'apps/desktop',repo/'apps/server'
copied={}
def package(name,start,consumer,optional=False):
    for parent in (start,*start.parents):
        src=parent/"node_modules"/name
        if (src/"package.json").is_file():
            break
        if parent==repo:
            if optional or name=="@base-org/account": return
            if name.startswith("@") and "clerk-js" in str(start):
                print("Omitted upstream Clerk dependency",name)
                return
            raise FileNotFoundError(name+" from "+str(start))
    else: raise FileNotFoundError(name)
    src=src.resolve()
    dest=app/"node_modules"/name
    if dest in copied and copied[dest]!=src:
        dest=consumer/"node_modules"/name
    if dest in copied:
        if copied[dest]!=src: raise ValueError("Dependency conflict "+name)
        return
    copied[dest]=src
    shutil.copytree(src,dest,ignore=shutil.ignore_patterns("node_modules",".git","*.map"))
    meta=json.loads((src/"package.json").read_text("utf8"))
    for dep in set(meta.get("dependencies",{}))|set(meta.get("optionalDependencies",{}))|(set(meta.get("peerDependencies",{})) & {"react","react-dom"}):
        package(dep,src,dest,dep not in meta.get("dependencies",{}) or dep in meta.get("optionalDependencies",{}))
for project in (desktop,server):
    meta=json.loads((project/"package.json").read_text("utf8"))
    for dep in meta["dependencies"]:
        if dep in {"electron","@effect/platform-node"} or dep.startswith("@t3tools/"): continue
        if project==desktop or dep.startswith(("@cursor/","@anthropic-ai/","@ff-labs/","@yuuang/","@breezystack/")) or dep in {"koffi","ffi-rs","node-pty","onnxruntime-node","playwright-core","speech-rule-engine","transcribe-cpp","undici","zod","effect"}:
            package(dep,project,app/project.relative_to(repo))
