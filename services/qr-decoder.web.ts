import { Asset } from 'expo-asset'

// Metro bundles the .wasm as an asset (metro.config.js), so require() yields its asset id.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Metro asset require; an import would be typed as a string path
const zxingWasmAsset: number = require('zxing-wasm/reader/zxing_reader.wasm')

/**
 * Browsers without a native BarcodeDetector make expo-camera load `barcode-detector`, whose
 * decoder fetches zxing_reader.wasm from fastly.jsdelivr.net by default, handing every
 * scanning visitor's IP address to a CDN the privacy policy does not name. Point it at the
 * copy we serve instead. This must configure the same `barcode-detector` instance expo-camera
 * imports (zxing is inlined in it), so it uses that package's own prepareZXingModule.
 */
void import('barcode-detector').then(({ prepareZXingModule }) => {
  prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) =>
        path.endsWith('.wasm') ? Asset.fromModule(zxingWasmAsset).uri : prefix + path,
    },
  })
})
