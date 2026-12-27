// All reflected light is evaluated in view space. Grain and compression
// marks, however, belong to the shoe and are sampled in the rest pose.
export const fibrePoint = "varying vec3 restMM;\n";
export const grainFunctions =
  fibrePoint +
  `
float grainHash(vec3 p) {
  p=fract(p*vec3(.1031,.11369,.13787));
  p+=dot(p,p.zyx+19.19);
  return fract((p.x+p.y)*p.z);
}
float leatherGrain(vec3 p){
  vec3 i=floor(p),w=fract(p);
  w=w*w*(3.-2.*w);
  vec4 bottom=vec4(grainHash(i),grainHash(i+vec3(1.,0.,0.)),
                   grainHash(i+vec3(0.,1.,0.)),grainHash(i+vec3(1.,1.,0.)));
  i.z+=1.;
  vec4 top=vec4(grainHash(i),grainHash(i+vec3(1.,0.,0.)),
                grainHash(i+vec3(0.,1.,0.)),grainHash(i+vec3(1.,1.,0.)));
  vec4 m=mix(bottom,top,w.z);
  vec2 k=mix(m.xz,m.yw,w.x);
  return mix(k.x,k.y,w.y)-.5;
}
`;

// A broad sky reflection, a diffused key and a short white strip each
// have their own roll-off. Limit sharp reflections on sub-pixel ridges.
export const leather = `
  vec3 R=reflect(vec3(0.,0.,-1.),n);
  vec3 key=normalize(keyView+vec3(.088,.132,.0));
  vec3 right=normalize(cross(vec3(.05,1.,0.),key));
  vec3 up=cross(key,right);
  vec2 l=vec2(dot(R,right),dot(R,up));
  float d=clamp(dot(n,keyView),0.,1.);
  vec3 dn=fwidth(n);
  float slope=dot(dn,dn);
  float footprint=length(fwidth(restMM));
  float grain=leatherGrain(restMM*vec3(1.39,1.61,1.31))*(1.-smoothstep(.45,1.31,footprint));
  float bloom=leatherGrain(restMM*vec3(.197,.33,.32))*(1.-smoothstep(1.2,5.4,footprint));
  float broad=pow(max(dot(key,R),0.),6.3);
  float soft=pow(max(dot(key,R),0.),19.);
  vec2 box=l*vec2(2.32,4.91);
  float panel=(1.-smoothstep(.32,1.53+min(.29,3.*slope),length(box))) * smoothstep(.33,.821,dot(key,R));
  float flank=pow(max(0.,dot(R,normalize(vec3(.94,.36,-.14)))),17.);
  float fresnel=pow(max(1.-n.z,0.),3.);
  float sky=smoothstep(.052,.812,R.y)*(.51+.49*n.y);
  float edge=pow(max(0.,1.-abs(R.y-.19)),3.)*smoothstep(.43,1.,abs(R.x));
  float gloss=1./(1.+17.2*slope);
  float polished=smoothstep(.0035,.022,C.b);
  float shade=smoothstep(.011,.053,C.b);
  // The narrow skylight clears the high instep even in a level shot.
  // Foreshorten it on steep quarters, but let it round onto the tongue.
  vec3 roof=normalize(vec3(-.207,.973,-.163));
  vec2 high=vec2(dot(R,normalize(vec3(.973,.207,0.))),dot(R,normalize(vec3(0.,.163,.973))));
  float skyKey=pow(max(0.,dot(R,roof)),13.);
  float window=(1.-smoothstep(.11,1.18,length(high*vec2(3.37,5.46))))*skyKey;
  float instep=smoothstep(22.,46.,restMM.y)*smoothstep(7.,34.,restMM.z);
  float reflection=.022*broad+.035*soft+.125*panel*gloss+.026*flank+.014*edge+.017*sky;
  float crown=1.-smoothstep(97.,142.,restMM.z);
  reflection+=(.025*skyKey+.118*window*gloss)*(.48+.52*instep)*(.103+.897*crown);
  float tongue=smoothstep(56.,72.,restMM.y)*smoothstep(9.,28.,restMM.z);
  float sheen=pow(max(0.,dot(R,normalize(vec3(.22,.747,-.655)))),23.);
  reflection+=tongue*(sheen*.075+.008)*gloss;
  reflection+=.018*pow(max(dot(R,normalize(vec3(.331,.254,-.91))),0.),29.)*instep;
  C*=mix(vec3(.661,.696,.85),vec3(1.),d)*(.77+.161*grain+.062*bloom);
  C+=vec3(.779,.862,1.)*(reflection*(.48+.52*shade)+.036*sky*fresnel+.0031*fresnel)
      *polished*(1.+.379*grain+.101*bloom);
`;
export const soleRubber = `
  float d=smoothstep(-.39,1.,dot(n,keyView));
  C*=.66+.29*d;
  C+=vec3(.002,.0024,.0036)*pow(1.-clamp(n.z,0.,1.),2.)*d;
`;
export const tights = `
  float d=dot(n,keyView);
  float rim=pow(1.-clamp(n.z,0.,1.),2.7);
  float beam=pow(max(0.,dot(n,normalize(vec3(-.22,.07,1.)))),8.6);
  float fill=smoothstep(72.,188.,restMM.y)*(1.-smoothstep(354.,473.,restMM.y));
  float flank=pow(max(0.,dot(n,normalize(vec3(-.78,.09,.676)))),4.9);
  C*=mix(vec3(.739,.757,.859),vec3(1.),smoothstep(-.54,.74,d));
  C+=vec3(.005,.007,.0151)*(beam*.57*fill+flank*.58*fill+rim*.744)*smoothstep(-.21,.54,d);
`;
