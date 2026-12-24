/**
 * Work out what each JSON value does on the page.
 *
 * Reading alone cannot tell a leak from a coincidence: a "3" in a response
 * and a "3" on the page may have nothing to do with each other, and a value
 * can be drawn as a bar with no text at all. So the page is loaded again
 * from its own recording with values changed, and the two renderings are
 * compared. A value is *shown* when changing it changes what a person sees.
 *
 *   changes Pro's page, changes free's page       → shared, fine
 *   changes Pro's page, not free's, free holds it → free was sent Pro's data
 *   changes the text behind a blur                → the blur covers real data
 *   changes nothing behind the blur               → the blur covers a stand-in
 *
 * The idea of testing a response field by removing it comes from EDEFuzz
 * (Pan et al., ICSE 2024). What is new here is asking it as two accounts.
 */
import type { CaptureRequest, ReplayOptions, SurfaceDriver } from "./driver.ts";
import { isDataScript } from "./record.ts";
import type { FieldRef, HiddenBy, IdentityFlow, RecordedResponse, SurfaceSnapshot, TextBlock, UnseenField, VeiledText } from "./types.ts";
import { altered, distinctive, type Field, type FieldValue, fieldsOf, PageText, PLACEHOLDER, sampleOf, UPSELL } from "./values.ts";

const VEILS = new Set<HiddenBy>(["blur", "backdrop-blur", "transparent-text"]);
const MAX_REPLAYS = 30;
const MAX_LISTED = 40;

/** Which values of a field to change. `undefined` means all of them. */
interface Edit {
  field: Field;
  only?: (value: FieldValue) => boolean;
}

type Outcome = "same" | "changed" | "broken" | "unknown";

type View = Map<string, string>;

/** What the page shows, keyed by where. */
function visibleView(snapshot: SurfaceSnapshot): View {
  const view: View = new Map();
  const add = (key: string, value: string): void => void view.set(key, view.has(key) ? `${view.get(key)}\n${value}` : value);
  for (const block of snapshot.blocks) if (block.hiddenBy === null) add(`text ${block.selector}`, block.text);
  for (const drawing of snapshot.drawings ?? []) add(`drawn ${drawing.selector}`, drawing.value);
  for (const attribute of snapshot.attributes) if (attribute.name.startsWith("aria-value")) add(`${attribute.name} ${attribute.selector}`, attribute.value);
  return view;
}

function veiledView(snapshot: SurfaceSnapshot): View {
  const view: View = new Map();
  for (const block of snapshot.blocks) if (block.hiddenBy !== null && VEILS.has(block.hiddenBy)) view.set(block.selector, `${view.get(block.selector) ?? ""}${block.text}`);
  return view;
}

function differences(before: View, after: View): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].filter((key) => before.get(key) !== after.get(key));
}

function applyEdits(edits: readonly Edit[]): (response: RecordedResponse) => unknown {
  const byKey = new Map(edits.map((edit) => [edit.field.key, edit]));
  return (response) => {
    if (response.via !== "http") return response.json;
    let touched = false;
    const visit = (node: unknown, path: string, at: number[]): unknown => {
      if (Array.isArray(node)) return node.map((item, index) => visit(item, `${path}[]`, [...at, index]));
      if (typeof node === "object" && node !== null) return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, visit(child, path === "" ? key : `${path}.${key}`, at)]));
      if (typeof node !== "string" && typeof node !== "number") return node;
      const edit = byKey.get(`${response.label}\n${path === "" ? "$" : path}`) ?? byKey.get(`${response.label}\n${path}`);
      if (edit === undefined || (edit.only !== undefined && !edit.only({ value: node, at }))) return node;
      touched = true;
      return altered(node);
    };
    const next = visit(response.json, "", []);
    return touched ? next : response.json;
  };
}

/** One identity's page, and the experiments run on it. */
class Lab {
  replays = 0;
  readonly snapshot: SurfaceSnapshot;
  readonly fields: Map<string, Field>;
  readonly shown: PageText;
  #driver: SurfaceDriver;
  #request: CaptureRequest;
  #control: { visible: View; veiled: View } | undefined;
  #volatile = new Set<string>();
  #usable: boolean | undefined;
  #options: ReplayOptions = {};
  #settled = false;
  #first: SurfaceSnapshot | undefined;
  #later: SurfaceSnapshot | undefined;

  constructor(driver: SurfaceDriver, request: CaptureRequest, snapshot: SurfaceSnapshot) {
    this.#driver = driver;
    this.#request = request;
    this.snapshot = snapshot;
    this.fields = fieldsOf(snapshot.responses ?? []);
    this.shown = PageText.visible(snapshot);
  }

  /** Whether replaying the page unchanged gives the same page, which every experiment rests on. */
  async ready(): Promise<boolean> {
    if (this.#usable !== undefined) return this.#usable;
    if (this.#driver.replay === undefined) return (this.#usable = false);
    for (const options of [{}, { freshDocument: true }]) {
      this.replays += 1;
      const again = await this.#driver.replay(this.#request, this.snapshot, (response) => response.json, options);
      if (again.error !== undefined) continue;
      this.#first = again;
      const first = visibleView(this.snapshot);
      const second = visibleView(again);
      const moved = differences(first, second);
      if (moved.length > Math.max(2, first.size * 0.3)) continue;
      // Clocks, tickers and random order differ between two identical loads.
      const veiled = veiledView(again);
      this.#volatile = new Set([...moved, ...differences(veiledView(this.snapshot), veiled).map((key) => `veiled ${key}`)]);
      this.#control = { visible: second, veiled };
      this.#options = options;
      return (this.#usable = true);
    }
    return (this.#usable = false);
  }

  /**
   * Look at the unchanged page once more, a little later than before. What
   * differs moves by itself, and anything concluded from it has to go.
   */
  async settle(): Promise<void> {
    if (this.#settled || !(await this.ready())) return;
    this.#settled = true;
    this.replays += 1;
    const later = await this.#driver.replay!(this.#request, this.snapshot, (response) => response.json, { ...this.#options, linger: 1200 });
    if (later.error !== undefined) return;
    for (const key of differences(this.#control!.visible, visibleView(later))) this.#volatile.add(key);
    for (const key of differences(this.#control!.veiled, veiledView(later))) this.#volatile.add(`veiled ${key}`);
    this.#later = later;
  }

  /** Whether any of these places keeps still while the page is left alone. */
  steady(places: readonly string[]): boolean {
    return places.some((place) => !this.#volatile.has(place));
  }

  /** Texts and places that were hidden in one look at the unchanged page and visible in another. */
  moving(): { selectors: Set<string>; texts: Set<string> } {
    const selectors = new Set<string>();
    const texts = new Set<string>();
    const looks = [this.snapshot, ...(this.#first === undefined ? [] : [this.#first]), ...(this.#later === undefined ? [] : [this.#later])];
    const sometimes = (pick: (block: TextBlock) => string, out: Set<string>): void => {
      const visible = looks.map((look) => new Set(look.blocks.filter((block) => block.hiddenBy === null).map(pick)));
      for (const key of new Set(visible.flatMap((set) => [...set]))) if (!visible.every((set) => set.has(key))) out.add(key);
    };
    sometimes((block) => block.selector, selectors);
    sometimes((block) => block.text, texts);
    return { selectors, texts };
  }

  async try(edits: readonly Edit[]): Promise<{ visible: Outcome; after?: SurfaceSnapshot; changed: string[]; veiled: string[] }> {
    if (!(await this.ready()) || this.replays >= MAX_REPLAYS) return { visible: "unknown", changed: [], veiled: [] };
    this.replays += 1;
    const after = await this.#driver.replay!(this.#request, this.snapshot, applyEdits(edits), this.#options);
    if (after.error !== undefined) return { visible: "broken", changed: [], veiled: [] };
    const view = visibleView(after);
    const changed = differences(this.#control!.visible, view).filter((key) => !this.#volatile.has(key));
    const veiled = differences(this.#control!.veiled, veiledView(after)).filter((key) => !this.#volatile.has(`veiled ${key}`));
    // An app that threw on the new value shows an error page: that says nothing about the value.
    const broken = this.#control!.visible.size >= 4 && view.size < this.#control!.visible.size * 0.4;
    return { visible: broken ? "broken" : changed.length > 0 ? "changed" : "same", after, changed, veiled };
  }

  /** The edits that change what a person sees. Those the budget did not reach are in `unsettled`. */
  async shownBy(edits: readonly Edit[]): Promise<{ shown: Set<Edit>; unsettled: Set<Edit> }> {
    const shown = new Set<Edit>();
    const places = new Map<Edit, string[]>();
    const unsettled = new Set<Edit>();
    const split = async (group: readonly Edit[]): Promise<void> => {
      if (group.length === 0) return;
      const result = await this.try(group);
      if (result.visible === "same") return;
      if (result.visible === "unknown") {
        for (const edit of group) unsettled.add(edit);
        return;
      }
      if (group.length === 1) {
        (result.visible === "changed" ? shown : unsettled).add(group[0]!);
        places.set(group[0]!, result.changed);
        return;
      }
      if (result.visible === "changed" && result.after !== undefined) {
        // Values that can be read off the changed page need no experiment of their own.
        const lines = new Set(result.changed.filter((key) => key.startsWith("text ")).map((key) => key.slice(5)));
        const changedText = new PageText(result.after.blocks.filter((block) => block.hiddenBy === null && lines.has(block.selector)).map((block) => block.text));
        const read = group.filter((edit) =>
          edit.field.values.filter((value) => edit.only?.(value) !== false).slice(0, 20).some((value) => {
            const next = altered(value.value);
            return edit.field.kind !== "url" && !this.shown.shows(edit.field.kind, next) && changedText.shows(edit.field.kind, next);
          }),
        );
        if (read.length > 0) {
          for (const edit of read) shown.add(edit);
          await split(group.filter((edit) => !read.includes(edit)));
          return;
        }
      }
      const middle = Math.ceil(group.length / 2);
      await split(group.slice(0, middle));
      await split(group.slice(middle));
    };
    // Bare words may be looked up in a table and break the page: keep them away from the rest.
    await split(edits.filter((edit) => edit.field.kind !== "word"));
    await split(edits.filter((edit) => edit.field.kind === "word"));
    // A change that was not read off the page has to survive a second look at the unchanged page.
    if (places.size > 0) {
      await this.settle();
      for (const [edit, changed] of places) {
        if (!shown.has(edit) || this.steady(changed)) continue;
        shown.delete(edit);
        unsettled.add(edit);
      }
    }
    return { shown, unsettled };
  }

  printed(field: Field): boolean {
    return field.values.some((value) => this.shown.shows(field.kind, value.value));
  }
}

const refOf = (field: Field): FieldRef => ({
  label: field.label,
  via: field.via,
  path: field.path,
  sample: sampleOf(field),
  ...(field.values[0] === undefined ? {} : { raw: { kind: field.kind, value: field.values[0].value } }),
});

/** Where in this tier's page a value sits out of sight. */
function hiddenPlace(snapshot: SurfaceSnapshot, field: Field): UnseenField["hidden"] {
  if (field.kind === "word") return undefined;
  for (const block of snapshot.blocks) {
    if (block.hiddenBy === null) continue;
    const text = new PageText([block.text]);
    if (field.values.slice(0, 50).some((value) => text.shows(field.kind, value.value))) return { selector: block.selector, hiddenBy: block.hiddenBy };
  }
  return undefined;
}

/** Lists the top tier's page shows further down than this tier's does, though this tier received them all. */
function cutLists(top: Lab, lower: Lab): Array<{ field: Field; items: { received: number; shown: number }; topEdit: Edit; lowerEdit: Edit }> {
  const out: ReturnType<typeof cutLists> = [];
  const lists = new Set<string>();
  for (const field of lower.fields.values()) {
    const list = `${field.label}\n${field.path.slice(0, field.path.indexOf("[]"))}`;
    if (field.via !== "http" || !field.path.includes("[]") || field.kind !== "text" || lists.has(list)) continue;
    const topField = top.fields.get(field.key);
    if (topField === undefined) continue;
    const last = (lab: Lab, of: Field): number => Math.max(-1, ...of.values.filter((value) => distinctive(of.kind, value.value) && lab.shown.shows(of.kind, value.value)).map((value) => value.at[0] ?? 0));
    const shownTo = last(lower, field);
    const topTo = last(top, topField);
    const received = Math.max(...field.values.map((value) => value.at[0] ?? 0)) + 1;
    // Shown entirely, or to nobody, or not at all here (that is the ordinary case, handled field by field).
    if (shownTo < 0 || shownTo + 1 >= received || topTo <= shownTo) continue;
    const beyond = (value: FieldValue): boolean => (value.at[0] ?? 0) > shownTo;
    if (field.values.some((value) => beyond(value) && lower.shown.shows(field.kind, value.value))) continue;
    lists.add(list);
    out.push({ field, items: { received, shown: shownTo + 1 }, topEdit: { field: topField, only: beyond }, lowerEdit: { field, only: beyond } });
  }
  return out;
}

async function compare(top: Lab, lower: Lab): Promise<Pick<IdentityFlow, "unseen" | "withheld">> {
  const unseen: UnseenField[] = [];
  const withheld: FieldRef[] = [];
  const pairs: Array<{ top: Edit; lower: Edit; printed: boolean }> = [];

  const topPrints = [...top.fields.values()].filter((field) => field.values.some((value) => distinctive(field.kind, value.value) && top.shown.shows(field.kind, value.value)));
  for (const field of topPrints) if (!lower.fields.has(field.key)) withheld.push(refOf(field));

  for (const field of lower.fields.values()) {
    const topField = top.fields.get(field.key);
    if (topField === undefined) continue;
    // Plainly on this tier's page already.
    if (field.values.some((value) => distinctive(field.kind, value.value) && lower.shown.shows(field.kind, value.value))) continue;
    pairs.push({ top: { field: topField }, lower: { field }, printed: top.printed(topField) });
  }
  const cuts = cutLists(top, lower);

  // Page data embedded in the document has no request to replay: go by what is printed.
  for (const pair of pairs) {
    const field = pair.lower.field;
    if (field.via === "http" || !pair.printed || lower.printed(field)) continue;
    if (!field.values.some((value) => distinctive(field.kind, value.value)) || !pair.top.field.values.some((value) => distinctive(field.kind, value.value) && top.shown.shows(field.kind, value.value))) continue;
    unseen.push({ ...refOf(field), confirmed: false });
  }

  const http = pairs.filter((pair) => pair.lower.field.via === "http");
  if ((http.length > 0 || cuts.length > 0) && (await top.ready()) && (await lower.ready())) {
    // First what moves the top tier's page, likeliest first, then whether it moves this one's.
    const ordered = [...http].sort((a, b) => Number(b.printed) - Number(a.printed));
    const topEdits = new Map(ordered.map((pair) => [pair.top, pair.lower]));
    const drives = await top.shownBy([...topEdits.keys()]);
    const suspects = [...drives.shown].map((edit) => topEdits.get(edit)!);
    const here = await lower.shownBy(suspects);
    for (const edit of suspects) if (!here.shown.has(edit) && !here.unsettled.has(edit)) unseen.push({ ...refOf(edit.field), confirmed: true });
    const fresh = cuts.filter((cut) => !unseen.some((field) => field.label === cut.field.label && field.path === cut.field.path));
    const cutDrives = await top.shownBy(fresh.map((cut) => cut.topEdit));
    const cutSuspects = fresh.filter((cut) => cutDrives.shown.has(cut.topEdit));
    const cutHere = await lower.shownBy(cutSuspects.map((cut) => cut.lowerEdit));
    for (const cut of cutSuspects) {
      if (cutHere.shown.has(cut.lowerEdit) || cutHere.unsettled.has(cut.lowerEdit)) continue;
      unseen.push({ ...refOf({ ...cut.field, values: cut.field.values.filter(cut.lowerEdit.only!) }), confirmed: true, items: cut.items });
    }
  } else {
    for (const pair of http) {
      const { field } = pair.lower;
      const sure = field.values.some((value) => distinctive(field.kind, value.value)) && pair.top.field.values.some((value) => distinctive(field.kind, value.value) && top.shown.shows(field.kind, value.value));
      if (sure && pair.printed && !lower.printed(field)) unseen.push({ ...refOf(field), confirmed: false });
    }
  }

  // The same long text under another name: a list endpoint that carries every article's body, say.
  const known = new Set(unseen.map((field) => `${field.label}\n${field.path}`));
  const elsewhere: Edit[] = [];
  const topText = top.shown.text;
  for (const field of lower.fields.values()) {
    if (field.kind !== "text" || known.has(field.key) || lower.printed(field)) continue;
    if (field.values.some((value) => String(value.value).length >= 20 && distinctive("text", value.value) && new PageText([topText]).shows("text", value.value))) elsewhere.push({ field });
  }
  if (elsewhere.length > 0) {
    const here = await lower.shownBy(elsewhere);
    for (const edit of elsewhere) if (!here.shown.has(edit)) unseen.push({ ...refOf(edit.field), confirmed: edit.field.via === "http" && !here.unsettled.has(edit) });
  }

  for (const field of unseen) {
    const source = lower.fields.get(`${field.label}\n${field.path === "$" ? "" : field.path}`);
    if (source?.menu === true && field.items === undefined) field.menu = true;
    const place = source === undefined || field.items !== undefined ? undefined : hiddenPlace(lower.snapshot, source);
    if (place !== undefined) field.hidden = place;
  }
  return { unseen: unseen.slice(0, MAX_LISTED), withheld: withheld.slice(0, MAX_LISTED) };
}

/** Text as it may be written in a bundle: raw, or with non-ASCII characters escaped. */
export function inCode(code: string, text: string): boolean {
  if (code.includes(text)) return true;
  if (!/[^\x00-\x7f]/.test(text)) return false;
  const escaped = text.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return code.includes(escaped) || code.toLowerCase().includes(escaped.toLowerCase());
}

/** Code this page runs: files, and inline scripts that are not data. */
export function codeOf(snapshot: SurfaceSnapshot): Array<{ path: string; text: string }> {
  return [...(snapshot.loadedScripts ?? []), ...snapshot.scripts.filter((script) => !isDataScript(script.text)).map((script) => ({ path: `inline ${script.selector}`, text: script.text }))];
}

async function traceVeils(lab: Lab): Promise<VeiledText[]> {
  const blocks = lab.snapshot.blocks.filter((block) => block.hiddenBy !== null && VEILS.has(block.hiddenBy) && /[\p{L}\p{N}]/u.test(block.text) && !PLACEHOLDER.test(block.text)).slice(0, 60);
  if (blocks.length === 0) return [];
  // An entrance animation leaves its blur behind if you wait.
  await lab.settle();
  const passing = lab.moving().selectors;
  const fields = [...lab.fields.values()];
  const matches = new Map(
    blocks.map((block) => {
      const text = new PageText([block.text]);
      return [block, fields.filter((field) => field.values.some((value) => text.shows(field.kind, value.value)))] as const;
    }),
  );
  const likely = [...new Set([...matches.values()].flat())].filter((field) => field.via === "http");
  const moved = new Map<string, Field | undefined>();
  let settled = false;
  if (fields.some((field) => field.via === "http") && (await lab.ready())) {
    // Everything that could be the source at once; the changed text then names its own.
    const suspects = likely.length > 0 ? likely : fields.filter((field) => field.via === "http" && field.kind !== "word");
    const result = await lab.try(suspects.map((field) => ({ field })));
    settled = result.visible !== "unknown" && result.visible !== "broken";
    if (settled) {
      const after = new Map((result.after?.blocks ?? []).map((block) => [block.selector, block.text]));
      for (const selector of result.veiled) {
        const text = new PageText([after.get(selector) ?? ""]);
        moved.set(selector, suspects.find((field) => field.values.some((value) => text.shows(field.kind, altered(value.value)))) ?? suspects[0]);
      }
    }
  }
  const scripts = codeOf(lab.snapshot);
  return blocks.filter((block) => !passing.has(block.selector)).map((block): VeiledText => {
    const base = { selector: block.selector, text: block.text, hiddenBy: block.hiddenBy! };
    const field = moved.get(block.selector);
    if (field !== undefined) return { ...base, origin: "response", field: refOf(field), confirmed: true };
    const embedded = (matches.get(block) ?? []).find((candidate) => candidate.via === "inline" && candidate.values.some((value) => distinctive(candidate.kind, value.value)));
    if (embedded !== undefined) return { ...base, origin: "response", field: refOf(embedded), confirmed: false };
    // Changing the data left it alone, and the scripts spell it out: it was written by hand.
    if (scripts.some((script) => inCode(script.text, block.text))) return { ...base, origin: "code", confirmed: settled };
    return { ...base, origin: "unknown", confirmed: false };
  });
}

/** Fields that reached a page asking for an upgrade and do nothing visible there. */
async function traceUnexplained(lab: Lab, veiled: readonly VeiledText[]): Promise<UnseenField[]> {
  const asks = lab.snapshot.blocks.some((block) => block.hiddenBy === null && block.text.length < 120 && UPSELL.test(block.text));
  if (!asks) return [];
  const explained = new Set(veiled.flatMap((text) => (text.field === undefined ? [] : [`${text.field.label}\n${text.field.path}`])));
  const plainly = (field: Field, value: FieldValue): boolean => distinctive(field.kind, value.value) && lab.shown.shows(field.kind, value.value);
  const all = [...lab.fields.values()].filter((field) => field.kind !== "word" && !explained.has(field.key));
  const silent = all.filter((field) => field.via === "http" && !field.values.some((value) => plainly(field, value)));
  // The first few of a list on the page, the rest only in the response.
  const cut: Edit[] = [];
  const items = new Map<Field, UnseenField["items"]>();
  for (const field of all) {
    if (field.via !== "http" || field.kind !== "text" || !field.path.includes("[]")) continue;
    const position = (value: FieldValue): number => value.at[0] ?? 0;
    const shown = field.values.filter((value) => plainly(field, value)).map(position);
    const received = Math.max(...field.values.map(position)) + 1;
    const last = Math.max(-1, ...shown);
    if (last < 0 || received - last - 1 < 2) continue;
    items.set(field, { received, shown: last + 1 });
    cut.push({ field, only: (value) => position(value) > last });
  }
  const edits = [...silent.slice(0, 200).map((field): Edit => ({ field })), ...cut];
  if (edits.length === 0) return [];
  const { shown, unsettled } = await lab.shownBy(edits);
  const quiet = edits.filter((edit) => !shown.has(edit) && !unsettled.has(edit));
  return quiet.slice(0, MAX_LISTED).map((edit) => {
    const list = items.get(edit.field);
    return { ...refOf(edit.only === undefined ? edit.field : { ...edit.field, values: edit.field.values.filter(edit.only) }), confirmed: true, ...(list === undefined ? {} : { items: list }) };
  });
}

/** Whether something the top tier sees is in this tier's page out of sight, which the page may only be doing for a moment. */
function hiddenHere(top: SurfaceSnapshot, lower: SurfaceSnapshot): boolean {
  const seen = new Set(top.blocks.filter((block) => block.hiddenBy === null).flatMap((block) => [block.text, block.selector]));
  return lower.blocks.some((block) => block.hiddenBy !== null && (seen.has(block.text) || seen.has(block.selector)));
}

/**
 * Trace one page for every identity that could open it. `requests` holds the
 * capture request each snapshot was made with.
 */
export async function tracePage(
  driver: SurfaceDriver,
  tiers: readonly string[],
  snapshots: ReadonlyMap<string, SurfaceSnapshot>,
  requests: ReadonlyMap<string, CaptureRequest>,
): Promise<{ flows: Map<string, IdentityFlow>; replays: number }> {
  const labs = new Map<string, Lab>();
  for (const tier of tiers) {
    const snapshot = snapshots.get(tier);
    const request = requests.get(tier);
    if (snapshot === undefined || request === undefined || snapshot.error !== undefined || snapshot.status >= 400 || snapshot.responses === undefined) continue;
    labs.set(tier, new Lab(driver, request, snapshot));
  }
  const flows = new Map<string, IdentityFlow>();
  const topName = tiers[tiers.length - 1]!;
  const top = labs.get(topName);
  for (const [tier, lab] of labs) {
    if (tier === topName && tiers.length > 1) continue;
    const samePage = top !== undefined && top !== lab && new URL(top.snapshot.finalUrl).pathname === new URL(lab.snapshot.finalUrl).pathname;
    const { unseen, withheld } = samePage ? await compare(top, lab) : { unseen: [], withheld: [] };
    const veiled = await traceVeils(lab);
    if (samePage && hiddenHere(top.snapshot, lab.snapshot)) await Promise.all([top.settle(), lab.settle()]);
    const moving = lab.moving();
    if (samePage) for (const text of top.moving().texts) moving.texts.add(text);
    const unexplained = top === lab ? await traceUnexplained(lab, veiled) : [];
    flows.set(tier, { unseen, veiled, withheld, unexplained, moving });
  }
  return { flows, replays: [...labs.values()].reduce((sum, lab) => sum + lab.replays, 0) };
}
