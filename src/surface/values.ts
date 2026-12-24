/**
 * Values in JSON and the forms they take on a page.
 *
 * `fieldsOf` lists the content of a response: numbers, text and links, with
 * list positions folded into `[]`. Ids, dates, flags and anything that
 * decides *which* view to render (plan, role, credits, feature switches) are
 * left out: they are not what a paywall protects, and changing them would
 * change the page for the wrong reason.
 */
import { ID_SEGMENT } from "./record.ts";
import type { RecordedResponse, SurfaceSnapshot } from "./types.ts";

export type FieldKind = "number" | "text" | "word" | "url";

export interface FieldValue {
  value: string | number;
  /** Position in each array on the way down. */
  at: number[];
}

export interface Field {
  key: string;
  label: string;
  via: RecordedResponse["via"];
  path: string;
  name: string;
  kind: FieldKind;
  values: FieldValue[];
  /** Sits next to an address on the site itself, as the label of a menu entry does. */
  menu: boolean;
}

const ADDRESS_KEYS = ["href", "path", "route", "to", "url", "link"];
const MAX_FIELDS = 1500;
const MAX_VALUES = 200;

const STRUCTURE =
  /^(?:id|uuid|guid|key|index|idx|n|no|num|seq|order|position|sort|page|per_page|page_size|limit|offset|cursor|version|v|width|height|x|y|z|type|kind|status|state|mode|plan|tier|role|locale|lang|language|currency|theme|slug|hash|etag|nonce|csrf.*|build_id|code|class_name|class|style|icon|color|variant|size|object|ok|success|error)$|_(?:id|ids|at|on|date|time|ts|timestamp|key|type|slug|url_hash)$|^(?:date|time|timestamp|created|updated|modified|__.*|\$.*)$/;
const GATE = /(?:^|_)(?:credits?|quota|remaining|allowance|usage|entitlements?|entitled|permissions?|features?|flags?|subscriptions?|plan|tier|trial|expires?|expiry|unlock(?:ed)?|locked|paywall|is_pro|is_paid|is_premium|config|settings|experiments?|variants?)(?:_|$)/;
const TIER_WORD = /^(?:free|pro|basic|premium|trial|trialing|active|inactive|locked|unlocked|paid|none|null|admin|user|member|guest|owner|enterprise|team|starter|plus|standard|business|true|false|yes|no|ok|error|success|pending|done|completed?|draft|published)$/i;
const DATE = /^\d{4}-\d{2}(?:-\d{2})?(?:[T ]\d{2}:\d{2}.*)?$|^\d{1,2}:\d{2}(?::\d{2})?$|^\d{4}\/\d{1,2}\/\d{1,2}/;
const TOKEN = /^(?:#[0-9a-f]{3,8}|[a-z]{2}(?:-[A-Z]{2})?|[A-Za-z0-9+/_=-]{40,}|[\w-]+\.[\w-]+\.[\w-]{20,})$/i;

/**
 * Text that is obviously a stand-in: masks, lorem ipsum, one repeated
 * character, or a label next to a mask ("Burstiness score ●●●●").
 */
export const PLACEHOLDER = /^(?:[\sxX*•●▒█#?·._,\-–—0]+|lorem ipsum.*|(.)\1+)$|[•●▒█*#]{3,}|\b[xX]{4,}\b/i;

/** Words that ask a reader to pay. */
export const UPSELL =
  /\b(?:upgrade(?: now| to)?|unlock|go pro|get pro|pro plan|premium|subscribe|subscription required|paid plan|start (?:your )?(?:free )?trial|members only)\b|업그레이드|잠금 ?해제|구독하|구독 후|유료|프리미엄|결제 후|결제하|이용권|アップグレード|プレミアム|升级|高级版/i;

/** "burstinessScore" → "burstiness_score" */
export function snake(name: string): string {
  return name.replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/[-\s]+/g, "_").toLowerCase();
}

function kindOf(value: string): FieldKind | undefined {
  const text = value.trim();
  if (text.length < 2 && !/^[\p{L}\p{N}]$/u.test(text)) return undefined;
  if (PLACEHOLDER.test(text) || UPSELL.test(text) && text.length < 80) return undefined;
  if (/^https?:\/\/\S+$/.test(text) || /^\/[\w./-]+\.\w{2,5}(?:\?\S*)?$/.test(text)) return "url";
  if (/^-?\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^-?\d+(?:\.\d+)?$/.test(text)) return "number";
  if (DATE.test(text) || TIER_WORD.test(text) || TOKEN.test(text) || ID_SEGMENT.test(text)) return undefined;
  // One bare token may be a label from a fixed set that the page looks up.
  return /\s/.test(text) || text.length > 24 || /[^\x00-\x7f]/.test(text) ? "text" : "word";
}

const DICTIONARY = /(?:^|[/._\s-])(?:locales?|i18n|intl|messages|translations?|lang(?:uages?)?|dictionar(?:y|ies)|strings)(?:[/._\s-]|$)/i;

/**
 * Interface wording sent as data: a tree of strings and nothing else. Every
 * account downloads the whole of it and each page shows a part, so what one
 * page leaves out means nothing.
 */
export function isDictionary(node: unknown, name: string): boolean {
  if (typeof node !== "object" || node === null || Array.isArray(node)) return false;
  let strings = 0;
  const onlyStrings = (value: unknown): boolean => {
    if (typeof value === "string") {
      strings += 1;
      return true;
    }
    return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every(onlyStrings);
  };
  return onlyStrings(node) && (strings >= 40 || (strings >= 3 && DICTIONARY.test(name)));
}

export function fieldsOf(responses: readonly RecordedResponse[]): Map<string, Field> {
  const fields = new Map<string, Field>();
  for (const response of responses) {
    if (response.status >= 400) continue;
    const inline = response.via === "inline";
    const visit = (node: unknown, path: string, name: string, at: number[], depth: number, menu = false): void => {
      if (depth > 16 || node === null || node === undefined || typeof node === "boolean") return;
      if (Array.isArray(node)) {
        // Embedded data nests lists of components, whose positions mean nothing.
        node.forEach((item, index) => visit(item, inline && (path === "" || name === "children") ? path : `${path}[]`, name, [...at, index], depth + 1));
        return;
      }
      if (typeof node === "object") {
        if (isDictionary(node, depth === 0 ? response.label : name)) return;
        const entry = ADDRESS_KEYS.some((key) => /^\/[\w/-]*$/.test(String((node as Record<string, unknown>)[key] ?? "")));
        for (const [key, child] of Object.entries(node)) {
          if (GATE.test(snake(key)) && typeof child === "object") continue;
          const skipped = inline && (key === "children" || key === "props" || key === "pageProps");
          visit(child, skipped ? path : path === "" ? key : `${path}.${key}`, key, at, depth + 1, entry);
        }
        return;
      }
      // Bare text in embedded component trees is the page's own copy; only named props are data.
      if (inline && (name === "" || name === "children" || name === "dangerouslySetInnerHTML" || name === "__html")) return;
      const plain = snake(name);
      if (STRUCTURE.test(plain) || GATE.test(plain)) return;
      const kind = typeof node === "number" ? (node === 0 || !Number.isFinite(node) ? undefined : "number") : kindOf(String(node));
      if (kind === undefined) return;
      const key = `${response.label}\n${path}`;
      let field = fields.get(key);
      if (field === undefined) {
        if (fields.size >= MAX_FIELDS) return;
        field = { key, label: response.label, via: response.via, path: path === "" ? "$" : path, name, kind, values: [], menu };
        fields.set(key, field);
      }
      if (field.values.length < MAX_VALUES) field.values.push({ value: node as string | number, at });
    };
    visit(response.json, "", "", [], 0);
  }
  return fields;
}

// --- forms on the page ------------------------------------------------------

const trimZeros = (text: string): string => (text.includes(".") ? text.replace(/\.?0+$/, "") : text);

/** Ways a page may print a number, without separators: 0.8237 → "0.8237", "0.82", "82.4", "82"; 12400 → "12400", "12.4". */
function numberForms(value: number): Set<string> {
  const size = Math.abs(value);
  const forms = new Set<string>([String(size)]);
  for (const digits of [0, 1, 2, 3]) forms.add(trimZeros(size.toFixed(digits)));
  if (size <= 1) for (const digits of [0, 1, 2]) forms.add(trimZeros((size * 100).toFixed(digits)));
  for (const unit of [1e3, 1e4, 1e6, 1e8, 1e9]) if (size >= unit) for (const digits of [0, 1, 2]) forms.add(trimZeros((size / unit).toFixed(digits)));
  if (Number.isInteger(size) && size >= 1000) forms.add(trimZeros((size / 100).toFixed(2)));
  // Rounding a small fraction to nothing says nothing about it.
  if (value !== 0) forms.delete("0");
  return forms;
}

/** Enough digits that meeting the same number elsewhere on the page is no coincidence. */
function telling(value: number): boolean {
  const digits = String(Math.abs(value)).replace(/^0\.0*|\.|0+$/g, "");
  return digits.length >= 3;
}

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The longest unbroken stretch of a text: what survives markdown, paragraphs and truncation. */
function stretch(text: string): string {
  const pieces = text.split(/[\n\r*_`#|<>[\]]+|(?<=[.!?。])\s+/).map(squash);
  const longest = pieces.reduce((best, piece) => (piece.length > best.length ? piece : best), "");
  return longest.length > 60 ? longest.slice(0, 60).replace(/\s\S*$/, "") : longest;
}

/** What a person sees on the page, indexed for lookups. */
export class PageText {
  readonly text: string;
  readonly numbers: Set<string>;
  readonly addresses: string;

  constructor(texts: readonly string[], addresses: readonly string[] = []) {
    this.text = squash(texts.join(" "));
    this.numbers = new Set((this.text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((token) => trimZeros(token.replaceAll(",", ""))));
    this.addresses = addresses.join("\n");
  }

  static visible(snapshot: SurfaceSnapshot): PageText {
    const labels = snapshot.attributes.filter((attribute) => attribute.name === "aria-valuenow" || attribute.name === "aria-valuetext" || attribute.name === "value");
    return new PageText(
      [...snapshot.blocks.filter((block) => block.hiddenBy === null).map((block) => block.text), ...labels.map((label) => label.value)],
      (snapshot.drawings ?? []).map((drawing) => drawing.value),
    );
  }

  /** Whether the value is printed here in some form. */
  shows(kind: FieldKind, value: string | number): boolean {
    if (kind === "number") {
      const number = typeof value === "number" ? value : Number(value.replaceAll(",", ""));
      return [...numberForms(number)].some((form) => this.numbers.has(form));
    }
    const text = String(value).trim();
    if (kind === "url") return this.addresses.includes(text) || this.text.includes(text);
    const piece = stretch(text);
    if (piece.length === 0) return false;
    if (kind === "text") return this.text.includes(piece);
    return new RegExp(`(?<![\\p{L}\\p{N}])${piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(this.text);
  }
}

/** Whether finding this value on a page is evidence by itself, without an experiment. */
export function distinctive(kind: FieldKind, value: string | number): boolean {
  if (kind === "number") return telling(typeof value === "number" ? value : Number(value.replaceAll(",", "")));
  if (kind === "word") return false;
  const piece = stretch(String(value));
  return /[^\x00-\x7f]/.test(piece) ? piece.length >= 5 : piece.length >= 8;
}

/** A different value of the same shape, which prints differently at any rounding. */
export function altered(value: string | number): string | number {
  if (typeof value === "number") {
    const size = Math.abs(value);
    const sign = value < 0 ? -1 : 1;
    if (Number.isInteger(value)) {
      if (size <= 100) return sign * (size < 50 ? size + 37 : size - 37);
      return sign * (Math.round(size * 1.37) + 1);
    }
    const digits = Math.max(2, (String(size).split(".")[1] ?? "").length);
    const next = size < 1 ? (size < 0.5 ? size + 0.37 : size - 0.37) : size * 1.37;
    return sign * Number(next.toFixed(Math.min(digits, 12)));
  }
  const text = value.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return String(altered(Number(text)));
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) return Number(altered(Number(text.replaceAll(",", "")))).toLocaleString("en-US");
  if (/^(?:https?:\/)?\/\S+$/.test(text)) return `${text}${text.includes("?") ? "&" : "?"}evershield=1`;
  return `Zq${text}`;
}

/** First value of a field, short enough for a report line. */
export function sampleOf(field: Field, max = 60): string {
  const first = field.values[0]?.value;
  const text = squash(String(first ?? ""));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
