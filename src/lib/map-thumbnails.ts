import {
  clearMapThumbnailFiles,
  getMapThumbnailFile,
  peekMapThumbnailFile,
  setActiveMapThumbnails,
} from './map-thumbnail-file';

// The browse and plan maps can be mounted together. Paused maps still own
// their ready images, but only active maps can start a download or crop.
const MAX_CONCURRENT = 3;
const BATCH_MS = 64;
const RETRY_MS = 30_000;
const MAX_LOOKUPS_PER_TURN = 8;
const LOOKUP_BUDGET_MS = 4;
type Demand = { urls: ReadonlySet<string>; selected?: string; paused: boolean };
const viewports = new Set<Demand>();
const listeners = new Set<() => void>();
const running = new Set<string>();
const completed = new Map<string, string>();
const retryAfter = new Map<string, number>();
let files: ReadonlyMap<string, string> = new Map();
let wanted = new Set<string>();
let priority = new Set<string>();
let queue = new Set<string>();
let scheduled = false;
let batchTimer: ReturnType<typeof setTimeout> | undefined;
let yieldTimer: ReturnType<typeof setTimeout> | undefined;
let lookups = 0;
let turnStarted = 0;
let generation = 0;

export function getMapThumbnailSnapshot() {
  return files;
}

export function subscribeMapThumbnails(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish() {
  clearTimeout(batchTimer);
  batchTimer = undefined;
  if (!completed.size) return;
  files = new Map([...files, ...completed]);
  completed.clear();
  for (const notify of listeners) notify();
}

async function load(url: string, revision: number) {
  running.add(url);
  try {
    const file = await getMapThumbnailFile(url);
    if (generation !== revision || !wanted.has(url)) return;
    completed.set(url, file);
    if (priority.has(url)) publish();
    else batchTimer ??= setTimeout(publish, BATCH_MS);
  } catch {
    // A failed URL can stay in the viewport through many camera updates.
    // Retry on subsequent demand after the cooldown, never in an idle loop.
    if (generation === revision) retryAfter.set(url, Date.now() + RETRY_MS);
  } finally {
    running.delete(url);
    if (generation !== revision && wanted.has(url)) scheduleReconcile();
    else pump();
  }
}

function pump() {
  // Cached files can resolve back-to-back. Bound the synchronous key/path
  // creation and bookkeeping too, even if no crop takes up a worker.
  while (!scheduled && queue.size && running.size < MAX_CONCURRENT) {
    const url = queue.values().next().value!;
    if (!priority.has(url)) {
      if (yieldTimer !== undefined) return;
      if (!lookups) turnStarted = Date.now();
      if (lookups >= MAX_LOOKUPS_PER_TURN || Date.now() - turnStarted >= LOOKUP_BUDGET_MS) {
        yieldTimer = setTimeout(() => {
          yieldTimer = undefined;
          lookups = 0;
          pump();
        }, 0);
        return;
      }
      lookups++;
    }
    queue.delete(url);
    if (!running.has(url)) void load(url, generation);
  }
  if (!queue.size) lookups = 0;
}

function reconcile() {
  scheduled = false;
  const previousPriority = priority;
  priority = new Set();
  wanted = new Set();
  for (const view of viewports) {
    if (view.selected) {
      wanted.add(view.selected);
      if (!view.paused) priority.add(view.selected);
    }
    for (const url of view.urls) wanted.add(url);
  }
  setActiveMapThumbnails(wanted);

  const now = Date.now();
  for (const [url, until] of retryAfter) if (now >= until) retryAfter.delete(url);
  for (const url of completed.keys()) if (!wanted.has(url)) completed.delete(url);
  const retained = new Map<string, string>();
  for (const [url, file] of files) if (wanted.has(url)) retained.set(url, file);
  if (retained.size !== files.size) {
    files = retained;
    for (const notify of listeners) notify();
  }

  queue = new Set(priority);
  for (const view of viewports) {
    if (!view.paused) for (const url of view.urls) queue.add(url);
  }
  for (const url of queue) {
    if (files.has(url) || completed.has(url) || running.has(url) || retryAfter.has(url)) queue.delete(url);
  }

  // A new selection must not wait for three unrelated network requests just
  // to read an existing local file. On a miss keep the normal concurrency cap.
  for (const url of priority) {
    if (!queue.has(url) || previousPriority.has(url)) continue;
    const file = peekMapThumbnailFile(url);
    if (file) {
      queue.delete(url);
      completed.set(url, file);
    }
  }
  if ([...priority].some((url) => completed.has(url))) publish();
  pump();
}

function scheduleReconcile() {
  // Combine cleanup and setup from one React commit before discarding any files.
  if (scheduled) return;
  scheduled = true;
  const revision = generation;
  queueMicrotask(() => {
    if (generation === revision) reconcile();
  });
}

export function requestMapThumbnails(urls: ReadonlySet<string>, selected?: string, paused = false) {
  const view = { urls, selected, paused };
  viewports.add(view);
  scheduleReconcile();
  return () => {
    viewports.delete(view);
    scheduleReconcile();
  };
}

export function clearMapThumbnails() {
  generation++;
  scheduled = false;
  wanted = new Set();
  priority.clear();
  queue.clear();
  completed.clear();
  retryAfter.clear();
  clearTimeout(batchTimer);
  clearTimeout(yieldTimer);
  batchTimer = yieldTimer = undefined;
  lookups = 0;
  files = new Map();
  for (const notify of listeners) notify();
  return clearMapThumbnailFiles();
}
