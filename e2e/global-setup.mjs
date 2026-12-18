import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFile, unlink, writeFile } from "node:fs/promises";

const require = createRequire(import.meta.url);
const { Client } = require("../../api/node_modules/pg");
const fixturePath = path.join(tmpdir(), "phenmap-floor-editor-e2e-fixture.json");

export default async function globalSetup() {
  try { await readFile(fixturePath); throw new Error("A prior Floor Editor E2E fixture still exists; restore it before running again."); }
  catch (error) { if (error?.code !== "ENOENT") throw error; }
  const client = new Client({ connectionString: process.env.FLOOR_E2E_DATABASE_URL ?? "postgres://phenmap:phenmap_local@127.0.0.1:5432/phenmap" });
  await client.connect();
  let roomType;
  try {
    const result = await client.query("SELECT width_resizable,min_width_m,max_width_m FROM facility.room_type WHERE code='HT'");
    if (!result.rowCount) throw new Error("The seeded HT room type is unavailable.");
    roomType = result.rows[0];
    const buildingResult = await client.query("SELECT id FROM facility.building WHERE code='A2' AND status='active'");
    if (!buildingResult.rowCount) throw new Error("The seeded A2 building is unavailable.");
    const buildingId = buildingResult.rows[0].id;
    const configResult = await client.query(`SELECT room_depth_m,move_axis,grid_m,snap_threshold_px,min_room_gap_m,allow_shared_wall,allow_overlap
      FROM facility.building_layout_config WHERE building_id=$1`, [buildingId]);
    const fixture = {
      roomType,
      buildingId,
      buildingConfig: configResult.rows[0] ?? null,
      startedAt: new Date().toISOString(),
    };
    await writeFile(fixturePath, JSON.stringify(fixture), { encoding: "utf8", flag: "wx" });
    await client.query("UPDATE facility.room_type SET width_resizable=true,min_width_m=2,max_width_m=6 WHERE code='HT'");
  } catch (error) {
    if (roomType) await client.query("UPDATE facility.room_type SET width_resizable=$1,min_width_m=$2,max_width_m=$3 WHERE code='HT'",
      [roomType.width_resizable, roomType.min_width_m, roomType.max_width_m]).catch(() => undefined);
    await unlink(fixturePath).catch(() => undefined);
    throw error;
  } finally { await client.end(); }
}
