import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { QueryClient } from '@tanstack/react-query';
import { sha256Hex } from './liveCrypto';

const cacheVersion = 'cloud3d-v6';
const queryPrefix = ['cloud', '3d'] as const;
export const cloud3DQueryKey = (scope: string) => [...queryPrefix, scope] as const;
export const modelCacheId = async (vehicleId: string) => (await sha256Hex(vehicleId)).slice(0, 24);
export const nativeModelPath = (id: string) => cacheVersion + '/' + id;
export const modelViewerRoot = () => new URL(import.meta.env.BASE_URL + 'viewer/', location.href);

const webCacheName = (id: string) => cacheVersion + '-' + id;
const writes = new Set<Promise<unknown>>();
let cleanup: Promise<boolean> | undefined;

export async function writeModelCache<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  while (cleanup) await cleanup.catch(() => {});
  signal?.throwIfAborted();
  const write = operation();
  writes.add(write);
  try { return await write; }
  finally { writes.delete(write); }
}

export async function openWebModelCache(id: string, signal?: AbortSignal, readOnly = false) {
  if (!globalThis.caches) throw new Error('当前浏览器无法缓存 3D 素材。');
  const base = new URL('cloud/' + id + '/', modelViewerRoot());
  const urlFor = (file: string) => new URL(file.split('/').map(encodeURIComponent).join('/'), base);
  const name = webCacheName(id);
  const cache = await writeModelCache(async () => {
    if (readOnly && !await caches.has(name)) throw new Error('缓存车模已清理。');
    return caches.open(name);
  }, signal);
  return { base, cache, urlFor };
}

async function removeNativeDirectory(path: string) {
  try {
    await Filesystem.rmdir({ path, directory: Directory.Data, recursive: true });
    return true;
  } catch (error) {
    if (error && typeof error === 'object' &&
        ('code' in error && error.code === 'OS-PLUG-FILE-0008' ||
         'message' in error && (error.message === 'No such directory' || error.message === 'No such file or directory'))) return false;
    throw error;
  }
}

function serializeCleanup(operation: () => Promise<boolean>) {
  const previous = cleanup;
  const pending = (async () => {
    await previous?.catch(() => {});
    return operation();
  })();
  cleanup = pending;
  return pending.finally(() => { if (cleanup === pending) cleanup = undefined; });
}

async function removeModelFiles(vehicleId?: string) {
  // A cancelled query can leave an already-started filesystem write in progress.
  await Promise.allSettled(writes);
  const id = vehicleId ? await modelCacheId(vehicleId) : undefined;
  if (Capacitor.isNativePlatform()) {
    const paths = id ? [nativeModelPath(id)] : [cacheVersion, 'cloud3d2'];
    const removed = await Promise.allSettled(paths.map(removeNativeDirectory));
    if (removed.some(result => result.status === 'rejected')) throw new Error('无法清理车模缓存。');
    return removed.some(result => result.status === 'fulfilled' && result.value);
  }
  if (!globalThis.caches) return false;
  const names = id ? [webCacheName(id)] : (await caches.keys()).filter(name => name.startsWith(cacheVersion + '-'));
  const removed = await Promise.allSettled(names.map(name => caches.delete(name)));
  if (removed.some(result => result.status === 'rejected')) throw new Error('无法清理车模缓存。');
  return removed.some(result => result.status === 'fulfilled' && result.value);
}

export function dropCloud3D(vehicleId: string) {
  return serializeCleanup(() => removeModelFiles(vehicleId));
}

export function clearCloud3DCache(client: QueryClient, vehicle?: { id: string; scope: string }) {
  return serializeCleanup(async () => {
    const filters = vehicle ? { queryKey: cloud3DQueryKey(vehicle.scope), exact: true } : { queryKey: queryPrefix };
    await client.cancelQueries(filters);
    const hadQueryData = client.getQueriesData(filters).some(([, data]) => data !== undefined);
    client.removeQueries(filters);
    return await removeModelFiles(vehicle?.id) || hadQueryData;
  });
}

// Measure only the cache folders removed by clearCloud3DCache.
export async function cloud3DCacheBytes() {
  if (Capacitor.isNativePlatform()) {
    async function size(path: string): Promise<number> {
      const { files } = await Filesystem.readdir({ path, directory: Directory.Data });
      let total = 0;
      for (const file of files) {
        if (file.type === 'directory') total += await size(path + '/' + file.name);
        else total += file.size;
      }
      return total;
    }
    let total = 0;
    for (const root of [cacheVersion, 'cloud3d2']) {
      try { total += await size(root); }
      catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'OS-PLUG-FILE-0008') continue;
        if (!(error instanceof Error) || !/no such (?:file|directory)|does not exist/i.test(error.message)) throw error;
      }
    }
    return total;
  }
  if (!globalThis.caches) return 0;
  let total = 0;
  for (const name of await caches.keys()) {
    if (!name.startsWith(cacheVersion + '-')) continue;
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      if (response) total += (await response.blob()).size;
    }
  }
  return total;
}
