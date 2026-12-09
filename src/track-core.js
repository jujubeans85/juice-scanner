/* TrackScan offline parsing, local catalogue lookup and exports. No network calls. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TrackCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const platforms = ['youtube', 'soundcloud'];
  const ytHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
  const scHosts = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
  const scReservedFirst = new Set(('about account admin apps blog charts company contact creators discover download explore featured feed for-artists for-artists-2 for-creators for-listeners for-record-labels go groups help home imprint jobs licensing likes login logout messages mobile notifications oembed pages people popular premium pro pro-unlimited settings signup stations stream tags terms tracks upload users you search sets connect developers backstage artist pages podcasts your-stream playlists dj').split(' '));
  const scReservedSecond = new Set(('albums reposts sets tracks likes spotlight comments followers following popular-tracks stations groups playlists toptracks popular archive').split(' '));
  const ytId = /^[\w-]{11}$/;
  const reservedOrigins = new Set(['catalog', 'image', 'manual', 'online_exact', 'confirmed_online', 'confirmed_catalogue']);
  const newRow = (source, raw) => ({artist:'', title:'', raw, source, youtube:'', soundcloud:'', youtube_origin:'', soundcloud_origin:''});
  const tidy = (s) => String(s == null ? '' : s).replace(/\s+/gu, ' ').trim();
  const norm = (s) => tidy(s).normalize('NFKC').toLowerCase()
    .replace(/[’‘]/gu, "'").replace(/[“”]/gu, '"').replace(/[–—−]/gu, '-');

  function cleanUrl(input, platform) {
    const value = String(input || '').trim();
    if (!value || /[\s\\\x00-\x1f\x7f]/u.test(value)) return '';
    if (platform && !platforms.includes(platform)) return '';
    let u;
    try {
      u = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : 'https://' + value);
    } catch (_) { return ''; }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port) return '';
    const host = u.hostname.toLowerCase();
    const pieces = u.pathname.split('/').filter(Boolean);
    if (platform !== 'soundcloud' && (ytHosts.has(host) || host === 'youtu.be' || host === 'www.youtu.be')) {
      let id = '';
      if (host.endsWith('youtu.be') && pieces.length === 1) id = pieces[0];
      else if (pieces.length === 1 && pieces[0] === 'watch') id = u.searchParams.get('v') || '';
      else if (pieces.length === 2 && ['shorts','embed','live'].includes(pieces[0])) id = pieces[1];
      return ytId.test(id) ? 'https://www.youtube.com/watch?v=' + id : '';
    }
    if (platform === 'youtube') return '';
    if (host === 'w.soundcloud.com' && /^\/player\/?$/.test(u.pathname)) {
      let media;
      try { media = new URL(u.searchParams.get('url')); } catch (_) { return ''; }
      if (media.hostname !== 'api.soundcloud.com' || !['http:', 'https:'].includes(media.protocol) ||
          media.username || media.password || media.port || !/^\/tracks\/\d+\/?$/.test(media.pathname)) return '';
      const item = new URL('https://api.soundcloud.com' + media.pathname.replace(/\/$/, ''));
      if (/^s-[\w-]+$/.test(media.searchParams.get('secret_token') || '')) {
        item.searchParams.set('secret_token', media.searchParams.get('secret_token'));
      }
      return 'https://w.soundcloud.com/player/?url=' + encodeURIComponent(item.href);
    }
    if (!scHosts.has(host) || ![2,3].includes(pieces.length) ||
        scReservedFirst.has(pieces[0].toLowerCase()) || scReservedSecond.has(pieces[1].toLowerCase())) return '';
    if (!pieces.slice(0, 2).every(x => /^[A-Za-z\d_-]+$/.test(x)) ||
        (pieces.length === 3 && !/^s-[\w-]+$/.test(pieces[2]))) return '';
    const result = new URL('https://soundcloud.com/' + pieces.join('/'));
    if (/^s-[\w-]+$/.test(u.searchParams.get('secret_token') || '')) {
      result.searchParams.set('secret_token', u.searchParams.get('secret_token'));
    }
    return result.href;
  }

  function searchUrl(row, platform) {
    const q = tidy([row.artist, row.title].filter(Boolean).join(' '));
    if (!q || !platforms.includes(platform)) return '';
    return (platform === 'youtube' ? 'https://www.youtube.com/results?search_query=' :
      'https://soundcloud.com/search/sounds?q=') + encodeURIComponent(q);
  }

  // Repair spacing at visible URL punctuation. Recording IDs and slugs stay literal.
  function compactLinkSyntax(line) {
    return line
      .replace(/\bhttps?[^\S\r\n]*:[^\S\r\n]*\/[^\S\r\n]*\/[^\S\r\n]*/giu, match => match.replace(/\s/gu, ''))
      .replace(/\b(?:(?:www|m|music|w)[^\S\r\n]*\.[^\S\r\n]*)?(?:youtube[^\S\r\n]*\.[^\S\r\n]*com|youtu[^\S\r\n]*\.[^\S\r\n]*be|soundcloud[^\S\r\n]*\.[^\S\r\n]*com)\b(?:[^\S\r\n]*\/[^\S\r\n]*)?/giu, match => match.replace(/\s/gu, ''))
      .replace(/(\byoutube\.com\/)(watch\s*\?\s*v\s*=\s*|(?:shorts|live|embed)\s*\/\s*)/giu, (_, host, path) => host + path.replace(/\s/gu, ''))
      .replace(/(\bsoundcloud\.com\/[\w-]+)\s*\/\s*/giu, '$1/');
  }

  function wrapsLink(head, tail) {
    // Join only where the line break is at URL syntax and the next line is
    // wholly a plausible continuation. Never join partial IDs or slug fragments.
    const next = compactLinkSyntax(tail);
    if (/\bhttps?:\/\/$/iu.test(head)) {
      return /^(?:(?:www|m|music|w)\.)?(?:youtube\.com|youtu\.be|soundcloud\.com)\//iu.test(next) && !!cleanUrl(next);
    }
    const m = /(?:^|[\s(])((?:https?:\/\/)?(?:(?:www|m|music|w)\.)?(?:youtube\.com|youtu\.be|soundcloud\.com)[^\s]*)$/iu.exec(head);
    if (!m || /\s/u.test(next)) return false;
    const prefix = m[1];
    if (/^(?:\/|\?|&)/u.test(next) && !cleanUrl(prefix)) return !!cleanUrl(prefix + next);
    if (/(?:youtu\.be\/|youtube\.com\/(?:shorts\/|live\/|embed\/|watch\?v=))$/iu.test(prefix)) {
      return /^[\w-]{11}(?:[?#][^\s]*)?$/u.test(next) && !!cleanUrl(prefix + next,'youtube');
    }
    if (/youtube\.com\/$/iu.test(prefix) && /^(?:watch\?v=|(?:shorts|live|embed)\/)/iu.test(next)) return !!cleanUrl(prefix + next, 'youtube');
    if (/youtube\.com\/watch\?$/iu.test(prefix) && /^v=/u.test(next)) return !!cleanUrl(prefix + next, 'youtube');
    if (/soundcloud\.com\/$/iu.test(prefix) && /^[\w-]+\/[\w-]+(?:[?#][^\s]*)?$/u.test(next)) {
      return !!cleanUrl(prefix + next, 'soundcloud');
    }
    if (/soundcloud\.com\/[\w-]+\/$/iu.test(prefix) && /^[a-z0-9]+(?:[-_][a-z0-9]+)+(?:[?#][^\s]*)?$/u.test(next)) {
      return !!cleanUrl(prefix + next, 'soundcloud');
    }
    return false;
  }

  function extractLinks(line) {
    const links = {}, extra = [];
    const seen = new Set();
    // Explicit separators can connect several URLs in an OCR text column.
    const spaced = line.replace(/([,;|])(?=(?:https?:\/\/|(?:www\.)?(?:youtube\.com|youtu\.be|soundcloud\.com)\/))/giu, ' ');
    const pattern = /(?:\bhttps?:\/\/[^\s<>"“”]+|(?:^|(?<=[\s(]))(?:(?:www|m|music|w)\.)?(?:youtube\.com|youtu\.be|soundcloud\.com)\/[^\s<>"“”]+)/giu;
    const content = spaced.replace(pattern, found => {
      const candidate = found.replace(/[.,;!?)\]}]+$/u, '');
      for (const p of platforms) {
        const link = cleanUrl(candidate, p);
        if (!link || seen.has(link)) continue;
        seen.add(link);
        if (!links[p]) links[p] = link;
        else extra.push({[p]:link});
      }
      return ' ';
    }).trim().replace(/[|•]+\s*$/u, '').trim();
    const linked = Object.keys(links).length > 0;
    const labelOnly = linked && /^(?:links?|url|sources?|youtube|soundcloud|yt|sc|[\s|:•,;/()\[\]\-–—])+$/iu.test(content);
    const title = linked ? content.replace(/\s*[|•]\s*(?:links?|urls?|sources?|youtube|soundcloud|yt|sc|[\s|:•,;/])+$/iu, '').trim() : content;
    return {content:labelOnly ? '' : title, links, extra};
  }

  function setImageLinks(row, links) {
    for (const p of platforms) {
      if (links[p] && !row[p]) { row[p] = links[p]; row[p + '_origin'] = 'image'; }
    }
  }

  function headerLayout(line) {
    const label = norm(line).replace(/[|•#]/gu, ' ').replace(/\s+/gu, ' ').trim();
    const found = /^(?:(?:no\.?|number|track no\.?) )?(artist|artist name|track title|track name|track|title|song|name)[\s,/]+(artist|artist name|track title|track name|track|title|song|name)(?:\s+(?:album|time|duration|length|bpm|key|added|date|genre).*)?$/.exec(label);
    return found && (found[1].startsWith('artist') !== found[2].startsWith('artist')) ?
      (found[1].startsWith('artist') ? 'artist-title' : 'title-artist') : '';
  }

  function isNoise(line) {
    return /^(?:#|[▶▷►▸⏵⋮…•·]+|\d{1,3}[.)]?|\[\d{1,3}\]|(?:\d{1,2}:)?\d{1,2}:\d{2}|track\s?list|set\s?list|playing now|now playing|shuffle play|play all|track\s*#|sort by|add to playlist|\d+ (?:tracks?|songs?)(?:\s*[·•,].*)?)$/iu.test(line) || !!headerLayout(line);
  }

  function metadataLine(line) {
    return line.replace(/^\s*(?:[•●►▶▷▸]|[-*](?=\s))\s*/u, '')
      .replace(/^\s*(?:\[\d{1,3}\]|\(?(?:\d{1,3}|[oO]\d{1,2})[.)](?=\s)|#\d{1,3}\b)\s*/u, '')
      .replace(/^\s*(?:\[|\()?\d{1,2}:\d{2}(?::\d{2})?(?:\]|\))?\s+(?:[|–—]\s*)?/u, '')
      .replace(/\s+(?:[|·•]\s*)?\d{1,2}:\d{2}(?::\d{2})?\s*$/u, '').trim();
  }

  function splitFields(line, reverse) {
    // Tabs take precedence over artist/title punctuation inside the original fields.
    let fields = line.split(/\t+/u).map(tidy).filter(Boolean);
    if (fields.length < 2) {
      const sep = /\s+(?:[-–—−|]|::)\s+|\s*[–—]\s*|\s*\|\s*| {2,}/u.exec(line);
      if (!sep) return null;
      fields = [line.slice(0,sep.index), line.slice(sep.index + sep[0].length)].map(tidy);
    }
    if (fields.length < 2 || !fields[0] || !fields[1]) return null;
    return reverse ? {title:fields[0], artist:fields[1]} : {artist:fields[0], title:fields[1]};
  }

  function parseTracks(text, options) {
    const {layout = 'auto', source = '', identifyPair} = options || {};
    const physical = String(text || '').replace(/^\uFEFF/u, '').replace(/(?:%0d%0a|%0a|%0d)(?=https?:\/\/)/giu, '\n').split(/\r\n?|\n/u);
    const lines = [], originals = [];
    for (let n = 0; n < physical.length; n++) {
      let raw = physical[n], line = compactLinkSyntax(raw.trim());
      if (n + 1 < physical.length && wrapsLink(line, physical[n + 1].trim())) {
        raw += '\n' + physical[++n];
        line += compactLinkSyntax(physical[n].trim());
      }
      originals.push(raw.trim()); lines.push(line);
    }
    const rows = [];
    const singleLines = layout === 'auto' && identifyPair ? new Map() : null;
    let pending = null, linkOwner = null;
    let pendingExtras = [];
    let columnLayout = 'artist-title';
    const stacked = layout === 'stacked-artist-title' || layout === 'stacked-title-artist';
    function flushPending() {
      if (pending) { rows.push(pending, ...pendingExtras); pending = null; pendingExtras = []; }
    }
    // Detect bare numbered rows only when the text shows a sequence. Preserve "50 Cent".
    const rankCounts = new Map();
    lines.forEach((line,i) => {
      const m = /^\s*(\d{1,3})[ \t]+\S/u.exec(line);
      if (m && !isNoise(line.trim())) rankCounts.set(i,Number(m[1]));
    });
    const numberedLines = new Set();
    let prev = null;
    for (const [i,n] of rankCounts) {
      if (prev && i - prev.i <= 4 && n === prev.n + 1) { numberedLines.add(prev.i); numberedLines.add(i); }
      prev = {i,n};
    }

    lines.forEach((raw,i) => {
      const original = originals[i];
      if (!raw) { linkOwner = null; return; }
      const head = headerLayout(raw);
      if (head) { flushPending(); linkOwner = null; columnLayout = head; return; }
      if (isNoise(raw)) return;
      const {content, links, extra} = extractLinks(raw);
      const addUnassigned = single => {
        const other = newRow(source, original);
        setImageLinks(other, single);
        (pending ? pendingExtras : rows).push(other);
      };
      let line = metadataLine(numberedLines.has(i) ? content.replace(/^\d{1,3}[ \t]+/u, '') : content);
      if (!line || isNoise(line)) {
        if (Object.keys(links).length) {
          for (const p of platforms) {
            if (!links[p]) continue;
            if (linkOwner && (!linkOwner[p] || linkOwner[p] === links[p])) {
              if (!linkOwner.raw.endsWith('\n' + original) && linkOwner.raw !== original) linkOwner.raw += '\n' + original;
              setImageLinks(linkOwner, {[p]:links[p]});
            } else addUnassigned({[p]:links[p]});
          }
          extra.forEach(addUnassigned);
        }
        return;
      }
      const reverse = (layout === 'auto' ? columnLayout : layout) === 'title-artist';
      if (stacked && pending) {
        if (layout === 'stacked-title-artist') pending.artist = tidy(line);
        else { pending.artist = pending.title; pending.title = tidy(line); }
        pending.raw += '\n' + original;
        setImageLinks(pending, links);
        linkOwner = pending;
        extra.forEach(addUnassigned);
        flushPending();
        return;
      }
      const row = newRow(source, original);
      const fields = !stacked && layout !== 'one-title' && splitFields(line, reverse);
      if (fields) Object.assign(row, fields);
      else {
        row.title = tidy(line);
        if (singleLines) singleLines.set(row,i);
      }
      setImageLinks(row, links);
      linkOwner = row;
      if (stacked) pending = row;
      else rows.push(row);
      extra.forEach(addUnassigned);
    });
    flushPending();
    if (!singleLines || singleLines.size < 2) return rows;
    // Decide every possible boundary before merging. If a line fits either neighbour, keep all three rows.
    const pairs = rows.map((row,i) => {
      const next = rows[i+1];
      if (!singleLines.has(row) || singleLines.get(next) !== singleLines.get(row)+1) return null;
      return identifyPair(row,next);
    });
    const joined = [];
    for (let i=0; i<rows.length; i++) {
      const pair=pairs[i], first=rows[i];
      if (!pair || pair.ambiguous || pairs[i-1] || pairs[i+1]) { joined.push(first); continue; }
      const second=rows[++i], row={...first,...pair,raw:first.raw+'\n'+second.raw};
      setImageLinks(row,second);
      joined.push(row);
    }
    return joined;
  }

  function csvRecords(text) {
    const src = String(text || '').replace(/^\uFEFF/u,'');
    const records = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (quoted) {
        if (c === '"' && src[i+1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"' && field === '') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\r' || c === '\n') {
        if (c === '\r' && src[i+1] === '\n') i++;
        row.push(field); if (row.some(s => s.trim())) records.push(row);
        row = []; field = '';
      } else field += c;
    }
    if (quoted) throw new Error('CSV has an unclosed quoted field.');
    row.push(field); if (row.some(s => s.trim())) records.push(row);
    return records;
  }

  const dangerousCell = /^[\s\uFEFF]*[=+\-@]|^[\t\r]/u;
  function spreadsheetValue(s) {
    const text = String(s == null ? '' : s);
    return dangerousCell.test(text) ? "'" + text : text;
  }
  function csvCell(s) { return '"' + spreadsheetValue(s).replace(/"/g, '""') + '"'; }
  function undoFormulaGuard(s) {
    return typeof s === 'string' && s.startsWith("'") && dangerousCell.test(s.slice(1)) ? s.slice(1) : s;
  }

  function archivedIndex(text) {
    const first = text.indexOf('\nTRACK RECORDINGS\n');
    const body = text.slice(first + '\nTRACK RECORDINGS\n'.length)
      .split(/\n(?:ADDITIONAL RECORDING REFERENCES|OTHER RESEARCH SEEDS AND MIX BOOKMARKS|CRATE DIRECTORY)\n/u)[0];
    const rows = [];
    let skipped = 0;
    for (const block of body.trim().split(/\n\s*\n/u)) {
      const [first,...other] = block.split('\n');
      const split = first.indexOf(' — ');
      const urlLine = other.find(s => s.startsWith('URL: '));
      if (!urlLine || split < 1) { skipped++; continue; }
      const row = newRow('', '');
      row.artist = tidy(first.slice(0, split));
      row.title = tidy(first.slice(split + 3));
      for (const p of platforms) row[p] = cleanUrl(urlLine.slice(5), p);
      const verification = other.find(s => s.startsWith('Source verification: ')) || '';
      const versions = (other.find(s => s.startsWith('Version: ')) || '').slice(9).split(/\s*\|\s*/u);
      const exactItem = /^exact (?:soundcloud|youtube) (?:item|recording) [·;] version as titled$/iu;
      const ordinaryVersion = /^(?:original|original (?:album|studio|single) version|official (?:music video|audio|video)|original\s*(?:[·/]|\()\s*official (?:music )?(?:audio|video|visualiser)\)?)$/iu;
      const explicit = versions.filter(v => v && !exactItem.test(v) && !ordinaryVersion.test(v));
      const unknown = /(?:not (?:separately )?identified|unresolved|unknown|unverified)/iu;
      if (!row.artist || !row.title || unknown.test(row.artist) || unknown.test(row.title) || !versions[0] ||
          verification !== 'Source verification: metadata-verified' || versions.some(v => unknown.test(v)) ||
          !platforms.some(p => row[p])) { skipped++; continue; }
      const missing = explicit.filter(v => !norm(row.title).includes(norm(v.replace(/^\(|\)$/gu,''))));
      if (missing.length === 1 && /^.{1,80}\b(?:remix|edit|dub|rework|refix|mix|revision|version|remaster(?:ed)?(?: \d{4})?)\)?$/iu.test(missing[0])) {
        row.title += ' (' + missing[0].replace(/^\(|\)$/gu,'') + ')';
      } else if (missing.length) { skipped++; continue; }
      rows.push(row);
    }
    return {rows, skipped};
  }

  function readCatalog(text) {
    const src = String(text || '').replace(/\r\n?/g, '\n');
    if (src.includes('\nTRACK RECORDINGS\n') && /^\uFEFF?CRATE JUICE\s*\/\s*RECORDING INDEX/u.test(src)) return archivedIndex(src);
    const [first, ...records] = csvRecords(text);
    if (!first) return {rows:[], skipped:0};
    const aliases = {
      artist:['artist','artist_name','artist(s)','artists'], title:['title','track_title','track_name','track','song'],
      youtube:['youtube','youtube_url','youtube_source_url','youtube_source'], soundcloud:['soundcloud','soundcloud_url','soundcloud_source_url','soundcloud_source'],
      url:['url','source_url','direct_url']
    };
    const header = first.map(s => norm(s).replace(/\s+/g,'_'));
    const idx = {};
    for (const name of Object.keys(aliases)) idx[name] = header.findIndex(h => aliases[name].includes(h));
    if (idx.artist < 0 || idx.title < 0 || (idx.url < 0 && platforms.every(p => idx[p] < 0))) {
      throw new Error('Catalogue CSV needs artist, title and a youtube_url, soundcloud_url or url column. A CRATE JUICE recording index TXT is also supported.');
    }
    const rows = [];
    let skipped = 0;
    for (const rec of records) {
      const row = newRow('', '');
      row.artist = tidy(undoFormulaGuard(rec[idx.artist]));
      row.title = tidy(undoFormulaGuard(rec[idx.title]));
      for (const p of platforms) row[p] = cleanUrl(rec[idx[p]], p) || cleanUrl(rec[idx.url],p);
      if (row.artist && row.title && platforms.some(p => row[p])) rows.push(row);
      else skipped++;
    }
    return {rows, skipped};
  }

  function rowKey(row) {
    if (!tidy(row.artist) || !tidy(row.title)) return '';
    return JSON.stringify([norm(row.artist), norm(row.title)]);
  }

  function applyCatalog(rows, catalogRows) {
    const index = new Map();
    for (const entry of catalogRows || []) {
      const key = rowKey(entry);
      if (!key) continue;
      if (!index.has(key)) index.set(key, {youtube:new Set(), soundcloud:new Set()});
      const urls = index.get(key);
      for (const p of platforms) {
        const url = cleanUrl(entry[p],p);
        if (url) urls[p].add(url);
      }
    }
    return rows.map(row => {
      const result = {...row};
      const urls = index.get(rowKey(row));
      if (!urls) return result;
      for (const p of platforms) {
        if (!result[p] && urls[p].size === 1) {
          result[p] = urls[p].values().next().value;
          result[p + '_origin'] = 'catalog';
        }
      }
      return result;
    });
  }

  // Explicit action: only merge exact artist + versioned title where direct links agree.
  function mergeRows(rows) {
    const result = [];
    const groups = new Map();
    for (const row of rows) {
      const key = rowKey(row);
      if (!key) { result.push({...row}); continue; }
      const group = groups.get(key) || [];
      const compatible = group.filter(entry => platforms.every(p => !row[p] || !entry[p] || row[p] === entry[p]));
      if (compatible.length === 1) {
        const entry = compatible[0];
        for (const p of platforms) if (!entry[p] && row[p]) {
          entry[p] = row[p]; entry[p + '_origin'] = row[p + '_origin'] || 'manual';
        }
      } else {
        const copy = {...row};
        result.push(copy); group.push(copy); groups.set(key, group);
      }
    }
    return result;
  }

  function toCSV(rows) {
    const header = ['position','artist','title','source','raw','youtube_url','youtube_origin','soundcloud_url','soundcloud_origin','youtube_search_url','soundcloud_search_url'];
    const lines = [header.join(',')];
    rows.forEach((row,i) => {
      const cells = [i+1,row.artist,row.title,row.source,row.raw];
      for (const p of platforms) {
        const url = cleanUrl(row[p],p);
        cells.push(url,url ? (reservedOrigins.has(row[p + '_origin']) ? row[p + '_origin'] : 'manual') : '');
      }
      cells.push(searchUrl(row,'youtube'),searchUrl(row,'soundcloud'));
      lines.push(cells.map(csvCell).join(','));
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function sourceLinks(rows, selected = platforms) {
    const seen = new Set();
    const links = [];
    for (const row of rows) {
      for (const platform of selected) {
        const url = cleanUrl(row[platform], platform);
        if (url && !seen.has(url)) {
          seen.add(url);
          links.push({url, platform, row});
        }
      }
    }
    return links;
  }

  function toText(rows, platform) {
    if (platform !== undefined && !platforms.includes(platform)) throw new Error('Choose YouTube or SoundCloud for a URL list.');
    return sourceLinks(rows, platform === undefined ? platforms : [platform]).map(link => link.url).join('\n');
  }

  function linksCSV(rows) {
    // cleanUrl emits ASCII recording URLs without commas, quotes or line breaks.
    return ['url', ...sourceLinks(rows).map(link => link.url)].join('\r\n') + '\r\n';
  }

  return {parseTracks, cleanUrl, searchUrl, readCatalog, applyCatalog, mergeRows, recordingKey:rowKey, toCSV, sourceLinks, linksCSV, toText};
});
