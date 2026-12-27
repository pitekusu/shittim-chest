import { portraitLight } from "./lighting.js";
import { ReplaceStencilOp, NotEqualStencilFunc } from "three";

// Optional render state only. Camera motion must never enter the skeleton,
// morph weights, hair or facial geometry. The GLB is complete on its own.
export function viewRig(scene, renderer, texture, plana) {
  const lighting = portraitLight(scene, renderer, texture, plana);
  const bone = (name) => scene.getObjectByName(name);
  // In profile the cheeks can turn away before the far side of the nose.
  // Reserve a bit of the stencil so the two outline shells meet only on
  // the silhouette. On a target without stencil the regular hulls still draw.
  for (const name of ["Complexion", "Mouth", "JawContour", "LipContour"]) {
    const mesh = bone(name);
    if (!mesh) continue;
    const m = mesh.material;
    m.stencilWrite = true;
    m.stencilRef = 1;
    m.stencilFuncMask = 1;
    if (name.endsWith("Contour")) {
      mesh.renderOrder = 1;
      m.stencilFunc = NotEqualStencilFunc;
      m.stencilWriteMask = 0;
    } else {
      m.stencilWriteMask = 1;
      m.stencilZPass = ReplaceStencilOp;
    }
  }
  function updateLight(camera) {
    if (lighting) lighting.render(camera);
  }
  updateLight.lighting = lighting;
  updateLight.dispose = () => lighting?.dispose();
  return updateLight;
}
