import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
const read = file => readFileSync(new URL('../'+file, import.meta.url),'utf8');
const html = read('dist/index.html');
const component = name => html.split('<script data-component="'+name+'">')[1].split('</script>')[0];
test('sample scan exports six literal URL lines and passes six intact arguments to yt-dlp', async () => {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id,{select(){},addEventListener(_,fn){this.click=fn;}});
    return nodes.get(id);
  };
  let clipboard;
  const c = vm.createContext({URL, console, plural:(n,label)=>n+" "+label, $:node, navigator:{clipboard:{writeText(v){clipboard=v;}}},openDialog(){},msg(){}});
  c.window=c;
  for (const file of ['track-core.js','starter.js','recall.js','command-builder.js']) vm.runInContext(component(file),c);
  c.core=c.TrackCore;
  const rows=c.TrackRecall.createIndex(c.TrackStarter).matchRows(c.core.parseTracks('Daft Punk - One More Time\nBill Withers - Lovely Day\n2 Heads - Out of the City (Extended Mix)'));
  c.exportedRows=()=>rows;
  const text=c.core.toText(rows);
  const links=text.split('\n');
  assert.equal(links.length,6);
  const app=component('app.js');
  vm.runInContext(app.slice(app.indexOf("    $('generate-command').addEventListener"),app.indexOf('    let installPrompt;')),c);
  for (const [value,path] of [['external','.'],['current','~/Documents/CRATE/WAV']]) {
    const target = {value};
    await node('generate-command').click({target});
    assert.equal(target.value,'');
    assert.equal(node('external-hint').hidden,value !== 'external');
    assert(clipboard.includes('--audio-format wav'));
    assert(clipboard.includes('-P "'+path+'"'));
    assert(clipboard.endsWith(links.map(c.CansCommands.quote).join(' ')));
  }
  assert.equal(node('copy-text').value,clipboard);
  const dir=mkdtempSync('/tmp/juice-batch-');
  const stub='#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nprintf "%s\\n" "$@"\n';
  assert.match(clipboard,/^python3 -m yt_dlp /);
  assert.doesNotMatch(clipboard,/[\r\n]|&&|; \}/);
  writeFileSync(dir+'/python3',stub,{mode:0o755});
  const run=spawnSync('sh',['-c',clipboard],{encoding:'utf8',env:{...process.env,HOME:dir,PATH:dir+':'+process.env.PATH}});
  rmSync(dir,{recursive:true,force:true});
  assert.equal(run.status,0,run.stderr);
  assert.equal(run.stdout.trim(),text);
});
test('home screen install and offline assets are scoped to repository path',()=>{
  const manifest=JSON.parse(read('dist/manifest.webmanifest'));
  assert.equal(manifest.name,'JUICE SCANNER');
  assert.equal(manifest.scope,'./');
  assert.equal(manifest.start_url,'./');
  assert(html.includes("register('./sw.js'"));
  assert.equal(html.includes('chatgpt.site'),false);
  new vm.Script(component('portable-lookup.js'));
});

test('CANS repairs encoded separators and hard-wrapped YouTube query lines in a 12-link paste', () => {
  const c = vm.createContext({URL});
  vm.runInContext(component('command-builder.js'),c);
  const ids='KHgM7mU9kCA zusPNBN1kZ4 WGjeIcjSVG8 hptgodUKoVM iPdmTmmLtp4 q4wLJiwt_Jo D5WCGh5acyY n03fU07Fw_U FDzYuXpyUTI DYNH7SdRZxo U78wNnzjCtU 2QOV7udYkEk'.split(' ');
  const links=ids.map(id=>'https://www.youtube.com/watch?v='+id);
  for (const sep of ['\n','\r\n','%0A','%250D%250A']) {
    const pasted=links.map(u=>u.replace('watch?v=','watch?\nv=\n')).join(sep);
    assert.deepEqual(Array.from(c.CansCommands.urls(pasted)),links);
    assert.equal(c.CansCommands.build(pasted),c.CansCommands.buildURLs(links));
  }
  assert.equal(c.CansCommands.normalizeBatch('https://example.com/a%0Ab'),'https://example.com/a%0Ab');
});

test('fallback screenshot OCR pairs eight visible titles with their credits and preserves the mix', () => {
  const c=vm.createContext({URL}); c.window=c;
  for (const file of ['track-core.js','starter.js','recall.js']) vm.runInContext(component(file),c);
  const index=c.TrackRecall.createIndex(c.TrackStarter);
  const raw="Paradise Circus\nMassive Attack, Hope Sandoval\nKelly Watch the Stars\nCG) Video « AIR\nBreathe\n© Télépopmusik, Angela McCluskey\nKnow by Now\nRobert Palmer\nLet Me See\n© Morcheeba\nOne of These Mornings\nMoby\nCome Undone - Comin’ Together Mix\nDuran Duran\nSummer Sun\nCommon Saints";
  const rows=index.matchRows(c.TrackCore.parseTracks(index.playlistText(raw)));
  assert.equal(rows.length,8);
  assert.equal(rows[6].youtube,'https://www.youtube.com/watch?v=ct4NzUnGBgE');
  assert.equal(c.TrackCore.toText(rows).split('\n').length,8);
  assert.equal(index.playlistText('Song A\nSong B\nSong C\nSong D'),null);
});

test('generated a-Shell command retries only a failed recording and continues after exhausted alternatives', () => {
  const c=vm.createContext({URL});
  vm.runInContext(component('command-builder.js'),c);
  const dir=mkdtempSync('/tmp/juice-retry-');
  const url=id=>'https://www.youtube.com/watch?v='+id;
  const [a,b,c1,d,last]=['6hUkyKBsGtQ','ZN1HuFgqABI','DQf0l4c0FIA','XSPJdAKpjoI','hqxbSggZ-vI'].map(url);
  const command=c.CansCommands.scannerCommand([a,c1,last],'external');
  try {
    writeFileSync(dir+'/yt_dlp.py',`import os
from types import SimpleNamespace
utils = SimpleNamespace(DownloadError=RuntimeError)
def parse_options(args):
    assert args[args.index("-P")+1]=="." and args[args.index("--audio-format")+1]=="wav"
    return SimpleNamespace(ydl_opts={})
class YoutubeDL:
    def __init__(self,options): pass
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def download(self,urls):
        print(urls[0])
        return int(urls[0] in os.environ["FAIL"].split())
`);
    for (const [fail,expected,status] of [
      [[],[a,c1,last],0], [[a,c1],[a,b,c1,d,last],0], [[a,b],[a,b,c1,last],1]
    ]) {
      const run=spawnSync('sh',['-c',command],{encoding:'utf8',env:{...process.env,PYTHONPATH:dir,FAIL:fail.join(' ')}});
      assert.equal(run.status,status,run.stderr);
      assert.deepEqual(run.stdout.trim().split('\n'),expected);
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
