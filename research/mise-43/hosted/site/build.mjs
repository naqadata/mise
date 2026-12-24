// Build this research Site independently of the production relay.
import { createRequire } from 'node:module';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=dirname(fileURLToPath(import.meta.url));
const repo=resolve(root,'../../../..');
const require=createRequire(resolve(repo,'relay/package.json'));
const {build}=require('esbuild');
const out=resolve(root,'dist');
await rm(out,{recursive:true,force:true});
await mkdir(resolve(out,'.openai'),{recursive:true});
await cp(resolve(root,'.openai/hosting.json'),resolve(out,'.openai/hosting.json'));
await cp(resolve(root,'drizzle'),resolve(out,'.openai/drizzle'),{recursive:true});
await build({entryPoints:[resolve(root,'worker.mjs')],bundle:true,platform:'node',format:'esm',target:'node22',outfile:resolve(out,'server/index.js')});
