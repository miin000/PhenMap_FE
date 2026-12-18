# PhenMap web

Next.js client for the Phenikaa campus map. Map data comes from the NestJS API in `../api`; the browser calls `NEXT_PUBLIC_API_URL/api/map/layers` and `NEXT_PUBLIC_API_URL/api/map/features`.

## Run locally

Configure `NEXT_PUBLIC_API_URL=http://localhost:3001` in `.env.local`, then:

```bash
npm install
npm run dev
```

Start the NestJS API separately using the instructions in `../api/README.md`.

The map data pipeline and Neon migrations live in `../api/`. The app displays populated GeoPackage layers in 2D and 2.5D.
