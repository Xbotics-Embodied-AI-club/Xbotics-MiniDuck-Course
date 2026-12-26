import{s as O,c as G,b as Y,d as j,T as nt}from"./firmwareController-niTsP5iv.js";import{g as ot,p as at,a as rt}from"./remoteLink-BbR-Q6ND.js";const st=`
:root{
  --bg:#0b1016;--card:#131c27;--card2:#0e151e;--bd:#223142;--bd2:#324861;
  --txt:#edf2f7;--mut:#8fa4ba;--dim:#607489;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{
  margin:0;padding:0;height:100%;height:100dvh;overflow:hidden;
  background:radial-gradient(120% 80% at 50% 0%,#131e2c 0%,var(--bg) 62%);
  background-color:var(--bg);color:var(--txt);
  font-family:system-ui,-apple-system,"PingFang SC","Segoe UI","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;
  touch-action:none;user-select:none;-webkit-user-select:none;
}
#wrap{
  height:100%;max-width:960px;margin:0 auto;
  padding:max(8px,env(safe-area-inset-top)) max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));
  gap:8px;display:grid;
  grid-template-columns:1fr 1fr;grid-template-rows:auto 1fr 54px auto;
  grid-template-areas:"status status" "joy head" "strafe strafe" "acts acts";
}
#status{
  grid-area:status;font-size:13px;background:var(--card);border:1px solid var(--bd);border-radius:11px;
  padding:7px 11px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 8px;
}
.st-left{display:flex;align-items:center;gap:8px;font-weight:600;color:#e6f0fa;font-variant-numeric:tabular-nums}
#dot{width:9px;height:9px;border-radius:50%;background:#ef4444;display:inline-block;flex-shrink:0;box-shadow:0 0 0 3px rgba(239,68,68,.18)}
#dot.online{background:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,.2),0 0 10px rgba(52,211,153,.6)}
#dot.wait{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.2)}
#why{font-size:12px;color:#fbbf24;font-weight:500}
#joy{grid-area:joy}
#head{grid-area:head}
.pad{
  position:relative;min-height:0;min-width:0;border:1px solid var(--bd2);border-radius:18px;
  background:radial-gradient(circle at 50% 50%,rgba(56,152,236,.10) 0%,rgba(14,21,30,.96) 72%),var(--card2);
  box-shadow:inset 0 2px 14px rgba(0,0,0,.45);
  overflow:hidden;
}
.pad .tag{
  position:absolute;top:8px;left:11px;z-index:2;
  font-size:12px;font-weight:600;letter-spacing:.04em;color:var(--mut);pointer-events:none;
}
.pad .ring{
  position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:50%;pointer-events:none;
  border:1.5px solid rgba(110,165,220,.26);
  background:linear-gradient(to right,transparent calc(50% - .5px),rgba(110,165,220,.14) 50%,transparent calc(50% + .5px)),
    linear-gradient(to bottom,transparent calc(50% - .5px),rgba(110,165,220,.14) 50%,transparent calc(50% + .5px));
  transition:border-color .12s,box-shadow .12s;
}
.pad .ring i{
  position:absolute;left:50%;top:50%;width:50%;height:50%;transform:translate(-50%,-50%);
  border-radius:50%;border:1px dashed rgba(110,165,220,.18);
}
.pad.on .ring{border-color:rgba(56,152,236,.58);box-shadow:0 0 24px rgba(56,152,236,.16)}
.knob{
  position:absolute;width:58px;height:58px;border-radius:50%;left:50%;top:50%;z-index:3;
  background:radial-gradient(circle at 35% 30%,#68b9ff 0%,#2979c7 52%,#164b82 100%);
  border:2px solid rgba(164,216,255,.55);
  transform:translate(-50%,-50%);pointer-events:none;
  box-shadow:0 5px 16px rgba(0,0,0,.55),0 0 14px rgba(56,152,236,.32);
}
.pad.on .knob{border-color:#bfe3ff;box-shadow:0 6px 20px rgba(0,0,0,.6),0 0 22px rgba(56,152,236,.55)}
#strafe{
  grid-area:strafe;position:relative;border:1px solid var(--bd2);border-radius:14px;
  background:linear-gradient(180deg,#0f1722,#0c121b);box-shadow:inset 0 2px 10px rgba(0,0,0,.45);
  overflow:hidden;
}
#strafe .tag{
  position:absolute;top:5px;left:10px;z-index:2;
  font-size:11px;font-weight:600;color:var(--dim);pointer-events:none;
}
#strafe::before{
  content:"";position:absolute;left:18px;right:18px;top:50%;height:4px;border-radius:2px;
  background:#1c2938;transform:translateY(-50%);pointer-events:none;
}
#strafe::after{
  content:"";position:absolute;left:50%;top:22%;bottom:22%;width:2px;
  background:#3a506b;transform:translateX(-1px);pointer-events:none;
}
.sknob{
  position:absolute;width:62px;height:32px;border-radius:10px;left:50%;top:50%;z-index:3;
  background:linear-gradient(180deg,#4ea6f4,#1d68b0);border:1.5px solid rgba(164,216,255,.5);
  transform:translate(-50%,-50%);pointer-events:none;
  box-shadow:0 4px 12px rgba(0,0,0,.5),0 0 12px rgba(56,152,236,.28);
}
#strafe.on .sknob{border-color:#bfe3ff;box-shadow:0 4px 14px rgba(0,0,0,.6),0 0 18px rgba(56,152,236,.55)}
#acts{grid-area:acts;display:flex;flex-direction:column;gap:7px;min-width:0}
#btns,#btns2,#sounds{display:flex;gap:7px}
#btns button,#btns2 button,#sounds button{
  flex:1;min-width:0;border:1px solid var(--bd2);
  background:linear-gradient(180deg,#253344,#1d2937);color:var(--txt);
  font-weight:600;cursor:pointer;transition:transform .08s,filter .12s;
}
#btns button,#btns2 button{padding:11px 2px;font-size:13.5px;border-radius:11px;white-space:nowrap}
#btns button{background:linear-gradient(180deg,#1e2c3c,#172230);border-color:#2e4259;color:#d6e6f7}
#sounds button{padding:6px 2px;font-size:12px;border-radius:9px;background:#141e2a;border-color:var(--bd);color:#cbd5e1}
#btns button:active,#btns2 button:active,#sounds button:active{transform:translateY(1px);filter:brightness(1.18)}
#btns button:disabled,#btns2 button:disabled{opacity:.42;cursor:not-allowed}
#sit.on{background:linear-gradient(180deg,#8b4ae0,#6c2ec2);border-color:#b180f5;color:#fff}
#mouth.on{background:linear-gradient(180deg,#d97706,#b45309);border-color:#f59e0b;color:#fff}
#limp{background:linear-gradient(180deg,#4d431d,#383014);border-color:#9e892e;color:#fef3c7}
#limp.stand{background:linear-gradient(180deg,#1f7a4c,#165c39);border-color:#34d399;color:#ecfdf5}
#limp.armed{background:linear-gradient(180deg,#dc2626,#b91c1c);border-color:#fca5a5;color:#fff;font-size:12px}
#stop{background:linear-gradient(180deg,#7c1d31,#5a1423);border-color:#c83e58;color:#ffe4e8}
@media(max-height:540px) and (orientation:landscape){
  #wrap{max-width:none;gap:6px 8px;
    grid-template-columns:1fr clamp(186px,30vw,252px) 1fr;grid-template-rows:auto 42px 1fr;
    grid-template-areas:"joy status head" "joy strafe head" "joy acts head"}
  #status{padding:5px 8px;font-size:11.5px;line-height:1.3}
  #acts{justify-content:flex-end;gap:5px}
  #btns,#btns2,#sounds{gap:5px}
  #btns button,#btns2 button{padding:7px 2px;font-size:12px;border-radius:9px}
  #sounds button{padding:5px 1px;font-size:11px}
  .sknob{width:52px;height:26px}
}
`,_=document.createElement("style");_.textContent=st;document.head.appendChild(_);const K=3e3,it={STANDING:"站立",WALKING:"行走",SITTING:"坐下",RISING_UP:"起立中",SKILL:"动作中",CUSTOM_POLICY:"自定义策略",FALLEN:"倒地",RECOVERING:"自动起身",LIMP:"已卸力"},dt=[{tag:"greet",label:"问候"},{tag:"chirp",label:"短鸣"},{tag:"coo",label:"咕咕"},{tag:"inquire",label:"询问"},{tag:"peck",label:"啄击"},{tag:"alarm",label:"警报"},{tag:"wheee",label:"滑翔"}],r=t=>document.getElementById(t),M=r("dot"),E=r("stxt"),L=r("why"),W=r("sit"),lt=r("stand"),I=r("mouth"),S=r("limp"),ct=r("stop"),U=Array.from(document.querySelectorAll("[data-skill]")),pt=r("sounds"),g=ot(),n={vx:0,vy:0,wz:0,hp:0,hyaw:0},i={};let $=!1,h=!1,m=null,C=0,w=null,D=!1,F=!1,b=null,R=0;function bt(t){!w||w.readyState!==WebSocket.OPEN||w.send(JSON.stringify(t))}function f(t){const e=Math.hypot(n.vx,n.vy,n.wz)>=nt;bt({type:"cmd",vx:e?n.vx:0,vy:e?n.vy:0,wz:e?n.wz:0,headPitch:n.hp,headYaw:n.hyaw,sit:$,mouth:h,...t})}function B(t){$=t,W.className=$?"on":""}function P(t){h=t,I.className=h?"on":"",I.textContent=h?"闭嘴":"张嘴"}function X(){return m?.limp?"start":"limp"}function T(){const t=performance.now(),e=X();if(b&&(b!==e||t>R)&&(b=null),b){S.textContent=b==="limp"?"再点一次卸力":"再点一次启动",S.className="armed";return}S.textContent=e==="start"?"启动":"卸力",S.className=e==="start"?"stand":""}function z(){if(F){M.className="",E.textContent="在线纯静态页面不支持手机遥控",L.textContent="请在本机运行 serve.py 后扫码打开";return}if(!D){M.className="",E.textContent="未连接，正在重连…",L.textContent=g!=="default"?`房间 ${g}`:"";return}if(C===0&&!m){M.className="wait",E.textContent="已连中继 · 等待电脑打开仿真台",L.textContent=g!=="default"?`房间 ${g}`:"";return}if(M.className="online",m){const t=m,e=it[t.state]??t.state;E.textContent=`${e} · 舵机 15/15 · 电池 ${t.busVoltage.toFixed(2)} V · ${t.activeLabel}`,L.textContent=`Roll ${t.eulerDeg[0]>=0?"+":""}${t.eulerDeg[0].toFixed(0)}° Pitch ${t.eulerDeg[1]>=0?"+":""}${t.eulerDeg[1].toFixed(0)}°`;const s=t.state==="STANDING";for(const u of U)u.disabled=!s;const a=t.state==="STANDING"||t.state==="WALKING"||t.state==="SITTING";I.disabled=!a,!a&&h&&P(!1),T()}else E.textContent="已连接 MiniDuck 仿真台",L.textContent=""}function q(t){const e=t.getBoundingClientRect();return Math.max(24,Math.min(e.width,e.height)/2-34)}function V(){for(const t of[r("joy"),r("head")]){const e=t.querySelector(".ring");if(!e)continue;const s=Math.round(q(t)*2+58);e.style.width=`${s}px`,e.style.height=`${s}px`}}function H(t,e,s){let a=null;const u=o=>{const l=t.getBoundingClientRect(),c=l.left+l.width/2,d=l.top+l.height/2,x=q(t);let y=o.clientX-c,k=o.clientY-d,p=Math.hypot(y,k);p>x&&(y=y*x/p,k=k*x/p,p=x),e.style.transform=`translate(calc(-50% + ${y}px),calc(-50% + ${k}px))`;const A=p<x*.08?0:p/x,tt=A>0?y/p*A:0,et=A>0?k/p*A:0;s(tt,et)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId,t.classList.add("on");try{t.setPointerCapture(a)}catch{}u(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(u(o),o.preventDefault())});const v=o=>{o.pointerId===a&&(a=null,t.classList.remove("on"),e.style.transform="translate(-50%,-50%)",s(0,0))};t.addEventListener("pointerup",v),t.addEventListener("pointercancel",v)}function ft(t,e,s){let a=null;const u=o=>{const l=t.getBoundingClientRect(),c=Math.max(20,l.width/2-34);let d=o.clientX-(l.left+l.width/2);d>c?d=c:d<-c&&(d=-c),e.style.transform=`translate(calc(-50% + ${d}px),-50%)`,s(Math.abs(d)<c*.08?0:d/c)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId,t.classList.add("on");try{t.setPointerCapture(a)}catch{}u(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(u(o),o.preventDefault())});const v=o=>{o.pointerId===a&&(a=null,t.classList.remove("on"),e.style.transform="translate(-50%,-50%)",s(0))};t.addEventListener("pointerup",v),t.addEventListener("pointercancel",v)}window.addEventListener("resize",V);V();H(r("joy"),r("knob"),(t,e)=>{n.vx=O(-e),n.wz=-t*G});ft(r("strafe"),r("sknob"),t=>{n.vy=-t*Y});H(r("head"),r("hknob"),(t,e)=>{n.hyaw=-t*j,n.hp=e*j});function N(){for(const t of Object.keys(i))delete i[t];n.vx=0,n.vy=0,n.wz=0,f({hardStop:!0})}for(const t of U)t.addEventListener("click",()=>{B(!1),P(!1),f({skill:t.dataset.skill??null})});W.addEventListener("click",()=>{B(!0),n.vx=0,n.vy=0,n.wz=0,f()});lt.addEventListener("click",()=>{B(!1),n.vx=0,n.vy=0,n.wz=0,f()});I.addEventListener("click",()=>{I.disabled||(P(!h),f())});S.addEventListener("click",()=>{const t=X(),e=performance.now();if(b!==t||e>R){b=t,R=e+K,T(),window.setTimeout(T,K+50);return}b=null,t==="limp"&&N(),f({limpOp:t}),T()});ct.addEventListener("click",N);for(const t of dt){const e=document.createElement("button");e.textContent=t.label,e.addEventListener("click",()=>f({sound:t.tag})),pt.appendChild(e)}const J={KeyW:"w",KeyS:"s",KeyA:"a",KeyD:"d",KeyQ:"q",KeyE:"e"};function Z(){n.vx=O((i.w?1:0)-(i.s?1:0)),n.vy=((i.a?1:0)-(i.d?1:0))*Y,n.wz=((i.q?1:0)-(i.e?1:0))*G}window.addEventListener("keydown",t=>{if(t.code==="Space"){t.preventDefault(),N();return}const e=J[t.code];e&&(i[e]=!0,Z())});window.addEventListener("keyup",t=>{const e=J[t.code];e&&(delete i[e],Z())});window.addEventListener("blur",N);document.addEventListener("visibilitychange",()=>{document.hidden&&N()});function Q(){const t=rt("controller",g),e=new WebSocket(t);w=e,e.onopen=()=>{D=!0,z()},e.onmessage=s=>{try{const a=JSON.parse(String(s.data));a.type==="status"?(m=a,C=Math.max(C,1),z()):a.type==="peers"&&(C=a.sims,C===0&&(m=null),z())}catch{}},e.onclose=()=>{w===e&&(w=null),D=!1,z(),window.setTimeout(Q,1200)},e.onerror=()=>{e.close()}}at(g).then(t=>{if(!t){F=!0,z();return}Q()});window.setInterval(()=>{D&&f()},50);
