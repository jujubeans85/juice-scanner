import '../src/track-core.js';
import { musicBrainz, wikidata } from './catalogues.mjs';
import { additionalLookup } from './additional.mjs';

const publicHosts = new Set(['musicbrainz.org','www.wikidata.org']);
const deadlines = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = (value,limit) => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0,limit) : '';
const identity = value => value.trim().normalize('NFC').toLowerCase();
const reply = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {status,
  headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...extra}});
const upstreamError = (status,retryAfter = 0) => Object.assign(Error('Catalogue request failed.'),{status,retryAfter});
function retrySeconds(value) {
  if (!value) return 0;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.min(86400,Math.max(0,Math.ceil(seconds))) : 0;
}

function requestJSON(origin, ctx) {
  const cache = globalThis.caches?.default;
  return async (input, options = {}) => {
    const url = new URL(input), host = url.hostname;
    const isPublic = publicHosts.has(host) || (host === 'www.theaudiodb.com' && url.pathname === '/api/v1/json/123/searchtrack.php');
    let key;
    if (cache && isPublic) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.href));
      const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
      key = new Request(origin + '/__trackscan_private_cache/v1/' + hex);
      try {
        const cached = await cache.match(key);
        if (cached) return await cached.json();
      } catch { /* Cache availability does not determine provider availability. */ }
    }
    const hold = (deadlines.get(host) || 0) - Date.now();
    // Date reservations avoid sharing request-bound promises across Workers requests.
    if (hold > 2500 || (hold > 0 && host !== 'musicbrainz.org'))
      throw upstreamError(429, Math.ceil(hold / 1000));
    if (host === 'musicbrainz.org') {
      deadlines.set(host, Date.now() + Math.max(0,hold) + 1100);
      if (hold > 0) await delay(hold);
    }
    const headers = new Headers(options.headers);
    headers.set('Accept','application/json');
    if (isPublic) headers.set('User-Agent','CrateJuiceTrackScanner/2.0 (' + origin + ')');
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 5200);
    try {
      const resp = await fetch(url.href,{...options,headers,signal:ctrl.signal,redirect:'error'});
      if (!resp.ok) {
        const seconds = retrySeconds(resp.headers.get('Retry-After')) || ([429,503].includes(resp.status) ? 30 : 0);
        if (seconds) deadlines.set(host, Math.max(deadlines.get(host) || 0,Date.now()+seconds*1000));
        throw upstreamError(resp.status,seconds);
      }
      const data = await resp.json();
      if (cache && key && !data?.error) {
        const save = cache.put(key,new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json','Cache-Control':'public, max-age=86400'}})).catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(save);
        else await save;
      }
      return data;
    } finally { clearTimeout(timer); }
  };
}

async function provider(name, fn, args) {
  try { return await fn(args); }
  catch (err) {
    const retryAfter = Number(err.retryAfter) || 0;
    const reason = retryAfter ? ' is busy. Retry in ' + retryAfter + ' seconds.' : ' could not complete this lookup.';
    return {available:false, candidates:[], warnings:[name + reason], retryAfter};
  }
}

export async function resolveTrack(args) {
  const reports = await Promise.all([
    provider('MusicBrainz', musicBrainz, args), provider('Wikidata', wikidata, args),
    provider('Platform catalogue',additionalLookup,{...args,cleanUrl:globalThis.TrackCore.cleanUrl})
  ]);
  const warnings = [...new Set(reports.flatMap(r => r.warnings || []))];
  const retryAfter = Math.max(0,...reports.map(r => Number(r.retryAfter)||0));
  const status = !reports.some(r => r.available) ? 'unavailable' : warnings.length ? 'partial' : 'ok';
  const byUrl = new Map();
  for (const raw of reports.flatMap(r => r.candidates || [])) {
    if (raw.platform !== args.platform) continue;
    const url = globalThis.TrackCore.cleanUrl(raw.url, args.platform);
    if (!url) continue;
    const candidate = {platform:args.platform,url,title:text(raw.title,400),artist:text(raw.artist,400),
      uploader:text(raw.uploader,400),provider:text(raw.provider,80),source:text(raw.provider,80),
      evidence:text(raw.evidence,360),confidence:'review'};
    if (candidate.artist && args.artist && raw.confidence === 'exact' &&
        identity(candidate.artist) === identity(args.artist) && identity(candidate.title) === identity(args.title))
      candidate.confidence = 'exact';
    if (!byUrl.has(url) || candidate.confidence === 'exact') byUrl.set(url,candidate);
  }
  const candidates = [...byUrl.values()];
  // A second upload carrying the same full recording credit makes automatic selection ambiguous,
  // even when only one provider supplies an ISRC or an otherwise exact recording relationship.
  const sameRecording = candidates.filter(c => identity(c.artist) === identity(args.artist || '') && identity(c.title) === identity(args.title));
  if (sameRecording.length > 1) for (const c of sameRecording) c.confidence = 'review';
  candidates.sort((a,b) => Number(b.confidence === 'exact') - Number(a.confidence === 'exact'));
  return {status,candidates:candidates.slice(0,16),warnings,retryAfter};
}

async function readTrack(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let bytes = 0, body = '';
  const decoder = new TextDecoder();
  while (true) {
    const {value,done} = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 4096) { await reader.cancel(); throw new RangeError(); }
    body += decoder.decode(value,{stream:true});
  }
  return JSON.parse(body + decoder.decode());
}

export async function handleLookup(request, env = {}, ctx = {}) {
  if (request.method !== 'POST') return reply({error:'Use POST.'},405,{Allow:'POST'});
  const origin = new URL(request.url).origin;
  if (request.headers.has('Origin') && request.headers.get('Origin') !== origin)
    return reply({error:'Open the scanner to look up tracks.'},403);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || ''))
    return reply({error:'Send JSON.'},415);
  let track;
  try { track = await readTrack(request); }
  catch (err) { return reply({error:err instanceof RangeError ? 'Track details are too long.' : 'Invalid JSON.'},err instanceof RangeError ? 413 : 400); }
  if (!track || !['youtube','soundcloud'].includes(track.platform) || typeof track.title !== 'string' ||
     (track.artist != null && typeof track.artist !== 'string') || !track.title.trim() ||
     track.title.length > 320 || (track.artist || '').length > 250)
    return reply({error:'Provide a title, an optional artist, and a YouTube or SoundCloud platform.'},400);
  const result = await resolveTrack({artist:text(track.artist,250),title:text(track.title,320),
    platform:track.platform,env,fetchJSON:requestJSON(origin,ctx)});
  return reply(result,result.status === 'unavailable' ? 503 : 200,
    result.retryAfter ? {'Retry-After':String(result.retryAfter)} : {});
}
