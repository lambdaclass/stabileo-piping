import { checkRules,planStations, type SeatSite } from "./bypass-rack.ts";
import type { Witness } from "./bypass-clearance.ts";
import { sizedBypass, reducerReadings } from "./bypass-reducers.ts";
import { routeSchedules } from "./bypass-cost.ts";
import {checkRackBatch, checkRouteRack, type RackCheck, type RouteStudy} from "./bypass-structure.ts";
import { engine, toWasmNetwork } from "./engine.ts";
import { bypass, corridor, type BypassOptions, type Direction } from "./bypass.ts";
import { summarizeSize, type StudyRow } from "./pipe-study.ts";
import { fingerprint } from "./offline/snapshot.ts";
import { execute_command_json, pipe_metal_area_m2 } from "./wasm/piping_wasm.js";
import type { PipingNetwork, Vec3 } from "./types.ts";

export interface StationSearch {
  dn:number;
  direction:Direction;
  available:number[];
  distinct:number[];
  considered:number[];
  missing:number[];
  layouts:number;
  schedules:number;
  compared:number;
}

export interface RouteRow {
  direction?: Direction;
  dn:number;
  radius?:number;
  reducers?: ReturnType<typeof reducerReadings>;
  rests: number;
  offset: number;
  secondOffset?: number;
  sites: SeatSite[];
  closest?: Witness;
  path: Vec3[];
  addedRestNodes: number[];
  runIds: number[];
  schedule?: string;
  result: StudyRow;
  rackCheck?: RackCheck;
}

self.onmessage = async ({data}: MessageEvent<{net:PipingNetwork; ids:number[]; options:BypassOptions; requestedSchedules:string[];study?:RouteStudy}>) => {
  const { net, ids, options, requestedSchedules, study } = data;
  try {
    const { version } = await engine.init();
    const { directions, chain, path } = corridor(net,ids,options);
    for (const e of chain) if (!pipe_metal_area_m2(e.kind.dn,e.kind.schedule))
      throw Error("No exact catalogue section for E" + e.id + ".");
    const base = (await engine.evaluate(net)).bundle;
    const current = summarizeSize(base);
    current.networkSha256 = await fingerprint(JSON.stringify(net));
    const originalDn=chain[0].kind.dn;
    const rows: RouteRow[] = [{path,dn:originalDn,runIds:ids,addedRestNodes:[],rests:0,offset:0,sites:[],result:current}];
    function screen(network:PipingNetwork,row:RouteRow) {
      if (!study) return;
      if (!options.rack) throw Error("Missing rack geometry.");
      const wire=toWasmNetwork(network);
      row.rackCheck=checkRouteRack(study,options.rack,network,row.addedRestNodes,row.sites,(conditionId,input)=>{
        const reply=JSON.parse(execute_command_json(JSON.stringify({
          command:"reviewRackCoupling",network:wire,conditionId,study:input
        })));
        if (reply.status!=="ok") throw Error(conditionId+" · "+(reply.message??"Rack solve failed."));
        return reply.data;
      });
    }
    screen(net,rows[0]);
    const rejected: string[] = [];
    const maxRests=options.rests ? options.maxRests??2 : 0;
    const rules=options.stations??{limit:4,required:[],excluded:[]};
    checkRules(rules,maxRests);
    if (options.stations && !options.rack) throw Error("Missing rack geometry.");
    const searches:StationSearch[]=[];
    const scheduleList=routeSchedules(chain.map(e=>e.kind.schedule),requestedSchedules);
    for (const dn of new Set([originalDn,...options.diameters??[]])) {
      const schedules=scheduleList.filter(s=>{
        const missing=chain.find(e=>!pipe_metal_area_m2(dn,s??e.kind.schedule));
        if (!missing) return true;
        rejected.push("No exact catalogue section for DN"+dn+" Sch "+(s??missing.kind.schedule)+".");
        return false;
      });
      if (!schedules.length) continue;
      for (const direction of directions) {
        const prefix="DN "+dn+" · "+direction;
        let search:StationSearch|undefined;
        const choices:{rests:number;sites:SeatSite[]}[]=[{rests:0,sites:[]}];
        for (const {rests,sites} of choices) {
          try {
            const draft=bypass(net,ids,direction,options,rests,sites,dn);
            const {offset, conflicts, radius}=draft;
            if (conflicts.length) {
              rejected.push(prefix+" · "+conflicts.join(", "));
              if (!rests) break;
              continue;
            }
            if (!rests && maxRests) {
              if (options.rack) {
                const {missing,distinct,pool,choices:groups}=planStations(draft.available,maxRests,rules);
                const members=(sites:SeatSite[])=>sites.map(s=>s.member);
                search={dn,direction,available:members(draft.available),distinct:members(distinct),
                  considered:members(pool),missing,layouts:groups.length,schedules:schedules.length,compared:0};
                searches.push(search);
                if (missing.length) {
                  rejected.push(prefix+" · Required beam absent or coincident: M"+missing.join(", M"));
                  break;
                }
                if (!pool.length) rejected.push(prefix+" · No eligible beam below the horizontal leg.");
                if (distinct.length>pool.length) rejected.push(prefix+" · Sampled "+pool.length+" of "+distinct.length+" stations.");
                for (const group of groups) if (group.length) choices.push({rests:group.length,sites:group});
                if (rules.required.length) continue; // geometry probe only, no zero-rest proposal
              } else {
                for (let n=1;n<=maxRests;n++) choices.push({rests:n,sites:[]});
              }
            }
            for (const schedule of schedules) {
              const label=prefix+" · "+(sites.length?"M"+sites.map(s=>s.member).join(" + M"):rests+" new rests")+" · "+(schedule?"Sch "+schedule:"current wall");
              self.postMessage({progress:label+" · "+(rows.length-1)+" compared"});
              try {
                const network=sizedBypass(draft,schedule);
                const solved=(await engine.evaluate(network)).bundle;
                const result=summarizeSize(solved);
                result.networkSha256=await fingerprint(JSON.stringify(network));
                if (solved.evaluation.stress.warnings.some(w=>/bend radius.*ignored|insufficient tangent length|falling back to straight corner/i.test(w)))
                  throw Error("The solver omitted a bend. Review tangent lengths and restraints.");
                const reducers=reducerReadings(draft,solved);
                if (reducers) result.review.push("Reducer stresses use default junction geometry. Verify fittings, welds, line class and rating.");
                else if (dn!==originalDn) result.review.push("Confirm terminal sizes, line class and pressure rating. Existing bend radii retained.");
                const row={dn,reducers,radius,path:draft.path,runIds:draft.runIds,addedRestNodes:draft.supports,direction,rests,
                  offset,secondOffset:draft.secondOffset,sites,closest:draft.closest,schedule,result};
                screen(network,row);
                rows.push(row);
                if (search) search.compared++;
              } catch (error) {
                rejected.push(label+" · "+String(error));
              }
            }
          } catch (error) {
            rejected.push(prefix+" · "+rests+" rests · "+String(error));
            if (!rests || String(error).includes("No horizontal leg")) break;
          }
        }
      }
    }
    if (study) checkRackBatch(rows);
    self.postMessage({version,rows,rejected,searches});
  } catch (error) { self.postMessage({error:String(error)}); }
};
