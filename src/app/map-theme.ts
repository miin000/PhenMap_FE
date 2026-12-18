import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";

/* ── Palette ──
   Nền trung tính, MỘT màu nhấn (xanh) cho đối tượng chọn.
   Tòa nhà 2.5D đọc như bản vẽ kiến trúc: thân kính xanh xám xen kẽ + sàn bê tông trắng + mái xám. */
export const palette = {
  ground: "#e9ede4",
  green: "#bcd5a8",
  greenEdge: "#8fb27d",
  roadCasing: "#c5ccbf",
  road: "#fdfdfa",
  building: "#dccaa0",
  buildingHover: "#ead9a6",
  buildingEdge: "#9c8758",
  floor: "#a9b4e8",
  floorHover: "#c2caf2",
  space: "#8ec5d6",
  parking: "#d6d2c4",
  gate: "#e5484d",
  accent: "#2f5bff",
  label: "#2b3326",
  labelHalo: "#fdfdfa",
  // Kiến trúc 2.5D
  glassA: "#a3b7d4",
  glassB: "#b8c8df",
  glassHover: "#cddaee",
  slab: "#f3f1ea",
  roof: "#868c93",
  floorPicked: "#f2c94c",
  slabPicked: "#d9a82a",
  bodyFaded: "#d3d7d2",
  slabFaded: "#e6e6e1",
  roofFaded: "#c6c9c6",
};

/** Góc nhìn 2.5D kiểu isometric (thay cho pitch 54 / bearing -18 rải rác trong CampusMap). */
export const view25d = { pitch: 58, bearing: -30 };

export const layerColors = {
  buildings: palette.building,
  floors: palette.floor,
  spaces: palette.space,
  rooms: "#84b89b",
  parking_lots: palette.parking,
  gates: palette.gate,
  reports: "#3b82f6",
  clipped: palette.roadCasing,
  green_sports: palette.green,
};

const selected = ["boolean", ["feature-state", "selected"], false];
const hovered = ["boolean", ["feature-state", "hover"], false];
const stateColor = (base: string, hover: string) =>
  ["case", selected, palette.accent, hovered, hover, base] as never;

/** Style gốc. Có `glyphs` để vẽ nhãn chữ (Arial Unicode làm fallback cho dấu tiếng Việt).
 *  Production: tự host glyphs thay vì dùng demotiles. */
export function buildStyle(roads: unknown, green: unknown): StyleSpecification {
  return {
    version: 8,
    glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
    sources: {
      "basemap-roads": { type: "geojson", data: roads as never, buffer: 128, tolerance: 0.25 },
      "basemap-green": { type: "geojson", data: green as never, buffer: 128, tolerance: 0.25 },
    },
    layers: [{ id: "campus-background", type: "background", paint: { "background-color": palette.ground } }],
  };
}

/** Gọi trong map.once("load"): cây xanh → viền → đường (có viền casing). */
export function addBasemapLayers(map: MapLibreMap) {
  map.addLayer({
    id: "green-fill", type: "fill", source: "basemap-green",
    paint: { "fill-color": ["case", selected, palette.accent, palette.green] as never, "fill-opacity": 1 },
  });
  map.addLayer({
    id: "green-outline", type: "line", source: "basemap-green",
    paint: {
      "line-color": palette.greenEdge,
      "line-width": ["interpolate", ["linear"], ["zoom"], 15, 0.5, 19, 1.6],
      "line-opacity": 0.7,
    },
  });
  const width = (a: number, b: number) => ["interpolate", ["exponential", 1.4], ["zoom"], 14, a, 19, b] as never;
  map.addLayer({
    id: "internal-roads-casing", type: "line", source: "basemap-roads",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": palette.roadCasing, "line-width": width(2.6, 12) },
  });
  map.addLayer({
    id: "internal-roads", type: "line", source: "basemap-roads",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": palette.road, "line-width": width(1.3, 8.5) },
  });
}

/** Ánh sáng cố định theo bản đồ (anchor "map"): mặt tường có sáng/tối ổn định khi xoay camera. */
export function applyLighting(map: MapLibreMap) {
  map.setLight({ anchor: "map", color: "#fff6e5", intensity: 0.55, position: [1.5, 225, 40] });
}

export type FloorView = {
  buildingId: string | null;
  minFloor: number;
  floor: number | null;
  explode: number;
  cutaway: boolean;
};
export const defaultFloorView: FloorView = { buildingId: null, minFloor: 0, floor: null, explode: 0, cutaway: false };

const SLAB = 0.35;
const FLOOR_H = 3.5;
const ROOF_T = 0.7;

const num = (key: string, fallback = 0) => ["to-number", ["get", key], fallback];
const done = (parts: unknown[]) => (parts.length === 2 ? parts[1] : parts);

function floorPaint(v: FloorView) {
  const sel = v.buildingId;
  const picked = v.floor != null;
  const fn = num("floor_number");
  const isSel = ["==", ["get", "building_id"], sel ?? ""];
  const lift = sel && v.explode > 0 ? ["case", isSel, ["*", ["-", fn, v.minFloor], v.explode], 0] : 0;
  const base = ["+", num("base_height_m"), lift];
  const top = ["+", num("top_height_m"), lift];

  const body: unknown[] = ["case"];
  const slab: unknown[] = ["case"];
  if (sel) {
    if (picked) {
      const hit = ["all", isSel, ["==", fn, v.floor]];
      body.push(hit, palette.floorPicked);
      slab.push(hit, palette.slabPicked);
    }
    body.push(["!", isSel], palette.bodyFaded);
    slab.push(["!", isSel], palette.slabFaded);
  }
  body.push(hovered, palette.glassHover, ["==", ["%", fn, 2], 0], palette.glassA, palette.glassB);
  slab.push(palette.slab);

  const filter = sel && v.cutaway && picked
    ? ["any", ["!=", ["get", "building_id"], sel], ["<=", fn, v.floor]]
    : null;

  const id = ["to-string", ["get", "id"]];
  const hideRoof = Boolean(sel) && (v.explode > 0 || (v.cutaway && picked));
  return {
    bodyColor: done(body), bodyBase: base, bodyTop: ["-", top, SLAB],
    slabColor: done(slab), slabBase: ["-", top, SLAB], slabTop: top,
    filter,
    roofFilter: hideRoof ? ["!=", id, sel] : null,
    roofColor: sel ? ["case", ["==", id, sel], palette.roof, palette.roofFaded] : palette.roof,
  };
}

/** Lớp dữ liệu Facility. `has(id)` = nguồn tồn tại. Gọi sau khi đã addSource. */
export function addCampusLayers(map: MapLibreMap, has: (id: string) => boolean) {
  const fill = (id: string, source: string, base: string, hover: string) => {
    if (!has(source) || map.getLayer(id)) return;
    map.addLayer({
      id, type: "fill", source, "source-layer": source,
      paint: { "fill-color": stateColor(base, hover), "fill-opacity": 1 },
    });
  };

  fill("building-fill", "buildings", palette.building, palette.buildingHover);
  if (has("buildings") && !map.getLayer("building-outline")) {
    if (!map.getLayer("floor-extrusion")) map.addLayer({
      id: "building-outline", type: "line", source: "buildings", "source-layer": "buildings",
      paint: {
        "line-color": palette.buildingEdge,
        "line-width": ["interpolate", ["linear"], ["zoom"], 15, 0.4, 19, 1.6],
      },
    });
  }
  fill("floor-fill", "floors", palette.floor, palette.floorHover);

  if (has("floors")) {
    const p = floorPaint(defaultFloorView);
    // Thân tầng chừa SLAB mét ở đỉnh để tạo dải phân tầng.
    if (!map.getLayer("floor-slab")) map.addLayer({
      id: "floor-extrusion", type: "fill-extrusion", source: "floors", "source-layer": "floors",
      layout: { visibility: "none" },
      paint: {
        "fill-extrusion-color": p.bodyColor as never,
        "fill-extrusion-base": p.bodyBase as never,
        "fill-extrusion-height": p.bodyTop as never,
        "fill-extrusion-opacity": 1,
      },
    });
    map.addLayer({
      id: "floor-slab", type: "fill-extrusion", source: "floors", "source-layer": "floors",
      layout: { visibility: "none" },
      paint: {
        "fill-extrusion-color": p.slabColor as never,
        "fill-extrusion-base": p.slabBase as never,
        "fill-extrusion-height": p.slabTop as never,
        "fill-extrusion-opacity": 1,
      },
    });
    if (has("buildings") && !map.getLayer("building-roof")) {
      const roofBase = ["to-number", ["get", "height_m"], ["*", ["to-number", ["get", "num_floors"], 3], FLOOR_H]];
      map.addLayer({
        id: "building-roof", type: "fill-extrusion", source: "buildings", "source-layer": "buildings",
        layout: { visibility: "none" },
        paint: {
          "fill-extrusion-color": p.roofColor as never,
          "fill-extrusion-base": roofBase as never,
          "fill-extrusion-height": ["+", roofBase, ROOF_T] as never,
          "fill-extrusion-opacity": 1,
        },
      });
    }
  } else if (has("buildings") && !map.getLayer("building-extrusion")) {
    // Dự phòng khi chưa có dữ liệu tầng: đùn khối theo height_m hoặc num_floors × 3.5 m.
    map.addLayer({
      id: "building-extrusion", type: "fill-extrusion", source: "buildings", "source-layer": "buildings",
      layout: { visibility: "none" },
      paint: {
        "fill-extrusion-color": stateColor(palette.building, palette.buildingHover),
        "fill-extrusion-height": ["to-number", ["get", "height_m"],
          ["*", ["to-number", ["get", "num_floors"], 3], 3.5]] as never,
        "fill-extrusion-base": 0,
        "fill-extrusion-opacity": 0.97,
      },
    });
  }

  fill("space-fill", "spaces", palette.space, "#a9d6e4");
  if (has("rooms") && !map.getLayer("room-fill")) map.addLayer({
    id: "room-fill", type: "fill", source: "rooms", "source-layer": "rooms",
    paint: { "fill-color": ["case", selected, palette.accent, ["get", "room_color"]] as never, "fill-opacity": 0.68 },
  });
  if (has("rooms") && !map.getLayer("room-outline")) map.addLayer({
    id: "room-outline", type: "line", source: "rooms", "source-layer": "rooms",
    paint: { "line-color": ["case", selected, palette.accent, "#52705e"] as never, "line-width": ["interpolate", ["linear"], ["zoom"], 16, 0.5, 20, 1.6] },
  });
  if (has("rooms") && !map.getLayer("room-labels")) map.addLayer({
    id: "room-labels", type: "symbol", source: "rooms", "source-layer": "rooms",
    minzoom: 18,
    layout: { "text-field": ["get", "code"], "text-font": ["Arial Unicode MS Regular"], "text-size": 11, "text-allow-overlap": false },
    paint: { "text-color": "#25362b", "text-halo-color": "#ffffff", "text-halo-width": 1.2 },
  });
  fill("parking-fill", "parking_lots", palette.parking, "#e2dfd3");

  if (has("gates") && !map.getLayer("gate-points")) {
    map.addLayer({
      id: "gate-halo", type: "circle", source: "gates", "source-layer": "gates",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 7, 19, 14], "circle-color": palette.gate, "circle-opacity": 0.18 },
    });
    map.addLayer({
      id: "gate-points", type: "circle", source: "gates", "source-layer": "gates",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 15, 3.5, 19, 7],
        "circle-color": stateColor(palette.gate, "#f06a6e"),
        "circle-stroke-color": "#fff", "circle-stroke-width": 1.8,
      },
    });
  }

  if (has("buildings") && !map.getLayer("building-labels")) {
    map.addLayer({
      id: "building-labels", type: "symbol", source: "buildings", "source-layer": "buildings", minzoom: 16.8,
      layout: {
        "text-field": ["coalesce", ["get", "name"], ["get", "code"], ""] as never,
        "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 17, 10, 20, 14] as never,
        "text-max-width": 7,
        "text-padding": 4,
      },
      paint: { "text-color": palette.label, "text-halo-color": palette.labelHalo, "text-halo-width": 1.6 },
    });
  }
}

/** Empty-by-default public report overlay. Private report APIs are not connected in this scope. */
export function addReportLayers(map: MapLibreMap) {
  if (map.getLayer("report-points")) return;
  if (!map.hasImage("report-low-dashed-ring")) {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext("2d");
    if (context) {
      context.strokeStyle = "#fef3c7";
      context.lineWidth = 5;
      context.beginPath();
      context.arc(16, 16, 11, 0, Math.PI * 2);
      context.stroke();
      context.strokeStyle = "#3B82F6";
      context.lineWidth = 2.5;
      context.setLineDash([4, 3]);
      context.beginPath();
      context.arc(16, 16, 11, 0, Math.PI * 2);
      context.stroke();
      map.addImage("report-low-dashed-ring", context.getImageData(0, 0, 32, 32), { pixelRatio: 2 });
    }
  }

  const severity = ["get", "severity"];
  const filter = (value: string) => ["==", severity, value] as never;
  map.addLayer({
    id: "report-heatmap", type: "heatmap", source: "reports", maxzoom: 17,
    paint: {
      "heatmap-weight": ["match", severity, "CRITICAL", 1, "HIGH", 0.75, "MEDIUM", 0.5, 0.25] as never,
      "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 11, 0.35, 17, 1.2] as never,
      "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"],
        0, "rgba(59,130,246,0)", 0.2, "#3B82F6", 0.5, "#F59E0B", 0.75, "#EA580C", 1, "#DC2626"] as never,
      "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 10, 12, 17, 35] as never,
      "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], 14, 0.65, 17, 0] as never,
    },
  });
  map.addLayer({
    id: "report-medium-halo", type: "circle", source: "reports", filter: filter("MEDIUM"),
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 7, 20, 15], "circle-color": "#F59E0B", "circle-opacity": 0.24 },
  });
  map.addLayer({
    id: "report-high-glow", type: "circle", source: "reports", filter: filter("HIGH"),
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 9, 20, 20], "circle-color": "#EA580C", "circle-opacity": 0.32, "circle-blur": 0.8 },
  });
  map.addLayer({
    id: "report-critical-outer", type: "circle", source: "reports", filter: filter("CRITICAL"),
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 9, 20, 18], "circle-color": "rgba(220,38,38,0)", "circle-stroke-color": "#DC2626", "circle-stroke-width": 2.5, "circle-opacity": 1 },
  });
  map.addLayer({
    id: "report-critical-inner", type: "circle", source: "reports", filter: filter("CRITICAL"),
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 5, 20, 11], "circle-color": "rgba(220,38,38,0)", "circle-stroke-color": "#DC2626", "circle-stroke-width": 1.5, "circle-opacity": 1 },
  });
  map.addLayer({
    id: "report-points", type: "circle", source: "reports",
    paint: {
      "circle-radius": ["match", severity, "CRITICAL", 6, "HIGH", 6, "MEDIUM", 5, 4] as never,
      "circle-color": ["match", severity, "LOW", "#3B82F6", "MEDIUM", "#F59E0B", "HIGH", "#EA580C", "CRITICAL", "#DC2626", "#3B82F6"] as never,
      "circle-stroke-color": ["match", severity, "LOW", "#FEF3C7", "#fff"] as never,
      "circle-stroke-width": ["match", severity, "LOW", 1, "MEDIUM", 1.5, "HIGH", 2.5, 2] as never,
    },
  });
  map.addLayer({
    id: "report-low-dashed", type: "symbol", source: "reports", filter: filter("LOW"),
    layout: { "icon-image": "report-low-dashed-ring", "icon-size": 1, "icon-allow-overlap": true, "icon-ignore-placement": true },
  });
  map.addLayer({
    id: "report-labels", type: "symbol", source: "reports",
    layout: {
      "text-field": ["case", ["==", severity, "LOW"], "Chưa xác minh", ""] as never,
      "text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
      "text-size": 11,
      "text-offset": [0, 1.25],
      "text-optional": true,
    },
    paint: { "text-color": "#4b5563", "text-halo-color": "#FEF3C7", "text-halo-width": 1.5 },
  });
}

/** Cập nhật cách hiển thị tầng/sàn/mái khi chọn tòa, chọn tầng, kéo "tách tầng", bật "mặt cắt". */
export function applyFloorView(map: MapLibreMap, v: FloorView) {
  const p = floorPaint(v);
  const paint = (layer: string, prop: "fill-extrusion-color" | "fill-extrusion-base" | "fill-extrusion-height", value: unknown) => {
    if (map.getLayer(layer)) map.setPaintProperty(layer, prop, value as never);
  };
  const filter = (layer: string, value: unknown) => {
    if (map.getLayer(layer)) map.setFilter(layer, value as never);
  };
  paint("floor-extrusion", "fill-extrusion-color", p.bodyColor);
  paint("floor-extrusion", "fill-extrusion-base", p.bodyBase);
  paint("floor-extrusion", "fill-extrusion-height", p.bodyTop);
  paint("floor-slab", "fill-extrusion-color", p.slabColor);
  paint("floor-slab", "fill-extrusion-base", p.slabBase);
  paint("floor-slab", "fill-extrusion-height", p.slabTop);
  paint("building-roof", "fill-extrusion-color", p.roofColor);
  filter("floor-extrusion", p.filter);
  filter("floor-slab", p.filter);
  filter("building-roof", p.roofFilter);
  filter("floor-fill", v.buildingId ? ["==", ["get", "building_id"], v.buildingId] : ["has", "building_id"]);
}

/** Hover: tô sáng đối tượng dưới con trỏ + đổi con trỏ. Thay cho handler "mousemove" hiện có. */
export function trackHover(map: MapLibreMap, layerIds: string[]) {
  let current: { source: string; sourceLayer?: string; id: string | number } | null = null;
  const clear = () => {
    if (current) map.setFeatureState(current, { hover: false });
    current = null;
    map.getCanvas().style.cursor = "";
  };
  map.on("mousemove", (event) => {
    const hit = map.queryRenderedFeatures(event.point, { layers: layerIds.filter((id) => Boolean(map.getLayer(id))) })[0];
    if (!hit || hit.id == null) return clear();
    map.getCanvas().style.cursor = "pointer";
    if (current && current.source === hit.source && current.id === hit.id) return;
    if (current) map.setFeatureState(current, { hover: false });
    current = { source: hit.source, ...(hit.sourceLayer ? { sourceLayer: hit.sourceLayer } : {}), id: hit.id };
    map.setFeatureState(current, { hover: true });
  });
  map.getCanvas().addEventListener("mouseleave", clear);
}
