FROM node:24-slim AS build
WORKDIR /app
COPY package*.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY package*.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --omit=optional -w server
COPY server/src server/src
COPY server/migrations server/migrations
COPY --from=build /app/web/dist web/dist
USER node
EXPOSE 4000
CMD ["node", "server/src/main.ts"]
