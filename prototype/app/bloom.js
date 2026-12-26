'use strict';
/* The day's batch as one living thing. Each reply lights it from inside, each skip leaves a dark bubble. */
const NOISE=`
float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<3;i++){s+=a*n(p);p=mat2(1.6,1.2,-1.2,1.6)*p;a*=.5;}return s/.875;}
`;
const VS=`#version 300 es
in vec2 a;void main(){gl_Position=vec4(a,0,1);}`;
const BLOOM_FS=`#version 300 es
precision highp float;out vec4 o;uniform vec2 uR;uniform float uT,uP,uIn,uDark;uniform vec4 uH;uniform vec2 uM;uniform int uN;uniform vec4 C[40];uniform vec4 D[40];
`+NOISE+`
/* C: bubble x, y, light, bubble size. D: angle, length, width, open */
void main(){
  vec2 p=(gl_FragCoord.xy*2.-uR)/uR.y*1.13;vec2 raw=p;
  vec2 q=p-uH.xy;float rr=length(q);p+=q/(rr+.03)*uH.z*.045*sin(rr*13.-uH.w*9.)*exp(-rr*2.);
  p-=uM*.03*length(p);
  float px=2.2/uR.y;
  vec2 wv=vec2(n(p*2.1+uT*.05),n(p*2.1+vec2(9.,-uT*.045)))-.5;
  vec2 wf=vec2(n(p*7.+3.),n(p*7.+13.))-.5;
  float tone=n(p*1.3+vec2(uT*.03,4.));
  vec3 col=vec3(0.);float al=0.;
  for(int j=uN-1;j>=0;j--){
    vec4 dd=D[j];float len=dd.y*dd.w;if(len<.02)continue;float lit=C[j].z;
    vec2 z=p+wv*.16*(.5+dd.y)+wf*.016;
    float ca=cos(dd.x),sa=sin(dd.x);vec2 k=vec2(ca*z.x+sa*z.y,-sa*z.x+ca*z.y);
    k.y+=.10*k.x*k.x*(mod(float(j),2.)<.5?1.:-1.);
    float x=k.x/len;if(x<-.12||x>1.25)continue;
    float xx=clamp(x,0.,1.);
    float prof=sqrt(max(0.,1.-pow(abs(xx*1.62-1.)/ (xx*1.62<1.?1.:.62),2.4)))*mix(.55,1.,smoothstep(0.,.45,xx));
    float W=dd.z*dd.w*prof+.0001;
    float v=(abs(k.y)-W);float vx=(x-1.)*len;float sd=max(v,vx);if(x<0.)sd=max(sd,-k.x);
    float fj=fract(float(j)*.618+.2);
    float soft=px+mix(.0,.055,smoothstep(.45,1.,fj))*smoothstep(.55,1.,dd.y);
    float a=smoothstep(soft,-soft,sd);
    float sh=exp(-max(sd,0.)*20.)*(1.-a)*step(0.,x)*smoothstep(1.2,.8,x);
    col*=1.-sh*(uDark>.5?.42:.16);
    if(a<.002)continue;
    float y=k.y/W;float inside=clamp(-sd/.05,0.,1.);
    float curl=smoothstep(-1.,1.,y+wv.x*1.4);
    float vein=n(vec2(k.y*46.+fj*20.,x*2.6))*.5+.5;
    vec3 c;
    if(uDark>.5){
      vec3 deep=mix(vec3(.02,.17,.20),vec3(.05,.13,.42),fj);
      vec3 tip=mix(vec3(.16,.62,.70),vec3(.30,.46,.95),smoothstep(.3,.7,tone+fj*.3-.1));
      tip=mix(tip,vec3(.86,.62,.84),smoothstep(.55,.95,curl)*.65);
      vec3 cold=mix(deep,tip,smoothstep(.1,1.,xx)*(.35+.55*curl));
      vec3 hot=mix(vec3(.98,.12,.30),vec3(1.,.38,.20),smoothstep(.15,.7,xx+wv.y*.5));
      hot=mix(hot,vec3(1.,.60,.42),smoothstep(.55,.95,xx+curl*.18)*.8);
      hot=mix(hot,vec3(1.,.64,.80),smoothstep(.60,1.,curl)*.6);hot=mix(hot,vec3(.46,.44,.98),smoothstep(.80,1.12,xx+(1.-curl)*.18+wv.x*.5)*.8);
      c=mix(cold,hot,lit);
      c*=mix(.72,1.06,curl)*mix(.9,1.05,vein);
      float rim=pow(1.-inside,2.6)*(1.-smoothstep(px*3.,.05,soft)*.7);
      c=mix(c,mix(vec3(1.,.42,.28),vec3(1.,.80,.62),lit),rim*mix(.75,.6,lit));
    }else{
      vec3 deep=mix(vec3(.36,.43,.86),vec3(.50,.48,.90),fj);
      vec3 tip=mix(vec3(.74,.78,1.),vec3(.93,.86,.98),smoothstep(.2,.8,tone+fj*.4-.2));
      vec3 cold=mix(deep,tip,smoothstep(.05,.85,xx)*(.55+.45*curl));
      vec3 hot=mix(vec3(.80,.12,.12),vec3(.96,.27,.14),smoothstep(.08,.45,xx));
      hot=mix(hot,vec3(1.,.49,.31),smoothstep(.35,.9,xx+wv.y*.6)*(.4+.6*curl));
      hot=mix(hot,vec3(.62,.50,.92),smoothstep(.80,1.12,xx+(1.-curl)*.16+wv.x*.4)*.75);
      c=mix(cold,hot,lit);
      c*=mix(.86,1.04,curl)*mix(.94,1.03,vein);
      float rim=pow(1.-inside,3.);c=mix(c,mix(vec3(.97,.97,1.),vec3(1.,.74,.62),lit),rim*.55);
    }
    float op=a*mix(uDark>.5?.80:.72,.90,lit);
    col=mix(col,c,op);al=al+op*(1.-al);
    /* light escaping from lit petals into what lies around them */
    col+=c*lit*.05*a;
  }
  /* heart */
  float r=length(p*vec2(1.08,.96)+wv*.12);float he=smoothstep(.17,.02,r)*uIn;
  col=mix(col,uDark>.5?mix(vec3(.01,.03,.05),vec3(1.,.80,.42),smoothstep(.09,0.,r)*uP*.9):vec3(.03,.16,.12),he*.88);al=max(al,he*.88);
  /* pollen */
  vec2 gp=raw*30.;vec2 id=floor(gp);float hh=h(id);if(hh>.93){vec2 o2=fract(gp)-.5-(vec2(h(id+3.),h(id+7.))-.5)*.7;float r2=.05+.09*h(id+11.);float s=smoothstep(r2,r2*.2,length(o2))*(.5+.5*sin(uT*1.1+hh*90.))*smoothstep(1.,.3,length(raw));col+=s*al*(uDark>.5?vec3(.85,.9,.55)*.6:vec3(1.)*.5);}
  float pa=al;vec3 pc=min(col,vec3(1.))*1.;
  for(int i=0;i<uN;i++){float sk=C[i].w;if(sk<.01)continue;vec2 k=p-C[i].xy;float d=length(k);
    float R=(.050+.040*fract(float(i)*.618))*sk;float a2=smoothstep(px,-px,d-R);
    float ri=smoothstep(R*.62,R,d);float up=max(dot(k/(d+1e-4),normalize(vec2(-.5,.8))),0.);
    vec3 b=vec3(.010,.012,.03)+mix(vec3(.30,.70,.85),vec3(1.,.45,.3),.5+.5*k.x/R)*ri*(.12+.75*up*up)+vec3(1.)*smoothstep(R*.16,0.,length(k-vec2(-.38,.44)*R))*.5;
    float sh=exp(-max(d-R,0.)*26.)*(1.-a2);pc*=1.-sh*.4;pc=mix(pc,b,a2);pa=mix(pa,1.,a2);}
  pc+=(h(gl_FragCoord.xy+fract(uT)*61.)-.5)*.028*pa;
  o=vec4(pc*1.,pa);o.rgb=min(o.rgb,vec3(pa));
}`;
const GEL_FS=`#version 300 es
precision highp float;out vec4 o;uniform vec2 uR;uniform float uT,uDark,uPulse,uHot;
`+NOISE+`
void main(){vec2 u=gl_FragCoord.xy/uR;vec2 p=vec2(u.x*uR.x/uR.y,u.y)*.42;
  vec2 w=vec2(p.x+p.y*.9,p.y*.5)+.75*vec2(n(p*1.1+vec2(uT*.07,0.)),n(p*1.1+vec2(4.,-uT*.06)));
  float a=fbm(w*1.05+vec2(uT*.035,0.)),b=n(w*1.5+7.-uT*.05);
  vec3 c=mix(vec3(.70,.78,.99),vec3(.98,.76,.88),smoothstep(.30,.62,a));
  c=mix(c,vec3(1.,.47,.42),smoothstep(.44,.72,b)*.95);
  c=mix(c,vec3(1.,.63,.34),smoothstep(.62,.86,b)*.9);
  c=mix(c,vec3(.62,.91,.86),smoothstep(.60,.80,a)*.75);
  c=mix(c,vec3(.90,.95,.52),smoothstep(.74,.90,a*.6+b*.5)*.7);
  float x=u.x+(u.y-.5)*.12;float wx=(x-uPulse*1.5+.2)*4.5;float wave=exp(-wx*wx)*step(.0005,uPulse);
  c=mix(c,vec3(1.,.97,.90),wave*.85);
  c=mix(c,c*1.04+.03,uHot);
  o=vec4(c,1);}`;
function program(cv,fs){const gl=cv.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false});if(!gl)return null;
 const sh=(t,s)=>{const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);if(!gl.getShaderParameter(x,gl.COMPILE_STATUS)&&!gl.isContextLost())console.error(gl.getShaderInfoLog(x));return x};
 const pr=gl.createProgram();gl.attachShader(pr,sh(gl.VERTEX_SHADER,VS));gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,fs));gl.bindAttribLocation(pr,0,'a');gl.linkProgram(pr);if(!gl.getProgramParameter(pr,gl.LINK_STATUS))return null;gl.useProgram(pr);
 gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
 const U={};return{gl,u:k=>U[k]??=gl.getUniformLocation(pr,k),draw(){gl.viewport(0,0,cv.width,cv.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,3)}}}
const calm=matchMedia('(prefers-reduced-motion: reduce)');
const isDark=()=>{const t=document.documentElement.dataset.theme;return t?t==='dark':matchMedia('(prefers-color-scheme: dark)').matches};
/* petals open at the golden angle, small at the heart, large outside */
const petal=(i,n)=>{const f=Math.sqrt((i+.6)/Math.max(n,6)),a=i*2.399963+.6,len=.30+.62*f;return{a,len,w:.13+.17*f,x:Math.cos(a)*len*.70,y:Math.sin(a)*len*.70}};
function Bloom(cv){const G=program(cv,BLOOM_FS);let cells=[],inn=calm.matches?1:0,innV=0,p=0,hit=[0,0,0,0],m=[0,0],mt=[0,0],T=Math.random()*40+10;
 return{ok:!!G,cells:()=>cells,
  set(st){const n=Math.min(st.length,40);if(cells.length!==n){const old=cells;cells=Array.from({length:n},(_,i)=>{return{...petal(i,n),l:old[i]?.l||0,lv:0,s:old[i]?.s||0,sv:0,tl:0,ts:0}})}st.slice(0,40).forEach((v,i)=>{cells[i].tl=v==='done'?1:v==='edited'?.36:0;cells[i].ts=v==='skipped'?1:0});if(calm.matches)cells.forEach(c=>{c.l=c.tl;c.s=c.ts})},
  hold(i,on){if(cells[i])cells[i].hold=on},
  hit(i,a=1){const c=cells[i];if(c&&!calm.matches)hit=[c.x,c.y,a,0]},
  look(x,y){mt=[x,y]},
  at(x,y){let b=-1,d=.2;cells.forEach((c,i)=>{const q=Math.hypot(c.x-x,c.y-y);if(q<d+.04){d=q;b=i}});return b},
  frame(dt){if(!G)return;const k=(v,V,t,s,z)=>{V+=((t-v)*s-V*z)*dt;return[v+V*dt,V]};
   if(calm.matches){inn=1}else{T+=dt;[inn,innV]=k(inn,innV,1,38,7.5)}
   let on=0;cells.forEach(c=>{if(!calm.matches){[c.l,c.lv]=k(c.l,c.lv,c.hold?0:c.tl,70,9);[c.s,c.sv]=k(c.s,c.sv,c.hold?0:c.ts,120,13)}on+=Math.max(0,c.l)});
   const pt=cells.length?on/cells.length:0;p=calm.matches?pt:p+(pt-p)*Math.min(1,dt*4);hit[3]+=dt;hit[2]*=Math.exp(-dt*2.6);m=m.map((v,i)=>v+(mt[i]-v)*Math.min(1,dt*5));
   const{gl,u}=G;gl.uniform2f(u('uR'),cv.width,cv.height);gl.uniform1f(u('uT'),T);gl.uniform1f(u('uP'),p);gl.uniform1f(u('uIn'),inn);gl.uniform1f(u('uDark'),isDark()?1:0);gl.uniform4f(u('uH'),...hit);gl.uniform2f(u('uM'),...m);gl.uniform1i(u('uN'),cells.length);
   if(cells.length){const a=new Float32Array(160),b=new Float32Array(160);cells.forEach((c,i)=>{const o=Math.max(0,Math.min(1.25,inn*1.35-i/cells.length*.35)),l=Math.max(0,c.l),s=Math.max(0,c.s);a.set([c.x,c.y,Math.min(1,l),s],i*4);b.set([c.a+(calm.matches?0:.05*Math.sin(T*.35+i*1.7))+(1-o)*.9,c.len*(.80+.20*l)*(1-.42*Math.min(1,s))*(calm.matches?1:1+.018*Math.sin(T*.6+i)),c.w*(.88+.16*l)*(1-.3*Math.min(1,s)),o],i*4)});gl.uniform4fv(u('C'),a);gl.uniform4fv(u('D'),b)}G.draw()}}}
function Gel(cv){const G=program(cv,GEL_FS);let T=Math.random()*60,pulse=0,hot=0,th=0,sp=1;return{ok:!!G,pulse(){if(!calm.matches)pulse=.001},hot(v){th=v},frame(dt){if(!G)return;if(!calm.matches)T+=dt*sp;sp+=((pulse?5:1+th*1.2)-sp)*Math.min(1,dt*4);hot+=(th-hot)*Math.min(1,dt*8);if(pulse){pulse+=dt*1.5;if(pulse>1)pulse=0}const{gl,u}=G;gl.uniform2f(u('uR'),cv.width,cv.height);gl.uniform1f(u('uT'),T);gl.uniform1f(u('uDark'),isDark()?1:0);gl.uniform1f(u('uPulse'),pulse);gl.uniform1f(u('uHot'),hot);G.draw()}}}
