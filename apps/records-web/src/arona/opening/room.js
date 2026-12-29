import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { V, pi, sin, cos, D, clamp, spotlight } from "./time.js";

const clock = { value: 0 };
const pos = `
 varying vec3 world; varying vec3 n; varying vec2 st;
 void main(){
    world=(modelMatrix*vec4(position,1.)).xyz; n=normalize(mat3(modelMatrix)*normal);
    st=uv;gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
 }`;
const common = `
 varying vec3 world; varying vec3 n; varying vec2 st;
 uniform float time;
 float sat(float a){return clamp(a,0.,1.);}
 float hash21(vec2 p){vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
 q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
 float noise(vec2 p){
   vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
   return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x),mix(hash21(i+vec2(0,1)),hash21(i+1.),f.x),f.y);
 }
 float streak(float d,float a,float b){return smoothstep(a-.016,a+.016,d)*(1.-smoothstep(b-.016,b+.016,d));}
 float shine(vec3 p){
   vec2 v=vec2(p.x+.458*p.z-.831*p.y,p.z-.93*p.y);
   float x=v.x+.139*v.y;
   return sat(streak(x,-4.55,-3.38)+streak(x,-3.309,-2.256)+streak(x,-2.166,-1.048)+streak(x,-.936,2.65))*
     (1.-.65*streak(v.y,-4.178,-4.052));
 }
 float ripples(vec2 p){
   vec2 q=p+vec2(sin(p.y*2.+time*.48),cos(p.x*1.68+time*.608))*.265;
   q+=.087*vec2(cos(2.49*q.x+5.4*q.y-time*.86),sin(3.52*q.y+4.08*q.x+.758*time));
   float e=sin(5.4*q.x+time*.61)+sin(5.2*q.y-time*.43)+.429*sin(q.x*7.2+q.y*5.6+time*.71);
   return 1.-smoothstep(.003,.161,abs(e));
 }`;
function shader(uniforms, frag, opt = {}) {
  return new T.ShaderMaterial({
    uniforms: { time: clock, ...uniforms },
    vertexShader: pos,
    fragmentShader: common + frag,
    ...opt,
  });
}
const rgb = (x) => new T.Color().setHex(x, T.LinearSRGBColorSpace);
function mesh(parent, g, m, x, y, z) {
  const o = new T.Mesh(g, m);
  o.position.set(x, y, z);
  parent.add(o);
  return o;
}
function paint(c1, c2, rim = 0, lit = 1) {
  return shader(
    {
      lit: { value: lit },
      base: { value: rgb(c1) },
      shade: { value: rgb(c2) },
      specular: { value: rim },
    },
    `
 uniform vec3 base,shade;uniform float specular,lit;
 void main(){
   vec3 N=normalize(n);
   vec3 eye=normalize(cameraPosition-world);
   vec3 key=normalize(vec3(.667,.947,-.412));
   float direct=shine(world);
   float band=dot(N,key);
   float flash=pow(max(0.,dot(reflect(-key,N),eye)),16.);
   float a=clamp(.44+.436*band+.238*N.y-.157*N.x-.184*step(band,-.23)+.23*step(.16,band),0.,1.);
   a=mix(a,.73,.46*(1.-lit));
   vec3 color=mix(shade,base,clamp(a+.128*direct,0.,1.));
   color+=vec3(.071,.081,.093)*max(0.,N.z)*(.27+.6*direct);
   color*=1.-lit*.125*(1.-direct);
   color+=vec3(1.,.962,.863)*flash*.4*specular;
   color+=specular*pow(1.-abs(dot(N,eye)),4.)*vec3(.32,.34,.402);
   float floorLight=1.-smoothstep(.03,.77,world.y);
   vec3 reflection=vec3(.25,.87,1.)*floorLight*(.15+.24*ripples(world.xz*1.87+world.y*.924));
   color+=reflection*lit;
   float bloom=0.071+0.051*smoothstep(0.,2.8,world.x);
   color=mix(color,vec3(.784,.885,1.),bloom)+.012*(hash21(gl_FragCoord.xy)-.5);
   gl_FragColor=vec4(color,1.);
 }`,
  );
}
function floor(room) {
  const prints = { value: Array.from({ length: 6 }, () => new T.Vector4(100, 100, 0, 0)) };
  const material = shader(
    { prints },
    `
 uniform vec4 prints[6];
 void main(){
    vec2 p=world.xz;
    vec2 tile=(p+vec2(.19,.03))/.464;
    vec2 edge=abs(fract(tile)-.5);
    float d=max(edge.x,edge.y);
    vec2 a=floor(tile);
    float v=hash21(a);
    float light=shine(world);
    float dim=.74+.26*smoothstep(-3.51,-2.18,p.y);
    vec2 r=p+vec2(time*.013,.012*time);
    vec3 C=mix(vec3(.27,.466,.824),vec3(.36,.809,.974),light*.63+.26*noise(p*1.95)+v*.107)*dim;
    C+=.045*vec3(.52,.94,1.)*sin(9.*r.x+6.*r.y);
    float groove=smoothstep(.488,.5,d);
    C-=vec3(.107,.148,.134)*groove;
    C+=vec3(.089,.174,.158)*smoothstep(.47,.482,d)*(1.-smoothstep(.48,.493,d));
    float beam=smoothstep(-.276,.18,sin((r.x+r.y*.43)*4.532))*light;
    C+=vec3(.094,.154,.175)*beam;
    float sheen=.57*ripples(r*1.831)+.497*ripples(1.728*r+vec2(.051,-.029)+.022*cos(r*5.+time*.307));
    C+=sheen*vec3(.343,.422,.413);
    float wave=noise(14.*r+vec2(2.,6.));
    C+=vec3(.47,.644,.661)*smoothstep(.886,.994,wave)*beam;
    C=mix(C,vec3(.56,.89,1.),.196*(1.-light));
    // Contact under each shoe, soft blue cast shadow and concentric ripples.
    float ring=0.,sh=0.;
    for(int j=0;j<6;j++){
      vec4 heel=prints[j];
      vec2 local=p-heel.xy-vec2(.0,.039);
      float d=length(local*.908);
      if(d<.79&&heel.w>0.){
        vec2 base=local*vec2(1.,.494);
        float contact=1.-smoothstep(.031,.087+.059*heel.z,length(base));
        vec2 dir=vec2(-.889,.457);
        vec2 pen=local-dir*clamp(dot(local,dir),0.,.369);
        float castShadow=1.-smoothstep(.048,.136+.11*d,length(pen));
        sh=max(sh,heel.w*(.401*contact*(1.-.622*heel.z)+.275*castShadow*(1.-smoothstep(.038,.583,d))));
        float f=fract((d-.176*time+.195*float(j))/.227);
        float q=1.-smoothstep(.009,.069,abs(f-.5));
        ring+=heel.w*(1.-heel.z)*q*(1.-smoothstep(.12,.38,d))*(.38+.16*sin(time*3.+float(j)*4.));
      }
    }
    C=mix(C,vec3(.133,.248,.623),sh);
    C+=vec3(.59,.57,.52)*min(1.,ring);
    gl_FragColor=vec4(C,1.);
 }`,
  );
  const ground = mesh(room, new T.PlaneGeometry(14, 7.4), material, 0, -0.004, 0.14);
  ground.rotation.x = -pi / 2;
  const shoe = V();
  return (cast, t) => {
    for (const [j, actor] of cast.entries()) {
      const feet = j === 2 ? ["foot_l", "foot_r"] : ["FootL", "FootR"];
      for (const [i, key] of feet.entries()) {
        actor.scene.getObjectByName(key).getWorldPosition(shoe);
        const w = j === 2 ? clamp((t - 5.073) / 0.195) : 1;
        prints.value[2 * j + i].set(
          shoe.x,
          shoe.z,
          clamp((shoe.y - (j === 2 ? 0.087 : 0.081)) / 0.062),
          w,
        );
      }
    }
  };
}
function ocean(room) {
  // All scenery is evaluated by the renderer. Cloud edges are unions of
  // soft lobes. Wind moves them across the sky independently of the sea.
  const sky = shader(
    {},
    `
 float lobe(vec2 p,vec4 o){
   vec2 q=(p-o.xy)/o.zw;
   return (length(q)-1.)*o.w;
 }
 float cloudBank(vec2 p){
   float a=lobe(p,vec4(-.48,.12,.35,.157));
   a=min(a,lobe(p,vec4(-.263,.158,.304,.222)));
   a=min(a,lobe(p,vec4(-.031,.219,.252,.304)));
   a=min(a,lobe(p,vec4(.233,.183,.237,.209)));
   a=min(a,lobe(p,vec4(.407,.127,.219,.136)));
   a=min(a,lobe(p,vec4(.541,.077,.227,.061)));
   return max(a,-p.y-.007);
 }
 vec3 skyColour(vec2 p){
   vec3 C=mix(vec3(.859,.976,1.),vec3(.419,.769,1.),smoothstep(-.014,.142,p.y));
   C=mix(C,vec3(.198,.561,.982),smoothstep(.126,.505,p.y));
   // Tiny banks along the horizon and two larger cumulus groups.
   vec2 u=p-vec2(time*.000762,0.);
   float n=noise(u*vec2(113.,159.))*.55+noise(u*vec2(262.,327.))*.29+noise(u*592.)*.16;
   float e=noise(u*vec2(54.,72.));
   vec2 q=u+vec2(e-.55,n-.47)*vec2(.013,.014);
   float a=min(cloudBank((q-vec2(-.292,.049)) /vec2(.155,.102)),
               cloudBank((q-vec2(.266,.071))/vec2(.164,.119)));
   a=min(a,cloudBank((q-vec2(.064,.037))/vec2(.096,.052)));
   a=min(a,cloudBank((q-vec2(-.089,.102))/vec2(.048,.035)));
   float haze=1.-smoothstep(-.166,.048,a);
   float mist=1.-smoothstep(-.01,.006,p.y-.012-.032*e-.012*n);
   float bands=.44*exp(-abs(u.y-.030-.15*u.x)*132.)+.29*exp(-abs(u.y-.039-.15*u.x)*249.);
   C=mix(C,vec3(.923,.982,1.),min(.69,mist*.41+bands));
   vec3 cloud=mix(vec3(.794,.88,.995),vec3(.999,1.,1.),.36+.54*haze+.21*n);
   float light=1.-smoothstep(-.036,.04,a);
   C=mix(C,cloud,light*.92);
   return mix(C,vec3(.997,1.,1.),.31*exp(-p.y*59.));
 }
 vec3 waterColour(vec2 p){
   float d=max(-p.y,.0001);
   float depth=1.-exp(-d*17.);
   float pool=1.-smoothstep(.051,.329,d);
   vec3 C=mix(vec3(.69,.966,1.),vec3(.053,.725,.953),depth);
   C=mix(C,vec3(.22,.89,.985),.32*depth);
   // Perspective-compressed wavelets and a line of reflected sunlight.
   float drift=.52*time;
   float h=log(1.+d*37.);
   vec2 q=vec2(p.x*56.+.43*sin(d*108.-drift),h*67.);
   float e=noise(q-vec2(drift,drift*.32));
   float f=noise(q*vec2(.466,1.416)+vec2(.362*drift,-drift));
   float g=noise(q*vec2(.279,.52)+drift*.38);
   float glare=exp(-abs(p.x-.217+.014*sin(h*11.))*13.);
   C+=vec3(.024,.068,.033)*(e+f-1.)*depth;
   C+=vec3(.26,.176,.152)*(glare*.44+pool*.3);
   float crests=smoothstep(.74,.934,e*.52+f*.21+g*.27);
   float sparks=smoothstep(.81,.976,f)*(.38+.62*e);
   C+=vec3(.626,.586,.47)*(crests+sparks)*(.51+glare)*smoothstep(.0,.024,d);
   return C;
 }
 void main(){
   vec3 ray=normalize(world-cameraPosition);
   float lon=atan(ray.x,-ray.z);
   // Mirror sky across quiet intervals well outside the front camera.
   vec2 p=vec2((.5-abs(1.-mod(.5+lon*1.27323954,2.)))*.785398163,ray.y);
   vec3 c;
   if(p.y>=0.)c=skyColour(p);
   else c=waterColour(p);
   c=mix(c,vec3(.953,1.,1.),.823*exp(-abs(p.y)*259.));
   c+=vec3(.062,.044,.026)*exp(-abs(p.x-.21)*8.);
   c+=.003*(hash21(gl_FragCoord.xy)-.5);
   gl_FragColor=vec4(c,1.);
 }`,
    { depthWrite: false, side: T.BackSide },
  );
  const sphere = mesh(room, new T.SphereGeometry(21, 48, 24), sky, 0, 1, 0);
  sphere.renderOrder = -10;
}

const geos = new Map();
function primitives() {
  function box(parent, m, x, y, z, w, h, d, r = 0) {
    const key = [w, h, d, r].join("/");
    if (!geos.has(key))
      geos.set(key, r ? new RoundedBoxGeometry(w, h, d, 2, r) : new T.BoxGeometry(w, h, d));
    return mesh(parent, geos.get(key), m, x, y, z);
  }
  function pole(parent, m, a, b, r = 0.0116) {
    const from = V(...a),
      to = V(...b);
    const g = new T.CylinderGeometry(r, r, to.distanceTo(from), 12, 1);
    const o = mesh(parent, g, m, ...from.clone().lerp(to, 0.5).toArray());
    o.quaternion.setFromUnitVectors(V(0, 1, 0), to.sub(from).normalize());
    return o;
  }
  function group(parent, x, y, z, rot = 0) {
    const g = new T.Group();
    g.position.set(x, y, z);
    g.rotation.y = rot * D;
    parent.add(g);
    return g;
  }
  return { box, pole, group };
}
const { box, pole, group } = primitives();
function architecture(root, m) {
  // A corner of the building is open to the sea. The folded reveal on its
  // broken edge has its own pale, sunlit facets. No flat photograph behind the actors.
  const w = group(root, 0, 0, -3.693, -5.8);
  const { steel, aluminium, blue, wall, concrete, frame, glass, plaster } = m;
  const line = [
    [-1.348, 1.037],
    [0.393, 1.037],
    [0.539, 0.768],
    [0.657, 0.649],
    [0.644, 0.533],
    [0.847, 0.408],
    [1.079, 0.391],
    [1.167, 0.219],
    [1.32, 0.123],
    [1.623, 0.099],
    [1.83, 0.172],
    [1.911, 0.067],
    [2.562, 0],
    [-1.348, 0],
  ];
  const s = new T.Shape(line.map((p) => new T.Vector2(...p)));
  const cracked = new T.ExtrudeGeometry(s, { depth: 0.112, bevelEnabled: false });
  mesh(w, cracked, [wall, concrete], 0, 0, 0);
  const faces = [];
  for (let i = 1; i < line.length - 2; i++) {
    const [x, y] = line[i],
      [X, Y] = line[i + 1];
    const dx = 0.066 + 0.028 * cos(i * 71.138),
      dy = 0.055 * sin(i * 53.147);
    faces.push(
      x,
      y,
      0.113,
      X,
      Y,
      0.113,
      x + dx,
      y + dy,
      0.046,
      x + dx,
      y + dy,
      0.046,
      X,
      Y,
      0.113,
      X + 0.071,
      Y + 0.022,
      -0.011,
    );
  }
  const chip = new T.BufferGeometry();
  chip.setAttribute("position", new T.Float32BufferAttribute(faces, 3));
  chip.computeVertexNormals();
  mesh(w, chip, plaster, 0, 0, 0);
  box(w, frame, -0.453, 1.034, 0.088, 1.853, 0.086, 0.185, 0.008);
  box(w, aluminium, -0.462, 1.076, 0.102, 1.855, 0.013, 0.184, 0.004);
  for (const x of [-1.21, -0.466, 0.278]) {
    box(w, blue, x, 2.018, 0.041, 0.07, 1.886, 0.091, 0.003);
    box(w, frame, x, 2.016, 0.089, 0.048, 1.884, 0.042, 0.004);
    box(w, glass, x - 0.021, 2.014, 0.118, 0.006, 1.88, 0.013);
  }
  box(w, frame, -0.476, 1.821, 0.046, 1.53, 0.083, 0.089, 0.004);
  box(w, steel, -0.476, 1.795, 0.092, 1.53, 0.016, 0.011, 0.003);
  box(w, aluminium, -0.476, 1.857, 0.092, 1.53, 0.005, 0.013, 0.002);
  box(w, wall, -2.51, 1.485, 0.005, 2.432, 2.974, 0.247);
  box(w, blue, -1.218, 1.491, 0.126, 0.328, 2.984, 0.381, 0.003);
  box(w, frame, -1.108, 1.492, 0.299, 0.04, 2.99, 0.039, 0.004);
  box(w, m.board, -2.388, 1.633, 0.152, 1.943, 1.393, 0.043);
  // Chalk paper glider, a dashed swoop and a few hand-drawn stars.
  const mark = new T.MeshBasicMaterial({
    color: 0xaceff6,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  });
  const ink = (a, b, r = 0.0035) => pole(w, mark, [...a, 0.177], [...b, 0.177], r);
  const fold = [
    [-1.785, 1.378],
    [-1.531, 1.429],
    [-1.605, 1.254],
    [-1.659, 1.302],
    [-1.683, 1.262],
    [-1.694, 1.329],
    [-1.785, 1.378],
  ];
  for (let i = 1; i < fold.length; i++) ink(fold[i - 1], fold[i]);
  ink(fold[5], fold[1]);
  ink(fold[3], fold[1]);
  ink(fold[4], fold[3]);
  const arc = (u) => [-1.746 - u * 0.679, 1.274 - 0.147 * sin(3 * u + 0.281) - 0.068 * u];
  for (let j = 0; j < 9; j++) ink(arc(j / 9), arc(j / 9 + 0.058));
  for (const [x, y, k] of [
    [-1.83, 1.324, 1.1],
    [-1.542, 1.236, 0.89],
    [-1.646, 1.156, 0.819],
  ]) {
    ink([x - 0.026 * k, y - 0.003], [x + 0.026 * k, y + 0.002]);
    ink([x + 0.002, y - 0.035 * k], [x - 0.003, y + 0.035 * k]);
  }
  for (const [i, l] of [m.foam, m.sakura, m.sky].entries())
    pole(w, l, [-1.59 - 0.107 * i, 0.959, 0.22], [-1.506 - 0.107 * i, 0.959, 0.22], 0.008);
  box(w, m.trim, -1.438, 1.644, 0.193, 0.045, 1.411, 0.05, 0.005);
  box(w, m.trim, -2.375, 0.932, 0.21, 1.931, 0.036, 0.087, 0.004);
  box(w, steel, -2.375, 0.905, 0.212, 1.934, 0.019, 0.094);
  box(w, m.foam, -2.337, 0.91, 0.267, 1.937, 0.008, 0.008);
  for (let i = 0; i < 7; i++) {
    const x = -1.367 - i * 0.361;
    box(w, m.steel, x, 0.459, 0.297, 0.357, 0.916, 0.426, 0.007);
    for (let k = 0; k < 2; k++) {
      const y = 0.255 + k * 0.435;
      box(w, m.locker, x, y, 0.514, 0.353, 0.431, 0.039, 0.008);
      box(w, m.trim, x + 0.143, y - 0.027, 0.535, 0.014, 0.124, 0.013, 0.003);
      box(w, k ? m.lilac : m.sakura, x - 0.086, y + 0.149, 0.536, 0.076, 0.038, 0.008, 0.002);
      box(w, m.foam, x - 0.089, y + 0.149, 0.543, 0.042, 0.012, 0.001);
    }
  }
  box(w, m.foam, -2.427, 0.924, 0.315, 2.503, 0.039, 0.43, 0.006);
  for (let i = 0; i < 11; i++) {
    const x = 0.596 + 0.18 * (i % 5) + sin(79 * i) * 0.22;
    const piece = box(
      w,
      i % 2 ? m.concrete : m.plaster,
      x,
      0.003,
      -0.25 + cos(31.5 * i) * 0.56,
      0.097 + i * 0.006,
      0.037,
      0.081,
      0.005,
    );
    piece.rotation.set(0.15 * sin(i), i * 0.53, 0.281 * sin(74 * i));
  }
}

function studentSeats(root, m) {
  const shadowGeometry = new T.PlaneGeometry(1, 1);
  const shadowMaterial = shader(
    {},
    `
 void main(){
 vec2 p=abs(st-.5);
 float z=1.-smoothstep(.211,.492,max(p.x,p.y)+.037*(p.x+p.y));
 gl_FragColor=vec4(.138,.281,.643,z*.28);
 }`,
    { transparent: true, depthWrite: false },
  );
  function shade(r, x, z, w, d) {
    const o = mesh(r, shadowGeometry, shadowMaterial, x, 0.001, z);
    o.scale.set(w, d, 1);
    o.rotation.x = -pi / 2;
  }
  const desk = (x, z, yaw, notebook = false) => {
    const g = group(root, x, 0, z, yaw);
    shade(g, -0.183, 0.15, 1.106, 0.696);
    box(g, m.edge, 0, 0.704, 0, 0.649, 0.042, 0.438, 0.011);
    box(g, m.wood, 0, 0.718, 0, 0.655, 0.032, 0.442, 0.009);
    box(g, m.tray, 0, 0.626, 0.008, 0.584, 0.117, 0.404, 0.017);
    box(g, m.slots, 0, 0.638, -0.194, 0.55, 0.074, 0.017, 0.006);
    box(g, m.frame, 0, 0.676, 0.208, 0.571, 0.012, 0.008, 0.003);
    box(g, m.aluminium, 0, 0.576, 0.209, 0.547, 0.007, 0.01, 0.003);
    for (const s of [-1, 1]) {
      const f = 0.267 * s;
      for (const t of [-1, 1]) {
        const a = [f + 0.022 * s, 0.021, 0.154 * t];
        pole(g, m.chrome, a, [f, 0.61, 0.128 * t], 0.0143);
        pole(g, m.slots, [a[0], -0.003, a[2]], [a[0], 0.041, a[2]], 0.0151);
        pole(g, m.steel, [0.276 * s, 0.42, 0.139 * t], [0.274 * s, 0.45, 0.138 * t], 0.016);
        pole(g, m.tray, [f, 0.64, 0.204], [f, 0.64, 0.216], 0.0111);
      }
      pole(g, m.chrome, [f + 0.011 * s, 0.228, -0.143], [f + 0.011 * s, 0.228, 0.143], 0.0101);
      pole(g, m.aluminium, [f, 0.68, 0.151], [f, 0.68, -0.151], 0.014);
    }
    pole(g, m.chrome, [-0.282, 0.271, 0.152], [0.276, 0.271, 0.152], 0.0101);
    if (notebook) {
      const j = group(g, 0.026, 0.735, -0.046, -14);
      box(j, m.sakura, 0, 0.013, 0, 0.184, 0.026, 0.245, 0.004);
      box(j, m.foam, 0, 0.015, 0, 0.182, 0.019, 0.248, 0.004);
      box(j, m.sky, 0, 0.026, 0, 0.187, 0.006, 0.25, 0.002);
      box(j, m.foam, -0.019, 0.03, -0.064, 0.096, 0.001, 0.042);
      pole(g, m.blue, [0.133, 0.74, 0.065], [0.239, 0.74, -0.044], 0.005);
      pole(g, m.steel, [0.239, 0.74, -0.044], [0.247, 0.74, -0.051], 0.006);
    }
  };
  const seat = (x, z, yaw) => {
    const g = group(root, x, 0, z, yaw);
    shade(g, -0.133, 0.092, 0.675, 0.596);
    box(g, m.seat, 0, 0.428, 0, 0.381, 0.029, 0.341, 0.009);
    box(g, m.edge, 0, 0.412, 0, 0.364, 0.011, 0.319, 0.004);
    let back = box(g, m.wood, 0, 0.765, 0.153, 0.397, 0.162, 0.027, 0.012);
    back.rotation.x = 0.139;
    for (const s of [-1, 1]) {
      const f = 0.157 * s;
      for (const i of [-1, 1]) {
        const base = [s * 0.188, 0.014, i * 0.165],
          end = [f, 0.397, i * 0.119];
        pole(g, m.chrome, base, end, 0.012);
        pole(g, m.slots, [s * 0.189, -0.006, i * 0.165], [s * 0.186, 0.031, i * 0.161], 0.013);
      }
      pole(g, m.chrome, [f, 0.409, -0.137], [f, 0.409, 0.139], 0.0134);
      pole(g, m.chrome, [f, 0.394, 0.137], [f, 0.783, 0.172], 0.011);
      pole(g, m.steel, [f, 0.772, 0.163], [f, 0.772, 0.18], 0.009);
    }
    pole(g, m.chrome, [-0.16, 0.354, 0.133], [0.16, 0.354, 0.133], 0.0111);
  };
  desk(-1.344, -1.897, -18, true);
  seat(-1.48, -2.399, -13);
  desk(-0.518, -2.742, 12);
  seat(-0.465, -3.079, 4);
  desk(-0.027, -1.59, -17);
  seat(0.152, -2.219, -7);
  desk(-1.463, -0.494, -18);
  seat(1.864, -2.653, 62);
  desk(1.916, -1.03, 17);
  seat(1.659, -1.356, 71);
}
function batch(group) {
  const map = new Map();
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    if (
      !o.isMesh ||
      Array.isArray(o.material) ||
      o.material.transparent ||
      o.material.side !== T.FrontSide
    )
      return;
    if (!map.has(o.material)) map.set(o.material, []);
    map.get(o.material).push(o);
  });
  for (const [mat, arr] of map) {
    if (arr.length < 2) continue;
    const gs = arr.map((o) => {
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);
      o.removeFromParent();
      return g;
    });
    mesh(group, mergeGeometries(gs, false), mat, 0, 0, 0);
    gs.forEach((g) => g.dispose());
  }
}
// A shallow, height-independent focus falloff on the classroom keeps the
// bright chair legs and window frames a little softer than the presenters.
// All the set shaders already return display colours, so no extra transfer.
function focusPass(renderer, room, w, h) {
  const back = new T.WebGLRenderTarget(w, h, { depthBuffer: true, stencilBuffer: false });
  const tmp = new T.WebGLRenderTarget(w, h, { depthBuffer: false });
  const plane = new T.PlaneGeometry(2, 2);
  const tex = { value: null },
    dir = { value: new T.Vector2() };
  const bloom = new T.ShaderMaterial({
    uniforms: { pic: tex, dir },
    vertexShader: `varying vec2 p;void main(){p=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader: `varying vec2 p;uniform sampler2D pic;uniform vec2 dir;
    void main(){
     vec4 c=texture2D(pic,p)*.22702703;
     vec2 a=dir*1.38461538,b=dir*3.23076923;
     c+=.31621622*(texture2D(pic,p+a)+texture2D(pic,p-a));
     c+=.07027027*(texture2D(pic,p+b)+texture2D(pic,p-b));
     gl_FragColor=c;
    }`,
    depthWrite: false,
    depthTest: false,
  });
  const cam2 = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new T.Mesh(plane, bloom);
  quad.frustumCulled = false;
  function draw(t, cam, quick = false) {
    clock.value = t;
    renderer.autoClear = true;
    if (quick) {
      renderer.render(room, cam);
      return;
    }
    const n = ((1.14 + 1.8 * spotlight(t)) * h) / 1080;
    renderer.setRenderTarget(back);
    renderer.render(room, cam);
    tex.value = back.texture;
    dir.value.set(n / w, 0);
    renderer.setRenderTarget(tmp);
    renderer.render(quad, cam2);
    tex.value = tmp.texture;
    dir.value.set(0, n / h);
    renderer.setRenderTarget(null);
    renderer.render(quad, cam2);
  }
  draw.dispose = () => {
    back.dispose();
    tmp.dispose();
    plane.dispose();
    bloom.dispose();
  };
  return draw;
}

export function classroom(renderer, w, h) {
  const room = new T.Scene();
  const swatches = {
    wall: [0x658bd0, 0x334b9b],
    concrete: [0xdddaef, 0x827ba6],
    plaster: [0xfff1ee, 0xaba0c7],
    blue: [0x81b6f1, 0x3355a4],
    sky: [0x82effa, 0x2393d7],
    frame: [0x9dd3ff, 0x5e80be, 0.42],
    trim: [0xc1d5ff, 0x4e609c, 0.52],
    glass: [0xd0ffff, 0xa2e1ff, 0.31],
    board: [0x76ddd8, 0x23578c, 0, 0.54],
    steel: [0xa5bfee, 0x39498f, 0.164],
    aluminium: [0xe2f5ff, 0x7690c7, 0.68],
    locker: [0xf7feff, 0x9daae4, 0.19, 0.93],
    foam: [0xfeffff, 0xbecbf3, 0.21],
    tray: [0xe1e9ff, 0x7f93cf, 0.31],
    slots: [0x737eb5, 0x2e3d79],
    chrome: [0xc7efff, 0x5468a5, 0.724],
    wood: [0xfff9d2, 0xe6a660, 0.094, 0.39],
    seat: [0xffeea9, 0xde8951, 0.097, 0.41],
    edge: [0xe7ae64, 0x946159],
    lilac: [0xe4abff, 0x8963b2],
    sakura: [0xffacc3, 0xc875a7],
  };
  const mats = Object.fromEntries(Object.entries(swatches).map(([k, x]) => [k, paint(...x)]));
  mats.concrete.side = mats.plaster.side = T.DoubleSide;
  ocean(room);
  const contact = floor(room);
  // Move behind the class for the reverse angle without looking through the wall.
  const furniture = new T.Group();
  room.add(furniture);
  architecture(furniture, mats);
  studentSeats(furniture, mats);
  batch(furniture);
  geos.clear();
  return { room, furniture, contact, draw: focusPass(renderer, room, w, h) };
}
