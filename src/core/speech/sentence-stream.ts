/**
 * Splits a streaming reply into speakable sentences as they complete, so
 * on-device speech can start on the first sentence instead of waiting for
 * the whole answer. Pure TypeScript.
 */

const ENDERS = new Set(['。', '！', '？', '!', '?', '；', ';', '\n']);

/** A sentence needs at least this many characters before it is spoken alone. */
const MIN_CHARS = 6;

export class SentenceStream {
  private spoken = 0;
  private full = '';

  reset(): void {
    this.spoken = 0;
    this.full = '';
  }

  /** Feed the reply text so far; returns sentences that just completed. */
  push(fullText: string): string[] {
    if (!fullText.startsWith(this.full)) {
      // The text was rewritten (a new answer under the same id): start over.
      this.reset();
    }
    this.full = fullText;
    const out: string[] = [];
    let start = this.spoken;
    for (let index = this.spoken; index < fullText.length; index += 1) {
      const char = fullText[index] ?? '';
      if (!ENDERS.has(char)) {
        continue;
      }
      const sentence = fullText.slice(start, index + 1).trim();
      if (sentence.length >= MIN_CHARS) {
        out.push(sentence);
        start = index + 1;
      }
    }
    this.spoken = start;
    return out;
  }

  /** The reply is final: whatever remains unspoken, as one last chunk. */
  flush(fullText: string): string[] {
    const rest = fullText.slice(this.spoken).trim();
    this.spoken = fullText.length;
    this.full = fullText;
    return rest ? [rest] : [];
  }
}
