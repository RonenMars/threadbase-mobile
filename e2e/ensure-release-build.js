#!/usr/bin/env node
'use strict'
const { execFileSync } = require('child_process')
const { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } = require('fs')
const os = require('os')
const path = require('path')

const BUNDLE_ID = 'com.ronenmars.threadbase'
const APP_NAME = 'Threadbase.app'
const REPO_ROOT = path.join(__dirname, '..')

// Both halves of the E2E workflow build and install the Release app themselves
// before this shared suite starts, and `E2E_PLATFORM` is set only there — so it
// is the signal for "the runner already did this". Keep the freshness/install
// guard below for every local path.
//
// iOS was missing from this list, and the cost was not a duplicate build: the
// workflow builds with `-derivedDataPath build/ios-ci`, which `findReleaseBuild`
// does not probe, so the script concluded there was no build at all and ran
// `expo run:ios --configuration Release` from scratch — which then holds Metro
// open and opens the dev-client URL. Run 31927177499 spent its whole 75-minute
// budget there and was cancelled without executing a single flow.
const RUNNER_INSTALLED = {
  android: 'Android Release APK was installed by the E2E runner.',
  ios: 'iOS Release build was installed by the E2E runner.',
}
if (RUNNER_INSTALLED[process.env.E2E_PLATFORM]) {
  console.log(RUNNER_INSTALLED[process.env.E2E_PLATFORM])
  process.exit(0)
}

// Set to reuse a build we know is stale (or can't prove is fresh) rather than
// rebuilding — mirrors e2e/check-sim.js's E2E_ALLOW_UNSUPPORTED_IOS escape hatch.
const ALLOW_STALE = process.env.E2E_ALLOW_STALE_BUILD === '1'
// metro.config.js bundles different Text components under this flag, so a build made
// with it is not interchangeable with one made without it at the same commit.
const BIG_TEXT = process.env.TB_DEV_BIG_TEXT === '1'
// Promo capture (and any other local path that must not stop for a human)
// rebuilds a stale .app with xcodebuild instead of failing or hanging in
// `expo run:ios`, which holds Metro open after the compile.
// `--rebuild-stale` is the same switch as an argument, because npm scripts cannot
// set an env var portably (cmd.exe has no `VAR=1 cmd`).
const REBUILD_STALE =
  process.env.E2E_REBUILD_STALE === '1' || process.argv.includes('--rebuild-stale')

// `expo run:ios --configuration Release` may emit the .app either into a
// project-local `ios/build/...` dir or (Expo's default) a hashed Xcode
// DerivedData dir. Probe both so the fast "reuse existing build" path can fire
// instead of always rebuilding from scratch. Returns the most recently built
// DerivedData match — see pickNewestBuild() — or null.
function findReleaseBuild() {
  const localPath = path.join(__dirname, '../ios/build/Build/Products/Release-iphonesimulator', APP_NAME)
  if (existsSync(localPath)) return localPath

  const derivedRoot = path.join(os.homedir(), 'Library/Developer/Xcode/DerivedData')
  if (!existsSync(derivedRoot)) return null
  const candidates = []
  for (const dir of readdirSync(derivedRoot)) {
    if (!dir.startsWith('Threadbase-')) continue
    const candidate = path.join(derivedRoot, dir, 'Build/Products/Release-iphonesimulator', APP_NAME)
    if (existsSync(candidate)) candidates.push({ path: candidate, stamp: readStamp(candidate) })
  }
  return pickNewestBuild(candidates)
}

// Pure decision function — no I/O — so candidate selection is unit-testable
// without a simulator or a real DerivedData directory, mirroring
// checkBuildFreshness() below.
//
// Every checkout that has ever run a Release build leaves its own
// `Threadbase-<hash>` folder under the single, machine-wide DerivedData
// directory, and `readdirSync` order is filesystem order, not recency — so
// picking the first match can silently return a stale build shadowed ahead of
// a fresh one from a different worktree. An unstamped candidate predates the
// stamping mechanism itself, so its actual build time is unknown; it is
// treated as older than any stamped candidate rather than falling back to
// filesystem mtime, for the same mtimes-get-touched-by-unrelated-operations
// reason documented above checkBuildFreshness().
function pickNewestBuild(candidates) {
  if (candidates.length === 0) return null
  let best = candidates[0]
  for (const candidate of candidates.slice(1)) {
    if (isNewerBuild(candidate, best)) best = candidate
  }
  return best.path
}

function isNewerBuild(candidate, current) {
  const candidateTime = candidate.stamp ? Date.parse(candidate.stamp.builtAt) : NaN
  const currentTime = current.stamp ? Date.parse(current.stamp.builtAt) : NaN
  if (Number.isNaN(candidateTime)) return false
  if (Number.isNaN(currentTime)) return true
  return candidateTime > currentTime
}

// A Release build bakes the compiled JS bundle and the native binary into one
// non-incremental artifact — there is no live-reload path for it the way a
// Debug/dev-client build gets from Metro. So "is this build current" cannot be
// scoped to just app/ or just ios/: any tracked or untracked source change
// (JS or native) invalidates it equally, and the only way to refresh either is
// the same full `expo run:ios --configuration Release` rebuild. That is why
// freshness below is gated on the whole git working tree, not on file mtimes
// of the .app or its embedded main.jsbundle — mtimes get touched by unrelated
// operations (checkout, copy, simctl install) without the content changing,
// which is exactly the kind of false signal this check exists to rule out.
function gitState() {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' })
    return { sha, dirty: status.trim().length > 0, porcelain: status }
  } catch {
    return null
  }
}

function stampPath(appPath) {
  return `${appPath}.build-stamp.json`
}

function readStamp(appPath) {
  const file = stampPath(appPath)
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function writeStamp(appPath, git) {
  writeFileSync(
    stampPath(appPath),
    JSON.stringify(
      {
        sha: git.sha,
        bigText: BIG_TEXT,
        dirty: git.dirty ? git.porcelain : '',
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  )
}

// Pure decision function — no I/O — so the guard logic is unit-testable
// without a simulator, a real git repo, or a real build.
//
// A dirty working tree has no clean HEAD to stamp or compare against, and
// deciding "probably fine" here is exactly the silent-pass bug this guard
// exists to close — so a dirty tree is always treated as stale, never warned.
function checkBuildFreshness({ git, stamp }) {
  if (!git) return { fresh: false, reason: 'could not determine git state (not a git repo, or git unavailable)' }
  if (stamp && Boolean(stamp.bigText) !== BIG_TEXT) {
    return { fresh: false, reason: `existing build was made with TB_DEV_BIG_TEXT ${stamp.bigText ? 'on' : 'off'}` }
  }
  if (git.dirty) {
    // Default e2e still treats any dirty tree as stale (issue #598). Promo
    // capture stamps the porcelain too, so a re-run against the same dirty
    // tree can reuse the .app it just built.
    if (REBUILD_STALE && stamp && stamp.sha === git.sha && stamp.dirty === git.porcelain) {
      return { fresh: true, reason: `build matches HEAD (${git.sha.slice(0, 7)}) and the current dirty tree` }
    }
    return { fresh: false, reason: 'working tree has uncommitted changes' }
  }
  if (!stamp) return { fresh: false, reason: 'existing build has no freshness stamp' }
  if (stamp.sha !== git.sha) {
    return { fresh: false, reason: `existing build was stamped for ${stamp.sha.slice(0, 7)}, HEAD is now ${git.sha.slice(0, 7)}` }
  }
  return { fresh: true, reason: `build matches HEAD (${git.sha.slice(0, 7)})` }
}

function installAndLaunch(appPath) {
  console.log(`Installing verified build...\n  ${appPath}`)
  execFileSync('xcrun', ['simctl', 'install', 'booted', appPath], { stdio: 'inherit' })
  execFileSync('xcrun', ['simctl', 'launch', 'booted', BUNDLE_ID], { stdio: 'inherit' })
}

// The Sentry config plugin injects a sentry-cli phase into every non-Debug
// build, and that phase fails the build outright when the upload credentials
// are absent — which they are for anyone running the mock suite locally. A
// local E2E build has no use for uploaded source maps, so resolve the same
// `development` env e2e.yml uses rather than hardcoding a second flag here.
function resolveSentryEnv() {
  const out = execFileSync('/bin/bash', [path.join(REPO_ROOT, 'scripts/check-sentry-env.sh')], {
    env: { ...process.env, APP_ENV: 'development' },
    encoding: 'utf8',
  })
  return {
    ...Object.fromEntries(
      out
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const at = line.indexOf('=')
          return [line.slice(0, at), line.slice(at + 1)]
        }),
    ),
    // A DSN in a local .env would put the blocking diagnostics notice
    // (DiagnosticsTermsGate) in front of every flow. An empty value in the build
    // env beats .env, so the E2E binary stays DSN-less, like the CI one.
    EXPO_PUBLIC_SENTRY_DSN: '',
    EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: '',
  }
}

function cocoaPodsReady() {
  const pods = path.join(REPO_ROOT, 'ios/Pods')
  const lock = path.join(REPO_ROOT, 'ios/Podfile.lock')
  const manifest = path.join(REPO_ROOT, 'ios/Pods/Manifest.lock')
  if (!existsSync(pods) || !existsSync(lock) || !existsSync(manifest)) return false
  return readFileSync(lock).equals(readFileSync(manifest))
}

function ensureCocoaPods() {
  if (cocoaPodsReady()) return
  const pods = path.join(REPO_ROOT, 'ios/Pods')
  const lock = path.join(REPO_ROOT, 'ios/Podfile.lock')
  const manifest = path.join(REPO_ROOT, 'ios/Pods/Manifest.lock')
  // Xcode's "[CP] Check Pods Manifest.lock" diffs these two files. Restoring
  // Podfile.lock without Manifest.lock (gitignored) fails the build with
  // "The sandbox is not in sync" even though the installed pods are fine.
  // Same recovery as scripts/reset-podfile-lock-path-noise.sh.
  if (existsSync(pods) && existsSync(lock)) {
    console.log('ios/Pods/Manifest.lock is out of sync with Podfile.lock; copying lock to Manifest.lock')
    copyFileSync(lock, manifest)
    return
  }
  console.log('ios/Pods is missing; running pod install...')
  execFileSync('bundle', ['exec', 'pod', 'install'], {
    cwd: path.join(REPO_ROOT, 'ios'),
    stdio: 'inherit',
  })
  execFileSync('/bin/bash', [path.join(REPO_ROOT, 'scripts/reset-podfile-lock-path-noise.sh')], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  })
}

// CI's path: xcodebuild returns when the .app exists. `expo run:ios` does not.
function buildWithXcode() {
  const workspace = path.join(REPO_ROOT, 'ios/Threadbase.xcworkspace')
  if (!existsSync(workspace)) {
    console.error(
      'Error: ios/Threadbase.xcworkspace not found.\nFix: npx expo prebuild --platform ios --no-clean',
    )
    process.exit(1)
  }
  ensureCocoaPods()
  console.log('Building Release with xcodebuild (this may take a few minutes)...')
  execFileSync(
    'xcodebuild',
    [
      '-workspace',
      'ios/Threadbase.xcworkspace',
      '-scheme',
      'Threadbase',
      '-configuration',
      'Release',
      '-destination',
      'generic/platform=iOS Simulator',
      '-derivedDataPath',
      'ios/build',
      'ARCHS=arm64',
      'build',
    ],
    {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: { ...process.env, ...resolveSentryEnv() },
    },
  )
}

// Only called for the true first-run case (no build found anywhere) — `npx expo
// run:ios --configuration Release` is documented (e2e-remaining-work.md,
// "Environment gotchas", https://github.com/RonenMars/threadbase-mobile/blob/68ce2929/docs/e2e-remaining-work.md)
// to hold Metro open and never return once it finishes
// building, so it must not be reachable from the "stale" path, where a dirty
// working tree makes it the common case rather than a rare first-run one.
// E2E_REBUILD_STALE=1 uses xcodebuild for both first-run and stale so promo
// capture can rebuild without hanging.
function buildFresh() {
  if (REBUILD_STALE) {
    buildWithXcode()
  } else {
    console.log('Building Release build now (this may take a few minutes)...')
    execFileSync('npx', ['expo', 'run:ios', '--configuration', 'Release'], {
      stdio: 'inherit',
      env: { ...process.env, ...resolveSentryEnv() },
    })
  }

  const appPath = findReleaseBuild()
  if (!appPath) {
    console.error(
      [
        '',
        'Error: the Release build finished but no .app was found afterward at either',
        '  ios/build/Build/Products/Release-iphonesimulator/Threadbase.app',
        '  ~/Library/Developer/Xcode/DerivedData/Threadbase-*/Build/Products/Release-iphonesimulator/Threadbase.app',
        'Something is wrong with the build output — refusing to proceed with an unverified build.',
      ].join('\n'),
    )
    process.exit(1)
  }

  const git = gitState()
  if (git && (!git.dirty || REBUILD_STALE)) writeStamp(appPath, git)
  return appPath
}

function main() {
  console.log('Checking for a current Release build...')

  const localAppPath = findReleaseBuild()

  if (!localAppPath) {
    console.log('No existing Release build found. Building...')
    installAndLaunch(buildFresh())
    grantSpeechRecognition()
    return
  }

  const git = gitState()
  const stamp = readStamp(localAppPath)
  const freshness = checkBuildFreshness({ git, stamp })

  if (freshness.fresh) {
    console.log(`Release build is current: ${freshness.reason}.`)
    installAndLaunch(localAppPath)
  } else if (ALLOW_STALE) {
    console.warn(
      `Warning: reusing an existing build that is NOT verified current (${freshness.reason}).\n` +
        'E2E_ALLOW_STALE_BUILD=1 is set, so proceeding anyway — results may not reflect the current source tree.',
    )
    installAndLaunch(localAppPath)
  } else if (REBUILD_STALE) {
    console.log(`Release build is stale (${freshness.reason}). Rebuilding...`)
    installAndLaunch(buildFresh())
  } else {
    // Issue #598 asks that a stale build fail loudly, not that this script fix
    // it for you: auto-rebuilding here would run the blocking `expo run:ios`
    // build on every dirty working tree (the normal state during development),
    // and that build is known to hang holding Metro open (see buildFresh()) —
    // trading a silent wrong pass for a silent hang. Fail and let the caller
    // choose to rebuild or explicitly opt into reusing the stale build.
    console.error(
      [
        '',
        `Error: existing Release build is stale (${freshness.reason}).`,
        'Refusing to reuse it silently.',
        '',
        'Fix: re-run with E2E_REBUILD_STALE=1 — it rebuilds with xcodebuild, stamps the build and installs it.',
        '(An expo rebuild writes no stamp, so it leaves this check failing. A dirty tree needs the flag on every run.)',
        'Escape hatch: set E2E_ALLOW_STALE_BUILD=1 to reuse the existing build anyway.',
      ].join('\n'),
    )
    process.exit(1)
  }

  grantSpeechRecognition()
}

// Voice dictation Maestro flow asserts `chat-mic-button`, which only mounts
// after speech-recognition permission is granted. Fresh/erase'd sims have none.
function grantSpeechRecognition() {
  const services = ['speech-recognition', 'microphone']
  for (const service of services) {
    try {
      execFileSync('xcrun', ['simctl', 'privacy', 'booted', 'grant', service, BUNDLE_ID], {
        stdio: 'inherit',
      })
      console.log(`Granted ${service} to ${BUNDLE_ID}`)
    } catch {
      console.warn(`Could not grant ${service} (simctl may use a different service name)`)
    }
  }
}

if (require.main === module) main()

module.exports = { pickNewestBuild }
