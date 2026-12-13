---
name: worktree-bootstrap
description: Make a fresh git worktree of this repo usable - real node_modules, patches, route types, env file, and a typecheck and jest run proven to have executed. Use right after creating a worktree, or when a worktree reports a clean typecheck, "No tests found", a silent jest, or a bundle without your changes.
---

# worktree-bootstrap

A new worktree has no `node_modules`, no `.expo/` and no env files. Every check run before this skill finishes can pass without having run.
Run from the worktree root. `MAIN` is the main checkout:

```bash
MAIN="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
```

## Steps

1. **Location.** The worktree sits outside the repo root and outside any `.claude/` directory. Jest ignores every path containing `/.claude/`, so a worktree there reports "No tests found".

2. **Install real dependencies.** Remove a symlink first; `npm ci` through a linked `node_modules` empties the main checkout's.

   ```bash
   [ -L node_modules ] && rm node_modules
   if cmp -s package-lock.json "${MAIN}/package-lock.json" && npm --prefix "${MAIN}" ls --depth=0 >/dev/null 2>&1; then
     cp -Rc "${MAIN}/node_modules" ./node_modules   # APFS clone, about 35 s, no extra disk
   else
     npm ci                                          # about 80 s
   fi
   npm ls --depth=0 >/dev/null && echo deps-ok
   ```

   The clone needs both conditions: identical lockfiles, and a main checkout whose own install matches its lockfile (`npm ls` exits 0). A main checkout that pulled without reinstalling passes the first and fails the second. Off APFS, use `npm ci`.
   Metro resolves a symlinked `node_modules` into the main checkout and bundles that tree's code.
   After `npm ci --ignore-scripts`, run `npx patch-package`: the `react-native-css` patch is applied by `postinstall`.

3. **Generate route types.**

   ```bash
   ./scripts/generate-route-types.sh
   ls .expo/types/router.d.ts
   ```

   Without that file `Href` degrades and `tsc` accepts any route string. The script boots Metro on port 8099 for up to 120 s; set `ROUTE_TYPES_PORT` if the port is taken.

4. **Env file, when the task bundles the app.** `EXPO_PUBLIC_*` values are inlined from `.env.local`, which is gitignored and so absent here.

   ```bash
   [ -f "${MAIN}/.env.local" ] && cp "${MAIN}/.env.local" .env.local
   ```

   Copy it; never print it.

5. **Prove the toolchain ran.**

   ```bash
   npx tsc --noEmit --pretty false > /tmp/tsc.txt 2>&1; echo "exit=$?"; grep -c 'error TS' /tmp/tsc.txt; head -5 /tmp/tsc.txt
   npx jest --ci --forceExit --watchman=false __tests__/unit/react-native-css-shim-coverage.test.js 2>&1 | grep -E '^(PASS|FAIL|Tests:)'
   ```

   `tsc` must exit 0 with zero `error TS` lines. "This is not the tsc command you are looking for" means the install is incomplete.
   Jest must print `PASS` and a `Tests:` line; that suite fails when the `react-native-css` patch is missing, so it proves the patch too. "No tests found" exits 0 and proves nothing.
   `--watchman=false` matters on the first jest run: watchman crawls the unknown root and jest waits on it with no output.

6. **Native build from this worktree, when needed.** `cd ios && bundle exec pod install && cd .. && ./scripts/reset-podfile-lock-path-noise.sh`. The reset reverts the path checksums the new location produced.

## Done when

- `node_modules` is a real directory (`[ -d node_modules ] && [ ! -L node_modules ]`) and `npm ls --depth=0` exits 0.
- `.expo/types/router.d.ts` exists.
- `tsc` exited 0 with zero `error TS` lines and the jest run printed `PASS`.
- `git status` shows nothing the bootstrap created.

More symptoms and their causes: "Measuring the wrong thing" and "Jest test suites" in `docs/troubleshooting.md`.
