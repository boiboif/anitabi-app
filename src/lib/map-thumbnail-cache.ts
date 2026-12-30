import { uuid } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { deleteAsync, getInfoAsync, readDirectoryAsync } from 'expo-file-system/legacy';
import { createMMKV } from 'react-native-mmkv';

const HIGH = 100 * 1024 * 1024;
const LOW = 80 * 1024 * 1024;
const directory = () => new Directory(Paths.cache, 'map-thumbnails');

// File modification times don't change on a hit. If MMKV becomes unavailable,
// retain recency in memory for this session without blocking thumbnail display.
function createAccessLog() {
  let storage: ReturnType<typeof createMMKV> | null | undefined;
  const fallback = new Map<string, number>();
  function attempt<T>(operation: (db: NonNullable<typeof storage>) => T) {
    if (storage === null) return;
    try {
      storage ??= createMMKV({ id: 'anitabi-map-thumbnail-access' });
      return operation(storage);
    } catch {
      storage = null;
    }
  }
  return {
    keys: () => attempt((db) => db.getAllKeys()) ?? [],
    get: (name: string) => fallback.get(name) ?? attempt((db) => db.getNumber(name)) ?? 0,
    touch(name: string) {
      const time = Date.now();
      attempt((db) => db.set(name, time));
      if (!storage) fallback.set(name, time);
    },
    remove(name: string) {
      fallback.delete(name);
      attempt((db) => db.remove(name));
    },
    clear() {
      fallback.clear();
      attempt((db) => db.clearAll());
    },
  };
}

export function createThumbnailCache(prefix: string) {
  const access = createAccessLog();
  const activeNames = new Map<string, string>();
  let generation = 0;
  let clearing: Promise<void> | undefined;
  let scheduled = false;
  let initialized = false;
  let remaining = HIGH;
  let trimming = false;
  let active: ReadonlySet<string> = new Set();
  let protectedFiles: Set<string> | undefined;

  function nameFor(url: string) {
    const name = activeNames.get(url) ?? `${prefix}${uuid.v5(url, uuid.namespace.url)}.webp`;
    if (active.has(url)) activeNames.set(url, name);
    return name;
  }

  // SDK 58's Directory.list(), size and delete() are synchronous. Use the
  // asynchronous native directory APIs once at startup and at the high mark.
  async function maintain(revision: number) {
    const dir = directory();
    const previousKeys = initialized ? [] : access.keys();
    const names = await readDirectoryAsync(dir.uri);
    if (generation !== revision) return;
    async function scan(items: string[], visit: (name: string) => void) {
      for (let index = 0; index < items.length; index++) {
        if (index && index % 128 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (generation !== revision) return;
        }
        visit(items[index]);
      }
    }
    if (!initialized) {
      const present = new Set<string>();
      const obsolete: string[] = [];
      await scan(names, (name) => {
        if (name.startsWith(prefix) && name.endsWith('.webp')) present.add(name);
        else obsolete.push(name);
      });
      if (generation !== revision) return;
      await scan(previousKeys, (name) => {
        if (!present.has(name)) access.remove(name);
      });
      if (generation !== revision) return;
      for (const name of obsolete) {
        await deleteAsync(new File(dir, name).uri, { idempotent: true });
        if (generation !== revision) return;
      }
      initialized = true;
    }

    // While native code walks the directory, writes can land on either side of
    // its snapshot. Keep a conservative budget but confirm the high mark on disk.
    remaining = HIGH;
    const info = await getInfoAsync(dir.uri);
    if (generation !== revision || !info.exists) return;
    remaining -= info.size;
    if (!trimming && info.size <= HIGH) return;
    trimming = true;
    const candidates: { name: string; time: number }[] = [];
    await scan(names, (name) => {
      if (name.startsWith(prefix)) candidates.push({ name, time: access.get(name) });
    });
    if (generation !== revision) return;
    candidates.sort((a, b) => a.time - b.time);
    for (const { name, time } of candidates) {
      if (remaining >= HIGH - LOW) break;
      const file = new File(dir, name);
      const stat = await getInfoAsync(file.uri);
      if (generation !== revision) return;
      // The viewport can change during any await. Check it and unlink a single
      // file in the same JS turn, never deleting a newly selected thumbnail.
      protectedFiles ??= new Set(Array.from(active, nameFor));
      if (protectedFiles.has(name) || access.get(name) !== time) continue;
      if (stat.exists && !stat.isDirectory) {
        file.delete();
        remaining += stat.size;
      }
      access.remove(name);
    }
    trimming = remaining < HIGH - LOW;
  }

  function schedule() {
    if (scheduled || clearing) return;
    scheduled = true;
    const revision = generation;
    setTimeout(async () => {
      if (generation !== revision) return;
      const view = active;
      try {
        await maintain(revision);
      } catch {
        // OS cache eviction and transient filesystem errors must not affect display.
        if (generation === revision) initialized = false;
      } finally {
        if (generation === revision) {
          scheduled = false;
          if (initialized && (trimming ? view !== active : remaining < 0)) schedule();
        }
      }
    }, 250);
  }

  function record(name: string, bytesAdded = 0) {
    access.touch(name);
    remaining -= bytesAdded;
    if (!initialized || (bytesAdded && remaining < 0)) schedule();
  }

  return {
    setActive(urls: ReadonlySet<string>) {
      active = urls;
      for (const url of activeNames.keys()) if (!active.has(url)) activeNames.delete(url);
      protectedFiles = undefined;
      if (trimming) schedule();
    },
    peek(url: string) {
      if (clearing) return;
      try {
        const name = nameFor(url);
        const file = new File(directory(), name);
        if (file.size <= 0) return;
        record(name);
        return file.uri;
      } catch {
        return undefined;
      }
    },
    async get(url: string, generate: () => Promise<{ temporary: File; size: number }>) {
      const revision = generation;
      if (clearing) await clearing;
      const dir = directory();
      const name = nameFor(url);
      const file = new File(dir, name);
      const info = await getInfoAsync(file.uri);
      if (generation !== revision) throw new Error('Map thumbnail cache cleared');
      if (info.exists && info.size > 0) {
        record(name);
        return file.uri;
      }
      const { temporary, size } = await generate();
      try {
        if (generation !== revision) throw new Error('Map thumbnail cache cleared');
        dir.create({ idempotent: true, intermediates: true });
        temporary.moveSync(file, { overwrite: true });
      } catch (error) {
        if (temporary.exists) temporary.delete();
        throw error;
      }
      record(name, size);
      return file.uri;
    },
    clear() {
      generation++;
      active = new Set();
      activeNames.clear();
      protectedFiles = undefined;
      initialized = scheduled = trimming = false;
      remaining = HIGH;
      access.clear();
      // Block new reads and writes until the async recursive delete completes.
      clearing ??= deleteAsync(directory().uri, { idempotent: true }).finally(() => {
        clearing = undefined;
      });
      return clearing;
    },
  };
}
