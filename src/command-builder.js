/* Cans batch command builder. Media downloads run in a-Shell, not the browser. */
(function (root) {
  'use strict';
  const MAX_URLS = 200;
  function cleanUrl(value) {
    const raw = String(value || '').trim();
    if (!raw || /[\x00-\x20\x7f]/.test(raw)) throw new Error('Use a complete web link, without spaces.');
    let url;
    try { url = new URL(raw); } catch { throw new Error('Use a complete https:// or http:// link.'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new Error('Use a public HTTP or HTTPS link without a login.');
    // Keep functional query parameters (video IDs, playlists, signatures and timestamps).
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(key) || ['si', 'fbclid', 'igsh', 'igshid'].includes(key)) url.searchParams.delete(key);
    }
    return url.href;
  }
  function quote(value) { return "'" + String(value).replace(/'/g, "'\"'\"'") + "'"; }
  function normalizeBatch(text) {
    // Recover encoded line breaks only at a boundary before a new web address.
    const lines = String(text)
      .replace(/(?:%(?:25)?0d)?%(?:25)?0a(?=[ \t]*https?:\/\/)|%(?:25)?0d(?=[ \t]*https?:\/\/)/gi, '\n')
      .replace(/[\u2028\u2029]/g, '\n');
    // Some rich-text targets copy the visual wrap after watch? or v=.
    return lines.replace(/(https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?)[ \t]*(?:\r?\n[ \t]*)+(?=v=)/gi, '$1')
      .replace(/(youtube\.com\/watch\?v=)[ \t]*(?:\r?\n[ \t]*)+(?=[\w-]{11}(?:\s|&|$))/gi, '$1');
  }
  function inspect(text) {
    const result = { urls: [], errors: [], count: 0, duplicates: 0 };
    const seen = new Set();
    normalizeBatch(text).split(/\r\n?|\n/).forEach((line, index) => {
      if (!line.trim()) return;
      result.count++;
      try {
        const cleaned = cleanUrl(line);
        if (seen.has(cleaned)) result.duplicates++;
        else { seen.add(cleaned); result.urls.push(cleaned); }
      } catch (error) { result.errors.push(`Line ${index + 1}: ${error.message}`); }
    });
    if (result.count > MAX_URLS) result.errors.unshift(`Use up to ${MAX_URLS} links per batch (${result.count} pasted). Split this list into smaller batches.`);
    return result;
  }
  function urls(text) {
    const result = inspect(text);
    if (!result.count) throw new Error('Paste at least one link.');
    if (result.errors.length) throw new Error(result.errors.join('\n'));
    return result.urls;
  }
  function build(text, format = 'MP3', playlist = false) {
    return buildURLs(urls(text), format, playlist);
  }
  function buildURLs(links, format = 'MP3', playlist = false, destination = 'current') {
    const options = {
      MP3: '-x --audio-format mp3 --audio-quality 0',
      WAV: '-x --audio-format wav',
      VIDEO: '-f "bv*+ba/b" --merge-output-format mp4',
      VIDAUD: '-f "bv*+ba/b" --write-thumbnail --embed-metadata --merge-output-format mp4'
    };
    if (!Object.hasOwn(options, format)) throw new Error('Choose a supported format.');
    const folder = format === 'VIDAUD' ? 'VIDEO' : format;
    const outputPath = destination === 'external' ? '.' : `~/Documents/CRATE/${folder}`;
    return `python3 -m yt_dlp --no-abort-on-error --continue --retries 3 --fragment-retries 3 --no-overwrites ${playlist ? '--yes-playlist' : '--no-playlist'} ${options[format]} -P "${outputPath}" -o "%(title)s [%(id)s].%(ext)s" -- ${links.map(quote).join(' ')}`;
  }
  function script(text, format = 'MP3', playlist = false) {
    const command = build(text, format, playlist);
    return `#!/bin/sh\n# Cans: ${urls(text).length} URLs, ${format}. Run in a-Shell with yt-dlp and ffmpeg installed.\n# Downloads continue past unavailable items; review any errors in a-Shell.\n# Existing files are not overwritten.\n${command}\n`;
  }
  function csv(text) {
    if (text.length > 2000000) throw new Error('Use a CSV smaller than 2 MB.');
    const fields = []; let field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') {
        if (quoted && text[i + 1] === '"') { field += '"'; i++; }
        else quoted = !quoted;
      } else if (!quoted && /[,\t\r\n]/.test(c)) { fields.push(field); field = ''; }
      else field += c;
    }
    if (quoted) throw new Error('CSV contains an unfinished quoted field.');
    fields.push(field);
    const found = fields.map(s => s.trim()).filter(s => /^https?:\/\//i.test(s));
    if (!found.length) throw new Error('No web links found in the CSV.');
    return urls(found.join('\n'));
  }
  const api = { MAX_URLS, normalizeBatch, cleanUrl, quote, inspect, urls, build, buildURLs, script, csv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CansCommands = api;
})(globalThis);


