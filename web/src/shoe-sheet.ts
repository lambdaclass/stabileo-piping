/** Drawing inputs only. Elevations refer to the pipe centre, never to the steel. */
export interface ShoeSheetInput {
  project: string;
  nodeId: number;
  nodeName: string;
  positionM: [number, number, number];
  tag: string;
  name: string;
  revision: string;
  maker: string;
  model: string;
  modified: boolean;
  dn: number;
  rotationDeg: number;
  mm: Record<string, number>;
}

const ink = "#183548", muted = "#536d7e", teal = "#006f72", gold = "#a54b14", edge = "#aac0c9";
const xml = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufffe\uffff\ud800-\udfff]/gu, "\ufffd")
  .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");

// Bound the printed fields. Keep the complete identifiers in the SVG description.
function fit(value: string, width: number, size: number) {
  let used = 0, out = "";
  for (const c of value) {
    used += size * (/[a-ln-vx-z0-9 .,:/()-]/.test(c) ? .63 : /[A-Z]/.test(c) && !/[MW]/.test(c) ? .81 : 1.1);
    if (used + size > width) return out + "…";
    out += c;
  }
  return out;
}

/** A3 landscape, both orthographic projections use the same drawing units per mm. */
export function shoeSheet(data: ShoeSheetInput): string {
  const {project,nodeId,nodeName,positionM,tag,name,revision,maker,model,modified,dn,rotationDeg,mm} = data;
  if (![project,nodeName,tag,name,revision,maker,model].every(v => typeof v === "string") ||
      !tag.trim() || !name.trim() || !revision.trim() || typeof modified !== "boolean" ||
      !Number.isSafeInteger(nodeId) || nodeId < 0 || !Number.isSafeInteger(dn) || dn <= 0 ||
      !Array.isArray(positionM) || positionM.length !== 3 ||
      ![...positionM,rotationDeg].every(Number.isFinite)) throw Error("Invalid shoe identification or location.");
  const {od,length,width,height,base,web,pad,weld} = mm ?? {};
  if (![od,length,width,height,base,web,pad,weld].every(v => Number.isFinite(v) && v > 0) ||
      height <= base + pad + 2*weld || web + 2*weld > width || web + 2*weld >= Math.SQRT1_2 * (od + 2*pad))
    throw Error("Invalid shoe dimensions. Check the base, web and pad.");

  const out = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 1680 1188" role="img" font-family="Arial, sans-serif">',
    `<title>${xml(tag)} · Pipe shoe · N${nodeId} · Rev ${xml(revision)}</title>`,
    `<desc>${xml([project, nodeName, name, maker, model, revision].join(" / "))} · FOR REVIEW · DO NOT SCALE</desc>`,
  ];
  const text = (x:number,y:number,s:string,size=18,color=ink,weight=400,anchor="start",max=Infinity,full=false) => {
    const label = fit(s,max,size);
    const adjust = full && label!==s ? ` textLength="${max}" lengthAdjust="spacingAndGlyphs"` : "";
    out.push(`<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}"${adjust}>${xml(full ? s : label)}</text>`);
  };
  const rect = (x:number,y:number,w:number,h:number,fill:string,stroke="none",sw=1.5) =>
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`);
  const path = (d:string,stroke=ink,fill="none",sw=1.5,dash="") =>
    out.push(`<path d="${d}" stroke="${stroke}" fill="${fill}" stroke-width="${sw}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`);
  const line = (x:number,y:number,u:number,v:number,color=edge,sw=1.2,dash="") =>
    path(`M${x} ${y} L${u} ${v}`,color,"none",sw,dash);
  const circle = (x:number,y:number,r:number,fill:string,stroke:string,sw=1.5) =>
    out.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`);
  const key = (x:number,y:number,n:number) => {
    const color = n===4 ? gold : teal;
    circle(x,y,15,color,color);
    text(x,y+6,String(n),17,"white",700,"middle");
  };
  const dimension = (x1:number,x2:number,y:number,from:number,label:string) => {
    const dir = y < from ? -1 : 1;
    for (const x of [x1,x2]) line(x,from+dir*5,x,y+dir*8,muted,1);
    const inside = x2-x1 >= 36, arrow = inside ? 12 : -12;
    line(x1-(inside?0:23),y,x2+(inside?0:23),y,teal);
    for (const [x,a] of [[x1,arrow],[x2,-arrow]]) path(`M${x} ${y} l${a} -3 v6 Z`,"none",teal);
    text((x1+x2)/2,y-10,label,20,teal,700,"middle",350,true);
  };

  const scale = Math.min(420/(od+height),450/Math.max(od,width,Math.SQRT2*(od/2+pad)),600/length);
  const r = od*scale/2, R = r+pad*scale, b = base*scale, w = web*scale/2, f = weld*scale;
  const a = width*scale/2, l = length*scale/2;
  const x = 386, side = 1204, top = 469-(od+height)*scale/2;
  const cy = top+r, belly = cy+r, bottom = belly+height*scale, z = bottom-b;
  const root = cy+R, q = Math.SQRT1_2;
  if (![scale,r,R,b,w,f,a,l,top,cy,belly,bottom,z,root].every(Number.isFinite) || scale <= 0 || root >= z)
    throw Error("Shoe dimensions cannot be drawn.");

  rect(0,0,1680,1188,"white");
  rect(24,24,1632,1140,"white",ink,2);
  rect(24,24,1632,8,teal);
  text(50,66,"STABILEO   /   PIPING     •     PIPE SHOE",17,teal,700);
  text(48,117,tag,39,ink,700,"start",624);
  text(700,66,"PROJECT",15,muted,700);
  text(700,109,project || "—",23,ink,700,"start",490);
  rect(1210,49,422,40,"#fff1df");
  text(1421,76,"FOR REVIEW · DO NOT SCALE",20,gold,700,"middle");
  text(1421,119,"A3   /   DIMENSIONS IN mm   /   1 OF 1",16,muted,700,"middle");
  line(24,146,1656,146,ink,2);
  line(764,146,764,790);
  text(50,183,"01    TRANSVERSE SECTION",20,ink,700);
  text(738,183,`DN ${dn}`,18,teal,700,"end");
  text(792,183,"02    SIDE ELEVATION",20,ink,700);
  text(1630,183,"ALONG PIPE AXIS  →",16,muted,700,"end");

  // End view. The web follows the outside of the 90° pad at its top edge.
  out.push('<g data-view="section">');
  circle(x,cy,r,"#f4f7fa",muted,2);
  path(`M${x-r*q} ${cy+r*q} A${r} ${r} 0 0 0 ${x+r*q} ${cy+r*q} L${x+R*q} ${cy+R*q} A${R} ${R} 0 0 1 ${x-R*q} ${cy+R*q} Z`,ink,"#89c7c4",2);
  const joint = cy+Math.sqrt(R*R-w*w), toe = cy+Math.sqrt(R*R-(w+f)**2);
  path(`M${x-w} ${z} V${joint} A${R} ${R} 0 0 0 ${x+w} ${joint} V${z} Z`,ink,"#b6cad5");
  rect(x-a,z,2*a,b,"#9ab6c6",ink,2);
  for (const sign of [-1,1]) {
    const start = x+sign*w;
    path(`M${start} ${z} h${sign*f} l${-sign*f} ${-f} Z`,gold,"#dc8c4d",1);
    path(`M${start} ${joint} A${R} ${R} 0 0 ${sign>0?0:1} ${start+sign*f} ${toe} L${start} ${joint+f} Z`,gold,"#dc8c4d",1);
  }
  line(x-r-18,cy,x+r+18,cy,muted,1,"15 4 3 4");
  line(x,top-12,x,bottom+10,muted,1,"15 4 3 4");
  if (r >= 52) {
    const rad = .57*r;
    path(`M${x-r*q} ${cy+r*q} L${x} ${cy} L${x+r*q} ${cy+r*q}`,teal,"none",1);
    path(`M${x-rad*q} ${cy+rad*q} A${rad} ${rad} 0 0 0 ${x+rad*q} ${cy+rad*q}`,teal);
    rect(x-19,cy+.76*r-12,38,22,"#f4f7fa");
    text(x,cy+.76*r+5,"90°",16,teal,700,"middle");
  }
  dimension(x-r,x+r,top-37,cy,`Ø ${od}  OD`);
  dimension(x-a,x+a,bottom+52,bottom,`B  ${width}`);
  // Height is from the bare pipe underside to the bottom face of the shoe.
  const hx = 680, short = bottom-belly < 35, tip = short ? -12 : 12;
  line(x,belly,hx+8,belly,muted,1,"5 3");
  line(x+a+5,bottom,hx+8,bottom,muted,1);
  line(hx,belly-(short?22:0),hx,bottom+(short?22:0),teal);
  for (const [y,d] of [[belly,tip],[bottom,-tip]]) path(`M${hx} ${y} l-3 ${d} h6 Z`,"none",teal);
  out.push(`<g transform="translate(${hx+28} ${(belly+bottom)/2}) rotate(-90)">`);
  text(0,0,`H  ${height}`,20,teal,700,"middle",205,true);
  out.push("</g>");
  const middle = (root+z)/2;
  const marks = [[x-R*.58,cy+R*Math.sqrt(1-.58**2),Math.min(cy+R*.815-24,middle-60)],
    [x-w,middle,middle],[x-a,z+b/2,Math.max(z+b/2,middle+60)]];
  marks.forEach(([u,v,y],i) => {
    path(`M99 ${y} H130 L${u} ${v}`,teal);
    circle(u,v,3,teal,teal);
    key(82,y,i+1);
  });
  out.push("</g>");

  // Longitudinal projection. Pipe breaks are symbolic, the three shoe parts share the same length.
  out.push('<g data-view="elevation">');
  const left = side-l, right = side+l;
  rect(left-42,top,2*l+84,2*r,"#f4f7fa");
  for (const y of [top,belly]) line(left-42,y,right+42,y,muted,2);
  for (const u of [left-42,right+42]) line(u,top,u,belly,muted,1.4,"6 5");
  line(left-56,cy,right+56,cy,muted,1,"15 4 3 4");
  rect(left,joint,2*l,z-joint,"#c2d3dd",ink);
  rect(left,cy+r*q,2*l,R-r*q,"#89c7c4",ink,2);
  line(left,belly,right,belly,muted,1,"6 5");
  rect(left,z,2*l,b,"#9ab6c6",ink,2);
  rect(left,toe,2*l,joint+f-toe,"#dc8c4d",gold,1);
  rect(left,z-f,2*l,f,"#dc8c4d",gold,1);
  line(side,top-12,side,bottom+10,muted,1,"15 4 3 4");
  dimension(left,right,bottom+52,bottom,`L  ${length}`);
  const wy = z-f/2, wx = right-Math.min(l,6);
  path(`M${wx} ${wy} L1560 ${wy+32} H1582`,gold);
  circle(wx,wy,3,gold,gold);
  key(1599,wy+32,4);
  out.push("</g>");

  rect(25,790,1630,112,"#edf5f6");
  line(24,790,1656,790,ink,1.7);
  const parts: [string,number,string][] = [
    ["SADDLE PAD",pad,"90° wrap · 45° each side"],
    ["CENTRED WEB",web,"Vertical · full length"],
    ["BASE PLATE",base,"H from bare pipe to underside"],
    ["FILLET LEG",weld,"Continuous · both sides of web"],
  ];
  parts.forEach(([title,v,note],i) => {
    const u=58+400*i;
    if (i) line(u-34,808,u-34,886);
    key(u,830,i+1);
    text(u+28,837,title,17,ink,700);
    text(u+339,837,v+" mm",20,i===3?gold:teal,700,"end",165,true);
    text(u+28,873,note,17,muted);
  });
  line(24,902,1656,902,ink,1.7);
  line(610,902,610,1164);
  line(1100,902,1100,1164);
  text(50,941,"DETAIL   /   "+(modified ? "MODIFIED" : "AS ENTERED"),17,teal,700);
  text(50,980,name,23,ink,700,"start",535);
  for (const [i,value] of [maker,model,revision].entries()) {
    text(50,1030+47*i,["MAKER","MODEL","REVISION"][i],15,muted,700);
    text(170,1030+47*i,value || "—",19,ink,600,"start",412);
  }
  text(636,941,"PIPE CENTRE   /   GLOBAL XYZ",17,teal,700);
  text(636,980,`N${nodeId}`+(nodeName ? "  ·  "+nodeName : ""),22,ink,700,"start",436);
  positionM.forEach((v,i)=>{
    text(636,1019+i*29,"XYZ"[i],16,muted,700);
    text(674,1019+i*29,v+" m",18,ink,500);
  });
  text(636,1124,"AZIMUTH",15,muted,700);
  text(748,1124,rotationDeg+"° from +X toward +Y",18,ink,600,"start",330,true);
  text(1127,941,"PROJECT DETAILS REQUIRED",17,teal,700);
  for (const [i,s] of [
    "Specify materials and the pad-to-pipe connection.",
    "Verify capacity and the receiving steel.",
    "Detail the bearing surface and insulation cutback.",
    "Web fillets run along the pad and the base plate.",
    "L applies to the pad, web and base plate.",
  ].entries()) text(1127,982+36*i,s,18,i<3?ink:muted);
  out.push("</svg>");
  return out.join("\n");
}
