/**
 * Layer 3: rendered-surface audit.
 *
 * The operator lists pages and identities. evershield opens each page in a
 * headless browser as each identity, waits for it to settle, and records
 * every text-bearing element with whether a person can actually see it,
 * plus `data-*` attributes, inline scripts and web storage. The rules then
 * look for data that is present but only visually hidden.
 */

export interface SurfaceIdentityConfig {
  /** Sent only to requests for `baseUrl`'s origin. Credential headers must reference env vars. */
  headers?: Record<string, string>;
  /** Cookie name → value, set for `baseUrl`. Values must reference env vars. */
  cookies?: Record<string, string>;
  /** Path to a Playwright storage-state file (cookies + localStorage), e.g. from `playwright codegen --save-storage`. May reference env vars. */
  storageState?: string;
  /** Browser profile directory saved by `evershield login`. */
  profile?: string;
}

export interface PageExpectation {
  /** Strings that must not appear anywhere for this identity: DOM text (hidden or not), attributes, inline scripts, storage. */
  absentText?: string[];
  /** CSS selectors that must match nothing for this identity. */
  absentSelectors?: string[];
}

export interface PageConfig {
  /** Path relative to `baseUrl`, starting with `/`. */
  path: string;
  /** CSS selector to wait for before capturing, for pages that render after data loads. */
  waitFor?: string;
  expect?: Record<string, PageExpectation>;
}

export interface SurfaceConfig {
  /** Origin the browser is allowed to be credentialed for. Pages are relative to it. */
  baseUrl: string;
  /** Identity names ordered from least to most privileged. */
  tiers: string[];
  identities: Record<string, SurfaceIdentityConfig>;
  pages: PageConfig[];
  timeoutMs?: number;
  /** Shortest text, in characters, the differential rule compares. Default 12. */
  minTextLength?: number;
}

/**
 * Why an element cannot be seen. `null` means visible. `backdrop-blur` is a
 * frosted panel laid over the text (`backdrop-filter: blur()`), the usual way
 * component libraries draw a locked card.
 */
export type HiddenBy = "display" | "visibility" | "opacity" | "blur" | "backdrop-blur" | "transparent-text" | "clipped" | "zero-size";

export interface TextBlock {
  selector: string;
  /** Element's own text (direct text nodes), whitespace collapsed. */
  text: string;
  hiddenBy: HiddenBy | null;
}

export interface AttributeValue {
  selector: string;
  name: string;
  value: string;
}

export interface ScriptText {
  selector: string;
  text: string;
}

export interface StorageEntry {
  area: "localStorage" | "sessionStorage";
  key: string;
  value: string;
}

/** A JSON response the page itself requested while loading, or JSON embedded in the HTML. */
export interface RecordedResponse {
  /**
   * Stable across accounts: "GET /api/reports/:id". Ids in the path become
   * `:id`, the query is dropped and GraphQL calls carry their operation name.
   */
  label: string;
  /** Origin of the API when it is not the page's own. */
  origin?: string;
  /** `http` came over the network; `inline` was embedded in the document (`__NEXT_DATA__`, React Server Components, JSON scripts). */
  via: "http" | "inline";
  status: number;
  json: unknown;
}

export interface LoadedScript {
  /** Path of a same-origin script, e.g. "/assets/index-3f2a.js". */
  path: string;
  text: string;
}

export interface SurfaceSnapshot {
  identity: string;
  /** URL requested. */
  url: string;
  /** URL after redirects. */
  finalUrl: string;
  status: number;
  blocks: TextBlock[];
  attributes: AttributeValue[];
  scripts: ScriptText[];
  storage: StorageEntry[];
  /** Selectors from the page's `absentSelectors` expectations that matched, with a text sample. */
  selectorMatches: Array<{ selector: string; text: string }>;
  /** JSON the page received, in order. */
  responses?: RecordedResponse[];
  /** Same-origin scripts the page loaded. */
  loadedScripts?: LoadedScript[];
  /** What a person sees that is not text: chart shapes, bar widths, field values, the addresses of links, images and videos. */
  drawings?: Array<{ selector: string; value: string }>;
  /** Same-origin links on the page, as paths. */
  links?: string[];
  /** Navigation or capture failure. */
  error?: string;
}

/** A JSON value an identity received, or a list of them when `path` runs through an array ("items[].score"). */
export interface FieldRef {
  /** "GET /api/report", or "page data (…)" for JSON embedded in the document. */
  label: string;
  via: RecordedResponse["via"];
  path: string;
  /** Shortened first value, for evidence. */
  sample: string;
  /** The first value itself. */
  raw?: { kind: "number" | "text" | "word" | "url"; value: string | number };
}

/** A field the top tier's page shows, which a lower tier received without its page showing it. */
export interface UnseenField extends FieldRef {
  /** Settled by experiment: changing the value changed the top tier's page and not this one's. */
  confirmed: boolean;
  /** Where the value sits in this tier's page, when it is there but hidden. */
  hidden?: { selector: string; hiddenBy: HiddenBy };
  /** For a list cut short in the browser: items received, and items shown. */
  items?: { received: number; shown: number };
  /** The label of a menu entry, the same for everyone: interface wording, not paid content. */
  menu?: boolean;
}

/** Where the text behind a blur came from. */
export interface VeiledText {
  selector: string;
  text: string;
  hiddenBy: HiddenBy;
  /** `response`: it follows a value the page received. `code`: it is written in the page's own scripts. `unknown`: neither. */
  origin: "response" | "code" | "unknown";
  field?: FieldRef;
  confirmed: boolean;
}

/** How the data an identity received relates to what its page shows. */
export interface IdentityFlow {
  /** Fields the top tier sees and this tier only receives. */
  unseen: UnseenField[];
  veiled: VeiledText[];
  /** Fields the top tier sees that this tier did not receive, or received empty: held back on the server. */
  withheld: FieldRef[];
  /** With nobody more privileged to compare to: fields that reach a page asking for an upgrade, and change nothing on it. */
  unexplained: UnseenField[];
  /** What changes on this page by itself: a carousel, a feed, an entrance animation. Its being hidden at one moment means nothing. */
  moving: { selectors: Set<string>; texts: Set<string> };
}

export interface PageObservation {
  page: PageConfig;
  /** Absolute URL of the page. */
  url: string;
  tiers: string[];
  snapshots: Map<string, SurfaceSnapshot>;
  minTextLength: number;
  /** Per identity, once the page's data has been traced. Absent in drivers that record no responses. */
  flows?: Map<string, IdentityFlow>;
}
