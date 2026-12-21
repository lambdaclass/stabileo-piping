import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {open,save,download} from '../../web/tests/workbench.mjs';
test('receiver package can load and both exported files reproduce the matching and differences over the UI',async t=>{
 const page=await open(t);
 const temp=mkdtempSync(join(tmpdir(),'piping-exchange-'));
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const path=join(temp,'example')+'/';
 execFileSync(process.execPath,[fileURLToPath(new URL('./receiver-sample.mjs',import.meta.url)),path]);
 const read=f=>JSON.parse(readFileSync(path+f,'utf8'));
 const net=read('project.json').network;
 await page.setInputFiles('#file-upload',{name:'empty.pcf',mimeType:'text/plain',buffer:Buffer.from('UNITS-BORE MM\nUNITS-CO-ORDS MM\nPIPELINE-REFERENCE FIRST\nPIPE\n    END-POINT 0 0 0 100\n    END-POINT 1000 0 0 100\n')});
 await page.waitForFunction(()=>document.querySelector('#network-title').textContent==='FIRST');
 await page.setInputFiles('#file-upload',path+'project.json');
 await page.waitForFunction(name=>document.querySelector('#network-title').textContent===name,net.name);
 await page.waitForSelector('#btn-export-md:enabled',{state:'attached'});
 assert.equal((await save(page)).network.edges.length,17);
 await page.click('#tab-button-issues');
 await page.click('#btn-import-audit');
 const d=page.locator('#import-audit');
 for (const fmt of ['pcf','cii']){
  const expected=read(fmt+'-internal.json');
  await d.getByLabel('Return model file').setInputFiles(path+'two-pumps.'+fmt);
  await d.locator('#ia-origin').filter({hasText:'two-pumps.'+fmt}).waitFor();
  const {receivedFile:r}=JSON.parse(await download(page,()=>d.getByRole('button',{name:'Export all JSON'}).click()));
  assert.equal(r.fileSha256,expected.fileSha256);
  assert.deepEqual(r.edgePairs,expected.edgePairs);
  // Field order may differ after the workbench normalizes the saved project.
  const ordered=rows=>rows.sort((a,b)=>[a.source,a.returned,a.field].join().localeCompare([b.source,b.returned,b.field].join()));
  assert.deepEqual(ordered(r.changes),ordered(expected.changes));
 }
});
