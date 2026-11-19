# Booth Cloud on Fly (see cloud/DEPLOY.md). Pinned to the Bun the Mac runs (`bun --version`).
FROM oven/bun:1.2.21
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# The cloud imports shared modules through $lib, which resolves via the
# tsconfig SvelteKit generates; the phone app is built into cloud/public.
# Rendering the phone app's fallback page runs the desktop's server hook, which
# opens a library under ~/.booth, takes a boot backup and starts source syncs.
# Keep that inert here: no syncs, and a scratch home removed in the same layer
# so no throwaway desktop library ends up in the image.
RUN HOME=/tmp/booth-build BOOTH_NO_SYNC=1 BOOTH_SYNC_INTERVAL_MINUTES=0 \
      sh -c 'bunx svelte-kit sync && bun run build:cloud && bun run check:cloud' \
    && rm -rf /tmp/booth-build
ENV BOOTH_CLOUD_DATA=/data PORT=8787 BOOTH_CLOUD_BEHIND_FLY=1
EXPOSE 8787
CMD ["bun", "cloud/server.ts"]
