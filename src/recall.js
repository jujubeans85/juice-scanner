/* Offline recording lookup. Requires TrackCore. Every suggestion carries a real catalogue URL. */
(function (root) {
  'use strict';
  const platforms = ['youtube', 'soundcloud'];
  const strict = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'")
    .replace(/[“”]/gu, '"').replace(/[–—−]/gu, '-').replace(/\s+/gu, ' ').trim();
  const fold = value => strict(value).normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/['’]/gu, '').replace(/&/gu, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const tag = /\b(?:remix(?:es)?|rework|revision|refix|reboot|remaster(?:ed)?|edit|mix|mashup|bootleg|vip|instrumental|acapella|a cappella|dub|unplugged|acoustic|extended|live|cover|reprise|re-recorded|rerecorded|sped up|slowed|radio version|demo|mono|stereo|radio cut|club cut)\b/iu;
  function splitFeature(label) {
    // Keep version labels after "feat. Guest", and keep alternate labels inside a featuring parenthesis.
    const credits=[];
    const keepVersion=(whole,credit) => {
      if (tag.test(credit)) return whole;
      credits.push(fold(credit));
      return ' ';
    };
    const text=label.replace(/[(\[]\s*(?:feat(?:uring)?|ft)\.?\s+([^()[\]]+)[)\]]/giu,keepVersion)
      .replace(/\s+(?:feat(?:uring)?|ft)\.?\s+([^()[\]]+?)(?=\s[-–—]\s|\(|\[|$)/giu,keepVersion)
      .replace(/\s+/gu,' ').trim();
    return {text,credit:credits.filter(Boolean).join(' ')};
  }
  function releaseTitle(title) {
    // The catalogue appends descriptive source metadata to a release name in brackets.
    // Treat alternate performance, mix, edit, mastering, and concert labels as distinct recordings.
    const match=title.match(/^(.+) \(([^()]*)\)$/u);
    if (!match) return '';
    const detail=match[2];
    if (tag.test(detail) || /\b(?:inch|restoration|version|performance|concert|ceremony|part|snippet|cut|alternate|stripped)\b/iu.test(detail)) return '';
    if (/^(?:official (?:music )?video|full album recording)$/iu.test(detail) ||
      /\b(?:single|(?:album |studio )?recording)\b/iu.test(detail) &&
      /\b(?:studio|album|official|artist.channel|universal audio|jive audio)\b/iu.test(detail)) return match[1];
    return '';
  }
  function version(title) {
    // Qualifiers in brackets and after dashes commonly identify a specific mix/editor.
    const groups = [...title.matchAll(/[(\[]([^()\[\]]+)[)\]]/gu)].map(m => m[1]);
    const tails = title.split(/\s[-–—]\s/u).slice(1);
    const qualifier = groups.concat(tails).filter(part => tag.test(part)).map(fold).join('|');
    const marker = (fold(title).match(new RegExp(tag.source,'giu')) || []).sort().join('|');
    return {marker, qualifier};
  }
  function versionCompatible(a,b) {
    if (a.marker !== b.marker) return false;
    return !(a.qualifier && b.qualifier && a.qualifier !== b.qualifier);
  }
  function grams(text) {
    const word = ' ' + text + ' ';
    const set = new Set();
    for (let i=0; i < word.length-2; i++) set.add(word.slice(i,i+3));
    return set;
  }
  function add(index,key,id) {
    if (!key) return;
    const existing = index.get(key);
    if (existing) existing.push(id);
    else index.set(key,[id]);
  }
  // Bounded edit distance includes adjacent letter swaps, common in hand-corrected OCR.
  function similar(a,b) {
    if (a === b) return 1;
    const size = Math.max(a.length,b.length);
    const limit = Math.min(4, Math.floor(size * .24));
    if (!a || !b || size > 180 || limit === 0 || Math.abs(a.length-b.length)>limit) return 0;
    let prevPrev = [], prev = Array.from({length:b.length+1},(_,i)=>i);
    for (let i=1;i<=a.length;i++) {
      const next = [i];
      let low = i;
      for (let j=1;j<=b.length;j++) {
        let distance = Math.min(prev[j]+1,next[j-1]+1,prev[j-1]+(a[i-1]!==b[j-1]));
        if (i>1 && j>1 && a[i-1]===b[j-2] && a[i-2]===b[j-1]) distance=Math.min(distance,prevPrev[j-2]+1);
        next[j]=distance;
        low=Math.min(low,distance);
      }
      if (low>limit) return 0;
      prevPrev=prev; prev=next;
    }
    return prev[b.length]<=limit ? 1-prev[b.length]/size : 0;
  }
  function usableArtist(value) {
    return !/^(?:(?:artist|performer) (?:unresolved|unknown)|unknown(?: artist)?|n\/?a|various artists)$/iu.test(value || '');
  }
  function createIndex(catalog) {
    const core = root.TrackCore;
    if (!core) throw Error('Load track-core.js before creating the recording index.');
    const exact=new Map(), folded=new Map(), titles=new Map(), artists=new Map(), fragments=new Map();
    const records=[];
    const identities = new Set();
    function addVariant(entry, artistText, titleText, titleCredit=false, featureCredit='') {
      const artist=fold(artistText), title=fold(titleText);
      if (!title) return;
      const id = records.length;
      records.push({entry,artist,title,titleCredit,featureCredit,version:version(titleText)});
      add(titles,title,id);
      add(artists,artist,id);
      for (const gram of grams(title)) add(fragments,gram,id);
    }
    for (const source of catalog || []) {
      if (!source || !source.title) continue;
      const entry={artist:usableArtist(source.artist) ? String(source.artist || '') : '', title:String(source.title), uploader:String(source.uploader || ''),
        youtube:core.cleanUrl(source.youtube,'youtube'), soundcloud:core.cleanUrl(source.soundcloud,'soundcloud'),
        reviewOnly:!!source.reviewOnly, kind:source.kind || ''};
      if (!entry.youtube && !entry.soundcloud) continue;
      const identity=JSON.stringify([entry.artist,entry.title,entry.uploader,entry.youtube,entry.soundcloud,entry.reviewOnly,entry.kind]);
      if (identities.has(identity)) continue;
      identities.add(identity);
      const artist=entry.artist || entry.uploader;
      const id=records.length;
      addVariant(entry,artist,entry.title);
      if (records.length===id) continue;
      if (entry.artist && (!entry.reviewOnly || entry.kind==='alternate')) {
        add(exact,strict(entry.artist)+'\0'+strict(entry.title),id);
        if (fold(entry.artist)) add(folded,fold(entry.artist)+'\0'+fold(entry.title),id);
      }
      if (!entry.reviewOnly && entry.artist) {
        const base=releaseTitle(entry.title);
        if (base) {
          const alias=records.length;
          addVariant(entry,entry.artist,base);
          if (records.length>alias) {
            add(exact,strict(entry.artist)+'\0'+strict(base),alias);
            if (fold(entry.artist)) add(folded,fold(entry.artist)+'\0'+fold(base),alias);
          }
        }
      }
      const featured=splitFeature(entry.title);
      if (featured.credit && featured.text) addVariant(entry,artist,featured.text,false,featured.credit);
      // Unverified SoundCloud credits sometimes put the performer in the upload title.
      if (entry.reviewOnly && !entry.artist) {
        const split = entry.title.match(/^(.+?)\s[-–—]\s(.+)$/u);
        if (split && !tag.test(split[1])) {
          addVariant(entry,split[1],split[2],true);
          const short=splitFeature(split[2]);
          if (short.credit && short.text) addVariant(entry,split[1],short.text,true,short.credit);
        }
      }
    }
    function exactIds(artist,title) {
      return exact.get(strict(artist)+'\0'+strict(title)) || folded.get(fold(artist)+'\0'+fold(title)) || [];
    }
    function identifyPair(first,second) {
      const forward=exactIds(first.title,second.title), reverse=exactIds(second.title,first.title);
      if (!forward.length && !reverse.length) return null;
      if (forward.length && reverse.length) return {ambiguous:true};
      const entries=(forward.length ? forward : reverse).map(i=>records[i].entry);
      if (!entries.some(entry=>!entry.reviewOnly)) return null;
      for (const p of platforms) {
        const links=new Set(entries.map(entry=>entry[p]).filter(Boolean));
        for (const row of [first,second]) if (row[p]) links.add(row[p]);
        if (links.size>1) return {ambiguous:true};
      }
      return forward.length ? {artist:first.title,title:second.title} : {artist:second.title,title:first.title};
    }
    function playlistText(text) {
      const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
      if (lines.length < 4 || lines.some(line => /\t|https?:\/\//iu.test(line))) return null;
      const badge = /^(?:(?:.{0,4}\bvideo\s*[•·.«:-])|[©ⓔ])\s*/iu;
      const result = [];
      let evidence = 0;
      for (let i = 0; i + 1 < lines.length; i += 2) {
        const title = lines[i], credit = lines[i+1].replace(badge,'').trim();
        if (!credit || badge.test(title) || exactIds(title,credit).length ||
            (i && exactIds(title,lines[i-1]).length)) return null;
        if (credit !== lines[i+1] || exactIds(credit,title).length) evidence++;
        result.push(credit+'\t'+title);
      }
      if (lines.length % 2) result.push(lines.at(-1));
      return evidence >= 2 ? result.join('\n') : null;
    }
    function parseAuto(text,source='',previous=[]) {
      // Re-reading an unchanged line must keep its manually corrected identity and its recording evidence.
      const saved=new Map(), protectedLines=new Set();
      for (const row of previous) {
        if (!row.raw || !(row._edited || platforms.some(p=>row[p] || row['_omit_'+p]))) continue;
        saved.set(row.raw,row);
        for (const line of row.raw.split('\n')) protectedLines.add(line);
      }
      return core.parseTracks(text,{source,identifyPair(first,second) {
        const old=saved.get(first.raw+'\n'+second.raw);
        if (old) {
          const identity=old._parsedIdentity || JSON.stringify([old.artist,old.title]);
          for (const [artist,title] of [[first.title,second.title],[second.title,first.title]]) {
            if (identity===JSON.stringify([artist,title])) return {artist,title};
          }
        }
        if ([first,second].some(row=>protectedLines.has(row.raw.split('\n')[0]))) return null;
        return identifyPair(first,second);
      }});
    }
    function matchRows(rows) {
      return rows.map(row => {
        const result={...row};
        const ids=row.artist && row.title && usableArtist(row.artist)
          ? exactIds(row.artist,row.title).concat(exactIds(row.title,row.artist)) : [];
        const matches=ids.map(i=>records[i].entry);
        for (const p of platforms) {
          if (row[p] || row['_omit_'+p]) continue;
          const urls=new Set(matches.map(entry=>entry[p]).filter(Boolean));
          if (urls.size!==1 || !matches.some(entry=>!entry.reviewOnly && entry[p])) continue;
          result[p]=urls.values().next().value;
          result[p+'_origin']='catalog';
        }
        return result;
      });
    }
    function candidates(row,platform,limit=5) {
      if (!platforms.includes(platform) || limit<1) return [];
      let originalTitle=row.title || '';
      let originalArtist=usableArtist(row.artist) ? row.artist || '' : '';
      if (!originalTitle) { originalTitle=originalArtist; originalArtist=''; }
      const directions=[[originalArtist,originalTitle,false]];
      if (originalArtist && originalTitle) directions.push([originalTitle,originalArtist,true]);
      // Some clipboard and album-track layouts leave a whole "Artist - Title" in the title field.
      if (!originalArtist) {
        const split=originalTitle.match(/^(.+?)\s[-–—]\s(.+)$/u);
        if (split) directions.push([split[1],split[2],false],[split[2],split[1],true]);
      }
      for (const [artist,title,swapped] of directions.slice()) {
        const creditedTitle=splitFeature(title), creditedArtist=splitFeature(artist);
        if (creditedArtist.credit || creditedTitle.credit) directions.push([creditedArtist.text,creditedTitle.text,swapped,
          [creditedArtist.credit,creditedTitle.credit].filter(Boolean).join(' ')]);
      }
      const best=new Map();
      for (const [inputArtist,inputTitle,swapped,featureCredit] of directions) {
        const artist=fold(inputArtist), title=fold(inputTitle);
        if (!title) continue;
        const targetVersion=version(inputTitle);
        const pool=new Set(titles.get(title));
        for (const id of artists.get(artist) || []) pool.add(id);
        // Rare title fragments surface one-word OCR slips without scanning the whole archive.
        const postings=[...grams(title)].map(g=>fragments.get(g)).filter(Boolean).sort((a,b)=>a.length-b.length);
        for (const list of postings.slice(0,6)) if (list.length<=600) for (const id of list) pool.add(id);
        for (const id of pool) {
          const item=records[id], entry=item.entry, url=entry[platform];
          if (!url || featureCredit && item.featureCredit && featureCredit!==item.featureCredit) continue;
          const titleScore=similar(title,item.title);
          if (!titleScore || !versionCompatible(targetVersion,item.version)) continue;
          const artistScore=artist ? similar(artist,item.artist) : 0;
          if (artist && !artistScore) continue;
          if (!artist && titleScore<.85) continue;
          const exactTitle=title===item.title, exactArtist=artist && artist===item.artist;
          let reason=exactTitle ? 'Same title' : 'Similar title';
          if (exactArtist) reason += entry.artist ? ' and artist' : item.titleCredit ? ' and artist named in upload title' : ' and matching source credit';
          else if (artistScore) reason+=' and similar artist credit';
          if (featureCredit || item.featureCredit) reason+=' · check featured credit';
          if (swapped) reason+=' · artist and title reversed';
          if (entry.kind==='alternate') reason+=' · alternate upload';
          let score=.7*titleScore+.24*artistScore+(entry.reviewOnly?0:.04)+(swapped?0:.01);
          if (!best.has(url) || best.get(url).score<score) best.set(url,{artist:entry.artist,title:entry.title,uploader:entry.uploader,url,platform,score,reason});
        }
      }
      return [...best.values()].sort((a,b)=>b.score-a.score || a.title.localeCompare(b.title) || a.url.localeCompare(b.url)).slice(0,limit);
    }
    return {matchRows,candidates,parseAuto,playlistText};
  }
  const api={createIndex};
  if (typeof module==='object' && module.exports) module.exports=api;
  root.TrackRecall=api;
})(typeof globalThis!=='undefined'?globalThis:this);
