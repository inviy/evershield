/**
 * `evershield check`: one command from nothing to an answer.
 *
 * It finds the app running on this machine, opens its pages in the browser
 * that is already installed, as a visitor or as saved sign-ins, and says
 * which data arrives without being shown.
 *
 * The command line only accepts addresses on this machine. Anything deployed
 * has to be named in the project's own config file, so the tool cannot be
 * pointed at a stranger's site in passing.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { type Config, ConfigError } from "./config.ts";
import { rankNames, savedSignIns, signInPath, STATE_DIR } from "./login.ts";
import type { SurfaceConfig, SurfaceIdentityConfig } from "./surface/types.ts";

/** Ports development servers use: Next, Vite, Astro, Angular, Vite preview, and the usual others. */
const DEV_PORTS = [3000, 5173, 4321, 4200, 8080, 8000, 4173, 3001, 5174, 5000, 8081, 1234];
const VISITOR = new Set(["visitor", "anonymous", "guest"]);

export function isLocal(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host) || host.endsWith(".localhost") || host.endsWith(".test");
}

/** "3000", "localhost:3000/report" and "http://localhost:3000" all name the same app. */
export function parseAddress(raw: string): URL {
  const text = /^\d{2,5}(?:\/|$)/.test(raw) ? `http://localhost:${raw}` : /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`"${raw}" is not an address. Try: evershield check http://localhost:3000`);
  }
  if (!isLocal(url)) {
    throw new Error(
      [
        `${url.origin} is not on this computer, and the command line only opens local addresses.`,
        "  To check a deployed app of yours, name it in evershield.config.json and run `evershield check` with no address:",
        `    { "surface": { "baseUrl": "${url.origin}" } }`,
      ].join("\n"),
    );
  }
  return url;
}

async function answers(url: string, timeoutMs: number): Promise<{ html: boolean } | undefined> {
  try {
    const response = await fetch(url, { headers: { accept: "text/html" }, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return { html: response.status < 400 && (response.status >= 300 || /html/.test(response.headers.get("content-type") ?? "")) };
  } catch {
    return undefined;
  }
}

/** Apps answering with HTML on the usual development ports, in order. */
export async function findRunningApps(ports: readonly number[] = DEV_PORTS): Promise<string[]> {
  const found = await Promise.all(ports.map(async (port) => ((await answers(`http://localhost:${port}/`, 1500))?.html === true ? `http://localhost:${port}` : undefined)));
  return found.filter((origin): origin is string => origin !== undefined);
}

export interface StartedApp {
  stop(): Promise<void>;
}

/** Run the app's own start command and wait until the address answers. */
export async function startApp(command: string, url: string, env: NodeJS.ProcessEnv, timeoutMs = 120_000): Promise<StartedApp> {
  if ((await answers(url, 1500)) !== undefined) throw new Error(`something already answers on ${url}; leave out --start to check it, or stop it first`);
  const windows = process.platform === "win32";
  const child = spawn(command, { shell: true, detached: !windows, stdio: ["ignore", "pipe", "pipe"], env });
  let output = "";
  const keep = (chunk: Buffer): void => void (output = `${output}${chunk.toString("utf8")}`.slice(-4000));
  child.stdout!.on("data", keep);
  child.stderr!.on("data", keep);
  let exited = false;
  const exit = new Promise<void>((resolve) => {
    child.once("close", () => {
      exited = true;
      resolve();
    });
  });
  const stop = async (): Promise<void> => {
    if (exited || child.pid === undefined) return;
    if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else {
      const signal = (name: NodeJS.Signals): void => {
        try {
          process.kill(-child.pid!, name);
        } catch {
          // Already gone.
        }
      };
      signal("SIGTERM");
      const timer = setTimeout(() => signal("SIGKILL"), 5000);
      await exit;
      clearTimeout(timer);
    }
  };
  // Interrupted with Ctrl+C, the app must not stay behind.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void stop().then(() => process.exit(130)));
  const deadline = Date.now() + timeoutMs;
  while ((await answers(url, 3000)) === undefined) {
    if (exited || Date.now() > deadline) {
      await stop();
      throw new Error(`\`${command}\` ${exited ? "ended before" : "did not make"} ${url} ${exited ? "answered" : `answer within ${timeoutMs / 1000} s`}. Its last output:\n${output.trimEnd().split("\n").slice(-12).map((line) => `    ${line}`).join("\n")}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { stop };
}

export interface CheckTarget {
  surface: SurfaceConfig;
  /** Other local apps that could have been meant. */
  others: string[];
}

export interface CheckRequest {
  cwd: string;
  address?: string;
  /** Names from `--as`, least privileged first. */
  as?: string[];
  /** Paths from `--page`. */
  pages?: string[];
  config: Config;
  configSource: string | null;
}

function identityFor(name: string, request: CheckRequest): SurfaceIdentityConfig {
  const configured = request.config.surface?.identities[name];
  if (configured !== undefined) return configured;
  const saved = signInPath(request.cwd, name);
  if (existsSync(path.join(saved, "Default"))) return { profile: saved };
  if (VISITOR.has(name)) return {};
  throw new ConfigError(`there is no sign-in called "${name}" yet. Save one with: npx evershield login ${name}`);
}

/** Decide what to open and as whom. */
export async function resolveCheck(request: CheckRequest): Promise<CheckTarget> {
  const configured = request.config.surface;
  let base: URL;
  let others: string[] = [];
  if (request.address !== undefined) base = parseAddress(request.address);
  else if (configured !== undefined) base = new URL(configured.baseUrl);
  else {
    const running = await findRunningApps();
    if (running.length === 0) {
      throw new Error(
        ["found no app running on this computer.", "  Start yours (npm run dev), then run this again,", "  or give its address: npx evershield check http://localhost:3000", "  or let this start it:  npx evershield check --start \"npm run dev\" http://localhost:3000"].join("\n"),
      );
    }
    base = new URL(running[0]!);
    others = running.slice(1);
  }

  let tiers: string[];
  if (request.as !== undefined) tiers = request.as.length === 1 && !VISITOR.has(request.as[0]!) ? ["visitor", ...request.as] : request.as;
  else if (configured !== undefined) tiers = configured.tiers;
  else {
    const saved = savedSignIns(request.cwd);
    const ranked = rankNames(saved);
    if (ranked === undefined) throw new ConfigError(`${STATE_DIR}/ holds the sign-ins ${saved.join(", ")}; say which has less access first: --as ${saved.join(",")}`);
    tiers = ranked.length >= 2 ? ranked : ["visitor", ...ranked];
  }
  const identities = Object.fromEntries(tiers.map((name) => [name, identityFor(name, request)]));
  const start = `${base.pathname}${base.search}`;
  const pages =
    request.pages !== undefined && request.pages.length > 0
      ? request.pages.map((entry) => ({ path: entry.startsWith("/") ? entry : `/${entry}` }))
      : configured !== undefined && (request.address === undefined || start === "/")
        ? configured.pages
        : [{ path: start }];
  return {
    surface: { baseUrl: base.origin, tiers, identities, pages, ...(configured?.timeoutMs === undefined ? {} : { timeoutMs: configured.timeoutMs }), ...(configured?.minTextLength === undefined ? {} : { minTextLength: configured.minTextLength }) },
    others,
  };
}
