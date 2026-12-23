FROM oven/bun:1.4.5
RUN apt-get update \
  && apt-get install -y --no-install-recommends git bubblewrap ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.8.0 \
  && npm install -g --ignore-scripts @anthropic-ai/claude-code@2.1.352
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
ENTRYPOINT ["bun", "app/cli.ts"]
