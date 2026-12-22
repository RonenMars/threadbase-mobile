const path = require('path')
const { getSentryExpoConfig } = require('@sentry/react-native/metro')
const { withNativewind } = require('nativewind/metro')

// getSentryExpoConfig wraps Expo's default Metro config to emit the debug-id
// needed for Sentry source-map upload. It is a drop-in for getDefaultConfig and
// has no runtime effect when Sentry is disabled/unconfigured.
const config = getSentryExpoConfig(__dirname)

// The web QR decoder's zxing_reader.wasm is bundled as an asset (services/qr-decoder.web.ts)
// so the browser never fetches it from a third-party CDN.
config.resolver.assetExts.push('wasm')

// src-tauri/ is the Rust desktop shell, not app source, and its Cargo target/ grows to
// gigabytes; a blockList entry also keeps Metro's file crawler out of it.
const srcTauri = path.join(__dirname, 'src-tauri').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
const existingBlockList = config.resolver.blockList
config.resolver.blockList = [
  ...(Array.isArray(existingBlockList) ? existingBlockList : existingBlockList ? [existingBlockList] : []),
  new RegExp(`^${srcTauri}[\\\\/].*`),
]

module.exports = withNativewind(config)
