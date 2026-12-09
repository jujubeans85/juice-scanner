import test from 'node:test';
import assert from 'node:assert/strict';

const base = { artist: 'Bicep', title: 'Glue', platform: 'youtube', env: {} };
const src = './additional.mjs';
const adb = { strArtist: 'Bicep', strTrack: 'Glue', strMusicVid: 'https://www.youtube.com/watch?v=ABCDEFGHIJK' };
const ytItem = { id:{ videoId: 'ZYXWVUTSRQP' }, snippet: { title: 'Bicep &amp; Friends', channelTitle: 'Ninja Tune' } };
const creds = { SOUNDCLOUD_CLIENT_ID:'client', SOUNDCLOUD_CLIENT_SECRET:'secret' };

test('track metadata exactness preserves remixes, and ignores non-track metadata', async () => {
  const { additionalLookup } = await import(src + '?exact');
  const res = await additionalLookup({ ...base, fetchJSON: async (url) => {
    assert.equal(new URL(url).searchParams.get('s'), 'Bicep');
    return { track: [adb, {...adb, strTrack:'Glue (Mix)'}, { ...adb, strMusicVid: null }] };
  } });
  assert.equal(res.available, true);
  assert.deepEqual(res.candidates.map(c=>c.confidence), ['exact','review']);
});

test('a video on another platform cannot prevent a keyed YouTube fallback', async () => {
  const { additionalLookup } = await import(src + '?youtube');
  const urls = [];
  const res = await additionalLookup({ ...base, env: { YOUTUBE_API_KEY: 'secret' }, cleanUrl: () => '',
    fetchJSON: async (url, options) => {
      urls.push(url);
      if (url.includes('theaudiodb')) return { track: [ {...adb, strMusicVid:'https://vimeo.com/12'} ] };
      assert.equal(options.headers['X-Goog-Api-Key'], 'secret');
      assert.equal(new URL(url).searchParams.get('type'), 'video');
      return {items: [ytItem, {id:{playlistId:'slug'}}, {id:{videoId:'bad'}}]};
    }
  });
  assert.equal(urls.length, 2);
  assert.equal(res.candidates[1].title, 'Bicep & Friends');
  assert.equal(res.candidates[1].confidence, 'review');
  assert.ok(!JSON.stringify(res).includes('secret'));
});

test('curated direct video saves a redundant YouTube quota call', async () => {
  const { additionalLookup } = await import(src + '?skip');
  let calls = 0;
  const res = await additionalLookup({ ...base, env:{YOUTUBE_API_KEY:'test'},
    cleanUrl: () => adb.strMusicVid, fetchJSON: async () => { calls++; return {track:[adb]}; } });
  assert.equal(calls, 1);
  assert.equal(res.candidates[0].url, adb.strMusicVid);
});

test('reports a retryable rate limit and avoids immediate repeated calls', async () => {
  const { additionalLookup } = await import(src + '?backoff');
  let calls = 0;
  const args = { ...base, fetchJSON: async () => {
    calls++;
    throw Object.assign(new Error('upstream secret'), { status:429 });
  } };
  for (let i = 0; i < 2; i++) {
    const res = await additionalLookup(args);
    assert.equal(res.available, false);
    assert.ok(res.retryAfter >= 59);
    assert.equal(res.warnings.length, 1);
    assert.ok(!res.warnings[0].includes('upstream secret'));
  }
  assert.equal(calls, 1);
});

test('SoundCloud uses server-only OAuth, reuses token, accepts only track-kind search entries', async () => {
  const { additionalLookup } = await import(src + '?oauth');
  let tokens = 0;
  const res1 = await additionalLookup({ ...base, platform:'soundcloud', fetchJSON: async () => assert.fail('no configuration') });
  assert.deepEqual(res1, { candidates:[], warnings:[], available:false, retryAfter:0 });
  const fetchJSON = async (url, opts) => {
    if (url.includes('/oauth/')) {
      tokens++;
      assert.equal(opts.method, 'POST');
      assert.equal(opts.headers.Authorization, 'Basic ' + btoa('client:secret'));
      return {access_token:'access-private',refresh_token:'refresh-private',expires_in:3600};
    }
    assert.equal(opts.headers.Authorization, 'OAuth access-private');
    return { collection: [
      { kind:'track', permalink_url:'https://soundcloud.com/ninja-tune/bicep-glue', title:'Glue', metadata_artist:'Bicep', user:{username:'Ninja Tune'} },
      { kind:'playlist', permalink_url:'https://soundcloud.com/ninja-tune/sets/test', title:'Album' }
    ] };
  };
  for(let i=0;i<2;i++) {
    const res = await additionalLookup({...base,platform:'soundcloud',env:creds,fetchJSON});
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].artist, 'Bicep');
    assert.equal(res.candidates[0].uploader, 'Ninja Tune');
    assert.equal(res.candidates[0].confidence,'review');
    assert.ok(!JSON.stringify(res).includes('private'));
  }
  assert.equal(tokens, 1);
});

test('soundcloud renews a rejected access token with the stored refresh token', async () => {
  const { additionalLookup } = await import(src + '?renew');
  const grants = [];
  const args = { ...base,env:creds,platform:'soundcloud',fetchJSON: async (url, opts) => {
    if(url.includes('/oauth/')) {
      const fields = new URLSearchParams(opts.body);
      const type=fields.get('grant_type'); grants.push(type);
      if(type === 'refresh_token') assert.equal(fields.get('refresh_token'), 'refresh-original');
      return {access_token: type, refresh_token: 'refresh-original',expires_in:3600};
    }
    if(opts.headers.Authorization.endsWith('client_credentials')) throw Object.assign(new Error(),{status:401});
    return {collection:[]};
  } };
  assert.equal((await additionalLookup(args)).available,false);
  assert.equal((await additionalLookup(args)).available,true);
  assert.deepEqual(grants,['client_credentials','refresh_token']);
});

test('SoundCloud auto-matches only complete recording credits with edition-specific evidence', async () => {
  const { additionalLookup } = await import(src + '?identified');
  const record = {permalink_url:'https://soundcloud.com/bicep/glue',title:'Glue',metadata_artist:'Bicep'};
  const search = async (extra, artist=base.artist) => (await additionalLookup({...base,artist,platform:'soundcloud',env:creds,
    fetchJSON: async url => url.includes('/oauth/') ? {access_token:'test'} : {collection:[{...record,...extra}]}})).candidates[0];
  assert.equal((await search({isrc:'GBCCK1700052'})).confidence, 'exact');
  assert.equal((await search({metadata_artist:null,user:{verified:true,username:'Bicep'}})).confidence, 'exact');
  for (const entry of [{isrc:'bad'}, {title:'Glue (Live)',isrc:'GBCCK1700052'}, {access:'preview',isrc:'GBCCK1700052'},
    {user:{verified:true,username:'Other DJ'}}, {metadata_artist:null,user:{verified:false,username:'Bicep'}}])
    assert.equal((await search(entry)).confidence, 'review');
  assert.equal((await search({isrc:'GBCCK1700052'},'')).confidence, 'review');
});
