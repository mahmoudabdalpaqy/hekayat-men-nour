# Hugging Face Docker Space. Builds the app from the public GitHub repo, so this Space repo holds no code and no secrets.
# Bump REPO_REF (or the cache-bust ARG) to rebuild from a newer commit.
FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
ARG REPO_URL=https://github.com/mahmoudabdalpaqy/hekayat-men-nour.git
ARG REPO_REF=dev/v6.3
ARG CACHE_BUST=1
WORKDIR /app
RUN git clone --depth 1 --branch "$REPO_REF" "$REPO_URL" . && git log -1 --oneline
ENV ONNXRUNTIME_NODE_INSTALL=skip
RUN npm ci
ENV ONNXRUNTIME_NODE_INSTALL=
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=7860 TRUST_PROXY=1 EMBEDDING_PROVIDER=none DATA_DIR=/app/data
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app /app
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 7860
CMD ["npx", "tsx", "server.ts"]
