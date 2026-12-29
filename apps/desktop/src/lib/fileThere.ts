import { api } from "./api";

/** The file that a request would write from the start, whatever it holds now; null for every other request. */
export function wholeFile(tool: string, summary: string): string | null {
  if (tool !== "Write") return null;
  try {
    const path = (JSON.parse(summary) as { file_path?: unknown } | null)?.file_path;
    return typeof path === "string" && path ? path : null;
  } catch {
    return null;
  }
}

/** The core stops a list of a folder somewhere above this: a name that is not on a long one can still be there. */
const SURE = 1000;
const same = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * Whether a file in the folder of the conversation is there already; null when Desk cannot tell.
 * The agent chose the path and the owner has not agreed yet, so nothing outside that folder is looked at: on Windows even
 * a look at `\\host\share` would connect to that computer.
 */
export async function fileThere(path: string, cwd = ""): Promise<boolean | null> {
  const slashes = (text: string) => text.replace(/\\/g, "/");
  const root = slashes(cwd).replace(/\/+$/, "");
  const full = slashes(path);
  if (!/^(\/[^/]|[a-z]:\/)/i.test(`${root}/`)) return null;
  const drive = /^[a-z]:/i.test(root);
  const key = (text: string) => (drive ? text.toLowerCase() : text);
  const inside = key(full).startsWith(`${key(root)}/`) ? full.slice(root.length + 1) : /^(\/|[a-z]:)/i.test(full) ? "" : full.replace(/^(\.\/)+/, "");
  const parts = inside.split("/");
  const name = parts.pop();
  if (!name || [...parts, name].some((part) => !part || part === "." || part === ".." || part.includes(":"))) return null;
  try {
    const names = (await api.projectDir(cwd, parts.join("/"))).map((entry) => entry.replace(/\/$/, "").split("/").pop() ?? "");
    if (names.includes(name)) return true;
    // On most disks "A.ts" is also "a.ts".
    return names.length >= SURE || names.some((entry) => same(entry) === same(name)) ? null : false;
  } catch (error) {
    // No such folder, so no such file. Anything else says nothing about it.
    return /os error [23]\)/.test(String(error)) ? false : null;
  }
}
