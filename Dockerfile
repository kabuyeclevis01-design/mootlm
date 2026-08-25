FROM node:20.9.0-bullseye

ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    HF_HOME=/root/.cache/huggingface

WORKDIR /app

# Ensure /tmp permissions for native addon installer scripts (onnxruntime-node)
RUN mkdir -p /tmp && chmod 1777 /tmp

# Install node_modules including devDependencies needed for the build
COPY package.json package-lock.json ./
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
RUN npm ci --include=dev

# Copy full application source and build Next.js app
COPY . .
RUN npm run build

# Ensure data bind-mount fallback directory and model cache directory exist
RUN mkdir -p /app/data /root/.cache/huggingface

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "run", "start"]

