import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { PipingViewer3D } from "./viewer3d.ts";
import type { PipingNetwork } from "./types.ts";
import { stationPanel, type WavePipe, type Probe } from "./wave-stations.ts";
import { pickStation } from "./wave-pick.ts";
import "./wave-playback.css";

const cold = new THREE.Color("#1676f6"), zero = new THREE.Color("#cad7dd"), hot = new THREE.Color("#ef481b");
const number = (n: number) => String(Number(n.toPrecision(6)));
const signed = (n: number) => (n > 0 ? "+" : "") + number(n);

// Associate each part of the drawn pipe path with the nearest retained MOC
// station. Split at both station midpoints and geometric corners. No values
// are invented at bends or between samples, even on an irregular export grid.
function stationPath(points: THREE.Vector3[], fractions: number[], origin: THREE.Vector3) {
  const distance = [0];
  for (let i = 1; i < points.length; i++) distance.push(distance[i - 1] + points[i].distanceTo(points[i - 1]));
  const length = distance[distance.length - 1];
  const positions: number[] = [];
  const stations: number[] = [];
  let j = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let i = 1; i < points.length; i++) {
    const start = distance[i - 1], end = distance[i];
    if (start === end) continue;
    a.copy(points[i - 1]).sub(origin);
    for (;;) {
      const boundary = j + 1 === fractions.length ? Infinity : length * (fractions[j] + fractions[j + 1]) / 2;
      const t = (Math.min(boundary, end) - start) / (end - start);
      b.lerpVectors(points[i - 1], points[i], t).sub(origin);
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
      stations.push(j);
      if (boundary <= end) j++;
      if (boundary >= end) break;
      a.copy(b);
    }
  }
  const at = (fraction: number) => {
    const d = fraction * length;
    const i = distance.findIndex((v, k) => k > 0 && v >= d && v > distance[k - 1]);
    if (i < 0) return points[0].clone();
    return new THREE.Vector3().lerpVectors(points[i - 1], points[i], (d - distance[i - 1]) / (distance[i] - distance[i - 1]));
  };
  return { positions, stations, at, points, distance };
}

function waveLayer(scene: THREE.Scene, viewer: PipingViewer3D, pipes: WavePipe[], limit: number) {
  const origin = new THREE.Vector3();
  const paths = pipes.map(pipe => viewer.runPath(pipe.edgeId)?.points);
  if (paths.some(points => !points)) return;
  origin.copy(paths[0]![0]);
  const runs = pipes.map((pipe, i) => ({
    pipe, ...stationPath(paths[i]!, pipe.fractions, origin), visible: true, offset: 0,
  }));
  // One draw call for all lines. Retain precision in large plant coordinates.
  const values = runs.reduce((n, run) => n + run.positions.length, 0);
  const positions = new Float32Array(values), colors = new Float32Array(values);
  const geometry = new LineSegmentsGeometry().setPositions(positions).setColors(colors);
  const material = new LineMaterial({
    linewidth: 7, vertexColors: true, depthTest: false, depthWrite: false,
    transparent: true, toneMapped: false,
  });
  const line = new LineSegments2(geometry, material);
  line.position.copy(origin);
  line.frustumCulled = false;
  line.renderOrder = 1000;
  const marks = ["A","B"].map((label,i) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const context = canvas.getContext("2d")!;
    context.lineWidth = 8;
    context.strokeStyle = "#fff";
    context.fillStyle = i ? "#b8470e" : "#1559bb";
    context.beginPath();
    context.arc(48,48,42,0,Math.PI*2);
    context.fill();
    context.stroke();
    context.fillStyle = "#fff";
    context.font = "bold 54px sans-serif";
    context.textAlign = "center";
    context.fillText(label,48,67);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const mark = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]),
      new THREE.PointsMaterial({ map, size: 23, sizeAttenuation: false, transparent: true, depthTest: false, depthWrite: false, toneMapped:false }));
    mark.renderOrder = 1001+i;
    return mark;
  });
  scene.add(line, ...marks);
  let frame = -1;
  const color = new THREE.Color();
  return {
    runs,
    draw(index: number, probes: Probe[], hidden: Set<number>, isolated: Set<string> | null) {
      let changed = frame === -1;
      for (const run of runs) {
        const id = run.pipe.edgeId;
        const visible = !hidden.has(id) && (!isolated || isolated.has("edge:" + id));
        if (visible !== run.visible) changed = true;
        run.visible = visible;
      }
      marks.forEach((mark,i) => {
        const point = probes[i];
        mark.visible = !!point && runs[point.pipe].visible;
        if (mark.visible) mark.position.copy(runs[point.pipe].at(pipes[point.pipe].fractions[point.station]));
      });
      if (changed) {
        let offset = 0;
        for (const run of runs) if (run.visible) {
          positions.set(run.positions, offset);
          run.offset = offset;
          offset += run.positions.length;
        }
        geometry.instanceCount = offset / 6;
        geometry.getAttribute("instanceStart").needsUpdate = true;
      }
      if (!changed && frame === index) return;
      frame = index;
      for (const run of runs) if (run.visible) {
        const samples = run.pipe.deltaHeadM[index];
        let offset = run.offset;
        for (const j of run.stations) {
          const value = samples[j];
          color.copy(zero).lerp(value < 0 ? cold : hot, limit > 0 ? Math.abs(value) / limit : 0);
          color.toArray(colors, offset);
          color.toArray(colors, offset + 3);
          offset += 6;
        }
      }
      geometry.getAttribute("instanceColorStart").needsUpdate = true;
    },
    dispose() {
      scene.remove(line, ...marks);
      geometry.dispose(); material.dispose();
      for (const mark of marks) {
        mark.material.map?.dispose();
        mark.geometry.dispose(); mark.material.dispose();
      }
    },
  };
}

export interface WavePlayback {
  update(now: number, hidden: Set<number>, isolated: Set<string> | null): void;
  dispose(): void;
  placing(): boolean;
  cancelPick(): void;
  leave(): void;
  point(event: PointerEvent, camera: THREE.Camera, commit: boolean, contains: (v: THREE.Vector3) => boolean): void;
  waveLegend(): { title: string; items: {label: string; color: string}[] };
}

export function waveControls(out: HTMLElement, data: unknown, viewer: PipingViewer3D, network: PipingNetwork,
  download: (name: string, content: string, mime: string) => void, prepare: () => void) {
  const { historyTimesS: times, waveProfile } = data as {historyTimesS: number[]; waveProfile?: {pipes: WavePipe[]}};
  const pipes = waveProfile?.pipes;
  if (!pipes?.length || times.length < 2) return;
  const last = times.length - 1;
  let peak = 0, peakPipe = 0, peakStation = 0, peakFrame = 0;
  for (const [i, pipe] of pipes.entries()) {
    for (const [k, row] of pipe.deltaHeadM.entries()) {
      for (let j = 0; j < row.length; j++) {
        if (Math.abs(row[j]) > peak) {
          peak = Math.abs(row[j]); peakPipe = i; peakStation = j; peakFrame = k;
        }
      }
    }
  }
  const root = document.createElement("div");
  root.className = "wave-review";
  root.innerHTML = `<div class="wave-overview"><button class="btn btn-primary" type="button">View wave in 3D</button>
    <span></span></div><div class="wave-inspect" hidden>
    </div>`;
  out.firstElementChild?.after(root);
  const toggle = root.querySelector("button")!;
  const info = root.querySelector("span")!;
  const panel = root.querySelector<HTMLElement>(".wave-inspect")!;
  const peakId = pipes[peakPipe].edgeId;
  info.textContent = peak === 0 ? "No change in recorded head." :
    `Largest sampled |ΔH| ${number(peak)} m · E${peakId} at ${number(times[peakFrame])} s`;
  toggle.onclick = () => {
    if (!panel.hidden) return viewer.clearMode();
    prepare();
    viewer.playMode((scene): WavePlayback | undefined => {
      const layer = waveLayer(scene, viewer, pipes, peak);
      if (!layer) {
        info.textContent = "A sampled pipe has no drawable path. Review its geometry and catalog.";
        return;
      }
      const bar = document.createElement("div");
      bar.className = "wave-bar";
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", "Water hammer playback");
      bar.innerHTML = `<div class="wave-scale"><strong>ΔH · m</strong><span></span><i></i><span></span></div>
        <div class="wave-place"><button type="button" aria-pressed="false">Pick A</button><button type="button" aria-pressed="false">Pick B</button></div>
        <button type="button" aria-label="Previous wave sample">‹</button>
        <button type="button" class="wave-play" title="Replay the full record in 12 seconds">Play</button>
        <button type="button" aria-label="Next wave sample">›</button>
        <input type="range" min="0" step="1" aria-label="Wave time" />
        <output></output><button type="button" class="wave-peak" title="Largest recorded absolute change in head">Peak</button>
        <button type="button" aria-label="Close wave playback">×</button>`;
      const [pickA, pickB, prev, play, next, toPeak, close] = bar.querySelectorAll("button");
      const slider = bar.querySelector("input")!;
      slider.max = String(last);
      const time = bar.querySelector("output")!;
      const [low, high] = bar.querySelectorAll("span");
      low.textContent = signed(-peak);
      high.textContent = signed(peak);
      bar.querySelector("i")!.hidden = peak === 0;
      const stage = document.getElementById("viewport-stage")!;
      stage.closest(".model-frame")!.after(bar);
      let frame = peakFrame;
      let started: number | undefined;
      const pause = () => { started = undefined; play.textContent = "Play"; };
      const show = (i: number) => {
        frame = i;
        slider.value = String(i);
        time.textContent = `${number(times[i])} s · ${i + 1}/${times.length}`;
        slider.setAttribute("aria-valuetext", time.textContent);
        prev.disabled = i === 0; next.disabled = i === last;
        stations.show(i);
      };
      const seek = (i: number) => { pause(); show(i); };
      const stations = stationPanel(panel, pipes, times, network, peak, {pipe:peakPipe, station:peakStation}, seek, download);
      const prompt = document.createElement("div");
      prompt.className = "wave-prompt";
      prompt.hidden = true;
      const ring = document.createElement("div");
      ring.className = "wave-snap";
      ring.hidden = true;
      stage.append(prompt,ring);
      let placing: "A" | "B" | undefined;
      const leave = () => {
        ring.hidden = true;
        prompt.textContent = placing ? "Pick " + placing + " · Click a pipe · Esc to cancel" : "";
      };
      const arm = (id?: "A" | "B") => {
        placing = id;
        if (id) {
          pause();
          viewer.measure.setActive(false);
        }
        stage.classList.toggle("wave-placing", !!id);
        prompt.hidden = !id;
        prompt.dataset.probe = ring.dataset.probe = id ?? "";
        pickA.setAttribute("aria-pressed", String(id === "A"));
        pickB.setAttribute("aria-pressed", String(id === "B"));
        leave();
      };
      pickA.onclick = () => arm(placing === "A" ? undefined : "A");
      pickB.onclick = () => arm(placing === "B" ? undefined : "B");
      slider.oninput = () => seek(slider.valueAsNumber);
      prev.onclick = () => seek(frame - 1);
      next.onclick = () => seek(frame + 1);
      close.onclick = () => viewer.clearMode();
      toPeak.onclick = () => { seek(peakFrame); stations.inspect(peakPipe, peakStation); };
      play.onclick = () => {
        if (started !== undefined) return pause();
        if (frame === last || frame === peakFrame) show(0);
        started = performance.now() - times[frame] / times[last] * 12000;
        play.textContent = "Pause";
      };
      panel.hidden = false;
      toggle.textContent = "Hide wave";
      show(peakFrame);
      root.scrollIntoView({ block: "nearest" });
      return {
        placing: () => !!placing,
        cancelPick: () => arm(),
        leave,
        point(event,camera,commit,contains) {
          if (!placing) return;
          const rect = stage.getBoundingClientRect();
          const pick = pickStation(layer.runs,camera,rect.width,rect.height,
            event.clientX-rect.left,event.clientY-rect.top,contains);
          if (!pick) return leave();
          const pipe = pipes[pick.pipe], f = pipe.fractions[pick.station];
          const pos = layer.runs[pick.pipe].at(f);
          if (!contains(pos) || Math.abs(pos.project(camera).z)>1) return leave();
          if (commit) {
            pause();
            stations.inspect(pick.pipe,pick.station,placing);
            arm();
            return;
          }
          ring.hidden = false;
          ring.style.left = (1+pos.x)*50+"%";
          ring.style.top = (1-pos.y)*50+"%";
          prompt.textContent = "Pick "+placing+" · E"+pipe.edgeId+" · "+number(100*f)+"% · ΔH "+signed(pipe.deltaHeadM[frame][pick.station])+" m";
        },
        waveLegend: () => ({
          title: `Water hammer · ΔH (m) at ${number(times[frame])} s`,
          items: peak > 0 ? [{label:low.textContent!,color:"#1676f6"}, {label:"0",color:"#cad7dd"}, {label:high.textContent!,color:"#ef481b"}]
            : [{label:"0",color:"#cad7dd"}],
        }),
        update(now, hidden, isolated) {
          if (started !== undefined) {
            const t = (now - started) / 12000 * times[last];
            let index = frame;
            while (index < last && times[index+1] <= t) index++;
            if (frame !== index) show(index);
            if (index === last) pause();
          }
          if (placing && viewer.measure.active) arm();
          layer.draw(frame, stations.points(), hidden, isolated);
        },
        dispose() {
          arm();
          ring.remove();
          prompt.remove();
          bar.remove();
          panel.hidden = true;
          toggle.textContent = "View wave in 3D";
          panel.replaceChildren();
          layer.dispose();
        },
      };
    });
  };
}
