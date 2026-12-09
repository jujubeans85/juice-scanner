'use strict';

// The revision and SHA-256 digests are generated from the actual release files.
const revision = '__APP_REVISION__';
const assets = __ASSET_DIGESTS__;
const scope = self.registration.scope;
const cachePrefix = 'cj-track-scanner-shell:' + encodeURIComponent(scope) + ':';
const cacheName = cachePrefix + revision;
const resolveAsset = file => new URL(file, scope).href;
const homeURL = resolveAsset('index.html');
const knownPaths = new Set(Object.keys(assets).map(resolveAsset));

async function verifyResponse(file, response) {
  if (!response.ok || response.redirected) throw new Error('Missing app file: ' + file);
  const digest = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== assets[file]) throw new Error('App files are from different releases: ' + file);
}

async function readOfflineAsset(file) {
  const options = {cache: 'reload', credentials: 'same-origin', redirect: 'error'};
  const asset = await fetch(resolveAsset(file), options);
  await verifyResponse(file, asset);
  return asset;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      for (const file of Object.keys(assets)) {
        const address = resolveAsset(file);
        const response = await readOfflineAsset(file);
        await cache.put(address, response);
      }
      await self.skipWaiting();
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
  })());
});

self.addEventListener('message', event => {
  if (!['CJ_OFFLINE_CHECK', 'CJ_OFFLINE_REPAIR'].includes(event.data?.type) || !event.ports[0]) return;
  event.waitUntil((async () => {
    let complete = false;
    try {
      if (event.data.type === 'CJ_OFFLINE_REPAIR') {
        const cache = await caches.open(cacheName);
        for (const file of Object.keys(assets)) {
          const address = resolveAsset(file);
          if (await cache.match(address)) continue;
          const response = await readOfflineAsset(file);
          await cache.put(address, response);
        }
      }
      if (await caches.has(cacheName)) {
        const cache = await caches.open(cacheName);
        const entries = new Set((await cache.keys()).map(request => request.url));
        complete = Array.from(knownPaths).every(url => entries.has(url));
      }
    } catch {
      complete = false;
    }
    event.ports[0].postMessage({type: 'CJ_OFFLINE_CHECK', revision, complete});
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const address = url.origin + url.pathname;
  const key = event.request.mode === 'navigate' && (address === scope || address === homeURL || address === resolveAsset('scanner/'))
    ? homeURL : address;
  if (!knownPaths.has(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const stored = await cache.match(key);
    if (stored) return stored;
    // Repair an individually evicted asset while the site is reachable.
    const file = decodeURIComponent(new URL(key).pathname.slice(new URL(scope).pathname.length));
    const response = await readOfflineAsset(file);
    await cache.put(key, response.clone());
    return response;
  })());
});
