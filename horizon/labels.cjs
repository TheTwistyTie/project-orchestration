const fs=require("node:fs"),path=require("node:path"),acorn=require(process.argv[3]);
const root=path.resolve(process.argv[2],"apps");
let total=0;
for(const name of fs.readdirSync(root,{recursive:true})){
 if(!/\.[cm]?js$/.test(name)||name.includes("node_modules"))continue;
 const file=path.join(root,name),s=fs.readFileSync(file,"utf8");
 if(!/\bT3\b/.test(s))continue;
 let end=0,out="";
 for(const token of acorn.tokenizer(s,{ecmaVersion:"latest",sourceType:"module",allowHashBang:true})){
  if(!["string","template"].includes(token.type.label))continue;
  const text=s.slice(token.start,token.end);
  if(!/\bT3\b/.test(text)||text.includes("T3 Tools Inc"))continue;
  const changed=text.replace(/\bT3\b/g,"Horizon Studio").replaceAll("Horizon Studio Studio","Horizon Studio");
  out+=s.slice(end,token.start)+changed;end=token.end;total++;
 }
 if(end)fs.writeFileSync(file,out+s.slice(end));
}
console.log("Rebranded labels",total)
