import { mkdir, cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';
await rm('dist',{recursive:true,force:true});
await mkdir('dist/.openai',{recursive:true});
await cp('.openai/hosting.json','dist/.openai/hosting.json');
await cp('drizzle','dist/.openai/drizzle',{recursive:true});
await build({entryPoints:['worker.mjs'],bundle:true,platform:'node',format:'esm',target:'node22',outfile:'dist/server/index.js'});
