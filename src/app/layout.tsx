import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro } from "next/font/google";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";

// Geist chỉ có subset latin → dấu tiếng Việt bị rơi sang font hệ thống, chữ không đồng nhất.
// Be Vietnam Pro vẽ sẵn đầy đủ dấu tiếng Việt.
const beVietnam = Be_Vietnam_Pro({
  variable: "--font-be-vietnam",
  subsets: ["latin", "vietnamese"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "PhenMap",
  description: "Bản đồ 2D và 2.5D khuôn viên Đại học Phenikaa.",
};

export const viewport: Viewport = {
  themeColor: "#fdfdfa",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="vi" className={`${beVietnam.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
