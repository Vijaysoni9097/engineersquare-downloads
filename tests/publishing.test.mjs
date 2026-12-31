import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {publishRelease} from '../scripts/publish-release.mjs';
import {SOURCE_REPOSITORIES} from '../lib/catalogue.mjs';

async function fixture(productId = 'hisabpro') {
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'es-publishing-'));
 const sourceCommit='a'.repeat(40),files=[];
 const name=productId==='kavora'?'Kavora':'HisabPro',macExtension=productId==='kavora'?'dmg':'zip';
 for(const [platform,architecture,fileName] of [['windows','x64',name+'.exe'],['macos','arm64',name+'.'+macExtension]]){
  const bytes=Buffer.from(platform);await fs.writeFile(path.join(directory,fileName),bytes);
  files.push({platform,architecture,fileName,version:'1.0.4',bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
 }
 return {directory,sourceCommit,manifest:{productId,sourceCommit,version:'1.0.4',files}};
}
function server({failMac=false,newerSource=false,starter=false,mismatch=false,productId='hisabpro'}={}) {
 const calls=[],assets=starter?[{id:99,name:'HisabPro.exe',state:'starter',size:7,digest:null}]:mismatch?[{id:99,name:'HisabPro.exe',state:'uploaded',size:10,digest:'sha256:'+('0'.repeat(64))}]:[];let release;
 const json=(status,data)=>({status,ok:status>=200&&status<300,json:async()=>structuredClone(data)});
 const fetcher=async(input,options={})=>{
  const url=new URL(input),method=options.method||'GET';calls.push(method+' '+url.pathname);
  if(url.pathname.includes('/actions/runs/12/jobs'))return json(200,{jobs:['Build and verify windows','Build and verify macos','Verify complete Windows and Mac pair'].map(name=>({name,conclusion:'success'}))});
  if(url.pathname.includes('/actions/runs/12'))return json(200,{head_sha:'a'.repeat(40),head_branch:'main',event:'push',repository:{full_name:SOURCE_REPOSITORIES[productId]},html_url:`https://github.com/${SOURCE_REPOSITORIES[productId]}/actions/runs/12`,run_started_at:'2026-12-01T12:00:00Z'});
  if(url.pathname.endsWith('/branches/main'))return json(200,{commit:{sha:(newerSource?'b':'a').repeat(40)}});
  if(url.pathname.includes('/releases/tags/'))return json(404,{});
  if(url.pathname.endsWith('/releases')&&method==='GET')return json(200,[]);
  if(url.pathname.endsWith('/releases')&&method==='POST'){
   release={...JSON.parse(options.body),id:1,created_at:'2026-12-01T12:10:00Z',upload_url:'https://uploads.github.com/repos/Vijaysoni9097/engineersquare-downloads/releases/1/assets{?name}',assets,html_url:'https://github.com/Vijaysoni9097/engineersquare-downloads/releases/tag/untagged-123'};return json(201,release);
  }
  if(url.pathname.endsWith('/assets')&&method==='GET')return json(200,assets);
  if(url.pathname.endsWith('/releases/assets/99')&&method==='DELETE'){assets.splice(assets.findIndex(a=>a.id===99),1);return {status:204,ok:true};}
  if(url.hostname==='uploads.github.com'){
   const name=url.searchParams.get('name'),parts=[];
   if(Buffer.isBuffer(options.body))parts.push(options.body);else for await(const chunk of options.body)parts.push(chunk);
   if(failMac&&/\.(zip|dmg)$/.test(name))return json(500,{message:'Temporary upload failure'});
   const bytes=Buffer.concat(parts),asset={name,size:bytes.length,state:'uploaded',digest:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex'),browser_download_url:`https://github.com/Vijaysoni9097/engineersquare-downloads/releases/download/untagged-123/${name}`};assets.push(asset);return json(201,asset);
  }
  if(url.pathname.endsWith('/releases/1')&&method==='PATCH'){
   release.draft=false;release.html_url=`https://github.com/Vijaysoni9097/engineersquare-downloads/releases/tag/${release.tag_name}`;
   for(const a of assets)a.browser_download_url=a.browser_download_url.replace('untagged-123',release.tag_name);
   return json(200,release);
  }
  if(url.pathname.endsWith('/releases/1'))return json(200,release);
  if(url.pathname.endsWith(`/contents/catalogue/${productId}.json`))return method==='GET'?json(404,{}):json(200,{commit:{sha:'c'.repeat(40)}});
  throw Error('Unexpected request '+method+' '+input);
 };
 return {fetcher,calls,assets};
}
test('publishes only after both assets are verified and the draft is public',async()=>{
 const f=await fixture(),s=server();
 try{
  const result=await publishRelease({...f,productId:'hisabpro',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher});
  assert.equal(result.files.length,2);assert.equal(s.assets.length,4);
  const published=s.calls.findIndex(c=>c.startsWith('PATCH ')&&c.endsWith('/releases/1'));
  const promoted=s.calls.findIndex(c=>c.startsWith('PUT ')&&c.endsWith('/catalogue/hisabpro.json'));
  assert.ok(published>=0&&promoted>published);
  assert.ok(result.files.every(f=>!f.url.includes('untagged-')));
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});
test('a partial failed upload never publishes or changes the current catalogue',async()=>{
 const f=await fixture(),s=server({failMac:true});
 try{
  await assert.rejects(publishRelease({...f,productId:'hisabpro',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher}),/upload failed/);
  assert.equal(s.calls.some(c=>c.startsWith('PATCH ')||c.startsWith('PUT ')),false);
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});
test('a source commit superseded during the build cannot start publication',async()=>{
 const f=await fixture(),s=server({newerSource:true});
 try{
  const result=await publishRelease({...f,productId:'hisabpro',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher});
  assert.equal(result.skipped,true);assert.equal(s.calls.some(c=>c.startsWith('POST ')||c.startsWith('PUT ')),false);
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});
test('recovers an unfinished draft starter with no completed checksum',async()=>{
 const f=await fixture(),s=server({starter:true});
 try{
  const result=await publishRelease({...f,productId:'hisabpro',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher});
  assert.equal(result.files.length,2);assert.equal(s.calls.filter(c=>c.startsWith('DELETE ')).length,1);assert.equal(s.assets.length,4);
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});
test('never removes or overwrites an existing nonempty mismatched asset',async()=>{
 const f=await fixture(),s=server({mismatch:true});
 try{
  await assert.rejects(publishRelease({...f,productId:'hisabpro',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher}),/differs/);
  assert.equal(s.calls.some(c=>c.startsWith('DELETE ')||c.startsWith('PUT ')),false);
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});

test('publishes a Kavora Windows and DMG pair to only the Kavora catalogue',async()=>{
 const f=await fixture('kavora'),s=server({productId:'kavora'});
 try{
  const result=await publishRelease({...f,productId:'kavora',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher});
  assert.equal(result.productId,'kavora');
  assert.equal(result.files.length,2);
  assert.ok(result.files.some(file=>file.platform==='macos'&&file.url.endsWith('.dmg')));
  assert.ok(result.files.every(file=>file.buildUrl==='https://github.com/vijaysoni9097-stack/RestraERP/actions/runs/12'));
  assert.equal(s.calls.filter(call=>call.startsWith('PUT ')).length,1);
  assert.ok(s.calls.some(call=>call.startsWith('PUT ')&&call.endsWith('/catalogue/kavora.json')));
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});
test('a failed Kavora upload preserves current downloads',async()=>{
 const f=await fixture('kavora'),s=server({productId:'kavora',failMac:true});
 try{
  await assert.rejects(publishRelease({...f,productId:'kavora',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher}),/upload failed/);
  assert.equal(s.calls.some(call=>call.startsWith('PATCH ')||call.startsWith('PUT ')),false);
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});
test('a superseded Kavora build cannot replace current downloads',async()=>{
 const f=await fixture('kavora'),s=server({productId:'kavora',newerSource:true});
 try{
  const result=await publishRelease({...f,productId:'kavora',sourceToken:'source-test',token:'downloads-test',sourceRunId:'12',sourceBranch:'main',fetcher:s.fetcher});
  assert.equal(result.skipped,true);
  assert.equal(s.calls.some(call=>call.startsWith('POST ')||call.startsWith('PUT ')),false);
 }finally{await fs.rm(f.directory,{recursive:true,force:true});}
});
