import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../src/track-core.js';
import '../src/recall.js';

const yt = 'https://www.youtube.com/watch?v=';
const entry = (artist,title,id,extra={}) => ({artist,title,youtube:yt+id,...extra});
const sky = entry('Quiet Dept','Sky Window','a1234567890');
const dial = entry('Arco','Night Dial','b1234567890');
const index = TrackRecall.createIndex([sky,dial]);
const names = rows => rows.map(({artist,title}) => [artist,title]);

test('recognizes both physical orders, preserves OCR and leaves uncatalogued titles as rows', () => {
  const text='01. Quiet Dept\nSky Window\nA mystery\nNight Dial\nArco';
  const rows=index.matchRows(index.parseAuto(text,'image.png'));
  assert.deepEqual(names(rows),[[sky.artist,sky.title],['','A mystery'],[dial.artist,dial.title]]);
  assert.deepEqual(rows.map(row=>row.raw),['01. Quiet Dept\nSky Window','A mystery','Night Dial\nArco']);
  assert.ok(rows.every(row=>row.source==='image.png'));
  assert.deepEqual(rows.map(row=>row.youtube),[sky.youtube,'',dial.youtube]);
});

test('never joins across a blank, header, ignored line, unrelated structured row or explicit layout', () => {
  for (const middle of ['','Title Artist','Shuffle play','Band — Record']) {
    assert.ok(index.parseAuto('Quiet Dept\n'+middle+'\nSky Window').every(row=>row.artist!==sky.artist));
  }
  for (const layout of ['one-title','artist-title','title-artist']) {
    const rows=TrackCore.parseTracks('Sky Window\nQuiet Dept',{layout,identifyPair:()=>assert.fail()});
    assert.equal(rows.length,2);
  }
  assert.deepEqual(names(TrackCore.parseTracks('Sky Window\nQuiet Dept',{layout:'stacked-artist-title'})),
    [['Sky Window','Quiet Dept']]);
});

test('requires one unambiguous recording and direction, accepts no fuzzy or review-only match', () => {
  const reverse = entry(sky.title,sky.artist,'c1234567890');
  const conflict = entry(sky.artist,sky.title,'d1234567890');
  for (const entries of [[sky,reverse],[sky,conflict],[{...sky,reviewOnly:true,kind:'alternate'}],[]]) {
    const rows=TrackRecall.createIndex(entries).parseAuto('Quiet Dept\nSky Window');
    assert.equal(rows.length,2);
  }
  assert.equal(index.parseAuto('Quiet Dept\nSky Windo').length,2);
  assert.equal(index.parseAuto('Quiet Dept\nSky Window (Extended Remix)').length,2);
});

test('detects overlapping pairs before joining any of their rows', () => {
  const overlaps=TrackRecall.createIndex([sky,dial,entry('Sky Window','Fire Garden','c1234567890')]);
  const rows=overlaps.parseAuto('Quiet Dept\nSky Window\nFire Garden\nArco\nNight Dial');
  assert.deepEqual(names(rows),[['','Quiet Dept'],['','Sky Window'],['','Fire Garden'],[dial.artist,dial.title]]);
});

test('preserves embedded direct link evidence and declines conflicts', () => {
  const rows=index.matchRows(index.parseAuto('Quiet Dept\nSky Window\n'+sky.youtube));
  assert.equal(rows.length,1);
  assert.equal(rows[0].youtube,sky.youtube);
  assert.equal(rows[0].youtube_origin,'image');
  assert.equal(rows[0].raw,'Quiet Dept\nSky Window\n'+sky.youtube);
  const conflict=index.parseAuto('Quiet Dept\nSky Window\n'+dial.youtube);
  assert.equal(conflict.length,2);
  assert.equal(conflict[1].youtube,dial.youtube);
});

test('keeps prior manual row boundaries and IDs matchable by raw OCR and original identity', () => {
  const text='Quiet Dept\nSky Window';
  const corrected={raw:'Quiet Dept',title:'My corrected title',_edited:true,
    _parsedIdentity:JSON.stringify(['','Quiet Dept'])};
  assert.equal(index.parseAuto(text,'scan',[corrected]).length,2);
  const correctedPair={raw:text,artist:'New credit',title:'New title',_edited:true,
    _parsedIdentity:JSON.stringify([sky.artist,sky.title])};
  const empty=TrackRecall.createIndex([]);
  const [same]=empty.parseAuto(text,'scan',[correctedPair]);
  assert.equal(same.raw,correctedPair.raw);
  assert.equal(JSON.stringify([same.artist,same.title]),correctedPair._parsedIdentity);
});
