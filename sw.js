'use strict';

// The revision and SHA-256 digests are generated from the actual release files.
const revision = 'dd4608754ace17cd2942';
const assets = {"manifest.webmanifest": "8948669f9e1f7d090abc56ed6ec36278c3b46a79dd9466d3762820d4857fd137", "apple-touch-icon.png": "899541cf9e900c43080e57022a48a173812a81c02b11d9b583e54f68831b452f", "icon-192.png": "cb98355c3916cadfcef99960ae317f45f31a26bfa472706cf96a1c473d6a77b5", "icon-512.png": "1c5d56510bd3ffa1c4c7a4f2a7dd1e7a626526dac8ec09749e0d411b48b914ca", "index.html": "3976ae6e7d060f537ff3cb5b1be3158f4c14eea28826004731737182c9c156bc"};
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
