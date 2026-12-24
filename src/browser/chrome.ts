/**
 * Find a Chromium-family browser on this machine and talk to it over the
 * Chrome DevTools Protocol. No dependency and no download: almost every
 * developer machine and every GitHub-hosted runner already has Chrome, Edge
 * or a Chromium that Playwright or Puppeteer fetched earlier.
 *
 * The protocol runs over a pipe (`--remote-debugging-pipe`, file descriptors
 * 3 and 4) instead of a TCP port, so nothing else on the machine can attach
 * to the browser while a signed-in session is open in it.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

export const BROWSER_MISSING = [
  "this needs Chrome, Edge or Chromium, and none was found.",
  "  Install Chrome (https://www.google.com/chrome), or let Playwright download one:",
  "    npx playwright install chromium",
  "  A browser somewhere else? Set EVERSHIELD_CHROMIUM_PATH to its executable.",
].join("\n");

export class BrowserMissingError extends Error {
  constructor() {
    super(BROWSER_MISSING);
  }
}

/** Newest first: `chromium-1243` before `chromium-1200`. */
function versioned(join: typeof path.join, root: string, prefix: string, tails: string[]): string[] {
  try {
    return readdirSync(root)
      .filter((name) => name.startsWith(prefix))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
      .flatMap((name) => tails.map((tail) => join(root, name, tail)));
  } catch {
    return [];
  }
}

export function browserCandidates(given: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  // Windows spells it "ProgramFiles"; process.env forgives the case, a copy of it does not.
  const env = platform === "win32" ? Object.fromEntries(Object.entries(given).map(([name, value]) => [name.toUpperCase(), value])) : given;
  // Paths are written the way the system asked about writes them, not the one this runs on.
  const { join } = platform === "win32" ? path.win32 : path.posix;
  const home = homedir();
  const out: string[] = [];
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((root): root is string => root !== undefined && root !== "");
    for (const tail of ["Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe", "Chromium\\Application\\chrome.exe", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"]) {
      for (const root of roots) out.push(join(root, tail));
    }
  } else if (platform === "darwin") {
    for (const app of ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser", "Google Chrome Canary"]) {
      for (const root of ["/Applications", join(home, "Applications")]) out.push(`${root}/${app}.app/Contents/MacOS/${app}`);
    }
  } else {
    const names = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge-stable", "microsoft-edge", "brave-browser"];
    const dirs = (env.PATH ?? "").split(":").filter((dir) => dir.startsWith("/"));
    for (const name of names) for (const dir of dirs) out.push(join(dir, name));
  }

  const playwright =
    env.PLAYWRIGHT_BROWSERS_PATH !== undefined && env.PLAYWRIGHT_BROWSERS_PATH !== "0" && env.PLAYWRIGHT_BROWSERS_PATH !== ""
      ? env.PLAYWRIGHT_BROWSERS_PATH
      : platform === "win32"
        ? join(env.LOCALAPPDATA ?? home, "ms-playwright")
        : platform === "darwin"
          ? join(home, "Library/Caches/ms-playwright")
          : join(env.XDG_CACHE_HOME ?? join(home, ".cache"), "ms-playwright");
  const macApp = (name: string) => `${name}.app/Contents/MacOS/${name}`;
  const tails =
    platform === "win32"
      ? ["chrome-win64/chrome.exe", "chrome-win/chrome.exe"]
      : platform === "darwin"
        ? ["chrome-mac-arm64", "chrome-mac-x64", "chrome-mac"].flatMap((dir) => [`${dir}/${macApp("Google Chrome for Testing")}`, `${dir}/${macApp("Chromium")}`])
        : ["chrome-linux64/chrome", "chrome-linux/chrome"];
  out.push(...versioned(join, playwright, "chromium-", tails));
  const puppeteerTails =
    platform === "win32" ? ["chrome-win64/chrome.exe"] : platform === "darwin" ? ["chrome-mac-arm64", "chrome-mac-x64"].map((dir) => `${dir}/${macApp("Google Chrome for Testing")}`) : ["chrome-linux64/chrome"];
  out.push(...versioned(join, join(env.PUPPETEER_CACHE_DIR ?? join(home, ".cache/puppeteer"), "chrome"), "", puppeteerTails));
  return out;
}

/** Path of the browser to use, or an error that says how to get one. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env): string {
  const chosen = env.EVERSHIELD_CHROMIUM_PATH;
  if (chosen !== undefined && chosen !== "") {
    if (!existsSync(chosen)) throw new Error(`EVERSHIELD_CHROMIUM_PATH points at ${chosen}, which does not exist`);
    return chosen;
  }
  const found = browserCandidates(env).find((candidate) => existsSync(candidate));
  if (found === undefined) throw new BrowserMissingError();
  return found;
}

export type CdpParams = Record<string, unknown>;
export type CdpHandler = (params: any, sessionId: string | undefined) => void;

/** One protocol connection. Messages are JSON separated by a NUL byte. */
export class Cdp {
  #next = 1;
  #pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; method: string }>();
  #handlers = new Map<string, Set<CdpHandler>>();
  #writer: Writable;
  #closed: string | undefined;

  constructor(writer: Writable, reader: Readable) {
    this.#writer = writer;
    let chunks: Buffer[] = [];
    reader.on("data", (chunk: Buffer) => {
      let start = 0;
      for (let end = chunk.indexOf(0, start); end !== -1; end = chunk.indexOf(0, start)) {
        chunks.push(chunk.subarray(start, end));
        this.#receive(Buffer.concat(chunks).toString("utf8"));
        chunks = [];
        start = end + 1;
      }
      if (start < chunk.length) chunks.push(chunk.subarray(start));
    });
    const gone = () => this.close("the browser closed the connection");
    reader.on("close", gone);
    reader.on("error", gone);
    writer.on("error", gone);
  }

  #receive(text: string): void {
    const message = JSON.parse(text) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown; sessionId?: string };
    if (message.id !== undefined) {
      const waiting = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error !== undefined) waiting?.reject(new Error(`${waiting.method}: ${message.error.message}`));
      else waiting?.resolve(message.result);
      return;
    }
    if (message.method !== undefined) for (const handler of this.#handlers.get(message.method) ?? []) handler(message.params, message.sessionId);
  }

  send<T = any>(method: string, params: CdpParams = {}, sessionId?: string): Promise<T> {
    if (this.#closed !== undefined) return Promise.reject(new Error(this.#closed));
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, method });
      this.#writer.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    });
  }

  on(method: string, handler: CdpHandler): () => void {
    const handlers = this.#handlers.get(method) ?? new Set();
    handlers.add(handler);
    this.#handlers.set(method, handlers);
    return () => handlers.delete(handler);
  }

  close(reason = "the browser was closed"): void {
    if (this.#closed !== undefined) return;
    this.#closed = reason;
    for (const waiting of this.#pending.values()) waiting.reject(new Error(reason));
    this.#pending.clear();
  }
}

export interface LaunchOptions {
  env?: NodeJS.ProcessEnv;
  /** Show the window (for `evershield login`). */
  headed?: boolean;
  /** Keep the browser profile here instead of a throwaway directory. */
  profileDir?: string;
  startUrl?: string;
}

export interface Browser {
  cdp: Cdp;
  /** Resolves when the browser process has exited. */
  exited: Promise<void>;
  close(): Promise<void>;
}

const FLAGS = [
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-extensions",
  "--disable-sync",
  "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication",
  "--metrics-recording-only",
  "--no-pings",
  "--password-store=basic",
  "--use-mock-keychain",
  "--mute-audio",
];

async function start(executable: string, options: LaunchOptions, sandbox: boolean): Promise<Browser> {
  const temporary = options.profileDir === undefined;
  const profile = options.profileDir ?? (await mkdtemp(path.join(tmpdir(), "evershield-browser-")));
  if (!temporary) await mkdir(profile, { recursive: true, mode: 0o700 });
  const args = [
    ...FLAGS,
    `--user-data-dir=${profile}`,
    ...(options.headed === true ? [] : ["--headless=new", "--hide-scrollbars"]),
    ...(sandbox ? [] : ["--no-sandbox"]),
    options.startUrl ?? "about:blank",
  ];
  const child: ChildProcess = spawn(executable, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], env: options.env ?? process.env, windowsHide: options.headed !== true });
  let stderr = "";
  child.stderr!.on("data", (chunk: Buffer) => {
    if (stderr.length < 8000) stderr += chunk.toString("utf8");
  });
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  const cdp = new Cdp(child.stdio[3] as Writable, child.stdio[4] as Readable);
  void exited.then(() => cdp.close());

  // Interrupted runs clean up too: the browser ends with its pipe, the directory here.
  const leftover = (): void => rmSync(profile, { recursive: true, force: true });
  if (temporary) process.once("exit", leftover);
  const cleanup = async () => {
    process.off("exit", leftover);
    if (temporary) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  };
  const close = async () => {
    await Promise.race([cdp.send("Browser.close").catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
    cdp.close();
    await cleanup();
  };

  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      cdp.send("Browser.getVersion"),
      exited.then(() => {
        throw new Error("exited");
      }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), 30_000);
      }),
    ]);
  } catch {
    child.kill("SIGKILL");
    await exited;
    await cleanup();
    const reason = stderr.split("\n").find((line) => /sandbox|error|cannot|failed/i.test(line)) ?? stderr.split("\n")[0] ?? "";
    throw Object.assign(new Error(`${executable} did not start${reason === "" ? "" : `: ${reason.trim().slice(0, 300)}`}`), { sandboxed: /sandbox/i.test(stderr) });
  } finally {
    clearTimeout(timer);
  }
  return { cdp, exited, close };
}

/**
 * Start the browser. Chrome's sandbox stays on; it is only dropped where it
 * cannot work (running as root in a container, or a kernel that forbids it),
 * and then only for pages the operator owns.
 */
export async function launchBrowser(options: LaunchOptions = {}): Promise<Browser> {
  const executable = findBrowser(options.env);
  const root = process.getuid?.() === 0;
  try {
    return await start(executable, options, !root);
  } catch (error) {
    if (root || (error as { sandboxed?: boolean }).sandboxed !== true) throw error;
    return start(executable, options, false);
  }
}
