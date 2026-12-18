import { hasNativeDecoder } from '../raw/native-decode'

// The photo files RawRush opens. Keep the app's list in step with
// PhotoFormats.extensions in apple/Shared/PhotoCodec.swift.

/** What a browser can decode by itself (plus DNG, which the page parses). */
const WEB_EXTENSIONS = ['dng', 'jpg', 'jpeg', 'png', 'tif', 'tiff', 'heic', 'heif', 'webp', 'avif', 'bmp', 'gif', 'svg']

/** Camera RAW files macOS decodes (Core Image), iPhone ProRAW included. */
const RAW_EXTENSIONS = [
  'dng', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'orf', 'rw2', 'raw', 'rwl',
  'pef', 'srw', '3fr', 'fff', 'iiq', 'erf', 'mrw', 'dcr', 'kdc', 'mos', 'mef',
]

/** Everything the Mac app opens: the web formats, every RAW, and HDR formats. */
const APP_EXTENSIONS = [...new Set([
  ...WEB_EXTENSIONS, ...RAW_EXTENSIONS, 'hif', 'jxl', 'exr', 'hdr', 'psd', 'jp2',
])]

/** The extensions this page can open, without dots, lower case. */
export const photoExtensions = (): string[] => (hasNativeDecoder() ? APP_EXTENSIONS : WEB_EXTENSIONS)

/** For `<input type=file accept>`. */
export const photoAcceptString = (): string =>
  photoExtensions().flatMap((ext) => [`.${ext}`, `.${ext.toUpperCase()}`]).join(',')

/** For showOpenFilePicker's `types`. */
export const photoPickerTypes = () => [{
  description: 'Photos',
  accept: { 'image/*': photoExtensions().map((ext) => `.${ext}` as `.${string}`) },
}]
