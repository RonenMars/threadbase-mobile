---
name: native-deps
description: Sync the iOS native side after a dependency change - duplicate-module check, pod install, Podfile.lock noise reset, and the files that commit together. Use after package.json or package-lock.json changes, or when ios/Podfile.lock shows a diff you did not intend.
---

# native-deps

`ios/` is committed, so a JS dependency change is finished only when the lockfiles agree.
Run these from the repo root, in order.

## Steps

1. **Install.** Use `npx expo install <pkg>` for anything Expo versions, `npm install <pkg>` otherwise.
   `package.json` → `expo.install.exclude` lists the packages pinned by hand (jest among them); leave those versions alone.

2. **Check for duplicate native modules.**

   ```bash
   npm run check:native-deps
   ```

   It fails only on a native module present at two versions. That case compiles, passes every test and crashes at launch, so treat a failure as a blocker and fix the version skew before going on.

3. **Install pods through Bundler.**

   ```bash
   cd ios && bundle exec pod install && cd ..
   ```

   The `Gemfile` pins CocoaPods 1.17.0. A bare `pod install` uses whatever is on the machine and rewrites the `COCOAPODS:` line of the lockfile.

4. **Drop path noise.**

   ```bash
   ./scripts/reset-podfile-lock-path-noise.sh
   ```

   Four `SPEC CHECKSUM`s (`ExpoModulesCore`, `ExpoWidgets`, `hermes-engine`, `RNSentry`) encode the checkout's absolute path and differ on every machine and worktree.
   The script reverts `ios/Podfile.lock` when those are the only lines that moved and copies it over `ios/Pods/Manifest.lock`, which Xcode compares at build time.
   Revert the lockfile through this script only: restoring it by hand leaves `Manifest.lock` behind and the next archive fails with "The sandbox is not in sync with the Podfile.lock".
   If the script prints nothing, the diff is real and stays.

5. **Settle the Xcode project.** If `ios/Threadbase.xcodeproj/project.pbxproj` changed, the reordering is real and gets committed, once it is stable:

   ```bash
   shasum ios/Threadbase.xcodeproj/project.pbxproj
   cd ios && bundle exec pod install && cd .. && ./scripts/reset-podfile-lock-path-noise.sh
   shasum ios/Threadbase.xcodeproj/project.pbxproj   # same hash as before
   ```

6. **Commit together.** `package.json`, `package-lock.json`, `ios/Podfile.lock` and, when it changed, `project.pbxproj` go in one commit. The pre-commit hook runs the noise reset again on a staged `Podfile.lock`.

## Done when

- `npm run check:native-deps` exits 0.
- A second `bundle exec pod install` followed by the reset script leaves `git status` unchanged.
- `git diff --stat HEAD` lists only the files from step 6 plus the source change that needed the dependency.

Regenerating native folders is a different job: `npx expo prebuild --no-clean`, never the default clean mode. See "Native builds / prebuild" in `docs/troubleshooting.md`.
