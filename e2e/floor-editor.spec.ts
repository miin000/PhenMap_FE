import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

type Room = {
  room_id: string; code: string; room_type: string; name: string; capacity: number | null;
  position_note: string | null; state: "placed" | "unplaced" | "deleted"; is_new?: boolean;
  attributes?: Record<string, unknown>;
  confirm_delete?: boolean; x?: number | null; y?: number | null; width_m?: number | null; depth_m?: number | null;
};
type Layout = {
  floor: { id: string; building_id: string; building_code: string; level: number };
  config: { room_depth_m: number | null; move_axis: "x" | "y" | "both"; grid_m: number; snap_threshold_px: number; min_room_gap_m: number; allow_shared_wall: boolean };
  layout_version: number; rooms: Room[];
  room_types: { code: string; color: string; fixed_depth: boolean; width_resizable: boolean; min_width_m: number | null; max_width_m: number | null }[];
  groups: { id: string; kind: "adjacent" | "connected" | "other"; source_notation?: string | null; members: { room_id: string; sort_order: number }[] }[];
};
type GroupPayload = { id: string; kind: "adjacent" | "connected" | "other"; members: string[]; source_notation?: string | null; is_new?: boolean; deleted?: boolean };
type RoomType = { id: string; code: string; name: string; color: string; fixed_depth: boolean; width_resizable: boolean; min_width_m: number | null; max_width_m: number | null; has_capacity: boolean; sort_order: number };
type Building = { id: string; code: string; floors: { id: string; level: number }[] };

const apiBase = (process.env.FLOOR_E2E_API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const token = process.env.FLOOR_EDITOR_TEST_TOKEN ?? "";
let api: APIRequestContext | undefined;
let floorId = "";
let buildingId = "";
let testCode = "";
let originalConfig: Layout["config"] | undefined;
let original102: Room | undefined;

function headers() { return { Authorization: `Bearer ${token}` }; }

async function apiJson<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  if (!api) throw new Error("Playwright API fixture is not initialized.");
  const response = await api.fetch(`${apiBase}${path}`, {
    method, headers: headers(), ...(data === undefined ? {} : { data }),
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok()) throw new Error(`${method} ${path} returned ${response.status()}: ${JSON.stringify(body)}`);
  return body as T;
}

async function getLayout(): Promise<Layout> {
  return apiJson<Layout>(`/api/editor/floors/${encodeURIComponent(floorId)}/layout`);
}

async function publishSnapshot(layout: Layout, rooms: Room[], groups?: GroupPayload[]) {
  const draft = await apiJson<{ id: string }>(`/api/editor/floors/${encodeURIComponent(floorId)}/change-sets`, "POST", {
    expected_version: layout.layout_version, rooms, ...(groups ? { groups } : {}),
  });
  const validation = await apiJson<{ valid: boolean; issues: { code: string; message: string }[] }>(
    `/api/editor/floor-layout/change-sets/${encodeURIComponent(draft.id)}/validate`, "POST", {},
  );
  if (!validation.valid) throw new Error(`Server rejected the E2E fixture: ${JSON.stringify(validation.issues)}`);
  await apiJson(`/api/editor/floor-layout/change-sets/${encodeURIComponent(draft.id)}/publish`, "POST", {});
}

test.beforeAll(async () => {
  if (!token) throw new Error("Set FLOOR_EDITOR_TEST_TOKEN to an Admin JWT issued by the running Compose API.");
  api = await request.newContext();
  const { buildings } = await apiJson<{ buildings: Building[] }>("/api/editor/buildings");
  const building = buildings.find((item) => item.code === "A2");
  const floor = building?.floors.find((item) => item.level === 1);
  if (!building || !floor) throw new Error("The seeded A2 floor 1 was not found.");
  buildingId = building.id; floorId = floor.id;
  let layout = await getLayout();
  originalConfig = { ...layout.config };
  original102 = layout.rooms.find((room) => room.code === "102");
  if (!original102) throw new Error("Room 102 is required by the Floor Editor acceptance fixture.");
  const otherPlaced = layout.rooms.filter((room) => room.state === "placed" && room.room_id !== original102!.room_id);
  if (otherPlaced.length) throw new Error(`A2 floor 1 has other placed rooms; refusing to move acceptance fixture room 102 over them (${otherPlaced.length}).`);

  await apiJson(`/api/editor/buildings/${encodeURIComponent(buildingId)}/layout-config`, "PATCH", {
    ...layout.config, room_depth_m: 6, move_axis: "both", grid_m: 0.5, snap_threshold_px: 8,
    min_room_gap_m: 0, allow_shared_wall: true,
  });
  layout = await getLayout();
  const baseline = layout.rooms.map((room) => room.room_id === original102!.room_id ? {
    ...room, state: "placed" as const, x: 10, y: 10, width_m: 4, depth_m: 6,
  } : room);
  await publishSnapshot(layout, baseline);
  testCode = `E4-HT-${Date.now()}`;
});

test.afterAll(async () => {
  if (!api || !floorId) return;
  try {
    const layout = await getLayout();
    const restored = layout.rooms.map((room) => {
      if (room.code === testCode) return { ...room, state: "deleted" as const, confirm_delete: true };
      if (room.room_id === original102?.room_id && original102) return { ...room, ...original102 };
      return room;
    });
    if (restored.some((room) => room.code === testCode) || (original102 && JSON.stringify(restored.find((room) => room.room_id === original102!.room_id)) !== JSON.stringify(layout.rooms.find((room) => room.room_id === original102!.room_id)))) {
      await publishSnapshot(layout, restored);
    }
  } catch (error) {
    console.error("Floor Editor E2E room cleanup failed:", error instanceof Error ? error.message : String(error));
  }
  try {
    if (originalConfig && buildingId) {
      await apiJson(`/api/editor/buildings/${encodeURIComponent(buildingId)}/layout-config`, "PATCH", originalConfig);
    }
  } catch (error) {
    console.error("Floor Editor E2E building-config cleanup failed:", error instanceof Error ? error.message : String(error));
  }
  await api.dispose();
});

async function screenPoint(page: Page, localX: number, localY: number) {
  return page.getByTestId("floor-canvas").evaluate((element, point) => {
    const svg = element as SVGSVGElement;
    const local = svg.createSVGPoint(); local.x = point.x; local.y = -point.y;
    const screen = local.matrixTransform(svg.getScreenCTM()!);
    return { x: screen.x, y: screen.y };
  }, { x: localX, y: localY });
}

async function readRoomRect(page: Page, code: string) {
  const rect = page.locator(`g[data-room-code="${code}"] rect`).first();
  const [x, y, width, height] = await Promise.all(["x", "y", "width", "height"].map((key) => rect.getAttribute(key)));
  return { x: Number(x), y: Number(y), width: Number(width), height: Number(height), localY: -Number(y) - Number(height) };
}

test("A2 tầng 1: thêm HT, kẹp biên, giới hạn resize, chặn chồng phòng 102 và publish lên MapLibre", async ({ page }) => {
  await page.goto(`/editor/floors/${encodeURIComponent(floorId)}`);
  await page.getByLabel("JWT phiên chỉnh sửa").fill(token);
  await page.getByRole("button", { name: "Mở Floor Editor" }).click();
  await expect(page.getByRole("heading", { name: /A2/ })).toBeVisible();
  await expect(page.locator(".floor-editor-header")).toContainText("6 m");

  await page.getByLabel("Mã phòng", { exact: true }).fill(testCode);
  await page.getByLabel("Loại phòng").selectOption("HT");
  await page.getByLabel("Chiều rộng phòng (m)").fill("4");
  await page.getByRole("button", { name: "Tạo phòng chưa đặt" }).click();
  await expect(page.getByRole("heading", { name: "Chưa đặt (5)" })).toBeVisible();
  const canvas = page.getByTestId("floor-canvas");
  await canvas.scrollIntoViewIfNeeded();
  const initial = await screenPoint(page, 2, 2);
  await page.mouse.click(initial.x, initial.y);
  const roomGroup = page.locator(`g[data-room-code="${testCode}"]`);
  await expect(roomGroup).toBeVisible();
  await expect(roomGroup.locator("rect").first()).toHaveAttribute("height", "6");

  const nameInput = page.getByTestId("floor-room-name");
  const originalName = await nameInput.inputValue();
  const historyText = "0123456789".repeat(5);
  await nameInput.focus(); await nameInput.press("End"); await nameInput.pressSequentially(historyText);
  const undoButton = page.getByTestId("floor-undo");
  const historyDepth = Number((await undoButton.innerText()).match(/\((\d+)\)/)?.[1] ?? 0);
  expect(historyDepth).toBeGreaterThanOrEqual(50);
  for (let step = 0; step < 50; step += 1) await page.keyboard.press("Control+z");
  await expect(nameInput).toHaveValue(originalName);
  for (let step = 0; step < 50; step += 1) await page.keyboard.press("Control+y");
  await expect(nameInput).toHaveValue(`${originalName}${historyText}`);
  for (let step = 0; step < 50; step += 1) await page.keyboard.press("Control+z");
  await expect(nameInput).toHaveValue(originalName);

  const resizeHandle = page.getByTestId(`resize-handle-${testCode}`);
  const handleBox = await resizeHandle.boundingBox();
  expect(handleBox).not.toBeNull();
  await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox!.x + handleBox!.width / 2 + 600, handleBox!.y + handleBox!.height / 2, { steps: 10 });
  await page.mouse.up();
  let rect = await readRoomRect(page, testCode);
  expect(rect.width).toBe(6);
  expect(rect.height).toBe(6);

  const canvasBox = await canvas.boundingBox();
  const centerBefore = await screenPoint(page, rect.x + rect.width / 2, rect.localY + rect.height / 2);
  expect(canvasBox).not.toBeNull();
  await page.mouse.move(centerBefore.x, centerBefore.y); await page.mouse.down();
  await page.mouse.move(canvasBox!.x + canvasBox!.width - 2, canvasBox!.y + canvasBox!.height - 2, { steps: 12 }); await page.mouse.up();
  rect = await readRoomRect(page, testCode);
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(40.01);
  expect(rect.localY).toBeGreaterThanOrEqual(0);
  expect(rect.localY + rect.height).toBeLessThanOrEqual(30.01);

  const outsideCenter = await screenPoint(page, rect.x + rect.width / 2, rect.localY + rect.height / 2);
  const overlapTarget = await screenPoint(page, 12, 13);
  await page.mouse.move(outsideCenter.x, outsideCenter.y); await page.mouse.down();
  await page.mouse.move(overlapTarget.x, overlapTarget.y, { steps: 12 }); await page.mouse.up();
  await expect(page.locator(".floor-editor-message")).toContainText(/chồng/);
  const afterRejectedOverlap = await readRoomRect(page, testCode);
  expect(afterRejectedOverlap.x).toBe(rect.x);
  expect(afterRejectedOverlap.localY).toBe(rect.localY);

  const serverLayout = await getLayout();
  const maliciousRoom: Room = {
    room_id: crypto.randomUUID(), code: testCode, name: testCode, room_type: "HT", capacity: null,
    position_note: null, state: "placed", is_new: true, x: 10, y: 10, width_m: 6, depth_m: 6,
  };
  const invalidDraft = await apiJson<{ id: string }>(`/api/editor/floors/${encodeURIComponent(floorId)}/change-sets`, "POST", {
    expected_version: serverLayout.layout_version, rooms: [...serverLayout.rooms, maliciousRoom],
  });
  const serverValidation = await apiJson<{ valid: boolean; issues: { code: string }[] }>(
    `/api/editor/floor-layout/change-sets/${encodeURIComponent(invalidDraft.id)}/validate`, "POST", {},
  );
  expect(serverValidation.valid).toBe(false);
  expect(serverValidation.issues.some((issue) => issue.code === "ROOMS_OVERLAP")).toBe(true);
  const rejectedPublish = await api!.post(`${apiBase}/api/editor/floor-layout/change-sets/${encodeURIComponent(invalidDraft.id)}/publish`, { headers: headers(), data: {} });
  expect(rejectedPublish.status()).toBe(409);
  await apiJson(`/api/editor/floor-layout/change-sets/${encodeURIComponent(invalidDraft.id)}`, "DELETE");

  const invalidDepthRoom: Room = { ...maliciousRoom, room_id: crypto.randomUUID(), code: `${testCode}-DEPTH`, x: 20, y: 5, width_m: 4, depth_m: 5 };
  const invalidDepthDraft = await apiJson<{ id: string }>(`/api/editor/floors/${encodeURIComponent(floorId)}/change-sets`, "POST", {
    expected_version: serverLayout.layout_version, rooms: [...serverLayout.rooms, invalidDepthRoom],
  });
  const depthValidation = await apiJson<{ valid: boolean; issues: { code: string }[] }>(
    `/api/editor/floor-layout/change-sets/${encodeURIComponent(invalidDepthDraft.id)}/validate`, "POST", {},
  );
  expect(depthValidation.valid).toBe(false);
  expect(depthValidation.issues.some((issue) => issue.code === "ROOM_DEPTH_FIXED")).toBe(true);
  await apiJson(`/api/editor/floor-layout/change-sets/${encodeURIComponent(invalidDepthDraft.id)}`, "DELETE");

  const freeTarget = await screenPoint(page, 13, 23);
  await page.mouse.move(outsideCenter.x, outsideCenter.y); await page.mouse.down();
  await page.mouse.move(freeTarget.x, freeTarget.y, { steps: 12 }); await page.mouse.up();
  const publishResponse = page.waitForResponse((response) => response.url().includes("/api/editor/floor-layout/change-sets/")
    && response.url().endsWith("/publish") && response.request().method() === "POST");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  expect((await publishResponse).ok()).toBe(true);

  const saved = await getLayout();
  const savedRoom = saved.rooms.find((room) => room.code === testCode);
  expect(savedRoom).toMatchObject({ state: "placed", depth_m: 6, width_m: 6 });
  const layers = await apiJson<{ id: string; feature_count: number }[]>("/api/v1/map/layers");
  expect(layers.find((layer) => layer.id === "rooms")?.feature_count).toBeGreaterThan(0);

  page.on("response", (response) => { if (response.url().includes("/api/v1/tiles/rooms/")) console.log("Room tile:", response.status(), response.url()); });
  page.on("console", (message) => { if (message.type() === "error") console.log("Browser error:", message.text()); });
  await page.getByRole("link", { name: "Xem trên bản đồ" }).click();
  await page.getByLabel("Tìm tòa nhà").fill("A2");
  await page.locator(".map-building-row").filter({ hasText: "A2" }).first().click();
  await expect(page.locator(".campus-map-canvas")).toHaveAttribute("data-room-feature-count", /[1-9]/, { timeout: 20_000 });
});

test("E5: room type rules and adjacency edits preserve room codes", async ({ page }) => {
  const before = await getLayout();
  const codeList = before.rooms.map((room) => room.code).sort();
  const roomTypes = await apiJson<{ room_types: RoomType[] }>("/api/editor/room-types");
  const originalHt = roomTypes.room_types.find((type) => type.code === "HT");
  if (!originalHt) throw new Error("HT room type is required for the E5 validation test.");
  let changedType = false;
  let groupPublished = false;
  const groupId = crypto.randomUUID();
  try {
    await page.goto(`/editor/floors/${encodeURIComponent(floorId)}?room=${encodeURIComponent(before.rooms.find((room) => room.code === testCode)?.room_id ?? "")}`);
    await page.getByLabel("JWT phiÃªn chá»‰nh sá»­a").fill(token);
    await page.getByRole("button", { name: "Má»Ÿ Floor Editor" }).click();
    await page.getByRole("button", { name: "Quản lý", exact: true }).click();
    const htRow = page.locator(".floor-editor-room-type-list > div").filter({ hasText: "HT ·" }).first();
    await htRow.getByRole("button", { name: "Sửa" }).click();
    changedType = true;
    await page.locator(".floor-editor-room-type-form input[type=color]").fill("#4a90e2");
    await page.getByRole("button", { name: "Lưu loại phòng" }).click();
    await expect(page.locator(`g[data-room-code="${testCode}"] rect`).first()).toHaveAttribute("fill", "#4a90e2");

    const typeUpdate = await apiJson<RoomType & { dataset_version: string | null }>(
      `/api/editor/room-types/${encodeURIComponent(originalHt.id)}`, "PATCH", {
        ...originalHt, color: "#4a90e2", width_resizable: true, min_width_m: 3, max_width_m: 5,
      },
    );
    changedType = true;
    expect(typeUpdate.dataset_version).toBeTruthy();
    const updatedLayout = await getLayout();
    expect(updatedLayout.room_types.find((type) => type.code === "HT")).toMatchObject({ width_resizable: true, min_width_m: 3, max_width_m: 5, color: "#4a90e2" });
    const invalidRoom: Room = {
      room_id: crypto.randomUUID(), code: `E5-WIDTH-${Date.now()}`, room_type: "HT", name: "E5 width rule",
      capacity: null, position_note: null, attributes: {}, state: "placed", is_new: true, x: 0, y: 0, width_m: 2, depth_m: 6,
    };
    const invalidDraft = await apiJson<{ id: string }>(`/api/editor/floors/${encodeURIComponent(floorId)}/change-sets`, "POST", {
      expected_version: updatedLayout.layout_version, rooms: [...updatedLayout.rooms, invalidRoom],
    });
    const invalidValidation = await apiJson<{ valid: boolean; issues: { code: string }[] }>(
      `/api/editor/floor-layout/change-sets/${encodeURIComponent(invalidDraft.id)}/validate`, "POST", {},
    );
    expect(invalidValidation.valid).toBe(false);
    expect(invalidValidation.issues.some((issue) => issue.code === "ROOM_WIDTH_RANGE")).toBe(true);
    await apiJson(`/api/editor/floor-layout/change-sets/${encodeURIComponent(invalidDraft.id)}`, "DELETE");

    await apiJson(`/api/editor/room-types/${encodeURIComponent(originalHt.id)}`, "PATCH", originalHt);
    changedType = false;
    const latest = await getLayout();
    const candidateRooms = latest.rooms.filter((room) => room.state !== "deleted");
    let pair: [Room, Room] | undefined;
    for (const left of candidateRooms) {
      const right = candidateRooms.find((room) => room.room_id !== left.room_id
        && !latest.groups.some((group) => group.members.some((member) => member.room_id === left.room_id)
          && group.members.some((member) => member.room_id === room.room_id)));
      if (right) { pair = [left, right]; break; }
    }
    if (!pair) throw new Error("A2 floor 1 needs two rooms that are not already in the same adjacency group.");
    const groups: GroupPayload[] = latest.groups.map((group) => ({
      id: group.id, kind: group.kind, source_notation: group.source_notation,
      members: group.members.map((member) => member.room_id),
    }));
    groups.push({ id: groupId, kind: "adjacent", members: pair.map((room) => room.room_id), is_new: true });
    await publishSnapshot(latest, latest.rooms, groups);
    groupPublished = true;
    const afterGroup = await getLayout();
    expect(afterGroup.rooms.map((room) => room.code).sort()).toEqual(codeList);
    expect(afterGroup.groups.some((group) => group.id === groupId)).toBe(true);
    const roomDetail = await apiJson<{ groups: { members: { code: string }[] }[] }>(`/api/v1/rooms/${encodeURIComponent(pair[0].room_id)}`);
    expect(roomDetail.groups.some((group) => pair!.every((room) => group.members.some((member) => member.code === room.code)))).toBe(true);
  } finally {
    if (groupPublished) {
      const current = await getLayout();
      const groups: GroupPayload[] = current.groups.map((group) => ({
        id: group.id, kind: group.kind, source_notation: group.source_notation,
        members: group.members.map((member) => member.room_id), ...(group.id === groupId ? { deleted: true } : {}),
      }));
      await publishSnapshot(current, current.rooms, groups);
    }
    if (changedType) await apiJson(`/api/editor/room-types/${encodeURIComponent(originalHt.id)}`, "PATCH", originalHt);
  }
});
