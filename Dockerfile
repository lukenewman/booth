# Booth Cloud on Fly (see cloud/DEPLOY.md). Pinned to the Bun the Mac runs (`bun --version`).
FROM oven/bun:1.2.21
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# The cloud imports shared modules through $lib, which resolves via the
# tsconfig SvelteKit generates; the phone app is built into cloud/public.
RUN bunx svelte-kit sync && bun run build:cloud && bun run check:cloud
ENV BOOTH_CLOUD_DATA=/data PORT=8787 BOOTH_CLOUD_BEHIND_FLY=1
EXPOSE 8787
# Starts as root only to give the data volume to the `bun` user, then runs the
# server as `bun` (see cloud/docker-entrypoint.sh).
ENTRYPOINT ["/app/cloud/docker-entrypoint.sh"]
CMD ["bun", "cloud/server.ts"]
