import * as T from "three";

const vertexShader = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0., 1.);
}`;

function screen(fragmentShader, uniforms = {}) {
  const scene = new T.Scene();
  const camera = new T.Camera();
  const mat = new T.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  scene.add(quad);
  return { scene, camera, mat };
}

// A panoramic watercolour cloud bank is painted once into a local lookup
// texture. Its lower half is reflected and rippled by the water pass.
const atmosphere = `
uniform bool dusk;
varying vec2 vUv;
float hash(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
  p3+=dot(p3, p3.yzx + 33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float noise(vec2 p){
  vec2 i=floor(p);
  vec2 f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
             mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
}
float fbm(vec2 p){
  mat2 turn=mat2(1.57,-1.273,1.273,1.57);
  float d=noise(p);
  p=turn*p+vec2(4.6,3.2);d+=.52*noise(p);
  p=turn*p+vec2(12.1,6.3);d+=.3*noise(p);
  p=turn*p+vec2(7.1,13.5);d+=.155*noise(p);
  p=turn*p+vec2(13.4,15.1);d+=.063*noise(p);
  return d*.491;
}
float puff(vec2 p,vec3 ball){
  return ball.z-length(p-ball.xy);
}
float profile(vec2 p){
  float d=puff(p,vec3(-.875,.084,.245));
  d=max(d,puff(p,vec3(-.735,.214,.142)));
  d=max(d,puff(p,vec3(-.94,.254,.158)));
  d=max(d,puff(p,vec3(-.61,.112,.109)));
  d=max(d,puff(p,vec3(-.491,.092,.102)));
  d=max(d,puff(p,vec3(-.4,.042,.083)));
  d=max(d,puff(p,vec3(-.336,.023,.06)));
  d=max(d,puff(p,vec3(.355,-.027,.107)));
  d=max(d,puff(p,vec3(.513,.09,.122)));
  d=max(d,puff(p,vec3(.623,.216,.104)));
  d=max(d,puff(p,vec3(.772,.139,.196)));
  d=max(d,puff(p,vec3(.848,.308,.161)));
  d=max(d,puff(p,vec3(1.074,.192,.248)));
  d=max(d,puff(p,vec3(1.203,.411,.26)));
  return max(d,.044-.023*cos(24.*p.x)-p.y);
}
void main(){
  vec2 p=vec2((vUv.x-.5)*3.55,vUv.y*1.36);
  float height=clamp(p.y,0.,1.);
  vec3 sky=mix((dusk?vec3(.997,.911,.924):vec3(.845,.956,1.)),(dusk?vec3(.451,.679,.937):vec3(.273,.741,.994)),smoothstep(0.,.723,height));
  sky=mix(sky,(dusk?vec3(.348,.414,.817):vec3(.219,.57,.953)),smoothstep(.48,1.21,p.y));
  float sun=length(p-vec2(-.558,.795));
  sky+=(dusk?vec3(.291,.162,.074):vec3(.298,.23,.127))*exp(-2.64*sun*sun);
  float high=fbm(vec2(2.4*p.x,21.*p.y-6.73*p.x));
  sky=mix(sky,vec3(.934,.988,1.),.315*smoothstep(.51,.736,high)*smoothstep(.163,.65,height));
  float n=fbm(17.7*p+4.24);
  float fn=fbm(92.*p);
  float turb=(n-.5)*.114+(fn-.5)*.019;
  float farAway=fbm(vec2(p.x*5.36,p.y*12.17));
  float d2=.186+max(0.,abs(p.x)-.263)*.171+farAway*.207-.128-p.y;
  sky=mix(sky,vec3(.961,.99,1.),smoothstep(-.017,.036,d2+turb*.55)*.842);
  float d=profile(p)+turb;
  float inside=smoothstep(-.005,.003,d);
  float face=profile(p+vec2(-.044,.049))+turb;
  float inner=profile(p+vec2(-.084,.105))+turb*1.34;
  vec3 cloud=vec3(.994,.995,1.);
  cloud=mix(cloud,vec3(.867,.947,1.),smoothstep(-.018,.039,face)*.64);
  cloud=mix(cloud,vec3(.693,.873,.989),smoothstep(-.031,.017,inner)*.59);
  cloud=mix(cloud,vec3(1.),.42*smoothstep(.45,.65,fn)*smoothstep(-.04,.03,d));
  cloud=mix(cloud,vec3(.984,.998,1.),(1.-smoothstep(.0,.12,p.y)));
  sky=mix(sky,cloud,inside);
  sky+=vec3(.091,.064,.032)*exp(-41.*abs(d));
  // Two high, wind-stretched wisps.
  float s=p.y-.629-.292*p.x-.033*sin(p.x*3.);
  sky=mix(sky,(dusk?vec3(.995,.944,.973):vec3(.977,.996,1.)),(1.-smoothstep(.0008,.007,abs(s)))*.369*(.5+.38*cos(7.*p.x)));
  sky=mix(sky,vec3(.936,.994,1.),(1.-smoothstep(.0,.005,abs(s+.014)))*.239*(.5+.38*cos(7.*p.x)));
  sky=mix(sky,vec3(.97,.998,1.),.872*(1.-smoothstep(.002,.073,p.y)));
  gl_FragColor=vec4(sky,1.);
}`;

const shore = `
uniform bool dusk;
varying vec2 vUv;
uniform sampler2D figure;
uniform sampler2D panorama;
uniform vec2 aspect;
uniform vec2 pixel;
uniform vec2 texel;
uniform vec2 footL;
uniform vec2 footR;
uniform vec2 floorOrigin;
uniform float energyL;
uniform float energyR;
uniform float units;
uniform float horizon;
uniform float yaw;
uniform float seconds;
uniform float stage;
uniform float quality;
uniform vec2 halo;
uniform vec2 axisA;
uniform vec2 axisB;
uniform float light;
float sq(float x){return x*x;}
float band(float x,float width){
  return 1.-smoothstep(0.,width,abs(x));
}
float grain(vec2 p){
  return fract(52.982*fract(.06711056*p.x+.00583715*p.y));
}
vec4 resolve(vec2 uv){
  if(quality<.1)return texture2D(figure,uv);
  vec2 d=pixel*.263;
  vec4 col=texture2D(figure,uv+vec2(d.x,d.y))
    +texture2D(figure,uv-vec2(d.x,d.y))
    +texture2D(figure,uv+vec2(-d.x,d.y))
    +texture2D(figure,uv+vec2(d.x,-d.y));
  return col*.25;
}
vec3 encode(vec3 c){
  return mix(12.92*c,1.055*pow(max(vec3(0.),c),vec3(.416666667))-.055,step(.0031308,c));
}
vec3 atmosphere(vec2 p){
  return texture2D(panorama,vec2(.5+p.x/3.55,clamp(p.y/1.36,0.,.999))).rgb;
}
float shadow(vec2 p,vec2 centre,float strength){
  vec2 d=(p-centre)*aspect/units;
  return strength*(.619*exp(-sq(d.x/.061)-sq(d.y/.0075))+.228*exp(-sq(d.x/.115)-sq(d.y/.024)));
}
float aura(vec2 uv){
  vec2 q=(uv-halo)*aspect;
  vec2 a=axisA*aspect,b=axisB*aspect;
  float det=a.x*b.y-b.x*a.y;
  float inv=1./max(.000001,abs(det));
  vec2 k=vec2(b.y*q.x-b.x*q.y,a.x*q.y-a.y*q.x)*inv;
  vec2 s=normalize(k+vec2(.0000001));
  float angle=max(1e-4,length(vec2(b.y*s.x-a.y*s.y,-b.x*s.x+a.x*s.y)));
  float r=abs(length(k)-1.)*abs(det)/angle;
  // Inside the ellipse the closest side stays near the minor radius.
  // Using the radial gradient at the centre draws a dark spoke as the
  // halo rotates. Blend in the distance to the projected inner arc.
  float tr=dot(a,a)+dot(b,b);
  float major=sqrt(max(.0000001,.5*(tr+sqrt(max(0.,tr*tr-4.*det*det)))));
  float minor=abs(det)/major;
  float crossTerm=a.x*a.y+b.x*b.y;
  vec2 majorHint=vec2(major*major-a.y*a.y-b.y*b.y,crossTerm);
  vec2 tangent=length(majorHint)>.000001?normalize(majorHint):vec2(0.,1.);
  float along=dot(q,tangent)/major;
  float across=abs(dot(q,vec2(-tangent.y,tangent.x)));
  float gap=abs(minor*sqrt(max(0.,1.-along*along))-across);
  r=mix(gap,r,smoothstep(.539,.935,length(k)));
  r=max(r,length(q)-major);
  return (.415*exp(-r/(units*.0081))+.123*exp(-r/(units*.025)))*smoothstep(.000003,.0001,abs(det));
}
float currents(vec2 p,float t){
  vec2 f=p;
  for(int i=0;i<3;i++){
    f+=.393*sin(f.yx*vec2(1.714,1.112)+float(i)*1.34+t*.45);
    f+=.129*cos(f.xy*vec2(2.13,2.716)-t*.6);
    f=mat2(.83,.56,-.56,.83)*f;
  }
  return abs(sin(f.x*2.+sin(f.y*2.))+cos(f.y*2.84+.43*cos(f.x)));
}
vec3 water(vec2 uv,vec2 skyPos){
  float y=max(.001,horizon-uv.y);
  float f=clamp(y/max(.16,horizon),0.,1.);
  vec2 q=vec2(skyPos.x*6.4/(f+.49),12.46/(f+.334)+sin(yaw)*.5);
  float t=seconds;
  float ripple=sin(q.y*5.3+2.91*sin(q.x*3.12+t*.72)+t)*.5+.5*sin(q.x*9.342+q.y*14.+.64*t);
  float ripple2=sin(q.y*12.17+t-2.67*sin(q.x*7.2+1.112*t)+ripple*.52);
  float caustic=currents(q*.689,t);
  float glint=pow(max(0.,ripple2),13.)*pow(max(0.,ripple),3.);
  vec3 reflection=atmosphere(vec2(skyPos.x+.035*ripple,abs(skyPos.y)*1.12+.024*ripple));
  vec3 sea=mix((dusk?vec3(.351,.585,.879):vec3(.203,.709,.955)),(dusk?vec3(.638,.792,.944):vec3(.485,.896,.968)),smoothstep(.0,.74,f));
  sea=mix(sea,(dusk?vec3(.824,.856,.983):vec3(.714,.939,.983)),.607*smoothstep(.62,.979,f));
  sea=mix(sea,reflection,.369+.126*ripple);
  sea+=vec3(.036,.025,.021)*ripple2;
  sea=mix(sea,vec3(.948,.998,1.),.389*(1.-smoothstep(.0,.217,caustic))*smoothstep(.19,.87,f));
  sea+=vec3(.215,.198,.197)*glint;
  sea=mix(sea,vec3(.982,.999,1.),.52*band(y,.008)+.34*band(y,.025));
  // A step can put one foot farther from the viewer. Each reflection
  // starts near the corresponding contact point on the water.
  float l=energyL*exp(-sq((uv.x-footL.x)*aspect.x/(units*.105)));
  float r=energyR*exp(-sq((uv.x-footR.x)*aspect.x/(units*.105)));
  float bottom=(.028*floorOrigin.y+l*footL.y+r*footR.y)/(.028+l+r);
  vec2 flip=vec2(uv.x+ripple*units*.007,2.*bottom-uv.y+units*.005*ripple2);
  if(uv.y<bottom&&bottom-uv.y<.51*units){
    vec4 ref=texture2D(figure,flip);
    sea=mix(sea,encode(ref.rgb/max(ref.a,.001))*vec3(.725,.903,1.),ref.a*.45*exp((uv.y-bottom)*8./units));
  }
  vec2 stone=(uv-floorOrigin)*aspect/units;
  float len=length(vec2(stone.x,stone.y*6.06));
  float ring=band(len-.291-.044*sin(t*1.7),.015)+.47*band(len-.409-.061*sin(t*1.7),.013);
  sea=mix(sea,vec3(.997,1.,1.),.699*ring);
  return sea;
}
void main(){
  vec2 uv=vUv;
  vec4 model=resolve(uv);
  float alpha=model.a;
  vec3 base=encode(model.rgb/max(.001,alpha));
  if(stage>2.5){
    gl_FragColor=vec4(base,alpha);
    return;
  }
  vec2 p=vec2((uv.x-.5)*aspect.x*.956+.197*sin(yaw)+seconds*.00064,(uv.y-horizon)*.99);
  vec3 bg;
  if(stage<.5){
    if(uv.y>horizon)bg=atmosphere(p);
    else bg=water(uv,p);
    vec2 d=(uv-.5)*aspect;
    float beam=.594*d.y-d.x;
    bg+=vec3(.041,.033,.023)*band(beam-.407,.093);
    bg+=vec3(.025,.018,.013)*band(beam-.307,.014);
    bg=mix(bg,vec3(.953,.991,1.),.179*exp(-1.89*dot(d,d)));
  }else if(stage<1.5){
    bg=mix(vec3(.824,.899,.952),vec3(.995,.997,1.),.38+.62*smoothstep(.05,.84,uv.y));
    bg+=vec3(.024,.014,.0)*smoothstep(.41,.97,uv.x);
  }else{
    bg=mix((dusk?vec3(.121,.117,.223):vec3(.11,.157,.294)),(dusk?vec3(.35,.381,.582):vec3(.237,.419,.619)),exp(-3.37*dot((uv-.52)*aspect,(uv-.52)*aspect)));
  }
  float s=shadow(uv,footL,energyL)+shadow(uv,footR,energyR);
  vec2 ground=(uv-floorOrigin)*aspect/units;
  s+=.151*exp(-sq(ground.x/.263)-sq(ground.y/.048));
  bg=mix(bg,bg*(dusk?vec3(.401,.362,.576):vec3(.267,.511,.729)),clamp(s,0.,1.));
  float a=aura(uv)*light;
  bg+=(dusk?vec3(.499,.106,.192):vec3(.041,.367,.466))*a;
  bg+=(grain(gl_FragCoord.xy)-.5)/275.;
  vec3 finalColor=mix(bg,base,alpha);
  gl_FragColor=vec4(finalColor,1.);
}`;

export function backdrop(renderer) {
  const sky = new T.WebGLRenderTarget(2520, 962, { depthBuffer: false });
  // Repaint the panorama only when the sky palette changes. The scene
  // keeps one render target even after repeated model switches.
  const dusk = { value: null };
  const painter = screen(atmosphere, { dusk });
  function setDusk(value) {
    if (dusk.value === value) return;
    dusk.value = value;
    renderer.setRenderTarget(sky);
    renderer.render(painter.scene, painter.camera);
    renderer.setRenderTarget(null);
  }
  const uniforms = { dusk };
  for (const key of [
    "aspect",
    "pixel",
    "texel",
    "footL",
    "footR",
    "floorOrigin",
    "halo",
    "axisA",
    "axisB",
  ])
    uniforms[key] = { value: new T.Vector2() };
  for (const key of [
    "units",
    "horizon",
    "yaw",
    "seconds",
    "stage",
    "quality",
    "energyL",
    "energyR",
    "light",
  ])
    uniforms[key] = { value: 0 };
  uniforms.figure = { value: null };
  uniforms.panorama = { value: sky.texture };
  const pass = screen(shore, uniforms);
  function dispose() {
    sky.dispose();
    for (const layer of [painter, pass]) {
      layer.mat.dispose();
      layer.scene.children[0].geometry.dispose();
    }
  }
  return { pass, uniforms, setDusk, dispose };
}
