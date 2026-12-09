(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const core = window.TrackCore;
  const platforms = ['youtube', 'soundcloud'];
  const brand = {youtube:'YouTube', soundcloud:'SoundCloud'};
  const origins = {manual:'Pasted by you', catalog:'Exact catalogue match', image:'From screenshot text',
    online_exact:'Exact online match', confirmed_online:'Online match you confirmed', confirmed_catalogue:'Catalogue match you confirmed'};
  const archive = Array.isArray(window.TrackArchiveReview) ? window.TrackArchiveReview : [];
  const hosted = false;
  const STORE = 'cratejuice.trackscanner.v1';
  const starter = Array.isArray(window.TrackStarter) ? window.TrackStarter : [];
  const previews = new Map();
  const processing = new Map();
  const linksUI = {};
  const server = {ocr:false, lookup:false};
  let state = {sources:[], learned:[], imported:[]};
  let sourceInEditor = null;
  let trackInEditor = null;
  let messageTimer;
  let chain = Promise.resolve();
  let scanEpoch = 0;
  let matchSerial = 0;
  let catalogIndex;
  let personalIndex;
  let batch = null;
  let cooldownUntil = 0;
  const lookupLifetime = 24 * 60 * 60 * 1000;
  let autoTimer;
  let autoPending = false;
  let schedulerReady = false;

  function element(tag, cls, value) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (value !== undefined) el.textContent = value;
    return el;
  }
  function button(label, cls, fn) {
    const el = element('button', cls, label);
    el.type = 'button';
    el.addEventListener('click', fn);
    return el;
  }
  function id() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2); }
  function pairKey(row) { return JSON.stringify([row.artist || '', row.title || '']); }
  function tracks() { return state.sources.flatMap(source => source.rows); }
  function presentSource(uid) { return state.sources.find(source => source.id === uid); }
  function plural(n,one,many) { return n + ' ' + (n===1 ? one : (many || one+'s')); }
  function msg(text) {
    const note = $('toast');
    note.textContent = text; note.hidden = false;
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { note.hidden = true; },5500);
  }
  function save() {
    try { localStorage.setItem(STORE,JSON.stringify(state)); }
    catch (err) { $('storage-info').textContent = 'Browser storage is unavailable or full. Export your tracklist and catalogue before closing this page.'; }
  }
  function restore() {
    try {
      const value = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (value && Array.isArray(value.sources) && Array.isArray(value.learned) && Array.isArray(value.imported)) {
        state = value;
        for (const s of state.sources) {
          if (!Array.isArray(s.rows)) s.rows=[];
          if (s.phase === 'reading' || s.phase === 'waiting') {
            s.phase='error'; s.problem='Reading was interrupted. Add the image again or paste its text here.';
          }
        }
      }
    } catch (_) { $('storage-info').textContent = 'This browser could not restore the previous session. Export a CSV before closing.'; }
  }
  function openDialog(dialog) {
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open','');
  }
  function closeDialog(dialog) {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
  function snapshotLink(row) {
    return {artist:row.artist || '',title:row.title || '',youtube:row.youtube || '',soundcloud:row.soundcloud || ''};
  }
  function combineCatalog(a,b) {
    const filter = new Set();
    return a.concat(b).map(snapshotLink).filter(row => {
      const key = JSON.stringify(row);
      if (filter.has(key)) return false;
      filter.add(key); return true;
    });
  }
  function getCatalogIndex() {
    if (!catalogIndex && window.TrackRecall) {
      catalogIndex = TrackRecall.createIndex([...starter, ...archive, ...state.imported, ...state.learned]);
      personalIndex = TrackRecall.createIndex(state.learned);
    }
    return catalogIndex;
  }
  function matchRows(rows) {
    if(!rows.length)return [];
    const original=rows.map(row => {
      const fresh={...row};
      for (const p of platforms) if(fresh[p+'_origin']==='catalog') {fresh[p]='';fresh[p+'_origin']='';}
      return fresh;
    });
    getCatalogIndex();
    const exact = catalogIndex ? catalogIndex.matchRows(original) : core.applyCatalog(original, starter.concat(state.imported,state.learned));
    const personal = personalIndex ? personalIndex.matchRows(original) : core.applyCatalog(original,state.learned);
    return exact.map((row,i) => {
      const result={...row};
      for (const p of platforms) {
        if (!original[i][p] && personal[i][p]) {result[p]=personal[i][p]; result[p+'_origin']='catalog';}
        if (row['_omit_'+p] && !original[i][p]) {result[p]='';result[p+'_origin']='';}
      }
      return result;
    });
  }
  function rematchAll() {
    const rows = matchRows(tracks());
    let offset=0;
    for(const source of state.sources) {
      source.rows=rows.slice(offset,offset+source.rows.length);
      offset+=source.rows.length;
    }
  }
  function readSourceText(text,layout,source) {
    const name=source?.name || '';
    const index=layout==='auto' && getCatalogIndex();
    if (index && source?.kind === 'image') {
      const paired = index.playlistText(text);
      if (paired) return core.parseTracks(paired,{source:name});
    }
    return index ? index.parseAuto(text,name,source?.rows || []) : core.parseTracks(text,{layout,source:name});
  }
  function parsedSource(source) {
    const previousByRaw=new Map();
    for(const row of source.rows) {
      const identity=JSON.stringify([row.raw,row._parsedIdentity || pairKey(row)]);
      if(!previousByRaw.has(identity)) previousByRaw.set(identity,[]);
      previousByRaw.get(identity).push(row);
    }
    const fresh=readSourceText(source.text,source.layout,source).map(row=>{
      const key=pairKey(row), previous=previousByRaw.get(JSON.stringify([row.raw,key]))?.shift();
      return previous ? {...previous} : {...row,_id:id(),_parsedIdentity:key};
    });
    source.rows=matchRows(fresh);
  }
  function hasBrowserOCR() { return typeof window.TrackOCR?.recognize==='function' || typeof window.TrackLocalOCR==='function'; }
  function runtime() {
    const any=hasBrowserOCR() || server.ocr;
    $('runtime').classList.toggle('ready',any);
    $('runtime').lastElementChild.textContent=hasBrowserOCR()?'On-device OCR':server.ocr?'Local '+(server.backend || 'OCR'):'Text input ready';
  }
  async function getStatus() {
    runtime();
    if (hosted || !/^https?:$/.test(location.protocol) || !['localhost','127.0.0.1','[::1]'].includes(location.hostname)) return;
    try {
      const response = await fetch('/api/status',{cache:'no-store'});
      if (!response.ok || !response.headers.get('content-type')?.includes('json')) return;
      Object.assign(server,await response.json()); runtime(); renderTracks();
      if(server.lookup) scheduleLookup();
    } catch (_) { /* Static copies use browser OCR. */ }
  }
  function formatProgress(value) {
    if (typeof value==='object' && value) value=value.progress;
    if(typeof value!=='number' || !Number.isFinite(value)) return '';
    return Math.round(Math.max(0,Math.min(1,value))*100)+'%';
  }
  function sourceStatus(source) {
    if(source.phase==='waiting') return 'Queued';
    if(source.phase==='reading') return ('Reading image '+(processing.get(source.id) || '')).trim();
    if(source.phase==='error') return 'Could not read · tap to paste text';
    return plural(source.rows.length,'track')+' · tap to review';
  }
  function renderSources() {
    const list=$('source-list'), frag=document.createDocumentFragment();
    state.sources.forEach((source,index)=>{
      const li=element('li'), main=button('','source-main',()=>editSource(source));
      main.id='source-'+source.id;
      main.disabled=['waiting','reading'].includes(source.phase);
      const label=element('span'), sub=element('small','',sourceStatus(source));
      sub.dataset.statusFor=source.id;
      label.append(element('strong','',source.name),sub);
      main.append(element('span','seq',String(index+1).padStart(2,'0')),label);
      li.append(main);
      for(const [delta,symbol] of [[-1,'↑'],[1,'↓']]) {
        const move=button(symbol,'icon-control',()=>{
          const next=index+delta;
          [state.sources[index],state.sources[next]]=[state.sources[next],state.sources[index]];
          save(); render();
          $('source-'+source.id)?.focus();
        });
        move.setAttribute('aria-label','Move '+source.name+(delta<0?' earlier':' later'));
        move.disabled=index+delta<0 || index+delta>=state.sources.length;
        li.append(move);
      }
      frag.append(li);
    });
    list.replaceChildren(frag);
    $('source-count').textContent=String(state.sources.length).padStart(2,'0');
  }
  function savedLookup(row,p) {
    const record = row._lookup?.[p];
    return record && record.key === pairKey(row) ? record : null;
  }
  function hasReview(row) {
    return platforms.some(p => !row[p] && !row['_omit_'+p] && savedLookup(row,p)?.candidates?.length);
  }
  function inFilter(row,filter) {
    if (filter === 'review') return hasReview(row);
    if (filter === 'missing') return platforms.some(p=>!row[p]);
    return !platforms.includes(filter) || !row[filter];
  }
  function hasLookup() {
    return hosted || server.lookup || typeof window.TrackPortableLookup==='function';
  }
  function canLookup() {
    return navigator.onLine !== false && hasLookup();
  }
  function renderTracks() {
    const rows=tracks(), filter=$('row-filter').value, frag=document.createDocumentFragment();
    $('tracks-empty').hidden=!!rows.length;
    $('tracks-filled').hidden=!rows.length;
    $('track-count').textContent=String(rows.length).padStart(2,'0');
    $('coverage').replaceChildren(...platforms.map(p=>{
      const n=rows.filter(row=>core.cleanUrl(row[p],p)).length;
      return element('span','coverage-count',brand[p]+' '+n+' / '+rows.length);
    }));
    const review = rows.filter(hasReview).length;
    $('review-links').hidden = !review;
    $('review-links').textContent = 'Review '+plural(review,'track');
    const wanted = platforms.includes(filter) ? [filter] : platforms;
    const todo = rows.filter(r=>inFilter(r,filter)).some(r=>wanted.some(p=>!r[p] && !r['_omit_'+p]));
    $('resolve-missing').disabled = !!batch || !todo;
    $('cancel-resolve').hidden = !batch && !(autoPending && !state.lookupPaused);
    $('resolve-hint').textContent = canLookup()
      ? 'Automatic lookup sends artist and title to find YouTube and SoundCloud recordings. Uncertain matches are held for review.'
      : 'This device checks its saved catalogue offline.';
    
    let pos=0,shown=0;
    for(const source of state.sources) {
      let shownGroup=false;
      for(const row of source.rows) {
        pos++;
        if (!inFilter(row,filter)) continue;
        if (!shownGroup && state.sources.length>1) frag.append(element('div','group-label',source.name));
        shownGroup=true; shown++;
        const item=button('','track-row',()=>editTrack(source,row));
        item.id='track-'+row._id;
        const copy=element('span','row-copy'),chips=element('span','badges');
        copy.append(element('strong','',row.title || 'Untitled recording'),element('small','',row.artist || 'Artist unknown'));
        platforms.forEach(p=>{
          const review=!row[p] && !row['_omit_'+p] && savedLookup(row,p)?.candidates?.length;
          const b=element('span','badge'+(row[p]?' on':review?' pending':''),(p==='youtube'?'YT':'SC')+(review?' ?':''));
          b.title=brand[p]+(row[p]?' · '+(origins[row[p+'_origin']] || 'Source linked'):review?' · Match to review':' · Missing');
          b.setAttribute('aria-label',b.title); chips.append(b);
        });
        item.append(element('span','seq',String(pos).padStart(2,'0')),copy,chips,element('span','arrow','›')); frag.append(item);
      }
    }
    if(rows.length&&!shown)frag.append(element('p','no-match','No tracks match this filter.'));
    $('track-list').replaceChildren(frag);
  }
  function imageSource(source) {
    return source.kind ? source.kind==='image' : !source.name.startsWith('Pasted text ');
  }
  function equalRecording(a,b) {
    const normalized=s=>String(s || '').normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
    return !!normalized(a.artist) && !!normalized(a.title) &&
      normalized(a.artist)===normalized(b.artist) && normalized(a.title)===normalized(b.title) &&
      platforms.every(p=>!a[p] || !b[p] || a[p]===b[p]);
  }
  function exportedRows() {
    if(!$('skip-overlaps').checked)return tracks();
    const output=[];
    let preceding=[];
    for(const source of state.sources) {
      const images=imageSource(source);
      const next=source.rows.map(row=>({...row}));
      let overlap=images ? Math.min(preceding.length,next.length) : 0;
      while(overlap && !next.slice(0,overlap).every((row,i)=>equalRecording(preceding[preceding.length-overlap+i],row)))overlap--;
      for(let i=0;i<overlap;i++) {
        const previous=preceding[preceding.length-overlap+i],later=next[i];
        previous.source=[...new Set([...(previous.source || '').split(' | '),later.source].filter(Boolean))].join(' | ');
        if(later.raw && later.raw!==previous.raw)previous.raw=[previous.raw,later.raw].filter(Boolean).join('\n');
        for(const p of platforms)if(!previous[p] && later[p]){previous[p]=later[p];previous[p+'_origin']=later[p+'_origin'];}
        next[i]=previous;
      }
      output.push(...next.slice(overlap));
      preceding=images ? next : [];
    }
    return output;
  }
  function exportText(format) {
    const rows=exportedRows();
    if(!rows.length) return '';
    return format==='csv' ? core.toCSV(rows) : core.toText(rows,format);
  }
  function renderExport() {
    const format=$('export-format').value,rows=exportedRows(),overlap=tracks().length-rows.length;
    const links=core.sourceLinks(rows);
    const missing=rows.filter(row=>platforms.every(p=>!core.cleanUrl(row[p],p))).length;
    $('generate-command').disabled=$('copy-links-txt').disabled=$('save-links-csv').disabled=!links.length;
    $('links-summary').textContent=plural(links.length,'clean link')+' · '+plural(missing,'track')+' without a link';
    if(links.length>200) $('links-summary').textContent+=' · Paste into CANS in batches of 200.';
    const list=$('clean-links');
    // Keep a focused link in place while other tracks are being resolved.
    const current=new Map(Array.from(list.children,item=>[item.firstElementChild.href,item]));
    for(const [index,{row,platform,url}] of links.entries()) {
      const title=[row.artist,row.title].filter(Boolean).join(' — ') || brand[platform];
      let item=current.get(url);
      if(!item) {
        item=element('li');
        const anchor=openLink('',url);
        anchor.append(element('strong','',title),element('span','',url));
        item.append(anchor);
      } else {
        current.delete(url);
        const label=item.firstElementChild.firstElementChild;
        if(label.textContent!==title)label.textContent=title;
      }
      if(list.children[index]!==item) list.insertBefore(item,list.children[index] || null);
    }
    for(const unused of current.values()) unused.remove();
    $('overlap-wrap').hidden=state.sources.filter(imageSource).length<2;
    const count=platforms.includes(format)?new Set(rows.map(row=>core.cleanUrl(row[format],format)).filter(Boolean)).size:rows.length;
    const any=count>0;
    $('download').disabled=!any;
    $('copy').disabled=platforms.includes(format) ? !any : !links.length;
    $('export-all').disabled=!rows.length;
    if(!rows.length) $('export-summary').textContent='Add tracks to enable exports.';
    else if(platforms.includes(format)) {
      const missing=rows.filter(row=>!core.cleanUrl(row[format],format)).length;
      $('export-summary').textContent=plural(count,'unique source URL')+' · '+plural(missing,'track')+' missing this source.';
    } else $('export-summary').textContent=plural(count,'track')+' in CSV, including tracks still missing links.';
    if(overlap)$('export-summary').textContent+=' '+plural(overlap,'overlapping row')+' skipped.';
  }
  function renderCatalog() {
    const imported=state.imported.length,learned=state.learned.length;
    $('catalog-summary').textContent=(starter.length+archive.length).toLocaleString()+' built in · '+(imported+learned).toLocaleString()+' added';
    $('backup-catalog').disabled=!(imported+learned);
  }
  function render() {renderSources();renderTracks();renderExport();renderCatalog();$('new-scan').disabled=!state.sources.length;}
  function makeSource(name) { return {id:id(),name,layout:'auto',text:'',rows:[],phase:'ready'}; }
  async function recognize(file,progress) {
    let localError;
    if(hasBrowserOCR()) {
      try {
        const fn=window.TrackOCR?.recognize || window.TrackLocalOCR;
        return await fn(file,progress);
      } catch(e){localError=e;}
    }
    if(server.ocr) {
      const resp=await fetch('/api/ocr?name='+encodeURIComponent(file.name),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
      const data=await resp.json();
      if(!resp.ok || data.error)throw new Error(data.error || 'OCR request failed');
      return data.text;
    }
    throw localError || new Error('No local OCR engine is available here. Open the full scanner or paste text copied with Live Text.');
  }
  function acceptFiles(items) {
    const files=Array.from(items);
    if(!files.length)return;
    const valid=files.filter(f=>f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif|tiff?|hei[cf]|avif)$/i.test(f.name));
    if(valid.length!==files.length)msg('Only image files were added. Use Import catalogue for CSV or track indexes.');
    const epoch=scanEpoch;
    if(valid.length) state.lookupPaused=false;
    for(const file of valid) {
      const source=makeSource(file.name || 'Tracklist image');
      source.kind='image';source.phase='waiting';
      state.sources.push(source);
      try{previews.set(source.id,URL.createObjectURL(file));}catch(_){}
      chain=chain.then(async()=>{
        if(epoch!==scanEpoch || !presentSource(source.id))return;
        source.phase='reading';renderSources();
        try{
          const text=await recognize(file,progress=>{
            processing.set(source.id,formatProgress(progress));
            const sub=document.querySelector('[data-status-for="'+source.id+'"]');
            if(sub)sub.textContent=sourceStatus(source);
          });
          if(epoch!==scanEpoch || !presentSource(source.id))return;
          if(typeof text!=='string' || !text.trim()) throw new Error('No readable text was found. Try a tighter crop with larger lettering, or paste the track text.');
          source.text=text;source.phase='ready';parsedSource(source);scheduleLookup();
        } catch(e) {
          if(epoch!==scanEpoch || !presentSource(source.id))return;
          source.phase='error';source.problem=e.message||'Image could not be read.';msg('Could not read '+source.name+'. Open it to review.');
        } finally {processing.delete(source.id);if(epoch===scanEpoch){save();render();}}
      }).catch(e=>msg(e.message || 'Could not process image.'));
    }
    save();render();
  }
  function acceptTransfer(transfer) {
    if (!transfer) return;
    if (transfer.files.length) {
      acceptFiles(transfer.files);
      return;
    }
    // Safari supplies dragged links as URI lists. Prefer those over a page title.
    const uris = transfer.getData('text/uri-list').split(/\r?\n/).filter(line => line && !line.startsWith('#'));
    const plain = transfer.getData('text/plain').trim();
    const multipleLinks = plain.split(/\r?\n/).filter(Boolean);
    const usePlainList = multipleLinks.length > 1 && multipleLinks.every(url=>core.cleanUrl(url.trim()));
    const text = uris.length && !usePlainList ? uris.join('\n') : plain;
    if (!text) return;
    const label = uris.length ? 'Recording links' : 'Track text';
    const source = makeSource(label + ' ' + (state.sources.filter(s => s.kind === 'text').length + 1));
    source.kind = 'text';
    source.text = text;
    parsedSource(source);
    if (!source.rows.length) {
      msg('No track found. Use a recording link, track text or a screenshot.');
      return;
    }
    state.sources.push(source);
    state.lookupPaused = false;
    save();
    render();
    scheduleLookup();
  }
  function editSource(source) {
    sourceInEditor=source || null;
    $('source-dialog-title').textContent=source?'Review text':'Paste track text';
    $('source-caption').textContent=source ? [source.name,source.problem].filter(Boolean).join(' · ') : 'Paste lines copied from Photos, a playlist or a setlist.';
    $('source-layout').value=source?.layout || 'auto';
    $('source-text').value=source?.text || ''; $('source-text').setCustomValidity('');
    const preview=previews.get(source?.id);
    $('preview-wrap').hidden=!preview;$('preview-wrap').open=false;
    if(preview)$('source-preview').src=preview;else $('source-preview').removeAttribute('src');
    $('remove-source').hidden=!source;
    estimate();openDialog($('source-dialog'));
    if(!source)$('source-text').focus();
  }
  function estimate() {
    const n=readSourceText($('source-text').value,$('source-layout').value,sourceInEditor).length;
    $('parse-preview').textContent=plural(n,'track')+' from this text and reading order.';
  }
  function purgePreview(s) {
    const url=previews.get(s.id);
    if(url){URL.revokeObjectURL(url);previews.delete(s.id);}
  }
  function updateSource(event) {
    event.preventDefault();
    const text=$('source-text').value,layout=$('source-layout').value;
    if(!text.trim()){$('source-text').setCustomValidity('Enter track text first.');$('source-text').reportValidity();return;}
    const old=sourceInEditor,s=old || makeSource('Pasted text '+(state.sources.filter(x=>x.name.startsWith('Pasted text ')).length+1));
    if(s.text!==text || s.layout!==layout || !s.rows.length) {
      if(old && s.rows.some(row=>row._edited) && !confirm('Rebuild this image’s tracks? Edits on changed lines may be replaced.'))return;
      s.text=text;s.layout=layout;s.phase='ready';s.problem='';parsedSource(s);
    }
    if(!old){s.kind='text';state.sources.push(s);}
    state.lookupPaused=false;scheduleLookup();
    save();render();closeDialog($('source-dialog'));$('source-'+s.id)?.focus();msg(plural(s.rows.length,'track')+' read from '+s.name+'.');
  }
  function openLink(label,url) {
    const el=element('a','',label);el.target='_blank';el.rel='noopener noreferrer';if(url)el.href=url;
    return el;
  }
  function localCandidates(row,p) {
    return (catalogIndex?.candidates(row,p,5) || []).map(c=>({...c,platform:p,provider:'Offline catalogue',evidence:c.reason,confidence:'review',kind:'local'}));
  }
  function mergeCandidates(entries,p) {
    const byURL=new Map();
    for (const entry of entries) {
      if (!entry || (entry.platform && entry.platform!==p)) continue;
      const url=core.cleanUrl(entry.url,p);
      if (!url) continue;
      const candidate={url, title:String(entry.title || url), artist:String(entry.artist || ''), uploader:String(entry.uploader || ''),
        provider:String(entry.provider || entry.source || brand[p]), evidence:String(entry.evidence || ''),
        confidence:entry.confidence==='exact'?'exact':'review', kind:entry.kind==='local'?'local':'online'};
      if (!byURL.has(url) || candidate.confidence==='exact') byURL.set(url,candidate);
    }
    return Array.from(byURL.values()).sort((a,b)=>Number(b.confidence==='exact')-Number(a.confidence==='exact')).slice(0,10);
  }
  function currentCandidates(row,p) {
    return mergeCandidates([...localCandidates(row,p), ...(savedLookup(row,p)?.candidates || []).filter(c=>c.kind!=='local')],p);
  }
  function setLookup(row,p,candidates,checkedAt,attemptedAt=checkedAt,attempts=0) {
    row._lookup={...row._lookup,[p]:{key:pairKey(row),candidates,checkedAt,attemptedAt,attempts}};
  }
  function batchMessage(detail) {
    const line=$('resolve-status');line.textContent=detail;line.hidden=!detail;
  }
  function waitLabel() {
    const seconds=Math.max(1,Math.ceil((cooldownUntil-Date.now())/1000));
    return seconds>=120 ? Math.ceil(seconds/60)+' minutes' : seconds+' seconds';
  }
  async function remoteCandidates(row,p,outerSignal) {
    if (Date.now()<cooldownUntil) throw new Error('Lookup paused. Try again in '+waitLabel()+'.');
    const control=new AbortController();
    const abort=()=>control.abort();
    if (outerSignal?.aborted) abort();
    else outerSignal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,18000);
    try {
      const payload={artist:row.artist || '',title:row.title || '',platform:p};
      const portable=!hosted && !server.lookup && typeof window.TrackPortableLookup==='function';
      const response=portable ? await window.TrackPortableLookup(payload,control.signal) :
        await fetch(hosted?'/api/resolve':'/api/lookup',{
          method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',signal:control.signal,
          body:JSON.stringify(payload)
        });
      if (!response.headers.get('content-type')?.includes('json')) throw new Error('Online lookup is unavailable here. Review catalogue matches, or open the platform search.');
      const data=await response.json();
      const wait=Number(data.retryAfter || response.headers.get('retry-after')) || 0;
      const limited=response.status===429 || ['rate_limited','rate-limited','limited'].includes(data.status);
      if(limited || wait>0) {
        cooldownUntil=Date.now()+Math.min(86400,Math.max(1,wait || 60))*1000;
      }
      const warning=[...(Array.isArray(data.warnings)?data.warnings:[]),data.message || data.error].filter(Boolean).join(' ');
      if(!response.ok || data.error || data.status==='unavailable' || limited)
        throw new Error(limited?'Search limit reached. Try again in '+waitLabel()+'.':warning || 'Online lookup is unavailable. Try again later.');
      const candidates=mergeCandidates((Array.isArray(data.candidates)?data.candidates:[]).map(c=>({...c,kind:'online'})),p);
      return {candidates,warning,partial:data.status==='partial'};
    } catch (e) {
      if (control.signal.aborted && !outerSignal?.aborted) throw new Error('The online search timed out.');
      throw e;
    } finally {
      clearTimeout(timer);outerSignal?.removeEventListener('abort',abort);
    }
  }
  function findExact(row,p,candidates) {
    if(!row.artist || !row.title) return null;
    const key=core.recordingKey(row);
    const exact=candidates.filter(c=>c.kind==='online' && c.confidence==='exact' && c.evidence && c.provider && core.recordingKey(c)===key);
    if(exact.length!==1) return null;
    if(candidates.some(c=>c.kind==='local' && c.url!==exact[0].url && core.recordingKey(c)===key)) return null;
    return exact[0];
  }
  // Coalesce input from multiple images and reconnects. Only one job owns the resolver.
  function scheduleLookup() {
    if (!schedulerReady || state.lookupPaused || !tracks().length) return;
    autoPending=true;
    if (batch) return;
    clearTimeout(autoTimer);
    const wait=canLookup() ? Math.max(0,cooldownUntil-Date.now()) : 0;
    autoTimer=setTimeout(()=>{
      if (batch || state.lookupPaused || platforms.some(p=>linksUI[p]?.request)) return;
      autoPending=false;
      resolveMissing(true);
    },wait+20);
  }
  function groupRows(wanted,filter) {
    const groups=new Map();
    for(const row of tracks()) {
      if(!row.title) continue;
      const identity=pairKey(row);
      for(const p of wanted) {
        const key=JSON.stringify([identity,p]);
        let group=groups.get(key);
        if(!group) {group={row:{artist:row.artist,title:row.title},p,ids:new Set(),prior:null};groups.set(key,group);}
        // Share the last lookup with duplicate screenshot rows, including ones added later.
        const prior=savedLookup(row,p);
        if(prior) {
          const last=group.prior?.attemptedAt || group.prior?.checkedAt || 0;
          if(!group.prior || (prior.attemptedAt || prior.checkedAt || 0)>last) group.prior=prior;
        }
        if(!row[p] && !row['_omit_'+p] && inFilter(row,filter)) group.ids.add(row._id);
      }
    }
    return Array.from(groups.values()).filter(group=>group.ids.size);
  }
  function targets(group) {
    const {p,row,ids}=group;
    return tracks().filter(r=>ids.has(r._id) && pairKey(r)===pairKey(row) && !r[p] && !r['_omit_'+p]);
  }
  function applyLookup(group,candidates,checkedAt,attemptedAt,attempts) {
    let added=0;
    for(const row of targets(group)) {
      setLookup(row,group.p,candidates,checkedAt,attemptedAt,attempts);
      const exact=findExact(row,group.p,candidates);
      if(exact) {
        row[group.p]=exact.url;
        row[group.p+'_origin']='online_exact';
        row[group.p+'_detail']=exact.provider+' · '+exact.evidence;
        added++;
      }
    }
    return added;
  }
  async function resolveMissing(automatic=false) {
    if(batch) return;
    if(!automatic) {
      state.lookupPaused=false;
      autoPending=false;clearTimeout(autoTimer);save();
    }
    const filter=automatic?'all':$('row-filter').value;
    const groups=groupRows(platforms.includes(filter)?[filter]:platforms,filter);
    if(!groups.length) {
      if(tracks().length) batchMessage('Catalogue checked. No outstanding links in this view.');
      return;
    }
    const job={control:new AbortController(),epoch:scanEpoch};
    batch=job;renderTracks();
    let done=0,added=0,paused='',warning='',failures=0,limited=false;
    const online=canLookup(), freshAfter=Date.now()-lookupLifetime;
    try {
      for(const [i,group] of groups.entries()) {
        if(job.control.signal.aborted) break;
        const prior=group.prior;
        group.local=localCandidates(group.row,group.p);
        group.attempts=(prior?.attemptedAt || 0)>freshAfter ? prior.attempts || 0 : 0;
        const candidates=mergeCandidates([...group.local,...(prior?.candidates || []).filter(c=>c.kind==='online')],group.p);
        added+=applyLookup(group,candidates,prior?.checkedAt || 0,prior?.attemptedAt || 0,group.attempts);
        if(i%12===0) {
          batchMessage('Checking the offline catalogue · '+(i+1)+' / '+groups.length);
          await new Promise(resolve=>setTimeout(resolve,0));
        }
      }
      if(job.epoch!==scanEpoch) return;
      save();renderTracks();renderExport();
      if(online && !job.control.signal.aborted) {
        const missing=groups.filter(g=>targets(g).length);
        const stale=missing.filter(g=>(g.prior?.checkedAt || 0)<freshAfter);
        // A manual retry can also refresh a completed scan. Automatic runs always skip fresh results.
        const candidates=automatic || stale.length ? stale : missing;
        const work=candidates.filter(g=>!automatic || g.attempts<2).sort((a,b)=>a.attempts-b.attempts);
        for(const group of work) {
          if(job.control.signal.aborted || !canLookup()) break;
          if(!targets(group).length) continue;
          if(cooldownUntil>Date.now()){limited=true;break;}
          batchMessage('Searching '+brand[group.p]+' · '+(done+1)+' / '+work.length+' · '+[group.row.artist,group.row.title].filter(Boolean).join(' — '));
          let found;
          try {found=await remoteCandidates(group.row,group.p,job.control.signal);}
          catch(e) {
            if(job.control.signal.aborted || job.epoch!==scanEpoch || !canLookup()) break;
            failures++;warning=e.message || 'Search interrupted.';
          }
          if(job.control.signal.aborted || job.epoch!==scanEpoch) break;
          const incomplete=!found || found.partial;
          const priorOnline=(group.prior?.candidates || []).filter(c=>c.kind==='online');
          const onlineCandidates=incomplete ? [...(found?.candidates || []),...priorOnline] : found.candidates;
          const merged=mergeCandidates([...group.local,...onlineCandidates],group.p);
          const now=Date.now();
          added+=applyLookup(group,merged,incomplete?0:now,now,incomplete?group.attempts+1:0);
          done++;
          if(found?.warning)warning=found.warning;
          save();renderTracks();renderExport();
          if(cooldownUntil>Date.now()){limited=true;break;}
          // A failed catalogue request for one track must not discard the remaining queue.
        }
        if(limited) {
          // Honor Retry-After. Each unfinished recording/platform gets at most two automatic attempts per day.
          const more=work.some(g=>targets(g).some(r=>{
            const saved=savedLookup(r,g.p);
            return !saved || (saved.checkedAt || 0)<freshAfter && (saved.attempts || 0)<2;
          }));
          if(more) {autoPending=true;paused='Rate limit reached. Lookup resumes in '+waitLabel()+'.';}
        }
      }
      if(job.epoch===scanEpoch) {
        const reviewCount=tracks().filter(hasReview).length;
        const stopped=state.lookupPaused, offline=!canLookup();
        const report=[stopped?'Lookup stopped.':paused || (offline?'Offline catalogue checked.':'Lookup finished.'),
          plural(added,'exact link')+' added.',plural(reviewCount,'track')+' to review.'];
        if(!stopped && offline && hasLookup())report.push('Online lookup resumes when connected.');
        if(!stopped && !offline && !paused && failures)report.push(plural(failures,'lookup')+' failed. Retry links to check again.');
        if(!stopped && !offline && !paused && warning)report.push(warning);
        batchMessage(report.join(' '));save();
      }
    } catch(e) {
      if(job.epoch===scanEpoch)batchMessage(e.message || 'Lookup interrupted. Tap Retry links to resume.');
    } finally {
      if(batch===job) {
        batch=null;renderTracks();renderExport();
        if(trackInEditor)refreshSearchLinks();
        if(autoPending)scheduleLookup();
      }
    }
  }
  function editorFields() {return {artist:$('artist').value.trim(),title:$('title').value.trim()};}
  function refreshSearchLinks() {
    const fields=editorFields();
    for(const p of platforms) {
      const ui=linksUI[p],url=core.searchUrl(fields,p);
      if(url)ui.search.href=url;else ui.search.removeAttribute('href');
      ui.search.setAttribute('aria-disabled',String(!url));
      ui.find.disabled=!url || !!ui.request || !!batch;
      ui.find.hidden=!canLookup();
    }
  }
  function buildLinkFields() {
    for(const p of platforms) {
      const box=element('section','platform'),head=element('div','platform-name'),label=element('label','',brand[p]+' source');
      const input=element('input');input.id=p+'-link';input.type='text';input.inputMode='url';input.autocomplete='off';input.spellcheck=false;input.placeholder=p==='youtube'?'Paste a YouTube video link':'Paste a SoundCloud track link';label.htmlFor=input.id;
      const origin=element('small');head.append(label,origin);
      const actions=element('div','platform-actions'),search=openLink('Search '+brand[p]+' ↗'),find=button('Find online matches','linklike',()=>lookup(p));
      const listen=openLink('Open source ↗');
      const list=element('div','candidate-list');list.setAttribute('aria-live','polite');
      actions.append(listen,search,find);
      box.append(head,input,actions,list);$('source-fields').append(box);
      linksUI[p]={input,origin,search,find,list,listen,userTouched:false,chosen:null,request:null};
      input.addEventListener('input',()=>{
        input.setCustomValidity('');
        linksUI[p].userTouched=true;linksUI[p].chosen=null;
        const url=core.cleanUrl(input.value,p);
        origin.textContent=input.value?(url?'Ready to save':'Recording URL needed'):'No source';
        listen.hidden=!url;if(url)listen.href=url;else listen.removeAttribute('href');
      });
    }
  }
  function renderCandidates(p,candidates,note='') {
    const ui=linksUI[p];ui.list.replaceChildren();
    if(note)ui.list.append(element('p','small',note));
    for(const c of candidates) {
      if(c.url===core.cleanUrl(ui.input.value,p))continue;
      const result=element('div','candidate'),info=element('span'),link=openLink(c.title || c.url,c.url);
      info.append(link);
      const credited=[c.artist,c.uploader].filter((name,i,names)=>name && names.indexOf(name)===i).join(' · ');
      if(credited)info.append(element('small','',credited));
      info.append(element('small','candidate-evidence',[c.provider,c.evidence].filter(Boolean).join(' · ')));
      const select=button('Use link','btn outline',()=>{
        ui.input.value=c.url;ui.input.dispatchEvent(new Event('input'));ui.chosen=c;
        ui.origin.textContent='Selected · save to confirm';ui.list.replaceChildren();
      });
      result.append(info,select);ui.list.append(result);
    }
  }
  function clearEditorRequests() {
    matchSerial++;
    for(const p of platforms) {
      const ui=linksUI[p];
      ui.request?.abort();ui.request=null;
      ui.find.textContent='Find online matches';
    }
  }
  function editTrack(source,row) {
    clearEditorRequests();trackInEditor={source,row};
    const pos=tracks().findIndex(r=>r._id===row._id)+1;
    $('track-caption').textContent='Track '+pos+' · '+source.name;
    $('artist').value=row.artist || ''; $('title').value=row.title || ''; $('title').setCustomValidity('');
    $('raw-evidence').textContent=row.raw ? 'OCR / '+row.raw : '';
    $('raw-evidence').hidden=!row.raw;
    $('track-msg').textContent='Open a candidate to listen. Choose Use link, then Save track to confirm it.';
    for(const p of platforms){
      const ui=linksUI[p],url=core.cleanUrl(row[p],p);
      ui.userTouched=false;ui.chosen=null;ui.input.value=url;ui.input.setCustomValidity('');
      ui.origin.textContent=url?[origins[row[p+'_origin']] || 'Linked',row[p+'_detail']].filter(Boolean).join(' · '):'No source';
      ui.listen.hidden=!url;if(url)ui.listen.href=url;else ui.listen.removeAttribute('href');
      renderCandidates(p,url?[]:currentCandidates(row,p));
    }
    refreshSearchLinks();openDialog($('track-dialog'));
  }
  function identityChanged() {
    clearEditorRequests();
    for(const p of platforms) {
      const ui=linksUI[p];ui.input.value='';ui.input.setCustomValidity('');ui.listen.hidden=true;ui.listen.removeAttribute('href');ui.userTouched=false;ui.chosen=null;ui.origin.textContent='No source';
      renderCandidates(p,localCandidates(editorFields(),p));
    }
    $('track-msg').textContent='Recording details changed. Saving checks the catalogue for this artist and title.';
    refreshSearchLinks();
  }
  async function lookup(p) {
    if(!trackInEditor || !canLookup() || batch)return;
    const fields=editorFields(),ui=linksUI[p],serial=matchSerial;
    if(ui.request)return;
    const control=new AbortController();ui.request=control;
    ui.find.disabled=true;ui.find.textContent='Searching…';
    const local=localCandidates(fields,p);
    try {
      const result=await remoteCandidates(fields,p,control.signal);
      if(serial!==matchSerial || control.signal.aborted) return;
      const candidates=mergeCandidates([...local,...result.candidates],p);
      const row=presentSource(trackInEditor.source.id)?.rows.find(r=>r._id===trackInEditor.row._id);
      if(row && pairKey(row)===pairKey(fields)) {setLookup(row,p,candidates,result.partial?0:Date.now());save();renderTracks();}
      const note=candidates.length?result.warning || 'Check the recording before saving.':'No recording found. Try the platform search or edit the OCR text.';
      renderCandidates(p,candidates,note);
    } catch(e) {
      if(serial===matchSerial && !control.signal.aborted) {
        const row=trackInEditor.row;
        renderCandidates(p,pairKey(row)===pairKey(fields)?currentCandidates(row,p):local,e.message || 'Lookup unavailable. Try again.');
      }
    } finally {
      if(ui.request===control){ui.request=null;ui.find.textContent='Find online matches';refreshSearchLinks();}
      if(autoPending)scheduleLookup();
    }
  }
  function updateTrack(event) {
    event.preventDefault();
    if(!trackInEditor)return;
    const source=presentSource(trackInEditor.source.id);
    const row=source?.rows.find(item=>item._id===trackInEditor.row._id);
    if(!row)return;
    const fields=editorFields();
    if(!fields.title){$('title').setCustomValidity('Enter a track title.');$('title').reportValidity();return;}
    const changed=pairKey(row)!==pairKey(fields), edited={...row,...fields,_edited:true};
    const learned={artist:fields.artist,title:fields.title,youtube:'',soundcloud:''};
    for(const p of platforms){
      const ui=linksUI[p],text=ui.input.value.trim();
      // An in-flight batch can fill this field while an unedited track dialog is open.
      const url=!ui.userTouched && !changed ? core.cleanUrl(row[p],p) : core.cleanUrl(text,p);
      if(text&&!url){ui.input.setCustomValidity('Paste a full '+brand[p]+' recording URL. For short SoundCloud share links, open the link first and copy the expanded track address.');ui.input.reportValidity();return;}
      edited[p]=url;
      const selected=ui.chosen;
      const confirmed=selected ? (selected.kind==='local'?'confirmed_catalogue':'confirmed_online') : 'manual';
      edited[p+'_origin']=url?(ui.userTouched || changed ? confirmed : row[p+'_origin'] || 'manual'):'';
      edited[p+'_detail']=selected ? [selected.provider,selected.evidence].filter(Boolean).join(' · ') : (!changed && !ui.userTouched ? row[p+'_detail'] || '' : '');
      edited['_omit_'+p]=ui.userTouched && !url || (!changed && !ui.userTouched && row['_omit_'+p]) || false;
      if(url && ['manual','confirmed_online','confirmed_catalogue'].includes(edited[p+'_origin']))learned[p]=url;
    }
    if(fields.artist && (learned.youtube || learned.soundcloud)) {
      const key=core.recordingKey(learned);
      let known=state.learned;
      if(key===core.recordingKey(row)) {
        const replaced=platforms.filter(p=>learned[p] && row[p] && learned[p]!==row[p]);
        if(replaced.length) {
          known=known.map(entry=>{
            if(core.recordingKey(entry)!==key)return entry;
            const kept={...entry};
            for(const p of replaced)if(kept[p]===row[p])kept[p]='';
            return kept;
          }).filter(entry=>entry.youtube || entry.soundcloud);
        }
      }
      state.learned=combineCatalog(known,[learned]); catalogIndex=null; personalIndex=null;
    }
    const index=source.rows.findIndex(r=>r._id===row._id);
    if(index<0)return;
    source.rows[index]=edited;
    if(changed){state.lookupPaused=false;scheduleLookup();}
    rematchAll();save();render();closeDialog($('track-dialog'));$('track-'+row._id)?.focus();msg('Track saved.');
  }
  function download(content, name) {
    const zip = content instanceof Uint8Array;
    const native = window.webkit?.messageHandlers?.trackExport;
    if (native) {
      if (zip) {
        // Keep each call below the engine's argument-count limit for long sets.
        const size = 16384;
        const parts = [];
        for (let start = 0; start < content.length; start += size) {
          parts.push(String.fromCharCode(...content.subarray(start, start + size)));
        }
        native.postMessage({name, base64: btoa(parts.join(''))});
      } else {
        native.postMessage({name, text: content});
      }
      return;
    }
    const type = zip ? 'application/zip' : name.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
    const url = URL.createObjectURL(new Blob([content], {type}));
    const link = element('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function exportAll() {
    const rows = exportedRows();
    if (!rows.length) return;
    const files = [{name: 'Tracklist.csv', text: core.toCSV(rows)}];
    for (const platform of platforms) {
      files.push({name: brand[platform] + '-Source-URLs.txt', text: core.toText(rows, platform)});
    }
    download(window.TrackZip(files), 'Tracklist-and-URLs.zip');
  }
  async function copyURLs(format) {
    const value=core.toText(exportedRows(),platforms.includes(format) ? format : undefined);
    if(!value)return;
    try{
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else if (window.ClipboardItem && navigator.clipboard?.write) {
        const plain = new Blob([value], {type:'text/plain'});
        await navigator.clipboard.write([new ClipboardItem({'text/plain':plain})]);
      } else {
        const native = window.webkit?.messageHandlers?.trackCopy;
        if (!native) throw Error();
        native.postMessage({text:value});
      }
      msg('Copied export.');
    }catch(_){
      $('external-hint').hidden=true;$('copy-heading').textContent='Copy export';$('copy-text').value=value;openDialog($('copy-dialog'));$('copy-text').focus();$('copy-text').select();
    }
  }
  async function importCatalog(file) {
    if(!file)return;
    try{
      const parsed=core.readCatalog(await file.text());
      if(!parsed.rows.length)throw new Error('No artist, title and recording URL combinations were found.');
      state.imported=combineCatalog(state.imported,parsed.rows);catalogIndex=null;personalIndex=null;rematchAll();save();render();
      msg(plural(parsed.rows.length,'catalogue row')+' read'+(parsed.skipped?' · '+parsed.skipped+' skipped':'')+'.');
    }catch(e){msg(e.message || 'Could not import this catalogue.');}
  }
  function sampleFile() {
    const parts=window.TrackSampleURL.split(',');
    const bytes=Uint8Array.from(atob(parts[1]),ch=>ch.charCodeAt(0));
    acceptFiles([new File([bytes],'Sample tracklist.png',{type:'image/png'})]);
  }
  function setup() {
    if(!core){$('storage-info').textContent='The scanner engine is missing. Open the complete scanner file.';return;}
    restore();
    for (const source of state.sources) {
      if (source.kind !== 'image' || source.layout !== 'auto' || !source.text || !source.rows.length) continue;
      const untouched = source.rows.every(row => !row._edited && !platforms.some(p => row[p] || row['_omit_'+p]));
      if (untouched && getCatalogIndex()?.playlistText(source.text) && source.rows.some(row => !row.artist)) parsedSource(source);
    }
    rematchAll();save();$('skip-overlaps').checked=!!state.skipOverlaps;buildLinkFields();render();
    schedulerReady=true;getStatus();
    if(state.lookupPaused && tracks().length)batchMessage('Lookup stopped. Tap Retry links to resume.');
    else scheduleLookup();
    window.addEventListener('online',()=>{scheduleLookup();renderTracks();if(trackInEditor)refreshSearchLinks();});
    window.addEventListener('offline',()=>{batch?.control.abort();scheduleLookup();renderTracks();if(trackInEditor)refreshSearchLinks();});
    $('resolve-missing').addEventListener('click',()=>resolveMissing(false));
    $('cancel-resolve').addEventListener('click',()=>{
      state.lookupPaused=true;autoPending=false;clearTimeout(autoTimer);batch?.control.abort();save();
      batchMessage('Lookup stopped. Tap Retry links to resume.');renderTracks();
    });
    $('review-links').addEventListener('click',()=>{
      $('row-filter').value='review';renderTracks();
      for(const source of state.sources) {
        const row=source.rows.find(hasReview);if(row){editTrack(source,row);return;}
      }
    });
    $('try-sample').hidden=!window.TrackSampleURL;$('try-sample').addEventListener('click',sampleFile);
    $('choose-images').addEventListener('click',()=>$('image-input').click());
    $('image-input').addEventListener('change',event=>{acceptFiles(event.target.files);event.target.value='';});
    const drop=$('drop-zone');
    for(const type of ['dragenter','dragover'])drop.addEventListener(type,e=>{e.preventDefault();drop.classList.add('hover');});
    drop.addEventListener('dragleave',()=>drop.classList.remove('hover'));
    drop.addEventListener('drop',e=>{e.preventDefault();drop.classList.remove('hover');acceptTransfer(e.dataTransfer);});
    document.addEventListener('paste', event => {
      if (event.target.closest?.('input, textarea, select, [contenteditable], dialog')) return;
      if (!event.clipboardData || !Array.from(event.clipboardData.types).some(t => ['Files','text/plain','text/uri-list'].includes(t))) return;
      event.preventDefault();
      acceptTransfer(event.clipboardData);
    });
    $('paste-text').addEventListener('click',()=>editSource(null));
    $('source-form').addEventListener('submit',updateSource);
    $('source-layout').addEventListener('change',estimate);
    $('source-text').addEventListener('input',()=>{$('source-text').setCustomValidity('');estimate();});
    $('remove-source').addEventListener('click',()=>{
      if(!sourceInEditor||!confirm('Remove this source and its tracks from the scan?'))return;
      purgePreview(sourceInEditor);state.sources=state.sources.filter(s=>s.id!==sourceInEditor.id);save();render();closeDialog($('source-dialog'));$('choose-images').focus();
    });
    $('row-filter').addEventListener('change',renderTracks);
    $('track-form').addEventListener('submit',updateTrack);
    $('artist').addEventListener('input',identityChanged);
    $('title').addEventListener('input',()=>{$('title').setCustomValidity('');identityChanged();});
    $('track-dialog').addEventListener('close',()=>{trackInEditor=null;clearEditorRequests();});
    $('source-dialog').addEventListener('close',()=>{sourceInEditor=null;});
    $('remove-track').addEventListener('click',()=>{
      if(!trackInEditor || !confirm('Remove this track from the scan?'))return;
      const {source,row}=trackInEditor;source.rows=source.rows.filter(r=>r._id!==row._id);
      save();render();closeDialog($('track-dialog'));$('source-'+source.id)?.focus();
    });
    document.querySelectorAll('[data-close]').forEach(el=>el.addEventListener('click',()=>closeDialog(el.closest('dialog'))));
    $('export-format').addEventListener('change',renderExport);
    $('save-links-csv').addEventListener('click',()=>download(core.linksCSV(exportedRows()),'Track-URLs.csv'));
    $('generate-command').addEventListener('change', async event => {
      const destination = event.target.value;
      event.target.value = '';
      const links = core.toText(exportedRows()).split('\n').filter(Boolean);
      if (!links.length) return;
      const command = CansCommands.buildURLs(links, 'WAV', false, destination);
      $('external-hint').hidden = destination !== 'external';
      $('copy-heading').textContent = 'Paste into a-Shell · ' + plural(links.length, 'link');
      $('copy-text').value = command;
      openDialog($('copy-dialog'));
      $('copy-text').select();
      try { await navigator.clipboard.writeText(command); msg('Command copied. Paste into a-Shell.'); }
      catch { msg('Select and copy the command.'); }
    });
    let installPrompt;
    const install = $('install-app');
    install.hidden = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
    window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; });
    window.addEventListener('appinstalled', () => { install.hidden = true; });
    install.addEventListener('click', async () => {
      if (!installPrompt) { openDialog($('install-dialog')); return; }
      const prompt = installPrompt;
      installPrompt = null;
      await prompt.prompt();
    });
    $('copy-links-txt').addEventListener('click',()=>copyURLs());
    document.addEventListener('copy', event => {
      const selection=window.getSelection();
      const list=$('clean-links');
      if (!event.clipboardData || !selection || selection.isCollapsed ||
          !list.contains(selection.anchorNode) || !list.contains(selection.focusNode)) return;
      const range=selection.getRangeAt(0);
      const urls=Array.from(list.querySelectorAll('a[href]'))
        .filter(anchor=>range.intersectsNode(anchor)).map(anchor=>anchor.href);
      if (!urls.length) return;
      const value=urls.join('\n');
      event.clipboardData.setData('text/plain',value);
      event.preventDefault();
    });
    $('export-all').addEventListener('click',exportAll);
    $('skip-overlaps').addEventListener('change',()=>{state.skipOverlaps=$('skip-overlaps').checked;save();renderExport();});
    $('download').addEventListener('click',()=>{
      const f=$('export-format').value,txt=exportText(f);
      if(txt)download(txt,f==='csv'?'Tracklist.csv':brand[f]+'-Source-URLs.txt');
    });
    $('copy').addEventListener('click',()=>copyURLs($('export-format').value));
    $('new-scan').addEventListener('click',()=>{
      if(!confirm('Start a new scan and clear these images and tracks? Your saved catalogue stays available.'))return;
      scanEpoch++;batch?.control.abort();batch=null;autoPending=false;clearTimeout(autoTimer);state.lookupPaused=false;batchMessage('');state.sources.forEach(purgePreview);state.sources=[];$('row-filter').value='all';save();render();$('choose-images').focus();
    });
    $('import-catalog').addEventListener('click',()=>$('catalog-input').click());
    $('catalog-input').addEventListener('change',event=>{importCatalog(event.target.files[0]);event.target.value='';});
    $('backup-catalog').addEventListener('click',()=>{
      const rows=combineCatalog(state.learned,state.imported);
      if(rows.length)download(core.toCSV(rows),'My-Source-Catalogue.csv');
    });
  }
  setup();
})();
