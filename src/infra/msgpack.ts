// Минимальный декодер MessagePack (Axiom шлёт бинарные кадры в этом формате)
export function decodeMsgpack(buf: Uint8Array): unknown {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 0;
  const td = new TextDecoder();
  const str = (n: number) => { const s = td.decode(buf.subarray(p, p + n)); p += n; return s; };
  const bin = (n: number) => { const b = buf.slice(p, p + n); p += n; return b; };
  const arr = (n: number): unknown[] => { const a = []; for (let i = 0; i < n; i++) a.push(read()); return a; };
  const map = (n: number) => { const o: Record<string, unknown> = {}; for (let i = 0; i < n; i++) { const k = read(); o[String(k)] = read(); } return o; };
  const u8 = () => buf[p++], u16 = () => { const v = dv.getUint16(p); p += 2; return v; }, u32 = () => { const v = dv.getUint32(p); p += 4; return v; };
  function read(): unknown {
    const b = buf[p++];
    if (b === undefined) throw new Error('msgpack: unexpected end');
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 0x100;
    if ((b & 0xf0) === 0x80) return map(b & 0x0f);
    if ((b & 0xf0) === 0x90) return arr(b & 0x0f);
    if ((b & 0xe0) === 0xa0) return str(b & 0x1f);
    switch (b) {
      case 0xc0: return null; case 0xc2: return false; case 0xc3: return true;
      case 0xc4: return bin(u8()); case 0xc5: return bin(u16()); case 0xc6: return bin(u32());
      case 0xca: { const v = dv.getFloat32(p); p += 4; return v; }
      case 0xcb: { const v = dv.getFloat64(p); p += 8; return v; }
      case 0xcc: return u8(); case 0xcd: return u16(); case 0xce: return u32();
      case 0xcf: { const v = dv.getBigUint64(p); p += 8; return Number(v); }
      case 0xd0: { const v = dv.getInt8(p); p += 1; return v; }
      case 0xd1: { const v = dv.getInt16(p); p += 2; return v; }
      case 0xd2: { const v = dv.getInt32(p); p += 4; return v; }
      case 0xd3: { const v = dv.getBigInt64(p); p += 8; return Number(v); }
      case 0xd9: return str(u8()); case 0xda: return str(u16()); case 0xdb: return str(u32());
      case 0xdc: return arr(u16()); case 0xdd: return arr(u32());
      case 0xde: return map(u16()); case 0xdf: return map(u32());
      case 0xd4: p += 2; return null; case 0xd5: p += 3; return null; case 0xd6: p += 5; return null;
      case 0xd7: p += 9; return null; case 0xd8: p += 17; return null;
      case 0xc7: { const n = u8(); p += 1 + n; return null; }
      case 0xc8: { const n = u16(); p += 1 + n; return null; }
      case 0xc9: { const n = u32(); p += 1 + n; return null; }
    }
    throw new Error('msgpack: bad byte 0x' + b.toString(16));
  }
  const out = read();
  return out;
}
export function tryDecodeB64(b64: string): unknown | undefined {
  try { return decodeMsgpack(Buffer.from(b64, 'base64')); } catch { return undefined; }
}
