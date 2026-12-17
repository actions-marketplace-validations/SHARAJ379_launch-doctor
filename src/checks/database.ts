import { detectAuth, detectDatabase } from '../detect.js';
import { isTestPath, type ProjectContext, type SourceFile } from '../project.js';
import type { Check, Location } from '../types.js';
import { lineAt, plural } from '../util.js';
import {
  appCode,
  at,
  emptyOutput,
  isExamplePath,
  isOtherProjectSql,
  isSqliteSql,
  NEW_MIGRATION,
  notApplicable,
  noteCut,
  where,
} from './common.js';
import { signedInWildcard } from './firebase-rules.js';
import { selfEscalations } from './supabase-escalation.js';
import { openness, replaySql } from './sql-replay.js';
import { analyzeStorage, PRIVATE_BUCKET_NAME } from './supabase-storage.js';

/**
 * Table names that suggest personal or private rows (the table version of PRIVATE_BUCKET_NAME). A "for select using
 * (true)" policy on one of them is a warning; on any other table (products, posts, categories) it is a reminder to
 * check, because public read access is often what the table is for.
 */
export const PERSONAL_TABLE_NAME =
  /^(?:.*_)?(?:profiles?|users?|accounts?|customers?|members?|orders?|payments?|invoices?|receipts?|transactions?|subscriptions?|billing|messages?|chats?|conversations?|emails?|contacts?|addresses?|phones?|notes?|documents?|files?|uploads?|attachments?|sessions?|tokens?|secrets?|api_keys?|keys|credentials?|private\w*|medical\w*|health\w*|patients?|appointments?|bookings?|reservations?|applications?|submissions?|leads?|employees?|payroll|salar(?:y|ies)|bank\w*|wallets?|cards?|identit(?:y|ies)|kyc|passports?|journals?|diar(?:y|ies)|feedback)(?:_.*)?$/i;

// ---------- Convex ----------

/** Public Convex functions that can change data. internalMutation / internalAction can't be called from outside. */
const CONVEX_PUBLIC_WRITE = /export\s+const\s+(\w+)\s*=\s*(mutation|action)\s*\(/g;
/** Ways a Convex function finds out who is calling. */
const CONVEX_AUTH =
  /ctx\.auth\b|getAuthUserId\s*\(|getAuthSessionId\s*\(|\b(?:requireUser|requireAuth|getCurrentUser|getUserOrThrow|ensureUser|assertUser|currentUser|checkAuth|getViewer|mustGetCurrentUser|getMe)\w*\s*\(/;

const isConvexFunctionFile = (f: SourceFile) =>
  /(^|\/)convex\/(?!_generated\/).+\.[cm]?[jt]s$/.test(f.path) && !isTestPath(f.path);

/** Public mutations and actions whose body never asks who the caller is, and whether each deletes documents. */
function unprotectedConvexFunctions(ctx: ProjectContext): { name: string; loc: Location; deletes: boolean }[] {
  const out: { name: string; loc: Location; deletes: boolean }[] = [];
  for (const f of ctx.files.filter(isConvexFunctionFile)) {
    const code = ctx.codeOf(f);
    const starts = [...code.matchAll(/^export\s/gm)].map((m) => m.index);
    for (const m of code.matchAll(CONVEX_PUBLIC_WRITE)) {
      const next = starts.find((i) => i > m.index) ?? code.length;
      const body = code.slice(m.index, next);
      if (CONVEX_AUTH.test(body)) continue;
      const deletes = /\bctx\.db\.delete\s*\(/.test(body);
      out.push({ name: m[1]!, loc: { file: f.path, line: lineAt(code, m.index) }, deletes });
    }
  }
  return out;
}

// ---------- Appwrite ----------

/** Document or collection permissions that let anyone (even signed-out visitors) write. */
const APPWRITE_OPEN = /Permission\.(write|create|update|delete)\s*\(\s*Role\.(any|guests)\s*\(\s*\)\s*\)/;
/** Update or delete rights for every signed-in user (create for everyone signed in is normal). */
const APPWRITE_USERS = /Permission\.(write|update|delete)\s*\(\s*Role\.users\s*\(\s*\)\s*\)/;
/** The same in appwrite.json (the Appwrite CLI config): "update(\"any\")". */
const APPWRITE_JSON_OPEN = /"(write|create|update|delete)\(\\"(any|guests)\\"\)"/;
const APPWRITE_JSON_USERS = /"(write|update|delete)\(\\"users\\"\)"/;
const isAppwriteConfig = (f: SourceFile) => /(^|\/)appwrite(?:\.config)?\.json$/.test(f.path);

function analyzeSupabaseSql(files: SourceFile[]) {
  const replay = replaySql(files);
  const policies: PolicyInfo[] = [];
  for (const p of replay.policies) {
    // Storage policies (storage.objects) are judged by the storage check, which knows about buckets. A restrictive
    // policy only narrows what other policies allow.
    if (p.schema === 'storage' || p.restrictive) continue;
    const conds = [p.using, p.check].filter((c): c is string => c !== null).map(openness);
    if (!conds.some((c) => c !== null)) continue;
    if (p.roles.length && p.roles.every((r) => r === 'service_role')) continue;
    // "auth.uid() is not null" and friends mean the same as "to authenticated using (true)".
    const signedInByRule = !conds.includes('all');
    // No "to ..." clause means the policy applies to everyone (public).
    const toEveryone = !signedInByRule && (!p.roles.length || p.roles.some((r) => r === 'anon' || r === 'public'));
    const toSignedIn = signedInByRule || p.roles.includes('authenticated');
    const writes = p.command !== 'select';
    let kind: PolicyInfo['kind'] | null = null;
    if (writes && toEveryone) kind = 'open-write';
    else if (writes && toSignedIn) kind = 'signed-in-write';
    else if (!writes && toEveryone) kind = 'public-read';
    else if (!writes && toSignedIn) kind = 'signed-in-read';
    const byRole = [p.using, p.check].some((c) => c !== null && /'anon'/.test(c));
    if (kind)
      policies.push({
        kind,
        name: p.name,
        table: p.table,
        loc: p.loc,
        ...(byRole ? { byRole } : {}),
        ...(kind === 'open-write' && p.command === 'insert' ? { insertOnly: true } : {}),
      });
  }

  const noRls = [...replay.tables.values()]
    .filter((t) => !replay.rls.has(t.name))
    .sort((a, b) =>
      a.loc.file < b.loc.file ? -1 : a.loc.file > b.loc.file ? 1 : (a.loc.line ?? 0) - (b.loc.line ?? 0),
    );
  const unsure = noRls.filter((t) => replay.dynamicRls?.covers(t));
  const missing = noRls.filter((t) => !replay.dynamicRls?.covers(t));
  return { created: replay.tables, missing, unsure, dynamicRls: replay.dynamicRls, policies };
}

interface PolicyInfo {
  /**
   * open-write: anyone can write · signed-in-write: any signed-in user can write every row ·
   * public-read: anyone can read · signed-in-read: any signed-in user can read every row
   */
  kind: 'open-write' | 'signed-in-write' | 'public-read' | 'signed-in-read';
  name: string;
  table: string;
  loc: Location;
  /** The rule is auth.role() = 'anon' rather than true. */
  byRole?: boolean;
  /** The policy is for insert only: anyone can add rows, but not read, change or delete them. */
  insertOnly?: boolean;
}

const policyLine = (p: { name: string; table: string; loc: Location }) =>
  `policy "${p.name}" on "${p.table}" (${where(p.loc)})`;

export const databaseCheck: Check = {
  id: 'database',
  name: 'Database & backups',
  weight: 3,
  ids: [
    'supabase-rls-missing',
    'supabase-open-policy',
    'supabase-signed-in-write-policy',
    'supabase-self-escalation-policy',
    'supabase-signed-in-read-policy',
    'supabase-public-read-policy',
    'supabase-public-read',
    'supabase-rls-dashboard',
    'supabase-public-bucket',
    'supabase-storage-open-write',
    'supabase-storage-dashboard',
    'firebase-open-rules',
    'firebase-signed-in-rules',
    'firebase-rules-console',
    'convex-public-mutation',
    'appwrite-open-permission',
    'appwrite-signed-in-write',
    'appwrite-permissions-console',
    'sqlite-on-serverless',
    'prisma-db-push',
    'backups',
  ],
  run(ctx) {
    const dbs = detectDatabase(ctx);
    if (!dbs.length) return notApplicable('No database found');
    const out = emptyOutput();

    const supabaseClient = ctx.usesAny(['@supabase/supabase-js', '@supabase/ssr', '@supabase/auth-helpers-nextjs']);
    const sqlFiles = ctx.files.filter(
      (f) => f.path.toLowerCase().endsWith('.sql') && !isSqliteSql(ctx, f) && !isOtherProjectSql(ctx, f),
    );

    // ---- Supabase Row Level Security ----
    if (supabaseClient || dbs.includes('Supabase')) {
      const { created, missing, unsure, dynamicRls, policies } = analyzeSupabaseSql(sqlFiles);
      const publicRead = policies.filter((x) => x.kind === 'public-read');
      if (!created.size) {
        out.manual.push({
          id: 'supabase-rls-dashboard',
          title: 'Turn on Row Level Security for every Supabase table',
          how: 'Open Supabase → Table Editor. Every table should show "RLS enabled", with policies so people can only see their own data. Without RLS, anyone with your public key can read and change every row.',
        });
      }
      if (dynamicRls) {
        const names = unsure.map((t) => t.name);
        const list = `${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}`;
        out.manual.push({
          id: 'supabase-rls-dashboard',
          title: `Can't tell from the code if Row Level Security is on${names.length ? ` for ${list}` : ''}`,
          how:
            `${where(dynamicRls.loc)} switches Row Level Security with SQL that is built while it runs (EXECUTE or format()), which Launch Doctor can't read. ` +
            'Open Supabase → Table Editor and check that every table shows "RLS enabled".',
        });
      }
      if (missing.length) {
        const names = missing.slice(0, 6).map((t) => t.name);
        const more = missing.length > 6 ? ` and ${missing.length - 6} more` : '';
        out.findings.push({
          id: 'supabase-rls-missing',
          subjects: missing.slice(0, 50).map((t) => `table:${t.name}`),
          severity: 'critical',
          title: `${plural(missing.length, 'Supabase table')} without Row Level Security: ${names.join(', ')}${more}`,
          display: {
            title:
              missing.length === 1
                ? `Anyone can read, change or delete every row in the ${names[0]} table`
                : `Anyone can read, change or delete every row in ${missing.length} tables (${names.slice(0, 3).join(', ')}${missing.length > 3 ? ', ...' : ''})`,
            reason: 'Row Level Security is off',
          },
          why: 'Your Supabase public (anon) key is inside your website, which is normal. But without Row Level Security, anyone holding that key can read, change or delete every row in these tables.',
          location: missing[0]!.loc,
          fixPrompt:
            `These Supabase tables don't have Row Level Security enabled: ${missing.map((t) => t.name).join(', ')}. ` +
            `Please write a new SQL migration that runs "alter table <name> enable row level security;" for each one, and add policies so signed-in users can only read and change their own rows (using auth.uid()). ` +
            `If a table is meant to be publicly readable (like a product list), add a read-only policy for it and no public write policy. Explain each policy in one plain-English sentence. ${NEW_MIGRATION}`,
        });
      } else if (created.size && !dynamicRls) {
        // A table anyone can read in full is not "passed", even with RLS on: count only the others.
        const openRead = new Set(publicRead.map((p) => p.table).filter((t) => created.has(t)));
        if (!openRead.size) out.passed.push(`Row Level Security is on for all ${plural(created.size, 'table')}`);
        else if (created.size > openRead.size)
          out.passed.push(
            `Row Level Security is on, with no policy that lets anyone read every row, for ${created.size - openRead.size} of ${plural(created.size, 'table')}`,
          );
      }

      const openWrite = policies.filter((x) => x.kind === 'open-write');
      for (const p of openWrite.slice(0, 3)) {
        out.findings.push({
          id: 'supabase-open-policy',
          subjects: [`table:${p.table}`],
          severity: 'critical',
          title: p.insertOnly
            ? `Supabase policy "${p.name}" lets anyone add rows to the ${p.table} table`
            : `Supabase policy "${p.name}" lets anyone change the ${p.table} table`,
          display: {
            title: p.insertOnly
              ? `Anyone can add rows to the ${p.table} table (they cannot read, edit or delete them)`
              : `Anyone can add, edit or delete rows in the ${p.table} table`,
            reason: `policy "${p.name}" allows it with ${p.byRole ? "auth.role() = 'anon'" : '(true)'}`,
          },
          why: p.insertOnly
            ? 'This policy lets anyone, even people who are not signed in, add rows. That is normal for a contact or feedback form, but without a limit on size and how often, someone can fill the table with junk. It does not let them read, change or delete rows.'
            : p.byRole
              ? "This policy's rule is auth.role() = 'anon', which every visitor who is not signed in passes, so anyone can write to this table with your public key."
              : 'This policy uses "true" as its rule, so anyone (even people who are not signed in) can add, edit or delete rows. That is as bad as having no Row Level Security at all.',
          location: p.loc,
          fixPrompt:
            `In ${where(p.loc)} the Supabase policy "${p.name}" on table "${p.table}" lets anyone write to it. ` +
            `Please replace it with policies that only let signed-in users change their own rows (e.g. using (auth.uid() = user_id)), and keep public read access only if the data is meant to be public. ${NEW_MIGRATION}`,
        });
      }
      noteCut(out, 'supabase-open-policy', 3, openWrite.map(policyLine));
      const signedInWrite = policies.filter((x) => x.kind === 'signed-in-write');
      for (const p of signedInWrite.slice(0, 3)) {
        out.findings.push({
          id: 'supabase-signed-in-write-policy',
          subjects: [`table:${p.table}`],
          severity: 'warning',
          title: `Supabase policy "${p.name}": any signed-in user can change every row in ${p.table}`,
          why: 'The policy is limited to signed-in users, but its rule is "true". Anyone who creates a free account can edit or delete other people\'s rows.',
          location: p.loc,
          fixPrompt:
            `In ${where(p.loc)} the Supabase policy "${p.name}" on "${p.table}" lets any signed-in user write any row. ` +
            `Please change it so users can only change rows they own (e.g. using (auth.uid() = user_id) with check (auth.uid() = user_id)), adding a user_id column if the table needs one. ${NEW_MIGRATION}`,
        });
      }
      noteCut(out, 'supabase-signed-in-write-policy', 3, signedInWrite.map(policyLine));
      const escalations = selfEscalations(sqlFiles);
      for (const p of escalations.slice(0, 3)) {
        const columns = p.columns.join(', ');
        out.findings.push({
          id: 'supabase-self-escalation-policy',
          subjects: [`table:${p.table}`],
          severity: 'warning',
          title: `Supabase policy "${p.name}": users may be able to change ${columns} on their own row in ${p.table}`,
          display: {
            title: `Users may be able to give themselves more access: they can update ${columns} in ${p.table}`,
            reason: `policy "${p.name}" allows updating their whole row`,
          },
          why:
            `This policy lets a signed-in user update their own row in ${p.table}, and ${p.table} has ${p.columns.length === 1 ? `a column called ${columns}` : `columns called ${columns}`}. ` +
            'Row Level Security picks the rows, not the columns, so the user can set those too (for example role to admin) unless something else stops it. No revoke or trigger that would stop it was found in your SQL files.',
          location: p.loc,
          fixPrompt:
            `In ${where(p.loc)} the Supabase policy "${p.name}" lets users update their own row in "${p.table}", which has ${columns}. ` +
            `Please write a new SQL migration that stops users from changing ${columns}: either "revoke update on public.${p.table} from anon, authenticated" followed by "grant update (<only the columns users may edit>) on public.${p.table} to authenticated", ` +
            `or a BEFORE UPDATE trigger that raises an error when one of them changes and the request is not from the service role. Check that editing a normal profile field still works. ${NEW_MIGRATION}`,
        });
      }
      noteCut(out, 'supabase-self-escalation-policy', 3, escalations.map(policyLine));
      const signedInRead = policies.filter((x) => x.kind === 'signed-in-read');
      for (const p of signedInRead.slice(0, 3)) {
        out.findings.push({
          id: 'supabase-signed-in-read-policy',
          subjects: [`table:${p.table}`],
          severity: 'warning',
          title: `Supabase policy "${p.name}": any signed-in user can read every row in ${p.table}`,
          why:
            'The policy is limited to signed-in users, but its rule is "true". Anyone who creates a free account can read every row, ' +
            "including other people's data. This is how many AI-built apps have leaked their users' emails, messages and orders.",
          location: p.loc,
          fixPrompt:
            `In ${where(p.loc)} the Supabase policy "${p.name}" on "${p.table}" lets any signed-in user read every row. ` +
            `Please write a new SQL migration that drops it and creates a policy that only lets users read their own rows: ` +
            `create policy "Users read their own ${p.table}" on public.${p.table} for select to authenticated using ((select auth.uid()) = user_id); ` +
            `adding a user_id uuid column (references auth.users, default auth.uid()) if the table doesn't have one. ` +
            `If every signed-in user really is meant to see every row (for example a shared list of categories), keep the policy, tell me so, and explain why that data is safe to share. ${NEW_MIGRATION}`,
        });
      }
      noteCut(out, 'supabase-signed-in-read-policy', 3, signedInRead.map(policyLine));
      // ---- Supabase Storage ----
      const storage = analyzeStorage(ctx);
      const privateLooking = storage.buckets.filter((b) => PRIVATE_BUCKET_NAME.test(b.name));
      for (const b of privateLooking.slice(0, 3)) {
        out.findings.push({
          id: 'supabase-public-bucket',
          severity: 'warning',
          title: `Supabase Storage bucket "${b.name}" is public, but its name suggests private files`,
          why:
            'Every file in a public bucket can be downloaded by anyone who has its URL, with no sign-in and no policy check. ' +
            'URLs end up in emails, logs and browser history, and names are often easy to guess. Invoices, IDs and documents should not be there.',
          location: b.loc,
          fixPrompt:
            `In ${where(b.loc)} the Supabase Storage bucket "${b.name}" is made public. ` +
            `Please make it private (a new migration that sets public = false, or supabase/config.toml, or Supabase → Storage → bucket settings), ` +
            `add storage.objects policies so users can only read their own files (for example: for select to authenticated using (bucket_id = '${b.name}' and (select auth.uid())::text = (storage.foldername(name))[1])), ` +
            `store each user's files under a folder named after their user id, and serve files with supabase.storage.from('${b.name}').createSignedUrl(path, 60) instead of getPublicUrl(). ` +
            `If these files really are meant to be public, keep it and tell me why that is safe. ${NEW_MIGRATION}`,
        });
      }
      noteCut(
        out,
        'supabase-public-bucket',
        3,
        privateLooking.map((b) => `bucket "${b.name}" (${where(b.loc)})`),
      );
      for (const p of storage.policies.slice(0, 3)) {
        const scope = p.buckets.length
          ? `the ${p.buckets.map((b) => `"${b}"`).join(', ')} bucket${p.buckets.length > 1 ? 's' : ''}`
          : 'every bucket';
        const who = p.signedIn ? 'any signed-in user' : 'anyone, even signed-out visitors,';
        const what = p.insertOnly ? 'upload files to' : 'replace or delete every file in';
        out.findings.push({
          id: 'supabase-storage-open-write',
          severity: p.signedIn || p.insertOnly ? 'warning' : 'critical',
          display: {
            title: `${p.signedIn ? 'Any signed-in user' : 'Anyone'} can ${what} ${scope}`,
            reason: p.insertOnly ? 'uploads need no sign-in' : `policy "${p.name}" doesn't check who owns a file`,
          },
          title: `Supabase Storage policy "${p.name}" lets ${who.replace(/,$/, '')} ${what} ${scope}`,
          why: p.insertOnly
            ? 'Signed-out visitors can upload as many files as they like: your storage bill grows, and your bucket can be used to host spam or malware under your domain.'
            : `The policy only checks which bucket a file is in, not who owns it, so ${who.replace(/,$/, '')} can overwrite or delete other people's files.`,
          location: p.loc,
          fixPrompt:
            `In ${where(p.loc)} the Supabase Storage policy "${p.name}" on storage.objects lets ${who} ${what} ${scope}. ` +
            `Please write a new SQL migration that drops it and creates policies for authenticated users only, limited to their own folder: ` +
            `using (bucket_id = '${p.buckets[0] ?? '<bucket>'}' and (select auth.uid())::text = (storage.foldername(name))[1]) ` +
            `(and the same condition in "with check" for uploads), and upload each user's files under a folder named after their user id. ${NEW_MIGRATION}`,
        });
      }
      noteCut(
        out,
        'supabase-storage-open-write',
        3,
        storage.policies.map((p) => `policy "${p.name}" (${where(p.loc)})`),
      );
      if (storage.usesStorage) {
        const others = storage.buckets.filter((b) => !PRIVATE_BUCKET_NAME.test(b.name)).map((b) => b.name);
        out.manual.push({
          id: 'supabase-storage-dashboard',
          title: others.length
            ? `Public Supabase Storage buckets: ${others.slice(0, 5).join(', ')}${others.length > 5 ? ` and ${others.length - 5} more` : ''}. Make sure nothing private goes in them`
            : 'Check your Supabase Storage buckets on the dashboard',
          how:
            'Open Supabase → Storage. A bucket marked "Public" serves every file to anyone with its URL, with no sign-in. ' +
            'Keep only things like avatars and product images there; anything personal (documents, invoices, IDs, private messages) belongs in a private bucket with policies, served with signed URLs. ' +
            'Buckets created in the dashboard are not in your code, so Launch Doctor cannot see them. Then open Storage → Policies and check that no policy lets signed-out visitors upload, replace or delete files.',
        });
      }

      // A "for select using (true)" policy is judged like a public bucket: by what the table's name suggests. On a
      // name that sounds personal (orders, messages, profiles) it is a warning, the same as a private-sounding public
      // bucket and as "to authenticated using (true)", which is narrower; on any other table it is a reminder.
      const personalRead = publicRead.filter((x) => PERSONAL_TABLE_NAME.test(x.table));
      for (const p of personalRead.slice(0, 3)) {
        out.findings.push({
          id: 'supabase-public-read-policy',
          subjects: [`table:${p.table}`],
          severity: 'warning',
          title: `Supabase policy "${p.name}": anyone can read every row in ${p.table}, and its name suggests personal data`,
          display: {
            title: `Anyone, even signed out, can read every row in the ${p.table} table`,
            reason: `policy "${p.name}" allows reads with (true)`,
          },
          why:
            `This policy lets everyone, even people who are not signed in, read every row of ${p.table} with your public (anon) key. ` +
            'Row Level Security is on, but this policy opens the whole table for reading. That is fine for a product list, but the name suggests rows that belong to someone.',
          location: p.loc,
          fixPrompt:
            `In ${where(p.loc)} the Supabase policy "${p.name}" on "${p.table}" lets anyone, even signed-out visitors, read every row. ` +
            `Please write a new SQL migration that drops it and creates a policy that only lets users read their own rows: ` +
            `create policy "Users read their own ${p.table}" on public.${p.table} for select to authenticated using ((select auth.uid()) = user_id); ` +
            `adding a user_id uuid column (references auth.users, default auth.uid()) if the table doesn't have one. ` +
            `If this table really is meant to be public (nothing in it belongs to a user), keep the policy, tell me so, and explain why that data is safe to share. ${NEW_MIGRATION}`,
        });
      }
      noteCut(out, 'supabase-public-read-policy', 3, personalRead.map(policyLine));
      const publicReadTables = [
        ...new Set(publicRead.filter((x) => !PERSONAL_TABLE_NAME.test(x.table)).map((x) => x.table)),
      ];
      const unlisted = publicReadTables.slice(5);
      for (const table of publicReadTables.slice(0, 5)) {
        out.manual.push({
          id: 'supabase-public-read',
          title: `Anyone can read every row of ${table}; make sure that is intended${
            table === publicReadTables[4] && unlisted.length
              ? ` (and ${unlisted.length} more: ${unlisted.join(', ')})`
              : ''
          }`,
          how: `A "for select using (true)" policy makes ${table} readable by everyone, even signed-out visitors. That's fine for things like a product list, but not for anything personal (emails, orders, messages).`,
        });
      }
    }

    // ---- Firebase security rules ----
    if (dbs.includes('Firebase')) {
      const ruleFiles = ctx.files.filter((f) =>
        /(^|\/)(firestore|storage)\.rules$|(^|\/)database\.rules\.json$|\.rules$/.test(f.path),
      );
      let openFound = false;
      for (const f of ruleFiles) {
        const testMode = /request\.time\s*<\s*timestamp\.date\s*\(/.exec(f.content);
        // Any rule that allows writing (write/create/update/delete) to everyone.
        const openAll =
          /allow\s+[\w\s,]*\b(?:write|create|update|delete)\b[\w\s,]*:\s*if\s+true\s*;|allow\s+[\w\s,]*\b(?:write|create|update|delete)\b[\w\s,]*;/.exec(
            f.content,
          );
        const rtdbOpen = f.path.endsWith('.json') ? /"\.write"\s*:\s*true/.exec(f.content) : null;
        const hit = testMode ?? openAll ?? rtdbOpen;
        if (!hit) continue;
        openFound = true;
        const loc = { file: f.path, line: lineAt(f.content, hit.index) };
        out.findings.push({
          id: 'firebase-open-rules',
          severity: 'critical',
          title: testMode ? 'Firebase is still in "test mode"' : 'Firebase rules let anyone write to your database',
          display: testMode
            ? {
                title: 'Anyone can read and change all your data: Firebase is in test mode',
                reason: 'and the app stops working when the date runs out',
              }
            : {
                title: 'Anyone can change or delete your data: Firebase rules allow it',
                reason: 'writes need no sign-in',
              },
          why: testMode
            ? 'Test-mode rules let anyone on the internet read and change all your data until the date runs out — then your app suddenly stops working for everyone.'
            : 'These rules allow anyone, even people who are not signed in, to change or delete your data.',
          location: loc,
          fixPrompt:
            `My Firebase security rules in ${where(loc)} are wide open${testMode ? ' (test mode with a date)' : ''}. ` +
            `Please rewrite them so only signed-in users can read and write their own documents (match on request.auth.uid), public data is read-only, and everything else is denied by default. ` +
            `Explain each rule in plain English and tell me how to test them with the Firebase Emulator before deploying.`,
        });
      }
      for (const f of ruleFiles) {
        if (out.findings.some((x) => x.id === 'firebase-open-rules' && x.location?.file === f.path)) continue;
        const hit = signedInWildcard(f.content);
        if (!hit) continue;
        openFound = true;
        const loc = { file: f.path, line: lineAt(f.content, hit.index) };
        const what = hit.writes ? 'read, change or delete' : 'read';
        out.findings.push({
          id: 'firebase-signed-in-rules',
          severity: hit.writes ? 'critical' : 'warning',
          title: `Firebase rules let any signed-in user ${what} ${hit.storage ? 'every file' : 'your whole database'}`,
          display: {
            title: `Anyone who signs up can ${what} ${hit.storage ? 'all your files' : 'all your data'}`,
            reason: `${hit.path} only checks request.auth != null`,
          },
          why: `The rule on ${hit.path} covers ${hit.storage ? 'every file in the bucket' : 'every document in the database'}, and its only condition is that the caller is signed in. It does not check who owns the data. If people can create an account, a stranger can ${what} everyone's ${hit.storage ? 'files' : 'data'}.`,
          location: loc,
          fixPrompt:
            `My Firebase security rules in ${where(loc)} allow ${hit.writes ? 'writes' : 'reads'} on ${hit.path} to any signed-in user. ` +
            `Please replace the catch-all with one rule per collection or folder that compares request.auth.uid with the owner, keep shared data read-only where that is intended, and deny everything else. ` +
            `Explain each rule in plain English and tell me how to test them with the Firebase Emulator before deploying.`,
        });
      }
      if (!ruleFiles.length) {
        out.manual.push({
          id: 'firebase-rules-console',
          title: 'Check your Firebase security rules',
          how: 'Open Firebase Console → Firestore/Storage → Rules. If they say "allow read, write: if true" or have a request.time date, your data is open to everyone.',
        });
      } else if (!openFound) {
        out.passed.push('Firebase security rules are not wide open');
      }
    }

    // ---- Convex: public functions that never check who is calling ----
    if (dbs.includes('Convex')) {
      const convexFiles = ctx.files.filter(isConvexFunctionFile);
      // Only an app with accounts has a "who is calling" to check; a public guestbook may write without one.
      const hasAccounts =
        !!detectAuth(ctx) ||
        ctx.uses('@convex-dev/auth') ||
        convexFiles.some((f) => /ctx\.auth\b|getAuthUserId\s*\(/.test(ctx.codeOf(f)));
      const anyPublicWrite = convexFiles.some((f) => new RegExp(CONVEX_PUBLIC_WRITE.source).test(ctx.codeOf(f)));
      // Without accounts, adding a document may be the point (a guestbook); deleting one for anyone is not.
      const open = unprotectedConvexFunctions(ctx).filter((f) => hasAccounts || f.deletes);
      if (open.length) {
        const names = open.slice(0, 5).map((o) => o.name);
        const more = open.length > 5 ? ` and ${open.length - 5} more` : '';
        out.findings.push({
          id: 'convex-public-mutation',
          severity: 'warning',
          title: `${plural(open.length, 'Convex function')} anyone can call without signing in: ${names.join(', ')}${more}`,
          why: 'Every mutation and action exported from your convex/ folder is a public API. Your Convex URL is inside your app, so anyone can call these directly, signed in or not. These never check who is calling, so anyone can change or delete data through them.',
          location: open[0]!.loc,
          fixPrompt:
            `These Convex functions never check who is calling: ${open.map((o) => `${o.name} (${where(o.loc)})`).join(', ')}. For each one:\n` +
            `1. At the top of the handler, add: const identity = await ctx.auth.getUserIdentity(); if (!identity) throw new Error("Not signed in");\n` +
            `2. Before changing a document, check that it belongs to the signed-in user.\n` +
            `3. If a function is only called by other Convex functions, crons or the scheduler, make it an internalMutation or internalAction instead, so it can't be called from outside.\n` +
            `Explain each change in one sentence.`,
        });
      } else if (hasAccounts && anyPublicWrite) {
        out.passed.push('Convex mutations check who is calling');
      }
    }

    // ---- Appwrite permissions ----
    if (dbs.includes('Appwrite')) {
      const inCode = (re: RegExp, max: number) => [
        ...ctx.findCode(re, appCode, max),
        ...ctx.find(re === APPWRITE_OPEN ? APPWRITE_JSON_OPEN : APPWRITE_JSON_USERS, isAppwriteConfig, max),
      ];
      const open = inCode(APPWRITE_OPEN, 50);

      const signedIn = inCode(APPWRITE_USERS, 50);
      for (const m of open.slice(0, 3)) {
        const action = m.match[1]!;
        const who = m.match[2] === 'guests' ? 'signed-out visitors' : 'anyone';
        const createOnly = action === 'create';
        out.findings.push({
          id: 'appwrite-open-permission',
          severity: createOnly ? 'warning' : 'critical',
          display: {
            title: createOnly
              ? `Anyone can fill your Appwrite collection with junk: ${who} can create documents`
              : `Anyone can ${action === 'write' ? 'change and delete' : action} your Appwrite data`,
            reason: `permission is granted to "${m.match[2]}"`,
          },
          title: createOnly
            ? `Appwrite lets ${who} create documents (${action} for ${m.match[2]})`
            : `Appwrite lets ${who} ${action === 'write' ? 'change and delete' : action} your data`,
          why: createOnly
            ? 'Anyone, even people who are not signed in, can add documents here. Fine for something like a contact form, but bots can fill it with junk unless you add a captcha or rate limit.'
            : 'This permission is granted to "any" (or guests), so anyone on the internet can use your public project ID to change or delete these documents, without signing in.',
          location: at(m),
          fixPrompt:
            `In ${where(at(m))} an Appwrite permission gives "${action}" to Role.${m.match[2]}(). ` +
            `Please change it so only the document's owner can update or delete it (Permission.update(Role.user(userId)), Permission.delete(Role.user(userId))), ` +
            `keep public read only if the data is meant to be public, and turn on "Document security" for the collection if documents need per-user permissions. Explain each permission in one sentence.`,
        });
      }
      noteCut(
        out,
        'appwrite-open-permission',
        3,
        open.map((m) => where(at(m))),
      );
      for (const m of signedIn.slice(0, 3)) {
        out.findings.push({
          id: 'appwrite-signed-in-write',
          severity: 'warning',
          title: `Appwrite: any signed-in user can ${m.match[1] === 'write' ? 'change and delete' : m.match[1]} these documents`,
          why: `The permission is granted to Role.users(), which means every account. Anyone who creates a free account can edit or delete other people's documents.`,
          location: at(m),
          fixPrompt:
            `In ${where(at(m))} an Appwrite permission gives "${m.match[1]}" to Role.users(), so every signed-in user can change every document. ` +
            `Please give update and delete rights only to the owner (Role.user(userId)) when creating each document, with "Document security" turned on for the collection.`,
        });
      }
      noteCut(
        out,
        'appwrite-signed-in-write',
        3,
        signedIn.map((m) => where(at(m))),
      );
      const anyPermissions =
        ctx.findCode(/Permission\.\w+\s*\(\s*Role\./, appCode, 1).length > 0 ||
        ctx.files.some((f) => isAppwriteConfig(f) && /\$permissions|"permissions"/.test(f.content));
      if (!anyPermissions) {
        out.manual.push({
          id: 'appwrite-permissions-console',
          title: 'Check your Appwrite collection and bucket permissions',
          how: 'Open the Appwrite Console → Databases → each collection → Settings → Permissions (and Storage → each bucket). "Any" with create, update or delete lets anyone change your data; give those rights to users or to the document owner instead.',
        });
      } else if (!open.length && !signedIn.length) {
        out.passed.push("Appwrite permissions don't let anyone change other people's data");
      }
    }

    // ---- SQLite on serverless hosting ----
    const prismaSqlite = ctx.find(
      /provider\s*=\s*"sqlite"/,
      (f) => f.path.endsWith('.prisma') && !isExamplePath(f.path),
      1,
    )[0];
    const sqliteLib = ctx.usesAny(['better-sqlite3', 'sqlite3']);
    // Serverless hosting only when the project says so (its config file or adapter). A plain Next.js app may run on
    // a server with a disk (a Dockerfile, a VPS, `next start`), where SQLite works, so Next.js alone is not enough.
    const serverless =
      ctx.hasPath(/(^|\/)(vercel\.json|netlify\.toml|serverless\.ya?ml|wrangler\.toml|amplify\.ya?ml)$/) ||
      ctx.usesAny([
        '@vercel/node',
        '@netlify/functions',
        '@opennextjs/cloudflare',
        '@cloudflare/next-on-pages',
        'serverless-http',
      ]);
    if ((prismaSqlite || sqliteLib) && serverless) {
      const loc = prismaSqlite ? { file: prismaSqlite.file.path, line: prismaSqlite.line } : undefined;
      out.findings.push({
        id: 'sqlite-on-serverless',
        severity: 'warning',
        title: 'Your database is a file on disk (SQLite)',
        why: "That works on your laptop, but hosts like Vercel and Netlify don't keep files between requests, so saved data disappears or writes fail once you deploy. Use a hosted database, or a server with a permanent disk.",
        location: loc,
        fixPrompt:
          `My app uses SQLite (a database stored in a file)${loc ? ` — see ${where(loc)}` : ''}, and I want to deploy it to serverless hosting like Vercel. ` +
          `Help me switch to a hosted database (for example Neon or Supabase Postgres, or Turso if I want to stay with SQLite). ` +
          `Update the database config and environment variables, create proper migrations, and explain how to copy my existing data across.`,
      });
    }

    // ---- Risky schema changes ----
    if (dbs.includes('Prisma')) {
      const usesDbPush = ctx.scripts.some((s) => /prisma\s+db\s+push/.test(s));
      const dataLoss = ctx.scripts.some((s) => /--accept-data-loss/.test(s));
      const hasMigrations = ctx.hasPath(/(^|\/)prisma\/migrations\//);
      if (dataLoss || (usesDbPush && !hasMigrations)) {
        out.findings.push({
          id: 'prisma-db-push',
          severity: 'warning',
          title: dataLoss
            ? 'Your scripts run database changes with --accept-data-loss'
            : 'Database changes use "prisma db push" instead of migrations',
          why: '"db push" changes your live database to match your code, and can silently delete columns and the data in them. Migrations keep a history and let you review changes before they hit real data.',
          location: { file: 'package.json' },
          fixPrompt:
            `My project changes the database with "prisma db push"${dataLoss ? ' and --accept-data-loss' : ''}. Before launch I want safe migrations instead. ` +
            `Please create a baseline migration from my current schema with "prisma migrate dev", update my package.json scripts to use "prisma migrate deploy" in production, ` +
            `remove --accept-data-loss, and explain the new workflow for changing the schema later.`,
        });
      } else if (hasMigrations) {
        out.passed.push('Database changes are tracked with migrations');
      }
    }

    // ---- Backups (can't be seen from code) ----
    const how = dbs.includes('Supabase')
      ? 'In Supabase → Database → Backups, check that backups exist for your plan (free projects may not include them). Download or restore one once to be sure it works.'
      : dbs.includes('Firebase')
        ? 'Turn on scheduled Firestore backups (Google Cloud → Firestore → Disaster recovery), then restore one into a test project once.'
        : dbs.includes('Convex')
          ? 'In the Convex dashboard → your production deployment → Backups, turn on periodic backups, then download or restore one once to be sure it works.'
          : dbs.includes('Appwrite')
            ? 'Turn on database backups in the Appwrite Console (Databases → Backups), or back up your server volumes if you host Appwrite yourself, then restore one into a test project once.'
            : 'Turn on automatic daily backups with your database host, then restore one into a test database once to prove it works.';
    out.manual.push({ id: 'backups', title: 'Turn on automatic backups and test a restore', how });

    return out;
  },
};
