# The usage-numbers receiver on Fly (see usage/DEPLOY.md). Built from the repo
# root, but only these files go in: it shares nothing else with booth.
FROM oven/bun:1.2.21
WORKDIR /app
COPY usage/ usage/
COPY src/lib/usageReport.ts src/lib/usageReport.ts
ENV BOOTH_USAGE_DATA=/data PORT=8788
EXPOSE 8788
# Starts as root only to give the data volume to the `bun` user, then runs the
# server as `bun` (see usage/docker-entrypoint.sh).
ENTRYPOINT ["/app/usage/docker-entrypoint.sh"]
CMD ["bun", "usage/server.ts"]
