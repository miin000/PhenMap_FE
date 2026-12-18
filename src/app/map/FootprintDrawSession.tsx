"use client";

import type { Feature, Geometry, Polygon, MultiPolygon } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect } from "react";
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode, TerraDrawSessionUndoRedo } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";

type DrawFeature = Feature<Polygon, Record<string, string | number | boolean | null>>;

export function FootprintDrawSession({
  map,
  initialGeometry,
  drawing,
  onGeometry,
}: {
  map: MapLibreMap;
  initialGeometry?: Geometry | null;
  drawing: boolean;
  onGeometry: (geometry: Polygon | MultiPolygon) => void;
}) {
  useEffect(() => {
    const draw = new TerraDraw({
      adapter: new TerraDrawMapLibreGLAdapter({ map }),
      modes: [
        new TerraDrawPolygonMode({
          modeName: "polygon",
          validation: (feature) => feature.geometry.type === "Polygon"
            ? { valid: true }
            : { valid: false, reason: "Footprint phải là Polygon." },
          styles: {
            fillColor: "#2f5bff", fillOpacity: 0.2,
            outlineColor: "#163ed1", outlineOpacity: 1, outlineWidth: 3,
            closingPointColor: "#163ed1", closingPointWidth: 7,
          },
        }),
        new TerraDrawSelectMode({
          modeName: "select",
          flags: { polygon: { feature: { draggable: true, coordinates: { draggable: true, midpoints: { draggable: true } } } } },
        }),
      ],
      undoRedo: { sessionLevel: new TerraDrawSessionUndoRedo({ maxStackSize: 50 }) },
    });
    const changed = () => {
      const polygons = draw.getSnapshot().filter((item): item is Feature<Polygon, Record<string, string | number | boolean | null>> =>
        item.geometry.type === "Polygon");
      if (polygons.length === 1) onGeometry(polygons[0]!.geometry);
      else if (polygons.length > 1) onGeometry({ type: "MultiPolygon", coordinates: polygons.map((feature) => feature.geometry.coordinates) });
    };
    draw.on("finish", changed);
    draw.on("change", changed);
    draw.start();
    const initial = initialGeometry;
    if (!drawing && (initial?.type === "Polygon" || initial?.type === "MultiPolygon")) {
      const sourcePolygons = initial.type === "Polygon" ? [initial.coordinates] : initial.coordinates;
      const added = draw.addFeatures(sourcePolygons.map((coordinates, index) => ({
        type: "Feature" as const, id: `building-footprint-${index}`,
        properties: { mode: "polygon" }, geometry: { type: "Polygon" as const, coordinates },
      } as DrawFeature)));
      if (added.some((item) => !item.valid)) throw new Error("Terra Draw không thể nạp footprint hiện tại.");
      draw.setMode("select");
      changed();
    } else {
      draw.setMode(drawing ? "polygon" : "select");
    }
    return () => draw.stop();
  }, [map, initialGeometry, drawing, onGeometry]);

  return <p className="editor-draw-help">{drawing
    ? "Nhấp các đỉnh quanh tòa nhà, nhấp đỉnh đầu để khép kín footprint."
    : "Kéo footprint hoặc kéo các đỉnh để chỉnh hình. Dùng nút Vẽ lại nếu muốn tạo polygon mới."}</p>;
}
