import { clearMapCache } from '@/lib/map-storage';
import { clearMapThumbnails } from '@/lib/map-thumbnails';
import { Directory, Paths } from 'expo-file-system';
import { deleteAsync } from 'expo-file-system/legacy';
import { Image } from 'expo-image';

const BANGUMI_ICON_CACHE_DIRECTORY = 'bangumi-icons';

export async function clearAppCache(): Promise<void> {
  clearMapCache();
  const bangumiIconCache = new Directory(Paths.document, BANGUMI_ICON_CACHE_DIRECTORY);
  await Promise.all([
    clearMapThumbnails(),
    deleteAsync(bangumiIconCache.uri, { idempotent: true }),
    Image.clearMemoryCache(),
    Image.clearDiskCache(),
  ]);
}
