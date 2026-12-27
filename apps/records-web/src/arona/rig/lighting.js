import { leather, tights, soleRubber, fibrePoint, grainFunctions } from "./finish.js";
import {
  DoubleSide,
  Matrix4,
  MeshBasicMaterial,
  MeshDepthMaterial,
  NearestFilter,
  NoBlending,
  OrthographicCamera,
  Scene,
  SkinnedMesh,
  Vector3,
  WebGLRenderTarget,
  DepthTexture,
  UnsignedIntType,
} from "three";

const planaWeave = {
  Coat: 0.897,
  CoatLining: 0.394,
  Mantle: 0.824,
  Marine: 0.719,
  Sailor: 0.46,
  SkirtCloth: 0.693,
  Hosiery: 0.162,
};
const aronaWeave = { Marine: 0.68, Sailor: 0.36, SkirtCloth: 0.46 };

// A small shadow camera follows the head. Draw only the two casting
// surfaces. They use the live skin matrices without duplicating any mesh
// buffers or iterating over all the animation tracks a second time.
function castShadows(scene, renderer, resolution) {
  const pass = new Scene();
  const sun = new OrthographicCamera(-0.284, 0.284, 0.284, -0.284, 0.04, 0.96);
  const depth = new DepthTexture(resolution, resolution, UnsignedIntType);
  depth.minFilter = depth.magFilter = NearestFilter;
  const target = new WebGLRenderTarget(resolution, resolution, {
    depthTexture: depth,
    magFilter: NearestFilter,
    minFilter: NearestFilter,
    generateMipmaps: false,
  });
  const mat = new MeshDepthMaterial({ side: DoubleSide, blending: NoBlending, colorWrite: false });
  const casters = [];
  for (const name of ["Hair", "Satin"]) {
    const mesh = scene.getObjectByName(name);
    if (!mesh) continue;
    const shadow = new SkinnedMesh(mesh.geometry, mat);
    shadow.bind(mesh.skeleton, mesh.bindMatrix);
    if (mesh.morphTargetInfluences) shadow.morphTargetInfluences = mesh.morphTargetInfluences;
    shadow.frustumCulled = false;
    shadow.matrixAutoUpdate = false;
    pass.add(shadow);
    casters.push({ mesh, shadow });
  }
  function draw(centre, direction, scale, projection) {
    for (const { mesh, shadow } of casters) {
      shadow.matrix.copy(mesh.matrixWorld);
      shadow.matrixWorldNeedsUpdate = true;
      shadow.visible = mesh.visible;
    }
    sun.position.copy(centre).addScaledVector(direction, 0.5 * scale);
    sun.near = 0.04 * scale;
    sun.far = 0.96 * scale;
    sun.left = sun.bottom = -0.284 * scale;
    sun.right = sun.top = 0.284 * scale;
    sun.lookAt(centre);
    sun.updateMatrixWorld();
    sun.updateProjectionMatrix();
    projection.multiplyMatrices(sun.projectionMatrix, sun.matrixWorldInverse);
    const prev = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(),
      level = renderer.getActiveMipmapLevel();
    try {
      renderer.setRenderTarget(target);
      renderer.clear(false, true, false);
      renderer.render(pass, sun);
    } finally {
      renderer.setRenderTarget(prev, face, level);
    }
  }
  return {
    draw,
    depth,
    dispose() {
      mat.dispose();
      target.dispose();
    },
  };
}

const vertexData = `
varying vec3 surfaceNormal;
varying vec3 hairSpace;
varying vec3 headPoint;
uniform mat4 portraitSun;
uniform mat4 inHead;
`;

const common = `
varying vec3 surfaceNormal;
varying vec3 hairSpace;
varying vec3 headPoint;
uniform vec3 sunRay;
uniform vec3 keyView;
uniform vec3 viewInHead;
uniform float strength;
uniform float shadeEnabled;
uniform sampler2D strandMap;
// Use a smooth comparison in the depth direction. The blur widens
// naturally from the roots to the more distant cast shadows.
float belowJaw(){
  vec3 p=headPoint;
  // An ellipsoid follows the skull. This also moves the contact shadow
  // between collar and chin on a nod without projecting an ear on the neck.
  vec3 r=p-vec3(.0,132.63,2.73);
  float height=length(r*vec3(1.27,.99,1.03))-11.43;
  float neck=1.-smoothstep(117.37,123.479,p.y);
  float seam=1.-smoothstep(-1.42,8.371,height);
  float soft=(1.-smoothstep(.0,13.348,height))*.513;
  return (.598*seam+.621*soft)*neck;
}
float strandShadow(float bias, vec2 slope){
  if(strength<=.0||shadeEnabled<.5||any(greaterThan(abs(hairSpace-vec3(.5)),vec3(.498))))return 0.;
  float gap=hairSpace.z-texture2D(strandMap,hairSpace.xy).x;
  float width=.00112+.00231*smoothstep(.002,.044,gap);
  float amount=0.;
  vec2 resolution=vec2(textureSize(strandMap,0));
  for(int j=-1;j<=1;++j){
    for(int i=-1;i<=1;++i){
      vec2 offset=vec2(float(i),float(j))*width;
      vec2 at=hairSpace.xy+offset;
      vec2 centre=(floor(at*resolution)+.5)/resolution;
      float delta=hairSpace.z+dot(slope,centre-hairSpace.xy)-texture2D(strandMap,at).x;
      amount+=smoothstep(bias,bias+.0041,delta);
    }
  }
  return amount/9.;
}
float strandShadow(float bias){return strandShadow(bias,vec2(0.));}
`;

const strands = `
  vec3 dome=normalize((headPoint-vec3(.0,133.12,-.7))*vec3(.973,.839,1.));
  float skyLight=dot(sunRay,dome);
  float incidence=dot(n,keyView);
  float falloff=dot(n,vec3(.0,.0,1.));
  float edge=1.-smoothstep(.03,.46,falloff);
  float turn=1.-smoothstep(.086,.319,incidence);
  #ifdef PLANA
  // At grazing angles adjacent shadow texels can lie several millimetres
  // higher on the same smooth tress. Compare at the receiver plane of
  // each tap, before testing for a second lock above it.
  vec3 plane=cross(dFdx(hairSpace),dFdy(hairSpace));
  vec2 slope=-plane.xy*(sign(plane.z)/max(abs(plane.z),1.e-10));
  float size=max(length(slope),.0001);
  slope*=min(1.,3.8/size);
  float skim=smoothstep(3.21,8.,size);
  float self=effectiveShade*strandShadow(.0041+.017*skim,slope)*(1.-.831*skim);
  #else
  float self=effectiveShade*strandShadow(.0046);
  #endif
  float core=1.-smoothstep(-.41,.929,skyLight);
  float roll=1.-smoothstep(-.29,.887,incidence);
  float lower=1.-smoothstep(120.1,140.7,headPoint.y);
  float inside=1.-smoothstep(-.38,.213,skyLight);
  // Colour is calculated in linear space. Keep blue in the deepest
  // shadow and reserve white for the ridges, glints and sky-facing edge.
  vec3 blue=mix(vec3(.488,.557,.872),vec3(.587,.494,.792),
    smoothstep(.13,.293,C.r-C.g));
  float tone=.291*core+.439*roll+.102*turn+.164*lower+.093*inside;
  C*=mix(vec3(1.),blue,min(.96,tone));
  C*=mix(vec3(1.),vec3(.472,.566,.844),self*(.531+.165*core));
  float band=headPoint.y-139.628-.0197*headPoint.x*headPoint.x;
  vec3 H=normalize(vec3(.0,.0,1.)+keyView);
  float strand=dot(n,H);
  float glint=pow(max(0.,strand),17.)*(.19+.81*smoothstep(-.754,.621,skyLight));
  float pool=exp(-.146*(band+1.21)*(band+1.21));
  float streak=smoothstep(.789,.939,strand)*pool;
  float rim=pow(1.-clamp(falloff,0.,1.),2.83)*(.28+.72*smoothstep(-.324,.247,incidence));
  C+=vec3(.317,.289,.343)*((glint*.331+.364*streak+.047*pool)*(1.-.928*self)+.81*rim);
  C+=vec3(.019,.024,.064)*lower*(.421+edge);
  float skyFacing=smoothstep(.11,.57,incidence);
  float comb=pow(max(0.,dot(n,normalize(vec3(-.422,.17,.738)))),38.);
  C+=vec3(.193,.196,.21)*(comb*pool+.842*edge*edge)*skyFacing*(1.-self);
  C+=vec3(.087,.063,.048)*lower*edge;
  float airy=1.-smoothstep(-.117,.463,dot(viewInHead,dome));
  float edgeLit=smoothstep(-.48,.153,dot(dome,sunRay));
  C=mix(C,vec3(.986,1.,1.),airy*edgeLit*(.243+.641*edge));
  float cut=smoothstep(.984,1.02,max(C.r,C.g));
  C=mix(C,vec3(1.,.994,1.),.17*cut);

`;

const visage = `
  // Use the same curved field on both lids, the lip opening and the head.
  // The small reliefs are gradients of smooth lobes centred at facial
  // landmarks. The broad key can cross the nose without exposing the fine
  // triangulation or shading the moving eye covers as separate objects.
  vec2 p=headPoint.xy;
  vec2 cheekAt=vec2(p.x-sign(p.x)*4.86,p.y-126.754);
  #ifdef PLANA
  vec2 buttonAt=vec2(p.x,p.y-126.784);
  vec2 orbitAt=cheekAt-vec2(.0,3.173);
  #else
  vec2 buttonAt=vec2(p.x,p.y-127.134);
  vec2 orbitAt=cheekAt-vec2(.0,3.651);
  #endif
  vec2 noseAxes=buttonAt*vec2(1.091,1.276);
  float cheek=exp(-dot(cheekAt*vec2(.114,.196),cheekAt));
  float nose=exp(-dot(noseAxes,noseAxes));
  float socket=exp(-dot(orbitAt*vec2(.141,.164),orbitAt));
  float jawArea=1.-smoothstep(121.277,125.767,p.y);
  vec3 field=vec3(p.x*.128,(p.y-130.465)*.0902,(headPoint.z+1.213)*.092);
  field.xy+=cheek*cheekAt*vec2(.143,.276)-socket*orbitAt*vec2(.031,.062);
  field.xy+=buttonAt*nose*vec2(1.15,1.749);
  field.y-=.31*jawArea;
  vec3 headN=normalize(field);
  float ndv=clamp(dot(headN,viewInHead),0.,1.);
  float edge=pow(1.-ndv,4.15);
  vec3 light=normalize(sunRay+vec3(.0,.057,.416));
  float incidence=dot(headN,light);
  float shade=1.-smoothstep(-.339,.841,incidence);
  float plane=1.-smoothstep(-.213,.069,incidence);
  float skin=smoothstep(.552,.901,C.r)*smoothstep(.424,.74,C.g);
  float shadowMix=effectiveShade*strandShadow(.0015);
  float brow=smoothstep(126.43,133.04,p.y);
  float dark=clamp(.568*shade+.125*plane+.351*jawArea+.064*edge,0.,1.);
  vec3 face=C*mix(vec3(1.),vec3(.939,.632,.642),dark);
  float fall=shadowMix*(.482+.516*brow);
  face*=mix(vec3(1.),vec3(.883,.697,.757),fall);
  face*=mix(vec3(1.),vec3(1.,.891,.937),cheek);
  float ridge=smoothstep(-.074,.657,incidence);
  float z=1.-shadowMix*.716;
  vec3 specEye=normalize(light+viewInHead);
  float curve=pow(max(0.,dot(headN,specEye)),9.);
  face+=vec3(.133,.108,.123)*z*(.246*ridge+.533*nose*ridge+.369*curve*cheek);
  face+=vec3(.137,.144,.176)*edge;
  face+=vec3(.099,.087,.062)*max(0.,headN.y)*z;
  float button=exp(-dot(buttonAt*vec2(4.942,7.013),buttonAt));
  face*=mix(vec3(1.),vec3(.918,.741,.768),button*(1.-ridge));
  face+=vec3(.087,.063,.056)*button*ridge;
  float relief=smoothstep(.399,.976,dot(headN,specEye));
  face+=vec3(.042,.034,.029)*relief*z;
  face+=vec3(.027,.021,.04)*(1.-smoothstep(121.21,124.5,p.y));
  C=mix(C,face,skin);
`;

const porcelain = `
  float incidence=dot(n,keyView);
  float shade=.179*(1.-smoothstep(-.13,.076,incidence))+.821*(1.-smoothstep(-.53,.86,incidence));
  float edge=pow(1.-clamp(n.z,0.,1.),2.6);
  float overlap=effectiveShade*strandShadow(.002);
  float amount=clamp(.746*shade+.61*overlap,0.,1.);
  C*=mix(vec3(1.),vec3(.972,.679,.711),amount);
  C+=vec3(.081,.096,.123)*(.509*edge+.23*max(0.,incidence))*(1.-.748*overlap);
  float neck=belowJaw();
  C*=mix(vec3(1.),vec3(.761,.576,.676),neck);
  vec2 earPos=vec2(abs(headPoint.x)-9.081,headPoint.y-127.61);
  float ear=exp(-dot(earPos,earPos*vec2(.093,.119)));
  C=mix(C,vec3(1.,.677,.658),.133*ear*max(0.,incidence));
`;

const vitreous = `
#ifdef USE_MAP
  // The limbus uses the full eye chart. The lashes and covers use
  // the single white corner texel, so only the cornea reflects the sky.
  #ifdef PLANA
  // Plana's left and right irises occupy separate halves of one atlas.
  if(vMapUv.y>.053){
    vec2 iris=(vec2(fract(2.*vMapUv.x),vMapUv.y)-.5)/.42;
  #else
  if(vMapUv.x>.053){
    vec2 iris=(vMapUv-.5)/.42;
  #endif
    iris.x*=sign(headPoint.x);
    float radius=length(iris);
    float wetEdge=exp(-166.*(radius-.891)*(radius-.891));
    float skew=.217*viewInHead.x;
    float h=iris.y-.34+.228*iris.x*iris.x+.17*iris.x*skew;
    vec2 glassAt=iris-vec2(.622+skew,.524+.258*viewInHead.y);
    float glass=exp(-dot(glassAt,glassAt*vec2(11.26,19.4)));
    float sky=(1.-smoothstep(.0,.378,abs(h-.143)))*smoothstep(.2,.68,abs(iris.x));
    float sea=exp(-16.*(iris.y+.643)*(iris.y+.643));
    C*=1.-vec3(.298,.293,.224)*smoothstep(.33,.896,iris.y);
    C+=vec3(.19,.178,.201)*glass+vec3(.064,.079,.134)*sky;
    C+=vec3(.066,.156,.242)*wetEdge*(.643*sea+.241*sky);
    C+=vec3(.017,.065,.163)*sea*(1.-.76*radius);
  }
#endif
`;

// Sample the two-over-two twill in tangent space. Both axes travel with
// the skinned yarns, including while the sleeve is rotating at the elbow.
const threadFrame = `
varying vec2 threadUV;
varying vec4 threadDirection;
`;
const woolLight = `
  vec3 yarn=texture2D(threadMap,threadUV).xyz*2.-1.;
  vec3 T=normalize(threadDirection.xyz-n*dot(n,threadDirection.xyz));
  vec3 B=cross(n,T)*threadDirection.w;
  float sideLight=smoothstep(.055,.423,n.z);
  float str=weavePower*threadDepth;
  // Keep the painted cel boundary intact. Diffuse fill and the soft nap
  // see the individual threads in their actual deformed tangent frame.
  float lightness=dot(C,vec3(.25,.6,.15));
  float ivory=smoothstep(.157,.57,lightness);
  vec3 bump=(yarn.x*T+yarn.y*B)/max(.48,yarn.z);
  float power=str*sideLight*mix(.827,.348,ivory);
  vec3 yarnNormal=normalize(n+bump*power);
  vec3 fillDir=normalize(keyView-.11*n);
  float relief=dot(yarnNormal-n,fillDir);
  // A second, much weaker fill brings out the weave on a fold that is
  // parallel to the key. The mip chain suppresses both at a distance.
  float crossFill=dot(yarn.xy,vec2(.223,-.29))*power;
  float recess=(1.-yarn.z)*power;
  float tint=clamp(relief*.956+crossFill-.287*recess,-.43,.503);
  // Low-amplitude colour differences between fibres. Four-pick repeats
  // average out before they turn into moving stripes at full-body scale.
  float foot=length(fwidth(threadUV));
  float contrast=power*(1.-smoothstep(.022,.086,foot));
  vec2 along=threadUV*6.283185;
  float fleck=cos(dot(along,vec2(9.,-2.))+1.24*sin(5.*along.x+2.*along.y));
  float pulp=sin(13.*along.x+4.*along.y)+cos(16.*along.y-3.*along.x);
  tint+=contrast*(fleck*.061+.027*pulp);
  // Soft, cool stray fibres lift dark wool against the light. Blend it
  // with the hand-painted planes without making the lapels look polished.
  float fuzz=pow(max(0.,1.-abs(n.z)),2.)*smoothstep(-.56,.42,dot(n,keyView));
  float rollOff=pow(max(0.,1.-abs(dot(n,normalize(keyView+vec3(0.,0.,1.))))),2.);
  float nap=str*(.146+.476*fuzz+.181*rollOff);
  vec3 mid=normalize(vec3(.21,.83,.38)+vec3(0.,0.,1.));
  float lobe=clamp(1.-abs(dot(mid,T)),0.,1.);
  float fly=pow(lobe,2.5)*smoothstep(-.317,.89,dot(n,keyView));
  C*=1.+tint;
  C+=vec3(.009,.01,.015)*(nap+str*.387*fly)*(1.+tint);
`;

const cottonLight = `
  vec3 yarn=texture2D(threadMap,threadUV).xyz*2.-1.;
  vec3 T=normalize(threadDirection.xyz-n*dot(n,threadDirection.xyz));
  vec3 B=cross(n,T)*threadDirection.w;
  vec3 bump=yarn.x*T+yarn.y*B;
  float faceRatio=smoothstep(.12,.46,n.z);
  float str=weavePower*threadDepth;
  vec3 perturbed=normalize(n+str*bump*faceRatio/max(.51,yarn.z));
  float textureLight=dot(perturbed-n,keyView);
  // Keep the cel terminator broad and calm. Only the local fill follows
  // individual threads. Mip levels average the normal at a distance.
  float fuzz=pow(1.-clamp(n.z,0.,1.),2.)*smoothstep(-.45,.42,dot(n,keyView));
  C*=clamp(1.+textureLight*.811-.058*str,.61,1.284);
  C+=vec3(.064,.088,.104)*str*(.21+.78*fuzz)*(.78+.22*textureLight);
`;

const cloth = `
  float l=dot(n,keyView);
  float rim=pow(max(0.,1.-abs(n.z)),2.46);
  float shade=.73*(1.-smoothstep(-.34,.864,l))+.27*(1.-smoothstep(-.12,.04,l));
  float shadowMix=effectiveShade*strandShadow(.0031);
  float gather=smoothstep(112.,119.,headPoint.y);
  C*=mix(vec3(1.),shadeColour,min(1.,shade+.626*shadowMix*gather));
  C+=vec3(.932,.986,1.)*lightEdge*rim*smoothstep(-.056,.684,l);
  C+=vec3(.544,.708,1.)*reflectBlue*(.314+.503*max(0.,n.y));
  C*=mix(vec3(1.),vec3(.584,.577,.776),belowJaw());
  float roll=pow(clamp(dot(n,normalize(keyView+vec3(0.,0.,1.))),0.,1.),9.);
  C+=vec3(.075,.066,.069)*roll*gloss;

`;

const ink = `
  // The inward edges of overlapping locks keep their blue line. Only
  // the edges that meet the bright sky pick up the soft rim light.
  vec3 radial=normalize((headPoint-vec3(0.,133.63,-1.023))*vec3(1.,.89,1.));
  float silhouette=1.-smoothstep(.092,.512,abs(dot(radial,viewInHead)));
  float top=smoothstep(-.336,.773,dot(radial,sunRay));
  float lit=(.35+.65*top)*silhouette;
  float sky=smoothstep(-.25,.31,dot(radial,sunRay));
  C=mix(C,vec3(.45,.613,.921),.26*top+.086);
  C=mix(C,vec3(.981,1.,1.),min(1.,lit*(.447+.863*sky)));
`;

// Apply the expression's tint on the actual lids and cheek. Its lower
// contour is measured in head coordinates and stays on the skin at any
// camera angle. The neutral GLB also carries a fitted translucent surface
// for hosts that don't run this shader.
function gloom(id) {
  if (id !== "Complexion" && id !== "Eyeliner" && id !== "Eyes") return "";
  const pigment =
    id === "Eyeliner"
      ? `
    veil=vec3(.557,.262,.217);
    opacity=.235;
  `
      : id === "Eyes"
        ? `
    // The skin covers share the shadow with the cheek, while the white
    // of the eye and the iris keep their original contrast.
    float exposed=1.-smoothstep(.036,.105,diffuseColor.r-diffuseColor.g);
    #ifdef USE_MAP
      #ifdef PLANA
        if(vMapUv.y>.053)exposed=1.;
      #else
        if(vMapUv.x>.053)exposed=1.;
      #endif
    #endif
    float cornea=smoothstep(.06,.27,diffuseColor.b-diffuseColor.r);
    veil=mix(veil,mix(vec3(.786,.416,.426),vec3(.539,.464,.615),cornea),exposed);
    opacity=mix(opacity,mix(.217,.194,cornea),exposed);
  `
        : "";
  return `
  if(gloomMix>0.){
    float xx=headPoint.x*headPoint.x;
    float edgeY=127.122+.737*exp(-xx*.142)+.00213*xx;
    float d=headPoint.y-edgeY;
    float aa=max(.026,.71*fwidth(d));
    float mask=smoothstep(-aa,aa,d)*smoothstep(1.74,4.78,headPoint.z);
    float high=smoothstep(128.03,133.43,headPoint.y);
    mask*=1.-smoothstep(135.13,139.97,headPoint.y);
    vec3 veil=mix(vec3(1.,.15,.209),vec3(.661,.276,.297),high);
    float opacity=mix(.383,.311,high);
    ${pigment}
    diffuseColor.rgb=mix(diffuseColor.rgb,veil,gloomMix*mask*opacity);
  }
  `;
}

const faceInk = `
  vec3 dir=normalize(headPoint-vec3(0.,131.57,.664));
  float rim=smoothstep(-.24,.612,dot(dir,sunRay));
  float tip=smoothstep(8.191,11.015,headPoint.z);
  C=mix(C,vec3(1.,.564,.553),.205+.397*rim+.317*tip);
`;

const lining = `
  float upper=smoothstep(.34,.874,C.g);
  float wall=1.-smoothstep(.152,.87,n.z);
  C*=mix(vec3(.864,.593,.624),vec3(1.),1.-wall*(1.-upper)*.361);
`;

// Material values for cotton, satin and rubber are deliberately distinct.
const planaGarments = {
  Satin: [[0.629, 0.671, 0.821], 0.213, 0.064],
  Scarf: [[0.651, 0.712, 0.836], 0.139, 0.023],
  PorcelainCloth: [[0.651, 0.712, 0.836], 0.139, 0.023],
  Sailor: [[0.675, 0.723, 0.893], 0.018, 0.004],
  Marine: [[0.562, 0.681, 0.898], 0.013, 0.002],
  Coat: [[0.595, 0.636, 0.813], 0.009, 0.001],
  CoatLining: [[0.669, 0.701, 0.858], 0.009, 0.001],
  Mantle: [[0.576, 0.613, 0.784], 0.012, 0.002],
  Parasol: [[0.672, 0.687, 0.855], 0.019, 0.002],
  SkirtCloth: [[0.656, 0.69, 0.867], 0.014, 0.002],
};
const aronaGarments = {
  Satin: [[0.629, 0.671, 0.821], 0.213, 0.064],
  Scarf: [[0.651, 0.712, 0.836], 0.139, 0.023],
  PorcelainCloth: [[0.651, 0.712, 0.836], 0.139, 0.023],
  Sailor: [[0.675, 0.723, 0.893], 0.141, 0.026],
  Marine: [[0.562, 0.681, 0.898], 0.081, 0.014],
  Footwear: [[0.76, 0.813, 0.951], 0.167, 0.052],
  Parasol: [[0.786, 0.811, 0.927], 0.194, 0.071],
  SkirtCloth: [[0.812, 0.832, 0.926], 0.102, 0.022],
};
const skin = {
  HairContour: ink,
  SatinContour: ink,
  JawContour: faceInk,
  LipContour: faceInk,
  Hair: strands,
  Mouth: visage + lining,
  Eyes: visage + vitreous,
  Complexion: visage,
  Porcelain: porcelain,
  Auricles: porcelain,
  Hands: porcelain,
};
const shoeSurfaces = { Footwear: leather, Hosiery: tights, Outsole: soleRubber };
function gloss(id, weave, plana) {
  if (plana) return id === "Marine" || weave ? "0.015" : id === "Parasol" ? "0.038" : "1.0";
  return id === "Marine" ? "0.038" : weave ? "0.129" : "1.0";
}
export function portraitLight(scene, renderer, texture, plana) {
  const garments = plana ? planaGarments : aronaGarments;
  const woven = plana ? planaWeave : aronaWeave;
  const threadLight = plana ? woolLight : cottonLight;
  const surfaces = [];
  const pivot = scene.getObjectByName("Head");
  if (!renderer || !pivot) return null;
  const sun = castShadows(scene, renderer, 1024);
  const wash = scene.getObjectByName("Shadow");
  const showWash = wash?.material.visible;
  if (wash) wash.material.visible = false;
  const variable = (value) => ({ value });
  const fabric = texture;
  const props = {
    threadMap: variable(fabric),
    weavePower: variable(1),
    strandMap: variable(sun.depth),
    portraitSun: variable(new Matrix4()),
    inHead: variable(new Matrix4()),
    strength: variable(0),
    shadeEnabled: variable(1),
    gloomMix: variable(0),
    sunRay: variable(new Vector3()),
    keyView: variable(new Vector3()),
    viewInHead: variable(new Vector3()),
  };
  for (const object of scene.children) {
    if (!object.isSkinnedMesh) continue;
    const id = object.name;
    const garment = garments[id];
    const surface = plana ? shoeSurfaces[id] : null;
    const grain = plana && id === "Footwear";
    const fibre = grain || (plana && id === "Hosiery");
    const body = surface ?? (garment ? cloth : skin[id]);
    const cast = wash ? gloom(id) : "";
    if (!body && !cast) continue;
    // Plana's GLB stores physical cloth and leather. The cel shader
    // supplies its own light. Restore the originals for scene disposal.
    if ((surface || woven[id]) && object.material.isMeshStandardMaterial) {
      const original = object.material;
      const toon = new MeshBasicMaterial({
        name: id,
        map: original.map,
        vertexColors: original.vertexColors,
        side: original.side,
      });
      surfaces.push({ object, original, toon });
      object.material = toon;
    }
    const material = object.material;
    if (plana) material.defines = { ...material.defines, PLANA: "" };
    const weave =
      woven[id] && object.geometry.hasAttribute("uv1") && object.geometry.hasAttribute("tangent");
    if (weave) material.defines = { ...material.defines, USE_TANGENT: "", USE_UV1: "" };
    const thread = weave
      ? threadFrame +
        `
      uniform sampler2D threadMap;
      uniform float weavePower;
      const float threadDepth=${woven[id]};
    `
      : "";
    const constants = garment
      ? `
    const vec3 shadeColour=vec3(${garment[0].join(",")});
    const float gloss=${gloss(id, weave, plana)};
    const float lightEdge=${garment[1]};
    const float reflectBlue=${garment[2]};
    `
      : "";
    material.customProgramCacheKey = () =>
      (plana ? "plana-" : "") + id + (weave ? "-twill" : "-portrait");
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, props);
      shader.vertexShader =
        vertexData +
        (weave ? threadFrame : "") +
        (fibre ? fibrePoint : "") +
        shader.vertexShader
          .replace(
            "#include <defaultnormal_vertex>",
            "#include <defaultnormal_vertex>\n surfaceNormal=normalize(transformedNormal);",
          )
          .replace(
            "#include <project_vertex>",
            `
          #include <project_vertex>
          ${weave ? "threadUV=uv1; threadDirection=vec4(normalize(transformedTangent),tangent.w);" : ""}
          ${fibre ? "restMM=position*1000.;" : ""}
          vec4 place=modelMatrix*vec4(transformed,1.);
          hairSpace=(portraitSun*place).xyz*.5+.5;
          headPoint=(inHead*place).xyz*100.+vec3(.0,123.7,-.5);
        `,
          );
      shader.fragmentShader =
        common +
        constants +
        thread +
        (grain ? grainFunctions : fibre ? fibrePoint : "") +
        (cast ? "uniform float gloomMix;\n" : "") +
        shader.fragmentShader.replace(
          "#include <color_fragment>",
          `
          #include <color_fragment>
          // Cel uses the baked shadow planes and restrained fabric light.
          // Leave the original eye, skin and hair paints entirely intact.
          float amount=${surface ? "mix(.834,1.,strength)" : garment ? "mix(.556,1.,strength)" : "strength"};
          if(amount>0.){
            vec3 n=normalize(surfaceNormal);
            if(n.z<0.)n=-n;
            vec3 C=diffuseColor.rgb;
            float effectiveShade=shadeEnabled;
            ${body || ""}
            ${weave ? threadLight : ""}
            diffuseColor.rgb=mix(diffuseColor.rgb,C,amount);
          }
          ${cast}
        `,
        );
    };
    material.needsUpdate = true;
  }
  const centre = new Vector3(),
    world = new Vector3(),
    scale = new Vector3(),
    fill = new Vector3(-0.086, 0.113, 0.125);
  function render(camera) {
    if (wash) props.gloomMix.value = wash.morphTargetInfluences[0] * wash.material.opacity;
    pivot.getWorldScale(scale);
    centre.set(0, 0.108, 0).applyMatrix4(pivot.matrixWorld);
    const inv = props.inHead.value.copy(pivot.matrixWorld).invert();
    world
      .set(-0.446, 0.633, 0.626)
      .transformDirection(camera.matrixWorld)
      .multiplyScalar(0.814)
      .add(fill)
      .normalize();
    props.keyView.value.copy(world).transformDirection(camera.matrixWorldInverse);
    props.sunRay.value.copy(world).transformDirection(inv);
    props.viewInHead.value
      .set(0, 0, 1)
      .transformDirection(camera.matrixWorld)
      .transformDirection(inv);
    if (props.strength.value > 0 && props.shadeEnabled.value > 0.5)
      sun.draw(centre, world, scale.y, props.portraitSun.value);
  }
  return {
    render,
    dispose() {
      if (wash) wash.material.visible = showWash;
      for (const { object, original, toon } of surfaces) {
        object.material = original;
        toon.dispose();
      }
      sun.dispose();
    },
    strength: props.strength,
    shadows: props.shadeEnabled,
    weave: props.weavePower,
  };
}
