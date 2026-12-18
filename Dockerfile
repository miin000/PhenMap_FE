FROM node:24-alpine AS dependencies
WORKDIR /workspace/phen-map
COPY phen-map/package.json phen-map/package-lock.json ./
COPY packages/layout-rules /workspace/packages/layout-rules
RUN npm ci

FROM dependencies AS build
WORKDIR /workspace/phen-map
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
COPY phen-map/ .
COPY packages/layout-rules /workspace/packages/layout-rules
RUN npm run build

FROM node:24-alpine AS runtime
WORKDIR /workspace/phen-map
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /workspace/phen-map/public ./public
COPY --from=build --chown=node:node /workspace/phen-map/.next/standalone/phen-map/ ./
COPY --from=build --chown=node:node /workspace/phen-map/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
