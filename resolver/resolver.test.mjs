import test from 'node:test';
import assert from 'node:assert/strict';
import {handleLookup, resolveTrack} from './resolver.mjs';
import {musicBrainz, wikidata} from './catalogues.mjs';

const id = '00000000-0000-0000-0000-000000000001';
const other = '00000000-0000-0000-0000-000000000002';
const releaseId = '4d75c94d-ab5f-45e6-a874-bf2adbfa696a';
const sc = 'https://soundcloud.com/four-tet/lost-village-23rd-august-2025';
const defaultTrack = {artist:'Four Tet',title:'Lost Village 23rd August 2025',platform:'soundcloud'};
const recording = (overrides = {}) => ({id,title:defaultTrack.title,'artist-credit':[{name:'Four Tet'}],...overrides});
const relation = (resource, overrides={}) => ({type:'free streaming','target-type':'url',url:{resource},...overrides});
const mb = (records,details,releases) => async (input) => {
  const url = new URL(input), path = url.pathname.split('/').filter(Boolean);
  if (url.hostname === 'www.wikidata.org') return {query:{search:[]}};
  if (path.at(-1) === 'recording') return {recordings:records};
  if (path.at(-2) === 'recording') { assert.equal(url.searchParams.get('inc'),'url-rels artist-credits'); return details[path.at(-1)]; }
  if (path.at(-2) === 'release') { assert.equal(url.searchParams.get('inc'),'url-rels recordings'); return releases?.[path.at(-1)]; }
  throw Error('Unexpected request '+url);
};

test('single precise MB link survives canonicalization, duplicate tracking URL and reserved routes',async () => {
  const item = recording({relations:[relation(sc+'?si=123'),relation(sc),relation('https://soundcloud.com/search/sounds?q=song'),
    relation('https://soundcloud.com/other/track',{ended:true}),relation('https://soundcloud.com/other/commentary',{type:'review'})]});
  const data = await resolveTrack({...defaultTrack,env:{},fetchJSON:mb([item],{[id]:item})});
  assert.equal(data.status,'ok'); assert.equal(data.candidates.length,1);
  assert.equal(data.candidates[0].url,sc); assert.equal(data.candidates[0].confidence,'exact');
  assert.match(data.candidates[0].evidence,/Recording link/);
});

test('matching versions can be indexed in MusicBrainz title or disambiguation',async () => {
  const item = recording({title:'Pulse',disambiguation:'Plasma Remix',relations:[relation(sc)]});
  let search;
  const impl = mb([item],{[id]:item});
  const data = await musicBrainz({...defaultTrack,title:'Pulse (Plasma Remix)',fetchJSON:(url) => {
    if (url.searchParams.has('query')) search=url.searchParams.get('query');
    return impl(url);
  }});
  assert.match(search,/comment:"Plasma Remix"/); assert.equal(data.candidates[0].confidence,'exact');
});

test('duplicate exact titles from different recordings need review, including when one has no link',async () => {
  const first = recording({relations:[relation(sc)]}), second = recording({id:other});
  const data = await musicBrainz({...defaultTrack, fetchJSON:mb([first,second],{[id]:first,[other]:second})});
  assert.equal(data.candidates[0].confidence,'review');
});

test('unqualified alternative edition cannot become exact; title-only remains review',async () => {
  const r = recording({title:'Pulse', disambiguation:'live edit',relations:[relation(sc)]});
  let data=await musicBrainz({...defaultTrack,title:'Pulse',fetchJSON:mb([r],{[id]:r})});
  assert.equal(data.candidates[0].title,'Pulse (live edit)'); assert.equal(data.candidates[0].confidence,'review');
  data=await musicBrainz({...defaultTrack,title:'Pulse (live edit)',artist:'',fetchJSON:mb([r],{[id]:r})});
  assert.equal(data.candidates[0].confidence,'review');
});

test('release URL must refer to release with just the same recording',async () => {
  const r=recording({releases:[{id:releaseId,title:defaultTrack.title,'track-count':1}]});
  const disc={'track-count':1,tracks:[{recording:{id}}]};
  const solve=(media) => musicBrainz({...defaultTrack,fetchJSON:mb([r],{[id]:r},{[releaseId]:{id:releaseId,media,relations:[relation(sc)]}})});
  const yes=await solve([disc]); assert.equal(yes.candidates[0].confidence,'review');
  assert.match(yes.candidates[0].evidence,/Single-track release/);
  assert.equal((await solve([{...disc,tracks:[{recording:{id:other}}]}])).candidates.length,0);
  assert.equal((await solve([disc,disc])).candidates.length,0);
});

function claim(value) {return {rank:'normal',mainsnak:{snaktype:'value',datavalue:{value}}};}
function wikiFixture(type='Q7366',act='Four Tet',value='four-tet/lost-village-23rd-august-2025') {
  return async input => {
    const q=new URL(input).searchParams;
    if (q.get('action')==='query') return {query:{search:[{title:'Q1'}]}};
    if (q.get('ids')==='Q1') return {entities:{Q1:{id:'Q1',labels:{en:{value:defaultTrack.title}},
      claims:{P31:[claim({id:type})],P175:[claim({id:'Q2'})],P3040:[claim(value)]}}}};
    if (q.get('ids')?.split('|').includes('Q2')) return {entities:{Q2:{labels:{en:{value:act}}}}};
    throw Error('Unknown fixture');
  };
}

test('Wikidata verifies song item and performer even when site paths or unrelated items match search',async () => {
  const yes=await wikidata({...defaultTrack,fetchJSON:wikiFixture()});
  assert.equal(yes.candidates[0].url,sc); assert.equal(yes.candidates[0].confidence,'review');
  for (const params of [['Q482994'],['Q7366','another band'],['Q7366','Four Tet','four-tet']])
    assert.equal((await wikidata({...defaultTrack,fetchJSON:wikiFixture(...params)})).candidates.length,0);
});

test('Wikidata auto-matches an exactly credited, ISRC-identified audio track with an unqualified platform link',async () => {
  const fixture = wikiFixture('Q7302866');
  async function lookup(extra,artist=defaultTrack.artist,title=defaultTrack.title) {
    return (await wikidata({...defaultTrack,artist,title,fetchJSON:async url=>{
      const data=await fixture(url), claims=data.entities?.Q1?.claims;
      if (claims) {claims.P1243=[claim('GBAAA1200001')];extra?.(claims);}
      return data;
    }})).candidates[0];
  }
  assert.equal((await lookup()).confidence,'exact');
  assert.equal((await lookup(claims=>{claims.P1243=[];})).confidence,'review');
  assert.equal((await lookup(claims=>{claims.P3040[0].qualifiers={P518:[{}]};})).confidence,'review');
  assert.equal((await lookup(claims=>{claims.P175.push(claim({id:'Q3'}));})).confidence,'review');
  assert.equal((await lookup(undefined,'')).confidence,'review');
});

test('a second URL with the same complete credit blocks automatic selection across catalogues',async () => {
  const record=recording({relations:[relation(sc)]}), mbFixture=mb([record],{[id]:record});
  const wiki=wikiFixture('Q7366',defaultTrack.artist,'four-tet/alternate');
  const data=await resolveTrack({...defaultTrack,env:{},fetchJSON:url=>new URL(url).hostname==='musicbrainz.org' ? mbFixture(url) : wiki(url)});
  assert.equal(data.candidates.length,2);
  assert.ok(data.candidates.every(c=>c.confidence==='review'));
});

test('upstream throttling differs from zero results and partial provider failure',async () => {
  const throttle=()=>{throw Object.assign(Error('upstream'),{status:429,retryAfter:67})};
  const base={...defaultTrack,env:{}};
  const down=await resolveTrack({...base,fetchJSON:throttle});
  assert.equal(down.status,'unavailable');assert.equal(down.retryAfter,67);assert.equal(down.warnings.length,2);
  const partial=await resolveTrack({...base,fetchJSON:async url=>new URL(url).host==='musicbrainz.org'?throttle():{query:{search:[]}}});
  assert.equal(partial.status,'partial');assert.equal(partial.retryAfter,67);
  const empty=await resolveTrack({...base,fetchJSON:mb([],{})});
  assert.equal(empty.status,'ok');assert.equal(empty.warnings.length,0);
});

test('HTTP entry rejects invalid input/cross-site requests before contacting providers',async () => {
  const target='https://unit.test/api/resolve';
  const req=(body,headers={})=>new Request(target,{method:'POST',headers:{'Content-Type':'application/json',...headers},body});
  assert.equal((await handleLookup(new Request(target))).status,405);
  assert.equal((await handleLookup(req('{"title":"x"}'))).status,400);
  assert.equal((await handleLookup(req('x'.repeat(5000)))).status,413);
  assert.equal((await handleLookup(req('{}',{Origin:'https://other.test'}))).status,403);
});

test('HTTP entry completes request through real resolver routing and keyless JSON fetch',async () => {
  const original=globalThis.fetch;
  const item=recording({relations:[relation(sc)]}), source=mb([item],{[id]:item});
  try {
    globalThis.fetch=async (url,options)=>{
      assert.match(options.headers.get('User-Agent'),/CrateJuice/);
      return new Response(JSON.stringify(await source(url)),{headers:{'content-type':'application/json'}});
    };
    const request=new Request('https://unit.test/api/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(defaultTrack)});
    const res=await handleLookup(request);assert.equal(res.status,200);
    assert.equal((await res.json()).candidates[0].url,sc);
  } finally {globalThis.fetch=original;}
});
