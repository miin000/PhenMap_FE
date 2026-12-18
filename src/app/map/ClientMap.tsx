"use client";

import dynamic from "next/dynamic";

const CampusMap = dynamic(() => import("../CampusMap"), {
  ssr: false,
  loading: () => <main className="campus-app"><p className="map-loading" role="status">Đang mở bản đồ…</p></main>,
});

export default function ClientMap() {
  return <CampusMap />;
}
