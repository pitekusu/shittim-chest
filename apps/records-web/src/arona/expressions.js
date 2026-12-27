// The IDs, unlike display names, are stable public API. These data also
// travel in the glTF scene extras, so a host never has to infer weights
// from mesh order or copy a table from the viewer.
const standard = [
  { id: "Auto", name: "おまかせ" },
  { id: "Calm", name: "ふだん", weights: {} },
  { id: "Smile", name: "にっこり", weights: { Happy: 1, Smile: 1, Rosy: 0.81 } },
  { id: "Soft", name: "微笑み", weights: { Soft: 1, Gentle: 0.84, Rosy: 0.64 } },
  { id: "Laugh", name: "満面の笑顔", weights: { Laugh: 1, Wide: 1, Rosy: 0.98 } },
  { id: "Round", name: "きょとん", weights: { Round: 1 } },
  { id: "Surprise", name: "びっくり", weights: { Wonder: 0.91, Round: 0.894 } },
  { id: "Shine", name: "きらきら", weights: { Wonder: 0.61, Stars: 1, Gentle: 1, Rosy: 0.681 } },
  { id: "Worry", name: "困り顔", weights: { Trouble: 0.98, Sad: 0.894 } },
  { id: "Blink", name: "目を閉じる", weights: { Blink: 1, Smile: 0.21 } },
];

export const haloStyles = [
  { id: "Ring", name: "水色の輪" },
  { id: "Anger", name: "赤いギザギザ" },
  { id: "Heart", name: "ハート" },
  { id: "Alarm", name: "波打つ輪" },
  { id: "Glitch", name: "ノイズ" },
  { id: "Tilt", name: "傾いた輪" },
  { id: "Cheer", name: "黄緑の光" },
  { id: "Drip", name: "しずく" },
];
export const haloKeys = ["HideRing", ...haloStyles.slice(1).map((h) => "Halo" + h.id)];
export const haloWeights = (id) => (id === "Ring" ? {} : { HideRing: 1, ["Halo" + id]: 1 });

function reaction(id, name, halo, weights) {
  return { id, name, halo, weights: { ...weights, ...haloWeights(halo) } };
}

// Left to right, then top to bottom on the two reference sheets.
export const reactions = [
  reaction("Oh", "あっ", "Ring", { SmallO: 1 }),
  reaction("Sigh", "しょんぼり", "Ring", { Downcast: 1, Knit: 0.71, Gasp: 1 }),
  reaction("Beam", "にこっ", "Ring", { Laugh: 1, Sweet: 1, Rosy: 1 }),
  reaction("Pout", "むすっ", "Anger", { Level: 1, Slant: 1, Pucker: 1 }),
  reaction("Love", "目が星", "Heart", { Twinkle: 1, Treat: 1, Dribble: 1, Rosy: 0.83 }),
  reaction("Panic", "あたふた", "Alarm", { Wonder: 0.25, Gasp: 1, Sweat: 1 }),
  reaction("Fluster", "のぼせ", "Glitch", { Spun: 1, Knit: 0.67, Flush: 1, Quiver: 1 }),
  reaction("Sleep", "すやすや", "Tilt", {
    Blink: 1,
    HideLash: 1,
    Dashes: 1,
    Treat: 1,
    Dribble: 1,
    Rosy: 0.582,
  }),
  reaction("Shock", "びくっ", "Alarm", {
    Blink: 1,
    HideLash: 1,
    Blank: 1,
    Knit: 0.86,
    Yell: 1,
    Sweat: 1,
    SweatR: 1,
  }),
  reaction("Squeeze", "えへへ", "Cheer", {
    Blink: 1,
    HideLash: 1,
    Squeeze: 1,
    Slant: 0.93,
    Yell: 1,
    Rosy: 0.87,
  }),
  reaction("Dizzy", "ぐるぐる", "Glitch", {
    Blink: 1,
    HideLash: 1,
    Spiral: 1,
    Knit: 0.96,
    Quiver: 1,
  }),
  reaction("Gloom", "どんより", "Drip", { Level: 1, Knit: 0.46, Quiver: 1, Shadow: 1 }),
];
export const expressions = [...standard.map((e) => ({ ...e, halo: "Ring" })), ...reactions];
