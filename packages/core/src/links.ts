import fs from "node:fs";
import path from "node:path";
import type { AdapterConfig, LinkState } from "./types";

interface ManifestEntry {
  path: string;
  include_only?: string[];
  exclude?: string[];
  [key: string]: unknown;
}

interface ManifestFile {
  entries?: ManifestEntry[];
  exclude?: string[];
  [key: string]: unknown;
}

const MANIFEST_LOCK_TIMEOUT_MS = 5000;
const MANIFEST_LOCK_STALE_MS = 30000;

/** 路径比较：忽略尾部分隔符，仅在 Windows 上大小写不敏感。 */
export function samePath(a: string, b: string): boolean {
  const norm = (s: string) => {
    const clean = path.resolve(s).replace(/[\\/]+$/g, "");
    return process.platform === "win32" ? clean.toLowerCase() : clean;
  };
  return norm(a) === norm(b);
}

export function linkPathFor(adapter: AdapterConfig, name: string): string {
  return path.join(adapter.skillsDir, name);
}

/** 展示用启用目标路径：manifest 适配器指向清单文件，junction 适配器指向联接路径。 */
export function targetPathFor(adapter: AdapterConfig, name: string): string {
  return adapter.manifestPath ?? linkPathFor(adapter, name);
}

/**
 * 检查启用位置的状态：
 * - ok：junction 存在且指向库存目标
 * - missing：没有任何东西
 * - conflict：被真实目录/文件占用（可能是未收编的 Skill）
 * - foreign：是联接但指向别处
 */
export function inspectLink(linkPath: string, target: string): LinkState {
  const lst = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  if (!lst) return "missing";
  if (!lst.isSymbolicLink()) return "conflict";
  let actual: string;
  try {
    actual = fs.readlinkSync(linkPath);
  } catch {
    return "broken";
  }
  const resolved = path.resolve(path.dirname(linkPath), actual);
  return samePath(resolved, target) ? "ok" : "foreign";
}

/** 创建目录联接（Windows junction，普通用户权限即可）。 */
export function createLink(target: string, linkPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(target, linkPath, "junction");
}

/** 移除联接；只删联接本身，绝不动目标目录。目标是真实目录时拒绝操作。 */
export function removeLink(linkPath: string): boolean {
  const lst = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  if (!lst) return false;
  if (!lst.isSymbolicLink()) {
    throw new Error(`拒绝删除非联接目录（可能是真实 Skill 目录）: ${linkPath}`);
  }
  fs.rmSync(linkPath);
  return true;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 若清单本身是符号链接，解析其真实目标路径以保留链接关系；否则返回原路径。 */
function resolveManifestWriteTarget(manifestPath: string): string {
  const lst = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
  if (lst?.isSymbolicLink()) {
    try {
      return fs.realpathSync(manifestPath);
    } catch {
      throw new Error(`清单符号链接目标不可达，拒绝覆盖链接本身: ${manifestPath}`);
    }
  }
  return manifestPath;
}

/** 按清单目标路径串行化读-改-写，防止多会话并发启停相互覆盖。 */
function withManifestLock<T>(manifestPath: string, fn: (writeTarget: string) => T): T {
  const writeTarget = resolveManifestWriteTarget(manifestPath);
  fs.mkdirSync(path.dirname(writeTarget), { recursive: true });
  const lock = `${writeTarget}.lock`;
  const deadline = Date.now() + MANIFEST_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx");
      fs.writeFileSync(fd, String(process.pid));
      fs.closeSync(fd);
      try {
        return fn(writeTarget);
      } finally {
        try {
          fs.rmSync(lock, { force: true });
        } catch {
          /* 锁释放失败不致命 */
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > MANIFEST_LOCK_STALE_MS) {
          fs.rmSync(lock, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(`清单锁等待超时: ${manifestPath}`);
      }
      sleepSync(50);
    }
  }
}

function readManifest(manifestPath: string): ManifestFile {
  if (!fs.existsSync(manifestPath)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    throw new Error(`清单文件 JSON 解析失败: ${manifestPath} (${(err as Error).message})`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`清单文件顶层必须是 JSON 对象: ${manifestPath}`);
  }
  const obj = parsed as ManifestFile;
  if (obj.entries !== undefined && !Array.isArray(obj.entries)) {
    throw new Error(`清单文件 entries 字段必须是数组: ${manifestPath}`);
  }
  if (obj.exclude !== undefined && !Array.isArray(obj.exclude)) {
    throw new Error(`清单文件 exclude 字段必须是数组: ${manifestPath}`);
  }
  return obj;
}

function writeManifestAtomic(writeTarget: string, data: ManifestFile): void {
  fs.mkdirSync(path.dirname(writeTarget), { recursive: true });
  const tmp = `${writeTarget}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, writeTarget);
}

function resolveEntryPath(manifestPath: string, entryPath: string): string {
  return path.isAbsolute(entryPath)
    ? path.resolve(entryPath)
    : path.resolve(path.dirname(manifestPath), entryPath);
}

function normalizedManifestDir(dir: string): string {
  return path.resolve(dir).replaceAll("\\", "/");
}

function isExcludedBy(list: unknown, name: string): boolean {
  return Array.isArray(list) && list.some((item) => item === name);
}

interface ManifestInspection {
  state: LinkState;
  reason?: string;
  /** 是否存在任何会加载该 Skill 的清单引用（含全量挂载、直指条目、重复库存条目）。 */
  referenced: boolean;
  storeEntryIndex: number;
  entries: ManifestEntry[];
  manifest: ManifestFile;
}

function analyzeManifest(manifestPath: string, name: string, target: string): ManifestInspection {
  const manifest = readManifest(manifestPath);
  const entries = manifest.entries ? [...manifest.entries] : [];
  const storeRoot = path.dirname(target);
  const topExcluded = isExcludedBy(manifest.exclude, name);

  const directMatches: number[] = [];
  const storeMatches: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e.path !== "string") continue;
    const resolved = resolveEntryPath(manifestPath, e.path);
    if (samePath(resolved, target)) directMatches.push(i);
    else if (samePath(resolved, storeRoot)) storeMatches.push(i);
  }

  // 直接指向该 Skill 目录的条目：属于用户手动管理，拒绝悄悄声称已禁用或覆盖
  if (directMatches.length > 0) {
    return {
      state: "conflict",
      reason: `${manifestPath} 中存在直接指向 ${name} 的自定义条目，请先手动移除后再托管`,
      referenced: !topExcluded,
      storeEntryIndex: -1,
      entries,
      manifest,
    };
  }

  // 多个指向库存根目录的条目：语义不明确，拒绝只改第一条导致漏管
  if (storeMatches.length > 1) {
    const referenced =
      !topExcluded &&
      storeMatches.some((idx) => {
        const e = entries[idx]!;
        if (isExcludedBy(e.exclude, name)) return false;
        return (
          e.include_only === undefined ||
          (Array.isArray(e.include_only) && e.include_only.includes(name))
        );
      });
    return {
      state: "conflict",
      reason: `${manifestPath} 中存在多个指向库存目录的重复条目，请先合并为单一条目`,
      referenced,
      storeEntryIndex: -1,
      entries,
      manifest,
    };
  }

  const idx = storeMatches[0] ?? -1;
  if (idx < 0) {
    if (topExcluded) {
      return {
        state: "conflict",
        reason: `${manifestPath} 的顶层 exclude 排除了 ${name}，请先移除该排除项`,
        referenced: false,
        storeEntryIndex: -1,
        entries,
        manifest,
      };
    }
    return { state: "missing", referenced: false, storeEntryIndex: -1, entries, manifest };
  }

  const entry = entries[idx]!;
  if (entry.include_only === undefined) {
    const excluded = topExcluded || isExcludedBy(entry.exclude, name);
    return {
      state: "conflict",
      reason: `${manifestPath} 已全量挂载库存目录，请移除该全量条目或改用 include_only 后再单独管理`,
      referenced: !excluded,
      storeEntryIndex: idx,
      entries,
      manifest,
    };
  }
  if (!Array.isArray(entry.include_only)) {
    return {
      state: "broken",
      reason: `${manifestPath} 中的 include_only 不是数组`,
      referenced: false,
      storeEntryIndex: idx,
      entries,
      manifest,
    };
  }
  if (topExcluded || isExcludedBy(entry.exclude, name)) {
    return {
      state: "conflict",
      reason: `${manifestPath} 的 exclude 规则排除了 ${name}，请先移除该排除项`,
      referenced: false,
      storeEntryIndex: idx,
      entries,
      manifest,
    };
  }
  if (!entry.include_only.includes(name)) {
    return { state: "missing", referenced: false, storeEntryIndex: idx, entries, manifest };
  }
  return {
    state: fs.existsSync(target) ? "ok" : "broken",
    referenced: true,
    storeEntryIndex: idx,
    entries,
    manifest,
  };
}

function canCleanLegacyJunction(adapter: AdapterConfig, allAdapters?: AdapterConfig[]): boolean {
  if (!allAdapters) return true;
  return !allAdapters.some(
    (other) =>
      other.id !== adapter.id &&
      !other.manifestPath &&
      samePath(other.skillsDir, adapter.skillsDir),
  );
}

/** 获取 manifest 适配器状态及详细冲突原因，供 enable/disable/adopt/rm 统一判断。 */
export function inspectAdapterDetail(
  adapter: AdapterConfig,
  name: string,
  target: string,
): { state: LinkState; reason?: string; referenced: boolean } {
  const lp = linkPathFor(adapter, name);
  if (!adapter.manifestPath) {
    const st = inspectLink(lp, target);
    return { state: st, referenced: st === "ok" };
  }

  const dirState = inspectLink(lp, target);
  if (dirState === "conflict") {
    return {
      state: "conflict",
      reason: `${lp} 已被真实目录占用，可先 adopt 收编`,
      referenced: true,
    };
  }
  if (dirState === "foreign") {
    return { state: "foreign", reason: `${lp} 是指向别处的联接，请人工处理`, referenced: false };
  }

  try {
    const info = analyzeManifest(adapter.manifestPath, name, target);
    const hasLegacyJunction = dirState === "ok";
    return {
      state: info.state,
      reason: info.reason,
      referenced: info.referenced || hasLegacyJunction,
    };
  } catch (err) {
    return { state: "broken", reason: (err as Error).message, referenced: dirState === "ok" };
  }
}

/**
 * 统一检查适配器对某 Skill 的启用状态：
 * - junction 模式：委托给 inspectLink；
 * - manifest 模式：综合检查 skillsDir 冲突与清单中指向库存的条目状态。
 */
export function inspectAdapterTarget(
  adapter: AdapterConfig,
  name: string,
  target: string,
): LinkState {
  return inspectAdapterDetail(adapter, name, target).state;
}

/** 预检 manifest 适配器是否允许写入（如 adopt 移动目录前校验，避免移走后清单写失败）。 */
export function assertManifestReady(adapter: AdapterConfig, name: string, target: string): void {
  if (!adapter.manifestPath) return;
  resolveManifestWriteTarget(adapter.manifestPath);
  const info = analyzeManifest(adapter.manifestPath, name, target);
  if (info.state === "conflict" || info.state === "broken") {
    throw new Error(info.reason ?? `清单状态异常: ${adapter.manifestPath}`);
  }
}

/**
 * 在适配器上启用 Skill：
 * - junction 模式：创建目录联接；
 * - manifest 模式：在文件锁内更新清单中库存目录的 include_only，并在无其他目录型适配器共用时清理遗留 Junction。
 */
export function enableAdapterTarget(
  adapter: AdapterConfig,
  name: string,
  target: string,
  allAdapters?: AdapterConfig[],
): void {
  const lp = linkPathFor(adapter, name);
  if (!adapter.manifestPath) {
    createLink(target, lp);
    return;
  }

  const manifestPath = adapter.manifestPath;
  const storeRoot = path.dirname(target);
  withManifestLock(manifestPath, (writeTarget) => {
    const info = analyzeManifest(manifestPath, name, target);
    if (info.state === "conflict" || info.state === "broken") {
      throw new Error(info.reason ?? `无法写入清单: ${manifestPath}`);
    }
    const entries = [...info.entries];
    if (info.storeEntryIndex >= 0) {
      const existing = entries[info.storeEntryIndex]!;
      const nextNames = [...new Set([...(existing.include_only ?? []), name])].sort();
      entries[info.storeEntryIndex] = { ...existing, include_only: nextNames };
    } else {
      entries.push({ path: normalizedManifestDir(storeRoot), include_only: [name] });
    }
    writeManifestAtomic(writeTarget, { ...info.manifest, entries });
  });

  // 若旧版本曾在该适配器 skillsDir 下遗留指向同一库存的 Junction，且无其他目录型适配器共用，则顺手清理
  if (canCleanLegacyJunction(adapter, allAdapters)) {
    const dirState = inspectLink(lp, target);
    if (dirState === "ok" || dirState === "broken") {
      try {
        if (dirState === "ok") removeLink(lp);
        else fs.rmSync(lp, { force: true });
      } catch {
        /* 清理旧联接失败不阻塞已生效的清单 */
      }
    }
  }
}

/**
 * 在适配器上禁用 Skill：
 * - junction 模式：移除目录联接；
 * - manifest 模式：在文件锁内从清单 include_only 移除 name（空则移除库存条目），并按需清理遗留 Junction。
 */
export function disableAdapterTarget(
  adapter: AdapterConfig,
  name: string,
  target: string,
  allAdapters?: AdapterConfig[],
): boolean {
  const lp = linkPathFor(adapter, name);
  if (!adapter.manifestPath) return removeLink(lp);

  const manifestPath = adapter.manifestPath;
  let changed = false;
  if (fs.existsSync(manifestPath)) {
    withManifestLock(manifestPath, (writeTarget) => {
      const info = analyzeManifest(manifestPath, name, target);
      if (info.state === "conflict" || info.state === "broken") {
        throw new Error(info.reason ?? `无法更新清单: ${manifestPath}`);
      }
      if (info.storeEntryIndex >= 0) {
        const entries = [...info.entries];
        const existing = entries[info.storeEntryIndex]!;
        const list = existing.include_only ?? [];
        if (list.includes(name)) {
          const nextNames = list.filter((n) => n !== name);
          if (nextNames.length === 0) entries.splice(info.storeEntryIndex, 1);
          else entries[info.storeEntryIndex] = { ...existing, include_only: nextNames };
          writeManifestAtomic(writeTarget, { ...info.manifest, entries });
          changed = true;
        }
      }
    });
  }

  if (canCleanLegacyJunction(adapter, allAdapters)) {
    const dirState = inspectLink(lp, target);
    if (dirState === "ok") {
      removeLink(lp);
      changed = true;
    } else if (dirState === "broken") {
      fs.rmSync(lp, { force: true });
      changed = true;
    }
  }
  return changed;
}
