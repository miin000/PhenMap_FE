import type { Feature, FeatureCollection, Polygon, Position } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";

type Ring = Position[];

function inRing([x, y]: Position, ring: Ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inPolygon = (pt: Position, rings: Ring[]) => inRing(pt, rings[0]) && !rings.slice(1).some((hole) => inRing(pt, hole));

/** PRNG có seed → cây luôn nằm đúng chỗ giữa các lần tải trang. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CROWN_LOW = ["#5b9a52", "#69a85b", "#4d8c4b"];
const CROWN_TOP = ["#7bbb68", "#86c371", "#6aa85a"];
const TRUNK = "#7a5a3a";

type Options = { spacing?: number; seed?: number; max?: number };

/** Rải cây trong các polygon cây xanh: lưới có nhiễu (đều tay, không chồng nhau).
 *  Mỗi cây = thân + tán dưới + tán trên (nhỏ hơn) → tán nhìn tròn, có tầng như hình minh họa. */
export function generateTrees(green: FeatureCollection, { spacing = 10, seed = 7, max = 2500 }: Options = {}): FeatureCollection<Polygon> {
  const rand = mulberry32(seed);
  const out: Feature<Polygon>[] = [];

  const polygons: Ring[][] = [];
  for (const feature of green.features) {
    const g = feature.geometry;
    if (g?.type === "Polygon") polygons.push(g.coordinates);
    else if (g?.type === "MultiPolygon") polygons.push(...g.coordinates);
  }

  const disc = (c: Position, radiusM: number, sides: number, mLng: number): Position[] => {
    const ring: Position[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      ring.push([c[0] + (Math.cos(a) * radiusM) / mLng, c[1] + (Math.sin(a) * radiusM) / 111320]);
    }
    ring.push(ring[0]);
    return ring;
  };
  const add = (c: Position, r: number, sides: number, mLng: number, base: number, top: number, color: string) =>
    out.push({ type: "Feature", properties: { base, top, color }, geometry: { type: "Polygon", coordinates: [disc(c, r, sides, mLng)] } });

  for (const rings of polygons) {
    const xs = rings[0].map((p) => p[0]);
    const ys = rings[0].map((p) => p[1]);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const mLng = 111320 * Math.cos((((minY + maxY) / 2) * Math.PI) / 180);
    const stepX = spacing / mLng;
    const stepY = spacing / 111320;

    for (let y = minY; y <= maxY; y += stepY) {
      for (let x = minX; x <= maxX; x += stepX) {
        if (out.length >= max * 3) return { type: "FeatureCollection", features: out };
        if (rand() < 0.18) continue;
        const c: Position = [x + (rand() - 0.5) * 0.76 * stepX, y + (rand() - 0.5) * 0.76 * stepY];
        const r = 1.8 + rand() * 1.6;
        const reach = r / mLng, reachY = r / 111320;
        const fits = [c, [c[0] + reach, c[1]], [c[0] - reach, c[1]], [c[0], c[1] + reachY], [c[0], c[1] - reachY]]
          .every((p) => inPolygon(p, rings));
        if (!fits) continue;

        const height = 4.5 + rand() * 3.5;
        const trunk = 1.8;
        const tone = Math.floor(rand() * 3);
        const lowTop = trunk + height * 0.55;
        add(c, 0.3, 5, mLng, 0, trunk, TRUNK);
        add(c, r, 10, mLng, trunk * 0.8, lowTop, CROWN_LOW[tone]);
        add(c, r * 0.62, 8, mLng, lowTop, trunk + height, CROWN_TOP[tone]);
      }
    }
  }
  return { type: "FeatureCollection", features: out };
}

/** Gọi ngay sau addBasemapLayers(map). Layer id: "tree-extrusion". */
export function addTreeLayer(map: MapLibreMap, trees: FeatureCollection) {
  map.addSource("trees", { type: "geojson", data: trees });
  map.addLayer({
    id: "tree-extrusion", type: "fill-extrusion", source: "trees", minzoom: 16,
    paint: {
      "fill-extrusion-color": ["get", "color"],
      "fill-extrusion-base": ["get", "base"],
      "fill-extrusion-height": ["get", "top"],
      "fill-extrusion-opacity": 1,
    },
  });
}
