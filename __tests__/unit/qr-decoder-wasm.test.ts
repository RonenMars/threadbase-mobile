import { readFileSync } from 'fs'
import { dirname, join } from 'path'

describe('web QR decoder wasm', () => {
  it('serves the wasm that barcode-detector was built against', () => {
    const { ZXING_WASM_VERSION } = require('barcode-detector')
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'node_modules/zxing-wasm/package.json'), 'utf8'))
    expect(manifest.version).toBe(ZXING_WASM_VERSION)
  })

  it('configures the same barcode-detector instance expo-camera imports', () => {
    const fromExpoCamera = require.resolve('barcode-detector', {
      paths: [dirname(require.resolve('expo-camera'))],
    })
    expect(fromExpoCamera).toBe(require.resolve('barcode-detector'))
  })
})
