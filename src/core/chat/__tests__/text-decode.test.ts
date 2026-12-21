import { decodeTextBytes, isValidUtf8 } from '@/core/chat/text-decode';

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('decodeTextBytes', () => {
  it('decodes Chinese UTF-8 markdown exactly', () => {
    const md = '# 标题\n\n这是中文内容，包含标点。\n';
    expect(decodeTextBytes(utf8(md))).toBe(md);
    expect(isValidUtf8(utf8(md))).toBe(true);
  });

  it('strips a UTF-8 BOM', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('# 标题')]);
    expect(decodeTextBytes(bytes)).toBe('# 标题');
  });

  it('decodes UTF-16LE and BE with BOM', () => {
    const text = '中文标题';
    const le: number[] = [0xff, 0xfe];
    const be: number[] = [0xfe, 0xff];
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      le.push(code & 0xff, code >> 8);
      be.push(code >> 8, code & 0xff);
    }
    expect(decodeTextBytes(new Uint8Array(le))).toBe(text);
    expect(decodeTextBytes(new Uint8Array(be))).toBe(text);
  });

  it('decodes legacy GBK Chinese instead of mojibake', () => {
    // 中文 in GBK: D6 D0 CE C4
    const bytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
    expect(isValidUtf8(bytes)).toBe(false);
    // GB18030 support is runtime-dependent (Hermes/Jest polyfill may
    // lack it); where present it must decode, where absent it must
    // still return text instead of throwing.
    let supported = true;
    try {
      supported = new TextDecoder('gb18030').decode(bytes) === '中文';
    } catch {
      supported = false;
    }
    if (supported) {
      expect(decodeTextBytes(bytes)).toBe('中文');
    } else {
      expect(typeof decodeTextBytes(bytes)).toBe('string');
    }
  });

  it('rejects truncated and overlong UTF-8', () => {
    expect(isValidUtf8(new Uint8Array([0xe4, 0xb8]))).toBe(false);
    expect(isValidUtf8(new Uint8Array([0xc0, 0x80]))).toBe(false);
    expect(isValidUtf8(new Uint8Array([0x61, 0x62]))).toBe(true);
  });
});
