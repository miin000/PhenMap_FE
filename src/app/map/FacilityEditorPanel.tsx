"use client";

import type { Geometry, Polygon, MultiPolygon } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import { type FormEvent, useCallback, useMemo, useState } from "react";
import { FootprintDrawSession } from "./FootprintDrawSession";

type Floor = {
  id: string;
  level: number;
  name: string;
  sort_order: number;
  elevation_m: number;
  room_count: number;
  asset_count: number;
  is_synthetic: boolean;
};
type Building = {
  id: string;
  code: string;
  name: string;
  status: string;
  is_synthetic: boolean;
  footprint: Geometry;
  floors: Floor[];
};
type ApiError = Error & { status?: number; code?: string; details?: Record<string, unknown> };
type DraftResponse = { id: string };

const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/\/+$/, "");

async function request<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...init,
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const error = new Error(String(body.message ?? `API trả về HTTP ${response.status}.`)) as ApiError;
    error.status = response.status;
    error.code = typeof body.code === "string" ? body.code : undefined;
    error.details = body;
    throw error;
  }
  return body as T;
}

export function FacilityEditorPanel({ map, onClose }: { map: MapLibreMap; onClose: () => void }) {
  const [token, setToken] = useState("");
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [level, setLevel] = useState("");
  const [floorName, setFloorName] = useState("");
  const [floorEdit, setFloorEdit] = useState<string | null>(null);
  const [floorEditLevel, setFloorEditLevel] = useState("");
  const [floorEditName, setFloorEditName] = useState("");
  const [geometry, setGeometry] = useState<Polygon | MultiPolygon | null>(null);
  const [drawGeometry, setDrawGeometry] = useState<Polygon | MultiPolygon | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [creatingBuilding, setCreatingBuilding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [message, setMessage] = useState("");
  const selected = useMemo(() => buildings.find((building) => building.id === selectedId), [buildings, selectedId]);
  const sessionGeometry = creatingBuilding ? undefined : geometry;
  const onGeometry = useCallback((next: Polygon | MultiPolygon) => setDrawGeometry(next), []);

  async function loadBuildings(nextToken = token) {
    const result = await request<{ buildings: Building[] }>("/api/editor/buildings", nextToken);
    setBuildings(result.buildings);
    if (!selectedId && result.buildings[0]) selectBuilding(result.buildings[0]);
    else if (selectedId) {
      const current = result.buildings.find((item) => item.id === selectedId);
      if (current) selectBuilding(current);
    }
  }

  function selectBuilding(building: Building) {
    setSelectedId(building.id);
    setCode(building.code);
    setName(building.name);
    setGeometry(building.footprint as Polygon | MultiPolygon);
    setDrawGeometry(building.footprint as Polygon | MultiPolygon);
    setCreatingBuilding(false);
    setDrawing(false);
  }

  function beginCreateBuilding() {
    setSelectedId("");
    setCode("");
    setName("");
    setGeometry(null);
    setDrawGeometry(null);
    setCreatingBuilding(true);
    setDrawing(true);
    setError(null);
    setMessage("");
  }

  async function publishDraft(body: Record<string, unknown>) {
    const draft = await request<DraftResponse>("/api/editor/change-sets", token, {
      method: "POST", body: JSON.stringify(body),
    });
    const published = await request<{ dataset_version: string }>(`/api/editor/change-sets/${draft.id}/publish`, token, {
      method: "POST", body: "{}",
    });
    setMessage(`Đã publish dataset ${published.dataset_version}. Bản đồ sẽ tải lại theo phiên bản mới.`);
    window.setTimeout(() => window.location.reload(), 700);
  }

  async function saveBuilding() {
    if (!token) return;
    if (!code.trim() || !name.trim()) {
      setError(Object.assign(new Error("Mã và tên tòa nhà là bắt buộc."), { code: "VALIDATION_ERROR" }));
      return;
    }
    if (creatingBuilding && !drawGeometry) {
      setError(Object.assign(new Error("Hãy vẽ footprint polygon trên bản đồ trước."), { code: "FOOTPRINT_REQUIRED" }));
      return;
    }
    setBusy(true); setError(null); setMessage("");
    try {
      await publishDraft({
        entity_type: "building", operation: creatingBuilding ? "create" : "update",
        ...(creatingBuilding ? {} : { entity_id: selectedId }),
        payload: { code: code.trim(), name: name.trim(), ...(drawGeometry ? { footprint: drawGeometry } : {}) },
      });
    } catch (cause) { setError(asApiError(cause)); }
    finally { setBusy(false); }
  }

  async function saveFloor(operation: "create" | "update", floor?: Floor) {
    if (!selected || !token) return;
    const nextLevel = operation === "create" ? Number(level) : Number(floorEditLevel);
    const nextName = operation === "create" ? floorName.trim() : floorEditName.trim();
    if (!Number.isSafeInteger(nextLevel) || nextLevel < 1) {
      setError(Object.assign(new Error("Số tầng phải là số nguyên dương."), { code: "VALIDATION_ERROR" }));
      return;
    }
    const description = operation === "create"
      ? `Thêm tầng ${nextLevel} cho ${selected.code}. Số phòng và tài sản liên quan hiện tại: 0.`
      : `Đổi tầng ${floor?.level} thành tầng ${nextLevel} (${selected.code}). Phòng: ${floor?.room_count ?? 0}, tài sản: ${floor?.asset_count ?? 0}.`;
    if (!window.confirm(`${description}\n\nTiếp tục tạo bản nháp và publish dataset mới?`)) return;
    setBusy(true); setError(null); setMessage("");
    try {
      await publishDraft({
        entity_type: "floor", operation,
        ...(operation === "create" ? {} : { entity_id: floor!.id }),
        payload: { ...(operation === "create" ? { building_id: selected.id } : {}), level: nextLevel, ...(nextName ? { name: nextName } : {}) },
      });
    } catch (cause) { setError(asApiError(cause)); }
    finally { setBusy(false); }
  }

  async function deleteEntity(entityType: "building" | "floor", entityId: string, title: string) {
    if (!token) return;
    setBusy(true); setError(null); setMessage("");
    try {
      const impact = await request<{ impact: Record<string, number>; delete_mode: string }>(
        `/api/editor/${entityType === "building" ? "buildings" : "floors"}/${entityId}/impact`, token,
      );
      const detail = Object.entries(impact.impact).map(([key, count]) => `${key}: ${count}`).join("\n");
      const action = impact.delete_mode === "archive" ? "lưu trữ mềm" : "xóa cứng";
      if (!window.confirm(`${title}\nHành động: ${action}\n${detail}\n\nTạo bản nháp và publish?`)) return;
      await publishDraft({ entity_type: entityType, operation: "delete", entity_id: entityId,
        confirm_impact: true, payload: {} });
    } catch (cause) { setError(asApiError(cause)); }
    finally { setBusy(false); }
  }

  function beginFootprintEdit() {
    if (!selected) return;
    setCreatingBuilding(false);
    setGeometry(selected.footprint as Polygon | MultiPolygon);
    setDrawGeometry(selected.footprint as Polygon | MultiPolygon);
    setDrawing(false);
  }

  function setRedrawMode() {
    setDrawGeometry(null);
    setDrawing(true);
  }

  async function submitToken(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setMessage("");
    try { await loadBuildings(token); }
    catch (cause) { setError(asApiError(cause)); }
    finally { setBusy(false); }
  }

  return <div className="facility-editor-backdrop" role="presentation">
    <section className="facility-editor" role="dialog" aria-modal="true" aria-labelledby="facility-editor-title">
      <header className="facility-editor-header">
        <div><p className="campus-eyebrow">Facility Editor · E2</p><h2 id="facility-editor-title">Quản lý tòa nhà và tầng</h2></div>
        <button type="button" className="map-feature-close" onClick={onClose} aria-label="Đóng trình chỉnh sửa">×</button>
      </header>

      {!buildings.length && <form className="editor-token-form" onSubmit={submitToken}>
        <label>JWT phiên chỉnh sửa
          <input type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" placeholder="Dán token do hệ thống xác thực cấp" required />
        </label>
        <button type="submit" disabled={busy}>{busy ? "Đang xác thực…" : "Mở trình chỉnh sửa"}</button>
        <p>Token chỉ tồn tại trong bộ nhớ của tab hiện tại.</p>
      </form>}

      {buildings.length > 0 && <>
        <form className="editor-token-form editor-token-compact" onSubmit={submitToken}>
          <label>JWT phiên chỉnh sửa<input type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" aria-label="JWT phiên chỉnh sửa" /></label>
          <button type="submit" disabled={busy}>Tải lại dữ liệu</button>
        </form>
        <div className="editor-workspace">
          <aside className="editor-records">
            <div className="editor-section-heading"><h3>Tòa nhà ({buildings.length})</h3><button type="button" onClick={beginCreateBuilding} disabled={busy}>+ Tòa nhà</button></div>
            <div className="editor-building-list">
              {buildings.map((building) => <button type="button" key={building.id}
                className={selectedId === building.id ? "is-active" : ""} onClick={() => selectBuilding(building)}>
                <strong>{building.code}</strong><span>{building.name}</span><small>{building.floors.length} tầng{building.is_synthetic ? " · hình học giả" : ""}</small>
              </button>)}
            </div>
          </aside>
          <div className="editor-detail">
            {(selected || creatingBuilding) && <>
              <div className="editor-form-grid">
                <label>Mã tòa<input maxLength={32} value={code} onChange={(event) => setCode(event.target.value)} /></label>
                <label>Tên tòa<input maxLength={160} value={name} onChange={(event) => setName(event.target.value)} /></label>
              </div>
              <div className="editor-footprint-tools">
                {selected && !creatingBuilding && <button type="button" onClick={beginFootprintEdit}>Chỉnh footprint</button>}
                {selected && !creatingBuilding && <button type="button" onClick={setRedrawMode}>Vẽ lại polygon</button>}
                <button type="button" onClick={saveBuilding} disabled={busy}>{busy ? "Đang publish…" : creatingBuilding ? "Tạo tòa và publish" : "Lưu tòa và publish"}</button>
                {selected && !creatingBuilding && <button className="editor-danger" type="button" disabled={busy}
                  onClick={() => void deleteEntity("building", selected.id, `Lưu trữ tòa ${selected.code}`)}>Xóa tòa</button>}
              </div>
              <FootprintDrawSession map={map} initialGeometry={sessionGeometry} drawing={drawing} onGeometry={onGeometry} />
              {selected && <section className="editor-floor-section">
                <div className="editor-section-heading"><h3>Tầng của {selected.code}</h3><span>{selected.floors.length} tầng</span></div>
                <form className="editor-add-floor" onSubmit={(event) => { event.preventDefault(); void saveFloor("create"); }}>
                  <label>Tầng mới<input type="number" min={1} step={1} value={level} onChange={(event) => setLevel(event.target.value)} required /></label>
                  <label>Tên tầng<input value={floorName} onChange={(event) => setFloorName(event.target.value)} placeholder={`Tầng ${level || "…"}`} /></label>
                  <button type="submit" disabled={busy}>Thêm tầng</button>
                </form>
                <div className="editor-floor-list">
                  {selected.floors.map((floor) => <div className="editor-floor-row" key={floor.id}>
                    {floorEdit === floor.id ? <>
                      <label>Tầng<input type="number" min={1} step={1} value={floorEditLevel} onChange={(event) => setFloorEditLevel(event.target.value)} /></label>
                      <label>Tên<input value={floorEditName} onChange={(event) => setFloorEditName(event.target.value)} /></label>
                      <button type="button" disabled={busy} onClick={() => void saveFloor("update", floor)}>Lưu</button>
                      <button type="button" onClick={() => setFloorEdit(null)}>Hủy</button>
                    </> : <>
                      <strong>{floor.name}</strong><span>Phòng {floor.room_count} · tài sản {floor.asset_count}{floor.is_synthetic ? " · giả" : ""}</span>
                      <a className="editor-open-floor" href={`/editor/floors/${encodeURIComponent(floor.id)}`}>Mở Floor Editor</a>
                      <button type="button" onClick={() => { setFloorEdit(floor.id); setFloorEditLevel(String(floor.level)); setFloorEditName(floor.name); }}>Sửa</button>
                      <button className="editor-danger" type="button" disabled={busy}
                        onClick={() => void deleteEntity("floor", floor.id, `Lưu trữ ${floor.name} · ${selected.code}`)}>Xóa</button>
                    </>}
                  </div>)}
                </div>
              </section>}
            </>}
            {!selected && !creatingBuilding && <p>Chọn một tòa nhà hoặc tạo tòa mới.</p>}
          </div>
        </div>
      </>}
      {message && <p className="editor-success" role="status">{message}</p>}
      {error && <div className="editor-error" role="alert"><strong>{error.message}</strong>
        {error.details?.conflicts !== undefined ? <pre>{JSON.stringify(error.details.conflicts, null, 2)}</pre> : null}
        {error.details?.impact !== undefined ? <pre>{JSON.stringify(error.details.impact, null, 2)}</pre> : null}
      </div>}
      <footer className="facility-editor-footer">Mỗi publish tạo một dataset version mới. Footprint và seed tầng hiện mang nhãn dữ liệu giả.</footer>
    </section>
  </div>;
}

function asApiError(error: unknown): ApiError {
  return error instanceof Error ? error as ApiError : Object.assign(new Error("Không thể xử lý yêu cầu."), { code: "UNKNOWN" });
}
