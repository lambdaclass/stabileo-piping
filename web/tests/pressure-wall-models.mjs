import {readFileSync} from "node:fs";

// Keep one inlet anchor. Each new node has one incoming DN150 Sch 40 pipe.
function build(name, populate) {
  const net=JSON.parse(readFileSync(new URL("../../docs/examples/pressure-tee.json", import.meta.url))).network;
  const [inlet, junction, outlet]=net.nodes;
  const [pipe]=net.edges;
  net.name=name;
  net.nodes=[inlet];
  net.edges=[];
  populate((from,position,friction,consumer=false)=>{
    const id=net.nodes.length+1;
    const support=friction==null ? {kind:"free"} : {kind:"rest",friction};
    const hydraulic=consumer ? outlet.hydraulic : junction.hydraulic;
    net.nodes.push({...junction,id,name:"N"+id,position,support,hydraulic});
    net.edges.push({...pipe,id:id-1,from,to:id,name:"E"+(id-1)});
    return id;
  });
  return net;
}

export function line(runs, rests, inclined=false, extra=0) {
  return build("Straight DN150", add=>{
    let distance=0;
    const theta=inclined ? .03 : 0;
    for(let i=1; i<=runs; i++) {
      // Each rest contributes six local elements including the inlet boundary.
      // Stay half a cell away from ceil() discontinuities.
      const cells=(inclined ? (i%3 ? 11 : 12) : 6) + (i===1 ? extra : 0);
      distance+=(cells-.5)*.1683/(inclined ? 16 : 4);
      const seat=Math.floor(i*rests/runs)>Math.floor((i-1)*rests/runs);
      add(i,[distance*Math.cos(theta),0,distance*Math.sin(theta)],seat ? .25 : null,i===runs);
    }
  });
}

export function header(rests, mu=.25) {
  return build("Alternating rigid tees", add=>{
    let prev=1;
    for(let i=1;i<=rests;i++) {
      const last=i===rests;
      prev=add(prev,[i*.24,0,0],last ? mu : null,last);
      if(!last) add(prev,[i*.24,i%2 ? -.24 : .24,0],mu,true);
    }
  });
}

/** Reproducible long report with 321 points and four temperature conditions. */
export function reportLine() {
  const network = line(320, 8);
  for (let i = network.conditions.length; i < 4; i++) network.conditions.push({
    ...network.conditions[0], id: "S" + i, name: "Step " + i, temperatureC: 21 + 10*i, pressurePa: 100000 + i*20000,
  });
  return network;
}
