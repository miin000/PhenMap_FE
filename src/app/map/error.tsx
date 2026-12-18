"use client";

export default function MapError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="campus-app"><section className="map-error" role="alert">
    <p>Không thể mở bản đồ lúc này.</p>
    <button type="button" onClick={reset}>Thử lại</button>
  </section></main>;
}
