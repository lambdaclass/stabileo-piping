export interface RackBalance {
  centreM:number[];
  diagonalM:number;
  applied:number[];
  reactions:number[];
  residual:number[];
}

export function checkBalance(b:RackBalance,max:number,name:string) {
  const vector=(a:number[],n:number)=>Array.isArray(a) && a.length===n && a.every(Number.isFinite);
  if (!b || !vector(b.centreM,3) || !Number.isFinite(b.diagonalM) || b.diagonalM<=0 ||
      ![b.applied,b.reactions,b.residual].every(v=>vector(v,6)) ||
      b.residual.some((v,i)=>Math.abs(v-(b.applied[i]+b.reactions[i]))>
        1e-13*Math.max(1,Math.abs(b.applied[i]),Math.abs(b.reactions[i]))) ||
      b.residual.some((v,i)=>Math.abs(v)/(i<3?1:b.diagonalM)>max+1e-12*Math.max(1,max)))
    throw Error("Invalid deformed rack balance for "+name+".");
}

function signed(v:number,places:number) {
  const rounded=Number(v.toFixed(places));
  return (rounded>0?"+":"")+(rounded||0).toFixed(places);
}

export function showBalance(root:HTMLElement,caseKey:string,b:RackBalance) {
  const host=root.querySelector<HTMLElement>("[data-equilibrium]")!;
  host.innerHTML=`<details data-wrench hidden><summary></summary>
      <div class="sx-scroll"><table aria-label="Rack equilibrium in rack axes">
        <thead><tr><th>Rack axes</th><th>Applied</th><th>Reactions</th><th>Sum</th><th>|Sum| · kN equiv.</th></tr></thead>
        <tbody></tbody></table></div><p></p></details>`;
  const detail=host.querySelector<HTMLDetailsElement>("[data-wrench]")!;
  detail.hidden=false;
  const labels=["Fx","Fy","Fz","Mx","My","Mz"];
  const scaled=b.residual.map((v,i)=>Math.abs(v)/(i<3?1:b.diagonalM));
  const peak=scaled.indexOf(Math.max(...scaled));
  const unit=(i:number)=>i<3?" kN":" kN·m";
  const exp=(v:number)=>(v>0?"+":"")+v.toExponential(4);
  detail.querySelector("summary")!.textContent="Rack equilibrium · "+caseKey+
    (scaled[peak] ? " · Largest scaled component "+labels[peak]+" "+exp(b.residual[peak])+unit(peak) : " · Zero imbalance");
  const tbody=detail.querySelector("tbody")!;
  labels.forEach((label,i)=>{
    const row=tbody.insertRow();
    row.insertCell().textContent=label+" ·"+unit(i);
    for(const v of [b.applied[i],b.reactions[i]]) row.insertCell().textContent=signed(v,7);
    const sum=row.insertCell();
    sum.textContent=exp(b.residual[i]);
    row.insertCell().textContent=scaled[i].toExponential(4);
    if(i===peak && scaled[i]) sum.style.fontWeight="bold";
  });
  detail.querySelector("p")!.textContent="Rack axes · Moments about the displaced bounding-box centre ["+
    b.centreM.map(v=>v.toFixed(5)).join(", ")+"] m. Equivalent forces divide moment sums by the displaced diagonal "+
    b.diagonalM.toFixed(5)+" m. The equation residual above measures convergence separately.";
}
