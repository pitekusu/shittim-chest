import { viewRig } from "./view-rig.js";
import { shoreProjection } from "./ground.js";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { backdrop } from "./sky.js";
import { Player } from "./player.js";
import { ClassicPlayer, classicShore } from "./classic.js";
import { handCamera, isolateArm, parasolCamera, parasolViews } from "./hand-inspection.js";

const D = T.MathUtils.DEG2RAD;
const clamp = T.MathUtils.clamp;
const smooth = T.MathUtils.smoothstep;
const vec = (...args) => new T.Vector3(...args);
// A zoomed-out face study joins the normal world-space view before
// reaching the waist preset. Zooming back in no longer mounts the camera
// on the animated head.
export const studyLimit = 0.891;
export const angles = { yaw: -16, pitch: 2.11 };
export const views = {
  full: { scale: 1.819, label: "全身" },
  waist: { scale: 0.946, label: "上半身" },
  head: { scale: 0.653, label: "顔" },
  inspect: { scale: 0.546, label: "顔の確認" },
  parasol: { scale: parasolViews.whole.scale, label: "傘" },
  hands: { scale: 0.183, label: "手元" },
  skirt: { scale: 0.482, label: "スカート" },
  knees: { scale: 0.367, label: "膝" },
  shoes: { scale: 0.384, label: "靴" },
};

// Read embedded images directly from their buffer views. The site CSP
// does not allow temporary blob: URLs as image or fetch sources.
async function decodeTexture(bytes, type) {
  const image = await createImageBitmap(new Blob([bytes], { type }), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const texture = new T.Texture(image);
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

function embeddedImages(parser) {
  return {
    name: "EmbeddedImages",
    async loadTexture(index) {
      const { source, sampler } = parser.json.textures[index];
      const { bufferView, mimeType } = parser.json.images[source];
      const bytes = await parser.getDependency("bufferView", bufferView);
      const texture = await decodeTexture(bytes, mimeType);
      const settings = parser.json.samplers[sampler];
      if (settings.wrapS === 10497) texture.wrapS = T.RepeatWrapping;
      if (settings.wrapT === 10497) texture.wrapT = T.RepeatWrapping;
      return texture;
    },
  };
}

export async function loadModel(buffer) {
  const gltf = await new GLTFLoader().register(embeddedImages).parseAsync(buffer, "");
  // GLTFLoader intentionally skips normal maps for KHR_materials_unlit.
  // The toon shader uses the very same image referenced by the material.
  const normal = gltf.parser.json.materials.find((m) => m.name === "Marine")?.normalTexture;
  if (normal) {
    gltf.fabric = await gltf.parser.getDependency("texture", normal.index);
    gltf.fabric.anisotropy = 4;
  }
  gltf.scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    o.frustumCulled = false;
    if (o.material.map) o.material.map.anisotropy = 4;
  });
  return gltf;
}

function releaseTexture(texture) {
  texture?.image?.close?.();
  texture?.dispose();
}

export function releaseScene(scene, fabric) {
  const materials = new Set();
  const textures = new Set([fabric]);
  scene.traverse((o) => {
    o.geometry?.dispose();
    o.skeleton?.dispose();
    if (o.material) materials.add(o.material);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value?.isTexture) textures.add(value);
    }
    material.dispose();
  }
  textures.forEach(releaseTexture);
}

export class Stage {
  constructor(canvas) {
    this.renderer = new T.WebGLRenderer({
      canvas,
      alpha: true,
      premultipliedAlpha: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    const renderer = this.renderer;
    this.camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 12);
    this.back = backdrop(renderer);
    this.target = new T.WebGLRenderTarget(1, 1, {
      samples: Math.min(4, renderer.capabilities.maxSamples),
      depthBuffer: true,
      stencilBuffer: true,
      colorSpace: T.SRGBColorSpace,
      generateMipmaps: false,
    });
    this.arms = new Map();
    this.state = {
      ...angles,
      scale: views.full.scale,
      x: 0,
      y: 0,
      theme: 0,
      auto: false,
      inspect: false,
      temple: false,
      parasol: "",
      hand: "",
      tips: false,
      skirt: false,
    };
  }
  attach(gltf, generation) {
    this.release();
    this.generation = generation;
    this.scene = gltf.scene;
    this.player = generation === 3 ? new Player(gltf) : new ClassicPlayer(gltf, generation);
    this.projectShore = generation === 3 ? shoreProjection(this.scene) : classicShore(generation);
    this.bones = {};
    this.scene.traverse((b) => {
      if (b.isBone) this.bones[b.name] = b;
    });
    if (generation === 3) {
      this.fabric = gltf.fabric;
      this.correct = viewRig(this.scene, this.renderer, this.fabric);
      this.hair = this.scene.getObjectByName("Hair").material;
      this.celMap = this.hair.map;
    }
  }
  async setFinish(finish, png, signal) {
    if (finish === "studio" && !this.studioMap) {
      const response = await fetch(png, { signal });
      if (!response.ok) throw Error("Texture unavailable");
      const map = await decodeTexture(await response.arrayBuffer(), "image/png");
      if (signal.aborted) {
        releaseTexture(map);
        return;
      }
      map.colorSpace = T.SRGBColorSpace;
      map.anisotropy = this.celMap.anisotropy;
      this.studioMap = map;
    }
    const studio = finish === "studio";
    this.hair.map = studio ? this.studioMap : this.celMap;
    this.correct.lighting.strength.value = studio ? 1 : 0;
  }
  resize(w, h, oversample = 1.6) {
    this.width = Math.round(w);
    this.height = Math.round(h);
    this.quality = oversample;
    const { width: W, height: H } = this;
    this.renderer.setSize(W, H, false);
    const maxSize = Math.min(this.renderer.capabilities.maxTextureSize, 5760);
    const factor = Math.min(oversample, maxSize / Math.max(W, H));
    this.target.setSize(Math.round(W * factor), Math.round(H * factor));
    const u = this.back.uniforms;
    u.quality.value = factor > 1.123 ? 1 : 0;
    u.pixel.value.set(1 / W, 1 / H);
    u.texel.value.set(1 / this.target.width, 1 / this.target.height);
    u.aspect.value.set(W / H, 1);
    u.figure.value = this.target.texture;
  }
  frameInspection() {
    // Align once when an angle is chosen. Keeping the live bone as the
    // camera parent would rotate the entire floor when the model bows.
    const head = this.bones.Head;
    const frame = (this.studyFrame ??= new T.Object3D());
    head.updateWorldMatrix(true, false);
    head.matrixWorld.decompose(frame.position, frame.quaternion, frame.scale);
    frame.updateMatrixWorld(true);
    return frame;
  }
  viewPose() {
    const s = this.state,
      aspect = this.width / this.height,
      camera = this.camera;
    // Zooming out of a leg study should uncover the torso and stop
    // tracking the shoes by the time the full figure is visible.
    const legs = s.skirt && s.scale < views.full.scale;
    const view = legs ? views.full.scale : s.scale;
    const legMix = legs ? 1 - smooth(s.scale, 0.49, views.full.scale) : 0;
    const focus = legs ? legMix : 1 - smooth(view, views.head.scale, views.full.scale);
    const align = s.inspect ? 1 - smooth(view, 0.605, studyLimit) : 0;
    // Leave room for the forward sweep of the ribbon in a side-on bow,
    // with a single projection across all clip changes, including Portrait.
    const bodySpan = T.MathUtils.lerp(
      0.538 * Math.min(1, view / 0.653) + 0.148 * smooth(view, 0.653, 0.92),
      1.163,
      smooth(view, 0.776, views.full.scale),
    );
    const span = s.parasol
      ? view * parasolViews[s.parasol].ratio
      : s.hand
        ? view * 0.64
        : T.MathUtils.lerp(bodySpan, view * 0.868, align);
    const chibi = this.generation === 1;
    const height = chibi ? view * (1 + 0.56 * focus) : view;
    const width = chibi ? Math.max(span, 0.789 * Math.min(1, view / views.head.scale)) : span;
    const normalFit = Math.max(height, width / aspect);
    const margin = T.MathUtils.lerp(0.043, 0.067, align);
    const room = 0.5 - ((0.5 - margin) * height) / normalFit;
    const clearance = clamp(((this.uiInset || 0) - room) / (1 - room), 0, 0.251);
    const inset =
      s.temple || s.hand || s.parasol
        ? 0
        : clearance *
          T.MathUtils.lerp(smooth(view, 0.494, 0.629), smooth(view, 0.417, 0.536), align);
    let fit = normalFit / (1 - inset);
    // All normal framing is relative to the floor. These are camera
    // compositions, independent of the clip, the playhead and the skull.
    const aim = vec(0.01, 1.334 - 0.052 * smooth(view, 0.696, 1.042), 0.075);
    const target = vec(0, 0.812, 0).lerp(aim, legs ? 0 : focus);
    if (view < 0.601) target.lerp(vec(0.008, 1.286, 0.068), 1 - smooth(view, 0.344, 0.601));
    if (chibi) {
      target.copy(vec(0, 0.789, 0)).lerp(vec(0, 1.125, 0.065), focus);
      if (view < 0.601) target.lerp(vec(0, 1.056, 0.205), 1 - smooth(view, 0.344, 0.601));
    } else if (this.generation === 2) {
      target.copy(vec(0, 0.789, 0)).lerp(vec(0, 1.332, 0.014), focus);
      if (view < 0.601) target.lerp(vec(0, 1.27, 0.07), 1 - smooth(view, 0.344, 0.601));
    }
    // Dragging can accumulate turns. Use the same orientation at -180°,
    // +180° and after any number of turns, including the sky shader.
    const yaw = (s.yaw - 360 * Math.floor((s.yaw + 180) / 360)) * D,
      pitch = s.pitch * D;
    const orbit = new T.Quaternion().setFromEuler(new T.Euler(-pitch, yaw, 0, "YXZ"));
    if (s.parasol) parasolCamera(this.bones, s.parasol, target);
    else if (legs) {
      const close = vec();
      const scale = Math.min(0.49, s.scale);
      let detail = scale * Math.max(1, 1.159 / aspect);
      if (s.skirt === "knees") {
        this.bones.ShinR.getWorldPosition(close);
        close.lerp(this.bones.ShinL.getWorldPosition(vec()), 0.5);
      } else if (s.skirt === "shoes") {
        const a = this.bones.FootR.localToWorld(vec(0, 0, 0.041));
        const b = this.bones.FootL.localToWorld(vec(0, 0, 0.041));
        const step = Math.abs(a.y - b.y);
        close.copy(a).lerp(b, 0.5);
        close.y -= 0.012;
        detail = scale * Math.max(1 + 3.37 * step, (1.275 + 1.86 * step) / aspect);
      } else {
        this.bones.Hips.getWorldPosition(close);
        close.y += 0.012;
      }
      // A fixed near endpoint keeps the zoom monotonic on narrow screens.
      const pull = clamp((s.scale - 0.49) / (views.full.scale - 0.49), 0, 1);
      fit = T.MathUtils.lerp(detail, fit, pull);
      target.lerp(close, legMix);
    } else if (s.hand) handCamera(this.bones, s.hand, s.tips, orbit, target);
    else if (align > 0) {
      const frame = this.studyFrame || this.frameInspection();
      orbit.premultiply(new T.Quaternion().slerp(frame.quaternion, align));
      const close = vec(0.0116, 0.133, 0.013);
      if (view < 0.419) close.lerp(vec(0, 0.0514, 0.083), 1 - smooth(view, 0.24, 0.419));
      if (s.temple) close.set(-0.11, 0.026, -0.031);
      target.lerp(close.applyMatrix4(frame.matrixWorld), align);
    }
    const shift = vec(s.x, s.y + 0.5 * fit * inset * (1 - legMix), 0).applyQuaternion(orbit);
    target.add(shift);
    const half = fit * 0.5;
    camera.left = -half * aspect;
    camera.right = half * aspect;
    camera.top = half;
    camera.bottom = -half;
    camera.position.set(0, 0, 4).applyQuaternion(orbit).add(target);
    camera.quaternion.copy(orbit);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    this.viewHeight = fit;
    this.pivot = target;
    const u = this.back.uniforms;
    u.units.value = 1 / fit;
    u.seconds.value = this.player.total % 1000;
    u.yaw.value = yaw;
    u.horizon.value = clamp(0.301 + pitch * 0.53 - 0.384 * focus - 0.4 * s.y, 0.001, 0.84);
    u.stage.value = s.theme;
    if (s.hand || s.parasol) {
      u.light.value = 0;
      u.energyL.value = u.energyR.value = 0;
      u.floorOrigin.value.set(0, -20);
      u.horizon.value = 0.001;
      return;
    }
    this.projectShore(camera, u);
    if (s.skirt === "shoes") {
      u.horizon.value = clamp(
        Math.max(0.566 + pitch * 0.66, u.floorOrigin.value.y + 0.196),
        0.001,
        0.945,
      );
    } else if (s.skirt === "knees") {
      u.horizon.value = clamp(0.267 + pitch * 0.55 - 0.59 * s.y, 0.001, 0.876);
    }
  }
  render(dt = 0) {
    this.player.update(dt);
    if (this.state.auto && this.player.playing) this.state.yaw += dt * 15 * this.player.speed;
    this.viewPose();
    this.correct?.(this.camera);
    const r = this.renderer;
    r.setRenderTarget(this.target);
    r.setClearColor(0, 0);
    const id = this.state.parasol && this.state.parasol !== "hold" ? "parasol" : this.state.hand;
    if (id && !this.arms.has(id)) this.arms.set(id, isolateArm(this.scene, id));
    r.render(id ? this.arms.get(id) : this.scene, this.camera);
    r.setRenderTarget(null);
    r.render(this.back.pass.scene, this.back.pass.camera);
  }
  async snapshot(longEdge = 2560, transparent = false) {
    const w = this.width,
      h = this.height,
      q = this.quality,
      theme = this.state.theme;
    const scalar = longEdge / Math.max(w, h);
    try {
      if (transparent) this.state.theme = 3;
      const factor = Math.min(2, Math.sqrt(12500000 / (w * h * scalar * scalar)));
      this.resize(w * scalar, h * scalar, factor);
      this.render();
      // toBlob captures the image synchronously. Restore the live canvas
      // before the async encoder returns, even if the user switches models.
      return new Promise((resolve, reject) =>
        this.renderer.domElement.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("PNG encode failed"))),
          "image/png",
        ),
      );
    } finally {
      this.state.theme = theme;
      this.resize(w, h, q);
      this.render();
    }
  }
  release() {
    if (!this.scene) return;
    this.correct?.dispose();
    if (this.hair) this.hair.map = this.celMap;
    releaseTexture(this.studioMap);
    this.player?.dispose();
    for (const arm of this.arms.values()) for (const mesh of arm.children) mesh.geometry.dispose();
    this.arms.clear();
    releaseScene(this.scene, this.fabric);
    this.player = this.scene = this.projectShore = this.bones = this.studyFrame = null;
    this.fabric = this.correct = this.hair = this.celMap = this.studioMap = null;
    this.renderer.renderLists.dispose();
  }
  dispose() {
    this.release();
    this.target.dispose();
    this.back.sky.dispose();
    this.back.pass.mat.dispose();
    this.back.pass.scene.children[0].geometry.dispose();
    this.renderer.dispose();
  }
}
