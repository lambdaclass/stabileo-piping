// Run with the path to a local copy of the independent viewer's unmodified
// parser. Only the public example leaves Stabileo's serializer. No network.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {initSync,execute_command_json,load_example_bundle_json} from '../../web/src/wasm/piping_wasm.js';
const {PcfParser}=await import(pathToFileURL(process.argv[2]));
initSync({module:readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm',import.meta.url))});
const {network}=JSON.parse(load_example_bundle_json('pump-to-vessel')).data;
const result=JSON.parse(execute_command_json(JSON.stringify({command:'exportPcf',network})));
assert.equal(result.status,'ok');
const file=result.data.pcf;
const read=new PcfParser().parse(file);
const key=(type,points)=>[type,...points.flatMap(({position:{x,y,z},bore})=>[x,y,z,bore])];
const supported=['PIPE','ELBOW','TEE','VALVE'];
const actual=read.components.filter(c=>supported.includes(c.type)).map(c=>key(c.type,c.endPoints));
const expected=[];
for (const part of file.split(/\r?\n(?=\S)/)){
  const [name,...lines]=part.split(/\r?\n/);
  if(supported.includes(name)){
    const points=lines.filter(l=>l.trim().startsWith('END-POINT ')).map(l=>l.trim().split(/\s+/).slice(1,5).map(Number));
    assert.equal(points.length,2);
    expected.push([name,...points.flat()]);
  }
}
assert.deepEqual(actual,expected);
assert.equal(expected.filter(([type])=>type==='PIPE').length,14);
assert.equal(expected.filter(([type])=>type==='VALVE').length,1);
assert.equal(expected.filter(([type])=>type==='ELBOW').length,6);
assert.equal(expected.filter(([type])=>type==='TEE').length,1);
assert.equal(file.match(/^MISC-COMPONENT\s*$/gm)?.length,2);
console.log('22 two-end records matched, including coordinates and bores. MISC-COMPONENT pumps are outside this reader.');
