import { BufferGeometry, Matrix4, Quaternion, Scene, Vector3 } from "three";
import { digitPoint, digits, knuckles, palmFrame } from "../hands.js";

// Use the exported skin itself. Only the triangle selection is different
// from the full view. The skeleton, skin weights, UVs and materials stay
// shared, so manual seeking and the transition between clips are identical.
export function isolateArm(scene, id) {
  const keep = new Set(),
    pass = new Scene();
  const roots = id === "parasol" ? ["ParasolRig"] : ["Shoulder" + id, "ParasolRig"];
  for (const name of roots) {
    scene.getObjectByName(name).traverse((b) => {
      if (b.isBone) keep.add(b);
    });
  }
  for (const mesh of scene.children) {
    if (!mesh.isSkinnedMesh) continue;
    const original = mesh.geometry;
    const joint = original.attributes.skinIndex;
    const include = mesh.skeleton.bones.map((b) => keep.has(b));
    const index = original.index.array;
    const selected = [];
    for (let i = 0; i < index.length; i += 3) {
      if (
        include[joint.getX(index[i])] &&
        include[joint.getX(index[i + 1])] &&
        include[joint.getX(index[i + 2])]
      )
        selected.push(index[i], index[i + 1], index[i + 2]);
    }
    if (!selected.length) continue;
    const g = new BufferGeometry();
    for (const [key, attr] of Object.entries(original.attributes)) g.setAttribute(key, attr);
    g.setIndex(selected);
    const section = mesh.clone(false);
    section.geometry = g;
    section.frustumCulled = false;
    pass.add(section);
  }
  return pass;
}

// All offsets are authored in centimetres and transformed by the actual
// distal joints. The framing follows the fingertips even as they curl.
function landmarks(s) {
  const { D, P, point } = palmFrame(s);
  const basis = new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(D.clone().cross(P), D, P),
  );
  const palm = point(3.26, 0.49, 0.21).multiplyScalar(0.01);
  const nails = digits.slice(0, 3).map((f) => [
    f[0] + "Tip",
    point(...digitPoint(f, 0.879))
      .sub(point(...digitPoint(f, knuckles(f)[2])))
      .multiplyScalar(0.01),
  ]);
  return { basis, palm, nails };
}
const marks = { R: landmarks(-1), L: landmarks(1) };
export function handCamera(bones, id, tips, orbit, target) {
  const wrist = bones["Hand" + id];
  const { basis, palm, nails } = marks[id];
  const centre = new Vector3();
  for (const [name, offset] of nails) centre.add(bones[name + id].localToWorld(offset.clone()));
  centre.multiplyScalar(1 / nails.length);
  if (tips) target.copy(centre);
  else target.copy(wrist.localToWorld(palm.clone())).lerp(centre, 0.31);
  const pivot = tips ? bones["MiddleTip" + id] : wrist;
  orbit.premultiply(basis).premultiply(pivot.getWorldQuaternion(new Quaternion()));
}

// Positions are in the moving prop's local frame, in centimetres. A
// separate target follows the hanging whale instead of the umbrella shaft.
export const parasolViews = {
  whole: { at: [19.8, -2.56, 0], ratio: 2.073, yaw: -149, pitch: 7, scale: 0.422 },
  hold: { at: [18.2, -1.52, 0], ratio: 1.826, yaw: -164, pitch: 4, scale: 0.512 },
  stock: { at: [-8.32, -0.72, 0], ratio: 1.4, yaw: 14, pitch: 6, scale: 0.212 },
  canopy: { at: [9.04, -0.52, 0], ratio: 1.2, yaw: -125, pitch: 11, scale: 0.201 },
  tip: { at: [60.08, 0.052, 0], ratio: 1.28, yaw: 141, pitch: 12, scale: 0.126 },
  whale: { at: [0, -5.28, 0], ratio: 1, yaw: 0, pitch: 2, scale: 0.185 },
};
export const planaParasolViews = {
  whole: { at: [-3.26, -0.27, 0], ratio: 2.163, yaw: 0, pitch: 3.5, scale: 0.447 },
  hold: { at: [-0.04, 0.17, 1.28], ratio: 1.523, yaw: -14, pitch: -6, scale: 0.324 },
  stock: { at: [30.356, -0.847, 0], ratio: 1.615, yaw: 4, pitch: 5, scale: 0.176 },
  canopy: { at: [16.836, -0.14, 0], ratio: 1.013, yaw: 48, pitch: 7, scale: 0.244 },
  tip: { at: [-41.389, 0.112, 0], ratio: 1.28, yaw: -36, pitch: 14, scale: 0.121 },
  mark: { at: [36.113, 0.827, 1.02], ratio: 1.65, yaw: 4, pitch: 0, scale: 0.077 },
};

export function parasolCamera(bones, id, target, presets) {
  const pivot = id === "whale" ? bones.Whale : bones.ParasolRig;
  target.fromArray(presets[id].at).multiplyScalar(0.01);
  pivot.localToWorld(target);
}
