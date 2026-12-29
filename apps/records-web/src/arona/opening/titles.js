import { D, V, tau, clamp, lerp, cos, sin, ramp, bell, hold, easeOut, spotlight } from "./time.js";
const WATER = "#0faadd",
  IRIS = "#b66cdc",
  SUN = "#f8a12e",
  PINK = "#fb799f",
  WHITE = "#fff";
const tints = [WATER, IRIS, SUN, PINK, "#32dace", "#ffcc4e"];
const splash = ["#00aff1", "#a474e7", "#ffae26", "#ff8abb", "#42e3d5", "#ffda51"];
const hand = (c, fn) => {
  c.save();
  fn();
  c.restore();
};
const random = (i) => {
  let a = sin(i * 71.77 + 133.58) * 14289.659;
  return a - Math.floor(a);
};
function grad(c, x, y, h, stops) {
  const f = c.createLinearGradient(x, y, x, y + h);
  stops.forEach((a, i) => f.addColorStop(i / (stops.length - 1), a));
  return f;
}
function fill(c, col) {
  c.fillStyle = col;
  c.fill();
}
function line(c, col, r) {
  c.lineWidth = r;
  c.strokeStyle = col;
  c.stroke();
}
function path(c, pts) {
  c.beginPath();
  c.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.closePath();
}
function oval(c, x, y, w, h = w, a = 0) {
  c.beginPath();
  c.ellipse(x, y, w, h, a, 0, tau);
}
function diamond(c, x, y, r, s = 1.44, a = 0) {
  hand(c, () => {
    c.translate(x, y);
    c.rotate(a);
    c.scale(r, r * s);
    c.beginPath();
    c.moveTo(0, -1);
    c.quadraticCurveTo(0.112, -0.104, 1, 0);
    c.quadraticCurveTo(0.112, 0.104, 0, 1);
    c.quadraticCurveTo(-0.112, 0.104, -1, 0);
    c.quadraticCurveTo(-0.112, -0.104, 0, -1);
    c.closePath();
  });
}
function plane(c, x, y, size, turn, plain = false) {
  hand(c, () => {
    c.translate(x, y);
    c.rotate(turn);
    c.scale(size, size);
    const faces = [
      ["#2cb1ed", [-89, -42, 97, -36, -26, 49, -38, 5]],
      ["#1877c9", [-38, 5, -26, 49, -9, 17, 97, -36]],
      ["#d5f7ff", [-26, 49, 1, 32, -8, 16]],
      ["#ffffff", [-89, -42, 97, -36, -38, 5]],
      ["#ffffff", [-19, 16, 97, -36, 29, 60]],
      ["#83dff9", [-19, 16, 29, 60, 6, 29]],
    ];
    path(c, [-89, -42, 97, -36, 29, 60, 1, 32, -26, 49, -38, 5]);
    line(c, plain ? "#fff" : "#64bef6", plain ? 5 : 3);
    for (const [m, p] of faces) {
      path(c, p);
      fill(c, plain && m === "#ffffff" ? "#5cd5f8" : m);
    }
  });
}
// Opening ident: a paper glider flies through three tinted orbits; the two
// triangles of the folded page separate to present the real 3D classroom.
function ident(c, t) {
  if (t >= 1.31) return;
  const split = ramp(t, 0.915, 1.31),
    open = split * 720,
    level = 540 + open * 0.11;
  hand(c, () => {
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(1920, 0);
    c.lineTo(1920, level - open - 196);
    c.lineTo(0, level - open + 32);
    c.closePath();
    c.moveTo(0, 1080);
    c.lineTo(0, level + open + 31);
    c.lineTo(1920, level + open - 197);
    c.lineTo(1920, 1080);
    c.closePath();
    c.clip();
    c.fillStyle = grad(c, 0, 0, 1080, ["#a0ecff", "#d1efff", "#f9e9ff"]);
    c.fillRect(0, 0, 1920, 1080);
    for (let j = -1; j < 9; j++)
      for (let i = -1; i < 16; i++) {
        const x = i * 151 + (j & 1 ? 75.5 : 0) + 23 * t,
          y = j * 130.769 + (j < 4 ? -1 : 1) * open * 0.53;
        path(c, [x, y, x + 151, y, x + 75.5, y + 130.78]);
        fill(c, "rgba(255,255,255," + random(i + j * 13) * 0.137 + ")");
        path(c, [x + 151, y, x + 226.5, y + 130.78, x + 75.5, y + 130.78]);
        fill(c, "rgba(121,172,245," + random(i + j * 27) * 0.039 + ")");
      }
    const a = 1 - ramp(t, 0.804, 1.1);
    c.globalAlpha = a;
    c.translate(960, 528);
    const size = (0.63 + 0.38 * easeOut(t / 0.53)) * (1 + 0.037 * sin(12 * t));
    c.scale(size, size);
    const glow = c.createRadialGradient(0, 0, 0, 0, 0, 420);
    glow.addColorStop(0, "#ffffffb8");
    glow.addColorStop(1, "#ffffff00");
    c.fillStyle = glow;
    c.fillRect(-480, -480, 960, 960);
    for (let i = 0; i < 3; i++) {
      const q = 0.14 + i * 0.156,
        lift = 1 - ramp(t, q, q + 0.27);
      const z = (-i + 1) * 0.55 - t * 0.25;
      const angle = lerp(-0.35, 0.18, i * 0.5) + 0.073 * sin(t * 4.2 + i * 2);
      const r = 164 + 27 * i + lift * 45;
      c.globalAlpha = a * (1 - lift * 0.83);
      c.beginPath();
      c.ellipse(0, 5, r, r * (0.49 + 0.22 * i), angle, z, z + tau * (1 - lift * 0.71));
      line(c, ["#42caed", "#fff", "#fff"][i], i === 0 ? 6 : i === 2 ? 2 : 11);
      oval(c, r * cos(z), r * (0.49 + 0.22 * i) * sin(z), i === 1 ? 15 : 10);
      fill(c, splash[i]);
    }
    c.globalAlpha = a;
    for (let i = 0; i < 18; i++) {
      const a = i * 4.31 + 1.01,
        r = 211 + random(i + 15) * 144 + 39 * t;
      const u = ramp(t, 0.14 + i * 0.02, 0.41 + i * 0.02);
      if (i % 3) {
        oval(c, cos(a) * r, sin(a) * r, 1 + u * 10);
        fill(c, i % 2 ? "#ffffffaf" : splash[i % 6]);
      } else {
        diamond(c, cos(a) * r, sin(a) * r, 1 + u * 22, 1.26, 0.21);
        fill(c, WHITE);
      }
    }
    const f = ramp(t, 0.066, 0.548),
      exit = ramp(t, 0.849, 1.154);
    const x = -1027 * (1 - f) + exit * 1138,
      y = -0.22 * x + 16 * sin(7 * t);
    c.beginPath();
    c.moveTo(-1418, 295);
    c.bezierCurveTo(-238, -31, -329, 264, x - 65, y + 36);
    c.setLineDash([23, 21]);
    line(c, "rgba(255,255,255,.88)", 7);
    c.setLineDash([]);
    plane(c, x, y, 1.58 + 0.19 * bell(t, 0.582, 0.07), -0.152 + 0.089 * sin(t * 7.631));
  });
  if (split > 0.001) {
    for (const s of [-1, 1]) {
      c.beginPath();
      c.moveTo(0, level + open * s + 32);
      c.lineTo(1920, level + open * s - 196);
      line(c, "#ffffffed", 16 * (1 - split));
    }
  }
}
function letter(c, title, x, y, size, color, outline = 0, edge = WHITE) {
  c.font = "800 " + size + 'px "LINE Seed JP", sans-serif';
  c.textAlign = "center";
  c.textBaseline = "middle";
  if (outline > 0) {
    c.strokeStyle = edge;
    c.lineWidth = outline;
    c.strokeText(title, x, y);
  }
  c.fillStyle = color;
  c.fillText(title, x, y);
}
function badge(c, t) {
  const a = hold(t, 0.99, 1.37, 8.56, 9.02);
  if (!a) return;
  hand(c, () => {
    c.globalAlpha *= a;
    c.translate(64 - 135 * (1 - a), 74);
    const w = 326,
      h = 147;
    c.translate(w * 0.5, h * 0.5);
    const sz = 0.931 + 0.038 * bell(t, 5.81, 0.16);
    c.scale(sz, sz);
    c.beginPath();
    c.roundRect(-w * 0.5, -h * 0.5, w, h, 29);
    c.shadowColor = "#113e704c";
    c.shadowBlur = 12;
    c.shadowOffsetY = 5;
    fill(c, "#fffffff9");
    c.shadowColor = "transparent";
    line(c, "#ffffff", 8);
    const g = c.createLinearGradient(-w / 2, 0, w / 2, 0);
    g.addColorStop(0, "#71dfea");
    g.addColorStop(0.5, "#d3d2fd");
    g.addColorStop(1, "#ffc476");
    line(c, g, 3.8);
    oval(c, 0, -h * 0.5, 42, 25);
    fill(c, "#fff");
    oval(c, -2, -h * 0.5 + 1, 32, 10, 0.11);
    line(c, "#59cbdc", 3.4);
    plane(c, -2, -h * 0.5 - 9, 0.341, -0.091 + 0.084 * cos(t * 4.7), true);
    const name = Array.from("アロプラ安倍ちゃんねる");
    const top = -23,
      fs = 48;
    for (const [i, ch] of name.slice(0, 6).entries()) {
      const color = i < 2 ? "#169dcc" : i < 4 ? "#9d70c9" : "#e9922b";
      letter(c, ch, (i - 2.5) * fs, top, fs, color, 1.1, color);
    }
    for (let i = 0; i < 6; i++) {
      oval(c, (i - 2.5) * 15, 8, 2.35);
      fill(c, tints[i]);
    }
    for (const [i, ch] of name.slice(6).entries())
      letter(c, ch, (i - 2) * 43, 40, 43, "#ed7da4", 1, "#ed7da4");
    for (let i = -1; i <= 1; i += 2) {
      diamond(c, i * (w * 0.5 - 21), 8, 7, 1.15, 0.06);
      fill(c, i < 0 ? "#68cfe4" : "#ffca6d");
    }
  });
}
function caption(c, t, script, start, end, color, accent) {
  const a = hold(t, start, start + 0.11, end - 0.13, end);
  if (!a) return;
  hand(c, () => {
    const scale = 1 + 0.047 * bell(t, start + 0.149, 0.071) - 0.073 * (1 - a);
    c.translate(960, 966 + (1 - a) * 26);
    c.scale(scale, scale);
    c.globalAlpha *= a;
    const glyph = [...script],
      size = 85,
      space = 83.1;
    const draw = (layer, y, h) => {
      for (const [i, letter] of glyph.entries()) {
        const x = (i - (glyph.length - 1) / 2) * space + (i === glyph.length - 1 ? -14 : 7);
        const bounce = (i > 3 ? 1 : 0.637) * bell(t, start + 0.092 + 0.026 * i, 0.063);
        const peep =
          bell(t, start + (script.includes("シン") ? 1.16 : 0.813) + 0.033 * (i - 4), 0.079) *
          (i > 3 ? 1 : 0);
        hand(c, () => {
          c.translate(x, y - bounce * 6.46 - peep * 11.41);
          c.scale(1 + peep * 0.048, 1 + peep * 0.18);
          c.font = "800 " + size + 'px "LINE Seed JP", sans-serif';
          c.textAlign = "center";
          c.textBaseline = "middle";
          if (h) {
            c.strokeStyle = layer;
            c.lineWidth = h;
            c.strokeText(letter, 0, 0);
          }
          c.fillStyle = layer;
          c.fillText(letter, 0, 0);
        });
      }
    };
    draw("#25446866", 9, 21);
    draw(accent, 4.5, 19);
    draw(color, 0, 17.34);
    draw("#ffffff", 0, 2.8);
    const d = (space * glyph.length) / 2 + 29;
    for (const s of [-1, 1]) {
      diamond(c, d * s, -4, 13.4 + 2.04 * sin(t * 12 + s), 1.348, s * 0.164);
      line(c, WHITE, 5.27);
      fill(c, color);
    }
  });
}

// Behind the hosts: uncork a circular flash just as the pair part.
export function entrance(c, t, opacity) {
  const u = ramp(t, 5.039, 5.557);
  const bright = bell(t, 5.185, 0.109);
  hand(c, () => {
    c.translate(960, 344);
    c.globalAlpha *= opacity;
    const sky = c.createRadialGradient(0, 0, 53, 0, 0, 536);
    sky.addColorStop(0, "rgba(255,250,219," + bright * 0.92 + ")");
    sky.addColorStop(0.5, "rgba(255,232,167," + bright * 0.73 + ")");
    sky.addColorStop(1, "rgba(255,243,201,0)");
    c.fillStyle = sky;
    c.fillRect(-554, -554, 1108, 1108);
    const n = 1 - ramp(u, 0.29, 0.964);
    if (n <= 0.001) return;
    c.globalAlpha *= n * ramp(t, 5.05, 5.124);
    const r = 86 + 274 * easeOut(u * 0.95);
    oval(c, 0, 0, r);
    line(c, "#ffffffe0", 11.9 * n);
    oval(c, 0, 0, r + 11);
    line(c, "#ffdc71cc", 6.1 * n);
    for (let j = 0; j < 15; j++) {
      const angle = (j / 15 + 0.094 * u) * tau,
        d = r + (j % 2 ? 47 : 24);
      const x = cos(angle) * d,
        y = sin(angle) * d;
      const size = n * (j % 3 ? 11.4 : 18.3);
      if (j % 4 === 1) {
        oval(c, x, y, size * 0.67);
        line(c, "#fff", size * 0.5);
      } else {
        diamond(c, x, y, size, 1.51, 0.32 * sin(angle + u));
        line(c, "#fff", 6 * n);
        fill(c, j % 3 ? "#ffd456" : "#ffab38");
      }
    }
  });
}
function signed(c, t, cast, cam) {
  const marks = [
    [2.608, 0, "IndexTipL", 1],
    [3.989, 1, "IndexTipR", -1],
    [6.907, 2, "index_03_r", -1],
    [9.526, 2, "index_03_l", 1],
    [9.453, 2, "index_03_r", -1],
  ];
  for (const [at, k, key, s] of marks) {
    const a = hold(t, at - 0.173, at - 0.021, at + 0.132, at + 0.401);
    if (!a) continue;
    const tip = cast[k].scene.getObjectByName(key).getWorldPosition(V()).project(cam);
    const r = k === 2 ? 1 + spotlight(t) * 0.68 : 0.83;
    const X = (1 + tip.x) * 960,
      Y = (1 - tip.y) * 540;
    if (X < 51 || X > 1869) continue;
    const x = X + r * 26 * s,
      y = Y - r * 62;
    for (let j = 0; j < 3; j++) {
      const e = bell(t, at + j * 0.09, 0.112),
        col = j === 1 ? "#fff" : j === 2 ? "#ffdc67" : "#fff2a4";
      const xx = x + s * (j === 1 ? r * 28 : j === 2 ? -43 : 0),
        yy = y + (j === 0 ? 0 : j === 1 ? r * 28 : -4);
      diamond(c, xx, yy, 1 + (j === 0 ? 19 : 11) * r * e, 1.32, s * 0.16);
      line(c, "#ffffff", 3.6 * e);
      fill(c, col);
    }
  }
}
function celebration(c, t) {
  const progress = clamp((t - 8.957) / 3.043);
  if (progress <= 0) return;
  for (let i = 0; i < 104; i++) {
    const rs = (j) => random(i * 11.351 + j);
    const side = i % 2 === 0 ? -1 : 1;
    const f = clamp((t - 8.938 - 0.42 * rs(11)) / 2.761);
    const speed = 0.72 + rs(2) * 0.619;
    const arc = speed * 2.78 * f;
    const x = 960 + side * (1063 - 872 * f * (0.33 + rs(5) * 1.17) + 17 * sin(i + 21 * f));
    const y = 810 + 211 * rs(9) - (1346 + 622 * rs(13)) * arc + 976 * arc * arc;
    const k = (0.86 + rs(17) * 0.49) * (1 - 0.43 * f) * hold(t, 8.924, 9.121, 11.572, 12.032);
    if (x < -30 || x > 1950 || y < -60 || y > 1111 || !k) continue;
    // Leave breathing room around all three faces.
    const fade = (x0, y0, a, b) => ramp(Math.hypot((x - x0) / a, (y - y0) / b), 0.928, 1.32);
    const clear =
      fade(957, 181, 182, 204) *
      fade(480, 379, 167, 193) *
      fade(1439, 369, 167, 193) *
      fade(195, 262, 62, 74) *
      fade(1804, 415, 78, 63) *
      fade(1690, 55, 221, 55);
    if (clear < 0.002) continue;
    hand(c, () => {
      c.translate(x, y);
      c.rotate(24 * f * rs(21) + i * 0.73);
      c.scale(k, k);
      c.globalAlpha *= 0.85 * clear;
      if (i % 5 === 0) {
        oval(c, 0, 0, 8);
        line(c, "#fff", 5.8);
        line(c, tints[i % 6], 3.3);
      } else if (i % 8 === 0) {
        diamond(c, 0, 0, 13);
        fill(c, "white");
      } else {
        c.scale(0.12 + 0.88 * Math.abs(cos(i * 8.34 + f * 17)), 1);
        if (i % 3) {
          c.beginPath();
          c.roundRect(-6, -12, 12, 24, 1.64);
        } else path(c, [-12, -12, 14, 5, -9, 13]);
        line(c, "#ffffff96", 2.1);
        fill(c, splash[i % 6]);
      }
    });
  }
}
function banner(c, t, original) {
  if (t < 7.68) return;
  const ready = ramp(t, 7.68, 7.839),
    join = ramp(t, 8.543, 8.972),
    full = ramp(t, 9.174, 9.609);
  // Two early beats build a small caption. The whole name springs out on
  // the channel call while the presenters hold their three-part silhouette.
  const title = "アロプラ安倍ちゃんねるです！";
  // Letter timing follows the selected recording.
  const starts = original
    ? [
        7.701, 7.819, 7.984, 8.136, 8.598, 8.743, 8.976, 9.036, 9.092, 9.168, 9.241, 9.458, 9.54,
        9.628,
      ]
    : [
        7.693, 7.8423, 8.0023, 8.1517, 8.5677, 8.7157, 8.8663, 8.9123, 9.037, 9.1117, 9.2717, 9.421,
        9.693, 9.78,
      ];
  const widths = [1, 1, 1, 1, 1.066, 1.058, 0.832, 0.657, 0.85, 0.817, 0.864, 0.743, 0.76, 0.487];
  const tones = [
    ["#01c5df", "#0087dd", "#0663b3"],
    ["#21bfde", "#0c8de1", "#095cbd"],
    ["#b58bec", "#885ed1", "#624cac"],
    ["#ca8ce9", "#a85bcb", "#7154bc"],
    ["#ffba24", "#f88827", "#dc6229"],
    ["#ffbe1d", "#ff812d", "#df572d"],
    ["#ff89bc", "#f76b9d", "#df537e"],
    ["#ff97b2", "#fb7099", "#da508b"],
  ];
  const fs = 103 + 12 * full;
  let cap = 4 + 2 * join + 8 * ramp(t, 8.769, 9.291);
  const advance = widths.map((w) => w * fs);
  const len = advance.reduce((a, v, i) => a + v * clamp(cap - i), 0);
  const yy = 961 - 48 * full;
  const forms = Array.from(title).map((ch, i) => {
    const x = advance.slice(0, i).reduce((a, b) => a + b, 0) + advance[i] * 0.5 - len * 0.5;
    const enter = ramp(t, starts[i], starts[i] + 0.112);
    const pop = bell(t, starts[i] + 0.148, 0.087);
    const y = yy - 23 * pop + 38 * (1 - enter) - full * 17 * cos(x / 390);
    const turn =
      (i === 0 ? -5 : i === 3 ? -2 : i === 5 ? 3 : i === 13 ? 11 : cos(i * 1.467) * 2.07) * D;
    const k = (i < 6 ? 1 : i < 11 ? 0.919 : 0.82) * enter * (1 + 0.191 * pop);
    const id = i <= 5 ? i : 6 + (i % 2);
    return { x, y, ch, k, turn, id };
  });
  hand(c, () => {
    c.translate(960, 0);
    c.globalAlpha = ready;
    const band = ramp(t, 9.219, 9.782);
    if (band > 0.01)
      hand(c, () => {
        c.globalAlpha *= band;
        for (let i = 0; i < 2; i++) {
          const s = 1 - i * 2;
          c.beginPath();
          c.moveTo(s * 178, 981);
          c.quadraticCurveTo(s * 772, 1015, s * 899, 891);
          c.quadraticCurveTo(s * 931, 872, s * 889, 924);
          c.quadraticCurveTo(s * 831, 1015, s * 178, 981);
          fill(c, "#ffffffef");
          diamond(c, 829 * s, 837, 21 + 5 * sin(10 * t + i), 1.22, 0.139 * s);
          line(c, WHITE, 9);
          fill(c, i ? "#76e5ff" : "#ffd343");
          diamond(c, 780 * s, 808, 11 + 2 * cos(8 * t), 1.33, 0.17);
          fill(c, WHITE);
          oval(c, s * 805, 943, 8);
          line(c, WHITE, 6);
        }
      });
    for (let pass = 0; pass < 5; pass++)
      for (const v of forms) {
        if (!v.k) continue;
        hand(c, () => {
          c.translate(v.x, v.y);
          c.rotate(v.turn);
          c.scale(v.k, v.k);
          const palette = tones[v.id];
          if (pass === 0) letter(c, v.ch, 0, 17, fs, "#1c538d80", 37, "#1943636d");
          if (pass === 1) letter(c, v.ch, 0, 6, fs, WHITE, 35, WHITE);
          if (pass === 2) letter(c, v.ch, 0, 6, fs, palette[2], 13, palette[2]);
          if (pass === 3) letter(c, v.ch, 0, 0, fs, palette[2], 7, palette[2]);
          if (pass === 4)
            letter(c, v.ch, 0, -1.7, fs, grad(c, 0, -52, 87, palette.slice(0, 2)), 2, palette[1]);
        });
      }
    if (full) {
      const x = 760,
        r = 0.925 + 0.125 * sin(t * 3.2);
      for (const s of [-1, 1]) {
        diamond(c, x * s, 879, 30 * full * r, 1.21, 0.216 * s);
        line(c, WHITE, 6);
        fill(c, s < 0 ? "#3be4ef" : "#ffd179");
      }
    }
  });
}
export function titles(c, t, camera, cast, original) {
  c.save();
  c.lineJoin = "round";
  c.lineCap = "round";
  if (t > 0.79) {
    signed(c, t, cast, camera);
    badge(c, t);
    celebration(c, t);
    caption(c, t, "こんにちアロナ！", 1.315, 2.999, "#109ed5", "#127ab5");
    caption(c, t, "こんにちプラナ！", 3.049, 4.629, "#bf70dc", "#9159bd");
    caption(c, t, "こんにちシンゾー！", 5.538, 7.685, "#f09b2f", "#d36731");
    banner(c, t, original);
  }
  ident(c, t);
  c.restore();
}
