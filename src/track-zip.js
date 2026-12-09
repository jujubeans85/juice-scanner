/* ZIP32 stored entries. Text stays UTF-8 and is identical to the individual files. */
(function (root) {
  'use strict';
  const crcTable = Uint32Array.from({length: 256}, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value;
  });

  function checksum(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function makeZip(textFiles) {
    const encoder = new TextEncoder();
    const files = textFiles.map(({name, text}) => {
      const bytes = encoder.encode(text);
      return {name: encoder.encode(name), bytes, crc: checksum(bytes), offset: 0};
    });
    const localSize = files.reduce((sum, file) => sum + 30 + file.name.length + file.bytes.length, 0);
    const directorySize = files.reduce((sum, file) => sum + 46 + file.name.length, 0);
    const bytes = new Uint8Array(localSize + directorySize + 22);
    const view = new DataView(bytes.buffer);
    const now = new Date();
    const date = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    // Fields common to each local header and its central-directory record.
    function describe(start, file) {
      view.setUint16(start, 20, true);
      view.setUint16(start + 2, 0x0800, true);
      view.setUint16(start + 6, time, true);
      view.setUint16(start + 8, date, true);
      view.setUint32(start + 10, file.crc, true);
      view.setUint32(start + 14, file.bytes.length, true);
      view.setUint32(start + 18, file.bytes.length, true);
      view.setUint16(start + 22, file.name.length, true);
    }
    let cursor = 0;
    for (const file of files) {
      file.offset = cursor;
      view.setUint32(cursor, 0x04034b50, true);
      describe(cursor + 4, file);
      bytes.set(file.name, cursor + 30);
      bytes.set(file.bytes, cursor + 30 + file.name.length);
      cursor += 30 + file.name.length + file.bytes.length;
    }
    for (const file of files) {
      view.setUint32(cursor, 0x02014b50, true);
      view.setUint16(cursor + 4, 20, true);
      describe(cursor + 6, file);
      view.setUint32(cursor + 42, file.offset, true);
      bytes.set(file.name, cursor + 46);
      cursor += 46 + file.name.length;
    }
    view.setUint32(cursor, 0x06054b50, true);
    view.setUint16(cursor + 8, files.length, true);
    view.setUint16(cursor + 10, files.length, true);
    view.setUint32(cursor + 12, directorySize, true);
    view.setUint32(cursor + 16, localSize, true);
    return bytes;
  }
  root.TrackZip = makeZip;
})(globalThis);
