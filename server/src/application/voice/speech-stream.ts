import { speakableText } from './speakable-text.js';

/**
 * Turns an answer into speech while it is still being written (docs/specs/
 * Spec-Pop-Frontend.md, "Voice calls"). Text arrives in arbitrary pieces; what
 * comes out is whole sentences of prose, as soon as each is complete. Code
 * blocks and tables are never read: they are skipped and remembered, so the
 * call can point to the screen for them.
 */
export class SpeechStream {
  /** Text received and not yet turned into speech: at most one unfinished line. */
  private pending = '';
  private inFence = false;
  /** True once something was left out because only the screen can show it. */
  omitted = false;

  /** Feeds a piece of the answer; returns the speech it completed, possibly none. */
  push(piece: string): string {
    this.pending += piece.replace(/\r\n?/g, '\n');
    let out = '';
    for (let newline = this.pending.indexOf('\n'); newline !== -1; newline = this.pending.indexOf('\n')) {
      out += this.line(this.pending.slice(0, newline));
      this.pending = this.pending.slice(newline + 1);
    }
    // The line still being written: prose can be spoken sentence by sentence,
    // but a line that is (or may become) code or a table waits for its end,
    // because only the whole line says what it is.
    const start = this.pending.trimStart();
    if (this.inFence || start.length === 0 || /^[|`#>]/.test(start) || /^[-|:\s]+$/.test(start)) return out;
    let end = -1;
    for (const match of this.pending.matchAll(/[.!?…]["')\]*_]*(?=\s)/g)) {
      // "1." at the start of a line numbers a list item; it ends nothing.
      if (/^\s*\d+$/.test(this.pending.slice(0, match.index))) continue;
      end = match.index + match[0].length;
    }
    if (end === -1) return out;
    out += this.line(this.pending.slice(0, end));
    this.pending = this.pending.slice(end);
    return out;
  }

  /** The answer, or this part of it, is over: returns what was left unsaid. */
  flush(): string {
    const out = this.line(this.pending);
    this.pending = '';
    return out;
  }

  private line(raw: string): string {
    const text = raw.trim();
    if (text.startsWith('```')) {
      this.inFence = !this.inFence;
      this.omitted = true;
      return '';
    }
    if (this.inFence) {
      this.omitted = true;
      return '';
    }
    if (text.length === 0) return '';
    if (text.startsWith('|') || /^[-|:\s]+$/.test(text)) {
      this.omitted = true;
      return '';
    }
    const speakable = speakableText(raw, Number.MAX_SAFE_INTEGER);
    if (speakable.partial) this.omitted = true;
    // Marks split across two pieces survive the Markdown pass; nobody says an asterisk.
    const clean = speakable.text.replace(/[*`~#]+/g, '').replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '').replace(/\s+/g, ' ').trim();
    return /[\p{L}\p{N}]/u.test(clean) ? `${clean} ` : '';
  }
}
