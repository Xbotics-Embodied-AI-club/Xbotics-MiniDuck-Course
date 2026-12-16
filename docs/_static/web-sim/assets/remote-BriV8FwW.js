import{g as Z,p as tt,a as et}from"./remoteLink-BuCsOHth.js";const nt=`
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
`,O=document.createElement("style");O.textContent=nt;document.head.appendChild(O);const u={vx:.4,vy:.3,wz:1,head:.6},ot=.08,K=3e3,at={STANDING:"站立",WALKING:"行走",SITTING:"坐下",RISING_UP:"起立中",SKILL:"动作中",CUSTOM_POLICY:"自定义策略",FALLEN:"倒地",RECOVERING:"自动起身",LIMP:"已卸力"},rt=[{tag:"greet",label:"问候"},{tag:"chirp",label:"短鸣"},{tag:"coo",label:"咕咕"},{tag:"inquire",label:"询问"},{tag:"peck",label:"啄击"},{tag:"alarm",label:"警报"},{tag:"wheee",label:"滑翔"}],r=t=>document.getElementById(t),D=r("dot"),E=r("stxt"),S=r("why"),G=r("sit"),st=r("stand"),N=r("mouth"),C=r("limp"),it=r("stop"),Y=Array.from(document.querySelectorAll("[data-skill]")),dt=r("sounds"),h=Z(),n={vx:0,vy:0,wz:0,hp:0,hyaw:0},i={};let R=!1,m=!1,w=null,z=0,v=null,$=!1,U=!1,b=null,B=0;function lt(t){!v||v.readyState!==WebSocket.OPEN||v.send(JSON.stringify(t))}function f(t){const e=Math.hypot(n.vx,n.vy,n.wz)>=ot;lt({type:"cmd",vx:e?n.vx:0,vy:e?n.vy:0,wz:e?n.wz:0,headPitch:n.hp,headYaw:n.hyaw,sit:R,mouth:m,...t})}function P(t){R=t,G.className=R?"on":""}function j(t){m=t,N.className=m?"on":"",N.textContent=m?"闭嘴":"张嘴"}function W(){return w?.limp?"start":"limp"}function T(){const t=performance.now(),e=W();if(b&&(b!==e||t>B)&&(b=null),b){C.textContent=b==="limp"?"再点一次卸力":"再点一次启动",C.className="armed";return}C.textContent=e==="start"?"启动":"卸力",C.className=e==="start"?"stand":""}function I(){if(U){D.className="",E.textContent="在线纯静态页面不支持手机遥控",S.textContent="请在本机运行 serve.py 后扫码打开";return}if(!$){D.className="",E.textContent="未连接，正在重连…",S.textContent=h!=="default"?`房间 ${h}`:"";return}if(z===0&&!w){D.className="wait",E.textContent="已连中继 · 等待电脑打开仿真台",S.textContent=h!=="default"?`房间 ${h}`:"";return}if(D.className="online",w){const t=w,e=at[t.state]??t.state;E.textContent=`${e} · 舵机 15/15 · 电池 ${t.busVoltage.toFixed(2)} V · ${t.activeLabel}`,S.textContent=`Roll ${t.eulerDeg[0]>=0?"+":""}${t.eulerDeg[0].toFixed(0)}° Pitch ${t.eulerDeg[1]>=0?"+":""}${t.eulerDeg[1].toFixed(0)}°`;const s=t.state==="STANDING";for(const x of Y)x.disabled=!s;const a=t.state==="STANDING"||t.state==="WALKING"||t.state==="SITTING";N.disabled=!a,!a&&m&&j(!1),T()}else E.textContent="已连接 MiniDuck 仿真台",S.textContent=""}function F(t){const e=t.getBoundingClientRect();return Math.max(24,Math.min(e.width,e.height)/2-34)}function _(){for(const t of[r("joy"),r("head")]){const e=t.querySelector(".ring");if(!e)continue;const s=Math.round(F(t)*2+58);e.style.width=`${s}px`,e.style.height=`${s}px`}}function q(t,e,s){let a=null;const x=o=>{const l=t.getBoundingClientRect(),c=l.left+l.width/2,d=l.top+l.height/2,g=F(t);let k=o.clientX-c,L=o.clientY-d,p=Math.hypot(k,L);p>g&&(k=k*g/p,L=L*g/p,p=g),e.style.transform=`translate(calc(-50% + ${k}px),calc(-50% + ${L}px))`;const A=p<g*.08?0:p/g,J=A>0?k/p*A:0,Q=A>0?L/p*A:0;s(J,Q)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId,t.classList.add("on");try{t.setPointerCapture(a)}catch{}x(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(x(o),o.preventDefault())});const y=o=>{o.pointerId===a&&(a=null,t.classList.remove("on"),e.style.transform="translate(-50%,-50%)",s(0,0))};t.addEventListener("pointerup",y),t.addEventListener("pointercancel",y)}function ct(t,e,s){let a=null;const x=o=>{const l=t.getBoundingClientRect(),c=Math.max(20,l.width/2-34);let d=o.clientX-(l.left+l.width/2);d>c?d=c:d<-c&&(d=-c),e.style.transform=`translate(calc(-50% + ${d}px),-50%)`,s(Math.abs(d)<c*.08?0:d/c)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId,t.classList.add("on");try{t.setPointerCapture(a)}catch{}x(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(x(o),o.preventDefault())});const y=o=>{o.pointerId===a&&(a=null,t.classList.remove("on"),e.style.transform="translate(-50%,-50%)",s(0))};t.addEventListener("pointerup",y),t.addEventListener("pointercancel",y)}window.addEventListener("resize",_);_();q(r("joy"),r("knob"),(t,e)=>{n.vx=-e*u.vx,n.wz=-t*u.wz});ct(r("strafe"),r("sknob"),t=>{n.vy=-t*u.vy});q(r("head"),r("hknob"),(t,e)=>{n.hyaw=-t*u.head,n.hp=e*u.head});function M(){for(const t of Object.keys(i))delete i[t];n.vx=0,n.vy=0,n.wz=0,f({hardStop:!0})}for(const t of Y)t.addEventListener("click",()=>{P(!1),j(!1),f({skill:t.dataset.skill??null})});G.addEventListener("click",()=>{P(!0),n.vx=0,n.vy=0,n.wz=0,f()});st.addEventListener("click",()=>{P(!1),n.vx=0,n.vy=0,n.wz=0,f()});N.addEventListener("click",()=>{N.disabled||(j(!m),f())});C.addEventListener("click",()=>{const t=W(),e=performance.now();if(b!==t||e>B){b=t,B=e+K,T(),window.setTimeout(T,K+50);return}b=null,t==="limp"&&M(),f({limpOp:t}),T()});it.addEventListener("click",M);for(const t of rt){const e=document.createElement("button");e.textContent=t.label,e.addEventListener("click",()=>f({sound:t.tag})),dt.appendChild(e)}const V={KeyW:"w",KeyS:"s",KeyA:"a",KeyD:"d",KeyQ:"q",KeyE:"e"};function X(){n.vx=((i.w?1:0)-(i.s?1:0))*u.vx,n.vy=((i.a?1:0)-(i.d?1:0))*u.vy,n.wz=((i.q?1:0)-(i.e?1:0))*u.wz}window.addEventListener("keydown",t=>{if(t.code==="Space"){t.preventDefault(),M();return}const e=V[t.code];e&&(i[e]=!0,X())});window.addEventListener("keyup",t=>{const e=V[t.code];e&&(delete i[e],X())});window.addEventListener("blur",M);document.addEventListener("visibilitychange",()=>{document.hidden&&M()});function H(){const t=et("controller",h),e=new WebSocket(t);v=e,e.onopen=()=>{$=!0,I()},e.onmessage=s=>{try{const a=JSON.parse(String(s.data));a.type==="status"?(w=a,z=Math.max(z,1),I()):a.type==="peers"&&(z=a.sims,z===0&&(w=null),I())}catch{}},e.onclose=()=>{v===e&&(v=null),$=!1,I(),window.setTimeout(H,1200)},e.onerror=()=>{e.close()}}tt(h).then(t=>{if(!t){U=!0,I();return}H()});window.setInterval(()=>{$&&f()},50);
