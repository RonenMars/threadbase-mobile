const { getSentryExpoConfig } = require('@sentry/react-native/metro')
const { withNativewind } = require('nativewind/metro')

// getSentryExpoConfig wraps Expo's default Metro config to emit the debug-id
// needed for Sentry source-map upload. It is a drop-in for getDefaultConfig and
// has no runtime effect when Sentry is disabled/unconfigured.
const config = getSentryExpoConfig(__dirname)

// The web QR decoder's zxing_reader.wasm is bundled as an asset (services/qr-decoder.web.ts)
// so the browser never fetches it from a third-party CDN.
config.resolver.assetExts.push('wasm')

module.exports = withNativewind(config)
