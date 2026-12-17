import type { ProjectContext } from './project.js';

export type Severity = 'critical' | 'warning';
export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface Location {
  file: string;
  line?: number;
}

/** Something wrong that we found in the code. */
export interface Finding {
  id: string;
  severity: Severity;
  /** Short, plain-English headline. */
  title: string;
  /** Why it matters, written for someone who can't read code. */
  why: string;
  location?: Location;
  /** A prompt the user can paste into Claude Code, Cursor, Lovable, Bolt... */
  fixPrompt: string;
  /** Stable id for baselines: finding id + file + hash of the matched line. Set by runDoctor. */
  fingerprint?: string;
  /** True when this finding is in .launchdoctor-baseline.json (an existing, accepted issue). */
  baseline?: boolean;
  /**
   * A short id for this one finding ("3f9a1c2b"), the same on every scan while the finding is unchanged: a hash of the
   * rule id, the file and the text of its line (whitespace collapsed), so it survives the line moving. Set by
   * runDoctor and runLiveScan. Used by `prompt`, `explain` and the MCP tools.
   */
  ref?: string;
  /**
   * What this finding is about, as short print-safe strings of the form "kind:key": "key:sk_live_…exe9" (the masked
   * hint the finding already shows; for a private key "key:private-key@<file>"), "env:VITE_OPENAI_API_KEY",
   * "table:orders". Findings that share a subject have the same root cause, which is how the MCP fix plan groups
   * them and how verify_fix recognises a finding that moved. Only text the finding already shows: never a secret and
   * never a hash of one. Not part of the fingerprint or the ref. Set by the key rules and the Supabase rules only.
   */
  subjects?: string[];
  /**
   * How the short terminal report shows this finding. Display only: ids, titles, fingerprints and
   * baselines never use it. Absent for most warnings, which then show their title and the start of `why`.
   */
  display?: FindingDisplay;
}

export interface FindingDisplay {
  /** Consequence first: "Anyone can use your Stripe account: the live secret key is in your code". */
  title: string;
  /** A few words shown after file:line: "sent to every visitor's browser". */
  reason?: string;
  /** For a leaked key: where to revoke it (a link to the provider's key page, or the menu path). */
  rotate?: string;
  /** For a leaked key: the provider's usage or activity log, to check whether someone else used it. */
  usage?: string;
}

/** A grade for a group of categories (see GRADE_GROUPS), computed with the same rules as the overall grade. */
export interface GroupGrade {
  score: number | null;
  grade: Grade | null;
}

/** Something we can't see from the code, so the user has to check it. */
export interface ManualCheck {
  id: string;
  title: string;
  how: string;
}

export interface CheckOutput {
  applicable: boolean;
  /** Shown when the category doesn't apply, e.g. "No payment provider found". */
  note?: string;
  findings: Finding[];
  passed: string[];
  manual: ManualCheck[];
}

export interface Check {
  id: string;
  name: string;
  /** How much this category counts towards the overall grade. */
  weight: number;
  /** Every finding and checklist id this check can produce (used to spot typos in .launchdoctorignore). */
  ids: readonly string[];
  run(ctx: ProjectContext): CheckOutput | Promise<CheckOutput>;
}

export interface CategoryResult extends CheckOutput {
  id: string;
  name: string;
  weight: number;
  /** True when the category was left out with --only / --skip. */
  skipped?: boolean;
  /** The category applies, but nothing in it could be checked: it has no grade and is not "all good". */
  notChecked?: true;
  /** In a scan of changed files only: how many problems it has in other files. */
  outside?: number;
  score: number | null;
  grade: Grade | null;
}

export type NotReadReason =
  | 'language'
  | 'partly-read'
  | 'keys-only'
  | 'too-large'
  | 'unreadable'
  | 'vanished'
  | 'undecodable'
  | 'damaged'
  | 'ignored';

/** Something in the project that was not checked. Never counted as passed. */
export interface NotRead {
  reason: NotReadReason;
  /** The language, for "language" and "partly-read". */
  language?: string;
  count: number;
  /** The first few paths; a folder ends with "/". */
  paths: string[];
}

/** What the file walk read and left out of a project scan, as counts. The folders left out are named; files are not. */
export interface ScanCoverage {
  /** Files the walk found (text files and others), not counting folders it left out. */
  pathsSeen: number;
  /** Text files read. */
  filesRead: number;
  bytesRead: number;
  skipped: {
    /** Files over 1 MB. */
    tooLarge: number;
    /** Files whose type is not read: images and other binaries, minified files, source maps, lock files. */
    notText: number;
    /** Symlinks, FIFOs and other special files. */
    special: number;
    /** Files and folders left out by .launchdoctorignore. */
    ignoredByFile: number;
    /** Text files not read because the 128 MB limit was reached. */
    pastByteLimit: number;
    /** Files and folders that could not be read, or that disappeared while the scan ran. */
    unreadable: number;
  };
  /** Folders not entered (dependencies, build output, hidden folders): how many, and the first names. */
  foldersLeftOut: { count: number; names: string[] };
  /** Text files read, by extension, the most common first (at most 8). */
  languages: { ext: string; files: number }[];
}

export interface Report {
  tool: 'launch-doctor';
  /** 'live' for `launch-doctor scan <url>`; absent for a project folder scan. */
  mode?: 'live';
  version: string;
  root: string;
  projectName: string;
  stack: string[];
  filesScanned: number;
  truncated: boolean;
  /** Set when --history did not read all of it: what to tell the user. */
  /** Why git was not used for this scan (files tracked or ignored by git could not be told apart). */
  gitSkipped?: string;
  historyCut?: string;
  /** There was too little to check, so `grade` and `score` say nothing and are not shown. */
  ungraded?: true;
  /** Set when the scan stopped reading files after 128 MB of text (some files were not checked). */
  byteLimitReached?: true;
  /** Findings and checklist items silenced by .launchdoctorignore or inline launch-doctor-ignore comments. */
  ignored: number;
  /** Ids in .launchdoctorignore that no check can produce (probably typos). */
  unknownIgnoreIds: string[];
  /** Lines of .launchdoctorignore past the first 1,000, which were not used. Absent when there were none. */
  ignoreLinesSkipped?: number;
  /** Folders left out because they are separate git repositories (they have their own .git folder). */
  nestedRepos?: string[];
  /** What was not checked, and why. Absent when everything was read (and for a live site scan). */
  notRead?: NotRead[];
  /** What the file walk read and left out. Absent for a live site scan. */
  coverage?: ScanCoverage;
  /** Set with the probe option: for each path asked about, whether the scan read it ("missing" = it is not there). */
  probed?: { path: string; status: 'read' | 'missing' | 'not-read'; reason?: string }[];
  /** Set with the reportSilenced option: refs of findings that an ignore file or comment hid (at most 2,000). */
  silenced?: string[];
  /**
   * Set when only some files were reported on (--changed, --staged and the hooks). The grade then
   * covers those files only, not the whole project.
   */
  partial?: { files: string[] };
  /** Null when the scan has no grade (see `ungraded`). */
  score: number | null;
  /** Null when the scan has no grade (see `ungraded`). */
  grade: Grade | null;
  /** A project in a language whose code the checks do not read, which is why it is ungraded. */
  otherLanguage?: { language: string; marker: string };
  /** Security and Launch readiness grades, shown in the terminal report. Absent for a live site scan. */
  grades?: { security: GroupGrade; launch: GroupGrade };
  verdict: string;
  /** baseline: how many findings matched .launchdoctor-baseline.json. */
  counts: { critical: number; warning: number; manual: number; baseline: number };
  categories: CategoryResult[];
  generatedAt: string;
}

export interface Options {
  /** Skip network checks (email DNS). */
  offline?: boolean;
  /** Opt in to the dependency check: package names and versions are sent to OSV.dev and the npm registry. */
  online?: boolean;
  /** Replaces fetch for the dependency check (tests). */
  onlineFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Domain you send email from, e.g. "myapp.com". Auto-detected when possible. */
  domain?: string;
  /** Set to false to ignore git (used by tests). Default true. */
  useGit?: boolean;
  /** Stop reading after this many files (default 20,000). */
  maxFiles?: number;
  /** Stop reading files after this many bytes of text in total (default 128 MB). */
  maxBytes?: number;
  /** Run only these category ids. */
  only?: string[];
  /** Skip these category ids. */
  skip?: string[];
  /**
   * Report only on these files (paths relative to the folder, with "/"). The whole project is still
   * read, so checks that look across files keep working, but findings elsewhere, project-wide findings
   * and the checklist are left out, and the email DNS lookups are skipped.
   */
  onlyFiles?: string[];
  /** Load .launchdoctor-baseline.json if present (default true). */
  baseline?: boolean;
  /**
   * Read .launchdoctorignore and .launchdoctor-baseline.json from this git ref (a branch, tag or commit)
   * instead of the working folder. Used on pull requests, so the pull request can't silence its own findings.
   */
  configFrom?: string;
  /** Also scan git history for removed keys (opt-in). depth = how many commits. */
  history?: { depth: number };
  /** Called before each category is checked, with its name (for a progress line). */
  onProgress?: (step: string) => void;
  /**
   * Awaited before the file walk and before each category. The MCP server uses it to let other messages through
   * during a long scan and to stop a cancelled scan at the next category. It changes nothing that is found or graded.
   */
  checkpoint?: () => Promise<void> | void;
  /**
   * Project-relative paths to report on: was each read by the scan, and if not, why (Report.probed). At most 20.
   * Used by the MCP tool verify_fix, so a finding that is gone because its file was never read is not called fixed.
   */
  probe?: string[];
  /** Also list the refs of findings that .launchdoctorignore or a launch-doctor-ignore comment silenced (Report.silenced). */
  reportSilenced?: boolean;
}
