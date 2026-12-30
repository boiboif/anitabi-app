import { getCenterCrop } from '@/lib/comparison-camera-geometry';
import { POINT_IMAGE_HEIGHT, POINT_IMAGE_WIDTH } from '@/utils/map-point-style';
import { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { ImageManipulator, SaveFormat, type ImageManipulatorContext, type ImageRef } from 'expo-image-manipulator';
import { createThumbnailCache } from './map-thumbnail-cache';
import mask from './map-thumbnail-mask.json';

const CACHE_VERSION = 'v2';
const TARGET = { width: POINT_IMAGE_WIDTH, height: POINT_IMAGE_HEIGHT };
const header = Uint8Array.from(atob(mask.header), (char) => char.charCodeAt(0));
const cache = createThumbnailCache(`${CACHE_VERSION}-${TARGET.width}x${TARGET.height}-r${mask.radius}-`);

export const clearMapThumbnailFiles = cache.clear;
export const setActiveMapThumbnails = cache.setActive;
export const peekMapThumbnailFile = cache.peek;

// Expo encodes the cropped photo as lossy WebP. Reuse its VP8 color chunk
// without decoding any pixels in JS. The VP8X + ALPH header is generated once
// by scripts/generate-map-thumbnail-mask.mjs for all thumbnails of this size.
// https://developers.google.com/speed/webp/docs/riff_container
function roundThumbnail(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') throw new Error('Expected WebP');
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = data.getUint32(offset + 4, true);
    const end = offset + 8 + size + (size % 2);
    if (end > bytes.length) break;
    if (tag(offset) === 'VP8 ' && size > 0) {
      const output = new Uint8Array(header.length + end - offset);
      output.set(header);
      output.set(bytes.subarray(offset, end), header.length);
      new DataView(output.buffer).setUint32(4, output.length - 8, true);
      return output;
    }
    offset = end;
  }
  throw new Error('Missing WebP color data');
}

async function cropThumbnail(uri: string) {
  // Reuse the list's h160 cache. Some external URLs bypass the thumbnail service.
  const source = await Image.loadAsync(uri, { maxWidth: 1024, maxHeight: 1024 });
  let context: ImageManipulatorContext | undefined;
  let original: ImageRef | undefined;
  let result: ImageRef | undefined;
  try {
    context = ImageManipulator.manipulate(source);
    // The manipulator reports oriented pixel dimensions, unlike the source's logical size.
    original = await context.renderAsync();
    const crop = getCenterCrop(original, TARGET.width / TARGET.height);
    result = await context.crop(crop).resize(TARGET).renderAsync();
    return await result.saveAsync({ format: SaveFormat.WEBP, compress: 0.9 });
  } finally {
    result?.release();
    original?.release();
    context?.release();
    source.release();
  }
}

async function generate(uri: string) {
  const saved = await cropThumbnail(uri);
  const temporary = new File(saved.uri);
  try {
    if (saved.width !== mask.width || saved.height !== mask.height) {
      throw new Error('Invalid map thumbnail');
    }
    const output = roundThumbnail(await temporary.bytes());
    await temporary.write(output);
    return { temporary, size: output.byteLength };
  } catch (error) {
    if (temporary.exists) temporary.delete();
    throw error;
  }
}

export function getMapThumbnailFile(uri: string): Promise<string> {
  return cache.get(uri, () => generate(uri));
}
