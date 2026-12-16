import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import type { DetectedExport, SourceFolder } from "../src/storage/types";

/**
 * The folders exports are imported from: one per kind, mounted read-only where ChatLens
 * runs in a container. They are only ever listed and read.
 */
export type SourceKind = "skype" | "viber" | "gmail";

/** Where each kind's folder is; a kind without one isn't offered. */
export type SourceRoots = Partial<Record<SourceKind, string>>;

/** The file that makes a folder an export of its kind. Gmail has none yet: it isn't read. */
const MARKER: Partial<Record<SourceKind, string>> = {
  skype: "messages.json",
  viber: "viber_export.json",
};
/** An export is the source folder itself, or a folder up to this many levels inside it. */
const MAX_DEPTH = 2;

function findExports(root: string, marker: string): DetectedExport[] {
  const found: DetectedExport[] = [];
  const visit = (dir: string, depth: number) => {
    const file = join(dir, marker);
    try {
      // The file itself, not what a link by its name points at: a link could name any
      // file on the machine, and importing would put it in the library
      const stat = lstatSync(file);
      if (stat.isFile()) {
        const path = relative(root, dir).split(sep).join("/");
        found.push({
          path,
          name: path === "" ? basename(root) : path,
          modifiedAt: stat.mtime.toISOString(),
          sizeBytes: stat.size,
        });
        // An export's own folders (its media) aren't looked into for more exports
        return;
      }
    } catch {
      // No marker here
    }
    if (depth >= MAX_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // Real folders only: a link could lead out of the source folder
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) visit(join(dir, entry.name), depth + 1);
    }
  };
  visit(root, 0);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** What each source folder holds right now. */
export function scanSources(roots: SourceRoots): SourceFolder[] {
  return (["skype", "viber", "gmail"] as const).map((source): SourceFolder => {
    const root = roots[source];
    const marker = MARKER[source];
    const available = !!root && existsSync(root);
    return {
      source,
      configured: !!root,
      available,
      supported: !!marker,
      exports: available && marker ? findExports(resolve(root), marker) : [],
    };
  });
}

/**
 * The folder of an export a request names, or null. A path from a request is never
 * joined to anything: it is only compared with the paths a scan of the source folder
 * finds, so it can't name a place outside it.
 */
export function resolveExport(
  roots: SourceRoots,
  source: string,
  path: string,
): { source: "skype" | "viber"; dir: string; marker: string } | null {
  if (source !== "skype" && source !== "viber") return null;
  const root = roots[source];
  const marker = MARKER[source];
  if (!root || !marker || !existsSync(root)) return null;
  const match = findExports(resolve(root), marker).find((found) => found.path === path);
  if (!match) return null;
  const dir = match.path === "" ? resolve(root) : resolve(root, ...match.path.split("/"));

  // And where it really is must be inside where the source folder really is, whatever
  // links there may be along the way
  try {
    const realRoot = realpathSync(resolve(root));
    const realDir = realpathSync(dir);
    if (realDir !== realRoot && !realDir.startsWith(realRoot + sep)) return null;
  } catch {
    return null;
  }
  return { source, dir, marker };
}
