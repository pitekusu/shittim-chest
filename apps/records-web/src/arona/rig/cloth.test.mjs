// @vitest-environment node
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Raycaster, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { expect, test } from "vitest";
import { animate, drapedPose } from "../opening/pose.js";
import { tread } from "../tread.js";
import { Player } from "./player.js";

function asset(name) {
  return gunzipSync(readFileSync(new URL(`../../assets/${name}.bin`, import.meta.url)));
}

// Load the shipping geometry and skin, without decoding the texture atlas.
async function character(name) {
  const loader = new GLTFLoader().register(() => ({
    name: "GeometryOnly",
    loadTexture: async () => new Texture(),
  }));
  const glb = asset(name);
  return loader.parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), "");
}

// Probe from the front of the pelvis through an actual posed thigh.
// A missing leg, a flattened skirt, or the leg appearing first must fail.
function clearance(root, side, { leg = "Hosiery", depth = 0.62, outward = 0 } = {}) {
  const bone = (name) => root.getObjectByName(name);
  const centre = bone("Thigh" + side)
    .getWorldPosition(new Vector3())
    .lerp(bone("Shin" + side).getWorldPosition(new Vector3()), depth);
  const front = new Vector3(side === "R" ? -outward : outward, 0, 1).transformDirection(
    bone("Hips").matrixWorld,
  );
  const ray = new Raycaster(centre.addScaledVector(front, 0.5), front.negate());
  const distance = (name) => {
    const hit = ray.intersectObject(bone(name), false)[0];
    expect(hit, `missed ${name} at thigh ${side}`).toBeDefined();
    return hit.distance;
  };
  const gap = distance(leg) - distance("SkirtCloth");
  expect(gap).toBeGreaterThan(0.001);
  expect(gap).toBeLessThan(0.15);
  return gap;
}

test(
  "both of Plana's stepping legs stay behind the pleats after a seek or a change of take",
  { timeout: 15000 },
  async () => {
    const { scene } = await character("plana/plana");
    const clips = JSON.parse(asset("arona/opening-motion")).plana;
    const pose = await drapedPose(scene, clips, new AbortController().signal);
    const check = (frame, original = false) => {
      pose(frame / 60, original);
      return ["L", "R"].map((side) => clearance(scene, side));
    };
    const first = check(283.5);
    check(302);
    check(333);
    check(524);
    expect(check(283.5, true)).toEqual(first);
  },
);

test("Arona's shorter hem clears the leading and trailing steps in the opening", async () => {
  const { scene } = await character("arona/third");
  const pose = animate(scene, JSON.parse(asset("arona/opening-motion")).arona);
  // The front pleat beside the emblem and the outer fold on the other leg.
  const leading = [270, 303].map((frame) => {
    pose(frame / 60, false);
    return clearance(scene, "R", { leg: "Porcelain", depth: 0.38, outward: 0.38 });
  });
  pose(314 / 60, true);
  const trailing = clearance(scene, "L", { leg: "Porcelain", depth: 0.3, outward: 0.84 });
  expect(Math.max(...leading, trailing)).toBeLessThan(0.03);
});

test("Plana's live cloth follows a blend, holds still on pause and resets on seek", async () => {
  const model = await character("plana/plana");
  const { scene } = model;
  const player = new Player(model, tread(true), true);
  const bow = model.animations.findIndex((clip) => clip.name === "Bow");
  player.go(bow);
  for (let i = 0; i < 12; i++) player.update(1 / 30);
  clearance(scene, "L");
  player.seek(2.4);
  const still = clearance(scene, "R");
  player.playing = false;
  player.update(1 / 30);
  expect(clearance(scene, "R")).toBe(still);
  player.seek(0.1);
  player.seek(2.4);
  expect(clearance(scene, "R")).toBe(still);
  player.dispose();
});

test("Plana's hem trails a lateral impulse while the waistband stays attached", async () => {
  const model = await character("plana/plana");
  const player = new Player(model, tread(true), true);
  const skirt = model.scene.getObjectByName("SkirtCloth");
  const { position } = skirt.geometry.attributes;
  let waist = 0,
    hem = 0;
  for (let i = 1; i < position.count; i++) {
    if (position.getY(i) > position.getY(waist)) waist = i;
    if (position.getY(i) < position.getY(hem)) hem = i;
  }
  const x = (i) => skirt.getVertexPosition(i, new Vector3()).x;
  model.scene.position.x += 0.03;
  player.update(1 / 120);
  const top = x(waist);
  const bottom = x(hem);
  // Compare the same pose with and without the preceding impulse.
  player.seek(player.time);
  expect(x(waist)).toBeCloseTo(top, 4);
  expect(x(hem) - bottom).toBeGreaterThan(0.01);
  player.dispose();
});
