const fs=require('node:fs');
const sharp=require('../node_modules/.pnpm/'+fs.readdirSync('node_modules/.pnpm').find(n=>n.startsWith('sharp@'))+'/node_modules/sharp');
(async()=>{
const png=size=>sharp('horizon/icon.svg').resize(size).png().toBuffer();
for(const [size,path] of [[1024,'horizon/icon.png'],[180,'apps/web/public/apple-touch-icon.png'],[180,'assets/prod/t3-black-web-apple-touch-180.png'],[16,'apps/web/public/favicon-16x16.png'],[32,'apps/web/public/favicon-32x32.png'],[192,'apps/web/public/icon-192x192.png'],[512,'apps/web/public/icon-512x512.png']])fs.writeFileSync(path,await png(size));
const sizes=[16,32,48,64,128,256],header=Buffer.alloc(6+16*sizes.length),parts=[header];header[2]=1;header[4]=sizes.length;
let off=header.length;
for(const [i,size] of sizes.entries()){const data=await png(size),p=6+i*16;header[p]=header[p+1]=size%256;header[p+4]=1;header[p+6]=32;header.writeUInt32LE(data.length,p+8);header.writeUInt32LE(off,p+12);off+=data.length;parts.push(data)}
for(const path of ['horizon/icon.ico','apps/web/public/favicon.ico'])fs.writeFileSync(path,Buffer.concat(parts));
})();
