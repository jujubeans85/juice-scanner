const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const itemId = /^Q[1-9]\d*$/;
// Song, single, audio track, music video, studio recording, cover and title track.
const playableItemTypes = new Set(['Q7366','Q134556','Q7302866','Q193977','Q15975575','Q155171','Q105107253','Q25203386','Q430010','Q64100970']);
const mediaRelations = new Set(['free streaming', 'streaming', 'download for free', 'purchase for download']);
const clean = (s) => String(s || '').normalize('NFC').trim().replace(/\s+/gu, ' ');
const lower = (s) => clean(s).toLowerCase();
const comparable = (s) => lower(s).normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function comparableTitle(asked, found) {
  const a = comparable(asked), b = comparable(found);
  if (!a || !b) return false;
  return a === b || a.startsWith(b + ' ') || b.startsWith(a + ' ');
}
const artistCredit = (recording) => (recording['artist-credit'] || [])
  .map(credit => (credit.name || credit.artist?.name || '') + (credit.joinphrase || '')).join('').trim();

function mbUrl(path, query) {
  const url = new URL('https://musicbrainz.org/ws/2/' + path);
  url.search = new URLSearchParams({...query, fmt:'json'});
  return url;
}
function literal(value) {
  return '"' + value.replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, char => '\\' + char) + '"';
}

function recordingMeta(recording, request) {
  const artist = artistCredit(recording), title = clean(recording.title);
  const version = clean(recording.disambiguation);
  const qualified = version ? title + ' (' + version + ')' : title;
  if (request.artist && comparable(request.artist) !== comparable(artist)) return null;
  if (!comparableTitle(request.title, title) && !comparableTitle(request.title, qualified)) return null;
  const exact = Boolean(request.artist && lower(request.artist) === lower(artist)
    && lower(request.title) === lower(qualified));
  return {id:recording.id, artist, title:qualified, exact, plainTitle:title};
}

function candidatesFromRelations(entity, meta, platform, kind, exact) {
  const result = [];
  for (const relation of entity.relations || []) {
    if (!mediaRelations.has(relation.type) || relation.ended || relation['target-type'] !== 'url') continue;
    const url = globalThis.TrackCore.cleanUrl(relation.url?.resource, platform);
    if (url) result.push({platform, url, artist:meta.artist, title:meta.title, uploader:'',
      provider:'MusicBrainz', confidence:exact ? 'exact' : 'review',
      evidence:kind + ' · ' + meta.artist + ' — ' + meta.title + ' · ' + meta.id});
  }
  return result;
}

function onlyRecordingOnRelease(release, id) {
  if (release.media?.length !== 1) return false;
  const disc = release.media[0];
  return disc.tracks?.length === 1 && Number(disc['track-count']) === 1 &&
    !disc.pregap && !(disc['data-tracks'] || []).length && disc.tracks[0].recording?.id === id;
}

export async function musicBrainz(args) {
  const {artist, title, platform, fetchJSON} = args;
  // A mix can be indexed in the track title or in the recording's disambiguation.
  const edition = /^(.*?)\s*[([]([^()[\]]+)[)\]]\s*$/u.exec(title)
    || /^(.*?)\s+[-–—]\s+(.+?\b(?:mix|edit|version|dub|remix|remaster|vip)\b.*)$/iu.exec(title);
  let recordingQuery = 'recording:' + literal(title);
  if (edition && edition[1].trim()) recordingQuery = '(' + recordingQuery + ' OR (recording:'
    + literal(edition[1].trim()) + ' AND comment:' + literal(edition[2].trim()) + '))';
  const query = recordingQuery + (artist ? ' AND artist:' + literal(artist) : '');
  const search = await fetchJSON(mbUrl('recording/', {query, limit:12}));
  if (!Array.isArray(search?.recordings)) throw Error('MusicBrainz returned an incomplete response.');
  const records = search.recordings.map(entry => ({entry, meta:recordingMeta(entry, args)}))
    .filter(({entry, meta}) => meta && uuid.test(entry.id))
    .sort((a,b) => Number(b.meta.exact) - Number(a.meta.exact));
  const candidates = [];
  const exactCount = records.filter(r => r.meta.exact).length;
  let releaseHint;
  try {
    for (const {entry, meta} of records.slice(0,2)) {
      const detail = await fetchJSON(mbUrl('recording/' + entry.id, {inc:'url-rels artist-credits'}));
      const detailMeta = recordingMeta(detail, args);
      if (detail.id !== entry.id || !detailMeta) continue;
      const exact = meta.exact && detailMeta.exact && exactCount === 1;
      candidates.push(...candidatesFromRelations(detail, detailMeta, platform, 'Recording link', exact));
      if (!releaseHint) {
        const release = (entry.releases || []).find(r => uuid.test(r.id)
          && comparable(r.title) === comparable(meta.plainTitle)
          && Number(r['track-count'] ?? r.media?.[0]?.['track-count']) === 1);
        if (release) releaseHint = {id:release.id, meta:detailMeta};
      }
    }
    if (!candidates.length && releaseHint) {
      const release = await fetchJSON(mbUrl('release/' + releaseHint.id, {inc:'url-rels recordings'}));
      if (release.id === releaseHint.id && onlyRecordingOnRelease(release, releaseHint.meta.id)) {
        candidates.push(...candidatesFromRelations(release, releaseHint.meta, platform, 'Single-track release link', false));
      }
    }
  } catch (err) {
    if (!candidates.length) throw err;
    return {candidates,available:true, warnings:['MusicBrainz could only check part of the recording list.'],retryAfter:err.retryAfter || 0};
  }
  return {candidates, available:true};
}

function wiki(params, fetchJSON) {
  const url = new URL('https://www.wikidata.org/w/api.php');
  url.search = new URLSearchParams({...params, format:'json', maxlag:'5'});
  return fetchJSON(url).then(data => {
    if (data?.error) {
      const error = Error('Wikidata could not complete its lookup.');
      error.retryAfter = data.error.code === 'maxlag' ? 10 : 0;
      throw error;
    }
    return data;
  });
}
function values(item, property) {
  return (item.claims?.[property] || []).filter(claim => claim.rank !== 'deprecated' &&
    claim.mainsnak?.snaktype === 'value').map(claim => claim.mainsnak.datavalue?.value);
}
const label = (entity) => entity?.labels?.en?.value || '';

export async function wikidata({artist,title,platform,fetchJSON}) {
  const prop = platform === 'youtube' ? 'P1651' : 'P3040';
  const terms = comparable(title);
  if (!terms) return {candidates:[],available:true};
  // Restrict the index before ranking: common titles also match films, colours and artists.
  const srsearch = terms + ' haswbstatement:' + prop + ' haswbstatement:P175';
  const search = await wiki({action:'query',list:'search',srnamespace:'0',srlimit:'12',srprop:'',srsearch},fetchJSON);
  if (!Array.isArray(search?.query?.search)) throw Error('Wikidata returned an incomplete search.');
  const ids = search.query.search.map(hit => hit.title).filter(id => itemId.test(id));
  const empty = {candidates:[],available:true};
  if (!ids.length) return empty;
  const lookup = (keys, props) => wiki({action:'wbgetentities',ids:keys.join('|'),languages:'en',props}, fetchJSON);
  const entities = (await lookup(ids, 'claims|labels')).entities;
  if (!entities) throw Error('Wikidata could not return recording details.');
  const items = Object.values(entities).filter(item => values(item,'P31').some(type => playableItemTypes.has(type?.id)) &&
    comparableTitle(title,label(item)) && values(item,prop).length && values(item,'P175').length);
  const people = [...new Set(items.flatMap(item => values(item,'P175').map(v => v?.id)).filter(id => itemId.test(id)))].slice(0,50);
  if (!people.length) return empty;
  const performers = (await lookup(people, 'labels|aliases')).entities;
  if (!performers) throw Error('Wikidata could not return performer details.');
  const candidates = [];
  for (const item of items) {
    const creditedIds = values(item,'P175');
    const acts = creditedIds.map(v => performers[v?.id]).filter(Boolean);
    const credits = acts.map(label).filter(Boolean).join(' & ');
    const aliases = acts.flatMap(act => [label(act), ...(act.aliases?.en || []).map(a => a.value)]);
    if (!credits || (artist && ![credits,...aliases].some(a => comparable(a) === comparable(artist)))) continue;
    const isrcs = [...new Set(values(item,'P1243'))];
    const isRecording = values(item,'P31').some(type => ['Q7302866','Q15975575'].includes(type?.id));
    const exactRecording = isRecording && artist && creditedIds.length === acts.length && acts.every(label)
      && lower(artist) === lower(credits) && lower(title) === lower(label(item))
      && isrcs.length === 1 && /^[a-z]{2}[a-z0-9]{3}\d{7}$/i.test(isrcs[0]);
    for (const value of values(item,prop)) {
      if (typeof value !== 'string') continue;
      if (platform === 'youtube' && !/^[A-Za-z0-9_-]{11}$/.test(value)) continue;
      if (platform === 'soundcloud' && !/^[\w-]+\/[\w-]+$/.test(value)) continue;
      const url = platform === 'youtube' ? 'https://www.youtube.com/watch?v=' + value : 'https://soundcloud.com/' + value;
      const unqualified = item.claims[prop].some(claim => claim.rank !== 'deprecated' &&
        claim.mainsnak?.datavalue?.value === value && !Object.keys(claim.qualifiers || {}).length);
      const exact = exactRecording && unqualified;
      candidates.push({platform,url,artist:credits,title:label(item),uploader:'',provider:'Wikidata',confidence:exact ? 'exact' : 'review',
        evidence:exact ? 'Linked on the matching artist’s recording · ' + item.id + ' · ISRC ' + isrcs[0] :
          'Linked on the performer’s song entry · ' + item.id + ' · check the recording version.'});
    }
  }
  return {candidates,available:true};
}
