/**
 * Sign-ins for `evershield check`.
 *
 * `evershield login pro` opens an ordinary browser window with its own empty
 * profile, and the person signs in there the way they always do: password,
 * Google, magic link. evershield never sees the password and is not attached
 * to the window. The profile directory stays on this machine and later runs
 * open it to look at the app as that account.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { findBrowser } from "./browser/chrome.ts";

export const STATE_DIR = ".evershield";

const NAME = /^[A-Za-z][\w-]{0,40}$/;

/** Usual plan names from least to most privileged. */
const RANK = ["visitor", "anonymous", "guest", "free", "trial", "basic", "starter", "lite", "standard", "member", "user", "plus", "paid", "pro", "premium", "team", "business", "enterprise", "staff", "manager", "admin", "owner"];

export function validName(name: string): boolean {
  return NAME.test(name);
}

export function signInPath(cwd: string, name: string): string {
  return path.join(cwd, STATE_DIR, name);
}

export function savedSignIns(cwd: string): string[] {
  try {
    return readdirSync(path.join(cwd, STATE_DIR), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && validName(entry.name) && existsSync(path.join(cwd, STATE_DIR, entry.name, "Default")))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Order names from least to most privileged, or undefined when a name says nothing about its rank. */
export function rankNames(names: readonly string[]): string[] | undefined {
  const rank = (name: string): number => RANK.indexOf(name.toLowerCase());
  if (names.some((name) => rank(name) < 0)) return undefined;
  return [...names].sort((a, b) => rank(a) - rank(b));
}

/** The directory ignores itself, so a sign-in is never committed by accident. */
export async function prepareStateDir(cwd: string): Promise<void> {
  const dir = path.join(cwd, STATE_DIR);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, ".gitignore"), "# Browser profiles with signed-in sessions. Never commit these.\n*\n");
}

export interface SignInOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Resolves when the person says they are done; closing the window counts too. */
  done: Promise<void>;
}

/** Open the window and wait until the person is finished. */
export async function openSignIn(name: string, url: string, options: SignInOptions): Promise<void> {
  const env = options.env ?? process.env;
  const executable = findBrowser(env);
  await prepareStateDir(options.cwd);
  const profile = signInPath(options.cwd, name);
  if (!existsSync(path.join(profile, "Default"))) {
    await mkdir(path.join(profile, "Default"), { recursive: true, mode: 0o700 });
    // "Continue where you left off" is the setting that makes Chrome keep session cookies on disk.
    await writeFile(path.join(profile, "Default", "Preferences"), JSON.stringify({ session: { restore_on_startup: 1 }, credentials_enable_service: false }));
  }
  const child = spawn(
    executable,
    [
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--password-store=basic",
      "--use-mock-keychain",
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
      "--new-window",
      url,
    ],
    { stdio: "ignore", env },
  );
  let failure: Error | undefined;
  const startedAt = Date.now();
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", (error) => {
      failure = error;
      resolve();
    });
  });
  await Promise.race([exited, options.done]);
  if (failure !== undefined) throw failure;
  if (child.exitCode === null && child.signalCode === null) {
    // Ask politely, so the browser writes its cookies first.
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid)], { stdio: "ignore" });
    else child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
    await exited;
    clearTimeout(timer);
  } else if (Date.now() - startedAt < 1500) {
    throw new Error("the browser window closed right away; if another window with this sign-in is open, close it and try again");
  }
}
