# Limits: what Launch Doctor cannot do

Part of the [Launch Doctor](../README.md) documentation.

## Read this first

Launch Doctor is a **quick checklist with teeth, not a security audit**. Please trust it accordingly:

- **It reads your code with pattern rules.** It does not run your app, log in, or understand your business logic. It will sometimes flag code that is fine (a false alarm) and sometimes miss a real problem.
- **It cannot see your production settings.** Environment variables in Vercel or Netlify, and settings in the Supabase, Firebase or Stripe dashboards, are invisible to it. A typo in a production key or URL will not be caught.
- **A grade A means "none of the problems we look for were found"**, not "your app is secure".
- **It is new.** Version 0.x, first released in November 2026, maintained by one person. The checks are tested (see [How it is tested](accuracy.md#how-it-is-tested)), but it has not yet been used on many real projects, so expect rough edges and please [report them](https://github.com/SHARAJ379/Launch-Doctor/issues).

The full list is in [What it cannot do](#what-it-cannot-do).

## What it cannot do

Launch Doctor is useful because it is fast and specific. That also means it has clear blind spots. If any of these matter for your app, use another tool or a human review as well.

**Fast mode and hooks check less than a full scan**
- `--changed`, `--staged` and the hooks report only on the files that changed, so project-wide problems and anything caused by a change in another file are missed. See [Hooks and fast mode](ai-tools.md#hooks-and-fast-mode) for the list. They are a safety net while you work, not a replacement for a full run before launch.

**Payments webhooks**
- A webhook route whose own file never mentions Stripe is not flagged as an unverified Stripe webhook. The route path says "webhook", but the Stripe client is in another file (for example `lib/stripe.ts`), and the same path could belong to Clerk, HubSpot or any other service. A file that imports Stripe, creates a client or has `stripe` in its path is checked.

**It doesn't see your running app or your production settings**
- Production environment variables (Vercel, Netlify, Render and others) are invisible. A malformed URL, a wrong key or a bad model name in production will not be caught.
- Settings made in the Supabase, Firebase or Stripe dashboards are invisible. Tables created in the Supabase dashboard (rather than in SQL migrations in your repo) can't be checked for Row Level Security from the code, so you only get a reminder (`scan` can at least test whether they can be read on your live site). The same goes for Storage buckets made public in the dashboard: you get a checklist item to review them.
- It doesn't run your app, call your API or read your logs (apart from the `GET` requests of `scan`), so errors that only happen at runtime are not found.

**It doesn't do a full security review**
- Its authorization checks (the `access` category) look for specific, common patterns, not every way access control can fail. They follow one handler at a time: a sign-in check, an owner filter or a permission check done somewhere they can't see (a shared data-access layer, a database rule set up in a dashboard, an ORM extension) is invisible to them, so they may raise a false alarm. Endpoints that are meant to be public are skipped by name or URL: sign-in flows and webhooks, and public forms (`subscribe`, `contact_submit`, `newsletter_signup`, `join_waitlist` and similar) as long as they only add a submission (one that deletes, overwrites or lists records is checked; a delete picked by a secret token, such as an unsubscribe link, is accepted). A form is only recognised when the name is the action itself: `subscribers_delete`, `contacts_export` or `feedback_admin_list`, or anything else that also says delete, update, edit, export, list, admin, remove or all, is still checked. A handler that compares the wrong ids, checks the wrong role, or writes something harmless-looking next to the real query may pass. In Express apps, handlers passed by name and routers mounted from another file are followed; one that cannot be followed is listed under "check yourself" as not checked. `app.use(...)` sign-in still covers only what is registered after it. Some shapes are missed (see **Express routes** below). A sign-in helper only counts when it appears in the code (an import alone doesn't count), but a call whose result is never checked still counts. Apart from that, the access-control rules it understands are Supabase RLS in SQL files, Firebase rules files, Appwrite permissions, and whether Convex functions check who is calling.
- It doesn't look for XSS, SQL injection, CSRF, SSRF or similar code-level vulnerabilities.
- It doesn't check your dependencies for known vulnerabilities, unless you pass `--online`. That opt-in check covers npm packages your code imports (versions from `package-lock.json`, or the lowest version in `package.json`), not Python packages, `pnpm-lock.yaml` or `yarn.lock`, and it needs the network. Use `npm audit`, `pip-audit` or Dependabot as well.
- It is not a penetration test, and its legal-page checks are reminders, not legal advice.

**Express routes**
These are not reported, so their absence from a report says nothing about them:
- Chained routes are read when the path is written in the call, as in `app.route("/notes").post(...)`. With the path in a variable they are not analysed.
- Fastify plugins are not followed. Routes registered as `fastify.post(...)` are read, with sign-in from a `preHandler` or `onRequest` option or from an earlier `addHook` in the same file. Prefixes and sign-in added with `register`, and routes declared with `fastify.route({ ... })`, are not read. If another file adds a sign-in hook, a route without its own is listed as not checked.
- Routes are read on objects named `app`, `router`, `routes` or ending in `Router`. Others (for example `authRoutes.post(...)`) are not analysed. Mounting such a router may be listed as not checked.
- Methods of class controllers (`const notes = new NotesController(); app.post("/notes", notes.create)`) are not followed. They are listed as not checked.
- On a route judged only because a named handler or a mounted router was followed, a record with no owner field is taken to be shared. So "any signed-in user can delete any employee" is not reported there.
- The same applies to ownership by email address (`customerEmail`): it is not recognised as an owner field on those routes.
- Creating a record under another user's parent, such as adding a task to someone else's board by its id, is not checked. Once the mount's sign-in is seen, such a route is not reported at all.

**It decides by patterns, so it can be wrong both ways**
- Logins, rate limiters and webhook checks are recognised by common names and libraries. Code written in an unusual way may be reported as missing (a false alarm), and code that only looks right may pass (a miss).
- The admin-key and open-mail checks look at one handler and what it calls. A gateway, a private network or a check done where the code can't be followed is invisible, so they can raise a false alarm. Mail sent by calling a provider's HTTP API directly is not recognised.
- The SQL replay reads the files in your repository, not your database: changes made in the dashboard, and anything done by SQL built at run time, are not seen. Migrations are ordered by file name.
- Withholding instruction-like names uses a list of phrases, which cannot catch every wording. The "untrusted data" label is the main protection.
- Route analysis follows local imports 2 levels deep. Dynamic imports and unusual route shapes may not be followed.
- API-only backends can get legal-page warnings (privacy policy, terms) that may not apply to them.
- A folder with next to no code is not graded. A small project can still get an A because there was little to find.

**Coverage depends on your stack**
- **Deepest:** JavaScript and TypeScript web apps (Next.js, Vite/React, Express and similar), with Supabase, Firebase, Prisma, Stripe, Razorpay, and the common AI and email providers.
- **Good:** Python (FastAPI, Flask, Django): secrets, AI costs, Stripe webhooks, Supabase and the web-app checks. Clerk, Convex, Appwrite, Paddle and Lemon Squeezy have their own checks (new in 0.3.0, so less tried than the ones above).
- **Mobile (new in 0.3.0):** Expo and React Native apps get mobile versions of the checks. Launch Doctor reads the Expo config (`app.json`, `app.config.*`), `AndroidManifest.xml` and `Info.plist`; Gradle and Xcode project files are not read, and native Swift, Kotlin and Java code is not scanned at all.
- **Basic:** Ruby, PHP and Go are scanned for hard-coded secrets and a few patterns, but their frameworks and dependency files are not understood.

**It skips some files**
- `node_modules`, `dist`, `build`, `out`, `coverage`, `vendor`, `venv`, `target`, `generated` and a few other build or dependency folders, and hidden folders other than `.github` (such as `.venv`, `.next` and Launch Doctor's own `.launchdoctor`). Two exceptions are searched for keys, and nothing else: `build` and `generated` folders under `src/` (the report lists them as partly checked), and the settings files of common AI coding tools, such as `.cursor/mcp.json`, `.vscode/mcp.json` and `.claude/settings.json`. Such a file is left alone when git ignores it.
- Files over 1 MB, minified `.min.js` files, source maps and binary files. Built JavaScript under a `public/` folder is the exception: it is searched for keys (up to 5 MB a file), and nothing else.
- Code in Rust, Swift, Kotlin, Java, C#, C, C++, Dart, shell scripts, Terraform and other languages not named under "Coverage depends on your stack". The report lists these files, and everything else it could not read, as not checked.
- Everything after the first 20,000 files, or after 128 MB of text in total (the report says when either happens).
- Symlinks, FIFOs and other special files. With `--history`, old versions of UTF-16 files are not searched, because git treats them as binary.

For apps that handle significant money or sensitive personal or health data, use Launch Doctor as a first pass and get a human security review.

The same limits mapped to the OWASP Top 10 are in [coverage.md](coverage.md). The `coverage` MCP tool reports the ones that apply to a project.
