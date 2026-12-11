import { join } from 'node:path';
import type { ProjectContext } from './project.js';
import { readRegularFile } from './safe-fs.js';
import type { CheckOutput, Finding } from './types.js';
import { version } from './version.js';

/**
 * `--online`: known vulnerabilities (OSV.dev) in the packages the code imports, and dependencies that do not exist on
 * npm. It is the only part of a folder scan that sends anything about the project, so it is off unless asked for, and
 * it sends package names and versions and nothing else: no paths, no project name, no code, no environment.
 *
 *  - OSV.dev  POST /v1/querybatch   {package: {name, ecosystem: "npm"}, version}, one per imported package
 *  - OSV.dev  GET  /v1/vulns/<id>   the public advisory (the id came from OSV)
 *  - npm      GET  /<package name>  to see whether an unscoped dependency exists at all
 *
 * When the network fails, the check says it was not done. It never reports a pass.
 */

export const OSV_URL = 'https://api.osv.dev';
export const NPM_URL = 'https://registry.npmjs.org';
const USER_AGENT = `launch-doctor/${version()}`;
const TIMEOUT_MS = 10_000;
const MAX_PACKAGES = 400;
const MAX_ADVISORIES = 60;
const MAX_NAMES_CHECKED = 200;
const MAX_FINDINGS = 25;

export const DEPENDENCY_IDS = [
  'dependency-vulnerable',
  'dependency-not-on-npm',
  'dependencies-not-checked',
  'dependencies-unversioned',
  'dependencies-cut',
  'dependencies-approximate',
] as const;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface Dep {
  name: string;
  version: string;
  /** The version came from a range in package.json, not from a lock file. */
  approximate: boolean;
}

function readJson(ctx: ProjectContext, rel: string, maxBytes = 32 * 1024 * 1024): Record<string, unknown> | null {
  const raw = readRegularFile(join(ctx.root, rel), maxBytes);
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** "^4.17.1" -> "4.17.1". Null for "latest", "*", a tag, a URL or anything that is not a version. */
export function baseVersion(range: string): string | null {
  const m = /^\s*[\^~=v]*\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$/.exec(
    range.split('||')[0]!.trim().split(/\s+/)[0] ?? '',
  );
  return m ? m[1]! : null;
}

/** Specs that point somewhere other than the npm registry. */
const NOT_REGISTRY = /^(?:file:|link:|workspace:|git\+|git:|github:|https?:|npm:|portal:|patch:)|\//;

export function lockVersions(lock: Record<string, unknown> | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!lock) return out;
  const packages = lock.packages as Record<string, { version?: unknown }> | undefined;
  if (packages && typeof packages === 'object') {
    for (const [key, v] of Object.entries(packages)) {
      const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(key);
      if (m && typeof v?.version === 'string') out.set(m[1]!, v.version);
    }
  }
  const legacy = lock.dependencies as Record<string, { version?: unknown }> | undefined;
  if (!out.size && legacy && typeof legacy === 'object') {
    for (const [name, v] of Object.entries(legacy)) if (typeof v?.version === 'string') out.set(name, v.version);
  }
  return out;
}

async function getJson(
  fetcher: FetchLike,
  url: string,
  init: RequestInit = {},
): Promise<{ status: number; body: unknown }> {
  const res = await fetcher(url, {
    ...init,
    headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(init.headers as Record<string, string>) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'error',
  });
  let body: unknown = null;
  if (res.status === 200) body = await res.json();
  return { status: res.status, body };
}

function cmp(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

interface Advisory {
  id: string;
  summary: string;
  severity: string;
  fixed: string | null;
  malicious: boolean;
}

function advisoryOf(raw: unknown, pkg: Dep): Advisory | null {
  const v = raw as {
    id?: string;
    summary?: string;
    details?: string;
    database_specific?: { severity?: string };
    affected?: { package?: { name?: string; ecosystem?: string }; ranges?: { events?: Record<string, string>[] }[] }[];
  } | null;
  if (!v || typeof v.id !== 'string') return null;
  let fixed: string | null = null;
  for (const a of v.affected ?? []) {
    if (a.package?.name !== pkg.name) continue;
    for (const r of a.ranges ?? [])
      for (const e of r.events ?? []) {
        const f = e.fixed;
        if (
          typeof f === 'string' &&
          /^\d+\.\d+\.\d+/.test(f) &&
          cmp(f, pkg.version) > 0 &&
          (!fixed || cmp(f, fixed) < 0)
        )
          fixed = f;
      }
  }
  const text = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').slice(0, 160) : '');
  return {
    id: v.id.slice(0, 40),
    summary: text(v.summary) || text(v.details) || 'Known vulnerability',
    severity: String(v.database_specific?.severity ?? '').toUpperCase(),
    fixed,
    malicious: v.id.startsWith('MAL-'),
  };
}

/** The part of the check that talks to the network. Throws when OSV.dev cannot be reached. */
export async function dependencyCheck(
  ctx: ProjectContext,
  fetcher: FetchLike = fetch as FetchLike,
): Promise<CheckOutput> {
  const out: CheckOutput = { applicable: true, findings: [], passed: [], manual: [] };
  const pkgJson = readJson(ctx, 'package.json');
  if (!pkgJson) {
    return {
      applicable: false,
      note: 'No package.json: no npm dependencies to check',
      findings: [],
      passed: [],
      manual: [],
    };
  }
  const declared = {
    ...((pkgJson.optionalDependencies as Record<string, string>) ?? {}),
    ...((pkgJson.devDependencies as Record<string, string>) ?? {}),
    ...((pkgJson.dependencies as Record<string, string>) ?? {}),
  };
  const lock = lockVersions(readJson(ctx, 'package-lock.json'));

  // Only packages the code imports, so a vulnerability in a package nothing uses is not reported.
  const deps: Dep[] = [];
  let unversioned = 0;
  for (const [name, spec] of Object.entries(declared)) {
    if (typeof spec !== 'string' || NOT_REGISTRY.test(spec) || !ctx.imports.has(name)) continue;
    const locked = lock.get(name);
    const v = locked ?? baseVersion(spec);
    if (!v) unversioned++;
    else deps.push({ name, version: v, approximate: !locked });
  }
  const queried = deps.slice(0, MAX_PACKAGES);

  // Names that do not exist on npm: likely invented by an AI tool. Unscoped only (a private @scope package is normal).
  const own = new Set<string>();
  for (const f of ctx.files) {
    if (!/(^|\/)package\.json$/.test(f.path)) continue;
    try {
      const n = (JSON.parse(f.content) as { name?: unknown }).name;
      if (typeof n === 'string') own.add(n);
    } catch {
      // damaged files are reported elsewhere
    }
  }
  const names = Object.entries(declared)
    .filter(([n, spec]) => typeof spec === 'string' && !n.startsWith('@') && !NOT_REGISTRY.test(spec) && !own.has(n))
    .map(([n]) => n)
    .slice(0, MAX_NAMES_CHECKED);

  let reached = false;
  const note = (why: string) => {
    out.manual.push({
      id: 'dependencies-not-checked',
      title: 'Dependency check was not done',
      how: `${why} Run it again with a connection, or run "npm audit" yourself.`,
    });
  };

  // ---- known vulnerabilities (OSV.dev) ----
  const vulnFindings: Finding[] = [];
  if (queried.length) {
    try {
      const ids: string[][] = [];
      for (let i = 0; i < queried.length; i += 500) {
        const chunk = queried.slice(i, i + 500);
        const res = await getJson(fetcher, `${OSV_URL}/v1/querybatch`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            queries: chunk.map((d) => ({ package: { name: d.name, ecosystem: 'npm' }, version: d.version })),
          }),
        });
        if (res.status !== 200) throw new Error(`OSV.dev answered ${res.status}`);
        const results = (res.body as { results?: { vulns?: { id?: string }[] }[] }).results ?? [];
        for (let j = 0; j < chunk.length; j++)
          ids.push((results[j]?.vulns ?? []).map((x) => x.id).filter((x): x is string => typeof x === 'string'));
      }
      reached = true;
      const cache = new Map<string, unknown>();
      const wanted = [...new Set(ids.flat())].slice(0, MAX_ADVISORIES);
      for (const id of wanted) {
        try {
          const r = await getJson(fetcher, `${OSV_URL}/v1/vulns/${encodeURIComponent(id)}`);
          if (r.status === 200) cache.set(id, r.body);
        } catch {
          // one advisory that cannot be read is listed by its id only
        }
      }
      queried.forEach((d, i) => {
        const list = ids[i] ?? [];
        if (!list.length) return;
        const adv = list.map(
          (id) =>
            advisoryOf(cache.get(id), d) ?? {
              id,
              summary: 'Known vulnerability',
              severity: '',
              fixed: null,
              malicious: id.startsWith('MAL-'),
            },
        );
        // Critical only for a package OSV lists as malware. A vulnerable version is not proof that the app is exploitable
        // (it depends on which feature is used), so even a CRITICAL advisory stays a warning, and the text says so.
        const critical = adv.some((a) => a.malicious);
        const rated = adv.some((a) => a.severity === 'CRITICAL');
        const fixes = adv
          .map((a) => a.fixed)
          .filter((f): f is string => !!f)
          .sort(cmp);
        const fixedIn = fixes.at(-1) ?? null;
        const where = d.approximate ? 'package.json' : 'package-lock.json';
        const shown = adv
          .slice(0, 3)
          .map((a) => `${a.id}: ${a.summary}`)
          .join('; ');
        vulnFindings.push({
          id: 'dependency-vulnerable',
          severity: critical ? 'critical' : 'warning',
          title: `${d.name} ${d.version} has ${adv.length === 1 ? 'a known vulnerability' : `${adv.length} known vulnerabilities`}`,
          why: `${rated ? 'At least one advisory is rated CRITICAL, but whether it affects your app depends on which features you use. ' : ''}${critical ? 'This package is listed as malware. ' : ''}Your code imports ${d.name}, and the version you have (${d.version}, from ${where}) is listed in the public OSV.dev database: ${shown}${adv.length > 3 ? ` and ${adv.length - 3} more` : ''}. ${fixedIn ? `Fixed in ${fixedIn}.` : 'OSV.dev lists no fixed version.'}`,
          location: { file: 'package.json' },
          fixPrompt:
            `My app imports ${d.name} ${d.version}, which has known vulnerabilities (${adv.map((a) => a.id).join(', ')}). ` +
            (fixedIn
              ? `Please update ${d.name} to ${fixedIn} or newer in package.json and the lock file, read its changelog for breaking changes, and update any code that uses a changed API. `
              : `No fixed version is listed, so please look for a maintained replacement or tell me how to limit the risk. `) +
            `Then run the app's tests and "npm audit" and tell me what is left.`,
        });
      });
    } catch (err) {
      note(`Launch Doctor could not reach OSV.dev (${(err as Error).message}).`);
    }
  } else {
    reached = true;
  }
  out.findings.push(...vulnFindings.slice(0, MAX_FINDINGS));
  if (vulnFindings.length > MAX_FINDINGS)
    out.manual.push({
      id: 'dependencies-cut',
      title: `${vulnFindings.length - MAX_FINDINGS} more vulnerable packages are not listed`,
      how: 'Run "npm audit" for the full list.',
    });

  // ---- names that do not exist on npm ----
  let namesChecked = 0;
  const missing: string[] = [];
  try {
    for (let i = 0; i < names.length; i += 8) {
      await Promise.all(
        names.slice(i, i + 8).map(async (name) => {
          const r = await getJson(fetcher, `${NPM_URL}/${encodeURIComponent(name)}`, {
            headers: { accept: 'application/vnd.npm.install-v1+json' },
          });
          if (r.status === 404) missing.push(name);
          if (r.status === 200 || r.status === 404) namesChecked++;
        }),
      );
    }
  } catch (err) {
    if (!out.manual.some((m) => m.id === 'dependencies-not-checked'))
      note(`Launch Doctor could not reach the npm registry (${(err as Error).message}).`);
  }
  for (const name of missing.sort().slice(0, MAX_FINDINGS)) {
    out.findings.push({
      id: 'dependency-not-on-npm',
      severity: 'warning',
      title: `"${name}" does not exist on npm`,
      why: `${name} is in package.json, but npm has no package with that name. AI coding tools sometimes invent package names, and the install will fail. Someone could also publish a malicious package under that name later.`,
      location: { file: 'package.json' },
      fixPrompt: `package.json lists "${name}", which does not exist on npm. Please find out what it was meant to be (check the code that imports it), replace it with the real package, or remove it, and make sure "npm install" works.`,
    });
  }

  const failed = out.manual.some((m) => m.id === 'dependencies-not-checked');
  if (!failed && reached) {
    if (queried.length && !vulnFindings.length)
      out.passed.push(`No known vulnerabilities (OSV.dev) in the ${queried.length} imported packages checked`);
    if (names.length && !missing.length && namesChecked === names.length)
      out.passed.push(`All ${names.length} unscoped dependencies exist on npm`);
  }
  if (unversioned)
    out.manual.push({
      id: 'dependencies-unversioned',
      title: `${unversioned} imported ${unversioned === 1 ? 'package has' : 'packages have'} no exact version`,
      how: 'A package with a tag or range such as "latest" and no lock file cannot be looked up. Commit package-lock.json and run again.',
    });
  if (deps.length > MAX_PACKAGES)
    out.manual.push({
      id: 'dependencies-cut',
      title: `Only the first ${MAX_PACKAGES} imported packages were checked`,
      how: 'Run "npm audit" for the rest.',
    });
  if (queried.length && queried.some((d) => d.approximate) && !failed)
    out.manual.push({
      id: 'dependencies-approximate',
      title: 'Some versions come from package.json, not a lock file',
      how: 'Without package-lock.json the version is the lowest one the range allows, so the real installed version may differ. pnpm-lock.yaml and yarn.lock are not read.',
    });
  return out;
}
