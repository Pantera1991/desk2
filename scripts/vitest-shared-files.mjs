import fs from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", "src-tauri", "dist", "build", ".git"]);
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js"];
const IMPORT_SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;

// Files matching any of these patterns stay strictly isolated:
// - explicit opt-out pragma `@desk-isolated-worker`
// - non-node Vitest environment (`happy-dom`, `jsdom`, etc.)
// - module-graph mocking (`vi.mock`, `vi.doMock`, `vi.unmock`, `vi.resetModules`, `vi.hoisted`)
// - global/process/env mutation (`globalThis.x =`, `Object.defineProperty(globalThis/process/...)`, `vi.stubGlobal`, `process.env.X =`, `vi.stubEnv`, `process.chdir`)
const ISOLATION_REQUIRING_RE = new RegExp(
  [
    String.raw`@desk-isolated-worker\b`,
    String.raw`@vitest-environment\s+(?!node\b)`,
    String.raw`\bvi\.(?:mock|doMock|unmock|doUnmock|resetModules|hoisted)\b`,
    String.raw`\b(?:globalThis|global)\b[^;=\n]*(?:\.\w+|\[[^\]]+\])\s*=[^=]`,
    String.raw`\bObject\.(?:defineProperty|assign)\(\s*(?:globalThis|global|process|navigator|window|document)\b`,
    String.raw`\bReflect\.(?:set|defineProperty|deleteProperty)\(\s*(?:globalThis|global|process|navigator|window|document)\b`,
    String.raw`\bvi\.stubGlobal\b`,
    String.raw`\bdelete\s+\(?\s*(?:globalThis|global)\b`,
    String.raw`\bprocess\.env(?:\.\w+|\[[^\]]+\])\s*=`,
    String.raw`\bdelete\s+process\.env\b`,
    String.raw`\bvi\.stubEnv\b`,
    String.raw`\bprocess\.chdir\b`,
  ].join("|"),
);

function isFile(filePath) {
  try {
    return fs.statSync(filePath, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

function collectTestFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectTestFiles(full, out);
    else if (TEST_FILE_RE.test(entry.name)) out.push(full);
  }
  return out;
}

function resolveLocal(fromFile, specifier, aliases) {
  let base = null;
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    const alias = aliases.find(
      ({ find }) => specifier === find || specifier.startsWith(`${find}/`),
    );
    if (!alias) return null;
    base = path.join(alias.replacement, specifier.slice(alias.find.length));
  }
  base = base.replace(/[?#].*$/, "");
  if (/[\\/]node_modules[\\/]/.test(base)) return null;
  if (isFile(base)) return base;
  const stem = base.replace(/\.[cm]?jsx?$/, "");
  for (const ext of SOURCE_EXTENSIONS) {
    if (isFile(stem + ext)) return stem + ext;
  }
  for (const ext of SOURCE_EXTENSIONS) {
    const idx = path.join(base, `index${ext}`);
    if (isFile(idx)) return idx;
  }
  return null;
}

/**
 * Returns root-relative (forward-slash) node-environment test files that are safe
 * to run in a shared worker (`isolate: false`), propagating isolation through any
 * imported test-support modules.
 */
export function findSharedNodeTestFiles(root, aliases = []) {
  const testFiles = collectTestFiles(root).sort();
  const nonTestSupport = new Set();
  const importers = new Map();
  const isolated = new Set();

  const scan = (file, imported = false) => {
    if (imported && nonTestSupport.has(file)) return null;
    const known = importers.get(file);
    if (known) return known;

    const source = fs.readFileSync(file, "utf8");
    const isTestSupport =
      !imported ||
      /(?:[.-]test[-.](?:fixture|support)|-test-harness|fixtures?)\.[cm]?[jt]sx?$/.test(file) ||
      /\bfrom\s+['"]vitest['"]/.test(source);
    if (!isTestSupport) {
      nonTestSupport.add(file);
      return null;
    }

    const parents = [];
    importers.set(file, parents);
    if (ISOLATION_REQUIRING_RE.test(source)) {
      isolated.add(file);
      return parents;
    }
    for (const match of source.matchAll(IMPORT_SPECIFIER_RE)) {
      const target = resolveLocal(file, match[1], aliases);
      const targetImporters = target && scan(target, true);
      if (!targetImporters) continue;
      if (isolated.has(target)) {
        isolated.add(file);
        break;
      }
      targetImporters.push(file);
    }
    return parents;
  };

  for (const file of testFiles) scan(file, false);

  for (const file of isolated) {
    for (const importer of importers.get(file) ?? []) {
      isolated.add(importer);
    }
  }

  return testFiles
    .filter((file) => !isolated.has(file))
    .map((file) => path.relative(root, file).replaceAll("\\", "/"));
}
