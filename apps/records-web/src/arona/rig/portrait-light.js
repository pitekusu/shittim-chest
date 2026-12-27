import * as T from "three";

// Linear HDR light cards. Keep the reflections independent of the backdrop
// and of any network assets. The small forward softbox gives the eye a catchlight.
function lightTent() {
  const w = 512,
    h = 256,
    pixels = new Uint16Array(w * h * 4),
    half = T.DataUtils.toHalfFloat;
  const cards = [
    [-0.58, 0.62, 1, 0.37, 0.49, 6.2, 1, 0.94, 0.87],
    [-0.36, 0.32, 1, 0.098, 0.078, 31, 1, 0.98, 0.92],
    [0.88, 0.18, 0.65, 0.315, 0.57, 2.1, 0.88, 0.94, 1],
    [0.67, 0.57, -0.61, 0.24, 0.63, 6.3, 0.76, 0.88, 1],
    [-0.51, 0.64, -0.8, 0.15, 0.67, 3.6, 1, 0.93, 0.87],
    [0, 1, -0.15, 0.63, 0.26, 2.9, 1, 0.93, 0.86],
  ].map(([x, y, z, u, v, e, r, g, b]) => {
    const a = new T.Vector3(x, y, z).normalize();
    const side = new T.Vector3(a.z, 0, -a.x).normalize();
    const up = new T.Vector3().crossVectors(side, a);
    return { a, side, up, u, v, e, r, g, b };
  });
  const d = new T.Vector3();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const lon = ((x + 0.5) / w - 0.5) * 2 * Math.PI,
        lat = ((y + 0.5) / h - 0.5) * Math.PI;
      d.set(Math.cos(lon) * Math.cos(lat), Math.sin(lat), Math.sin(lon) * Math.cos(lat));
      const base = 0.085 + 0.072 * d.y;
      let r = base + 0.044,
        g = base + 0.05,
        b = base + 0.064;
      for (const light of cards) {
        const { a, side, up, u, v, e } = light,
          t = d.dot(a);
        if (t < 0.55) continue;
        const edge = Math.max(Math.abs(side.dot(d) / (t * u)), Math.abs(up.dot(d) / (t * v)));
        const level = T.MathUtils.smoothstep(1.05 - edge, 0, 0.115) * e;
        r += level * light.r;
        g += level * light.g;
        b += level * light.b;
      }
      const j = 4 * (y * w + x);
      pixels[j] = half(r);
      pixels[j + 1] = half(g);
      pixels[j + 2] = half(b);
      pixels[j + 3] = half(1);
    }
  const texture = new T.DataTexture(pixels, w, h, T.RGBAFormat, T.HalfFloatType);
  texture.mapping = T.EquirectangularReflectionMapping;
  texture.colorSpace = T.LinearSRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
// Three omits tone mapping when rendering into the shared offscreen target.
// Apply its neutral curve to the portrait only, before compositing the sky.
function neutral(shader) {
  shader.fragmentShader =
    "#include <tonemapping_pars_fragment>\n" +
    shader.fragmentShader.replace(
      "#include <tonemapping_fragment>",
      "gl_FragColor.rgb = NeutralToneMapping(gl_FragColor.rgb);",
    );
}

export function portraitLights(renderer, scene, materials) {
  const originalExposure = renderer.toneMappingExposure;
  for (const mat of materials) mat.onBeforeCompile = neutral;
  const cards = lightTent();
  const pmrem = new T.PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(cards);
  pmrem.dispose();
  cards.dispose();
  scene.environment = env.texture;
  scene.environmentIntensity = 0.73;
  const soft = new T.HemisphereLight(0xf5f8ff, 0xffebe4, 0.75);
  scene.add(soft);
  function lamp(c, key, x, y, z) {
    const l = new T.DirectionalLight(c, key);
    l.position.set(x, y, z);
    scene.add(l);
    return l;
  }
  const key = lamp(0xfff0de, 1.84, -3.5, 4.5, 6.7);
  const fill = lamp(0xe1edff, 0.62, 5.5, 2.2, 3.4);
  const rim = lamp(0xd7e6ff, 1.99, 2.7, 3.2, -4.9);
  const low = lamp(0xffede6, 0.33, -1, -3, 5.4);
  function preset(mode = "studio") {
    const drama = mode === "rim",
      bright = mode === "light";
    key.intensity = drama ? 2.68 : bright ? 1.61 : 1.87;
    key.position.set(drama ? -6 : -3.5, drama ? 3.4 : 4.5, drama ? 3.1 : 6.7);
    rim.intensity = drama ? 3.28 : bright ? 1.69 : 2.1;
    fill.intensity = drama ? 0.23 : bright ? 0.84 : 0.61;
    scene.environmentIntensity = drama ? 0.41 : bright ? 0.88 : 0.73;
    soft.intensity = drama ? 0.45 : bright ? 1.06 : 0.75;
    low.intensity = drama ? 0.12 : 0.33;
    renderer.toneMappingExposure = bright ? 1.17 : 1.15;
  }
  preset();
  return {
    preset,
    dispose() {
      scene.environment = null;
      env.dispose();
      renderer.toneMappingExposure = originalExposure;
    },
  };
}
