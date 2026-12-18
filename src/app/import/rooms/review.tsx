"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type StageKind = "room" | "group" | "review";
type StageRow = {
  id: string;
  row_kind: StageKind;
  source_sheet: string;
  source_row: number;
  raw_line: string;
  building_code: string | null;
  floor_level: number | null;
  room_code: string | null;
  room_type: string | null;
  group_key: string | null;
  room_name: string | null;
  capacity: number | null;
  position_note: string | null;
  issue: string | null;
  is_inferred: boolean;
  status: "pending" | "confirmed" | "rejected";
  parsed: Record<string, unknown>;
};
type Batch = {
  id: string;
  source_file: string;
  status: string;
  row_count: number;
  pending_count: number;
  confirmed_count: number;
  rejected_count: number;
  rows: StageRow[];
};

const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/\/+$/, "");

export default function RoomImportReview() {
  const [token, setToken] = useState("");
  const [connected, setConnected] = useState(false);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [buildingFilter, setBuildingFilter] = useState("all");
  const [floorFilter, setFloorFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("pending");
  const [rowCorrections, setRowCorrections] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(`${apiBase}/api${path}`, { ...init, headers });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status}).`);
    return body;
  }, [token]);

  const loadBatches = useCallback(async (preferredId?: string) => {
    const items = await request("/import/rooms") as Batch[];
    setBatches(items);
    const nextId = preferredId ?? batch?.id ?? items[0]?.id;
    if (nextId) {
      const detail = await request(`/import/rooms/${nextId}`) as Batch;
      setBatch(detail);
      setSelectedId((current) => detail.rows.some((row) => row.id === current) ? current : detail.rows[0]?.id ?? "");
    } else {
      setBatch(null);
      setSelectedId("");
    }
  }, [batch?.id, request]);

  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    void request("/import/rooms").then(async (items: Batch[]) => {
      if (cancelled) return;
      setBatches(items);
      const first = items[0];
      if (first) {
        const detail = await request(`/import/rooms/${first.id}`) as Batch;
        if (!cancelled) {
          setBatch(detail);
          setSelectedId(detail.rows[0]?.id ?? "");
        }
      }
      setError("");
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "Không tải được lô nhập.");
    });
    return () => { cancelled = true; };
  }, [connected, request]);

  const selected = batch?.rows.find((row) => row.id === selectedId) ?? null;
  const corrections: Record<string, string> = selected ? {
      building_code: selected.building_code ?? "",
      floor_level: selected.floor_level == null ? "" : String(selected.floor_level),
      room_code: selected.room_code ?? "",
      room_type: selected.room_type ?? "",
      room_name: selected.room_name ?? "",
      capacity: selected.capacity == null ? "" : String(selected.capacity),
      group_key: selected.group_key ?? "",
      position_note: selected.position_note ?? "",
      member_codes: Array.isArray(selected.parsed.member_codes) ? selected.parsed.member_codes.join(", ") : "",
      reviewed_result: typeof selected.parsed.reviewed_result === "string" ? selected.parsed.reviewed_result : "",
      ...rowCorrections[selected.id],
    } : {};

  function changeCorrection(field: string, value: string) {
    if (!selected) return;
    setRowCorrections((current) => ({
      ...current,
      [selected.id]: { ...current[selected.id], [field]: value },
    }));
  }

  const buildings = useMemo(() => [...new Set(batch?.rows.map((row) => row.building_code).filter(Boolean) ?? [])].sort(), [batch]);
  const floors = useMemo(() => [...new Set((batch?.rows ?? [])
    .filter((row) => buildingFilter === "all" || row.building_code === buildingFilter)
    .map((row) => row.floor_level).filter((level): level is number => level !== null))].sort((a, b) => a - b), [batch, buildingFilter]);
  const filteredRows = useMemo(() => (batch?.rows ?? []).filter((row) =>
    (buildingFilter === "all" || row.building_code === buildingFilter)
    && (floorFilter === "all" || row.floor_level === Number(floorFilter))
    && (kindFilter === "all" || row.row_kind === kindFilter)
    && (statusFilter === "all" || row.status === statusFilter)), [batch, buildingFilter, floorFilter, kindFilter, statusFilter]);

  async function connect() {
    setBusy(true); setError("");
    try {
      const items = await request("/import/rooms") as Batch[];
      setBatches(items);
      if (items[0]) {
        const detail = await request(`/import/rooms/${items[0].id}`) as Batch;
        setBatch(detail); setSelectedId(detail.rows[0]?.id ?? "");
      }
      setConnected(true); setMessage("Đã kết nối vùng staging nhập phòng.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không thể kết nối API.");
    } finally { setBusy(false); }
  }

  async function uploadWorkbook() {
    if (!file) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const form = new FormData(); form.set("file", file);
      const result = await request("/import/rooms", { method: "POST", body: form }) as { batch_id: string; duplicate_upload: boolean };
      await loadBatches(result.batch_id);
      setMessage(result.duplicate_upload ? "Workbook này đã có trong staging; mở lại lô hiện có." : "Đã nạp Excel vào staging.");
      setFile(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không nạp được workbook.");
    } finally { setBusy(false); }
  }

  function correctionPayload(row: StageRow): Record<string, unknown> {
    const common = {
      building_code: corrections.building_code.trim().toUpperCase(),
      floor_level: corrections.floor_level ? Number(corrections.floor_level) : null,
    };
    if (row.row_kind === "room") return {
      ...common, room_code: corrections.room_code.trim(), room_type: corrections.room_type.trim().toUpperCase(),
      room_name: corrections.room_name.trim(), capacity: corrections.capacity ? Number(corrections.capacity) : null,
      group_key: corrections.group_key.trim() || null, position_note: corrections.position_note.trim() || null,
    };
    if (row.row_kind === "group") return {
      ...common, group_key: corrections.group_key.trim(),
      member_codes: corrections.member_codes.split(",").map((value) => value.trim()).filter(Boolean),
      position_note: corrections.position_note.trim() || null,
    };
    return { ...common, reviewed_result: corrections.reviewed_result.trim() || null };
  }

  async function updateSelected(status: "confirmed" | "rejected") {
    if (!batch || !selected) return;
    setBusy(true); setError("");
    try {
      await request(`/import/rooms/${batch.id}/rows/${selected.id}`, {
        method: "PATCH", body: JSON.stringify({ status, corrections: correctionPayload(selected) }),
      });
      setRowCorrections((current) => { const next = { ...current }; delete next[selected.id]; return next; });
      await loadBatches(batch.id);
      setMessage(status === "confirmed" ? "Đã xác nhận dòng staging." : "Đã từ chối dòng staging.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không cập nhật được dòng staging.");
    } finally { setBusy(false); }
  }

  async function confirmAll() {
    if (!batch || !window.confirm(`Xác nhận ${batch.pending_count} dòng đang chờ? Phòng/nhóm đủ điều kiện sẽ được tạo trong trạng thái chưa đặt.`)) return;
    setBusy(true); setError("");
    try {
      const result = await request(`/import/rooms/${batch.id}/confirm`, {
        method: "POST", body: JSON.stringify({ confirm_all: true }),
      }) as { rooms: number; groups: number; batch_status: string };
      await loadBatches(batch.id);
      setMessage(`Đã xác nhận lô. Phòng nguồn: ${result.rooms}; nhóm liền kề: ${result.groups}; trạng thái: ${result.batch_status}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không xác nhận được lô.");
    } finally { setBusy(false); }
  }

  return <main className="room-import-page">
    <header className="room-import-header">
      <div><p className="campus-eyebrow">PHENMAP · QUẢN TRỊ DỮ LIỆU</p><h1>Xác minh nhập liệu phòng</h1>
        <p>Workbook Excel là nguồn nhập. Mã phòng giữ riêng; BP được lưu trong ghi chú vị trí.</p></div>
      <a href="/map">Về bản đồ</a>
    </header>

    <section className="room-import-connect" aria-label="Kết nối API">
      <label>JWT quản trị<input aria-label="JWT quản trị" type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Dán token Admin hoặc Facility Manager" /></label>
      <button type="button" onClick={connect} disabled={!token || busy}>{busy ? "Đang kết nối…" : "Kết nối staging"}</button>
      <label className="room-import-file">Workbook .xlsx<input aria-label="Workbook .xlsx" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      <button type="button" onClick={uploadWorkbook} disabled={!connected || !file || busy}>Nạp vào staging</button>
    </section>

    {error && <p className="room-import-error" role="alert">{error}</p>}
    {message && <p className="room-import-message" role="status">{message}</p>}

    {connected && <>
      <section className="room-import-summary" aria-label="Tóm tắt lô nhập">
        <label>Lô nhập<select value={batch?.id ?? ""} onChange={(event) => void loadBatches(event.target.value)}>
          {batches.map((item) => <option key={item.id} value={item.id}>{item.source_file} · {item.status}</option>)}
        </select></label>
        <div><strong>{batch?.pending_count ?? 0}</strong><span>chờ xác minh</span></div>
        <div><strong>{batch?.confirmed_count ?? 0}</strong><span>đã xác nhận</span></div>
        <div><strong>{batch?.rejected_count ?? 0}</strong><span>đã từ chối</span></div>
        <button type="button" className="room-import-confirm-all" onClick={confirmAll} disabled={!batch?.pending_count || busy}>Xác nhận mọi dòng đang chờ</button>
      </section>

      <section className="room-import-workspace">
        <div className="room-import-list-panel">
          <div className="room-import-filters">
            <label>Tòa<select value={buildingFilter} onChange={(event) => { setBuildingFilter(event.target.value); setFloorFilter("all"); }}><option value="all">Tất cả</option>{buildings.map((code) => <option key={code}>{code}</option>)}</select></label>
            <label>Tầng<select value={floorFilter} onChange={(event) => setFloorFilter(event.target.value)}><option value="all">Tất cả</option>{floors.map((level) => <option key={level} value={level}>{level}</option>)}</select></label>
            <label>Loại dòng<select value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}><option value="all">Tất cả</option><option value="review">Cần xác minh</option><option value="group">Nhóm liền kề</option><option value="room">Phòng</option></select></label>
            <label>Trạng thái<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="pending">Chờ xác minh</option><option value="confirmed">Đã xác nhận</option><option value="rejected">Đã từ chối</option><option value="all">Tất cả</option></select></label>
          </div>
          <div className="room-import-table-wrap"><table className="room-import-table">
            <thead><tr><th>Dòng</th><th>Tòa / tầng</th><th>Mã / nhóm</th><th>Cảnh báo</th><th>Trạng thái</th></tr></thead>
            <tbody>{filteredRows.map((row) => <tr key={row.id} aria-selected={row.id === selectedId} onClick={() => setSelectedId(row.id)}>
              <td><span className={`room-import-kind is-${row.row_kind}`}>{kindLabel(row.row_kind)}</span><small>{row.source_sheet} · {row.source_row}</small></td>
              <td>{row.building_code ?? "—"} / {row.floor_level ?? "—"}</td>
              <td>{row.room_code ?? row.group_key ?? String(row.parsed.sequence ?? "—")}{row.is_inferred && <b className="room-import-inferred">Suy luận</b>}</td>
              <td>{row.issue ?? "—"}</td>
              <td><span className={`room-import-status is-${row.status}`}>{statusLabel(row.status)}</span></td>
            </tr>)}</tbody>
          </table>{filteredRows.length === 0 && <p className="room-import-empty">Không có dòng phù hợp bộ lọc.</p>}</div>
        </div>

        <aside className="room-import-detail" aria-label="Chi tiết dòng đang chọn">
          {selected ? <>
            <div className="editor-section-heading"><div><p className="campus-eyebrow">{kindLabel(selected.row_kind)} · dòng {selected.source_row}</p><h2>{selected.room_code ?? selected.group_key ?? `Mục ${selected.parsed.sequence ?? ""}`}</h2></div><span className={`room-import-status is-${selected.status}`}>{statusLabel(selected.status)}</span></div>
            {selected.issue && <div className="room-import-warning"><strong>Cần xác minh</strong><p>{selected.issue}</p><small>{String(selected.parsed.temporary_interpretation ?? "")}</small></div>}
            <div className="room-import-edit-grid">
              <label>Tòa<input value={corrections.building_code ?? ""} onChange={(event) => changeCorrection("building_code", event.target.value)} /></label>
              <label>Tầng<input type="number" value={corrections.floor_level ?? ""} onChange={(event) => changeCorrection("floor_level", event.target.value)} /></label>
              {selected.row_kind === "room" && <>
                <label>Mã phòng<input value={corrections.room_code ?? ""} onChange={(event) => changeCorrection("room_code", event.target.value)} /></label>
                <label>Loại<select value={corrections.room_type ?? ""} onChange={(event) => changeCorrection("room_type", event.target.value)}><option value="LT">LT · Phòng thường</option><option value="HT">HT · Hội trường</option><option value="CV">CV · Công vụ</option><option value="PM">PM · Phòng máy</option></select></label>
                <label>Tên phòng<input value={corrections.room_name ?? ""} onChange={(event) => changeCorrection("room_name", event.target.value)} /></label>
                <label>Sức chứa<input type="number" value={corrections.capacity ?? ""} onChange={(event) => changeCorrection("capacity", event.target.value)} /></label>
                <label>Khóa nhóm<input value={corrections.group_key ?? ""} onChange={(event) => changeCorrection("group_key", event.target.value)} /></label>
                <label>Ghi chú vị trí<input value={corrections.position_note ?? ""} onChange={(event) => changeCorrection("position_note", event.target.value)} /></label>
              </>}
              {selected.row_kind === "group" && <>
                <label>Khóa nhóm<input value={corrections.group_key ?? ""} onChange={(event) => changeCorrection("group_key", event.target.value)} /></label>
                <label className="room-import-wide">Mã phòng riêng trong nhóm<input value={corrections.member_codes ?? ""} onChange={(event) => changeCorrection("member_codes", event.target.value)} /><small>Phân cách bằng dấu phẩy. Không gộp mã thành một phòng.</small></label>
                <label>Ghi chú vị trí<input value={corrections.position_note ?? ""} onChange={(event) => changeCorrection("position_note", event.target.value)} /></label>
              </>}
              {selected.row_kind === "review" && <label className="room-import-wide">Kết quả xác minh<input value={corrections.reviewed_result ?? ""} onChange={(event) => changeCorrection("reviewed_result", event.target.value)} placeholder="Ghi kết quả kiểm tra hoặc quyết định theo mặc định" /></label>}
            </div>
            {selected.row_kind === "review" && <details><summary>Dòng nguồn Excel</summary><pre>{selected.raw_line ?? JSON.stringify(selected.parsed, null, 2)}</pre></details>}
            <div className="room-import-actions"><button type="button" onClick={() => void updateSelected("rejected")} disabled={busy}>Từ chối dòng</button><button type="button" className="room-import-confirm-all" onClick={() => void updateSelected("confirmed")} disabled={busy}>Lưu sửa và xác nhận</button></div>
          </> : <p>Chọn một dòng staging để xem và xác minh.</p>}
        </aside>
      </section>
    </>}
  </main>;
}

function kindLabel(kind: StageKind) {
  return kind === "room" ? "Phòng" : kind === "group" ? "Nhóm liền kề" : "Cần xác minh";
}

function statusLabel(status: StageRow["status"]) {
  return status === "pending" ? "Chờ" : status === "confirmed" ? "Đã xác nhận" : "Từ chối";
}
