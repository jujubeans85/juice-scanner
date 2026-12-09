// Installed Safari and native editions can resolve catalogue links without a running local server.
// The builder supplies resolveTrack from the same modules used by the hosted resolver.
const portableCache = new Map();
let nextMusicBrainz = 0;
const blockedUntil = new Map();

function stopped(signal) {
  if (signal?.aborted) throw new DOMException('Lookup stopped', 'AbortError');
}

async function portableJSON(raw, signal) {
  stopped(signal);
  const url = new URL(raw);
  if (url.hostname === 'www.wikidata.org') url.searchParams.set('origin', '*');
  const key = url.href;
  const cached = portableCache.get(key);
  if (cached && cached.until > Date.now()) return cached.value;
  const remaining = (blockedUntil.get(url.origin) || 0) - Date.now();
  if (remaining > 0) throw Object.assign(new Error('Catalogue cooling down'), {retryAfter:Math.ceil(remaining/1000)});
  if (url.hostname === 'musicbrainz.org') {
    const wait = Math.max(0, nextMusicBrainz - Date.now());
    nextMusicBrainz = Date.now() + wait + 1100;
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    stopped(signal);
  }

  const bridge = window.webkit?.messageHandlers?.trackMetadata;
  let status, retry, data;
  if (bridge) {
    const response = await bridge.postMessage({url: key});
    stopped(signal);
    ({status, retry, data} = response);
  } else {
    const timeout = new AbortController();
    const cancel = () => timeout.abort();
    signal?.addEventListener('abort', cancel, {once:true});
    const timer = setTimeout(cancel, 5500);
    try {
      const response = await fetch(key, {credentials:'omit', mode:'cors', redirect:'error',
        headers:{Accept:'application/json'}, signal:timeout.signal});
      status = response.status;
      retry = response.headers.get('Retry-After');
      if (response.ok) data = await response.json();
    } finally {
      signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
    }
  }
  if (status < 200 || status >= 300 || !data) {
    const seconds = /^\d+$/.test(retry || '') ? Number(retry) : 0;
    const retryAfter = seconds || (status === 429 ? 30 : 0);
    if (retryAfter) blockedUntil.set(url.origin, Date.now() + retryAfter * 1000);
    throw Object.assign(new Error('Catalogue unavailable'), {status, retryAfter});
  }
  if (portableCache.size >= 160) portableCache.delete(portableCache.keys().next().value);
  portableCache.set(key, {until:Date.now() + 5 * 60 * 1000, value:data});
  return data;
}

window.TrackPortableLookup = async function (track, signal) {
  stopped(signal);
  const result = await resolveTrack({...track, env:{}, fetchJSON: url => portableJSON(url, signal)});
  stopped(signal);
  // An available provider's matches remain usable while a different origin cools down.
  if (result.status !== 'unavailable') result.retryAfter = 0;
  const headers = {'Content-Type':'application/json'};
  if (result.retryAfter) headers['Retry-After'] = String(result.retryAfter);
  return new Response(JSON.stringify(result), {headers, status:result.status === 'unavailable' ? 503 : 200});
};
