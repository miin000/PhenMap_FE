"use client";

import type { Feature, FeatureCollection, Geometry, Point } from "geojson";
import type { CSSProperties } from "react";
import type { Map as MapLibreMap, MapGeoJSONFeature, MapMouseEvent } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { addBasemapLayers, addCampusLayers, addReportLayers, applyFloorView, applyLighting, buildStyle, layerColors, trackHover, view25d } from "./map-theme";
import { addTreeLayer, generateTrees } from "./map-trees";
import { displaceForView } from "./map-displacement.mjs";
import { FacilityEditorPanel } from "./map/FacilityEditorPanel";

type ViewMode = "2d" | "raster" | "floors";
type FeatureProperties = Record<string, unknown>;
type CampusFeature = Feature<Geometry | null, FeatureProperties>;
type CampusCollection = FeatureCollection<Geometry, FeatureProperties>;
type FacilityCollection = { type: "FeatureCollection"; features: CampusFeature[]; pagination: { total: number } };
type LayerId = "buildings" | "floors" | "spaces" | "rooms" | "parking_lots" | "gates" | "reports" | "clipped" | "green_sports";
type LayerInfo = { id: LayerId; label: string; geometry_type: string; feature_count: number; is_synthetic: boolean; tile_url?: string | null; min_floor?: number; max_floor?: number };
type FloorInfo = { id: string; building_id: string; floor_number: number; elevation_m: number; space_count: number; space_types: string[]; spaces_synthetic: boolean; is_synthetic: boolean };
type SelectedFeature = { id: string; layerId: LayerId; title: string; subtitle: string; coordinates: string; isSynthetic: boolean; details?: Record<string, unknown>; detailError?: string };
type MapMeta = { dataset_version: string; campus: { id: string; bounds: [number, number, number, number]; center: [number, number] } };
type RasterTileSet = { azimuth_deg: number; elevation_deg: number; resolution_m: number; minzoom: number; maxzoom: number; tile_url: string };
type MapConfig = { dataset_version: string; tiles: Record<string, string | null>; tileset25d: RasterTileSet[] };
type PublicReportFeature = Feature<Point, FeatureProperties>;
type ApiError = { code?: string; message?: string };

const apiBaseUrl = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const fallbackCenter: [number, number] = [105.74755, 20.96155];
const fallbackBounds: [[number, number], [number, number]] = [[105.744499, 20.959005], [105.750611, 20.964064]];
const labels: Record<LayerId, string> = {
  buildings: "Tòa nhà", floors: "Tầng", spaces: "Không gian", rooms: "Phòng", parking_lots: "Bãi đỗ xe",
  gates: "Cổng", reports: "Báo cáo", clipped: "Đường nội bộ", green_sports: "Cây xanh & sân thể thao",
};
const spaceTypeLabels: Record<string, string> = {
  office: "Công vụ",
  canteen: "Căng tin",
  study_area: "Phòng học tập",
};

function padding(map: MapLibreMap) {
  return map.getContainer().clientWidth < 850
    ? { top: 285, right: 16, bottom: 38, left: 16 }
    : { top: 38, right: 336, bottom: 42, left: 316 };
}

function featureCenter(geometry: Geometry | null): [number, number] {
  if (!geometry) return fallbackCenter;
  const points: [number, number][] = [];
  const visit = (value: unknown) => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === "number" && typeof value[1] === "number") {
      points.push([value[0], value[1]]);
      return;
    }
    value.forEach(visit);
  };
  if (geometry.type === "GeometryCollection") geometry.geometries.forEach((item) => visit("coordinates" in item ? item.coordinates : []));
  else visit(geometry.coordinates);
  if (!points.length) return fallbackCenter;
  const longitudes = points.map(([lng]) => lng);
  const latitudes = points.map(([, lat]) => lat);
  return [(Math.min(...longitudes) + Math.max(...longitudes)) / 2, (Math.min(...latitudes) + Math.max(...latitudes)) / 2];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

async function requestJson<T>(path: string): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, { cache: "no-store" });
  if (!response.ok) {
    let body: ApiError = {};
    try { body = (await response.json()) as ApiError; } catch { /* API may return a proxy error page. */ }
    const error = new Error(body.message ?? `API trả về HTTP ${response.status}.`);
    Object.assign(error, { status: response.status, code: body.code });
    throw error;
  }
  return (await response.json()) as T;
}

function errorText(error: unknown) {
  if (error && typeof error === "object" && "code" in error && error.code === "DATASET_UNAVAILABLE") {
    return "Chưa có bộ dữ liệu bản đồ được publish. Hãy import dữ liệu Facility lên nhánh dev rồi publish dataset.";
  }
  return error instanceof Error ? error.message : "Không thể kết nối API bản đồ.";
}

export default function CampusMap() {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const metaRef = useRef<MapMeta | null>(null);
  const selectedRef = useRef<{ source: string; sourceLayer?: string; id: string | number } | null>(null);
  const rasterSourceRef = useRef<string | null>(null);
  const reportFeaturesRef = useRef<FeatureCollection<Point, FeatureProperties>>({ type: "FeatureCollection", features: [] });
  const [mode, setMode] = useState<ViewMode>("2d");
  const modeRef = useRef<ViewMode>("2d");
  const [layers, setLayers] = useState<LayerInfo[]>([]);
  const [rasterTileSets, setRasterTileSets] = useState<RasterTileSet[]>([]);
  const [rasterAzimuth, setRasterAzimuth] = useState(0);
  const [buildings, setBuildings] = useState<CampusFeature[]>([]);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<SelectedFeature | null>(null);
  const selectedDetails = selected?.details ?? {};
  const selectedRoomAttributes = selectedDetails.attributes && typeof selectedDetails.attributes === "object" && !Array.isArray(selectedDetails.attributes)
    ? selectedDetails.attributes as Record<string, unknown> : {};
  const [floors, setFloors] = useState<FloorInfo[]>([]);
  const [selectedFloor, setSelectedFloor] = useState<number | null>(null);
  const [explode, setExplode] = useState(1.5);
  const [cutaway, setCutaway] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [editorMap, setEditorMap] = useState<MapLibreMap | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [dataStatus, setDataStatus] = useState("Đang tải lớp nền…");
  const [dataError, setDataError] = useState<string | null>(null);
  const [visible, setVisible] = useState<Record<LayerId, boolean>>({
    buildings: true, floors: false, spaces: false, rooms: true, parking_lots: true, gates: true,
    reports: true, clipped: true, green_sports: true,
  });
  const filteredBuildings = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("vi");
    return query ? buildings.filter((feature) => {
      const props = feature.properties ?? {};
      return `${String(props.name ?? "")} ${String(props.code ?? "")} ${String(props.type ?? "")}`.toLocaleLowerCase("vi").includes(query);
    }) : buildings;
  }, [buildings, search]);

  async function chooseFeature(feature: CampusFeature, map: MapLibreMap, sourceLayerId?: LayerId) {
    const props = feature.properties ?? {};
    const id = String(feature.id ?? props.id ?? "");
    const layerId = (props.kind === "building" ? "buildings" : props.kind === "space" ? "spaces" : props.kind === "gate" ? "gates" : props.kind === "parking_lot" ? "parking_lots" : sourceLayerId ?? "buildings") as LayerId;
    if (layerId === "floors") {
      const buildingId = text(props.building_id);
      const floorNumber = Number(props.floor_number);
      if (buildingId) {
        setSelectedFloor(Number.isInteger(floorNumber) ? floorNumber : null);
        const [ownerResult, floorsResult] = await Promise.allSettled([
          requestJson<CampusFeature>(`/api/v1/facilities/${encodeURIComponent(buildingId)}`),
          requestJson<FloorInfo[]>(`/api/v1/buildings/${encodeURIComponent(buildingId)}/floors`),
        ]);
        const owner = ownerResult.status === "fulfilled" ? ownerResult.value : undefined;
        const details = owner?.properties ?? props;
        setFloors(floorsResult.status === "fulfilled" ? floorsResult.value : []);
        const center = featureCenter(owner?.geometry ?? feature.geometry ?? null);
        const code = text(details.code);
        const title = text(details.name) ?? code ?? labels.buildings;
        const floorCount = typeof details.num_floors === "number" ? `${details.num_floors} tầng` : undefined;
        const height = typeof details.height_m === "number" ? `${details.height_m} m` : undefined;
        setSelected({ id: buildingId, layerId: "buildings", title,
          subtitle: [text(details.type)?.replaceAll("_", " "), floorCount, height].filter(Boolean).join(" · ") || labels.buildings,
          coordinates: center.map((value) => value.toFixed(5)).join(", "), isSynthetic: details.is_synthetic === true, details });
        map.flyTo({ center, zoom: Math.max(map.getZoom(), modeRef.current === "floors" ? 18.3 : 17.7),
          pitch: modeRef.current === "floors" ? view25d.pitch : 0, bearing: modeRef.current === "floors" ? view25d.bearing : 0, duration: 600 });
        return;
      }
    }
    let details = props;
    let detailError: string | undefined;
    if (layerId === "rooms") {
      try {
        const room = await requestJson<Record<string, unknown>>(`/api/v1/rooms/${encodeURIComponent(id)}`);
        details = { ...room, name: room.room_name, type: room.room_type };
      } catch (cause) {
        details = props;
        detailError = errorText(cause);
      }
    } else if (layerId !== "green_sports" && layerId !== "reports") {
      try {
        const result = await requestJson<CampusFeature>(`/api/v1/facilities/${encodeURIComponent(id)}`);
        details = result.properties ?? props;
        feature = result;
      } catch { /* Vector tile attributes still support identify while detail API is unavailable. */ }
    }
    const center = featureCenter(feature.geometry ?? null);
    const code = text(details.code);
    const title = text(details.name) ?? code ?? labels[layerId];
    const floorCount = typeof details.num_floors === "number" ? `${details.num_floors} tầng` : undefined;
    const height = typeof details.height_m === "number" ? `${details.height_m} m` : undefined;
    setSelected({ id, layerId, title, subtitle: [text(details.type)?.replaceAll("_", " "), floorCount, height].filter(Boolean).join(" · ") || labels[layerId],
      coordinates: center.map((value) => value.toFixed(5)).join(", "), isSynthetic: details.is_synthetic === true, details, detailError });
    map.flyTo({ center, zoom: Math.max(map.getZoom(), modeRef.current === "floors" ? 18.3 : 17.7),
      pitch: modeRef.current === "floors" ? view25d.pitch : 0, bearing: modeRef.current === "floors" ? view25d.bearing : 0, duration: 600 });
    if (layerId === "buildings") {
      setFloors([]); setSelectedFloor(null);
      try { setFloors(await requestJson<FloorInfo[]>(`/api/v1/buildings/${encodeURIComponent(id)}/floors`)); } catch { setFloors([]); }
    } else { setFloors([]); setSelectedFloor(null); }
  }

  useEffect(() => {
    modeRef.current = mode;
    const map = mapRef.current;
    if (!map?.isStyleLoaded()) return;
    map.easeTo({ pitch: mode === "floors" ? view25d.pitch : 0, bearing: mode === "floors" ? view25d.bearing : 0, duration: 600 });
  }, [mode]);

  useEffect(() => {
    const map = mapRef.current;
    const floorLayer = layers.find((layer) => layer.id === "floors");
    if (!map || !mapReady || !map.isStyleLoaded()) return;

    const needsFloorSource = mode === "floors" || (mode === "2d" && visible.floors);
    if (needsFloorSource && floorLayer?.tile_url && !map.getSource("floors")) {
      map.addSource("floors", { type: "vector", tiles: [floorLayer.tile_url], promoteId: "id", minzoom: 0, maxzoom: 22 });
      addCampusLayers(map, (id) => Boolean(map.getSource(id)));
    } else if (!needsFloorSource && map.getSource("floors")) {
      for (const id of ["floor-fill", "floor-extrusion", "floor-slab"]) {
        if (map.getLayer(id)) map.removeLayer(id);
      }
      map.removeSource("floors");
    }
  }, [layers, mode, visible.floors, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.isStyleLoaded()) return;
    const tileSet = rasterTileSets.find((item) => item.azimuth_deg === rasterAzimuth);
    const nextSource = mode === "raster" && tileSet ? `raster-25d-${tileSet.azimuth_deg}` : null;
    const previousSource = rasterSourceRef.current;
    if (previousSource === nextSource) return;
    if (map.getLayer("raster-25d-layer")) map.removeLayer("raster-25d-layer");
    if (previousSource && map.getSource(previousSource)) map.removeSource(previousSource);
    rasterSourceRef.current = null;
    if (nextSource && tileSet) {
      map.addSource(nextSource, {
        type: "raster", tiles: [tileSet.tile_url], tileSize: 256,
        minzoom: tileSet.minzoom, maxzoom: tileSet.maxzoom,
      });
      map.addLayer({
        id: "raster-25d-layer", type: "raster", source: nextSource,
        paint: { "raster-opacity": 1 },
      }, map.getLayer("building-fill") ? "building-fill" : undefined);
      rasterSourceRef.current = nextSource;
    }
  }, [mode, rasterAzimuth, rasterTileSets, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    const source = map?.getSource("reports");
    if (!map || !mapReady || !source || !("setData" in source)) return;
    const phi = rasterTileSets.find((item) => item.azimuth_deg === rasterAzimuth)?.elevation_deg ?? 45;
    const features: PublicReportFeature[] = reportFeaturesRef.current.features.map((feature) => {
      if (mode !== "raster") return feature;
      const height = typeof feature.properties.height_m === "number" ? feature.properties.height_m : 0;
      const [longitude, latitude] = feature.geometry.coordinates;
      return {
        ...feature,
        geometry: {
          type: "Point",
          coordinates: displaceForView([longitude, latitude], height, rasterAzimuth, phi),
        },
      };
    });
    (source as import("maplibre-gl").GeoJSONSource).setData({ type: "FeatureCollection", features });
  }, [mode, rasterAzimuth, rasterTileSets, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !visible.reports || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let bright = true;
    const timer = window.setInterval(() => {
      bright = !bright;
      for (const id of ["report-critical-outer", "report-critical-inner"]) {
        if (map.getLayer(id)) map.setPaintProperty(id, "circle-opacity", bright ? 1 : 0.18);
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [mapReady, visible.reports]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.isStyleLoaded()) return;
    const visibility: [string, boolean][] = [
      ["building-fill", visible.buildings && mode !== "raster" && !(mode === "floors" && Boolean(map.getLayer("floor-extrusion") || map.getLayer("building-extrusion")))],
      ["building-outline", visible.buildings && mode !== "raster"], ["building-labels", visible.buildings && mode !== "raster"],
      ["floor-fill", mode === "2d" && visible.floors],
      ["floor-extrusion", mode === "floors" && visible.buildings], ["building-extrusion", mode === "floors" && visible.buildings],
      ["floor-slab", mode === "floors" && visible.buildings], ["building-roof", mode === "floors" && visible.buildings],
      ["space-fill", visible.spaces], ["parking-fill", visible.parking_lots], ["gate-points", visible.gates],
      ["room-fill", visible.rooms], ["room-outline", visible.rooms], ["room-labels", visible.rooms],
      ["gate-halo", visible.gates], ["internal-roads", visible.clipped], ["internal-roads-casing", visible.clipped],
      ["green-fill", visible.green_sports], ["green-outline", visible.green_sports],
      ["tree-extrusion", visible.green_sports],
      ["report-heatmap", visible.reports],
      ["report-medium-halo", visible.reports], ["report-high-glow", visible.reports],
      ["report-critical-outer", visible.reports], ["report-critical-inner", visible.reports],
      ["report-points", visible.reports], ["report-low-dashed", visible.reports], ["report-labels", visible.reports],
    ];
    for (const [id, isVisible] of visibility) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", isVisible ? "visible" : "none");
    }
  }, [visible, mode, mapReady, layers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    applyFloorView(map, {
      buildingId: selected?.layerId === "buildings" ? selected.id : null,
      minFloor: floors.length ? Math.min(...floors.map((floor) => floor.floor_number)) : 0,
      floor: selectedFloor,
      explode: mode === "floors" ? explode : 0,
      cutaway: mode === "floors" && cutaway,
    });
  }, [selected, selectedFloor, floors, explode, cutaway, mode, mapReady, layers]);

  useEffect(() => {
    let active = true;
    let map: MapLibreMap | undefined;
    let styleReady = false;
    let mapErrorLogged = false;
    let pendingLayers: LayerInfo[] = [];
    const basemapFeatures = new globalThis.Map<string, CampusFeature[]>();

    const addFacilityLayers = (entries: LayerInfo[]) => {
      if (!map || !styleReady) { pendingLayers = entries; return; }
      for (const layer of entries) {
        if (!layer.tile_url || layer.id === "reports" || map.getSource(layer.id)) continue;
        // Floor tiles carry the 2.5D geometry; defer their first request in default 2D mode.
        if (layer.id === "floors" && modeRef.current !== "floors") continue;
        map.addSource(layer.id, { type: "vector", tiles: [layer.tile_url], promoteId: "id", minzoom: 0, maxzoom: 22 });
      }
      addCampusLayers(map, (id) => Boolean(map?.getSource(id)));
      if (pendingLayers.length) pendingLayers = [];
    };

    async function initialize() {
      try {
        const maplibre = await import("maplibre-gl");
        const staticResponses = await Promise.all([
          fetch("/basemap/clipped.geojson", { cache: "force-cache" }),
          fetch("/basemap/green_sports.geojson", { cache: "force-cache" }),
        ]);
        if (staticResponses.some((response) => !response.ok)) throw new Error("Không tải được GeoJSON nền tĩnh trong /basemap/.");
        const staticData = await Promise.all(staticResponses.map((response) => response.json() as Promise<CampusCollection>));
        if (!active || !container.current) return;
        basemapFeatures.set("green_sports", staticData[1].features);
        maplibre.setWorkerUrl("/maplibre-gl-worker.mjs");
        map = new maplibre.Map({
          container: container.current,
          style: buildStyle(staticData[0], staticData[1]),
          center: fallbackCenter, zoom: 16.4, minZoom: 14.5, maxZoom: 20, pitch: 0,
          attributionControl: false, maxPitch: 65,
        });
        mapRef.current = map;
        setEditorMap(map);
        map.addControl(new maplibre.NavigationControl({ showCompass: true, showZoom: true, visualizePitch: true }), "bottom-right");
        map.addControl(new maplibre.ScaleControl({ maxWidth: 110, unit: "metric" }), "bottom-left");
        map.once("load", () => {
          if (!active || !map) return;
          styleReady = true;
          setMapReady(true);
          addBasemapLayers(map);
          addTreeLayer(map, generateTrees(staticData[1]));
          map.addSource("reports", { type: "geojson", data: reportFeaturesRef.current, promoteId: "id" });
          addReportLayers(map);
          applyLighting(map);
          map.fitBounds(fallbackBounds, { padding: padding(map), maxZoom: 17.2, duration: 0 });
          if (pendingLayers.length) addFacilityLayers(pendingLayers);
          const exposeRoomTileCount = () => {
            if (!map?.getLayer("room-fill")) return;
            const count = map.queryRenderedFeatures({ layers: ["room-fill"] }).length;
            container.current?.setAttribute("data-room-feature-count", String(count));
          };
          map.on("idle", exposeRoomTileCount);
          const selectable = ["building-fill", "building-extrusion", "building-roof", "floor-fill", "floor-extrusion", "floor-slab",
            "space-fill", "room-fill", "room-outline", "room-labels", "parking-fill", "gate-points", "green-fill", "report-points"];
          trackHover(map, selectable);
          map.on("click", (event: MapMouseEvent) => {
            if (!map) return;
            const hit = map.queryRenderedFeatures(event.point, { layers: selectable.filter((id) => Boolean(map?.getLayer(id))) })[0] as MapGeoJSONFeature | undefined;
            if (!hit) { setSelected(null); setFloors([]); setSelectedFloor(null); return; }
            const source = hit.source;
            const id = hit.id ?? hit.properties?.id;
            if (id == null) return;
            const sourceLayer = hit.sourceLayer;
            if (selectedRef.current) map.setFeatureState(selectedRef.current, { selected: false });
            const identifier = { source, ...(sourceLayer ? { sourceLayer } : {}), id };
            selectedRef.current = identifier;
            map.setFeatureState(identifier, { selected: true });
            const layerId = (source === "basemap-green" ? "green_sports" : source) as LayerId;
            const local = layerId === "green_sports" ? basemapFeatures.get(layerId)?.find((item) => String(item.id) === String(id)) : undefined;
            void chooseFeature({ type: "Feature", id: String(id), properties: hit.properties ?? {}, geometry: local?.geometry ?? hit.geometry as unknown as Geometry }, map, layerId);
          });
        });
        map.on("error", (event) => {
          if (active && event.error && !mapErrorLogged) {
            mapErrorLogged = true;
            console.error("Map tile/source request failed:", event.error);
          }
        });
        setDataStatus("Đang kết nối API Facility…");
        try {
          const [meta, layerResult] = await Promise.all([
            requestJson<MapMeta>("/api/v1/map/meta"),
            requestJson<LayerInfo[]>("/api/v1/map/layers"),
          ]);
          if (!active) return;
          metaRef.current = meta;
          const completeLayers = [
            ...layerResult.filter((layer) => layer.id !== "reports"),
            { id: "reports" as const, label: labels.reports, geometry_type: "Point", feature_count: 0, is_synthetic: false, tile_url: null },
            { id: "clipped" as const, label: labels.clipped, geometry_type: "MultiLineString", feature_count: staticData[0].features.length, is_synthetic: false },
            { id: "green_sports" as const, label: labels.green_sports, geometry_type: "Polygon", feature_count: staticData[1].features.length, is_synthetic: false },
          ];
          setLayers(completeLayers);
          addFacilityLayers(layerResult);
          void requestJson<MapConfig>("/api/v1/map/config")
            .then((config) => {
              if (!active) return;
              setRasterTileSets(config.tileset25d);
              setRasterAzimuth((current) => config.tileset25d.some((item) => item.azimuth_deg === current)
                ? current : config.tileset25d[0]?.azimuth_deg ?? 0);
            })
            .catch(() => { /* Raster is optional and is fetched only after the user selects that mode. */ });
          setDataStatus("Đang tải danh sách tòa nhà…");
          setDataError(null);
          if (meta.campus.bounds) {
            map?.fitBounds([[meta.campus.bounds[0], meta.campus.bounds[1]], [meta.campus.bounds[2], meta.campus.bounds[3]]],
              { padding: map ? padding(map) : 40, maxZoom: 17.2, duration: 500 });
          }
        } catch (error) {
          if (!active) return;
          setLayers([
            { id: "reports", label: labels.reports, geometry_type: "Point", feature_count: 0, is_synthetic: false, tile_url: null },
            { id: "clipped", label: labels.clipped, geometry_type: "MultiLineString", feature_count: staticData[0].features.length, is_synthetic: false },
            { id: "green_sports", label: labels.green_sports, geometry_type: "Polygon", feature_count: staticData[1].features.length, is_synthetic: false },
          ]);
          setDataStatus("Chưa có dữ liệu Facility");
          setDataError(errorText(error));
        }
      } catch (error) {
        if (active) { setDataStatus("Không tải được bản đồ"); setDataError(errorText(error)); }
      }
    }

    void initialize();
    return () => { active = false; map?.remove(); mapRef.current = null; selectedRef.current = null; };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      const query = search.trim() ? `?q=${encodeURIComponent(search.trim())}&limit=200` : "?limit=200";
      void requestJson<FacilityCollection>(`/api/v1/buildings${query}`)
        .then((result) => { setBuildings(result.features); setDataStatus(`${result.pagination.total} tòa nhà trong bộ dữ liệu đang publish`); setDataError(null); })
        .catch((error) => setDataError(errorText(error)));
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  function selectBuilding(feature: CampusFeature) {
    const map = mapRef.current;
    if (!map) return;
    if (selectedRef.current) map.setFeatureState(selectedRef.current, { selected: false });
    const id = String(feature.id ?? feature.properties?.id ?? "");
    const identifier = { source: "buildings", sourceLayer: "buildings", id };
    selectedRef.current = identifier;
    map.setFeatureState(identifier, { selected: true });
      void chooseFeature(feature, map, "buildings");
  }

  function toggleLayer(id: LayerId) { setVisible((current) => ({ ...current, [id]: !current[id] })); }
  function showCampus() {
    const map = mapRef.current;
    const bounds = metaRef.current?.campus.bounds;
    if (!map) return;
    map.fitBounds(bounds ? [[bounds[0], bounds[1]], [bounds[2], bounds[3]]] : fallbackBounds,
      { padding: padding(map), maxZoom: 17.2, duration: 500,
        pitch: mode === "floors" ? view25d.pitch : 0, bearing: mode === "floors" ? view25d.bearing : 0 });
  }

  return <main className="campus-app">
    <header className="campus-topbar">
      <div className="campus-brand"><span className="campus-brand-mark" aria-hidden="true">P</span><div><p className="campus-brand-name">PHENMAP</p><p className="campus-brand-caption">ĐẠI HỌC PHENIKAA</p></div></div>
      <div className="campus-heading"><p className="campus-eyebrow">Bản đồ khuôn viên</p><h1>Đại học Phenikaa</h1></div>
      <div className="map-mode-switch" role="group" aria-label="Chế độ bản đồ">
        <button className={mode === "2d" ? "is-active" : ""} type="button" aria-pressed={mode === "2d"} onClick={() => setMode("2d")}>2D</button>
        <button className={mode === "raster" ? "is-active" : ""} type="button" aria-pressed={mode === "raster"} disabled={!rasterTileSets.length} onClick={() => setMode("raster")}>Ảnh 2.5D</button>
        <button className={mode === "floors" ? "is-active" : ""} type="button" aria-pressed={mode === "floors"} onClick={() => setMode("floors")}>Chọn tầng</button>
      </div>
      <a className="map-fit-button" href="/import/rooms">Nhập phòng</a>
    </header>
    <section className="campus-map-shell" aria-label="Bản đồ tương tác Đại học Phenikaa">
      <div className="campus-map-canvas" ref={container} />
      {!mapReady && <p className="map-loading" role="status">{dataStatus}</p>}
      <aside className="map-layers-panel" aria-label="Tìm kiếm và lớp bản đồ">
        {mode === "raster" && <div className="map-azimuths" role="group" aria-label="Hướng nhìn ảnh 2.5D">
          <span>Hướng ảnh</span>
          {rasterTileSets.map((tileSet) => <button type="button" key={tileSet.azimuth_deg}
            className={rasterAzimuth === tileSet.azimuth_deg ? "is-active" : ""}
            aria-pressed={rasterAzimuth === tileSet.azimuth_deg}
            onClick={() => setRasterAzimuth(tileSet.azimuth_deg)}>{tileSet.azimuth_deg}°</button>)}
        </div>}
        <label className="map-search"><span aria-hidden="true">⌕</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tìm tòa nhà…" aria-label="Tìm tòa nhà" /></label>
        <div className="map-panel-heading"><div><p className="campus-eyebrow">Dữ liệu không gian</p><h2>Lớp bản đồ</h2></div><button className="map-fit-button" type="button" onClick={showCampus}>Toàn khuôn viên</button></div>
        <div className="map-layer-list">
          {layers.map((layer) => <label className="map-layer-row" key={layer.id}>
            <input type="checkbox" checked={visible[layer.id]} onChange={() => toggleLayer(layer.id)} aria-label={`Hiện lớp ${layer.label}`} />
            <span className="map-layer-swatch" style={{ "--layer-color": layerColors[layer.id] } as CSSProperties} />
            <span className="map-layer-name">{layer.label}{layer.is_synthetic ? " · có dữ liệu tổng hợp" : ""}</span>
            <span className="map-layer-count">{layer.feature_count}</span>
          </label>)}
        </div>
        <p className="map-layer-note">{dataStatus}</p>
        {!rasterTileSets.length && <p className="map-layer-note">Chưa có ảnh nghiêng 2.5D được xuất bản.</p>}
        <p className="map-layer-note">Mức báo cáo: <span style={{ color: "#3b82f6" }}>LOW</span> · <span style={{ color: "#f59e0b" }}>MEDIUM</span> · <span style={{ color: "#ea580c" }}>HIGH</span> · <span style={{ color: "#dc2626" }}>CRITICAL</span></p>
      </aside>
      <aside className={`map-buildings-panel${selected ? " has-selection" : ""}`} aria-label="Danh sách tòa nhà">
        <div className="map-buildings-heading"><div><p className="campus-eyebrow">Chọn đối tượng</p><h2>Tòa nhà</h2></div><span className="map-buildings-count">{filteredBuildings.length}</span>
          <button className="map-fit-button" type="button" onClick={() => setEditorOpen(true)}>Quản lý</button></div>
        {selected && <div className="map-selection-detail" aria-live="polite">
          <button className="map-feature-close" type="button" onClick={() => { if (selectedRef.current) mapRef.current?.setFeatureState(selectedRef.current, { selected: false }); selectedRef.current = null; setSelected(null); setFloors([]); setSelectedFloor(null); }} aria-label="Bỏ chọn">×</button>
          <p className="campus-eyebrow">{labels[selected.layerId]}{selected.isSynthetic ? " · DỮ LIỆU TỔNG HỢP" : ""}</p><h3>{selected.title}</h3><p>{selected.subtitle}</p><span>{selected.coordinates}</span>
          {floors.length > 0 && <div className="map-floor-panel">
            <div className="map-floor-stack" role="group" aria-label="Chọn tầng">
              <button type="button" className={selectedFloor == null ? "is-active" : ""} onClick={() => setSelectedFloor(null)}>Tất cả các tầng</button>
              {[...floors].sort((a, b) => b.floor_number - a.floor_number).map((floor) =>
                <button type="button" key={floor.id} className={selectedFloor === floor.floor_number ? "is-active" : ""}
                  aria-pressed={selectedFloor === floor.floor_number} onClick={() => { setMode("floors"); setSelectedFloor(floor.floor_number); }}>
                  <span>Tầng {floor.floor_number}</span><small>{floor.space_count === 0
                    ? "Chưa có dữ liệu khu vực"
                    : `${floor.space_count} khu vực · ${floor.space_types.map((type) => spaceTypeLabels[type] ?? type).join(", ")}${floor.spaces_synthetic ? " · tổng hợp" : ""}`}</small>
                </button>)}
            </div>
            {mode === "floors" && <>
              <label className="map-explode">Tách tầng <output>{explode.toFixed(1)} m</output>
                <input type="range" min={0} max={8} step={0.5} value={explode} onChange={(event) => setExplode(Number(event.target.value))} />
              </label>
              <label className="map-cutaway"><input type="checkbox" checked={cutaway} disabled={selectedFloor == null}
                onChange={(event) => setCutaway(event.target.checked)} /> Cắt bỏ các tầng trên tầng đã chọn</label>
            </>}
          </div>}
          {Array.isArray(selected.details?.quality_flags) ? <p>{selected.details.quality_flags.join(", ")}</p> : null}
          {selected.layerId === "rooms" && <div className="map-room-panel">
            {selected.detailError && <p className="map-room-error" role="alert">Không tải được chi tiết phòng: {selected.detailError}</p>}
            <p>{text(selectedDetails.room_type_name) ?? text(selectedDetails.room_type)} · {text(selectedDetails.building_code)} · tầng {String(selectedDetails.floor_level ?? "—")}</p>
            <p>Sức chứa: {selectedDetails.capacity == null ? "—" : String(selectedDetails.capacity)} · Trạng thái: {text(selectedDetails.status) ?? "—"}</p>
            {text(selectedDetails.position_note) && <p>Ghi chú vị trí: {String(selectedDetails.position_note)}</p>}
            <p>{String(selectedDetails.asset_count ?? 0)} tài sản · {String(selectedDetails.report_count ?? 0)} tham chiếu báo cáo</p>
            {Array.isArray(selectedDetails.groups) && selectedDetails.groups.map((group, index) => {
              const item = group as { id?: string; kind?: string; members?: { code?: string }[] };
              return <p key={item.id ?? index}>Nhóm {item.kind}: {item.members?.map((member) => member.code).filter(Boolean).join(", ")}</p>;
            })}
            {Object.keys(selectedRoomAttributes).length > 0 && <details><summary>Thuộc tính</summary><pre>{JSON.stringify(selectedRoomAttributes, null, 2)}</pre></details>}
            {text(selectedDetails.floor_id) && <a className="map-room-editor-link" href={`/editor/floors/${encodeURIComponent(String(selectedDetails.floor_id))}?room=${encodeURIComponent(selected.id)}`}>Mở Floor Editor</a>}
          </div>}
        </div>}
        <div className="map-building-list">
          {filteredBuildings.map((feature) => {
            const id = String(feature.id ?? feature.properties?.id);
            const code = text(feature.properties?.code) ?? "—";
            return <button className={`map-building-row${selected?.id === id ? " is-selected" : ""}`} type="button" key={id} onClick={() => selectBuilding(feature)}>
              <span className="map-building-code">{code.slice(0, 4)}</span><span className="map-building-name">{text(feature.properties?.name) ?? code}</span><span className="map-building-arrow" aria-hidden="true">›</span>
            </button>;
          })}
          {filteredBuildings.length === 0 && <p className="map-no-results">{dataError ?? (search ? "Không tìm thấy tòa nhà phù hợp." : "Chưa có tòa nhà trong dataset đang publish.")}</p>}
        </div>
      </aside>
      {editorOpen && mapReady && editorMap && <FacilityEditorPanel map={editorMap} onClose={() => setEditorOpen(false)} />}
      {dataError && <p className="map-error" role="alert">{dataError}</p>}
      <div className="map-attribution">Nguồn: dữ liệu khuôn viên Phenikaa · WGS 84</div>
    </section>
  </main>;
}
