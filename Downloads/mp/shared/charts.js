// ============================================================
//  shared/charts.js  —  LifeSave Visualization Engine v2
//  Pure SVG charts, zero dependencies.
// ============================================================

export const BLOOD_COLORS = {
  "A+":"#C8102E","A-":"#E05070","B+":"#2962FF","B-":"#6699FF",
  "O+":"#1A7A4A","O-":"#44BB88","AB+":"#B85C00","AB-":"#DDAA55"
};
const PAL = ["#C8102E","#2962FF","#1A7A4A","#B85C00","#7B2FBE","#0097A7","#E65100","#37474F"];

function fmt(n){ return (!n&&n!==0)||isNaN(n)?"0":n>=1000?(n/1000).toFixed(1)+"k":String(n); }
function clamp(v,lo,hi){ return Math.max(lo,Math.min(hi,v)); }
function lerp(a,b,t){ return a+(b-a)*t; }
function uid(){ return Math.random().toString(36).slice(2,8); }
function cw(el,fb=460){ return Math.max(el.getBoundingClientRect().width||el.offsetWidth||fb,180); }

// ════════════════════════════════════════════════════════════
//  1. STACKED BAR
// ════════════════════════════════════════════════════════════
export function renderStackedBar(container, data, opts={}) {
  if (!container||!data?.length) return;
  const { height=200 } = opts;
  const W=cw(container), PL=44,PR=12,PT=20,PB=38;
  const cH=height-PT-PB, n=data.length;
  const gap=Math.max(8,Math.floor((W-PL-PR)/(n*3)));
  const barW=Math.max(14,Math.floor((W-PL-PR-gap*(n+1))/n));
  const maxTot=Math.max(...data.map(d=>d.segments.reduce((s,x)=>s+(x.value||0),0)),1);
  const id=uid();

  let svg=`<svg width="100%" viewBox="0 0 ${W} ${height+40}" style="display:block;overflow:visible;font-family:inherit;">
  <defs>${data.map((_,i)=>`<linearGradient id="sbg${id}${i}" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="${PAL[i%PAL.length]}" stop-opacity="1"/>
    <stop offset="100%" stop-color="${PAL[i%PAL.length]}" stop-opacity="0.7"/></linearGradient>`).join("")}</defs>`;

  for(let i=0;i<=4;i++){
    const y=PT+cH*(1-i/4), val=Math.round(maxTot*i/4);
    svg+=`<line x1="${PL}" y1="${y}" x2="${W-PR}" y2="${y}" stroke="#ebebeb" stroke-width="1"/>
          <text x="${PL-5}" y="${y+4}" font-size="9" fill="#bbb" text-anchor="end">${fmt(val)}</text>`;
  }

  data.forEach((d,di)=>{
    const x=PL+gap+di*(barW+gap), tot=d.segments.reduce((s,x)=>s+(x.value||0),0);
    let yBot=PT+cH;
    d.segments.forEach((seg,si)=>{
      const v=seg.value||0; if(!v) return;
      const segH=Math.max((v/maxTot)*cH,2);
      yBot-=segH;
      const delay=(di*0.07).toFixed(2);
      svg+=`<rect x="${x}" y="${yBot}" width="${barW}" height="${segH}" fill="${seg.color||PAL[si]}" rx="3" opacity="0.92">
        <animate attributeName="height" from="0" to="${segH}" dur="0.65s" begin="${delay}s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>
        <animate attributeName="y" from="${yBot+segH}" to="${yBot}" dur="0.65s" begin="${delay}s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>
        <title>${seg.label}: ${v}</title></rect>`;
    });
    const labelY=PT+cH-(tot/maxTot)*cH-5;
    svg+=`<text x="${x+barW/2}" y="${Math.max(labelY,PT+2)}" font-size="9" font-weight="700" fill="#444" text-anchor="middle">${fmt(tot)}</text>
          <text x="${x+barW/2}" y="${height+14}" font-size="10" font-weight="700" fill="${BLOOD_COLORS[d.label]||'#555'}" text-anchor="middle">${d.label}</text>`;
  });
  svg+=`</svg>`;

  const seenLabels=new Map();
  data.forEach(d=>d.segments.forEach(s=>{ if(!seenLabels.has(s.label)) seenLabels.set(s.label,s.color); }));
  svg+=`<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px;padding-left:${PL}px;">
    ${[...seenLabels].map(([lbl,col])=>`<span style="display:flex;align-items:center;gap:4px;font-size:0.72rem;color:#666;">
      <span style="width:10px;height:10px;border-radius:2px;background:${col};display:inline-block;"></span>${lbl}</span>`).join("")}</div>`;

  container.innerHTML=svg;
}

// ════════════════════════════════════════════════════════════
//  2. LINE CHART
// ════════════════════════════════════════════════════════════
export function renderLineChart(container, series, opts={}) {
  if (!container) return;
  const { height=180, fillArea=false, xLabels=[], yMin=null } = opts;
  if (!series?.length || !series[0]?.points?.length) {
    container.innerHTML=`<div style="height:${height}px;display:flex;align-items:center;justify-content:center;color:#bbb;font-size:0.82rem;">No data yet</div>`;
    return;
  }
  const W=cw(container), PL=44,PR=16,PT=16,PB=36;
  const cWw=W-PL-PR, cH=height-PT-PB;
  const allY=series.flatMap(s=>s.points.map(p=>p.y));
  const maxY=Math.max(...allY,1);
  const baseY=yMin!==null?yMin:Math.min(...allY,0);
  const rng=maxY-baseY||1;
  const n=series[0].points.length;
  const id=uid();

  function px(i,y){ return { x:PL+(n<=1?cWw/2:(i/(n-1))*cWw), y:PT+cH-((y-baseY)/rng)*cH }; }
  function bezier(pts){
    if(pts.length===1) return `M${pts[0].x},${pts[0].y}`;
    let d=`M${pts[0].x},${pts[0].y}`;
    for(let i=0;i<pts.length-1;i++){
      const dx=(pts[i+1].x-pts[i].x)*0.35;
      d+=` C${pts[i].x+dx},${pts[i].y} ${pts[i+1].x-dx},${pts[i+1].y} ${pts[i+1].x},${pts[i+1].y}`;
    }
    return d;
  }

  let svg=`<svg width="100%" viewBox="0 0 ${W} ${height}" style="display:block;font-family:inherit;">
  <defs>${series.map((s,i)=>`<linearGradient id="lcg${id}${i}" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="${s.color}" stop-opacity="0.22"/>
    <stop offset="100%" stop-color="${s.color}" stop-opacity="0.01"/></linearGradient>`).join("")}</defs>`;

  for(let i=0;i<=4;i++){
    const y=PT+cH*(i/4), v=maxY-(rng*(i/4));
    svg+=`<line x1="${PL}" y1="${y}" x2="${W-PR}" y2="${y}" stroke="#f0f0f0" stroke-width="1"/>
          <text x="${PL-5}" y="${y+4}" font-size="9" fill="#ccc" text-anchor="end">${fmt(Math.round(v))}</text>`;
  }

  const stepX=Math.max(1,Math.floor(n/6));
  for(let i=0;i<n;i+=stepX){
    const p=px(i,baseY), lbl=xLabels[i]||series[0].points[i].x;
    svg+=`<text x="${p.x}" y="${height-4}" font-size="9" fill="#ccc" text-anchor="middle">${lbl}</text>`;
  }

  series.forEach((s,si)=>{
    if(!s.points?.length) return;
    const pts=s.points.map((p,i)=>px(i,p.y));
    const lp=bezier(pts);
    if(fillArea){
      const ap=lp+` L${pts[pts.length-1].x},${PT+cH} L${pts[0].x},${PT+cH} Z`;
      svg+=`<path d="${ap}" fill="url(#lcg${id}${si})"/>`;
    }
    svg+=`<path d="${lp}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <animate attributeName="stroke-dasharray" from="0 9999" to="9999 0" dur="1.1s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>
    </path>`;
    pts.forEach((p,i)=>{ svg+=`<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="${s.color}" stroke="#fff" stroke-width="1.5"><title>${s.label}: ${s.points[i].y}</title></circle>`; });
  });

  svg+=`</svg><div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:5px;padding-left:${PL}px;">
    ${series.map(s=>`<span style="display:flex;align-items:center;gap:5px;font-size:0.72rem;color:#666;">
      <span style="width:18px;height:3px;background:${s.color};display:inline-block;border-radius:2px;"></span>${s.label}</span>`).join("")}</div>`;

  container.innerHTML=svg;
}

// ════════════════════════════════════════════════════════════
//  3. AREA CHART (alias)
// ════════════════════════════════════════════════════════════
export function renderAreaChart(container, series, opts={}) {
  renderLineChart(container, series, { ...opts, fillArea:true });
}

// ════════════════════════════════════════════════════════════
//  4. PIE / DONUT CHART
// ════════════════════════════════════════════════════════════
export function renderPieChart(container, slices, opts={}) {
  if (!container) return;
  const { size=180, donut=true } = opts;
  const R=size/2-2, r=donut?R*0.55:0, cx=size/2, cy=size/2;
  const tot=slices.reduce((s,x)=>s+(x.value||0),0)||1;
  function polar(a,rad){ return { x:cx+rad*Math.cos(a), y:cy+rad*Math.sin(a) }; }

  let html=`<div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
  <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="flex-shrink:0;font-family:inherit;">`;

  let start=-Math.PI/2;
  slices.forEach(sl=>{
    const v=sl.value||0; if(!v) return;
    const angle=(v/tot)*2*Math.PI, end=start+angle, large=angle>Math.PI?1:0;
    const o1=polar(start,R), o2=polar(end,R), i1=polar(start,r), i2=polar(end,r);
    const d=donut
      ? `M${i1.x},${i1.y} L${o1.x},${o1.y} A${R},${R} 0 ${large} 1 ${o2.x},${o2.y} L${i2.x},${i2.y} A${r},${r} 0 ${large} 0 ${i1.x},${i1.y} Z`
      : `M${cx},${cy} L${o1.x},${o1.y} A${R},${R} 0 ${large} 1 ${o2.x},${o2.y} Z`;
    html+=`<path d="${d}" fill="${sl.color}" stroke="#fff" stroke-width="1.5" opacity="0.92"><title>${sl.label}: ${v} (${Math.round(v/tot*100)}%)</title></path>`;
    const mid=start+angle/2, lR=donut?(R+r)/2:R*0.62, lp=polar(mid,lR);
    if(v/tot>0.08) html+=`<text x="${lp.x}" y="${lp.y+4}" font-size="10" font-weight="700" fill="#fff" text-anchor="middle">${Math.round(v/tot*100)}%</text>`;
    start=end;
  });

  if(donut) html+=`<text x="${cx}" y="${cy-5}" font-size="10" fill="#888" text-anchor="middle" font-weight="600">Total</text>
    <text x="${cx}" y="${cy+13}" font-size="15" fill="#222" text-anchor="middle" font-weight="800">${fmt(tot)}</text>`;

  html+=`</svg><div style="display:flex;flex-direction:column;gap:6px;">
    ${slices.map(sl=>`<div style="display:flex;align-items:center;gap:7px;font-size:0.8rem;">
      <span style="width:11px;height:11px;border-radius:3px;background:${sl.color};flex-shrink:0;"></span>
      <span style="color:#555;flex:1;">${sl.label}</span>
      <span style="font-weight:700;color:#222;min-width:24px;text-align:right;">${sl.value||0}</span>
    </div>`).join("")}</div></div>`;

  container.innerHTML=html;
}

// ════════════════════════════════════════════════════════════
//  5. HORIZONTAL BAR
// ════════════════════════════════════════════════════════════
export function renderHorizBar(container, data, opts={}) {
  if (!container) return;
  const { showStatus=true } = opts;
  const maxVal=Math.max(...data.map(d=>d.value||0),1);

  container.innerHTML=data.map(d=>{
    const v=d.value||0, pct=Math.round((v/maxVal)*100);
    const status=v<=5?"critical":v<=20?"low":"ok";
    const color=d.color||(status==="critical"?"#C8102E":status==="low"?"#B85C00":"#1A7A4A");
    const dot=showStatus?`<span style="width:7px;height:7px;border-radius:50%;background:${color};flex-shrink:0;margin-left:3px;"></span>`:"";
    const bid=`hb_${uid()}`;
    return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:9px;">
      <span style="font-size:0.76rem;font-weight:700;color:${BLOOD_COLORS[d.label]||color};width:30px;text-align:right;">${d.label}</span>
      <div style="flex:1;background:#f0f0f0;border-radius:20px;height:13px;overflow:hidden;">
        <div id="${bid}" style="height:100%;width:0%;background:${color};border-radius:20px;transition:width 0.85s cubic-bezier(0.4,0,0.2,1);" data-target="${pct}"></div>
      </div>
      <span style="font-size:0.77rem;font-weight:700;color:${color};width:30px;text-align:right;">${v}</span>${dot}
    </div>`;
  }).join("");

  requestAnimationFrame(()=>{ container.querySelectorAll("[data-target]").forEach(b=>{ b.style.width=b.dataset.target+"%"; }); });
}

// ════════════════════════════════════════════════════════════
//  6. DONUT RING
// ════════════════════════════════════════════════════════════
export function renderDonutRing(container, pct, opts={}) {
  if (!container) return;
  const { daysLeft=0, total=90, size=140, color="#1A7A4A", label="days to go" } = opts;
  const R=size/2-12, cx=size/2, cy=size/2, C=2*Math.PI*R;
  const p=clamp(pct/100,0,1), dash=C*p, eligible=daysLeft===0;

  container.innerHTML=`<div style="display:flex;flex-direction:column;align-items:center;gap:8px;">
  <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="font-family:inherit;">
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#f0f0f0" stroke-width="10"/>
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${eligible?"#1A7A4A":color}"
      stroke-width="10" stroke-linecap="round" stroke-dasharray="${dash} ${C}" transform="rotate(-90 ${cx} ${cy})">
      <animate attributeName="stroke-dasharray" from="0 ${C}" to="${dash} ${C}" dur="1.1s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>
    </circle>
    <text x="${cx}" y="${cy-8}" font-size="20" font-weight="800" fill="${eligible?"#1A7A4A":color}" text-anchor="middle">${eligible?"✓":daysLeft}</text>
    <text x="${cx}" y="${cy+10}" font-size="10" fill="#aaa" text-anchor="middle">${eligible?"eligible":label}</text>
    <text x="${cx}" y="${cy+23}" font-size="9" fill="#ccc" text-anchor="middle">of ${total} days</text>
  </svg>
  <div style="text-align:center;font-size:0.78rem;color:${eligible?"#1A7A4A":"#B85C00"};">
    ${eligible?"✅ You can donate now!":`Next donation in <strong>${daysLeft}</strong> days`}
  </div></div>`;
}

// ════════════════════════════════════════════════════════════
//  7. FORECAST BAR
// ════════════════════════════════════════════════════════════
export function renderForecastBar(container, data, opts={}) {
  if (!container||!data?.length) return;
  const { height=160, threshold=8 } = opts;
  const W=cw(container), PL=44,PR=12,PT=20,PB=36;
  const cH=height-PT-PB, n=data.length;
  const barW=Math.max(14,Math.floor((W-PL-PR-8*(n+1))/n));
  const maxVal=Math.max(...data.map(d=>d.predicted||0),threshold*1.6,1);

  let svg=`<svg width="100%" viewBox="0 0 ${W} ${height}" style="display:block;font-family:inherit;">`;
  const tY=PT+cH-(threshold/maxVal)*cH;
  svg+=`<line x1="${PL}" y1="${tY}" x2="${W-PR}" y2="${tY}" stroke="#C8102E" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.65"/>
        <text x="${PL-4}" y="${tY+4}" font-size="8" fill="#C8102E" text-anchor="end">⚠ Danger</text>`;

  for(let i=0;i<=4;i++){
    const y=PT+(cH*i/4);
    svg+=`<line x1="${PL}" y1="${y}" x2="${W-PR}" y2="${y}" stroke="#f4f4f4" stroke-width="1"/>`;
  }

  data.forEach((d,i)=>{
    const v=d.predicted||0, h=Math.max((v/maxVal)*cH,2);
    const x=PL+8+i*(barW+8), y=PT+cH-h;
    const bad=v<threshold, col=bad?"#C8102E":v<threshold*1.4?"#B85C00":"#1A7A4A";
    const delay=(i*0.07).toFixed(2);
    svg+=`<rect x="${x}" y="${y}" width="${barW}" height="${h}" fill="${col}" rx="4" opacity="0.88">
      <animate attributeName="height" from="0" to="${h}" dur="0.65s" begin="${delay}s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>
      <animate attributeName="y" from="${PT+cH}" to="${y}" dur="0.65s" begin="${delay}s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>
      <title>${d.day}: ${v} units${bad?" — SHORTAGE RISK":""}</title></rect>
    <text x="${x+barW/2}" y="${y-4}" font-size="8" font-weight="700" fill="${col}" text-anchor="middle">${v}</text>
    <text x="${x+barW/2}" y="${height-6}" font-size="9" fill="#aaa" text-anchor="middle">${d.day}</text>`;
    if(bad) svg+=`<text x="${x+barW/2}" y="${y-14}" font-size="10" fill="${col}" text-anchor="middle">⚠</text>`;
  });

  svg+=`</svg><div style="font-size:0.71rem;color:#bbb;margin-top:3px;text-align:right;">📊 30-day trend forecast · Danger line: ${threshold} units/day</div>`;
  container.innerHTML=svg;
}

// ════════════════════════════════════════════════════════════
//  8. HEATMAP
// ════════════════════════════════════════════════════════════
export function renderHeatmap(container, data, opts={}) {
  if (!container||!data?.length) return;
  const maxVal=Math.max(...data.map(d=>d.value||0),1);

  container.innerHTML=`<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:7px;">
    ${data.slice(0,20).map(d=>{
      const t=(d.value||0)/maxVal;
      const r=Math.round(lerp(248,200,t)), g=Math.round(lerp(235,30,t)), b=Math.round(lerp(235,44,t));
      const bg=`rgba(${r},${g},${b},${0.12+t*0.8})`, fg=t>0.45?"#fff":"#333";
      return `<div title="${d.city}: ${d.value}" style="background:${bg};border-radius:9px;padding:8px 6px;text-align:center;border:1px solid rgba(${r},${g},${b},0.3);">
        <div style="font-size:0.9rem;font-weight:800;color:${fg};">${d.value}</div>
        <div style="font-size:0.69rem;color:${t>0.45?"rgba(255,255,255,0.8)":"#999"};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;">${d.city}</div>
      </div>`;
    }).join("")}
  </div>
  <div style="display:flex;align-items:center;gap:8px;margin-top:8px;font-size:0.71rem;color:#bbb;">
    <span>Low</span>
    <div style="flex:1;height:5px;border-radius:3px;background:linear-gradient(to right,rgba(248,235,235,0.5),rgba(200,16,46,0.85));"></div>
    <span>High</span>
  </div>`;
}

// ════════════════════════════════════════════════════════════
//  9. FLOW DIAGRAM
// ════════════════════════════════════════════════════════════
export function renderFlowDiagram(container, flow={}) {
  if (!container) return;
  const { hospital="Hospital", banks=[], donors=[], bloodGroup="?" } = flow;
  const bb=banks.slice(0,3), dd=donors.slice(0,3);

  const node=(col,emoji,text,sub)=>`<div style="background:${col};color:#fff;border-radius:10px;padding:8px 12px;
    font-size:0.78rem;font-weight:700;box-shadow:0 3px 8px ${col}40;display:inline-flex;align-items:center;gap:5px;margin-bottom:5px;">
    ${emoji} ${text}${sub?`<span style="background:rgba(255,255,255,0.2);padding:1px 6px;border-radius:6px;font-size:0.69rem;margin-left:2px;">${sub}</span>`:""}</div>`;

  const arrow=lbl=>`<div style="display:flex;flex-direction:column;align-items:center;padding:0 8px;flex-shrink:0;">
    <span style="font-size:1rem;color:#ccc;">→</span><span style="font-size:0.64rem;color:#ccc;">${lbl}</span></div>`;

  container.innerHTML=`<div style="display:flex;align-items:flex-start;flex-wrap:wrap;gap:2px;padding:4px 0;">
    <div style="display:flex;flex-direction:column;">${node("#C8102E","🏥",hospital,bloodGroup+" needed")}</div>
    ${arrow("requests")}
    <div style="display:flex;flex-direction:column;">
      <div style="font-size:0.69rem;font-weight:700;color:#2962FF;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px;">Blood Banks</div>
      ${bb.length?bb.map(b=>node("#2962FF","🩸",b.name||"Bank",(b.stock||0)+"u·"+(b.km!=null?b.km.toFixed(1)+"km":"?"))).join(""):`<span style="font-size:0.77rem;color:#bbb;font-style:italic;">None nearby</span>`}
    </div>
    ${arrow("+ donors")}
    <div style="display:flex;flex-direction:column;">
      <div style="font-size:0.69rem;font-weight:700;color:#1A7A4A;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px;">Eligible Donors</div>
      ${dd.length?dd.map(d=>node("#1A7A4A","👤",d.name||"Donor",d.group||"?")).join(""):`<span style="font-size:0.77rem;color:#bbb;font-style:italic;">None found</span>`}
    </div>
  </div>`;
}

// ════════════════════════════════════════════════════════════
//  10. IMPACT BUBBLES
// ════════════════════════════════════════════════════════════
export function renderImpactBubbles(container, donations, opts={}) {
  if (!container) return;
  const { perDonation=3 } = opts;
  const lives=(donations||0)*perDonation, show=Math.min(lives,36);
  const colors=["#C8102E","#2962FF","#1A7A4A","#B85C00","#7B2FBE"];

  container.innerHTML=`<style>@keyframes bPop{from{transform:scale(0);opacity:0}to{transform:scale(1);opacity:1}}</style>
  <div style="display:flex;flex-wrap:wrap;gap:5px;min-height:50px;">
    ${Array.from({length:show},(_,i)=>{
      const sz=26+Math.random()*14;
      return `<div style="width:${sz}px;height:${sz}px;border-radius:50%;background:${colors[i%colors.length]};
        display:flex;align-items:center;justify-content:center;font-size:${Math.floor(sz*0.46)}px;
        animation:bPop 0.4s cubic-bezier(0.4,0,0.2,1) ${(i*0.045).toFixed(2)}s both;">❤️</div>`;
    }).join("")}
    ${lives>show?`<div style="display:flex;align-items:center;font-size:0.77rem;color:#aaa;padding-left:4px;">+${lives-show} more</div>`:""}
  </div>
  <div style="margin-top:10px;font-size:0.83rem;color:#555;">
    <strong style="color:#C8102E;font-size:1.05rem;">${donations||0}</strong> donation${donations!==1?"s":""}
    → <strong style="color:#1A7A4A;font-size:1.05rem;">${lives}</strong> lives potentially saved
    <span style="color:#ccc;font-size:0.72rem;">(${perDonation}× per donation)</span>
  </div>`;
}

// ════════════════════════════════════════════════════════════
//  TIME-SERIES BUILDERS
// ════════════════════════════════════════════════════════════
export function buildTimeSeries(docs, dateField="requestedAt", days=14) {
  const now=new Date(), buckets={};
  for(let i=days-1;i>=0;i--){
    const d=new Date(now); d.setDate(d.getDate()-i);
    buckets[d.toISOString().slice(0,10)]=0;
  }
  (docs||[]).forEach(doc=>{
    const raw=doc[dateField]; if(!raw) return;
    const k=new Date(raw).toISOString().slice(0,10);
    if(buckets[k]!==undefined) buckets[k]++;
  });
  return Object.entries(buckets).map(([date,y])=>({ x:date.slice(5), y, date }));
}

export function buildWeeklySeries(docs, dateField="requestedAt", weeks=8) {
  const now=new Date(), labels=[], buckets={};
  for(let i=weeks-1;i>=0;i--){
    const d=new Date(now); d.setDate(d.getDate()-i*7);
    const k=`${(d.getMonth()+1).toString().padStart(2,"0")}/${d.getDate().toString().padStart(2,"0")}`;
    labels.push(k); buckets[k]=0;
  }
  (docs||[]).forEach(doc=>{
    const raw=doc[dateField]; if(!raw) return;
    const idx=Math.floor((now-new Date(raw))/(7*86400000));
    if(idx>=0&&idx<weeks){ const k=labels[weeks-1-idx]; if(k) buckets[k]++; }
  });
  return { points:labels.map(k=>({x:k,y:buckets[k]})), labels };
}

export function buildMonthlySeries(docs, dateField="createdAt", months=6) {
  const now=new Date(), labels=[], buckets={};
  for(let i=months-1;i>=0;i--){
    const d=new Date(now.getFullYear(),now.getMonth()-i,1);
    const k=d.toLocaleString("en-IN",{month:"short",year:"2-digit"});
    labels.push(k); buckets[k]=0;
  }
  (docs||[]).forEach(doc=>{
    const raw=doc[dateField]; if(!raw) return;
    const k=new Date(raw).toLocaleString("en-IN",{month:"short",year:"2-digit"});
    if(buckets[k]!==undefined) buckets[k]++;
  });
  return { points:labels.map(k=>({x:k,y:buckets[k]})), labels };
}