"use client";

import {
  clampRectToBoundary,
  fixedRoomDepth,
  isGridOrEdgeAligned,
  moveByAxis,
  rectWithinPolygon,
  resizeRoomWidth,
  roomOverlaps,
  snapPoint,
  type Boundary,
  type Point,
  type Rect,
} from "@webgis/layout-rules";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

type Room = {
  room_id: string;
  code: string;
  room_type: string;
  name: string;
  capacity: number | null;
  position_note: string | null;
  attributes: Record<string, unknown>;
  state: "placed" | "unplaced" | "deleted";
  is_new?: boolean;
  confirm_delete?: boolean;
  snap_disabled?: boolean;
  asset_count?: number;
  report_count?: number;
  x?: number | null;
  y?: number | null;
  width_m?: number | null;
  depth_m?: number | null;
};
type RoomType = { code: string; name: string; color: string; fixed_depth: boolean; width_resizable: boolean; min_width_m: number | null; max_width_m: number | null; has_capacity: boolean };
type RoomTypeRecord = RoomType & { id: string; sort_order: number };
type Group = { id: string; kind: "adjacent" | "connected" | "other"; members: string[]; source_notation?: string | null; is_new?: boolean; deleted?: boolean };
type Layout = {
  floor: { id: string; building_id: string; building_code: string; level: number; name: string; boundary: Boundary | null; floor_inside_footprint: boolean };
  config: { room_depth_m: number | null; move_axis: "x" | "y" | "both"; grid_m: number; snap_threshold_px: number; min_room_gap_m: number; allow_shared_wall: boolean };
  layout_version: number;
  dataset_version: string;
  room_types: RoomType[];
  rooms: Room[];
  groups: { id: string; kind: Group["kind"]; source_notation?: string | null; members: { room_id: string; sort_order: number }[] }[];
};
type Issue = { rule: string; code: string; message: string; room_id?: string; room_code?: string };
type Tool = "select" | "place";
type Drag = { roomId: string; kind: "move" | "resize"; start: Point; room: Room };
type Box = { start: Point; end: Point };
type ApiProblem = Error & { details?: Record<string, unknown>; status?: number };

const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const EMPTY_BOUNDARY: Boundary = [];
const cloneRooms = (rooms: Room[]) => rooms.map((room) => ({ ...room }));
const cloneGroups = (groups: Group[]) => groups.map((group) => ({ ...group, members: [...group.members] }));
const layoutGroups = (groups: Layout["groups"]): Group[] => groups.map((group) => ({
  id: group.id, kind: group.kind, source_notation: group.source_notation,
  members: group.members.map((member) => member.room_id),
}));

async function request<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const error = new Error(String(body.message ?? `API trả về HTTP ${response.status}.`)) as ApiProblem;
    error.status = response.status;
    error.details = body;
    throw error;
  }
  return body as T;
}

function rectOf(room: Room): Rect | null {
  if (room.state !== "placed" || room.x == null || room.y == null || room.width_m == null || room.depth_m == null) return null;
  return { x: room.x, y: room.y, width: room.width_m, height: room.depth_m };
}

function rectsOverlap(a: Rect, b: Rect) {
  return a.x < b.x + b.width - 0.0001 && a.x + a.width > b.x + 0.0001
    && a.y < b.y + b.height - 0.0001 && a.y + a.height > b.y + 0.0001;
}

function validateLocal(layout: Layout, rooms: Room[]): Issue[] {
  const issues: Issue[] = [];
  if (!layout.floor.boundary) issues.push({ rule: "R1", code: "FLOOR_BOUNDARY_MISSING", message: "Tầng chưa có ranh giới tọa độ mét." });
  if (!layout.floor.floor_inside_footprint) issues.push({ rule: "R11", code: "FLOOR_OUTSIDE_BUILDING", message: "Phạm vi tầng nằm ngoài footprint tòa nhà." });
  const placed = rooms.filter((room) => room.state === "placed");
  const codes = new Map<string, string>();
  for (const room of rooms.filter((item) => item.state !== "deleted")) {
    const key = room.code.trim().toLocaleUpperCase("en");
    if (codes.has(key)) issues.push({ rule: "R13", code: "DUPLICATE_ROOM_CODE", message: `Trùng mã phòng ${room.code}.`, room_id: room.room_id, room_code: room.code });
    codes.set(key, room.room_id);
  }
  for (const room of placed) {
    const rect = rectOf(room);
    if (!rect) continue;
    const type = layout.room_types.find((item) => item.code === room.room_type);
    if (!layout.floor.boundary || !rectWithinPolygon(rect, layout.floor.boundary, 0.01)) {
      issues.push({ rule: "R1", code: "ROOM_OUTSIDE_FLOOR", message: `${room.code}: phòng nằm ngoài ranh giới tầng.`, room_id: room.room_id, room_code: room.code });
    }
    if (type?.fixed_depth && layout.config.room_depth_m == null) {
      issues.push({ rule: "R2", code: "ROOM_DEPTH_NOT_CONFIGURED", message: `${room.code}: cần cấu hình room_depth_m đã đo.`, room_id: room.room_id, room_code: room.code });
    } else if (type?.fixed_depth && layout.config.room_depth_m != null && Math.abs(rect.height - layout.config.room_depth_m) > 0.001) {
      issues.push({ rule: "R2", code: "ROOM_DEPTH_FIXED", message: `${room.code}: chiều sâu phải bằng ${layout.config.room_depth_m} m.`, room_id: room.room_id, room_code: room.code });
    }
    const original = layout.rooms.find((item) => item.room_id === room.room_id && item.state === "placed");
    if (original && ((layout.config.move_axis === "x" && Math.abs((room.y ?? 0) - (original.y ?? 0)) > 0.001)
      || (layout.config.move_axis === "y" && Math.abs((room.x ?? 0) - (original.x ?? 0)) > 0.001))) {
      issues.push({ rule: "R3", code: "ROOM_MOVE_AXIS", message: `${room.code}: di chuyển bị giới hạn theo trục ${layout.config.move_axis}.`, room_id: room.room_id, room_code: room.code });
    }
    if (original && Math.abs((room.width_m ?? 0) - (original.width_m ?? 0)) > 0.001 && !type?.width_resizable) {
      issues.push({ rule: "R4", code: "ROOM_WIDTH_LOCKED", message: `${room.code}: loại phòng không cho phép đổi chiều rộng.`, room_id: room.room_id, room_code: room.code });
    }
    if (type?.width_resizable && type.min_width_m != null && type.max_width_m != null) {
      try {
        const width = resizeRoomWidth(rect.width, rect.width, type.min_width_m, type.max_width_m, layout.config.grid_m, true).value;
        if (Math.abs(width - rect.width) > 0.001) issues.push({ rule: "R4", code: "ROOM_WIDTH_RANGE", message: `${room.code}: chiều rộng ngoài giới hạn hoặc lệch lưới.`, room_id: room.room_id, room_code: room.code });
      } catch {
        issues.push({ rule: "R4", code: "ROOM_WIDTH_RANGE", message: `${room.code}: không có chiều rộng hợp lệ.`, room_id: room.room_id, room_code: room.code });
      }
    }
    const others = placed.filter((other) => other.room_id !== room.room_id).map(rectOf).filter((value): value is Rect => value != null);
    if (roomOverlaps(rect, others, layout.config.allow_shared_wall).length
      || others.some((other) => !layout.config.allow_shared_wall && rectsOverlap(rect, other))) {
      issues.push({ rule: "R5", code: "ROOMS_OVERLAP", message: `${room.code}: phòng chồng lên phòng khác.`, room_id: room.room_id, room_code: room.code });
    }
    const edgeX = [...(layout.floor.boundary ?? []).map((point) => point.x), ...placed.filter((other) => other.room_id !== room.room_id).flatMap((other) => {
      const item = rectOf(other); return item ? [item.x, item.x + item.width] : [];
    })];
    const edgeY = [...(layout.floor.boundary ?? []).map((point) => point.y), ...placed.filter((other) => other.room_id !== room.room_id).flatMap((other) => {
      const item = rectOf(other); return item ? [item.y, item.y + item.height] : [];
    })];
    if (!room.snap_disabled && (!isGridOrEdgeAligned(rect.x, layout.config.grid_m, edgeX)
      || !isGridOrEdgeAligned(rect.x + rect.width, layout.config.grid_m, edgeX)
      || !isGridOrEdgeAligned(rect.y, layout.config.grid_m, edgeY)
      || !isGridOrEdgeAligned(rect.y + rect.height, layout.config.grid_m, edgeY))) {
      issues.push({ rule: "R6", code: "ROOM_SNAP_ALIGNMENT", message: `${room.code}: cạnh phòng phải khớp lưới hoặc cạnh phòng/tầng.`, room_id: room.room_id, room_code: room.code });
    }
  }
  return issues;
}

export default function FloorEditor({ floorId }: { floorId: string }) {
  const [token, setToken] = useState("");
  const [layout, setLayout] = useState<Layout | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [tool, setTool] = useState<Tool>("select");
  const [placingId, setPlacingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [expectedVersion, setExpectedVersion] = useState(0);
  const [error, setError] = useState<ApiProblem | null>(null);
  const [message, setMessage] = useState("");
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [canEditConfig, setCanEditConfig] = useState(false);
  const [roomDepthInput, setRoomDepthInput] = useState("");
  const [moveAxisInput, setMoveAxisInput] = useState<"x" | "y" | "both">("both");
  const [gridInput, setGridInput] = useState("0.5");
  const [snapInput, setSnapInput] = useState("8");
  const [gapInput, setGapInput] = useState("0");
  const [sharedWallInput, setSharedWallInput] = useState(true);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const [showBoundary, setShowBoundary] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [showGroups, setShowGroups] = useState(true);
  const [roomCode, setRoomCode] = useState("");
  const [roomType, setRoomType] = useState("HT");
  const [roomWidth, setRoomWidth] = useState("");
  const [attributesTextByRoom, setAttributesTextByRoom] = useState<Record<string, string>>({});
  const [attributesErrors, setAttributesErrors] = useState<Record<string, string>>({});
  const [roomTypeCatalog, setRoomTypeCatalog] = useState<RoomTypeRecord[]>([]);
  const [roomTypeForm, setRoomTypeForm] = useState<RoomTypeRecord | null>(null);
  const [showRoomTypeAdmin, setShowRoomTypeAdmin] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [preview, setPreview] = useState<Room | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const roomsRef = useRef<Room[]>([]);
  const groupsRef = useRef<Group[]>([]);
  const past = useRef<Room[][]>([]);
  const future = useRef<Room[][]>([]);
  const drag = useRef<Drag | null>(null);
  const boxStart = useRef<Point | null>(null);
  const saving = useRef(false);
  const saveRef = useRef<() => void>(() => {});

  const boundary = layout?.floor.boundary ?? EMPTY_BOUNDARY;
  const bounds = useMemo(() => {
    if (boundary.length < 3) return { minX: 0, minY: 0, maxX: 40, maxY: 30 };
    return {
      minX: Math.min(...boundary.map((point) => point.x)), minY: Math.min(...boundary.map((point) => point.y)),
      maxX: Math.max(...boundary.map((point) => point.x)), maxY: Math.max(...boundary.map((point) => point.y)),
    };
  }, [boundary]);
  const viewBox = `${bounds.minX - 1} ${-bounds.maxY - 1} ${Math.max(10, bounds.maxX - bounds.minX + 2)} ${Math.max(10, bounds.maxY - bounds.minY + 2)}`;
  const allIssues = useMemo(() => layout ? [...validateLocal(layout, rooms), ...serverIssues] : serverIssues, [layout, rooms, serverIssues]);
  const currentRoom = rooms.find((room) => selected.includes(room.room_id));
  const displayedRooms = preview ? rooms.map((room) => room.room_id === preview.room_id ? preview : room) : rooms;

  const setRoomState = useCallback((next: Room[], record = true) => {
    if (record) {
      past.current = [...past.current.slice(-99), cloneRooms(roomsRef.current)];
      future.current = [];
      setUndoCount(past.current.length);
      setRedoCount(0);
    }
    roomsRef.current = next;
    setRooms(next);
    setDirty(true);
    setServerIssues([]);
  }, []);

  const setGroupState = useCallback((next: Group[]) => {
    groupsRef.current = cloneGroups(next);
    setGroups(next);
    setDirty(true);
    setServerIssues([]);
  }, []);

  async function loadFloor(nextToken: string) {
    setBusy(true); setError(null); setMessage("");
    try {
      const result = await request<Layout>(`/api/editor/floors/${encodeURIComponent(floorId)}/layout`, nextToken);
      setLayout(result);
      const nextGroups = layoutGroups(result.groups);
      groupsRef.current = cloneGroups(nextGroups); setGroups(nextGroups);
      const typeCatalog = await request<{ room_types: RoomTypeRecord[] }>("/api/editor/room-types", nextToken);
      setRoomTypeCatalog(typeCatalog.room_types);
      setCanEditConfig(tokenHasConfigPermission(nextToken));
      setRoomDepthInput(result.config.room_depth_m == null ? "" : String(result.config.room_depth_m));
      setMoveAxisInput(result.config.move_axis); setGridInput(String(result.config.grid_m));
      setSnapInput(String(result.config.snap_threshold_px)); setGapInput(String(result.config.min_room_gap_m));
      setSharedWallInput(result.config.allow_shared_wall);
      roomsRef.current = cloneRooms(result.rooms);
      setRooms(result.rooms);
      setExpectedVersion(result.layout_version);
      setDraftId(null); setDirty(false); setServerIssues([]); past.current = []; future.current = []; setUndoCount(0); setRedoCount(0);
      const params = new URLSearchParams(window.location.search);
      const requestedDraft = params.get("draft");
      if (requestedDraft) {
        const draft = await request<{ change_set_id: string; expected_version: number; rooms: Room[]; groups: Group[]; version_conflict: boolean; current_version: number }>(
          `/api/editor/floor-layout/change-sets/${encodeURIComponent(requestedDraft)}/layout`, nextToken,
        );
        setDraftId(draft.change_set_id); setExpectedVersion(draft.expected_version);
        roomsRef.current = cloneRooms(draft.rooms); setRooms(draft.rooms); setDirty(false);
        const draftGroups = draft.groups ?? nextGroups;
        groupsRef.current = cloneGroups(draftGroups); setGroups(draftGroups);
        if (draft.version_conflict) setMessage(`Bản nháp dựa trên layout ${draft.expected_version}, bản hiện hành là ${draft.current_version}. Cần tải lại và so sánh.`);
      }
      const requestedRoom = new URLSearchParams(window.location.search).get("room");
      if (requestedRoom && result.rooms.some((room) => room.room_id === requestedRoom)) setSelected([requestedRoom]);
      setToken(nextToken);
    } catch (cause) { setError(toApiProblem(cause)); }
    finally { setBusy(false); }
  }

  function pointFromEvent(event: ReactPointerEvent<SVGSVGElement> | ReactMouseEvent<SVGSVGElement>): Point {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    const local = point.matrixTransform(ctm.inverse());
    return { x: local.x, y: -local.y };
  }

  function dragRoomStart(event: ReactPointerEvent<SVGGElement>, room: Room, kind: Drag["kind"]) {
    event.stopPropagation();
    if (tool !== "select" || room.state !== "placed" || event.shiftKey) return;
    setSelected((old) => old.includes(room.room_id) ? old : [room.room_id]);
    const p = pointFromEvent(event as unknown as ReactPointerEvent<SVGSVGElement>);
    drag.current = { roomId: room.room_id, kind, start: p, room: { ...room } };
    (event.currentTarget as SVGGElement).setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    if (boxStart.current) {
      const end = pointFromEvent(event);
      setBox({ start: boxStart.current, end });
      return;
    }
    if (!drag.current || !layout) return;
    const active = drag.current;
    const p = pointFromEvent(event);
    const startRect = rectOf(active.room);
    if (!startRect) return;
    const type = layout.room_types.find((item) => item.code === active.room.room_type);
    let rect: Rect = { ...startRect };
    if (active.kind === "move") {
      const delta = moveByAxis({ x: startRect.x, y: startRect.y }, { x: p.x - active.start.x, y: p.y - active.start.y }, layout.config.move_axis);
      const targets = [...boundary, ...rooms.filter((item) => item.room_id !== active.roomId).flatMap((item) => {
        const other = rectOf(item); return other ? [
          { x: other.x, y: other.y }, { x: other.x + other.width, y: other.y },
          { x: other.x, y: other.y + other.height }, { x: other.x + other.width, y: other.y + other.height },
        ] : [];
      })];
      const svgBox = svgRef.current?.getBoundingClientRect();
      const metersPerPixel = svgBox ? (bounds.maxX - bounds.minX) / Math.max(1, svgBox.width) : 0.05;
      const snapped = snapPoint({ x: delta.value.x, y: delta.value.y }, layout.config.grid_m,
        targets, layout.config.snap_threshold_px, metersPerPixel, event.altKey);
      rect = { ...rect, x: snapped.value.x, y: snapped.value.y };
      if (boundary.length) {
        try { rect = clampRectToBoundary(rect, boundary, 0.01).value; }
        catch { /* The server will report an unplaceable shape; keep the last candidate visible. */ }
      }
    } else {
      if (!type?.width_resizable || type.min_width_m == null || type.max_width_m == null) return;
      try {
        const resized = resizeRoomWidth(p.x - startRect.x, startRect.width, type.min_width_m, type.max_width_m, layout.config.grid_m, true);
        rect = { ...rect, width: resized.value };
        while (rect.width + 0.001 >= type.min_width_m && boundary.length && !rectWithinPolygon(rect, boundary, 0.01)) {
          rect.width = Number((rect.width - layout.config.grid_m).toFixed(3));
        }
        if (rect.width < type.min_width_m) return;
      } catch { return; }
    }
    setPreview({ ...active.room, x: rect.x, y: rect.y, width_m: rect.width, depth_m: rect.height, snap_disabled: event.altKey });
  }

  function finishPointer() {
    if (boxStart.current && box) {
      const x1 = Math.min(box.start.x, box.end.x); const x2 = Math.max(box.start.x, box.end.x);
      const y1 = Math.min(box.start.y, box.end.y); const y2 = Math.max(box.start.y, box.end.y);
      const selectedIds = rooms.filter((room) => {
        const rect = rectOf(room);
        return rect && rect.x < x2 && rect.x + rect.width > x1 && rect.y < y2 && rect.y + rect.height > y1;
      }).map((room) => room.room_id);
      setSelected(selectedIds); boxStart.current = null; setBox(null); return;
    }
    if (!drag.current) return;
    const active = drag.current;
    if (preview) {
      const next = roomsRef.current.map((room) => room.room_id === preview.room_id ? preview : room);
      const issues = layout ? validateLocal(layout, next).filter((issue) => issue.room_id === preview.room_id) : [];
      if (issues.some((issue) => ["R1", "R2", "R3", "R4", "R5", "R6"].includes(issue.rule))) {
        setMessage(issues.map((issue) => issue.message).join(" "));
      } else {
        setRoomState(next);
        if (active.kind === "move") setMessage("Phòng đã được kẹp trong biên tầng và căn theo trục cho phép.");
        else setMessage("Chiều rộng đã được giới hạn theo cấu hình loại phòng và ranh tầng.");
      }
    }
    drag.current = null; setPreview(null);
  }

  function placeRoom(event: ReactMouseEvent<SVGSVGElement>) {
    if (tool !== "place" || !placingId || !layout || !boundary.length) return;
    const room = roomsRef.current.find((item) => item.room_id === placingId);
    if (!room) return;
    const type = layout.room_types.find((item) => item.code === room.room_type);
    const p = pointFromEvent(event);
    const width = room.width_m ?? Number(roomWidth);
    if (!Number.isFinite(width) || width <= 0) { setMessage("Nhập chiều rộng tính bằng mét ở biểu mẫu trước khi đặt phòng."); return; }
    const rect: Rect = { x: p.x, y: p.y, width, height: room.depth_m ?? layout.config.room_depth_m ?? 0 };
    if (rect.height <= 0) { setMessage("Cần nhập room_depth_m đã đo trước khi đặt loại phòng có chiều sâu cố định."); return; }
    try {
      const depth = fixedRoomDepth(rect.height, layout.config.room_depth_m, type?.fixed_depth ?? false, false).value;
      let candidate = { ...rect, height: depth };
      candidate = { ...candidate, ...snapPoint({ x: candidate.x, y: candidate.y }, layout.config.grid_m, boundary, layout.config.snap_threshold_px, 0.05, event.altKey).value };
      candidate = clampRectToBoundary(candidate, boundary, 0.01).value;
      const placed = { ...room, state: "placed" as const, x: candidate.x, y: candidate.y, width_m: candidate.width, depth_m: candidate.height, snap_disabled: event.altKey };
      const next = roomsRef.current.map((item) => item.room_id === room.room_id ? placed : item);
      const collisions = validateLocal(layout, next).filter((issue) => issue.room_id === room.room_id);
      if (collisions.some((issue) => ["R1", "R2", "R4", "R5", "R6"].includes(issue.rule))) {
        setMessage(collisions.map((issue) => issue.message).join(" "));
        return;
      }
      setRoomState(next); setSelected([room.room_id]); setTool("select"); setPlacingId(null);
      setMessage(`${room.code} đã đặt trong tầng; máy chủ sẽ kiểm tra lại trước publish.`);
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "Không thể đặt phòng ở vị trí này."); }
  }

  function addUnplaced(event: FormEvent) {
    event.preventDefault();
    if (!layout) return;
    const code = roomCode.trim();
    const width = Number(roomWidth);
    if (!code || !Number.isFinite(width) || width <= 0) { setMessage("Nhập mã phòng và chiều rộng cục bộ bằng mét trước khi tạo."); return; }
    if (rooms.some((room) => room.state !== "deleted" && room.code.toLocaleUpperCase("en") === code.toLocaleUpperCase("en"))) {
      setMessage(`Mã ${code} đã có trong tầng.`); return;
    }
    const type = layout.room_types.find((item) => item.code === roomType);
    const room: Room = {
      room_id: crypto.randomUUID(), code, room_type: roomType, name: code, capacity: null,
      position_note: null, attributes: {}, state: "unplaced", is_new: true, x: null, y: null, width_m: width,
      depth_m: type?.fixed_depth ? layout.config.room_depth_m : 4,
    };
    setRoomState([...roomsRef.current, room]); setSelected([room.room_id]);
    setTool("place"); setPlacingId(room.room_id); setMessage(`Phòng ${code} đã tạo ở trạng thái chưa đặt. Nhấp vào canvas để đặt.`);
  }

  function duplicateSelected() {
    if (!selected.length) return;
    const copies = roomsRef.current.filter((room) => selected.includes(room.room_id) && room.state !== "deleted").map((room, index) => ({
      ...room, room_id: crypto.randomUUID(), code: `${room.code}-copy${index ? `-${index + 1}` : ""}`,
      name: `${room.name} (bản sao)`, is_new: true,
      ...(room.state === "placed" ? { x: (room.x ?? 0) + (layout?.config.grid_m ?? 0.5), y: (room.y ?? 0) } : {}),
    }));
    if (!copies.length) return;
    setRoomState([...roomsRef.current, ...copies]); setSelected(copies.map((room) => room.room_id));
    setMessage(`Đã nhân bản ${copies.length} phòng. Kiểm tra mã và vị trí trước khi lưu.`);
  }

  function deleteSelected() {
    if (!selected.length) return;
    const targets = roomsRef.current.filter((room) => selected.includes(room.room_id) && room.state !== "deleted");
    if (!targets.length) return;
    const impact = targets.reduce((sum, room) => ({ assets: sum.assets + (room.asset_count ?? 0), reports: sum.reports + (room.report_count ?? 0) }), { assets: 0, reports: 0 });
    if (!window.confirm(`Lưu trữ ${targets.length} phòng? Tài sản bị lưu trữ: ${impact.assets}. Tham chiếu báo cáo được giữ lại: ${impact.reports}.`)) return;
    const ids = new Set(targets.map((room) => room.room_id));
    setRoomState(roomsRef.current.map((room) => ids.has(room.room_id) ? { ...room, state: "deleted", confirm_delete: true } : room));
    setSelected([]); setMessage(`Đã đánh dấu lưu trữ ${targets.length} phòng trong bản nháp.`);
  }

  function alignSelected() {
    const selectedRooms = roomsRef.current.filter((room) => selected.includes(room.room_id) && room.state === "placed");
    if (selectedRooms.length < 2) return;
    const targetX = selectedRooms[0]!.x ?? 0;
    const moveIds = new Set(selectedRooms.slice(1).map((room) => room.room_id));
    setRoomState(roomsRef.current.map((room) => moveIds.has(room.room_id) ? { ...room, x: targetX } : room));
  }

  function undo() {
    const previous = past.current.pop(); if (!previous) return;
    future.current = [...future.current, cloneRooms(roomsRef.current)].slice(-100);
    roomsRef.current = previous; setRooms(previous); setDirty(true); setServerIssues([]); setUndoCount(past.current.length); setRedoCount(future.current.length);
  }
  function redo() {
    const next = future.current.pop(); if (!next) return;
    past.current = [...past.current, cloneRooms(roomsRef.current)].slice(-100);
    roomsRef.current = next; setRooms(next); setDirty(true); setServerIssues([]); setUndoCount(past.current.length); setRedoCount(future.current.length);
  }

  async function saveConfig(event: FormEvent) {
    event.preventDefault();
    if (!layout || !token) return;
    setBusy(true); setError(null); setMessage("");
    try {
      const roomDepth = roomDepthInput.trim() ? Number(roomDepthInput) : null;
      const config = {
        room_depth_m: roomDepth, move_axis: moveAxisInput, grid_m: Number(gridInput),
        snap_threshold_px: Number(snapInput), min_room_gap_m: Number(gapInput), allow_shared_wall: sharedWallInput,
      };
      await request(`/api/editor/buildings/${encodeURIComponent(layout.floor.building_id)}/layout-config`, token, { method: "PATCH", body: JSON.stringify(config) });
      await loadFloor(token); setMessage("Đã lưu cấu hình tòa. Chỉ nhập chiều sâu đã được đo; để trống nếu chưa đo.");
    } catch (cause) { setError(toApiProblem(cause)); }
    finally { setBusy(false); }
  }

  const persistDraft = useCallback(async (silent = false) => {
    if (!layout || !token || !dirty || saving.current) return;
    if (Object.values(attributesErrors).some(Boolean)) { setError(new Error("Thuộc tính phòng cần là JSON object hợp lệ.")); return; }
    saving.current = true;
    if (!silent) setBusy(true);
    setError(null);
    try {
      const body = JSON.stringify({ expected_version: expectedVersion, rooms: roomsRef.current, groups: groupsRef.current });
      if (draftId) {
        await request(`/api/editor/floor-layout/change-sets/${encodeURIComponent(draftId)}/layout`, token, { method: "PATCH", body });
      } else {
        const result = await request<{ id: string }>(`/api/editor/floors/${encodeURIComponent(floorId)}/change-sets`, token, { method: "POST", body });
        setDraftId(result.id);
      }
      setDirty(false);
      if (!silent) setMessage("Đã lưu bản nháp trên máy chủ.");
    } catch (cause) {
      setError(toApiProblem(cause));
      if (silent) setMessage("Tự lưu chưa thành công. Dùng nút Lưu nháp để thử lại.");
    } finally { saving.current = false; if (!silent) setBusy(false); }
  }, [layout, token, dirty, expectedVersion, draftId, floorId, attributesErrors]);

  async function publish() {
    if (!layout || !token) return;
    if (Object.values(attributesErrors).some(Boolean)) { setError(new Error("Thuộc tính phòng cần là JSON object hợp lệ.")); return; }
    if (!window.confirm("Máy chủ sẽ kiểm tra R1–R6 và R11, tạo phiên bản bố trí mới và cập nhật tile MapLibre. Publish bản nháp này?")) return;
    setBusy(true); setError(null); setMessage("");
    try {
      let id = draftId;
      const body = JSON.stringify({ expected_version: expectedVersion, rooms: roomsRef.current, groups: groupsRef.current });
      if (id) {
      await request(`/api/editor/floor-layout/change-sets/${encodeURIComponent(id)}/layout`, token, { method: "PATCH", body });
      } else {
        const draft = await request<{ id: string }>(`/api/editor/floors/${encodeURIComponent(floorId)}/change-sets`, token, { method: "POST", body });
        id = draft.id; setDraftId(id);
      }
      const validation = await request<{ valid: boolean; issues: Issue[] }>(`/api/editor/floor-layout/change-sets/${encodeURIComponent(id!)}/validate`, token, { method: "POST", body: "{}" });
      setServerIssues(validation.issues);
      if (!validation.valid) { setMessage("Máy chủ từ chối publish. Xem các quy tắc cần xử lý ở bảng kiểm tra."); return; }
      const result = await request<{ layout_version: number; dataset_version: string }>(`/api/editor/floor-layout/change-sets/${encodeURIComponent(id!)}/publish`, token, { method: "POST", body: "{}" });
      setMessage(`Đã publish layout ${result.layout_version}; dataset ${result.dataset_version}.`);
      await loadFloor(token);
    } catch (cause) {
      const problem = toApiProblem(cause); setError(problem);
      const rawIssues = problem.details?.issues;
      setServerIssues(Array.isArray(rawIssues) ? rawIssues as Issue[] : []);
    } finally { setBusy(false); }
  }

  function updateGroup(groupId: string, change: Partial<Group>) {
    setGroupState(groupsRef.current.map((group) => group.id === groupId ? { ...group, ...change } : group));
  }

  function addAdjacencyGroup() {
    setGroupState([...groupsRef.current, { id: crypto.randomUUID(), kind: "adjacent", members: [], is_new: true }]);
  }

  function removeGroup(group: Group) {
    if (group.is_new) setGroupState(groupsRef.current.filter((item) => item.id !== group.id));
    else updateGroup(group.id, { deleted: true });
  }

  async function reloadRoomTypes() {
    if (!token) return;
    const result = await request<{ room_types: RoomTypeRecord[] }>("/api/editor/room-types", token);
    setRoomTypeCatalog(result.room_types);
    setLayout((old) => old ? { ...old, room_types: result.room_types.map((type) => ({
      code: type.code, name: type.name, color: type.color, fixed_depth: type.fixed_depth,
      width_resizable: type.width_resizable, min_width_m: type.min_width_m,
      max_width_m: type.max_width_m, has_capacity: type.has_capacity,
    })) } : old);
  }

  async function saveRoomType(event: FormEvent) {
    event.preventDefault();
    if (!roomTypeForm || !token) return;
    setBusy(true); setError(null);
    try {
      const { id, ...body } = roomTypeForm;
      const result = await request<RoomTypeRecord & { dataset_version?: string }>(
        id ? `/api/editor/room-types/${encodeURIComponent(id)}` : "/api/editor/room-types", token,
        { method: id ? "PATCH" : "POST", body: JSON.stringify(body) },
      );
      await reloadRoomTypes();
      if (result.dataset_version) setLayout((old) => old ? { ...old, dataset_version: result.dataset_version! } : old);
      setRoomTypeForm(null); setMessage(`Đã lưu quy tắc loại phòng ${result.code}.`);
    } catch (cause) { setError(toApiProblem(cause)); }
    finally { setBusy(false); }
  }

  async function deleteRoomType(type: RoomTypeRecord) {
    if (!token || !window.confirm(`Xóa loại phòng ${type.code}?`)) return;
    setBusy(true); setError(null);
    try {
      await request(`/api/editor/room-types/${encodeURIComponent(type.id)}`, token, { method: "DELETE" });
      await reloadRoomTypes(); setRoomTypeForm(null); setMessage(`Đã xóa loại phòng ${type.code}.`);
    } catch (cause) { setError(toApiProblem(cause)); }
    finally { setBusy(false); }
  }

  useEffect(() => { saveRef.current = () => { void persistDraft(true); }; }, [persistDraft]);
  useEffect(() => {
    const timer = window.setInterval(() => saveRef.current(), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === "z" && !event.shiftKey) { event.preventDefault(); undo(); }
      else if (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey)) { event.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!layout) return <main className="floor-editor-gate">
    <a href="/map">← Bản đồ</a>
    <form className="floor-editor-connect" onSubmit={(event) => { event.preventDefault(); void loadFloor(token); }}>
      <p className="campus-eyebrow">Floor Editor · E4</p>
      <h1>Đăng nhập phiên chỉnh sửa</h1>
      <p>JWT chỉ được giữ trong bộ nhớ của tab. Tầng: <code>{floorId}</code></p>
      <label>JWT phiên chỉnh sửa<input type="password" aria-label="JWT phiên chỉnh sửa" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" required /></label>
      <button type="submit" disabled={busy}>{busy ? "Đang tải…" : "Mở Floor Editor"}</button>
      {error && <p className="floor-editor-error" role="alert">{error.message}</p>}
    </form>
  </main>;

  const pathBoundary = boundary.map((point) => `${point.x},${-point.y}`).join(" ");
  const gridSize = Math.max(1, Math.round(layout.config.grid_m * 2));

  return <main className="floor-editor-page">
    <header className="floor-editor-header">
      <div><a href="/map">← Bản đồ</a><p className="campus-eyebrow">Floor Editor · tọa độ cục bộ mét</p>
        <h1>{layout.floor.building_code} · {layout.floor.name}</h1>
        <p>Layout v{expectedVersion} · depth {layout.config.room_depth_m == null ? "chưa cấu hình" : `${layout.config.room_depth_m} m`} · trục {layout.config.move_axis}</p>
      </div>
      <div className="floor-editor-header-actions"><a href="/map" className="floor-editor-link">Xem trên bản đồ</a><button type="button" onClick={() => void persistDraft()} disabled={busy || !dirty}>Lưu nháp</button><button type="button" className="floor-editor-publish" onClick={() => void publish()} disabled={busy}>Publish</button></div>
    </header>
    <nav className="floor-editor-toolbar" aria-label="Công cụ chỉnh sửa">
      <button type="button" className={tool === "select" ? "is-active" : ""} onClick={() => { setTool("select"); setPlacingId(null); }}>Chọn / di chuyển</button>
      <button type="button" className={tool === "place" ? "is-active" : ""} disabled={!placingId} onClick={() => setTool("place")}>Đặt phòng</button>
      <button type="button" data-testid="floor-undo" onClick={undo} disabled={!undoCount}>Hoàn tác ({undoCount})</button>
      <button type="button" onClick={redo} disabled={!redoCount}>Làm lại ({redoCount})</button>
      <button type="button" onClick={duplicateSelected} disabled={!selected.length}>Nhân bản</button>
      <button type="button" onClick={alignSelected} disabled={selected.length < 2}>Căn hàng</button>
      <button type="button" className="floor-editor-danger" onClick={deleteSelected} disabled={!selected.length}>Lưu trữ</button>
      <span>Giữ Shift để chọn nhiều · Alt để tắt snap · Ctrl+Z/Ctrl+Y · lịch sử tối đa 100 bước</span>
    </nav>
    {message && <p className="floor-editor-message" role="status">{message}</p>}
    {error && <div className="floor-editor-error" role="alert"><strong>{error.message}</strong>{error.details?.issues ? <pre>{JSON.stringify(error.details.issues, null, 2)}</pre> : null}</div>}
    <div className="floor-editor-workspace">
      <section className="floor-editor-canvas-shell" aria-label="Bản vẽ tầng">
        <svg ref={svgRef} data-testid="floor-canvas" className="floor-editor-canvas" viewBox={viewBox} role="application" aria-label="Canvas mặt bằng theo tọa độ mét"
          onClick={placeRoom} onPointerMove={handlePointerMove} onPointerUp={finishPointer}
          onPointerDown={(event) => {
            if (!event.shiftKey || event.target !== event.currentTarget) return;
            const start = pointFromEvent(event); boxStart.current = start; setBox({ start, end: start });
            event.currentTarget.setPointerCapture(event.pointerId);
          }}>
          <defs>
            <pattern id="floor-grid" width={gridSize} height={gridSize} patternUnits="userSpaceOnUse">
              <path d={`M ${gridSize} 0 L 0 0 0 ${gridSize}`} fill="none" stroke="#dfe5dd" strokeWidth="0.035" />
            </pattern>
          </defs>
          {showGrid && <rect x={bounds.minX - 1} y={-bounds.maxY - 1} width={bounds.maxX - bounds.minX + 2} height={bounds.maxY - bounds.minY + 2} fill="url(#floor-grid)" pointerEvents="none" />}
          {showBoundary && pathBoundary && <polygon points={pathBoundary} fill="#fff" fillOpacity="0.88" stroke="#506457" strokeWidth="0.14" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
          {showGroups && groups.filter((group) => !group.deleted).map((group) => {
            const members = group.members.map((roomId) => displayedRooms.find((room) => room.room_id === roomId)).filter((room): room is Room => room != null);
            const points = members.map(rectOf).filter((rect): rect is Rect => rect != null).map((rect) => `${rect.x + rect.width / 2},${-(rect.y + rect.height / 2)}`).join(" ");
            return points ? <polyline key={group.id} points={points} fill="none" stroke="#8561b3" strokeWidth="0.08" strokeDasharray="0.25 0.18" opacity=".7" pointerEvents="none" /> : null;
          })}
          {displayedRooms.filter((room) => room.state !== "deleted" && room.state === "placed").map((room) => {
            const rect = rectOf(room)!;
            const type = layout.room_types.find((item) => item.code === room.room_type);
            const picked = selected.includes(room.room_id);
            const roomIssues = allIssues.filter((issue) => issue.room_id === room.room_id);
            const invalid = roomIssues.some((issue) => ["R1", "R2", "R3", "R4", "R5", "R6", "R11", "R13"].includes(issue.rule));
            return <g key={room.room_id} data-room-id={room.room_id} data-room-code={room.code} onClick={(event) => {
              event.stopPropagation();
              setSelected((old) => event.shiftKey ? old.includes(room.room_id) ? old.filter((id) => id !== room.room_id) : [...old, room.room_id] : [room.room_id]);
            }} onPointerDown={(event) => dragRoomStart(event, room, "move")}>
              <rect x={rect.x} y={-(rect.y + rect.height)} width={rect.width} height={rect.height}
                fill={invalid ? "#fca5a5" : type?.color ?? "#9dc8b0"} fillOpacity={picked ? 0.82 : 0.65}
                stroke={picked ? "#2459d3" : invalid ? "#b91c1c" : "#52695a"} strokeWidth={picked ? 0.12 : 0.07} vectorEffect="non-scaling-stroke" />
              {showLabels && <text x={rect.x + rect.width / 2} y={-(rect.y + rect.height / 2)} textAnchor="middle" dominantBaseline="central" className="floor-editor-room-label" pointerEvents="none">{room.code}</text>}
              {picked && type?.width_resizable && <rect data-testid={`resize-handle-${room.code}`} x={rect.x + rect.width - 0.13} y={-(rect.y + rect.height) + rect.height / 2 - 0.13}
                width="0.26" height="0.26" fill="#fff" stroke="#2459d3" strokeWidth="0.08" vectorEffect="non-scaling-stroke"
                onPointerDown={(event) => dragRoomStart(event as unknown as ReactPointerEvent<SVGGElement>, room, "resize")} />}
            </g>;
          })}
          {box && <rect x={Math.min(box.start.x, box.end.x)} y={-Math.max(box.start.y, box.end.y)} width={Math.abs(box.start.x - box.end.x)} height={Math.abs(box.start.y - box.end.y)} fill="#2f5bff" fillOpacity="0.08" stroke="#2f5bff" strokeDasharray=".2 .15" strokeWidth=".06" pointerEvents="none" />}
        </svg>
        <div className="floor-editor-scale">Đơn vị: m · lưới {layout.config.grid_m} m</div>
      </section>
      <aside className="floor-editor-sidebar">
        <form className="floor-editor-new-room" onSubmit={addUnplaced}>
          <h2>Tạo phòng chưa đặt</h2>
          <label>Mã phòng<input aria-label="Mã phòng" value={roomCode} onChange={(event) => setRoomCode(event.target.value)} placeholder="Ví dụ: A2-HT-01" /></label>
          <label>Loại phòng<select aria-label="Loại phòng" value={roomType} onChange={(event) => setRoomType(event.target.value)}>{layout.room_types.map((type) => <option key={type.code} value={type.code}>{type.code} · {type.name}</option>)}</select></label>
          <label>Chiều rộng (m)<input aria-label="Chiều rộng phòng (m)" type="number" min="0.1" step="any" value={roomWidth} onChange={(event) => setRoomWidth(event.target.value)} required /></label>
          <p>Chiều sâu cố định: {layout.config.room_depth_m == null ? "chưa cấu hình; phòng vẫn chưa đặt" : `${layout.config.room_depth_m} m`}</p>
          <button type="submit">Tạo phòng chưa đặt</button>
        </form>
        <section className="floor-editor-room-list"><h2>Chưa đặt ({rooms.filter((room) => room.state === "unplaced").length})</h2>
          {rooms.filter((room) => room.state === "unplaced").map((room) => <button key={room.room_id} type="button" className={selected.includes(room.room_id) ? "is-active" : ""}
            onClick={() => { setSelected([room.room_id]); setPlacingId(room.room_id); setTool("place"); setMessage(`Nhấp canvas để đặt ${room.code}.`); }}>
            <strong>{room.code}</strong><span>{room.room_type}{room.depth_m == null ? " · thiếu room_depth_m" : ` · ${room.depth_m} m`}</span>
          </button>)}
        </section>
        <section className="floor-editor-room-list"><h2>Phòng trên tầng ({rooms.filter((room) => room.state === "placed").length})</h2>
          {rooms.filter((room) => room.state === "placed").map((room) => <button key={room.room_id} type="button" className={selected.includes(room.room_id) ? "is-active" : ""} onClick={() => setSelected([room.room_id])}>
            <strong>{room.code}</strong><span>{room.room_type} · {room.width_m} × {room.depth_m} m</span>
          </button>)}
        </section>
        <section className="floor-editor-room-groups" aria-label="Nhóm liền kề">
          <div className="floor-editor-section-heading"><h2>Nhóm phòng liền kề</h2><button type="button" onClick={addAdjacencyGroup}>Thêm nhóm</button></div>
          {groups.filter((group) => !group.deleted).map((group) => <fieldset key={group.id} className="floor-editor-group">
            <legend>{group.is_new ? "Nhóm mới" : `Nhóm ${group.id.slice(0, 8)}`}</legend>
            <label>Quan hệ<select value={group.kind} onChange={(event) => updateGroup(group.id, { kind: event.target.value as Group["kind"] })}>
              <option value="adjacent">Liền kề</option><option value="connected">Thông nhau</option><option value="other">Khác</option>
            </select></label>
            <div className="floor-editor-group-members">{rooms.filter((room) => room.state !== "deleted").map((room) => <label key={room.room_id}>
              <input type="checkbox" checked={group.members.includes(room.room_id)} onChange={(event) => {
                const members = event.target.checked ? [...group.members, room.room_id] : group.members.filter((id) => id !== room.room_id);
                updateGroup(group.id, { members });
              }} /> {room.code}
            </label>)}</div>
            <small>{group.members.length} phòng · cần ít nhất 2 phòng</small>
            <button type="button" className="floor-editor-danger" onClick={() => removeGroup(group)}>Xóa nhóm</button>
          </fieldset>)}
          {!groups.some((group) => !group.deleted) && <p>Chưa có nhóm liền kề trên tầng này.</p>}
        </section>
        {currentRoom && <section className="floor-editor-properties"><h2>Thuộc tính · {selected.length > 1 ? `${selected.length} phòng` : currentRoom.code}</h2>
          {selected.length === 1 && <>
            <label>Mã<input value={currentRoom.code} onChange={(event) => setRoomState(roomsRef.current.map((room) => room.room_id === currentRoom.room_id ? { ...room, code: event.target.value } : room))} /></label>
            <label>Loại<select value={currentRoom.room_type} onChange={(event) => {
              const type = layout.room_types.find((item) => item.code === event.target.value);
              setRoomState(roomsRef.current.map((room) => room.room_id === currentRoom.room_id ? {
                ...room, room_type: event.target.value, capacity: type?.has_capacity ? room.capacity : null,
              } : room));
            }}>{layout.room_types.map((type) => <option key={type.code} value={type.code}>{type.code} · {type.name}</option>)}</select></label>
            <label>Tên<input data-testid="floor-room-name" value={currentRoom.name} onChange={(event) => setRoomState(roomsRef.current.map((room) => room.room_id === currentRoom.room_id ? { ...room, name: event.target.value } : room))} /></label>
            <label>Sức chứa<input type="number" min="0" disabled={!layout.room_types.find((type) => type.code === currentRoom.room_type)?.has_capacity} value={currentRoom.capacity ?? ""} onChange={(event) => setRoomState(roomsRef.current.map((room) => room.room_id === currentRoom.room_id ? { ...room, capacity: event.target.value ? Number(event.target.value) : null } : room))} /></label>
            <label>Ghi chú vị trí<input value={currentRoom.position_note ?? ""} onChange={(event) => setRoomState(roomsRef.current.map((room) => room.room_id === currentRoom.room_id ? { ...room, position_note: event.target.value || null } : room))} /></label>
            <label>Thuộc tính phòng (JSON)<textarea aria-label="Thuộc tính phòng JSON" value={attributesTextByRoom[currentRoom.room_id] ?? JSON.stringify(currentRoom.attributes ?? {}, null, 2)} onChange={(event) => {
              const value = event.target.value; setAttributesTextByRoom((old) => ({ ...old, [currentRoom.room_id]: value }));
              try {
                const parsed: unknown = JSON.parse(value);
                if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Cần JSON object.");
                setAttributesErrors((old) => ({ ...old, [currentRoom.room_id]: "" })); setRoomState(roomsRef.current.map((room) => room.room_id === currentRoom.room_id ? { ...room, attributes: parsed as Record<string, unknown> } : room));
              } catch { setAttributesErrors((old) => ({ ...old, [currentRoom.room_id]: "Nhập một JSON object hợp lệ trước khi lưu." })); }
            }} /></label>
            {attributesErrors[currentRoom.room_id] && <p role="alert">{attributesErrors[currentRoom.room_id]}</p>}
            <p>{currentRoom.width_m} × {currentRoom.depth_m} m · {currentRoom.state}</p>
          </>}
        </section>}
        <section className="floor-editor-layers"><h2>Lớp hiển thị</h2>
          <label><input type="checkbox" checked={showBoundary} onChange={(event) => setShowBoundary(event.target.checked)} /> Ranh tầng</label>
          <label><input type="checkbox" checked={showGrid} onChange={(event) => setShowGrid(event.target.checked)} /> Lưới snap</label>
          <label><input type="checkbox" checked={showLabels} onChange={(event) => setShowLabels(event.target.checked)} /> Nhãn mã phòng</label>
          <label><input type="checkbox" checked={showGroups} onChange={(event) => setShowGroups(event.target.checked)} /> Quan hệ liền kề</label>
          <label className="is-disabled"><input type="checkbox" disabled /> Thiết bị · E6</label>
          <label className="is-disabled"><input type="checkbox" disabled /> Báo cáo</label>
        </section>
        {canEditConfig && <section className="floor-editor-room-types">
          <div className="floor-editor-section-heading"><h2>Danh mục loại phòng</h2><button type="button" aria-expanded={showRoomTypeAdmin} onClick={() => setShowRoomTypeAdmin(!showRoomTypeAdmin)}>{showRoomTypeAdmin ? "Ẩn" : "Quản lý"}</button></div>
          {showRoomTypeAdmin && <>
            <div className="floor-editor-room-type-list">{roomTypeCatalog.map((type) => <div key={type.id}>
              <span><i style={{ backgroundColor: type.color }} />{type.code} · {type.name}</span>
              <button type="button" onClick={() => setRoomTypeForm({ ...type })}>Sửa</button>
              <button type="button" className="floor-editor-danger" onClick={() => void deleteRoomType(type)}>Xóa</button>
            </div>)}</div>
            <button type="button" onClick={() => setRoomTypeForm({ id: "", code: "", name: "", color: "#527A61", fixed_depth: false, width_resizable: false, min_width_m: null, max_width_m: null, has_capacity: true, sort_order: 100 })}>Thêm loại phòng</button>
            {roomTypeForm && <form className="floor-editor-room-type-form" onSubmit={saveRoomType}>
              <h3>{roomTypeForm.id ? `Sửa ${roomTypeForm.code}` : "Loại phòng mới"}</h3>
              <label>Mã<input value={roomTypeForm.code} disabled={Boolean(roomTypeForm.id)} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, code: event.target.value })} required /></label>
              <label>Tên<input value={roomTypeForm.name} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, name: event.target.value })} required /></label>
              <label>Màu<input type="color" value={roomTypeForm.color} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, color: event.target.value })} /></label>
              <label><input type="checkbox" checked={roomTypeForm.fixed_depth} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, fixed_depth: event.target.checked })} /> Chiều sâu cố định</label>
              <label><input type="checkbox" checked={roomTypeForm.width_resizable} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, width_resizable: event.target.checked })} /> Cho phép đổi chiều rộng</label>
              {roomTypeForm.width_resizable && <>
                <label>Rộng tối thiểu (m)<input type="number" min="0.01" step="0.01" value={roomTypeForm.min_width_m ?? ""} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, min_width_m: event.target.value ? Number(event.target.value) : null })} required /></label>
                <label>Rộng tối đa (m)<input type="number" min="0.01" step="0.01" value={roomTypeForm.max_width_m ?? ""} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, max_width_m: event.target.value ? Number(event.target.value) : null })} required /></label>
              </>}
              <label><input type="checkbox" checked={roomTypeForm.has_capacity} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, has_capacity: event.target.checked })} /> Có sức chứa</label>
              <label>Thứ tự<input type="number" min="0" step="1" value={roomTypeForm.sort_order} onChange={(event) => setRoomTypeForm({ ...roomTypeForm, sort_order: Number(event.target.value) })} /></label>
              <button type="submit" disabled={busy}>Lưu loại phòng</button><button type="button" onClick={() => setRoomTypeForm(null)}>Hủy</button>
            </form>}
          </>}
        </section>}
        {canEditConfig && <form className="floor-editor-config" onSubmit={saveConfig}>
          <h2>Cấu hình bố trí · config.edit</h2>
          <label>room_depth_m (đã đo)<input aria-label="room_depth_m" type="number" min="0.01" step="0.01" value={roomDepthInput} onChange={(event) => setRoomDepthInput(event.target.value)} placeholder="Để trống nếu chưa đo" /></label>
          <label>Trục di chuyển<select value={moveAxisInput} onChange={(event) => setMoveAxisInput(event.target.value as "x" | "y" | "both")}><option value="both">Cả X và Y</option><option value="x">X</option><option value="y">Y</option></select></label>
          <label>Lưới (m)<input aria-label="grid_m" type="number" min="0.01" step="0.01" value={gridInput} onChange={(event) => setGridInput(event.target.value)} /></label>
          <label>Ngưỡng snap (px)<input type="number" min="0" step="1" value={snapInput} onChange={(event) => setSnapInput(event.target.value)} /></label>
          <label>Khe hở tối thiểu (m)<input type="number" min="0" step="0.01" value={gapInput} onChange={(event) => setGapInput(event.target.value)} /></label>
          <label><input type="checkbox" checked={sharedWallInput} onChange={(event) => setSharedWallInput(event.target.checked)} /> Cho phép dùng chung vách</label>
          <p>Không dùng giá trị kiểm thử làm số đo thực tế.</p>
          <button type="submit" disabled={busy}>Lưu cấu hình tòa</button>
        </form>}
        <section className="floor-editor-validation" aria-label="Bảng kiểm tra">
          <h2>Kiểm tra ({allIssues.length})</h2>
          {allIssues.length ? <ul>{allIssues.map((issue, index) => <li key={`${issue.code}-${issue.room_id ?? "floor"}-${index}`}>
            <button type="button" onClick={() => issue.room_id && setSelected([issue.room_id])}><strong>{issue.rule}</strong> · {issue.message}</button>
          </li>)}</ul> : <p>Không có vi phạm R1–R6, R11 và mã trùng cục bộ.</p>}
          <button type="button" disabled={!draftId || busy} onClick={async () => {
            if (!draftId) { setMessage("Lưu nháp trước để gọi kiểm tra máy chủ."); return; }
            setBusy(true); setError(null);
            try {
              const result = await request<{ valid: boolean; issues: Issue[] }>(`/api/editor/floor-layout/change-sets/${encodeURIComponent(draftId)}/validate`, token, { method: "POST", body: "{}" });
              setServerIssues(result.issues); setMessage(result.valid ? "Máy chủ xác nhận bố trí hợp lệ." : "Máy chủ phát hiện lỗi. Xem danh sách kiểm tra.");
            } catch (cause) { setError(toApiProblem(cause)); }
            finally { setBusy(false); }
          }}>Kiểm tra phía máy chủ</button>
        </section>
      </aside>
    </div>
    <footer className="floor-editor-footer">Draft {draftId ?? "chưa lưu"} · {dirty ? "có thay đổi chưa lưu" : "đã lưu"} · tự lưu mỗi 30 giây. Hình học tầng seed là giả.</footer>
  </main>;
}

function toApiProblem(error: unknown): ApiProblem {
  return error instanceof Error ? error as ApiProblem : new Error("Không thể xử lý yêu cầu.");
}

function tokenHasConfigPermission(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as { role?: string; permissions?: unknown; scope?: string };
    return payload.role === "Admin" || (Array.isArray(payload.permissions) && payload.permissions.includes("config.edit"))
      || payload.scope?.split(/\s+/).includes("config.edit") === true;
  } catch { return false; }
}
