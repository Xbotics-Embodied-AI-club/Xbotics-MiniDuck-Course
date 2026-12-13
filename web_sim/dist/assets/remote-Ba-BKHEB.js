import{g as J,a as H}from"./remoteLink-BBwOMQ6P.js";const Q=`
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{
  margin:0;padding:0;height:100%;height:100dvh;overflow:hidden;
  background:#0f1419;color:#e6edf3;
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  touch-action:none;user-select:none;-webkit-user-select:none;
}
#wrap{
  height:100%;display:flex;flex-direction:column;
  padding:max(8px,env(safe-area-inset-top)) max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));
  gap:8px;
}
#status{
  font-size:14px;background:#1a2129;border:1px solid #263240;border-radius:8px;
  padding:7px 10px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;
}
.st-left{display:flex;align-items:center;gap:7px;font-weight:600}
#dot{width:9px;height:9px;border-radius:50%;background:#ef4444;display:inline-block;flex-shrink:0}
#dot.online{background:#22c55e;box-shadow:0 0 8px rgba(34,197,94,.6)}
#dot.wait{background:#f59e0b}
#why{font-size:12px;color:#f0a35e}
#pads{flex:1;display:flex;gap:10px;min-height:0}
.col{flex:1;display:flex;flex-direction:column;gap:10px;min-height:0}
.pad{
  flex:1;position:relative;border:2px solid #2c3946;border-radius:16px;
  background:#161c23;overflow:hidden;min-height:110px;
}
.pad::before,.pad::after{
  content:"";position:absolute;background:rgba(124,139,153,.16);pointer-events:none;
}
.pad::before{left:50%;top:14%;bottom:14%;width:1px}
.pad::after{top:50%;left:14%;right:14%;height:1px}
.pad .tag{
  position:absolute;top:8px;left:0;right:0;text-align:center;
  font-size:13px;color:#7c8b99;pointer-events:none;
}
#strafe{
  flex:0 0 64px;position:relative;border:2px solid #2c3946;border-radius:12px;
  background:#161c23;overflow:hidden;
}
#strafe .tag{
  position:absolute;top:3px;left:0;right:0;text-align:center;
  font-size:11px;color:#5a6b7a;pointer-events:none;
}
#strafe::after{
  content:"";position:absolute;left:50%;top:34%;bottom:8%;width:2px;
  background:#2c3946;transform:translateX(-1px);pointer-events:none;
}
.knob{
  position:absolute;width:72px;height:72px;border-radius:50%;background:#2f81c9;
  left:50%;top:50%;transform:translate(-50%,-50%);pointer-events:none;
  box-shadow:0 2px 10px rgba(0,0,0,.5);
}
.sknob{
  position:absolute;width:64px;height:36px;border-radius:10px;background:#2f81c9;
  left:50%;top:62%;transform:translate(-50%,-50%);pointer-events:none;
  box-shadow:0 2px 8px rgba(0,0,0,.5);
}
#btns,#btns2,#sounds{display:flex;gap:7px}
#btns button,#btns2 button,#sounds button{
  flex:1;min-width:0;border:1px solid #304050;background:#1e2732;color:#e6edf3;
  font-weight:600;cursor:pointer;
}
#btns button,#btns2 button{padding:11px 0;font-size:14px;border-radius:12px}
#sounds button{padding:7px 2px;font-size:12px;border-radius:9px;background:#18202a;color:#cbd5e1}
#btns button:active,#btns2 button:active,#sounds button:active{filter:brightness(1.2)}
#btns button:disabled,#btns2 button:disabled{opacity:.42;cursor:not-allowed}
#sit.on{background:#7d3ac1;border-color:#9b5cd9}
#mouth.on{background:#b8641f;border-color:#d9822b}
#limp{background:#3f3a1c;border-color:#8a7a26}
#limp.stand{background:#1f6b45;border-color:#2e8b57}
#limp.armed{background:#b03030;border-color:#ff6b6b;color:#fff}
#stop{background:#5a2430;border-color:#8a3040}
`,G=document.createElement("style");G.textContent=Q;document.head.appendChild(G);const f={vx:.4,vy:.3,wz:1,head:.6},Z=.08,R=3e3,tt={STANDING:"站立",WALKING:"行走",SITTING:"坐下",RISING_UP:"起立中",SKILL:"动作中",CUSTOM_POLICY:"自定义策略",FALLEN:"倒地",RECOVERING:"自动起身",LIMP:"已卸力"},et=[{tag:"greet",label:"问候"},{tag:"chirp",label:"短鸣"},{tag:"coo",label:"咕咕"},{tag:"inquire",label:"询问"},{tag:"peck",label:"啄击"},{tag:"alarm",label:"警报"},{tag:"wheee",label:"滑翔"}],s=t=>document.getElementById(t),$=s("dot"),z=s("stxt"),M=s("why"),F=s("sit"),nt=s("stand"),C=s("mouth"),E=s("limp"),ot=s("stop"),U=Array.from(document.querySelectorAll("[data-skill]")),at=s("sounds"),L=J(),n={vx:0,vy:0,wz:0,hp:0,hyaw:0},i={};let B=!1,g=!1,m=null,S=0,v=null,T=!1,u=null,K=0;function st(t){!v||v.readyState!==WebSocket.OPEN||v.send(JSON.stringify(t))}function b(t){const e=Math.hypot(n.vx,n.vy,n.wz)>=Z;st({type:"cmd",vx:e?n.vx:0,vy:e?n.vy:0,wz:e?n.wz:0,headPitch:n.hp,headYaw:n.hyaw,sit:B,mouth:g,...t})}function O(t){B=t,F.className=B?"on":""}function P(t){g=t,C.className=g?"on":"",C.textContent=g?"闭嘴":"张嘴"}function W(){return m?.limp?"start":"limp"}function D(){const t=performance.now(),e=W();if(u&&(u!==e||t>K)&&(u=null),u){E.textContent=u==="limp"?"再点一次卸力":"再点一次启动",E.className="armed";return}E.textContent=e==="start"?"启动":"卸力",E.className=e==="start"?"stand":""}function A(){if(!T){$.className="",z.textContent="未连接，正在重连…",M.textContent=L!=="default"?`房间 ${L}`:"";return}if(S===0&&!m){$.className="wait",z.textContent="已连中继 · 等待电脑打开仿真台",M.textContent=L!=="default"?`房间 ${L}`:"";return}if($.className="online",m){const t=m,e=tt[t.state]??t.state;z.textContent=`${e} · 舵机 15/15 · 电池 ${t.busVoltage.toFixed(2)} V · ${t.activeLabel}`,M.textContent=`Roll ${t.eulerDeg[0]>=0?"+":""}${t.eulerDeg[0].toFixed(0)}° Pitch ${t.eulerDeg[1]>=0?"+":""}${t.eulerDeg[1].toFixed(0)}°`;const l=t.state==="STANDING";for(const x of U)x.disabled=!l;const a=t.state==="STANDING"||t.state==="WALKING"||t.state==="SITTING";C.disabled=!a,!a&&g&&P(!1),D()}else z.textContent="已连接 MiniDuck 仿真台",M.textContent=""}function Y(t,e,l){let a=null;const x=o=>{const r=t.getBoundingClientRect(),c=r.left+r.width/2,d=r.top+r.height/2,h=Math.max(24,Math.min(r.width,r.height)/2-40);let y=o.clientX-c,k=o.clientY-d,p=Math.hypot(y,k);p>h&&(y=y*h/p,k=k*h/p,p=h),e.style.transform=`translate(calc(-50% + ${y}px),calc(-50% + ${k}px))`;const N=p<h*.08?0:p/h,X=N>0?y/p*N:0,j=N>0?k/p*N:0;l(X,j)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId;try{t.setPointerCapture(a)}catch{}x(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(x(o),o.preventDefault())});const w=o=>{o.pointerId===a&&(a=null,e.style.transform="translate(-50%,-50%)",l(0,0))};t.addEventListener("pointerup",w),t.addEventListener("pointercancel",w)}function rt(t,e,l){let a=null;const x=o=>{const r=t.getBoundingClientRect(),c=Math.max(20,r.width/2-36);let d=o.clientX-(r.left+r.width/2);d>c?d=c:d<-c&&(d=-c),e.style.transform=`translate(calc(-50% + ${d}px),-50%)`,l(Math.abs(d)<c*.08?0:d/c)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId;try{t.setPointerCapture(a)}catch{}x(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(x(o),o.preventDefault())});const w=o=>{o.pointerId===a&&(a=null,e.style.transform="translate(-50%,-50%)",l(0))};t.addEventListener("pointerup",w),t.addEventListener("pointercancel",w)}Y(s("joy"),s("knob"),(t,e)=>{n.vx=-e*f.vx,n.wz=-t*f.wz});rt(s("strafe"),s("sknob"),t=>{n.vy=-t*f.vy});Y(s("head"),s("hknob"),(t,e)=>{n.hyaw=-t*f.head,n.hp=e*f.head});function I(){for(const t of Object.keys(i))delete i[t];n.vx=0,n.vy=0,n.wz=0,b({hardStop:!0})}for(const t of U)t.addEventListener("click",()=>{O(!1),P(!1),b({skill:t.dataset.skill??null})});F.addEventListener("click",()=>{O(!0),n.vx=0,n.vy=0,n.wz=0,b()});nt.addEventListener("click",()=>{O(!1),n.vx=0,n.vy=0,n.wz=0,b()});C.addEventListener("click",()=>{C.disabled||(P(!g),b())});E.addEventListener("click",()=>{const t=W(),e=performance.now();if(u!==t||e>K){u=t,K=e+R,D(),window.setTimeout(D,R+50);return}u=null,t==="limp"&&I(),b({limpOp:t}),D()});ot.addEventListener("click",I);for(const t of et){const e=document.createElement("button");e.textContent=t.label,e.addEventListener("click",()=>b({sound:t.tag})),at.appendChild(e)}const _={KeyW:"w",KeyS:"s",KeyA:"a",KeyD:"d",KeyQ:"q",KeyE:"e"};function q(){n.vx=((i.w?1:0)-(i.s?1:0))*f.vx,n.vy=((i.a?1:0)-(i.d?1:0))*f.vy,n.wz=((i.q?1:0)-(i.e?1:0))*f.wz}window.addEventListener("keydown",t=>{if(t.code==="Space"){t.preventDefault(),I();return}const e=_[t.code];e&&(i[e]=!0,q())});window.addEventListener("keyup",t=>{const e=_[t.code];e&&(delete i[e],q())});window.addEventListener("blur",I);document.addEventListener("visibilitychange",()=>{document.hidden&&I()});function V(){const t=H("controller",L),e=new WebSocket(t);v=e,e.onopen=()=>{T=!0,A()},e.onmessage=l=>{try{const a=JSON.parse(String(l.data));a.type==="status"?(m=a,S=Math.max(S,1),A()):a.type==="peers"&&(S=a.sims,S===0&&(m=null),A())}catch{}},e.onclose=()=>{v===e&&(v=null),T=!1,A(),window.setTimeout(V,1200)},e.onerror=()=>{e.close()}}V();window.setInterval(()=>{T&&b()},50);
