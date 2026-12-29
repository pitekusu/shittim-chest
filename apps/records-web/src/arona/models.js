import abe from "../assets/abe/abe.bin?url";
import original from "../assets/arona/original.bin?url";
import second from "../assets/arona/second.bin?url";
import standard from "../assets/arona/third.bin?url";
import detailed from "../assets/arona/third-hd.bin?url";
import studio from "../assets/arona/Arona-Lite-Studio.png?url";
import studioHD from "../assets/arona/Arona-Studio.png?url";
import plana from "../assets/plana/plana.bin?url";
import planaHD from "../assets/plana/plana-hd.bin?url";
import planaStudio from "../assets/plana/Plana-Lite-Studio.png?url";
import planaStudioHD from "../assets/plana/Plana-Studio.png?url";
import { loadModel, releaseScene } from "./rig/stage.js";

// Representative seconds for paused playback and reduced motion.
const portraitFocus = {
  Portrait: 1.1,
  Smile: 2.55,
  Nod: 1.36,
  Bow: 2.49,
  Greeting: 2.35,
  LookAround: 2.4,
  Present: 3,
  Stride: 0.6,
  Walk: 0.18,
};

const names = {
  Idle: ["待機", 0.4],
  Wave: ["手を振る", 1.1],
  Nod: ["うなずく", 1.1],
  LookAround: ["見回す", 1.8],
  WeightShift: ["重心移動", 2.8],
  ExpressionGentle: ["微笑み", 0.87],
};

export function motionsOf(gltf) {
  const labels = gltf.scene.userData.motionLabels;
  return gltf.animations.map(({ name: id }) => {
    if (!Array.isArray(labels) && labels?.[id])
      return { id, name: labels[id], focus: portraitFocus[id] ?? 0 };
    const label = labels?.find((item) => item.id === id);
    const [name, focus] = names[id] ?? [id, 0];
    return label ?? { id, name, focus };
  });
}

// Only the selected model is fetched. The studio atlas is optional.
const sources = {
  1: { standard: original },
  abe: { standard: abe },
  2: { standard: second },
  3: { standard, detailed, studio, studioHD },
  plana: { standard: plana, detailed: planaHD, studio: planaStudio, studioHD: planaStudioHD },
};

export function studioTexture(model, hd) {
  return hd ? sources[model].studioHD : sources[model].studio;
}

export async function readPacked(url, signal, progress) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) throw Error("Model unavailable");
  const size = Number(response.headers.get("content-length"));
  let received = 0;
  const track = new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (size && !signal.aborted) progress(Math.min(1, received / size));
      controller.enqueue(chunk);
    },
  });
  const stream = response.body.pipeThrough(track).pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream);
}

export async function readModel(model, hd, signal, progress) {
  const url = hd ? sources[model].detailed : sources[model].standard;
  const bytes = await (await readPacked(url, signal, progress)).arrayBuffer();
  signal.throwIfAborted();
  const gltf = await loadModel(bytes, model);
  // Three.js may already be decoding images when another model is
  // chosen. Never attach that late result or retain its image bitmaps.
  if (signal.aborted) {
    releaseScene(gltf.scene, gltf.fabric, gltf.ties);
    signal.throwIfAborted();
  }
  return gltf;
}
