import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execa } from "./exec.js";
import { CATALOG } from "./catalog.js";

// ---------------------------------------------------------------------------
// VM image reuse.
//
// ebk runs are disposable, but the OS install media and a prepared ("golden")
// disk do not have to be: downloading a 5-7 GB ISO or reinstalling Windows on
// every run is almost always wasted time. This module discovers reusable
// images, materialises them into a run's storage dir, and checks whether the
// container image is already present locally.
//
// Reuse modes:
//   golden  a prepared storage dir (Windows: data.img + windows.boot,
//           Linux: <selector>/data.img). Cloned into the run, so the guest
//           boots the already-installed OS without downloading/reinstalling.
//   iso     an install ISO mounted at /custom.iso (Windows) or /boot.iso
//           (Linux), so dockur/qemu skips the download.
// ---------------------------------------------------------------------------

const META_NAME = "ebk-image.json";
const WINDOWS_GOLDEN_FILES = [
  "data.img",
  "windows.boot",
  "windows.mac",
  "windows.rom",
  "windows.vars",
  "windows.mode",
  "windows.old",
  "windows.type",
];
const SKIP_DIRS = new Set(["node_modules", ".git", "artifacts", "compose"]);

export function cacheRoot({ cacheDir } = {}) {
  return (
    cacheDir ||
    process.env.EBK_IMAGE_CACHE ||
    process.env.EBK_CACHE_DIR ||
    path.join(os.homedir(), ".cache", "ebk", "images")
  );
}

export function osSelector(os) {
  return os.type === "windows" ? os.version : os.boot;
}

function sanitize(value) {
  return String(value).replace(/[^A-Za-z0-9._-]+/g, "_");
}

export function imageKey(os, resources = {}) {
  const disk = resources.disk || "64G";
  return `${os.id}-${sanitize(osSelector(os))}-${sanitize(disk)}`;
}

export function parseDiskSize(value) {
  if (typeof value === "number") return value;
  const m = /^\s*(\d+(?:\.\d+)?)\s*([KMGT]?)I?B?\s*$/i.exec(String(value || ""));
  if (!m) return null;
  const mult = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
  return Math.round(Number(m[1]) * (mult[(m[2] || "").toUpperCase()] || 1));
}

export function formatBytes(bytes) {
  if (!bytes) return "?";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)}${units[i]}`;
}

export function guessOsId(text) {
  const lower = String(text || "").toLowerCase();
  const ids = [...CATALOG].map((e) => e.id).sort((a, b) => b.length - a.length);
  for (const id of ids) {
    if (lower.includes(id.toLowerCase())) return id;
  }
  return null;
}

function statSafe(file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

function readMeta(dir) {
  const file = path.join(dir, META_NAME);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Describe a candidate image at `target` (a storage dir or an ISO file).
 * Returns null when the path does not look like a reusable image.
 */
export function describeImage(target, { os: expectedOs } = {}) {
  const st = statSafe(target);
  if (!st) return null;

  if (st.isFile()) {
    if (!/\.(iso|img|qcow2|raw)$/i.test(target)) return null;
    const size = st.size;
    if (size < 1024 * 1024) return null;
    return {
      kind: /\.iso$/i.test(target) ? "iso" : "disk-image",
      path: target,
      osId: guessOsId(path.basename(target)),
      selector: null,
      diskBytes: null,
      size,
      mtimeMs: st.mtimeMs,
    };
  }

  if (!st.isDirectory()) return null;

  const meta = readMeta(target);
  const base = path.basename(target);

  // Cached layout: <cache>/<key>/storage + ebk-image.json
  if (meta && meta.kind) {
    const inner = path.join(target, meta.storage || "storage");
    const described = st.isDirectory() ? describeImage(inner, { os: expectedOs }) : null;
    if (described) {
      return {
        ...described,
        ...meta,
        path: described.path,
        kind: meta.kind,
        cacheEntry: target,
        mtimeMs: Math.max(described.mtimeMs || 0, st.mtimeMs),
      };
    }
    if (meta.iso) {
      const iso = path.join(target, meta.iso);
      const isoStat = statSafe(iso);
      if (isoStat) {
        return {
          kind: "iso",
          path: iso,
          osId: meta.osId || guessOsId(base),
          selector: meta.selector || null,
          diskBytes: null,
          size: isoStat.size,
          mtimeMs: isoStat.mtimeMs,
          cacheEntry: target,
        };
      }
    }
  }

  // Windows prepared disk.
  const dataImg = path.join(target, "data.img");
  const bootMarker = path.join(target, "windows.boot");
  if (fs.existsSync(dataImg) && fs.existsSync(bootMarker)) {
    const dataStat = statSafe(dataImg);
    return {
      kind: "golden",
      path: target,
      osId: meta?.osId || guessOsId(base),
      selector: meta?.selector || null,
      diskBytes: dataStat?.size || null,
      size: dataStat?.size || 0,
      mtimeMs: Math.max(st.mtimeMs, dataStat?.mtimeMs || 0),
    };
  }

  // Linux prepared disk: <storage>/<selector>/data.img
  const linuxSelectors = new Set(
    CATALOG.filter((e) => e.type === "linux").flatMap((e) => [e.boot, e.id]),
  );
  for (const entry of listFiles(target)) {
    if (!entry.isDirectory()) continue;
    // Only accept a subdir that looks like a Linux boot selector (or whose
    // metadata marks it as an image), so a directory containing many run
    // storages is not mistaken for one prepared disk.
    if (!linuxSelectors.has(entry.name) && !meta) continue;
    const sub = path.join(target, entry.name);
    const subData = path.join(sub, "data.img");
    if (fs.existsSync(subData)) {
      const dataStat = statSafe(subData);
      return {
        kind: "golden",
        path: target,
        folder: entry.name,
        osId: meta?.osId || guessOsId(base) || guessOsId(entry.name),
        selector: meta?.selector || entry.name,
        diskBytes: dataStat?.size || null,
        size: dataStat?.size || 0,
        mtimeMs: Math.max(st.mtimeMs, dataStat?.mtimeMs || 0),
      };
    }
  }

  // Install media inside a storage dir.
  const isos = listFiles(target)
    .filter((e) => e.isFile() && /\.iso$/i.test(e.name))
    .map((e) => {
      const file = path.join(target, e.name);
      const s = statSafe(file);
      return { file, size: s?.size || 0, mtimeMs: s?.mtimeMs || 0 };
    })
    .filter((e) => e.size > 1024 * 1024)
    .sort((a, b) => b.size - a.size);

  if (isos.length) {
    const best = isos[0];
    return {
      kind: "iso",
      path: best.file,
      osId: meta?.osId || guessOsId(base) || guessOsId(best.file),
      selector: meta?.selector || null,
      diskBytes: null,
      size: best.size,
      mtimeMs: best.mtimeMs,
    };
  }

  return null;
}

function candidateMatches(candidate, os, resources = {}) {
  if (!candidate) return false;
  if (os && candidate.osId && candidate.osId !== os.id) return false;
  const wanted = resources.disk ? parseDiskSize(resources.disk) : os ? parseDiskSize("64G") : null;
  if (wanted && candidate.kind === "golden" && candidate.diskBytes && candidate.diskBytes !== wanted) {
    return false;
  }
  return true;
}

/** Recursively collect reusable images under the given roots. */
export function scanImages({ roots = [], os = null, resources = {}, maxDepth = 3 } = {}) {
  const found = [];
  const seen = new Set();

  const add = (target, candidate) => {
    let real;
    try {
      real = fs.realpathSync(target);
    } catch {
      return null;
    }
    if (seen.has(real)) return null;
    seen.add(real);
    if (!candidate) return null;
    const duplicate = found.find(
      (c) => (c.kind === "iso" && c.path === candidate.path) || (c.kind === candidate.kind && c.path === candidate.path),
    );
    if (!duplicate) found.push(candidate);
    return candidate;
  };

  const walk = (dir, depth) => {
    if (depth < 0) return;
    const candidate = describeImage(dir, { os });
    if (candidate && candidateMatches(candidate, os, resources)) {
      add(dir, candidate);
      // A prepared disk is self-contained; do not descend into it (its ISO is
      // redundant with the golden disk).
      if (candidate.kind === "golden") return;
    }
    if (depth === 0) return;
    for (const entry of listFiles(dir)) {
      if (!entry.isDirectory()) continue;
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      walk(path.join(dir, entry.name), depth - 1);
    }
  };

  for (const root of roots) {
    if (!root) continue;
    const resolved = path.resolve(root);
    if (!fs.existsSync(resolved)) continue;
    walk(resolved, maxDepth);
  }

  // Golden images are the fastest; then newer files.
  const order = { golden: 0, iso: 1, "disk-image": 2 };
  found.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || (b.mtimeMs || 0) - (a.mtimeMs || 0));
  return found;
}

export function formatCandidate(c) {
  const what = c.kind === "golden" ? `golden ${c.folder ? `${c.folder}/` : ""}data.img` : c.kind;
  const disk = c.diskBytes ? ` disk=${formatBytes(c.diskBytes)}` : c.size ? ` size=${formatBytes(c.size)}` : "";
  const sel = c.selector ? ` selector=${c.selector}` : "";
  return `${what.padEnd(10)} os=${c.osId || "?"}${sel}${disk}  ${c.path}`;
}

/**
 * Resolve which image a run should use.
 *
 * Priority: --fresh > --golden > --iso > --image > cache key > scanned dirs.
 * Returns { mode: "fresh" } when nothing reusable is available.
 */
export function resolveImage({ os, resources = {}, options = {}, workdir = process.cwd(), projectRoot, log = console }) {
  const { image, iso, golden, fresh, search = [], cacheDir, maxDepth = 3, customUrl, customInstall } = options;

  if (fresh) return { mode: "fresh", reason: "--fresh" };

  const explicit = (target, forcedKind) => {
    const candidate = describeImage(path.resolve(target), { os });
    if (!candidate) {
      throw new Error(`Not a reusable image (expected a golden storage dir or an ISO): ${target}`);
    }
    if (forcedKind === "iso" && candidate.kind !== "iso") {
      throw new Error(`--iso expects an ISO file or a dir containing one: ${target}`);
    }
    if (forcedKind === "golden" && candidate.kind !== "golden") {
      throw new Error(`--golden expects a prepared storage dir (data.img + windows.boot): ${target}`);
    }
    candidate.explicit = true;
    return toPlan(candidate);
  };

  if (golden) return explicit(golden, "golden");
  if (iso) return explicit(iso, "iso");
  if (image) return explicit(image);

  // A custom ISO/image URL explicitly asks for a different install medium, and
  // Windows credentials/language are install-time settings baked into the disk;
  // do not silently substitute a cached OS image in those cases.
  if (customUrl || customInstall) {
    return { mode: "fresh", reason: customUrl ? "custom --version-url/--boot-url" : "custom install options" };
  }

  const cache = cacheRoot({ cacheDir });
  const key = imageKey(os, resources);
  const cachedDir = path.join(cache, key);
  const cached = describeImage(cachedDir, { os });
  if (cached) {
    log.info(`[image] cache hit: ${cachedDir}`);
    return toPlan(cached);
  }

  const envDirs = String(process.env.EBK_IMAGE_DIRS || "")
    .split(/[:,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const roots = [
    ...envDirs,
    ...search,
    path.join(workdir, "storage"),
    projectRoot ? path.join(projectRoot, "storage") : null,
  ].filter(Boolean);

  const matches = scanImages({ roots, os, resources, maxDepth }).filter((c) => candidateMatches(c, os, resources));
  const strong = matches.filter((c) => c.osId === os.id || c.explicit);
  if (strong.length) {
    const best = strong[0];
    log.info(`[image] found reusable image: ${best.path}`);
    return toPlan(best);
  }

  return { mode: "fresh", reason: "no cached image", searched: roots };
}

function toPlan(candidate) {
  if (candidate.kind === "golden") {
    return {
      mode: "golden",
      path: candidate.path,
      folder: candidate.folder,
      osId: candidate.osId,
      selector: candidate.selector,
      diskBytes: candidate.diskBytes,
      source: candidate.path,
    };
  }
  return {
    mode: "iso",
    isoPath: candidate.path,
    osId: candidate.osId,
    selector: candidate.selector,
    source: candidate.path,
  };
}

function copyFileReuse(src, dest) {
  return execa("cp", ["--reflink=auto", "--sparse=always", "-p", src, dest]).then((res) => {
    if (res.exitCode === 0) return;
    // Only fall back for cp implementations without these GNU flags; a real
    // failure (e.g. ENOSPC) must not be retried with an unsparse copy.
    if (!/unrecognized option|invalid option|illegal option|not supported/i.test(res.stderr)) {
      throw new Error(`copy failed (${src}): ${res.stderr.trim()}`);
    }
    fs.copyFileSync(src, dest);
  });
}

function copyDirReuse(src, dest) {
  return execa("cp", ["-a", "--reflink=auto", "--sparse=always", `${src}/.`, dest]).then((res) => {
    if (res.exitCode === 0) return;
    if (!/unrecognized option|invalid option|illegal option|not supported/i.test(res.stderr)) {
      throw new Error(`copy failed (${src}): ${res.stderr.trim()}`);
    }
    fs.cpSync(src, dest, { recursive: true });
  });
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Seed a run's empty storage dir from a golden image.
 * Only the files needed to boot the installed OS are copied; install ISOs and
 * windows.base are deliberately omitted so dockur does not try to reinstall.
 */
export async function materializeGolden({ plan, storageDir, os, log = console }) {
  ensureDir(storageDir);

  if (os.type === "windows") {
    let copied = 0;
    for (const name of WINDOWS_GOLDEN_FILES) {
      const src = path.join(plan.path, name);
      if (!fs.existsSync(src)) continue;
      await copyFileReuse(src, path.join(storageDir, name));
      copied++;
    }
    if (!copied) throw new Error(`Golden image has no Windows disk files: ${plan.path}`);
    log.info(`[image] reusing golden Windows disk from ${plan.path} (no download/install)`);
    return { mode: "golden", source: plan.path, files: copied };
  }

  const folder = plan.folder || os.boot || os.id;
  const srcRoot = path.join(plan.path, folder);
  if (!fs.existsSync(srcRoot)) {
    throw new Error(`Golden Linux image is missing ${srcRoot}`);
  }
  const destRoot = path.join(storageDir, folder);
  ensureDir(destRoot);
  await copyDirReuse(srcRoot, destRoot);
  log.info(`[image] reusing golden Linux disk from ${srcRoot} (no download/install)`);
  return { mode: "golden", source: srcRoot };
}

/**
 * Persist a successful run's storage dir as a reusable golden image.
 * Returns the cache entry path.
 */
export async function saveGolden({ os, resources = {}, storageDir, cacheDir, log = console }) {
  const cache = cacheRoot({ cacheDir });
  const key = imageKey(os, resources);
  const dest = path.join(cache, key);
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  ensureDir(tmp);

  const dataImg = path.join(storageDir, "data.img");
  if (!fs.existsSync(dataImg)) {
    throw new Error(`Cannot save image: ${dataImg} does not exist`);
  }

  const destStorage = path.join(tmp, "storage");
  ensureDir(destStorage);

  if (os.type === "windows") {
    for (const name of WINDOWS_GOLDEN_FILES) {
      const src = path.join(storageDir, name);
      if (fs.existsSync(src)) await copyFileReuse(src, path.join(destStorage, name));
    }
  } else {
    const folder = os.boot || os.id;
    const srcRoot = path.join(storageDir, folder);
    if (fs.existsSync(srcRoot)) {
      await copyDirReuse(srcRoot, path.join(destStorage, folder));
    } else {
      await copyFileReuse(dataImg, path.join(destStorage, "data.img"));
    }
  }

  const meta = {
    kind: "golden",
    osId: os.id,
    selector: osSelector(os),
    disk: resources.disk || "64G",
    storage: "storage",
    createdAt: new Date().toISOString(),
    source: storageDir,
  };
  fs.writeFileSync(path.join(tmp, META_NAME), JSON.stringify(meta, null, 2));

  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  log.info(`[image] saved golden image -> ${dest}`);
  return dest;
}

/** True when a container image exists locally (no registry contact). */
export async function dockerImagePresent(ref) {
  if (!ref) return false;
  const res = await execa("docker", ["image", "inspect", "--format", "{{.Id}}", ref]);
  return res.exitCode === 0 && Boolean(res.stdout.trim());
}
