import assert from "node:assert/strict";
import test from "node:test";
import { displaceForView } from "../src/app/map-displacement.mjs";

const origin = [105.74755, 20.96155];
const distance = (a, b) => {
  const toRad = (value) => (value * Math.PI) / 180;
  const dx = toRad(b[0] - a[0]) * 6_378_137 * Math.cos(toRad((a[1] + b[1]) / 2));
  const dy = toRad(b[1] - a[1]) * 6_378_137;
  return Math.hypot(dx, dy);
};

test("ground-level reports keep their unshifted coordinate", () => {
  assert.deepEqual(displaceForView(origin, 0, 270, 45), origin);
});

test("a 45-degree north view shifts an elevated marker north by its height", () => {
  const result = displaceForView(origin, 118, 0, 45);
  assert.ok(Math.abs(result[0] - origin[0]) < 1e-9);
  assert.ok(result[1] > origin[1]);
  assert.ok(Math.abs(distance(origin, result) - 118) < 0.02);
});

test("the eight view bearings displace the marker in the matching compass direction", () => {
  for (let theta = 0; theta < 360; theta += 45) {
    const result = displaceForView(origin, 30, theta, 45);
    const east = (result[0] - origin[0]) * 6_378_137 * Math.cos((origin[1] * Math.PI) / 180) * (Math.PI / 180);
    const north = (result[1] - origin[1]) * 6_378_137 * (Math.PI / 180);
    const expectedEast = 30 * Math.sin((theta * Math.PI) / 180);
    const expectedNorth = 30 * Math.cos((theta * Math.PI) / 180);
    assert.ok(Math.abs(east - expectedEast) < 0.02, `east offset at ${theta}°`);
    assert.ok(Math.abs(north - expectedNorth) < 0.02, `north offset at ${theta}°`);
  }
});

test("rejects invalid height and camera angles", () => {
  assert.throws(() => displaceForView(origin, -1, 0, 45), RangeError);
  assert.throws(() => displaceForView(origin, 1, 0, 0), RangeError);
  assert.throws(() => displaceForView(origin, 1, 0, 90), RangeError);
});
