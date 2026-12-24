/// <reference lib="dom" />
/**
 * The function that runs inside the page. It is serialized by the browser
 * driver, so it must be self-contained: no imports, no closures, no helpers
 * defined outside its body.
 */
import type { HiddenBy, SurfaceSnapshot } from "./types.ts";

export type CollectedSurface = Pick<SurfaceSnapshot, "blocks" | "attributes" | "scripts" | "storage" | "selectorMatches"> & Required<Pick<SurfaceSnapshot, "drawings" | "links">>;

export interface CollectArgs {
  absentSelectors: string[];
  maxBlocks: number;
  maxText: number;
}

export function collectSurface(args: CollectArgs): CollectedSurface {
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "TITLE", "META", "LINK"]);
  const clip = (text: string): string => (text.length > args.maxText ? `${text.slice(0, args.maxText)}…` : text);
  const norm = (text: string): string => text.replace(/\s+/g, " ").trim();

  // Short selectors read better; a second element that would get the same one gets its full path.
  const named = new Map<Element, string>();
  const taken = new Set<string>();
  const pathOf = (element: Element, levels: number): string => {
    const parts: string[] = [];
    let node: Element | null = element;
    while (node !== null && parts.length < levels) {
      if (node.id !== "" && /^[A-Za-z][\w-]*$/.test(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      let part = node.tagName.toLowerCase();
      const parent: Element | null = node.parentElement;
      if (parent !== null) {
        const same = Array.from(parent.children).filter((child) => child.tagName === node!.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  };
  const selectorOf = (element: Element): string => {
    let selector = named.get(element);
    if (selector !== undefined) return selector;
    selector = pathOf(element, 5);
    if (taken.has(selector)) selector = pathOf(element, 100);
    taken.add(selector);
    named.set(element, selector);
    return selector;
  };

  const blurPx = (filter: string): number => {
    const match = /blur\(([\d.]+)px\)/.exec(filter);
    return match === null ? 0 : Number(match[1]);
  };
  const alphaOf = (color: string): number => {
    if (color === "transparent") return 0;
    const match = /rgba?\(([^)]+)\)/.exec(color);
    if (match === null) return 1;
    const parts = match[1]!.split(/[ ,/]+/).filter((part) => part.length > 0);
    return parts.length >= 4 ? Number(parts[3]) : 1;
  };

  // Every element, including those inside open shadow roots.
  const everything: Element[] = [];
  // Overlays that development servers add to the page are not the app.
  const DEV_TOOLS = "nextjs-portal, next-route-announcer, vite-error-overlay, vite-plugin-checker-error-overlay, astro-dev-toolbar, nuxt-devtools-frame, vue-devtools";
  const walk = (root: ParentNode): void => {
    for (const element of Array.from(root.querySelectorAll("*"))) {
      if (element.closest(DEV_TOOLS) !== null) continue;
      everything.push(element);
      if (element.shadowRoot !== null) walk(element.shadowRoot);
    }
  };
  if (document.body !== null) walk(document.body);
  const parentOf = (element: Element): Element | null => {
    if (element.parentElement !== null) return element.parentElement;
    const root = element.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };

  // Frosted panels laid over content. A sticky glass header also has a
  // backdrop filter, so a fixed or sticky panel counts only when it covers
  // most of the window.
  const panels: Array<{ element: Element; rect: DOMRect }> = [];
  for (const element of everything) {
    const style = getComputedStyle(element);
    const filter = style.backdropFilter || (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || "";
    if (blurPx(filter) < 2 || style.display === "none" || style.visibility !== "visible" || Number(style.opacity) < 0.1) continue;
    if (style.position === "static" || style.position === "relative") continue;
    const rect = element.getBoundingClientRect();
    const pinned = style.position === "fixed" || style.position === "sticky";
    if (pinned && rect.width * rect.height < innerWidth * innerHeight * 0.6) continue;
    panels.push({ element, rect });
  }
  const underPanel = (element: Element, rect: DOMRect): boolean => {
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return panels.some(
      (panel) =>
        x > panel.rect.left && x < panel.rect.right && y > panel.rect.top && y < panel.rect.bottom && !panel.element.contains(element) && !element.contains(panel.element) &&
        // Painted after the text: later in the document, or lifted above it.
        ((element.compareDocumentPosition(panel.element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 || Number(getComputedStyle(panel.element).zIndex) > 0),
    );
  };

  /** Transparent text that is drawn anyway: a gradient clipped to the letters, or an outline. */
  const painted = (element: Element, style: CSSStyleDeclaration): boolean => {
    if (parseFloat(style.webkitTextStrokeWidth || "0") > 0) return true;
    if (style.webkitTextFillColor !== "" && alphaOf(style.webkitTextFillColor) >= 0.1) return true;
    for (let node: Element | null = element; node !== null; node = parentOf(node)) {
      const own = getComputedStyle(node);
      if ((own.backgroundClip || own.webkitBackgroundClip || "").includes("text")) return own.backgroundImage !== "none" || alphaOf(own.backgroundColor) >= 0.1;
    }
    return false;
  };

  const hiddenBy = (element: Element): HiddenBy | null => {
    const checkable = element as Element & { checkVisibility?: (options: Record<string, boolean>) => boolean };
    const rect = element.getBoundingClientRect();
    for (let node: Element | null = element; node !== null; node = parentOf(node)) {
      const style = getComputedStyle(node);
      if (style.display === "none") return "display";
      if (blurPx(style.filter) >= 2) return "blur";
      if (Number(style.opacity) < 0.1) return "opacity";
      if (node !== element && style.overflow !== "visible" && style.overflow !== "") {
        const box = node.getBoundingClientRect();
        const outside = rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right;
        if (outside || box.width < 2 || box.height < 2) return "clipped";
      }
    }
    if (checkable.checkVisibility !== undefined && !checkable.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true, contentVisibilityAuto: true })) {
      return "visibility";
    }
    const style = getComputedStyle(element);
    if (style.visibility !== "visible") return "visibility";
    if (alphaOf(style.color) < 0.1 && !painted(element, style)) return style.textShadow !== "none" ? "blur" : "transparent-text";
    if (rect.width === 0 || rect.height === 0) return "zero-size";
    if (style.clip !== "auto" && style.clip !== "" && (rect.width <= 1 || rect.height <= 1)) return "clipped";
    if (panels.length > 0 && underPanel(element, rect)) return "backdrop-blur";
    return null;
  };

  const blocks: CollectedSurface["blocks"] = [];
  const attributes: CollectedSurface["attributes"] = [];
  const scripts: CollectedSurface["scripts"] = [];
  const drawings: CollectedSurface["drawings"] = [];
  const links = new Set<string>();
  const DRAWN = new Set(["path", "rect", "circle", "line", "polyline", "polygon", "ellipse"]);
  const SHAPE = ["d", "points", "x", "y", "width", "height", "r", "cx", "cy", "x1", "x2", "y1", "y2", "transform", "stroke-dasharray", "stroke-dashoffset"];
  const LINKED: Record<string, string> = { A: "href", IMG: "src", VIDEO: "src", AUDIO: "src", SOURCE: "src", IFRAME: "src", EMBED: "src" };
  const READABLE = new Set(["aria-label", "aria-valuenow", "aria-valuetext", "title", "alt"]);

  for (const element of everything) {
    if (SKIP.has(element.tagName)) {
      if (element.tagName === "SCRIPT" && !(element as HTMLScriptElement).src) {
        const text = norm(element.textContent ?? "");
        if (text.length > 0) scripts.push({ selector: selectorOf(element), text });
      }
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const isValue = attribute.name === "value" && element.tagName === "INPUT";
      if ((attribute.name.startsWith("data-") || READABLE.has(attribute.name) || isValue) && attribute.value.trim().length > 0) {
        attributes.push({ selector: selectorOf(element), name: attribute.name, value: clip(norm(attribute.value)) });
      }
    }
    if (element.tagName === "A") {
      try {
        const url = new URL((element as HTMLAnchorElement).href);
        // Following a sign-out link would end the very session being checked.
        const label = `${element.textContent ?? ""} ${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`;
        const acts = /\b(?:log|sign)[ -]?out\b|\b(?:delete|remove|unsubscribe|disconnect)\b|로그아웃|탈퇴|삭제|해지|ログアウト|削除|退出|登出/i.test(label);
        if (url.origin === location.origin && !acts) links.add(url.pathname + url.search);
      } catch {
        // Not a navigable address.
      }
    }
    if (drawings.length < args.maxBlocks) {
      const shape = DRAWN.has(element.tagName.toLowerCase()) ? SHAPE.map((name) => element.getAttribute(name) ?? "").join(" ").trim() : "";
      const inline = element.getAttribute("style") ?? "";
      const bar = /(?:width|height|transform|inset|left|stroke-dash\w*|--[\w-]+)\s*:\s*[^;]*\d/.test(inline) ? inline : "";
      const typed = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLProgressElement || element instanceof HTMLMeterElement ? String(element.value) : "";
      let painted = "";
      if (element instanceof HTMLCanvasElement) {
        try {
          painted = element.toDataURL("image/webp", 0.1);
        } catch {
          // A canvas holding cross-origin pixels cannot be read.
        }
      }
      const linked = LINKED[element.tagName];
      const address = linked === undefined ? "" : (element.getAttribute(linked) ?? "");
      const drawn = [shape, bar, typed, painted, address.startsWith("data:") ? "" : address].filter((part) => part !== "").join(" ");
      const shown = element.tagName === "SOURCE" && element.parentElement !== null ? element.parentElement : element;
      if (drawn !== "" && hiddenBy(shown) === null) {
        // A digest is enough to notice a change in something long.
        let digest = 0;
        if (drawn.length > args.maxText) for (let i = 0; i < drawn.length; i += 1) digest = (Math.imul(digest, 31) + drawn.charCodeAt(i)) | 0;
        drawings.push({ selector: selectorOf(element), value: drawn.length > args.maxText ? `#${digest}` : drawn });
      }
    }
    if (blocks.length >= args.maxBlocks) continue;
    let own = "";
    for (const child of Array.from(element.childNodes)) if (child.nodeType === 3) own += ` ${child.textContent ?? ""}`;
    own = norm(own);
    if (own.length === 0) continue;
    blocks.push({ selector: selectorOf(element), text: clip(own), hiddenBy: hiddenBy(element) });
  }
  for (const script of Array.from(document.querySelectorAll("head script:not([src])"))) {
    const text = norm(script.textContent ?? "");
    if (text.length > 0) scripts.push({ selector: selectorOf(script), text });
  }

  const storage: CollectedSurface["storage"] = [];
  for (const area of ["localStorage", "sessionStorage"] as const) {
    try {
      const store = window[area];
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key !== null) storage.push({ area, key, value: clip(store.getItem(key) ?? "") });
      }
    } catch {
      // Storage can be blocked for the origin; nothing to record.
    }
  }

  const selectorMatches: CollectedSurface["selectorMatches"] = [];
  for (const selector of args.absentSelectors) {
    try {
      const found = document.querySelector(selector);
      if (found !== null) selectorMatches.push({ selector, text: clip(norm(found.textContent ?? "")) });
    } catch {
      selectorMatches.push({ selector, text: "(invalid selector)" });
    }
  }

  return { blocks, attributes, scripts, storage, selectorMatches, drawings, links: [...links] };
}
