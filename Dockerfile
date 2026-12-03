# Hekayat Men Nour: production image. No secrets are baked in: pass them as runtime environment variables / host secrets.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# onnxruntime-node (locked 1.30.0) bundles its CPU runtime and binding in the package. On linux/x64 its postinstall
# only downloads the OPTIONAL CUDA/TensorRT provider libraries (large). The app runs transformers.js on CPU, so
# the documented opt-out is set for this build stage only. Install scripts are NOT globally disabled: esbuild,
# protobufjs and the rest run normally.
ENV ONNXRUNTIME_NODE_INSTALL=skip
RUN npm ci
ENV ONNXRUNTIME_NODE_INSTALL=
COPY . .
RUN npm run build
# Build tools (vite, eslint, workbox...) are devDependencies; tsx (the server runner) is a runtime dependency.
# Simulated outside Docker: npm ci --omit=dev + tsx server.ts answered /healthz, /readyz and / (see docs/V5_1_TEST_REPORT.md).
RUN npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production
# ffmpeg/ffprobe are required for video export and image inspection.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app /app
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
# The host sets PORT (Cloud Run, Render). 3000 is only the local default. The server listens on 0.0.0.0.
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx", "tsx", "server.ts"]
