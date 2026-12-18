import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const basemapDirectory = new URL("../public/basemap/", import.meta.url);

test("static road layer contains the internal road features", async () => {
  const data = JSON.parse(await readFile(new URL("clipped.geojson", basemapDirectory), "utf8"));
  assert.equal(data.type, "FeatureCollection");
  assert.equal(data.features.length, 47);
  assert.ok(data.features.every((feature) => feature.properties?._layer === "clipped"));
  assert.ok(data.features.every((feature) => ["LineString", "MultiLineString"].includes(feature.geometry?.type)));
});

test("static green and sports layer contains valid polygon features", async () => {
  const data = JSON.parse(await readFile(new URL("green_sports.geojson", basemapDirectory), "utf8"));
  assert.equal(data.type, "FeatureCollection");
  assert.equal(data.features.length, 5);
  assert.ok(data.features.every((feature) => feature.properties?._layer === "green_sports"));
  assert.ok(data.features.every((feature) => ["Polygon", "MultiPolygon"].includes(feature.geometry?.type)));
});
