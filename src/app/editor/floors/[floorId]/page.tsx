import FloorEditor from "./FloorEditor";

export const instant = false;

export default async function FloorEditorPage({ params }: { params: Promise<{ floorId: string }> }) {
  const { floorId } = await params;
  return <FloorEditor floorId={floorId} />;
}
