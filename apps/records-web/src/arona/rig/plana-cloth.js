import { Bone, Matrix4, MathUtils, Skeleton, Uint16BufferAttribute, Vector3 } from "three";

// Metres in Plana's bind pose. Two samples per pleat. The inside ellipse
// passes through the valleys, not the tips of the folds. The outer ellipse
// is the neutral surface for the stretch and bend constraints. Below the
// skirt, continue the same lattice down the longer coat to carry momentum.
// height, inside X/Z radii, centre Z, neutral X/Z radii
const sections = [
  [0.9, 0.096, 0.075, -0.003, 0.112, 0.086],
  [0.847, 0.115, 0.087, -0.006, 0.123, 0.095],
  [0.801, 0.127, 0.096, -0.007, 0.136, 0.104],
  [0.736, 0.132, 0.1, -0.008, 0.144, 0.11],
  [0.67, 0.132, 0.098, -0.007, 0.148, 0.114],
  [0.596, 0.137, 0.099, -0.004, 0.152, 0.115],
  [0.521, 0.145, 0.101, -0.002, 0.16, 0.114],
  [0.456, 0.147, 0.103, -0.005, 0.173, 0.126],
  [0.39, 0.15, 0.107, -0.008, 0.189, 0.142],
  [0.32, 0.163, 0.12, -0.011, 0.204, 0.16],
  [0.25, 0.184, 0.142, -0.014, 0.219, 0.175],
  [0.175, 0.199, 0.159, -0.016, 0.229, 0.185],
  [0.1, 0.214, 0.17, -0.017, 0.23, 0.186],
];
export const columns = 24;
export const stepSeconds = 1 / 120;
export const frameSize = sections.length * columns * 3;
const { clamp, lerp } = MathUtils;
const vector = (...args) => new Vector3(...args);

function particle(section, row, column) {
  const [y, innerX, innerZ, centreZ, width, depth] = section;
  const angle = (column * 2 * Math.PI) / columns;
  const x = Math.sin(angle),
    z = Math.cos(angle);
  const home = vector(width * x, y, depth * z + centreZ);
  const normal = vector(x / innerX, 0, z / innerZ).normalize();
  const inside = vector(innerX * x, y, innerZ * z + centreZ);
  return {
    home,
    normal,
    allowance: normal.dot(home) - normal.dot(inside),
    row,
    column,
    mobile: row === 0 ? 0 : 1,
    position: home.clone(),
    previous: vector(),
    last: vector(),
    spring: lerp(0.018, 0.003, clamp((0.69 - y) / 0.31, 0, 1)),
  };
}

// Each leg is two tapered elliptical segments. Project its cross-section
// onto this panel's outward normal. An oblique cut gets wider as the knee
// rises. Take the outside of both legs so the cloth spans the gap.
function support({ hip, knee, ankle }, normal, y) {
  const upper = y >= knee.y;
  const a = upper ? hip : knee,
    b = upper ? knee : ankle;
  const span = Math.max(0.001, a.y - b.y);
  const t = clamp((a.y - y) / span, 0, 1);
  const centre = lerp(normal.dot(a), normal.dot(b), t);
  const taper = upper ? clamp((t - 0.22) / 0.78, 0, 1) : clamp((t - 0.45) / 0.55, 0, 1);
  const width = upper ? 0.061 - 0.027 * taper : 0.034 - 0.012 * taper;
  const depth = upper ? 0.072 - 0.032 * taper : 0.04 - 0.013 * taper;
  const slope = (normal.dot(b) - normal.dot(a)) / span;
  return (
    centre + Math.sqrt((normal.x * width) ** 2 + (normal.z * depth) ** 2 + (slope * depth) ** 2)
  );
}

// Project length, shear and curvature constraints in the moving hip frame.
// Evaluate collision last on every pass, including the one sent to the GPU.
function constraints(grid) {
  const seams = [],
    bends = [];
  for (const p of grid) {
    if (!p.mobile) continue;
    const neighbour = (up, across) =>
      grid[(p.row - up) * columns + ((p.column + columns + across) % columns)];
    const sew = (b, tension, shape) =>
      seams.push({ a: p, b, length: p.home.distanceTo(b.home), tension, shape });
    sew(neighbour(1, 0), 0.92, 0.041);
    sew(neighbour(0, 1), 0.42, 0.15);
    sew(neighbour(1, 1), 0.16, 0.024);
    sew(neighbour(1, -1), 0.16, 0.024);
    if (p.row >= 2) {
      bends.push({ a: neighbour(2, 0), b: neighbour(1, 0), c: p, strength: 0.82 });
      sew(neighbour(2, 0), 0.33, 0.016);
    }
    bends.push({ a: neighbour(0, -1), b: p, c: neighbour(0, 1), strength: 0.34 });
    if (p.row >= 4) bends.push({ a: neighbour(4, 0), b: neighbour(2, 0), c: p, strength: 0.49 });
  }
  const delta = vector(),
    correction = vector();
  return (left, right) => {
    for (let pass = 0; pass < 6; pass++) {
      for (const { a, b, length, tension, shape } of seams) {
        delta.subVectors(a.position, b.position);
        const strain = length / Math.max(1e-8, delta.length()) - 1;
        correction
          .subVectors(a.home, b.home)
          .sub(delta)
          .multiplyScalar(shape)
          .addScaledVector(delta, strain * tension)
          .divideScalar(1 + b.mobile);
        a.position.add(correction);
        b.position.addScaledVector(correction, -b.mobile);
      }
      for (const { a, b, c, strength } of bends) {
        correction
          .subVectors(a.position, a.home)
          .add(c.position)
          .sub(c.home)
          .addScaledVector(b.position, -2)
          .addScaledVector(b.home, 2)
          .multiplyScalar(strength / (a.mobile + 5));
        b.position.addScaledVector(correction, 2);
        a.position.addScaledVector(correction, -a.mobile);
        c.position.sub(correction);
      }
      for (const { position, normal, allowance } of grid) {
        if (position.y > 0.84) continue;
        const limit = Math.max(
          support(left, normal, position.y),
          support(right, normal, position.y),
        );
        // Clearance includes the lining, outline, and interpolation across panels.
        const depth = limit + 0.0095 + allowance - normal.dot(position);
        if (depth > 0) position.addScaledVector(normal, depth);
      }
    }
  };
}

export function clothSolver(root) {
  const grid = sections.flatMap((s, i) =>
    Array.from({ length: columns }, (_, j) => particle(s, i, j)),
  );
  const solve = constraints(grid);
  const hips = root.getObjectByName("Hips");
  const sk = root.getObjectByName("SkirtCloth").skeleton;
  const bind = sk.boneInverses[sk.bones.indexOf(hips)];
  const toWorld = new Matrix4(),
    toBind = new Matrix4();
  const legs = ["L", "R"].map((s) => ({
    thigh: root.getObjectByName("Thigh" + s),
    shin: root.getObjectByName("Shin" + s),
    foot: root.getObjectByName("Foot" + s),
    hip: vector(),
    knee: vector(),
    ankle: vector(),
  }));
  const displacement = vector();
  let cold = true;
  return (output, offset = 0, reset = false) => {
    toWorld.multiplyMatrices(hips.matrixWorld, bind);
    toBind.copy(toWorld).invert();
    for (const leg of legs) {
      leg.hip.setFromMatrixPosition(leg.thigh.matrixWorld).applyMatrix4(toBind);
      leg.hip.z -= 0.007;
      leg.knee.setFromMatrixPosition(leg.shin.matrixWorld).applyMatrix4(toBind);
      leg.ankle.setFromMatrixPosition(leg.foot.matrixWorld).applyMatrix4(toBind);
    }
    // Verlet integration in world space lets the cloth trail a change of
    // direction. Only the top ring is pinned to the waistband.
    for (const { position, home, last, previous, mobile, spring } of grid) {
      if (cold || reset || !mobile) {
        last.copy(home).applyMatrix4(toWorld);
        position.copy(home);
      } else {
        position.subVectors(last, previous).multiplyScalar(0.853).add(last);
        position.y -= 9.81 * stepSeconds ** 2;
        position.applyMatrix4(toBind).lerp(home, spring);
      }
    }
    cold = false;
    solve(legs[0], legs[1]);
    for (const { position, home, last, previous } of grid) {
      previous.copy(last);
      last.copy(position).applyMatrix4(toWorld);
      if (output) {
        displacement.subVectors(position, home).toArray(output, offset);
        offset += 3;
      }
    }
  };
}

// Bind once. The original positions, UVs, pleats and the skin of the legs
// stay intact. Shared meshes (seams and outlines) also contain non-clothing
// parts, so select by the original joint weights rather than by height.
export function clothSkin(root) {
  const source = root.getObjectByName("SkirtCloth").skeleton;
  const fabric = source.bones.map((b) => /^(Skirt|Coat)/.test(b.name));
  const hips = root.getObjectByName("Hips");
  const inverse = source.boneInverses[source.bones.indexOf(hips)];
  const offset = source.bones.length;
  const controls = Array.from({ length: frameSize / 3 }, () => new Bone());
  const anchors = sections.flatMap((section, i) =>
    Array.from({ length: columns }, (_, j) => particle(section, i, j).home.applyMatrix4(inverse)),
  );
  const up = vector(0, 1, 0);
  hips.add(...controls);
  const skeleton = new Skeleton(
    [...source.bones, ...controls],
    [...source.boneInverses, ...controls.map(() => inverse)],
  );
  const p = vector();
  for (const name of ["SkirtCloth", "SilkFacing", "Coat", "CoatLining", "Shell", "Contour"]) {
    const mesh = root.getObjectByName(name);
    const g = mesh.geometry;
    const { position, skinWeight, skinIndex } = g.attributes;
    // The additional joints no longer fit in the GLB's byte indices.
    const indices = new Uint16BufferAttribute(skinIndex.array, 4);
    for (let i = 0; i < position.count; i++) {
      let cloth = false;
      for (let k = 0; k < 4; k++) {
        if (skinWeight.getComponent(i, k) > 0 && fabric[skinIndex.getComponent(i, k)]) cloth = true;
      }
      if (!cloth) continue;
      const { x, y, z } = p.fromBufferAttribute(position, i);
      let row = 0;
      while (row < sections.length - 2 && sections[row + 1][0] > y) row++;
      const a = sections[row],
        b = sections[row + 1];
      const t = clamp((a[0] - y) / (a[0] - b[0]), 0, 1);
      const phi = Math.atan2(
        x / lerp(a[4], b[4], t),
        (z - lerp(a[3], b[3], t)) / lerp(a[5], b[5], t),
      );
      const step = (phi / (2 * Math.PI) + 1) * columns;
      const k = Math.floor(step),
        u = step - k;
      const first = offset + row * columns;
      const l = first + (k % columns),
        r = first + ((k + 1) % columns);
      indices.setXYZW(i, l, r, l + columns, r + columns);
      skinWeight.setXYZW(i, (1 - u) * (1 - t), u * (1 - t), (1 - u) * t, u * t);
    }
    g.setAttribute("skinIndex", indices);
    mesh.skeleton = skeleton;
  }
  return (data, frame = 0) => {
    const k = Math.floor(frame);
    const next = Math.min(data.length / frameSize - 1, k + 1);
    for (let i = 0; i < controls.length; i++) {
      controls[i].position
        .fromArray(data, frameSize * k + i * 3)
        .lerp(p.fromArray(data, frameSize * next + i * 3), frame - k);
    }
    // Follow the vertical tangent as well as the displacement. Rotate
    // around each anchor so the fabric normals move with the bent panel.
    for (let i = columns; i < controls.length; i++) {
      const above = i - columns,
        below = i + columns < controls.length ? i + columns : i;
      p.subVectors(controls[above].position, controls[below].position);
      p.y += anchors[above].y - anchors[below].y;
      controls[i].quaternion.setFromUnitVectors(up, p.normalize());
    }
    for (let i = columns; i < controls.length; i++) {
      const bone = controls[i];
      bone.position.add(anchors[i]).sub(p.copy(anchors[i]).applyQuaternion(bone.quaternion));
    }
  };
}

// The standalone viewer blends arbitrary pairs of motions. Integrate
// the actual mixed pose; a seek must not impart the skipped velocity.
export function liveCloth(root) {
  const solve = clothSolver(root),
    apply = clothSkin(root);
  const feet = ["FootL", "FootR"].map((name) => root.getObjectByName(name));
  const pose = new Float32Array(frameSize);
  let remainder = 0,
    reset = true;
  return {
    reset() {
      reset = true;
    },
    update(seconds) {
      if (reset) remainder = 0;
      remainder += seconds;
      const steps = reset ? 24 : Math.floor(remainder / stepSeconds);
      if (!steps) return;
      remainder = reset ? 0 : remainder - steps * stepSeconds;
      for (const foot of feet) foot.updateWorldMatrix(true, false);
      for (let i = 0; i < steps; i++) solve(i === steps - 1 ? pose : null, 0, reset && i === 0);
      apply(pose);
      reset = false;
    },
  };
}
