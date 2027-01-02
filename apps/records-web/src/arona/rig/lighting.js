import { leather, tights, soleRubber, fibrePoint, grainFunctions } from "./finish.js";
import { Matrix4, MeshBasicMaterial, Vector3 } from "three";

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

// Keep the opening's cel atlas and vertex colours on the skin and hair.
// Only the fabric, shoes and the expression tint need a live shader.
const vertexData = `
varying vec3 surfaceNormal;
varying vec3 headPoint;
uniform mat4 inHead;
`;

const common = `
varying vec3 surfaceNormal;
varying vec3 headPoint;
uniform vec3 keyView;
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
  C*=mix(vec3(1.),shadeColour,shade);
  C+=vec3(.932,.986,1.)*lightEdge*rim*smoothstep(-.056,.684,l);
  C+=vec3(.544,.708,1.)*reflectBlue*(.314+.503*max(0.,n.y));
  C*=mix(vec3(1.),vec3(.584,.577,.776),belowJaw());
  float roll=pow(clamp(dot(n,normalize(keyView+vec3(0.,0.,1.))),0.,1.),9.);
  C+=vec3(.075,.066,.069)*roll*gloss;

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
const shoeSurfaces = { Footwear: leather, Hosiery: tights, Outsole: soleRubber };
function gloss(id, weave, plana) {
  if (plana) return id === "Marine" || weave ? "0.015" : id === "Parasol" ? "0.038" : "1.0";
  return id === "Marine" ? "0.038" : weave ? "0.129" : "1.0";
}
export function portraitLight(scene, texture, plana) {
  const garments = plana ? planaGarments : aronaGarments;
  const woven = plana ? planaWeave : aronaWeave;
  const threadLight = plana ? woolLight : cottonLight;
  const surfaces = [];
  const pivot = scene.getObjectByName("Head");
  if (!pivot) return null;
  const wash = scene.getObjectByName("Shadow");
  const showWash = wash?.material.visible;
  if (wash) wash.material.visible = false;
  const variable = (value) => ({ value });
  const props = {
    threadMap: variable(texture),
    weavePower: variable(1),
    inHead: variable(new Matrix4()),
    gloomMix: variable(0),
    keyView: variable(new Vector3()),
  };
  for (const object of scene.children) {
    if (!object.isSkinnedMesh) continue;
    const id = object.name;
    const garment = garments[id];
    const surface = plana ? shoeSurfaces[id] : null;
    const grain = plana && id === "Footwear";
    const fibre = grain || (plana && id === "Hosiery");
    const body = surface ?? (garment ? cloth : "");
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
    const lit = body
      ? `
        vec3 n=normalize(surfaceNormal);
        if(n.z<0.)n=-n;
        vec3 C=diffuseColor.rgb;
        ${body}
        ${weave ? threadLight : ""}
        diffuseColor.rgb=mix(diffuseColor.rgb,C,${surface ? ".834" : ".556"});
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
          ${lit}
          ${cast}
        `,
        );
    };
    material.needsUpdate = true;
  }
  const world = new Vector3(),
    fill = new Vector3(-0.086, 0.113, 0.125);
  function render(camera) {
    if (wash) props.gloomMix.value = wash.morphTargetInfluences[0] * wash.material.opacity;
    props.inHead.value.copy(pivot.matrixWorld).invert();
    world
      .set(-0.446, 0.633, 0.626)
      .transformDirection(camera.matrixWorld)
      .multiplyScalar(0.814)
      .add(fill)
      .normalize();
    props.keyView.value.copy(world).transformDirection(camera.matrixWorldInverse);
  }
  return {
    render,
    dispose() {
      if (wash) wash.material.visible = showWash;
      for (const { object, original, toon } of surfaces) {
        object.material = original;
        toon.dispose();
      }
    },
    weave: props.weavePower,
  };
}
