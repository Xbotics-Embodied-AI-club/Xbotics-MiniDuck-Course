import{g as J,p as Q,a as Z}from"./remoteLink-BuCsOHth.js";const tt=`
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
`,G=document.createElement("style");G.textContent=tt;document.head.appendChild(G);const f={vx:.4,vy:.3,wz:1,head:.6},et=.08,P=3e3,nt={STANDING:"站立",WALKING:"行走",SITTING:"坐下",RISING_UP:"起立中",SKILL:"动作中",CUSTOM_POLICY:"自定义策略",FALLEN:"倒地",RECOVERING:"自动起身",LIMP:"已卸力"},ot=[{tag:"greet",label:"问候"},{tag:"chirp",label:"短鸣"},{tag:"coo",label:"咕咕"},{tag:"inquire",label:"询问"},{tag:"peck",label:"啄击"},{tag:"alarm",label:"警报"},{tag:"wheee",label:"滑翔"}],s=t=>document.getElementById(t),D=s("dot"),L=s("stxt"),S=s("why"),F=s("sit"),at=s("stand"),z=s("mouth"),C=s("limp"),st=s("stop"),U=Array.from(document.querySelectorAll("[data-skill]")),rt=s("sounds"),g=J(),n={vx:0,vy:0,wz:0,hp:0,hyaw:0},i={};let B=!1,m=!1,v=null,I=0,w=null,$=!1,W=!1,u=null,R=0;function it(t){!w||w.readyState!==WebSocket.OPEN||w.send(JSON.stringify(t))}function b(t){const e=Math.hypot(n.vx,n.vy,n.wz)>=et;it({type:"cmd",vx:e?n.vx:0,vy:e?n.vy:0,wz:e?n.wz:0,headPitch:n.hp,headYaw:n.hyaw,sit:B,mouth:m,...t})}function K(t){B=t,F.className=B?"on":""}function O(t){m=t,z.className=m?"on":"",z.textContent=m?"闭嘴":"张嘴"}function Y(){return v?.limp?"start":"limp"}function T(){const t=performance.now(),e=Y();if(u&&(u!==e||t>R)&&(u=null),u){C.textContent=u==="limp"?"再点一次卸力":"再点一次启动",C.className="armed";return}C.textContent=e==="start"?"启动":"卸力",C.className=e==="start"?"stand":""}function N(){if(W){D.className="",L.textContent="在线纯静态页面不支持手机遥控",S.textContent="请在本机运行 serve.py 后扫码打开";return}if(!$){D.className="",L.textContent="未连接，正在重连…",S.textContent=g!=="default"?`房间 ${g}`:"";return}if(I===0&&!v){D.className="wait",L.textContent="已连中继 · 等待电脑打开仿真台",S.textContent=g!=="default"?`房间 ${g}`:"";return}if(D.className="online",v){const t=v,e=nt[t.state]??t.state;L.textContent=`${e} · 舵机 15/15 · 电池 ${t.busVoltage.toFixed(2)} V · ${t.activeLabel}`,S.textContent=`Roll ${t.eulerDeg[0]>=0?"+":""}${t.eulerDeg[0].toFixed(0)}° Pitch ${t.eulerDeg[1]>=0?"+":""}${t.eulerDeg[1].toFixed(0)}°`;const l=t.state==="STANDING";for(const x of U)x.disabled=!l;const a=t.state==="STANDING"||t.state==="WALKING"||t.state==="SITTING";z.disabled=!a,!a&&m&&O(!1),T()}else L.textContent="已连接 MiniDuck 仿真台",S.textContent=""}function _(t,e,l){let a=null;const x=o=>{const r=t.getBoundingClientRect(),c=r.left+r.width/2,d=r.top+r.height/2,h=Math.max(24,Math.min(r.width,r.height)/2-40);let k=o.clientX-c,E=o.clientY-d,p=Math.hypot(k,E);p>h&&(k=k*h/p,E=E*h/p,p=h),e.style.transform=`translate(calc(-50% + ${k}px),calc(-50% + ${E}px))`;const A=p<h*.08?0:p/h,j=A>0?k/p*A:0,H=A>0?E/p*A:0;l(j,H)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId;try{t.setPointerCapture(a)}catch{}x(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(x(o),o.preventDefault())});const y=o=>{o.pointerId===a&&(a=null,e.style.transform="translate(-50%,-50%)",l(0,0))};t.addEventListener("pointerup",y),t.addEventListener("pointercancel",y)}function lt(t,e,l){let a=null;const x=o=>{const r=t.getBoundingClientRect(),c=Math.max(20,r.width/2-36);let d=o.clientX-(r.left+r.width/2);d>c?d=c:d<-c&&(d=-c),e.style.transform=`translate(calc(-50% + ${d}px),-50%)`,l(Math.abs(d)<c*.08?0:d/c)};t.addEventListener("pointerdown",o=>{if(a===null){a=o.pointerId;try{t.setPointerCapture(a)}catch{}x(o),o.preventDefault()}}),t.addEventListener("pointermove",o=>{o.pointerId===a&&(x(o),o.preventDefault())});const y=o=>{o.pointerId===a&&(a=null,e.style.transform="translate(-50%,-50%)",l(0))};t.addEventListener("pointerup",y),t.addEventListener("pointercancel",y)}_(s("joy"),s("knob"),(t,e)=>{n.vx=-e*f.vx,n.wz=-t*f.wz});lt(s("strafe"),s("sknob"),t=>{n.vy=-t*f.vy});_(s("head"),s("hknob"),(t,e)=>{n.hyaw=-t*f.head,n.hp=e*f.head});function M(){for(const t of Object.keys(i))delete i[t];n.vx=0,n.vy=0,n.wz=0,b({hardStop:!0})}for(const t of U)t.addEventListener("click",()=>{K(!1),O(!1),b({skill:t.dataset.skill??null})});F.addEventListener("click",()=>{K(!0),n.vx=0,n.vy=0,n.wz=0,b()});at.addEventListener("click",()=>{K(!1),n.vx=0,n.vy=0,n.wz=0,b()});z.addEventListener("click",()=>{z.disabled||(O(!m),b())});C.addEventListener("click",()=>{const t=Y(),e=performance.now();if(u!==t||e>R){u=t,R=e+P,T(),window.setTimeout(T,P+50);return}u=null,t==="limp"&&M(),b({limpOp:t}),T()});st.addEventListener("click",M);for(const t of ot){const e=document.createElement("button");e.textContent=t.label,e.addEventListener("click",()=>b({sound:t.tag})),rt.appendChild(e)}const q={KeyW:"w",KeyS:"s",KeyA:"a",KeyD:"d",KeyQ:"q",KeyE:"e"};function V(){n.vx=((i.w?1:0)-(i.s?1:0))*f.vx,n.vy=((i.a?1:0)-(i.d?1:0))*f.vy,n.wz=((i.q?1:0)-(i.e?1:0))*f.wz}window.addEventListener("keydown",t=>{if(t.code==="Space"){t.preventDefault(),M();return}const e=q[t.code];e&&(i[e]=!0,V())});window.addEventListener("keyup",t=>{const e=q[t.code];e&&(delete i[e],V())});window.addEventListener("blur",M);document.addEventListener("visibilitychange",()=>{document.hidden&&M()});function X(){const t=Z("controller",g),e=new WebSocket(t);w=e,e.onopen=()=>{$=!0,N()},e.onmessage=l=>{try{const a=JSON.parse(String(l.data));a.type==="status"?(v=a,I=Math.max(I,1),N()):a.type==="peers"&&(I=a.sims,I===0&&(v=null),N())}catch{}},e.onclose=()=>{w===e&&(w=null),$=!1,N(),window.setTimeout(X,1200)},e.onerror=()=>{e.close()}}Q(g).then(t=>{if(!t){W=!0,N();return}X()});window.setInterval(()=>{$&&b()},50);
