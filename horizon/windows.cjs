const fs=require('node:fs'),R=require('../node_modules/.pnpm/resedit@1.7.2/node_modules/resedit');
const file=process.argv[2],exe=R.NtExecutable.from(fs.readFileSync(file),{ignoreCert:true}),res=R.NtExecutableResource.from(exe);
const group=res.entries.find(e=>e.type===14);
R.Resource.IconGroupEntry.replaceIconsForResource(res.entries,group.id,group.lang,R.Data.IconFile.from(fs.readFileSync('horizon/icon.ico')).icons.map(i=>i.data));
const vi=R.Resource.VersionInfo.fromEntries(res.entries)[0];
vi.setFileVersion(0,2,0,10,1033);vi.setProductVersion(0,2,0,10,1033);
for(const lang of vi.getAllLanguagesForStringValues())vi.setStringValues(lang,{ProductName:'Horizon Studio',FileDescription:'Horizon Studio',OriginalFilename:'Horizon Studio.exe',InternalName:'Horizon Studio',CompanyName:'TheTwistyTie'});
vi.outputToResourceEntries(res.entries);res.outputResource(exe);fs.writeFileSync(file,Buffer.from(exe.generate()));
