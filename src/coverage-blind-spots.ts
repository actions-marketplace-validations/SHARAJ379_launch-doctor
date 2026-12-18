import { uncheckedSecurity } from './grade.js';
import type { Report } from './types.js';

/**
 * What Launch Doctor cannot see, one entry for each bullet of the section "What it cannot do" in docs/limits.md, with a
 * rule for when it applies to a scan. The MCP tool `coverage` shows the entries that apply, so a clean result is not
 * read as "everything is fine". test/coverage.test.ts checks both ways that this table and that section match: a bullet
 * with no entry, or an entry whose phrase is not on the page, fails the build. The page is not read at run time.
 */

export interface BlindSpotContext {
  report: Report;
  /** Ids of the categories that ran (not skipped, not "not applicable", not crashed). */
  ran: Set<string>;
  /** Text files read, by extension; null when the report has no counters. */
  languages: Map<string, number> | null;
}

export interface BlindSpot {
  id: string;
  /** What the person is told: short, and the same claim as docs/limits.md, never a bigger one. */
  text: string;
  /** A phrase of the docs/limits.md bullet this entry restates (without the Markdown marks `` ` `` and `*`). */
  readme: string;
  /**
   * For the blind spots the security grade never covers: how they are named in the one line printed under an A or B
   * (see securityScopeLine), so the grade can't be read as "my app is secure".
   */
  gradeNote?: string;
  applies(c: BlindSpotContext): boolean;
}

const always = () => true;
/** Does the project have files with one of these extensions? Unknown (no counters) counts as yes. */
const hasFiles = (c: BlindSpotContext, exts: string[]) =>
  c.languages === null || exts.some((e) => (c.languages?.get(e) ?? 0) > 0);

export const BLIND_SPOTS: BlindSpot[] = [
  {
    id: 'fast-mode',
    text: 'This scan covered only the files that changed, not the whole project: project-wide problems and problems caused by a change in another file are not reported.',
    readme: 'report only on the files that changed',
    applies: (c) => c.report.partial !== undefined,
  },
  {
    id: 'webhook-other-file',
    text: 'A webhook route whose own file never mentions Stripe is not flagged as an unverified Stripe webhook, because the route path alone does not say whose it is.',
    readme: 'A webhook route whose own file never mentions Stripe is not flagged',
    applies: (c) => c.ran.has('payments'),
  },
  {
    id: 'production-settings',
    text: 'Production environment variables (Vercel, Netlify, Render and others) are invisible, so a wrong key, a malformed URL or a bad model name in production is not caught.',
    readme: 'Production environment variables (Vercel, Netlify, Render and others) are invisible',
    applies: always,
  },
  {
    id: 'dashboard-settings',
    text: 'Settings made in the Supabase, Firebase or Stripe dashboards are invisible. Tables created in the Supabase dashboard cannot be checked for Row Level Security from the code, so you only get a reminder.',
    readme: 'Settings made in the Supabase, Firebase or Stripe dashboards are invisible',
    applies: always,
  },
  {
    id: 'not-run',
    text: 'It does not run your app, call your API or read your logs, so errors that only happen at runtime are not found.',
    readme: "It doesn't run your app, call your API or read your logs",
    applies: always,
  },
  {
    id: 'access-depth',
    text: 'The access checks look for specific, common patterns, one handler at a time. A sign-in check, an owner filter or a permission check done where they cannot see it (a shared data layer, a database rule set in a dashboard) can cause a false alarm, and a handler that checks the wrong thing can pass.',
    readme: 'look for specific, common patterns, not every way access control can fail',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'route-chains',
    text: 'Chained routes are read when the path is written in the call, as in app.route("/notes").post(...). With the path in a variable they are not analysed.',
    readme: 'Chained routes are read when',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'fastify-plugins',
    text: 'Fastify plugins are not followed: prefixes and sign-in added with register, and routes declared with fastify.route({ ... }).',
    readme: 'Fastify plugins are not followed',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'route-object-names',
    text: 'Routes are read on objects named app, router, routes or ending in Router; others, such as authRoutes, are not analysed.',
    readme: 'Routes are read on objects named',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'class-controllers',
    text: 'Methods of class controllers passed as handlers are not followed; they are listed as not checked.',
    readme: 'Methods of class controllers',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'followed-unowned',
    text: 'On a route judged only because a named handler or mounted router was followed, a record with no owner field is taken to be shared.',
    readme: 'a record with no owner field is taken to be shared',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'followed-email-owner',
    text: 'On those routes, ownership by email address (such as customerEmail) is not recognised.',
    readme: 'The same applies to ownership by email address',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'nested-create',
    text: "Creating a record under another user's parent, such as a task on someone else's board, is not checked.",
    readme: "Creating a record under another user's parent",
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'code-vulnerabilities',
    text: 'It does not look for XSS, SQL injection, CSRF, SSRF or similar code-level vulnerabilities.',
    readme: "It doesn't look for XSS, SQL injection, CSRF, SSRF or similar code-level vulnerabilities",
    gradeNote: 'XSS, SQL injection or other code vulnerabilities',
    applies: always,
  },
  {
    id: 'dependencies',
    text: 'Unless you run --online, which covers only npm packages the code imports, it does not check your dependencies for known vulnerabilities: use npm audit, pip-audit or Dependabot.',
    readme: "It doesn't check your dependencies for known vulnerabilities",
    gradeNote: 'vulnerable dependencies',
    applies: always,
  },
  {
    id: 'not-a-pentest',
    text: 'It is not a penetration test, and its legal-page checks are reminders, not legal advice.',
    readme: 'It is not a penetration test',
    applies: always,
  },
  {
    id: 'patterns',
    text: 'Logins, rate limiters and webhook checks are recognised by common names and libraries, so code written in an unusual way can be reported as missing (a false alarm) and code that only looks right can pass (a miss).',
    readme: 'Logins, rate limiters and webhook checks are recognised by common names and libraries',
    applies: always,
  },
  {
    id: 'admin-mail-depth',
    text: 'The admin-key and open-mail checks look at one handler and what it calls, so a gateway or private network can mean a false alarm; mail sent by calling a provider HTTP API directly is not recognised.',
    readme: 'The admin-key and open-mail checks look at one handler and what it calls',
    applies: (c) => c.ran.has('access'),
  },
  {
    id: 'sql-replay',
    text: 'SQL rules are read from the files in the repository, not from the database: dashboard changes and SQL built at run time are not seen, and migrations are ordered by file name.',
    readme: 'The SQL replay reads the files in your repository, not your database',
    applies: (c) => c.ran.has('database'),
  },
  {
    id: 'untrusted-names',
    text: 'Instruction-like names from the project are withheld by a list of phrases, which cannot catch every wording; the "untrusted data" label is the main protection.',
    readme: 'Withholding instruction-like names uses a list of phrases',
    applies: always,
  },
  {
    id: 'route-depth',
    text: 'Route analysis follows local imports 2 levels deep; dynamic imports and unusual route shapes may not be followed.',
    readme: 'Route analysis follows local imports 2 levels deep',
    applies: (c) => c.ran.has('access') || c.ran.has('costs'),
  },
  {
    id: 'api-only-legal',
    text: 'API-only backends can get legal-page warnings (privacy policy, terms) that may not apply to them.',
    readme: 'API-only backends can get legal-page warnings',
    applies: (c) => c.ran.has('legal'),
  },
  {
    id: 'tiny-project',
    text: 'A small project can get an A because there was little to find; only a folder with next to no code is left ungraded.',
    readme: 'A folder with next to no code is not graded',
    applies: (c) => c.report.filesScanned < 5,
  },
  {
    id: 'stack-deepest',
    text: 'JavaScript and TypeScript web apps (Next.js, Vite/React, Express and similar, with Supabase, Firebase, Prisma, Stripe, Razorpay and the common AI and email providers) are covered the deepest.',
    readme: 'Deepest:',
    applies: (c) =>
      hasFiles(c, ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.astro']),
  },
  {
    id: 'stack-python',
    text: 'Python (FastAPI, Flask, Django) is covered for secrets, AI costs, Stripe webhooks, Supabase and the web-app checks, less deeply than JavaScript and TypeScript.',
    readme: 'Good:',
    applies: (c) => hasFiles(c, ['.py']),
  },
  {
    id: 'stack-mobile',
    text: 'Expo and React Native apps get mobile versions of the checks. Gradle and Xcode project files are not read, and native Swift, Kotlin and Java code is not scanned at all.',
    readme: 'Mobile (new in 0.3.0):',
    applies: (c) => c.report.stack.some((s) => /expo|react native/i.test(s)),
  },
  {
    id: 'stack-basic',
    text: 'Ruby, PHP and Go are scanned for hard-coded secrets and a few patterns, but their frameworks and dependency files are not understood.',
    readme: 'Basic:',
    applies: (c) => hasFiles(c, ['.rb', '.php', '.go']),
  },
  {
    id: 'skipped-folders',
    text: 'Dependency and build folders (node_modules, dist, build, out, coverage, vendor, venv, target, generated and a few others) and hidden folders other than .github are not read.',
    readme: 'node_modules, dist, build, out, coverage, vendor, venv, target, generated',
    applies: always,
  },
  {
    id: 'skipped-files',
    text: 'Files over 1 MB, minified .min.js files, source maps and binary files are not read.',
    readme: 'Files over 1 MB, minified .min.js files, source maps and binary files',
    applies: always,
  },
  {
    id: 'unread-languages',
    text: 'Rust, Swift, Kotlin, Java, C#, C, C++, Dart, shell scripts, Terraform and other languages are not read; the files are listed as not checked.',
    readme: 'Code in Rust, Swift, Kotlin, Java, C#, C, C++, Dart, shell scripts, Terraform',
    applies: (c) => c.report.notRead?.some((n) => n.reason === 'language') === true,
  },
  {
    id: 'skipped-limits',
    text: 'Everything after the first 20,000 files, or after 128 MB of text in total, is not read.',
    readme: 'Everything after the first 20,000 files, or after 128 MB of text in total',
    applies: (c) => c.report.truncated || c.report.byteLimitReached === true,
  },
  {
    id: 'skipped-special',
    text: 'Symlinks, FIFOs and other special files are not read.',
    readme: 'Symlinks, FIFOs and other special files',
    applies: always,
  },
];

/**
 * The label of the security grade everywhere it is shown (terminal, report.md, PR comment, job summary, MCP). It
 * covers keys, database rules, access patterns, payments and AI costs, and nothing deeper, so it is not called
 * "Security": an A there means the basics are in place, not that the app is secure. The --json field stays
 * `grades.security`.
 */
export const SECURITY_GRADE_LABEL = 'Security basics';

/** The command that lists everything the scan cannot see, in .launchdoctor/report.md. */
export const SEE_BLIND_SPOTS = 'npx launch-doctor --report';

/** Should the scope line be shown under this security grade? Only for A and B, the grades that read as "secure". */
export function needsScopeLine(grade: string | null | undefined): boolean {
  return grade === 'A' || grade === 'B';
}

/**
 * The text under an A or B security grade: an A is not proof of security, what the grade covers, the blind spots it
 * never covers (from BLIND_SPOTS, so it says no more than docs/limits.md), and the command to see the rest. It fits
 * 3 lines of 80 columns with no room to spare (test/security-label.test.ts).
 */
export function securityScopeLine(
  report?: Pick<Report, 'categories'>,
  text: (t: string) => string = (t) => t,
  command: (c: string) => string = (c) => c,
): string {
  const notes = BLIND_SPOTS.flatMap((b) => (b.gradeNote ? [b.gradeNote] : []));
  const missed = uncheckedSecurity(report?.categories ?? []).map((c) => c.name);
  const noA = missed.length ? `No A while this is not checked: ${missed.join(', ')}. ` : '';
  const ran = report?.categories
    .filter((c) => c.applicable && !c.skipped && !c.notChecked)
    .flatMap((c) => (Object.hasOwn(SCOPE_WORDS, c.id) ? [SCOPE_WORDS[c.id]!] : []));
  const all = ran ?? Object.values(SCOPE_WORDS);
  const words = all.length < 2 ? (all[0] ?? 'nothing') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
  return (
    text(
      `${noA}An A is not proof your app is secure. It looks for mistakes in ${words}, not ${notes.join(', or ')}. More: `,
    ) + command(SEE_BLIND_SPOTS)
  );
}

const SCOPE_WORDS: Record<string, string> = {
  secrets: 'keys',
  database: 'database rules',
  access: 'access',
  payments: 'payments',
  costs: 'AI costs',
};
