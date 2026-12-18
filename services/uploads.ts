import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import * as FileSystem from 'expo-file-system/legacy'
import { useServersStore } from '@/stores/servers'
import { NetworkError, NotFoundError } from '@/services/api-client'
import { authedFetch } from '@/services/authed-fetch'

export interface PickedImage {
  uri: string
  base64: string
  filename: string
  mimeType: string
}

export interface UploadedFile {
  id: string
  path: string
  originalName: string
  mimeType: string
  sizeBytes: number
}

/** An upload plus the on-device file it came from, so the composer can preview it without fetching it back. */
export interface ComposerAttachment extends UploadedFile {
  localUri: string
}

export function isPreviewableImage(attachment: ComposerAttachment): boolean {
  return attachment.mimeType.startsWith('image/')
}

const SINGLE_PICKER_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  base64: false,
  quality: 0.85,
  exif: false,
}

const MULTI_PICKER_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  base64: false,
  quality: 0.85,
  exif: false,
  allowsMultipleSelection: true,
}

async function normalizeAsset(asset: ImagePicker.ImagePickerAsset): Promise<PickedImage> {
  const mimeType = asset.mimeType ?? guessMimeFromUri(asset.uri)
  const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 })
  return {
    uri: asset.uri,
    base64,
    filename: asset.fileName ?? deriveFilename(asset.uri, mimeType),
    mimeType,
  }
}

export async function pickFromLibrary(): Promise<PickedImage | null> {
  const result = await ImagePicker.launchImageLibraryAsync(SINGLE_PICKER_OPTIONS)
  if (result.canceled || result.assets.length === 0) return null
  return normalizeAsset(result.assets[0])
}

export async function pickFromLibraryMulti(): Promise<PickedImage[]> {
  const result = await ImagePicker.launchImageLibraryAsync(MULTI_PICKER_OPTIONS)
  if (result.canceled || result.assets.length === 0) return []
  return Promise.all(result.assets.map(normalizeAsset))
}

export async function pickFromCamera(): Promise<PickedImage | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync()
  // canAskAgain distinguishes a one-off refusal (the OS dialog will show again)
  // from USER_FIXED / "don't ask again" (only Settings can change it) — the
  // caller needs to react differently to each.
  if (!perm.granted) throw new Error(perm.canAskAgain ? 'CAMERA_PERMISSION_DENIED' : 'CAMERA_PERMISSION_BLOCKED')

  const result = await ImagePicker.launchCameraAsync(SINGLE_PICKER_OPTIONS)
  if (result.canceled || result.assets.length === 0) return null
  return normalizeAsset(result.assets[0])
}

export async function pickFromFiles(): Promise<PickedImage[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['*/*'],
    multiple: true,
    copyToCacheDirectory: true,
  })
  if (result.canceled || result.assets.length === 0) return []

  return Promise.all(
    result.assets.map(async (asset) => {
      // Only web sets `file`, and there expo-file-system can't read the blob URI.
      if (asset.file) return readWebFile(asset.file)
      const mimeType = asset.mimeType ?? guessMimeFromUri(asset.uri)
      const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 })
      const filename = asset.name ?? deriveFilename(asset.uri, mimeType)
      return { uri: asset.uri, base64, filename, mimeType }
    }),
  )
}

export function readWebFile(file: File): Promise<PickedImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => {
      const dataUrl = reader.result as string
      resolve({
        uri: URL.createObjectURL(file),
        base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
      })
    }
    reader.readAsDataURL(file)
  })
}

/**
 * The files a paste should attach. Office apps put a picture of the selection on the
 * clipboard beside its text, so text that isn't just the file names wins.
 */
export function pastedFiles(data: { files: ArrayLike<File>; getData: (format: string) => string } | null): File[] {
  const files = Array.from(data?.files ?? [])
  if (!data || files.length === 0) return []
  const text = data.getData('text/plain').trim()
  const isFileNames = text.split(/\r?\n/).every((line) => files.some((f) => f.name === line))
  return !text || isFileNames ? files : []
}

function guessMimeFromUri(uri: string): string {
  const lower = uri.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.heic')) return 'image/heic'
  if (lower.endsWith('.heif')) return 'image/heif'
  return 'image/jpeg'
}

function deriveFilename(uri: string, mimeType: string): string {
  const base = uri.split('/').pop() ?? 'image'
  if (base.includes('.')) return base
  const ext = mimeType.split('/')[1] ?? 'jpg'
  return `${base}.${ext}`
}

export async function uploadAttachment(
  serverId: string,
  sessionId: string,
  image: PickedImage,
  signal?: AbortSignal,
): Promise<UploadedFile> {
  const server = useServersStore.getState().getServer(serverId)
  if (!server) throw new NetworkError(`Unknown server: ${serverId}`)

  const response = await authedFetch(server, `/api/sessions/${encodeURIComponent(sessionId)}/files`, {
    method: 'POST',
    signal,
    cancelSignal: signal,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body: JSON.stringify({
      filename: image.filename,
      mimeType: image.mimeType,
      dataBase64: image.base64,
    }),
  })

  if (response.status === 404) throw new NotFoundError(`/api/sessions/${sessionId}/files`)
  if (!response.ok) {
    let detail = `Server returned ${response.status}`
    try {
      const body = await response.json()
      if (body?.error) detail = body.error
    } catch {}
    throw new NetworkError(detail)
  }

  return response.json() as Promise<UploadedFile>
}
