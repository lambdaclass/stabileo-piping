import test from "node:test";
import assert from "node:assert/strict";
import { shoeSheet } from "../src/shoe-sheet.ts";

const input = {
  project: "Cooling water", nodeId: 3, nodeName: "WEST", positionM: [-1.25, 0, 4.05],
  tag: "SH-03", name: "Sliding shoe", revision: "B", maker: "Project", model: "Web and pad",
  modified: true, dn: 100, rotationDeg: -90,
  mm: { od: 114.3, length: 300, width: 170, height: 100, base: 12, web: 8, pad: 6, weld: 5 },
};

test("A3 shoe drawing identifies the installed detail, dimensions and review limits", () => {
  const svg = shoeSheet(input);
  for (const label of ['width="420mm"', 'height="297mm"', "FOR REVIEW · DO NOT SCALE", "Cooling water",
    "SH-03", "N3  ·  WEST", "DN 100", "MODIFIED", "REVISION", ">B<", "Web and pad", "-1.25 m", "0 m",
    "4.05 m", "-90° from +X toward +Y", "Ø 114.3  OD", "L  300", "B  170", "H  100", "12 mm", "8 mm",
    "6 mm", "5 mm", "45° each side", "Continuous · both sides of web", "materials", "pad-to-pipe",
    "capacity", "receiving steel"]) assert.ok(svg.includes(label),label);
  assert.doesNotMatch(svg,/approval|approved|allowable|tolerance|reaction|\bkN\b|NaN|Infinity|undefined/i);
  assert.doesNotMatch(shoeSheet({...input,modified:false}),/MODIFIED/);
});

const close = (a,b) => assert.ok(Math.abs(a-b)<1e-7, a+" versus "+b);
const attr = (element,name) => Number(element.match(new RegExp(' '+name+'="([^"]+)"'))[1]);

test("dimensions of both views follow the declared geometry at one scale", () => {
  for (const mm of [input.mm, {...input.mm,od:168.3,height:130,length:900}, {...input.mm,width:480}]) {
    const svg = shoeSheet({...input,mm});
    const section = svg.split('<g data-view="section">')[1].split('<g data-view="elevation">')[0];
    const elevation = svg.split('<g data-view="elevation">')[1].split('</g>')[0];
    const pipe = section.match(/<circle [^>]+>/)[0];
    const scale = 2*attr(pipe,"r")/mm.od;
    const [across,along] = [section,elevation].map(view=>view.match(/<rect [^>]+fill="#9ab6c6"[^>]+>/)[0]);
    close(attr(across,"width")/scale,mm.width);
    close(attr(along,"width")/scale,mm.length);
    close(attr(across,"height")/scale,mm.base);
    close(attr(across,"y"),attr(along,"y"));
    const bottom = attr(across,"y")+attr(across,"height");
    close((bottom-attr(pipe,"cy")-attr(pipe,"r"))/scale,mm.height);
    const pad = elevation.match(/<rect [^>]+fill="#89c7c4"[^>]+>/)[0];
    close((attr(pad,"y")+attr(pad,"height")-attr(pipe,"cy"))/scale,mm.od/2+mm.pad);
    const seams = elevation.match(/<rect [^>]+fill="#dc8c4d"[^>]+>/g);
    assert.equal(seams.length,2);
    close(attr(seams[1],"height")/scale,mm.weld);
  }
});

test("long labels stay bounded and project text cannot inject markup", () => {
  const bad = '<script>alert("test")</script> & \u0000\ud800\u202e';
  const long = "WW".repeat(80)+"\u{1f30e}";
  const svg = shoeSheet({...input,tag:bad,project:long,name:long,nodeName:long,maker:bad,revision:long});
  assert.doesNotMatch(svg,/<script|[\x00\ud800\u202e]/u);
  assert.match(svg,/&lt;script&gt;alert\(&quot;test&quot;\)&lt;\/script&gt; &amp;/);
  assert.ok(svg.includes(long));
  assert.match(svg,/…<\/text>/);
  assert.doesNotMatch(svg,/<text [^>]*>[^<]*W{65}/);
});

test("missing, nonfinite or inconsistent values withhold the drawing", () => {
  for (const key of Object.keys(input.mm)) for (const bad of [undefined,0,-1,NaN,Infinity,"1"]) {
    assert.throws(()=>shoeSheet({...input,mm:{...input.mm,[key]:bad}}));
  }
  for (const change of [{rotationDeg:NaN},{dn:Infinity},{nodeId:1.5},{positionM:[1,2]},
    {positionM:[0,0,-Infinity]},{tag:" "},{mm:{...input.mm,height:28}},{mm:{...input.mm,width:17}}])
    assert.throws(()=>shoeSheet({...input,...change}));
});
