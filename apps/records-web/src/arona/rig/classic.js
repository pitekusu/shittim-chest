import { AnimationMixer, DirectionalLight, HemisphereLight, MathUtils, Vector3 } from "three";

// The two earlier files animate named nodes directly. Their local origins,
// head sizes and clip tracks differ from the third generation's skeleton.
export class ClassicPlayer {
  constructor({ scene, animations }, generation) {
    this.scene = scene;
    if (generation === 1) {
      scene.scale.setScalar(0.62);
      scene.position.y = -0.01;
    } else if (generation === 2) {
      const key = new DirectionalLight(0xfff8f5, 1.6);
      key.position.set(-2, 4, 3);
      scene.add(new HemisphereLight(0xfffcff, 0xdbe6ff, 2.15), key);
    }
    this.clips = animations;
    this.mixer = new AnimationMixer(scene);
    this.actions = animations.map((clip) => this.mixer.clipAction(clip));
    this.playing = true;
    this.speed = 1;
    this.total = 0;
    this.go(0, true);
  }

  get duration() {
    return this.clips[this.index].duration;
  }
  get time() {
    return this.active.time;
  }

  go(index, instant = false, time = 0) {
    const next = this.actions[index];
    if (!instant && this.active && this.active !== next) {
      this.active.fadeOut(0.24);
      next.reset().fadeIn(0.24);
    } else {
      this.mixer.stopAllAction();
      next.reset();
    }
    this.index = index;
    this.active = next.play();
    this.active.time = time;
    this.update(0);
  }

  seek(t) {
    this.go(this.index, true, MathUtils.clamp(t, 0, this.duration));
  }

  update(dt) {
    const delta = this.playing ? dt * this.speed : 0;
    this.total += delta;
    this.mixer.update(delta);
    this.scene.updateMatrixWorld(true);
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.scene);
  }
}

// Project contact points into the same water shader as the animated shoes.
export function classicShore(generation) {
  const offset = generation === 1 ? 0.086 : 0.067;
  const project = (out, x, camera) => {
    const point = new Vector3(x, 0.001, 0).project(camera);
    out.set(0.5 + 0.5 * point.x, 0.5 + 0.5 * point.y);
  };
  return (camera, u) => {
    u.light.value = 0;
    u.energyL.value = u.energyR.value = 1;
    project(u.footL.value, -offset, camera);
    project(u.footR.value, offset, camera);
    project(u.floorOrigin.value, 0, camera);
  };
}
