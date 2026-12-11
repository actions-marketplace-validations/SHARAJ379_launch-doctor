# Launch Doctor report for Django-SAAS-Boilerplate

Launch Doctor 0.0.0, 2026-01-01. Almost ready: fix 7 things to get an A.

**Security basics:** B · **Launch readiness:** B · overall B (86/100)

An A is not proof your app is secure. It looks for mistakes in keys, access and payments, not XSS, SQL injection or other code vulnerabilities, or vulnerable dependencies. More: `npx launch-doctor --report`

0 critical problems · 7 warnings · 10 to check by hand

## What was checked

- 185 files checked.
- Not applicable: AI &amp; API costs \(No paid AI or SMS APIs found\); Email delivery \(Your app doesn't send email\).
- Not checked: 1 shell file \(build\_files.sh\). Launch Doctor does not read shell code.
- Not checked from the code: dashboard settings \(Supabase, Stripe, hosting\), production environment variables, backups and real sign-ins.

## What it cannot see

- Production environment variables \(Vercel, Netlify, Render and others\) are invisible, so a wrong key, a malformed URL or a bad model name in production is not caught.
- Settings made in the Supabase, Firebase or Stripe dashboards are invisible. Tables created in the Supabase dashboard cannot be checked for Row Level Security from the code, so you only get a reminder.
- It does not run your app, call your API or read your logs, so errors that only happen at runtime are not found.
- The access checks look for specific, common patterns, one handler at a time. A sign-in check, an owner filter or a permission check done where they cannot see it \(a shared data layer, a database rule set in a dashboard\) can cause a false alarm, and a handler that checks the wrong thing can pass.
- It does not look for XSS, SQL injection, CSRF, SSRF or similar code-level vulnerabilities.
- It does not check your dependencies for known vulnerabilities: use npm audit, pip-audit or Dependabot.
- It is not a penetration test, and its legal-page checks are reminders, not legal advice.
- Logins, rate limiters and webhook checks are recognised by common names and libraries, so code written in an unusual way can be reported as missing \(a false alarm\) and code that only looks right can pass \(a miss\).
- The admin-key and open-mail checks look at one handler and what it calls, so a gateway or private network can mean a false alarm; mail sent by calling a provider HTTP API directly is not recognised.
- SQL rules are read from the files in the repository, not from the database: dashboard changes and SQL built at run time are not seen, and migrations are ordered by file name.
- Instruction-like names from the project are withheld by a list of phrases, which cannot catch every wording; the "untrusted data" label is the main protection.
- Route analysis follows local imports 2 levels deep; dynamic imports and unusual route shapes may not be followed.
- API-only backends can get legal-page warnings \(privacy policy, terms\) that may not apply to them.
- JavaScript and TypeScript web apps \(Next.js, Vite/React, Express and similar, with Supabase, Firebase, Prisma, Stripe, Razorpay and the common AI and email providers\) are covered the deepest.
- Python \(FastAPI, Flask, Django\) is covered for secrets, AI costs, Stripe webhooks, Supabase and the web-app checks, less deeply than JavaScript and TypeScript.
- Dependency and build folders \(node\_modules, dist, build, out, coverage, vendor, venv, target, generated and a few others\) and hidden folders other than .github are not read.
- Files over 1 MB, minified .min.js files, source maps and binary files are not read.
- Rust, Swift, Kotlin, Java, C\#, C, C++, Dart, shell scripts, Terraform and other languages are not read; the files are listed as not checked.
- Symlinks, FIFOs and other special files are not read.

## Warnings (7)

### 1. A serializer or form accepts every field of the model \(inquiry/forms.py\)

**Where:** `inquiry/forms.py:11` · **Rule:** `mass-assignment` · **Id:** `33aed97f`

**This finding:** When every field the caller sends is written to the database, a user can add extra fields of their own, such as "plan" \(your schema has it\), and change things they should not be able to. Only the fields a user is allowed to change should be copied over.

**Why it matters:** A user can add fields the form never shows, such as role, isAdmin, credits or userId, and the server saves them.

**How to confirm:** Send the same request with an extra field like "role": "admin" and check whether it was saved.

**How to fix:** Pick the allowed fields explicitly \(or validate with a schema such as zod\) before saving.

**False alarm?** If the body is already validated against a strict schema elsewhere, it is fine. If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Fix prompt:** `npx launch-doctor prompt 1 --copy` (also number 1 in LAUNCH_FIXES.md)

### 2. A serializer or form accepts every field of the model \(blog/froms.py\)

**Where:** `blog/froms.py:15` · **Rule:** `mass-assignment` · **Id:** `262d3fbf`

**This finding:** When every field the caller sends is written to the database, a user can add extra fields of their own, such as "plan" \(your schema has it\), and change things they should not be able to. Only the fields a user is allowed to change should be copied over.

**Why it matters:** A user can add fields the form never shows, such as role, isAdmin, credits or userId, and the server saves them.

**How to confirm:** Send the same request with an extra field like "role": "admin" and check whether it was saved.

**How to fix:** Pick the allowed fields explicitly \(or validate with a schema such as zod\) before saving.

**False alarm?** If the body is already validated against a strict schema elsewhere, it is fine. If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Fix prompt:** `npx launch-doctor prompt 2 --copy` (also number 2 in LAUNCH_FIXES.md)

### 3. No error tracking

**Where:** the whole project · **Rule:** `no-error-tracking` · **Id:** `80636efe`

**This finding:** When your app breaks for a user, you won't know unless they bother to tell you. Most people don't — they just leave. We looked for code that uses an error tracker \(Sentry, PostHog, Bugsnag, Rollbar, Datadog and others\) and found none.

**Why it matters:** When something breaks for users, nobody tells you. You find out from a refund request or a bad review, days later.

**How to confirm:** Look for Sentry, PostHog, LogRocket, Bugsnag or similar in the dependencies.

**How to fix:** Add an error tracker \(Sentry has a free tier\) to the frontend and the server.

**False alarm?** Error tracking set up only in your hosting provider’s dashboard can’t be seen in code.

**Fix prompt:** `npx launch-doctor prompt 3 --copy` (also number 3 in LAUNCH_FIXES.md)

### 4. No privacy policy page

**Where:** the whole project · **Rule:** `no-privacy-policy` · **Id:** `9817e8ca`

**This finding:** Your app collects personal data \(accounts, emails, payments or analytics\). Privacy laws like GDPR and India's DPDP Act expect a privacy policy, and Google sign-in, Stripe and app stores ask for one.

**Why it matters:** Collecting emails or using analytics without one breaks the GDPR and similar laws, and app stores and payment providers require one.

**How to confirm:** Look for a /privacy page or a link to one in the footer.

**How to fix:** Publish a privacy policy that says what you collect, why, which services get it, and how to get it deleted.

**False alarm?** A policy hosted elsewhere \(Termly, Notion\) and linked by a full URL may be missed.

**Fix prompt:** `npx launch-doctor prompt 4 --copy` (also number 4 in LAUNCH_FIXES.md)

### 5. No terms of service page

**Where:** the whole project · **Rule:** `no-terms` · **Id:** `6c65557b`

**This finding:** Terms set the rules: what people may do with your app, what you are and aren't responsible for, and when you can close an account. Payment providers usually expect them too.

**Why it matters:** Without terms you have no stated rules for refunds, abuse or liability, and payment providers ask for them.

**How to confirm:** Look for a /terms page or a link to one.

**How to fix:** Publish terms of service and link them from the footer and the sign-up page.

**False alarm?** Terms hosted elsewhere and linked by a full URL may be missed.

**Fix prompt:** `npx launch-doctor prompt 5 --copy` (also number 5 in LAUNCH_FIXES.md)

### 6. No refund or cancellation policy

**Where:** the whole project · **Rule:** `no-refund-policy` · **Id:** `6419cf5d`

**This finding:** Payment providers \(Razorpay in particular, and Stripe for some businesses\) expect a refund/cancellation policy on your site before live payments, and a clear policy means fewer angry chargebacks.

**Why it matters:** Without a clear policy, unhappy customers go straight to a chargeback, which costs fees and can get your Stripe account reviewed.

**How to confirm:** Look for a refund section in the terms or a /refund page.

**How to fix:** State how refunds and cancellations work and link it near the checkout.

**False alarm?** A refund section inside the terms page may not be recognised.

**Fix prompt:** `npx launch-doctor prompt 6 --copy` (also number 6 in LAUNCH_FIXES.md)

### 7. No contact page or email

**Where:** the whole project · **Rule:** `no-contact` · **Id:** `9fa11de9`

**This finding:** People paying you need a way to reach you. Without one they go straight to a chargeback, and payment providers may refuse to activate your account.

**Why it matters:** Users with a problem can’t reach you, so they complain publicly or dispute the charge.

**How to confirm:** Look for a contact page, a support email or a chat widget.

**How to fix:** Add a contact email or form and link it in the footer.

**False alarm?** A chat widget loaded from a script tag may not be recognised.

**Fix prompt:** `npx launch-doctor prompt 7 --copy` (also number 7 in LAUNCH_FIXES.md)

## Check by hand (10)

Things Launch Doctor can't see from your code:

- [ ] **Use separate keys for testing and for the live app** - Use test-mode keys on your laptop and live keys only in your hosting dashboard \(Vercel, Netlify, Render…\). If you ever pasted a key into a chat, screenshot or public repo, rotate it.
- [ ] **Turn on automatic backups and test a restore** - Turn on automatic daily backups with your database host, then restore one into a test database once to prove it works.
- [ ] **Try to open another user's data** - Create two test accounts. Signed in as the second one, open, edit and delete the first one's records by changing the id in the URL or in the request \(your browser's network tab shows it\). Every attempt should fail with "not found" or "forbidden". Also try your admin pages and API while signed in as a normal user.
- [ ] **Make one real purchase in live mode, then refund it** - Test mode hides problems with live keys, live webhooks and tax settings. Buy your own product with a real card once after deploying.
- [ ] **Check what happens when a payment fails or a subscription is cancelled** - Use test cards that decline \(e.g. 4000 0000 0000 0002 on Stripe\) and cancel a test subscription. The user should lose access, and nothing should crash.
- [ ] **Set up a free uptime monitor** - UptimeRobot or Better Stack can check your site every few minutes and text or email you when it goes down.
- [ ] **Know where to find your server logs** - Find the logs page for your host \(Vercel → Logs, Netlify → Functions, Supabase → Logs\) before something breaks, not during.
- [ ] **Ask for cookie consent if you have visitors from Europe or the UK** - Your analytics sets cookies. In the EU/UK you need consent before loading it — or switch to a cookieless tool like Plausible or Vercel Analytics.
- [ ] **Add a sitemap so Google can find your pages** - Then add your site to Google Search Console and submit the sitemap.
- [ ] **Open your live site on a real phone** - Most visitors will be on mobile. Check sign-up, the main feature and checkout on a phone screen, with slow mobile data.

---

_Written by `launch-doctor --report`. It is rewritten on every run with `--report`; .launchdoctor/ can go in .gitignore. A wrong finding or a missed problem? Please [report it](https://github.com/SHARAJ379/Launch-Doctor/issues/new/choose)._
