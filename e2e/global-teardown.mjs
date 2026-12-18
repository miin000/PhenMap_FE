import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFile, unlink } from "node:fs/promises";

const require = createRequire(import.meta.url);
const { Client } = require("../../api/node_modules/pg");
const fixturePath = path.join(tmpdir(), "phenmap-floor-editor-e2e-fixture.json");

export default async function globalTeardown() {
  let fixture;
  try { fixture = JSON.parse(await readFile(fixturePath, "utf8")); }
  catch (error) { if (error?.code === "ENOENT") return; throw error; }
  const client = new Client({ connectionString: process.env.FLOOR_E2E_DATABASE_URL ?? "postgres://phenmap:phenmap_local@127.0.0.1:5432/phenmap" });
  await client.connect();
  try {
    await client.query("UPDATE facility.room_type SET width_resizable=$1,min_width_m=$2,max_width_m=$3 WHERE code='HT'",
      [fixture.roomType.width_resizable, fixture.roomType.min_width_m, fixture.roomType.max_width_m]);
    if (fixture.buildingConfig) {
      const config = fixture.buildingConfig;
      await client.query(`INSERT INTO facility.building_layout_config(
          building_id,room_depth_m,move_axis,grid_m,snap_threshold_px,min_room_gap_m,allow_shared_wall,allow_overlap
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(building_id) DO UPDATE SET room_depth_m=EXCLUDED.room_depth_m,move_axis=EXCLUDED.move_axis,
          grid_m=EXCLUDED.grid_m,snap_threshold_px=EXCLUDED.snap_threshold_px,min_room_gap_m=EXCLUDED.min_room_gap_m,
          allow_shared_wall=EXCLUDED.allow_shared_wall,allow_overlap=EXCLUDED.allow_overlap,updated_at=now()`, [
        fixture.buildingId, config.room_depth_m, config.move_axis, config.grid_m,
        config.snap_threshold_px, config.min_room_gap_m, config.allow_shared_wall, config.allow_overlap,
      ]);
    } else {
      await client.query("DELETE FROM facility.building_layout_config WHERE building_id=$1", [fixture.buildingId]);
    }
    await client.query(`UPDATE facility.change_set SET status='discarded'
      WHERE created_by='E4Playwright' AND status='draft' AND created_at >= $1`, [fixture.startedAt]);
  } finally { await client.end(); }
  await unlink(fixturePath);
}
