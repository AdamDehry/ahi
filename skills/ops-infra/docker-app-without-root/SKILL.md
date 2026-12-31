---
name: docker-app-without-root
description: Run an app that only ships as a Docker image/compose stack on a Linux server with no docker, no sudo and no unprivileged user namespaces — pull the image's prebuilt tree from the registry by digest, run it on the image's own runtime, unpack Postgres/Redis with apt-get download + dpkg -x, swap heavy sidecars for single-binary equivalents, and run it all as memory-capped user systemd units behind loopback. Use when a brief says "self-host X" and X's docs say docker compose. Not for apps you build from source anyway, or boxes where rootless podman works.
version: 1.0.0
category: ops-infra
private: false
last_verified: 2026-12-30
verified_by: skills-audit
---

# docker-app-without-root

The image is just a tarball of files. Take the files, not the container.

## When to use

- The app's only supported install is `docker compose up`, and the server has no docker and no root.
- `unshare -Ur true` fails ("write failed /proc/self/uid_map"): AppArmor's `apparmor_restrict_unprivileged_userns=1`
  rules out rootless podman, bubblewrap and every other container runtime.

## Steps

1. **Read the Dockerfile first.** You need the base (glibc Debian/Ubuntu runs on the host; Alpine/musl does not),
   the runtime version (`FROM node:22…`), the start command, and any reverse proxy config it copies in.
2. **Size it.** Fetch the manifest anonymously (`GET https://ghcr.io/token?scope=repository:<repo>:pull`, then
   `/v2/<repo>/manifests/<tag>` with OCI Accept headers) and add up the layer sizes. Expect roughly 2.5x that on disk.
3. **Pull only what runs.** Write or copy a fetcher that downloads each blob, checks its sha256 against the digest,
   applies layers in order (handling `.wh.` and `.wh..wh..opq` whiteouts), and extracts only a keep-list
   (the app dir, `/usr/local/bin/node`, the proxy binary). Use Python `tarfile` with `filter="tar"`; it also
   materialises hardlinks whose targets you skipped. Stage to `<dest>.partial` and rename only when complete.
   Run it in `systemd-run --user --scope -p MemoryMax=1200M`.
4. **Run on the image's own runtime binary** (e.g. `opt/image/usr/local/bin/node`). Its native addons were built
   for that ABI, so the host's Node version is irrelevant.
5. **Databases without root:** `apt-get download postgresql-NN libpq5 redis-tools libjemalloc2 liblzf1`, then
   `dpkg -x` each into its own tree. Check with `ldd … | grep -c 'not found'`. initdb needs
   `LD_LIBRARY_PATH=<tree>/usr/lib/x86_64-linux-gnu` for libpq. `redis-server` is a symlink to `redis-check-rdb`
   (it picks its mode from its own name). Bootstrap roles in `postgres --single` with SQL on stdin: no server,
   no client, no password in argv.
6. **Replace heavy sidecars.** The Temporal + Postgres + Elasticsearch trio becomes
   `temporal server start-dev --headless --db-filename <file>.db` (about 200 MB, keeps custom search attributes).
   Look for the same kind of single-binary dev server for other sidecars.
7. **Loopback only.** Grep the app for `listen(`. Many servers bind every interface. Preload a guard
   (`node --require loopback-only.cjs` that puts host-less `net.Server.listen` calls on 127.0.0.1) and confirm
   with `ss -ltn`.
8. **Units:** one `<app>.slice` with `MemoryMax` for the whole stack, plus a cap per service,
   `MemorySwapMax=0`, `EnvironmentFile=` pointing at 0600 secrets, `Restart=on-failure`, and
   `SuccessExitStatus=143` for Node. Use a `<app>.target` to start everything, and a oneshot for migrations.
9. **Preview from a session that may not run systemctl:** run each installed unit's `[Service]` lines through
   `systemd-run --user --unit=<app>-preview-<name> --collect -p <line>…`. That way the preview tests the real
   definitions, and transient units don't inherit your session's env. Cutover is
   `systemctl --user stop '<app>-preview-*'`, then start the target.
10. **Measure:** read `memory.current`, `memory.peak` and `memory.events` from the slice's cgroup. A `max` count
    above zero means the cap is throttling, so raise it before go-live.

## Gotchas

- The image's monorepo layout matters: pnpm hoists packages like `next` to the root `node_modules`, so point
  ExecStart at the root path, not `apps/<x>/node_modules`.
- A crash-looping transient unit can't be stopped without systemctl. Make it succeed, or ask the operator.
  So get paths right before `systemd-run`, and always set `SuccessExitStatus` before you need to stop one by pid.
- Check that the processes' env holds only what you gave them: count names only, from `/proc/<pid>/environ`.
- `DISABLE_REGISTRATION`-style flags often still allow the first account. Create the admin before exposing the app.

## Related skills

`oom-safe-test-runs`, `cron-job-pattern`, `credential-lookup`, `postiz-social-posting`.
