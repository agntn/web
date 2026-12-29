/** One attribute as the page wrote it, its value with character references decoded. */
export interface HtmlAttribute {
  readonly name: string;
  readonly value: string;
  /** The value before decoding, so a finding in it can point at its own source line. */
  readonly written: string;
  /** Offset of {@link written} in the source, past any opening quote. */
  readonly start: number;
}

/** Text between tags, raw: character references stay as written. */
export interface HtmlText {
  readonly kind: "text";
  readonly start: number;
  readonly text: string;
  /** Set for a CDATA section, whose references a reader sees as written, never decoded. */
  readonly cdata?: true;
}

/**
 * A comment, a `<?...>` or a `<!...>` other than the doctype: all three stay comments, but in SVG
 * and MathML a `<![CDATA[` opens text.
 */
export interface HtmlComment {
  readonly kind: "comment";
  readonly start: number;
  readonly text: string;
}

/** An opening tag with its attributes, the first of each name. */
export interface HtmlStartTag {
  readonly kind: "start";
  readonly start: number;
  readonly name: string;
  readonly attributes: readonly HtmlAttribute[];
  readonly selfClosing: boolean;
}

/** A closing tag. */
export interface HtmlEndTag {
  readonly kind: "end";
  readonly start: number;
  readonly name: string;
}

/** What the tokenizer finds, with `start` as the offset of its first character in the source. */
export type HtmlToken = HtmlText | HtmlComment | HtmlStartTag | HtmlEndTag;

/** Elements whose content is text up to their own end tag, markup included. */
const RAW_TEXT = new Set([
  "iframe",
  "noembed",
  "noframes",
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
]);

/** Where a tag name, an attribute name and an unquoted value end, searched from `lastIndex`. */
const ENDS = {
  tagName: /[\t\n\f\r />]/gu,
  attributeName: /[\t\n\f\r /=>]/gu,
  unquotedValue: /[\t\n\f\r >]/gu,
} as const;
const SPACE = /[\t\n\f\r ]/u;
const ASCII_LETTER = /[A-Za-z]/u;
const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";
/** Neither a doctype nor an XML declaration is a hidden comment. */
const DECLARATIONS: Readonly<Record<string, RegExp>> = {
  "!": /^doctype/iu,
  "?": /^xml(?=\s|\?|$)/iu,
};
const LEGACY_NAMES = "amp|lt|gt|quot|nbsp|shy|copy|reg|laquo|raquo|middot|deg|times";

/** HTML reads numeric references from 0x80 through 0x9F as Windows-1252, even on UTF-8 pages. */
const C1_REFERENCES = "€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8DŽ\x8F\x90‘’“”•\u2013\u2014˜™š›œ\x9DžŸ";

/** Named references hidden text uses, plus common ones; any other stays as written. */
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
  shy: "\u00AD",
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009",
  zwnj: "\u200C",
  zwj: "\u200D",
  lrm: "\u200E",
  rlm: "\u200F",
  ZeroWidthSpace: "\u200B",
  NegativeMediumSpace: "\u{200B}",
  NegativeThinSpace: "\u{200B}",
  NegativeThickSpace: "\u{200B}",
  NegativeVeryThinSpace: "\u{200B}",
  NoBreak: "\u2060",
  ApplyFunction: "\u2061",
  InvisibleTimes: "\u2062",
  InvisibleComma: "\u2063",
  ic: "\u2063",
  it: "\u2062",
  af: "\u2061",
  hellip: "\u2026",
  mdash: "\u2014",
  ndash: "\u2013",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  laquo: "\u00AB",
  raquo: "\u00BB",
  middot: "\u00B7",
  bull: "\u2022",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  deg: "\u00B0",
  times: "\u00D7",
  euro: "\u20AC",
  // These names would otherwise lose their prefix to &copy, &gt, &lt or &times.
  copysr: "℗",
  gtcc: "⪧",
  gtcir: "⩺",
  gtdot: "⋗",
  gtlPar: "⦕",
  gtquest: "⩼",
  gtrapprox: "⪆",
  gtrarr: "⥸",
  gtrdot: "⋗",
  gtreqless: "⋛",
  gtreqqless: "⪌",
  gtrless: "≷",
  gtrsim: "≳",
  ltcc: "⪦",
  ltcir: "⩹",
  ltdot: "⋖",
  lthree: "⋋",
  ltimes: "⋉",
  ltlarr: "⥶",
  ltquest: "⩻",
  ltrPar: "⦖",
  ltri: "◃",
  ltrie: "⊴",
  ltrif: "◂",
  timesb: "⊠",
  timesbar: "⨱",
  timesd: "⨰",
};

// A made-up name like &shyword; must leave &shy for the legacy match.
const NAMES = Object.keys(NAMED_REFERENCES).join("|");
const REFERENCE = String.raw`#[Xx]([\dA-Fa-f]+);?|#(\d+);?|(${NAMES});|(${LEGACY_NAMES})`;
const CHARACTER_REFERENCE = new RegExp(`&(?:${REFERENCE})`, "gu");
/** In an attribute, a legacy name followed by a letter, digit or `=` stays as written. */
const ATTRIBUTE_REFERENCE = new RegExp(`&(?:${REFERENCE}(?![A-Za-z0-9=]))`, "gu");

/**
 * What only the tree knows about where a tag sits. It has seen every token ahead of the one it's
 * asked about, but not that one.
 */
export interface HtmlTree {
  /** A late doctype gets no say in document mode. */
  readonly doctype?: (declaration: string) => void;
  /** Whether the `<![CDATA[` at this offset opens a section, which only SVG and MathML do. */
  readonly cdataAt: (offset: number) => boolean;
  /** Whether this script, style or the like opens as HTML rather than SVG or MathML. */
  readonly rawTextAt: (tag: HtmlStartTag) => boolean;
}

/** A page with no SVG or MathML in it, as far as anyone told the tokenizer. */
const HTML_ONLY: HtmlTree = { cdataAt: () => false, rawTextAt: () => true };
/** The encoding prescan, which finds markup inside a script too. */
const PRESCAN: HtmlTree = { cdataAt: () => false, rawTextAt: () => false };

/**
 * Split HTML into tokens like a browser does; whatever opens no markup is text.
 * @param html - The page source.
 * @param tree - Where each `<![CDATA[` and raw text tag sits, which in SVG and MathML is markup.
 * @yields {HtmlToken} Tokens in source order, a few at a time, never the whole page as a list.
 */
export function* tokenizeHtml(html: string, tree: HtmlTree = HTML_ONLY): Generator<HtmlToken> {
  yield* new Tokenizer(html, tree).run();
}

/**
 * Split HTML the way the encoding prescan reads it, which finds markup inside a script too.
 * @param html - The start of a page.
 * @yields {HtmlToken} Tokens in source order, with no element read as raw text.
 */
export function* prescanHtml(html: string): Generator<HtmlToken> {
  yield* new Tokenizer(html, PRESCAN).run();
}

/**
 * Decode character references the way text and attribute values show them.
 * @param text - Text or an attribute value as written.
 * @param attribute - Read it as an attribute value, where a legacy name before a letter stays.
 * @returns {string} The text a reader sees; an unknown or out of range reference stays as written.
 */
export function decodeCharacterReferences(text: string, attribute = false): string {
  if (!text.includes("&")) return text;
  return text.replaceAll(attribute ? ATTRIBUTE_REFERENCE : CHARACTER_REFERENCE, decodeReference);
}

/**
 * Where characters of decoded text were written, since `&#10;` is one line of source, not two.
 * @param written - Text or an attribute value as written.
 * @param indexes - Ascending offsets in what {@link decodeCharacterReferences} makes of it.
 * @param attribute - Whether it was decoded as an attribute value.
 * @returns {number[]} An offset in `written` per index; a character a reference made gets its `&`.
 */
export function writtenOffsets(
  written: string,
  indexes: readonly number[],
  attribute = false,
): number[] {
  const references = written.matchAll(attribute ? ATTRIBUTE_REFERENCE : CHARACTER_REFERENCE);
  let match = references.next().value;
  let decoded = 0;
  let from = 0;
  return indexes.map((index) => {
    for (; match !== undefined; match = references.next().value) {
      const literalEnd = decoded + match.index - from;
      if (index < literalEnd) break;
      const [reference, hex, decimal, named, legacy] = match;
      const end = literalEnd + decodeReference(reference, hex, decimal, named, legacy).length;
      if (index < end) return match.index;
      decoded = end;
      from = match.index + reference.length;
    }
    return from + index - decoded;
  });
}

/**
 * The text one character reference stands for.
 * @param reference - The reference as written.
 * @param hex - Digits of a hexadecimal reference.
 * @param decimal - Digits of a decimal reference.
 * @param named - A name closed with `;`.
 * @param legacy - A legacy name written without `;`.
 * @returns {string} What a reader sees; an unknown or out of range reference stays as written.
 */
function decodeReference(
  reference: string,
  hex: string | undefined,
  decimal: string | undefined,
  named: string | undefined,
  legacy: string | undefined,
): string {
  const name = named ?? legacy;
  if (name !== undefined) {
    return Object.hasOwn(NAMED_REFERENCES, name) ? NAMED_REFERENCES[name]! : reference;
  }
  const codePoint = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
  if (codePoint >= 0x80 && codePoint <= 0x9f) return C1_REFERENCES.charAt(codePoint - 0x80);
  return isScalarValue(codePoint) ? String.fromCodePoint(codePoint) : reference;
}

/**
 * Offsets where each line of a source starts, for {@link lineAt}.
 * @param source - The page source.
 * @returns {number[]} Ascending offsets, the first one 0.
 */
export function lineStarts(source: string): number[] {
  const starts = [0];
  const newline = /\r\n?|\n/g;
  while (newline.test(source)) starts.push(newline.lastIndex);
  return starts;
}

/**
 * The line an offset falls on.
 * @param starts - Line starts from {@link lineStarts}.
 * @param offset - Offset in the same source.
 * @returns {number} The line number, counted from 1.
 */
export function lineAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/**
 * Find where a name or value ends without copying the rest of a long page per tag.
 * @param source - The page source.
 * @param end - Which end to look for.
 * @param from - Offset to search from.
 * @returns {number} Offset of the first ending character, or the source length.
 */
function endOf(source: string, end: keyof typeof ENDS, from: number): number {
  const pattern = ENDS[end];
  pattern.lastIndex = from;
  return pattern.exec(source)?.index ?? source.length;
}

function isScalarValue(codePoint: number): boolean {
  return codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);
}

/** Holds the position while it walks the source once. */
class Tokenizer {
  private readonly html: string;
  private readonly tree: HtmlTree;
  private readonly tokens: HtmlToken[] = [];
  private position = 0;
  private textStart = 0;
  private doctype: HtmlTree["doctype"];

  constructor(html: string, tree: HtmlTree) {
    this.html = html;
    this.tree = tree;
    this.doctype = tree.doctype;
  }

  *run(): Generator<HtmlToken> {
    while (this.position < this.html.length) {
      const open = this.html.indexOf("<", this.position);
      if (open === -1) break;
      this.position = open;
      if (!this.markup()) this.position = open + 1;
      yield* this.tokens.splice(0);
    }
    this.flushText(this.html.length);
    yield* this.tokens.splice(0);
  }

  /**
   * Read the markup at `<`, if it opens any.
   * @returns {boolean} False when the `<` is plain text.
   */
  private markup(): boolean {
    const next = this.html[this.position + 1] ?? "";
    if (this.html.startsWith("<!--", this.position)) return this.comment();
    if (this.html.startsWith(CDATA_OPEN, this.position) && this.tree.cdataAt(this.position))
      return this.cdata();
    if (next === "!" || next === "?") return this.bogusComment(next);
    if (next === "/") return this.endTag();
    if (ASCII_LETTER.test(next)) return this.startTag();
    return false;
  }

  private comment(): boolean {
    const start = this.position;
    const bodyStart = start + 4;
    const abrupt = /-?>/uy;
    abrupt.lastIndex = bodyStart;
    const pattern = /--!?>/gu;
    pattern.lastIndex = bodyStart;
    const close = abrupt.exec(this.html) ?? pattern.exec(this.html);
    const end = close?.index ?? this.html.length;
    const after = end + (close?.[0].length ?? 0);
    this.emit({ kind: "comment", start, text: this.html.slice(bodyStart, end) }, after);
    return true;
  }

  /**
   * A CDATA section is text up to `]]>`, or to the end of the source, with nothing decoded.
   * @returns {boolean} Always true.
   */
  private cdata(): boolean {
    const start = this.position;
    const textStart = start + CDATA_OPEN.length;
    const close = this.html.indexOf(CDATA_CLOSE, textStart);
    const end = close === -1 ? this.html.length : close;
    this.flushText(start);
    if (end > textStart) {
      const text = this.html.slice(textStart, end);
      this.tokens.push({ kind: "text", start: textStart, text, cdata: true });
    }
    this.position = this.textStart = Math.min(this.html.length, end + CDATA_CLOSE.length);
    return true;
  }

  /**
   * Skip the doctype and `<?xml`; browsers keep any other `<!`, `<?` or bare `</` as a comment.
   * @param marker - The character after `<`.
   * @returns {boolean} Always true: each of them opens markup.
   */
  private bogusComment(marker: string): boolean {
    const start = this.position;
    const close = this.html.indexOf(">", start);
    const end = close === -1 ? this.html.length : close;
    const text = this.html.slice(start + 2, end);
    const after = Math.min(this.html.length, end + 1);
    if (DECLARATIONS[marker]?.test(text) === true) {
      this.skip(start, after);
      if (marker === "!") {
        this.doctype?.(text);
        this.doctype = undefined;
      }
    } else this.emit({ kind: "comment", start, text }, after);
    return true;
  }

  private endTag(): boolean {
    const start = this.position;
    const nameStart = start + 2;
    const first = this.html[nameStart] ?? "";
    if (first === ">") return this.skip(start, nameStart + 1);
    if (first === "") return false;
    if (!ASCII_LETTER.test(first)) return this.bogusComment("/");
    const nameEnd = endOf(this.html, "tagName", nameStart);
    const close = this.html.indexOf(">", nameEnd);
    const name = this.html.slice(nameStart, nameEnd).toLowerCase();
    this.emit({ kind: "end", start, name }, close === -1 ? this.html.length : close + 1);
    return true;
  }

  private startTag(): boolean {
    const start = this.position;
    const nameEnd = endOf(this.html, "tagName", start + 1);
    const name = this.html.slice(start + 1, nameEnd).toLowerCase();
    const tag = new AttributeReader(this.html, nameEnd).read();
    if (tag === undefined) return this.skip(start, this.html.length);
    const { attributes, selfClosing } = tag;
    const token: HtmlStartTag = { kind: "start", start, name, attributes, selfClosing };
    this.emit(token, tag.end);
    // Even </plaintext> is text. Leave it all for the final flush.
    if (name === "plaintext" && this.tree.rawTextAt(token)) this.position = this.html.length;
    else if (RAW_TEXT.has(name) && this.tree.rawTextAt(token)) this.readRawText(name);
    return true;
  }

  /**
   * Everything up to `</name` is text, the way a browser reads a script or a style.
   * @param name - The raw text element just opened.
   */
  private readRawText(name: string): void {
    const pattern = new RegExp(`</${name}[\\t\\n\\f\\r />]`, "giu");
    pattern.lastIndex = this.position;
    const close = pattern.exec(this.html)?.index ?? this.html.length;
    if (close > this.position) {
      this.tokens.push({
        kind: "text",
        start: this.position,
        text: this.html.slice(this.position, close),
      });
    }
    this.position = this.textStart = close;
  }

  /**
   * Drop markup a browser ignores, such as `</>` or the doctype.
   * @param start - Offset of its `<`.
   * @param end - Offset after it.
   * @returns {boolean} Always true.
   */
  private skip(start: number, end: number): boolean {
    this.flushText(start);
    this.position = this.textStart = end;
    return true;
  }

  private emit(token: HtmlToken, end: number): void {
    this.flushText(token.start);
    if (token.kind !== "comment") this.doctype = undefined;
    this.tokens.push(token);
    this.position = this.textStart = end;
  }

  private flushText(end: number): void {
    if (end > this.textStart) {
      const text = this.html.slice(this.textStart, end);
      if (this.doctype !== undefined) {
        const leading = this.textStart === 0 && text.startsWith("\uFEFF") ? text.slice(1) : text;
        if (/[^\t\n\f\r ]/u.test(decodeCharacterReferences(leading))) this.doctype = undefined;
      }
      this.tokens.push({ kind: "text", start: this.textStart, text });
    }
    this.textStart = end;
  }
}

/** Reads the attributes of one start tag, the way the HTML tokenizer's attribute states do. */
class AttributeReader {
  private readonly html: string;
  private readonly attributes: HtmlAttribute[] = [];
  private readonly seen = new Set<string>();
  private position: number;

  constructor(html: string, position: number) {
    this.html = html;
    this.position = position;
  }

  /**
   * Only a slash between attributes closes the tag, since `data-x=2/>` keeps its slash in the value.
   * @returns {{ attributes: HtmlAttribute[]; selfClosing: boolean; end: number } | undefined} The
   * attributes and the offset after `>`, or undefined when the source ends inside the tag.
   */
  read(): { attributes: HtmlAttribute[]; selfClosing: boolean; end: number } | undefined {
    let slash = -1;
    while (this.position < this.html.length) {
      const character = this.html[this.position]!;
      if (character === ">") {
        const selfClosing = slash === this.position - 1;
        return { attributes: this.attributes, selfClosing, end: this.position + 1 };
      }
      if (character === "/") slash = this.position;
      if (SPACE.test(character) || character === "/") this.position += 1;
      else this.attribute();
    }
    return undefined;
  }

  private attribute(): void {
    const nameStart = this.position;
    const nameEnd = endOf(this.html, "attributeName", nameStart + 1);
    const name = this.html.slice(nameStart, nameEnd).toLowerCase();
    this.position = this.skipSpace(nameEnd);
    let value = { written: "", start: this.position };
    if (this.html[this.position] === "=") {
      this.position = this.skipSpace(this.position + 1);
      value = this.value();
    }
    if (this.seen.has(name)) return;
    this.seen.add(name);
    this.attributes.push({ name, value: decodeCharacterReferences(value.written, true), ...value });
  }

  private value(): { written: string; start: number } {
    const quote = this.html[this.position];
    if (quote === '"' || quote === "'") {
      const start = this.position + 1;
      const close = this.html.indexOf(quote, start);
      const end = close === -1 ? this.html.length : close;
      this.position = Math.min(this.html.length, end + 1);
      return { written: this.html.slice(start, end), start };
    }
    const start = this.position;
    this.position = endOf(this.html, "unquotedValue", start);
    return { written: this.html.slice(start, this.position), start };
  }

  private skipSpace(from: number): number {
    let position = from;
    while (SPACE.test(this.html[position] ?? "")) position += 1;
    return position;
  }
}
