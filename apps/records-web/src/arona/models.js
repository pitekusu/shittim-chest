import original from "../assets/arona/original.bin?url";
import second from "../assets/arona/second.bin?url";
import standard from "../assets/arona/third.bin?url";
import detailed from "../assets/arona/third-hd.bin?url";
import studio from "../assets/arona/Arona-Lite-Studio.png?url";
import studioHD from "../assets/arona/Arona-Studio.png?url";
import { loadModel, releaseScene } from "./rig/stage.js";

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
    const label = labels?.find((item) => item.id === id);
    const [name, focus] = names[id] ?? [id, 0];
    return label ?? { id, name, focus };
  });
}

export function studioTexture(hd) {
  return hd ? studioHD : studio;
}

export async function readModel(generation, hd, signal, progress) {
  const url = generation === 1 ? original : generation === 2 ? second : hd ? detailed : standard;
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
  const bytes = await new Response(stream).arrayBuffer();
  signal.throwIfAborted();
  const gltf = await loadModel(bytes);
  // Three.js may already be decoding images when another generation is
  // chosen. Never attach that late result or retain its image bitmaps.
  if (signal.aborted) {
    releaseScene(gltf.scene, gltf.fabric);
    signal.throwIfAborted();
  }
  return gltf;
}
