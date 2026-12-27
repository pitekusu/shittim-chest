// Use the labels, order and morph weights authored in each GLB. A shared
// expression ID can occupy different slots in the two face palettes.
export function palette(scene) {
  const { expressions, halos } = scene.userData;
  const keys = new Set(halos.map(({ id }) => (id === "Ring" ? "HideRing" : "Halo" + id)));
  return {
    keys,
    find(id) {
      return expressions.find((entry) => entry.id === id) ?? expressions[0];
    },
    haloWeights(id) {
      if (!halos.some((item) => item.id === id)) throw Error("Unknown halo");
      return id === "Ring" ? {} : { HideRing: 1, ["Halo" + id]: 1 };
    },
  };
}
