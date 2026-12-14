FROM node:24.22.1-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 libseccomp2 && rm -rf /var/lib/apt/lists/*
WORKDIR /job
COPY --chown=node:node worker.mjs supervise.py profiles.json ./
COPY --chown=node:node sdk/index.js ./sdk/index.js
USER node
ENTRYPOINT ["/usr/bin/sleep", "infinity"]
