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
    return 'python3 -m yt_dlp ' + downloadOptions(format, playlist, destination) + ' -- ' + links.map(quote).join(' ');
  }
  function downloadOptions(format, playlist, destination) {
    const options = {
      MP3: '-x --audio-format mp3 --audio-quality 0',
      WAV: '-x --audio-format wav',
      VIDEO: '-f "bv*+ba/b" --merge-output-format mp4',
      VIDAUD: '-f "bv*+ba/b" --write-thumbnail --embed-metadata --merge-output-format mp4'
    };
    if (!Object.hasOwn(options, format)) throw new Error('Choose a supported format.');
    const folder = format === 'VIDAUD' ? 'VIDEO' : format;
    const outputPath = destination === 'external' ? '.' : `~/Documents/CRATE/${folder}`;
    return `--no-abort-on-error --continue --retries 3 --fragment-retries 3 --no-overwrites ${playlist ? '--yes-playlist' : '--no-playlist'} ${options[format]} -P "${outputPath}" -o "%(title)s [%(id)s].%(ext)s"`;
  }
  // Alternate label uploads for the same recording. Start with the link chosen by the scan.
  const versions = [
    ['6hUkyKBsGtQ', 'ZN1HuFgqABI'],
    ['DQf0l4c0FIA', 'XSPJdAKpjoI']
  ].map(pair => pair.map(id => 'https://www.youtube.com/watch?v=' + id));
  function scannerCommand(links, destination) {
    const plan = links.map(url => {
      const pair = versions.find(group => group.includes(url));
      return pair ? [url, ...pair.filter(other => other !== url)] : [url];
    });
    if (plan.every(group => group.length === 1)) return buildURLs(links, 'WAV', false, destination);
    // Run yt-dlp in the current Python process: a-Shell need not spawn a child shell.
    const program = [
      'import json, sys, yt_dlp',
      'options = yt_dlp.parse_options(sys.argv[2:]).ydl_opts',
      'failed = False',
      'for group in json.loads(sys.argv[1]):',
      '    for url in group:',
      '        try:',
      '            with yt_dlp.YoutubeDL(options.copy()) as ydl:',
      '                if ydl.download([url]) == 0: break',
      '        except yt_dlp.utils.DownloadError as error:',
      '            print(error, file=sys.stderr)',
      '    else:',
      '        failed = True',
      'sys.exit(int(failed))'
    ].join('\n');
    const options = downloadOptions('WAV', false, destination);
    return 'python3 -c ' + quote('exec(' + JSON.stringify(program) + ')') + ' ' +
      quote(JSON.stringify(plan)) + ' ' + options;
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
  const api = { MAX_URLS, normalizeBatch, cleanUrl, quote, inspect, urls, build, buildURLs, scannerCommand, script, csv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CansCommands = api;
})(globalThis);


