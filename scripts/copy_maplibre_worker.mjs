import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

const projectRoot = process.cwd();
const source = path.join(projectRoot, "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs");
const destinationDirectory = path.join(projectRoot, "public");
const destination = path.join(destinationDirectory, "maplibre-gl-worker.mjs");

await mkdir(destinationDirectory, { recursive: true });
await copyFile(source, destination);
console.log("Prepared the MapLibre worker at /maplibre-gl-worker.mjs.");
