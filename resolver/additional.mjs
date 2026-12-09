// Recording metadata providers. Only the server reads platform credentials.
// The caller validates all result URLs with the scanner's shared recording URL parser.
const RESULT_LIMIT = 5;
const audioDB = { nextRequest: 0 };
let soundCloudSession;

function text(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0, 400) : '';
}

function identity(value) {
  return text(value).normalize('NFC').toLowerCase();
}

function xmlText(value) {
  return text(value).replace(/&(amp|quot|apos|lt|gt|#39|#x27);/gi, (entity, name) => ({
    amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', '#39': "'", '#x27': "'"
  })[name.toLowerCase()] || entity);
}

function deferred(seconds) {
  return Object.assign(new Error('Retry later'), { retryAfter: seconds, status: 429 });
}

function errorReport(provider, err) {
  const seconds = Math.max(0, Number(err?.retryAfter) || 0, err?.status === 429 ? 5 : 0);
  const reason = seconds ? 'is rate limited. Try again in ' + seconds + ' seconds.' :
    [401, 403].includes(err?.status) ? 'declined the request. Check credentials or quota.' :
    'could not finish the lookup. Retry when connected.';
  return { candidates: [], available: false, warnings: [provider + ' ' + reason], retryAfter: seconds };
}

async function lookupAudioDB({ artist, title, env, fetchJSON }) {
  // Free API policy permits 30 requests/minute. Space requests within this worker.
  const delay = Math.max(0, audioDB.nextRequest - Date.now());
  if (delay > 6500) throw deferred(Math.ceil(delay / 1000));
  audioDB.nextRequest = Date.now() + delay + 2050;
  if (delay) await new Promise(resolve => setTimeout(resolve, delay));

  const key = text(env.THEAUDIODB_API_KEY) || '123';
  const url = new URL('https://www.theaudiodb.com/api/v1/json/' + encodeURIComponent(key) + '/searchtrack.php');
  url.search = new URLSearchParams({ s: artist, t: title }).toString();
  let data;
  try {
    data = await fetchJSON(url.href);
  } catch (err) {
    if (err?.status === 429) {
      const seconds = Math.max(60, Number(err.retryAfter) || 0);
      audioDB.nextRequest = Math.max(audioDB.nextRequest, Date.now() + seconds * 1000);
      throw deferred(seconds);
    }
    throw err;
  }
  if (!data || !Object.hasOwn(data, 'track') || (data.track !== null && !Array.isArray(data.track))) {
    throw new Error('Unexpected track response');
  }
  return (data.track || []).slice(0, RESULT_LIMIT).flatMap(track => {
    if (!text(track?.strMusicVid) || !text(track.strTrack) || !text(track.strArtist)) return [];
    const exact = identity(track.strTrack) === identity(title) && identity(track.strArtist) === identity(artist);
    return [{
      platform: 'youtube', url: text(track.strMusicVid), artist: text(track.strArtist),
      title: text(track.strTrack), uploader: '', provider: 'TheAudioDB',
      evidence: exact ? 'The artist and title match a track with a linked music video.' :
        'TheAudioDB lists this music video on a nearby track record. Check the artist and version.',
      confidence: exact ? 'exact' : 'review'
    }];
  });
}

async function lookupYouTube({ artist, title, env, fetchJSON }) {
  const url = new URL('https://www.googleapis.com/youtube/v3/search');
  url.search = new URLSearchParams({
    part: 'snippet', type: 'video', q: [artist, title].filter(Boolean).join(' '),
    maxResults: String(RESULT_LIMIT), fields: 'items(id/videoId,snippet(title,channelTitle))'
  }).toString();
  const data = await fetchJSON(url.href, { headers: { 'X-Goog-Api-Key': env.YOUTUBE_API_KEY } });
  if (!Array.isArray(data?.items)) throw new Error('Unexpected search response');
  return data.items.flatMap(item => {
    const id = item?.id?.videoId;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(id) || !text(item.snippet?.title)) return [];
    return [{
      platform: 'youtube', url: 'https://www.youtube.com/watch?v=' + id,
      artist: '', title: xmlText(item.snippet.title), uploader: xmlText(item.snippet.channelTitle),
      provider: 'YouTube', evidence: 'YouTube video search. Check the uploader and recording version.', confidence: 'review'
    }];
  });
}

async function soundCloudToken(env, fetchJSON) {
  const id = env.SOUNDCLOUD_CLIENT_ID;
  if (soundCloudSession?.id !== id) soundCloudSession = { id };
  const session = soundCloudSession;
  if (session.access && session.expires > Date.now()) return session.access;
  if (session.authorizing) throw deferred(2);
  session.authorizing = true;
  try {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
    let form;
    if (session.refresh) {
      form = { grant_type: 'refresh_token', client_id: id, client_secret: env.SOUNDCLOUD_CLIENT_SECRET, refresh_token: session.refresh };
    } else {
      headers.Authorization = 'Basic ' + btoa(id + ':' + env.SOUNDCLOUD_CLIENT_SECRET);
      form = { grant_type: 'client_credentials' };
    }
    const token = await fetchJSON('https://secure.soundcloud.com/oauth/token', {
      method: 'POST', headers, body: new URLSearchParams(form).toString()
    });
    if (!token || typeof token.access_token !== 'string' || !token.access_token) throw new Error('Invalid token response');
    session.access = token.access_token;
    session.refresh = typeof token.refresh_token === 'string' ? token.refresh_token : '';
    const lifetime = Math.max(1, (Number(token.expires_in) || 3600) - 60);
    session.expires = Date.now() + lifetime * 1000;
    return session.access;
  } catch (err) {
    if ([400, 401, 403].includes(err?.status)) session.refresh = '';
    throw err;
  } finally {
    session.authorizing = false;
  }
}

async function lookupSoundCloud({ artist, title, env, fetchJSON }) {
  const access = await soundCloudToken(env, fetchJSON);
  const url = new URL('https://api.soundcloud.com/tracks');
  url.search = new URLSearchParams({
    q: [artist, title].filter(Boolean).join(' '), limit: String(RESULT_LIMIT), linked_partitioning: 'true'
  }).toString();
  let data;
  try {
    data = await fetchJSON(url.href, { headers: { Authorization: 'OAuth ' + access } });
  } catch (err) {
    if (err?.status === 401 && soundCloudSession?.access === access) soundCloudSession.expires = 0;
    throw err;
  }
  const tracks = Array.isArray(data) ? data : data?.collection;
  if (!Array.isArray(tracks)) throw new Error('Unexpected search response');
  return tracks.slice(0, RESULT_LIMIT).flatMap(track => {
    if (!track || (track.kind && track.kind !== 'track') || !text(track.permalink_url) || !text(track.title)) return [];
    const uploader = text(track.user?.username);
    const credit = text(track.metadata_artist) || text(track.publisher_metadata?.artist)
      || (track.user?.verified === true ? uploader : '');
    const isrc = [track.isrc, track.publisher_metadata?.isrc].map(text).find(s => /^[a-z]{2}[a-z0-9]{3}\d{7}$/i.test(s));
    const identified = isrc
      || (track.user?.verified === true && identity(uploader) === identity(credit));
    const exact = Boolean(artist && identified && !['blocked','preview'].includes(track.access)
      && identity(credit) === identity(artist) && identity(track.title) === identity(title));
    return [{
      platform: 'soundcloud', url: text(track.permalink_url), title: text(track.title),
      artist: credit, uploader, provider: 'SoundCloud', confidence: exact ? 'exact' : 'review',
      evidence: exact ? (isrc ? 'Matching artist and track title on a SoundCloud recording with ISRC ' + isrc + '.' :
        'Matching track title on the credited artist’s verified SoundCloud account.') :
        'SoundCloud track search. Check the uploader and recording version.'
    }];
  });
}

export async function additionalLookup(args) {
  const { env = {}, platform } = args;
  const results = { candidates: [], warnings: [], retryAfter: 0, available: false };
  const run = async (name, provider) => {
    try {
      const candidates = await provider({ ...args, env });
      results.candidates.push(...candidates);
      results.available = true;
    } catch (err) {
      const failure = errorReport(name, err);
      results.warnings.push(...failure.warnings);
      results.retryAfter = Math.max(results.retryAfter, failure.retryAfter);
    }
  };
  if (platform === 'youtube') {
    if (text(args.artist) && text(args.title)) await run('TheAudioDB', lookupAudioDB);
    const exactVideo = results.candidates.some(c => c.confidence === 'exact' && args.cleanUrl?.(c.url, platform));
    if (env.YOUTUBE_API_KEY && !exactVideo) await run('YouTube', lookupYouTube);
  } else if (platform === 'soundcloud' && env.SOUNDCLOUD_CLIENT_ID && env.SOUNDCLOUD_CLIENT_SECRET) {
    await run('SoundCloud', lookupSoundCloud);
  }
  return results;
}
