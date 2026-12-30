import { Buffer } from 'node:buffer';
import { writeFileSync } from 'node:fs';
import sharp from 'sharp';
import {
  POINT_IMAGE_HEIGHT as height,
  POINT_IMAGE_RADIUS,
  POINT_IMAGE_SCALE,
  POINT_IMAGE_WIDTH as width,
} from '../src/utils/map-point-style.ts';

// All photos share one antialiased alpha channel. Store just the WebP header
// and compressed mask, leaving the color data to the native image encoder.
const radius = POINT_IMAGE_RADIUS / POINT_IMAGE_SCALE;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" rx="${radius}"/>
</svg>`;
const webp = await sharp(Buffer.from(svg)).webp().toBuffer();
const alpha = webp.indexOf('ALPH');
if (alpha !== 30 || webp.toString('ascii', 12, 16) !== 'VP8X') throw new Error('Unexpected WebP mask format');
const size = webp.readUInt32LE(alpha + 4);
const end = alpha + 8 + size + (size % 2);
if (webp.toString('ascii', end, end + 4) !== 'VP8 ') throw new Error('Missing WebP color data');
webp.writeUInt32LE(0, 4); // Filled when joining the mask with each photo.
const mask = { width, height, radius, header: webp.toString('base64', 0, end) };
writeFileSync(new URL('../src/lib/map-thumbnail-mask.json', import.meta.url), JSON.stringify(mask, null, 2) + '\n');
