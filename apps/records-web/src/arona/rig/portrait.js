import * as T from "three";
import { portraitFrame } from "./portrait-frame.js";
export { portraitAngles, portraitScales } from "./portrait-frame.js";
import { portraitLights } from "./portrait-light.js";

// GLTFLoader leaves KHR_materials_variants to the application. Use its
// material cache and geometry-dependent settings for each embedded tie.
export async function tieMaterials({ scene, parser }) {
  const tie = scene.getObjectByName("Six_fold_tie");
  const node = parser.json.nodes.find((n) => n.name === tie.name);
  const primitive = parser.json.meshes[node.mesh].primitives[0];
  const { mappings } = primitive.extensions.KHR_materials_variants;
  return Promise.all(
    mappings.map(async ({ material }) => {
      if (material === primitive.material) return tie.material;
      const alternate = new T.Mesh(tie.geometry, await parser.getDependency("material", material));
      parser.assignFinalMaterial(alternate);
      return alternate.material;
    }),
  );
}

// Undo only the two baked contact shadows when the lapel pins are hidden.
// Distances are in millimetres on the supplied figure in its neutral pose.
function pinContact(x, y, z) {
  if (z <= 53 || x <= 39 || x >= 132 || y <= 1251 || y >= 1352) return 1;
  const radial = Math.hypot(x - 85.6, (y - 1309.37) * 1.08);
  const round = 0.67 * (1 - T.MathUtils.smoothstep(radial, 7, 14));
  const dx = x - 71.8,
    dy = (y - 1288.43) * 1.04;
  const notch = Math.max(
    Math.abs(dx - 0.055 * dy) - 6.3,
    Math.abs(dy + 0.055 * dx) - 11.7,
    -dy - 8 - 0.61 * Math.abs(dx),
  );
  return 1 - Math.min(0.81, round + 0.55 * (1 - T.MathUtils.smoothstep(notch, -0.6, 3.68)));
}

function lapel(root) {
  const jacket = root.getObjectByName("Jacket"),
    { color, position } = jacket.geometry.attributes;
  const pinned = color.clone(),
    plain = color.clone(),
    at = new T.Vector3();
  const pins = ["Chrysanthemum", "Blue_Ribbon"].map((name) => root.getObjectByName(name));
  root.updateMatrixWorld(true);
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(position.getY(i) - 1.3) > 0.125) continue;
    jacket.getVertexPosition(i, at).applyMatrix4(jacket.matrixWorld);
    const shade = pinContact(at.x * 1000, at.y * 1000, at.z * 1000);
    if (shade === 1) continue;
    const restore = (value) => Math.min(1, value / shade);
    plain.setXYZ(i, restore(color.getX(i)), restore(color.getY(i)), restore(color.getZ(i)));
  }
  return (visible) => {
    for (const pin of pins) pin.visible = visible;
    color.array.set((visible ? pinned : plain).array);
    color.needsUpdate = true;
  };
}

// Preserve the mixer's baked expression, including in paused frames. A
// manual expression only overrides it for the duration of the draw.
function faceControls(root, faces) {
  const jaw = root.getObjectByName("jaw"),
    axis = new T.Vector3(1, 0, 0);
  const rest = jaw.quaternion.clone(),
    before = rest.clone(),
    hinge = rest.clone();
  const channels = Object.entries(faces[0].morphTargetDictionary);
  const saved = faces.map((f) => f.morphTargetInfluences.slice());
  return {
    apply(values, blink) {
      if (!values) return;
      for (const [i, mesh] of faces.entries()) {
        const weights = mesh.morphTargetInfluences;
        for (const [key, id] of channels) {
          saved[i][id] = weights[id];
          const amount = values[key] ?? 0;
          weights[id] = key === "Blink" && blink ? Math.max(weights[id], amount) : amount;
        }
      }
      before.copy(jaw.quaternion);
      const bend = (values.JawLower ?? 0) * 6 + (values.LipsPart ?? 0) * 0.99;
      jaw.quaternion.copy(rest).multiply(hinge.setFromAxisAngle(axis, T.MathUtils.degToRad(bend)));
      jaw.updateMatrixWorld(true);
    },
    restore() {
      for (const [i, mesh] of faces.entries())
        for (const [, id] of channels) mesh.morphTargetInfluences[id] = saved[i][id];
      jaw.quaternion.copy(before);
    },
  };
}

// Sample the actual leather soles once in bind space. Ground contact
// must follow the leading toe or the trailing heel as weight transfers.
function shoes(root) {
  const mesh = root.getObjectByName("Oxfords"),
    a = mesh.geometry.attributes.position;
  const contacts = [[], []],
    point = new T.Vector3();
  // Keep lower-envelope vertices at the toe, heel and through the instep.
  const bins = [new Map(), new Map()];
  for (let i = 0; i < a.count; i++) {
    if (a.getY(i) > 0.022) continue;
    const bin = bins[+(a.getX(i) > 0)],
      key = Math.round(85 * a.getZ(i)) * 100 + Math.round(85 * a.getX(i));
    if (!bin.has(key) || a.getY(i) < a.getY(bin.get(key))) bin.set(key, i);
  }
  for (const side of [0, 1]) contacts[side].push(...bins[side].values());
  const feet = [new T.Vector3(), new T.Vector3()];
  const soles = new T.Box3();
  const project = (vec, out, camera) => {
    point.copy(vec).project(camera);
    out.set(0.5 + 0.5 * point.x, 0.5 + 0.5 * point.y);
  };
  return {
    soles,
    update(walk) {
      soles.makeEmpty();
      root.position.y = 0;
      root.updateMatrixWorld(true);
      for (const i of [0, 1]) {
        const foot = feet[i];
        foot.set(0, 0, 0);
        let floor = Infinity,
          weight = 0;
        for (const id of contacts[i]) {
          mesh.getVertexPosition(id, point);
          soles.expandByPoint(point);
          floor = Math.min(floor, point.y);
          // Blend adjacent contact samples so a nearly flat sole does not
          // jump from heel to toe when it rocks past horizontal.
          const w = Math.exp(-point.y / 0.005);
          foot.addScaledVector(point, w);
          weight += w;
        }
        if (weight > 0) foot.divideScalar(weight);
        foot.y = floor;
      }
      // The imported walk lifts the whole figure slightly. Preserve its tracks.
      if (walk) {
        const lift = -Math.min(feet[0].y, feet[1].y);
        for (const foot of feet) foot.y += lift;
        root.position.y = lift;
        soles.min.y += lift;
        soles.max.y += lift;
        root.updateMatrixWorld(true);
      }
    },
    project(camera, u) {
      u.light.value = 0;
      for (const [i, side] of ["R", "L"].entries()) {
        const v = feet[i];
        u["energy" + side].value = Math.exp(-Math.max(0, v.y - 0.002) * 35);
        project(point.set(v.x, 0.001, v.z), u["foot" + side].value, camera);
      }
      project(point.set(0, 0.001, 0), u.floorOrigin.value, camera);
    },
  };
}

export function portrait(renderer, scene, gltf) {
  const { scene: root, ties } = gltf;
  const tie = root.getObjectByName("Six_fold_tie");
  const setPins = lapel(root);
  const materials = new Set(ties),
    faces = [],
    fabric = new Map();
  root.traverse((mesh) => {
    if (!mesh.isMesh) return;
    materials.add(mesh.material);
    if (mesh.morphTargetDictionary) faces.push(mesh);
  });
  for (const mat of materials) {
    if (!mat.normalMap || !mat.roughnessMap || !mat.aoMap) continue;
    for (const map of [mat.map, mat.normalMap, mat.roughnessMap, mat.aoMap])
      if (map) map.anisotropy = 4;
    fabric.set(mat, mat.normalScale.clone());
  }
  const face = faceControls(root, faces),
    ground = shoes(root);
  const lights = portraitLights(renderer, scene, materials);
  let expression, manual, previous;
  return {
    configure(settings) {
      manual = settings.expression === "Custom";
      expression = manual ? settings.face : root.userData.expressionPresets[settings.expression];
      tie.material = ties[settings.tie];
      if (settings.pins !== previous?.pins) setPins(settings.pins);
      if (settings.lighting !== previous?.lighting) lights.preset(settings.lighting);
      if (settings.weave !== previous?.weave)
        for (const [mat, base] of fabric) mat.normalScale.copy(base).multiplyScalar(settings.weave);
      previous = settings;
    },
    update(player) {
      ground.update(player.clips[player.index].name === "Walk");
      face.apply(expression, !manual);
    },
    afterDraw() {
      if (expression) face.restore();
    },
    frame: portraitFrame,
    soles: ground.soles,
    project: (camera, uniforms) => ground.project(camera, uniforms),
    dispose: () => lights.dispose(),
  };
}
