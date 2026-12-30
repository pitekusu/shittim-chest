import { viewRig } from "./view-rig.js";
import { shoreProjection } from "./ground.js";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { backdrop } from "./sky.js";
import { tread } from "../tread.js";
import { Player } from "./player.js";
import { ClassicPlayer, classicShore } from "./classic.js";
import {
  handCamera,
  isolateArm,
  parasolCamera,
  parasolViews,
  planaParasolViews,
} from "./hand-inspection.js";

const D = T.MathUtils.DEG2RAD;
const clamp = T.MathUtils.clamp;
const smooth = T.MathUtils.smoothstep;
const vec = (...args) => new T.Vector3(...args);
// A zoomed-out face study joins the normal world-space view before
// reaching the waist preset. Zooming back in no longer mounts the camera
// on the animated head.
export const studyLimit = 0.891;
const aronaAngles = { yaw: -16, pitch: 2.11 };
const planaAngles = { yaw: 1.45, pitch: 1.53 };
const aronaScales = {
  full: 1.819,
  waist: 0.946,
  head: 0.653,
  inspect: 0.546,
  temple: 0.178,
  rear: 0.521,
  hands: 0.183,
  skirt: 0.482,
  knees: 0.367,
  shoes: 0.384,
};
const planaScales = {
  full: 1.833,
  waist: 1.075,
  head: 0.759,
  inspect: 0.637,
  temple: 0.244,
  eyes: 0.157,
  band: 0.401,
  rear: 1.571,
  hands: 0.183,
  skirt: 0.577,
  knees: 0.318,
  shoes: 0.216,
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

export async function loadModel(buffer, model) {
  const gltf = await new GLTFLoader().register(embeddedImages).parseAsync(buffer, "");
  // GLTFLoader intentionally skips normal maps for KHR_materials_unlit.
  // The toon shader uses the very same image referenced by the material.
  const normal = gltf.parser.json.materials.find((m) => m.name === "Marine")?.normalTexture;
  if (normal) {
    gltf.fabric =
      gltf.scene.getObjectByName("Marine")?.material.normalMap ??
      (await gltf.parser.getDependency("texture", normal.index));
    gltf.fabric.anisotropy = 4;
  }
  gltf.scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    o.frustumCulled = false;
    if (o.material.map) o.material.map.anisotropy = 4;
  });
  if (model === "abe") {
    try {
      gltf.portraitRig = await import("./portrait.js");
      gltf.ties = await gltf.portraitRig.tieMaterials(gltf);
    } catch (error) {
      releaseScene(gltf.scene, gltf.fabric);
      throw error;
    }
  }
  return gltf;
}

function releaseTexture(texture) {
  texture?.image?.close?.();
  texture?.dispose();
}

export function releaseScene(scene, fabric, ties) {
  const materials = new Set(ties);
  const textures = new Set([fabric]);
  scene.traverse((o) => {
    o.geometry?.dispose();
    o.skeleton?.dispose();
    if (Array.isArray(o.material)) o.material.forEach((m) => materials.add(m));
    else if (o.material) materials.add(o.material);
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
    this.angles = aronaAngles;
    this.scales = aronaScales;
    this.state = {
      ...this.angles,
      scale: this.scales.full,
      x: 0,
      y: 0,
      theme: 0,
      auto: false,
      inspect: "",
      parasol: "",
      hand: "",
      tips: false,
      skirt: false,
    };
  }
  attach(gltf, model) {
    this.release();
    this.model = model;
    const plana = model === "plana";
    this.plana = plana;
    this.back.setDusk(plana);
    this.parasolViews = plana ? planaParasolViews : parasolViews;
    // Reframe an untouched preset for the new silhouette. Keep a manual
    // orbit or zoom in place when comparing the two characters.
    const { portraitRig } = gltf;
    const home = portraitRig?.portraitAngles ?? (plana ? planaAngles : aronaAngles);
    const scales = portraitRig?.portraitScales ?? (plana ? planaScales : aronaScales);
    const state = this.state;
    if (Math.abs(state.yaw - this.angles.yaw) < 1e-6 && state.pitch === this.angles.pitch)
      Object.assign(state, home);
    const preset = ["full", "waist", "head"].find((name) => state.scale === this.scales[name]);
    if (preset) state.scale = scales[preset];
    this.scales = scales;
    this.angles = home;
    this.scene = gltf.scene;
    this.bones = {};
    this.scene.traverse((b) => {
      if (b.isBone) this.bones[b.name] = b;
    });
    if (portraitRig) {
      // An environment map belongs on a Scene, not the GLTFLoader root group.
      this.scene = new T.Scene();
      this.scene.add(gltf.scene);
      this.ties = gltf.ties;
      this.portrait = portraitRig.portrait(this.renderer, this.scene, gltf);
      this.player = new ClassicPlayer(gltf, model);
      this.projectShore = this.portrait.project;
    } else if (model === 3 || plana) {
      const shoes = tread(plana);
      this.player = new Player(gltf, shoes, plana);
      this.projectShore = shoreProjection(this.scene, shoes, plana);
      this.fabric = gltf.fabric;
      this.correct = viewRig(this.scene, this.renderer, this.fabric, plana);
      this.hair = this.scene.getObjectByName("Hair").material;
      this.celMap = this.hair.map;
    } else {
      this.player = new ClassicPlayer(gltf, model);
      this.projectShore = classicShore(model);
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
    const { plana, scales } = this;
    const s = this.state,
      aspect = this.width / this.height;
    // Dragging can accumulate turns. Use the same orientation at -180°,
    // +180° and after any number of turns, including the sky shader.
    const yaw = (s.yaw - 360 * Math.floor((s.yaw + 180) / 360)) * D,
      pitch = s.pitch * D;
    const orbit = new T.Quaternion().setFromEuler(new T.Euler(-pitch, yaw, 0, "YXZ"));
    if (this.portrait) {
      const { target, fit, focus, centreOffset } = this.portrait.frame(this);
      this.composeView(target, fit, focus, centreOffset, orbit, yaw, pitch);
      return;
    }
    // Zooming out of a leg study should uncover the torso and stop
    // tracking the shoes by the time the full figure is visible.
    const nearLeg = plana ? 0.582 : 0.49;
    const legs = s.skirt && s.scale < scales.full;
    const view = legs ? scales.full : s.scale;
    const legMix = legs ? 1 - smooth(s.scale, nearLeg, scales.full) : 0;
    const focus = legs ? legMix : 1 - smooth(view, scales.head, scales.full);
    const fall = plana && s.inspect === "rear";
    const align = s.inspect && !fall ? 1 - smooth(view, 0.605, studyLimit) : 0;
    // Leave room for the forward sweep of the ribbon in a side-on bow,
    // with a single projection across all clip changes, including Portrait.
    const bodySpan = T.MathUtils.lerp(
      plana
        ? 0.627 * Math.min(1, view / scales.head)
        : 0.538 * Math.min(1, view / scales.head) + 0.148 * smooth(view, scales.head, 0.92),
      plana ? 1.016 : 1.163,
      smooth(view, 0.776, scales.full),
    );
    const span = s.parasol
      ? view * this.parasolViews[s.parasol].ratio
      : s.hand
        ? view * 0.64
        : fall
          ? view * 0.598
          : s.inspect === "band"
            ? view * 1.018
            : T.MathUtils.lerp(bodySpan, view * 0.868, align);
    const chibi = this.model === 1;
    const height = chibi ? view * (1 + 0.56 * focus) : view;
    const width = chibi ? Math.max(span, 0.789 * Math.min(1, view / scales.head)) : span;
    const normalFit = Math.max(height, width / aspect);
    const margin = T.MathUtils.lerp(0.043, 0.067, align);
    const room = 0.5 - ((0.5 - margin) * height) / normalFit;
    const clearance = clamp(((this.uiInset || 0) - room) / (1 - room), 0, 0.251);
    const inset =
      s.inspect === "temple" || s.inspect === "eyes" || s.hand || s.parasol
        ? 0
        : clearance *
          T.MathUtils.lerp(smooth(view, 0.494, 0.629), smooth(view, 0.417, 0.536), align);
    let fit = normalFit / (1 - inset);
    // All normal framing is relative to the floor. These are camera
    // compositions, independent of the clip, the playhead and the skull.
    const aim = plana
      ? vec(-0.032, 1.358 - 0.122 * smooth(view, 0.708, 1.097), 0.057)
      : vec(0.01, 1.334 - 0.052 * smooth(view, 0.696, 1.042), 0.075);
    const target = (plana ? vec(-0.006, 0.827, 0) : vec(0, 0.812, 0)).lerp(aim, legs ? 0 : focus);
    if (view < 0.601) target.lerp(vec(0.008, 1.286, 0.068), 1 - smooth(view, 0.344, 0.601));
    if (chibi) {
      target.copy(vec(0, 0.789, 0)).lerp(vec(0, 1.125, 0.065), focus);
      if (view < 0.601) target.lerp(vec(0, 1.056, 0.205), 1 - smooth(view, 0.344, 0.601));
    } else if (this.model === 2) {
      target.copy(vec(0, 0.789, 0)).lerp(vec(0, 1.332, 0.014), focus);
      if (view < 0.601) target.lerp(vec(0, 1.27, 0.07), 1 - smooth(view, 0.344, 0.601));
    }
    // The long hair extends to the feet. Hold the centre relative to the
    // ground so it stays in view as the head moves during a bow.
    let centreOffset = 0.5 * fit * inset * (1 - legMix);
    if (fall || (plana && ["eyes", "temple", "band"].includes(s.inspect))) {
      const top = this.uiInset || 0;
      fit = Math.max(normalFit, view / Math.max(0.44, 1 - top));
      centreOffset = 0.5 * fit * top;
    }
    if (fall) target.set(-0.024, 0.918, -0.146);
    if (s.parasol) parasolCamera(this.bones, s.parasol, target, this.parasolViews);
    else if (legs) {
      const close = vec();
      const scale = Math.min(nearLeg, s.scale);
      let detail = scale * Math.max(1, 1.159 / aspect);
      if (s.skirt === "knees") {
        this.bones.ShinR.getWorldPosition(close);
        close.lerp(this.bones.ShinL.getWorldPosition(vec()), 0.5);
      } else if (s.skirt === "shoes") {
        const a = this.bones.FootR.localToWorld(vec(0, 0, plana ? 0.052 : 0.041));
        const b = this.bones.FootL.localToWorld(vec(0, 0, plana ? 0.052 : 0.041));
        const step = Math.abs(a.y - b.y);
        close.copy(a).lerp(b, 0.5);
        close.y -= plana ? 0.032 : 0.012;
        detail =
          scale *
          Math.max(
            1 + 3.37 * step,
            plana ? 0.801 + 0.73 * Math.abs(Math.sin(pitch)) : 1,
            ((plana ? 1.473 : 1.275) + 1.86 * step) / aspect,
          );
      } else {
        this.bones.Hips.getWorldPosition(close);
        close.y += plana ? -0.089 : 0.012;
      }
      // A fixed near endpoint keeps the zoom monotonic on narrow screens.
      const pull = clamp((s.scale - nearLeg) / (scales.full - nearLeg), 0, 1);
      fit = T.MathUtils.lerp(detail, fit, pull);
      target.lerp(close, legMix);
    } else if (s.hand) handCamera(this.bones, s.hand, s.tips, orbit, target);
    else if (align > 0) {
      const frame = this.studyFrame || this.frameInspection();
      orbit.premultiply(new T.Quaternion().slerp(frame.quaternion, align));
      const close = plana ? vec(-0.029, 0.134, 0.013) : vec(0.0116, 0.133, 0.013);
      if (view < 0.419) close.lerp(vec(0, 0.0514, 0.083), 1 - smooth(view, 0.24, 0.419));
      if (s.inspect === "temple")
        close.set(...(plana ? [-0.095, -0.012, 0.063] : [-0.11, 0.026, -0.031]));
      if (s.inspect === "eyes") close.set(0.0438, 0.0609, 0.076);
      if (s.inspect === "band") close.set(-0.055, 0.228, 0.048);
      target.lerp(close.applyMatrix4(frame.matrixWorld), align);
    }
    this.composeView(target, fit, focus, centreOffset, orbit, yaw, pitch);
  }
  composeView(target, fit, focus, centreOffset, orbit, yaw, pitch) {
    const s = this.state,
      camera = this.camera,
      aspect = this.width / this.height;
    const shift = vec(s.x, s.y + centreOffset, 0).applyQuaternion(orbit);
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
    if (s.skirt === "shoes" || s.inspect === "oxfords") {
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
    this.portrait?.update(this.player);
    if (this.state.auto && this.player.playing) this.state.yaw += dt * 15 * this.player.speed;
    this.viewPose();
    this.correct?.(this.camera);
    const r = this.renderer;
    r.setRenderTarget(this.target);
    r.setClearColor(0, 0);
    const id = this.state.parasol && this.state.parasol !== "hold" ? "parasol" : this.state.hand;
    if (id && !this.arms.has(id)) this.arms.set(id, isolateArm(this.scene, id));
    r.render(id ? this.arms.get(id) : this.scene, this.camera);
    this.portrait?.afterDraw();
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
    this.portrait?.dispose();
    releaseScene(this.scene, this.fabric, this.ties);
    this.portrait = this.ties = null;
    this.player = this.scene = this.projectShore = this.bones = this.studyFrame = null;
    this.fabric = this.correct = this.hair = this.celMap = this.studioMap = null;
    this.renderer.renderLists.dispose();
  }
  dispose() {
    this.release();
    this.target.dispose();
    this.back.dispose();
    this.renderer.dispose();
  }
}
