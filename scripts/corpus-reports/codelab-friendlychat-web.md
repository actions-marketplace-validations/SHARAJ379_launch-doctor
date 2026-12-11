# Launch Doctor report for codelab-friendlychat-web

Launch Doctor 0.0.0, 2026-01-01. Not ready to launch: fix 8 critical issues first.

**Security basics:** F · **Launch readiness:** B · overall F (39/100)

8 critical problems · 5 warnings · 9 to check by hand

## What was checked

- 174 files checked.
- Not applicable: Payments \(No payment provider found\); AI &amp; API costs \(No paid AI or SMS APIs found\); Email delivery \(Your app doesn't send email\).
- Not checked: 2 files over 1 MB \(performance-monitoring-start/public/scripts/main.js, performance-monitoring/public/scripts/main.js\).
- Not checked: 7 Terraform files \(web/terraform-checkpoints/create-firebase-project-checkpoint.tf, web/terraform-checkpoints/register-app-checkpoint.tf, web/terraform-checkpoints/replicate-config/main-foreach.tf and 4 more\). Launch Doctor does not read Terraform code.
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
- Dependency and build folders \(node\_modules, dist, build, out, coverage, vendor, venv, target, generated and a few others\) and hidden folders other than .github are not read.
- Files over 1 MB, minified .min.js files, source maps and binary files are not read.
- Rust, Swift, Kotlin, Java, C\#, C, C++, Dart, shell scripts, Terraform and other languages are not read; the files are listed as not checked.
- Symlinks, FIFOs and other special files are not read.

## Critical (8)

### 1. Anyone can change or delete your data: Firebase rules allow it

**Where:** `angularfire-start/firestore.rules:6` · **Rule:** `firebase-open-rules` · **Id:** `bcdb9221`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 1 --copy` (also number 1 in LAUNCH_FIXES.md)

### 2. Anyone can change or delete your data: Firebase rules allow it

**Where:** `appcheck-start/firestore.rules:23` · **Rule:** `firebase-open-rules` · **Id:** `bc76b90d`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 2 --copy` (also number 2 in LAUNCH_FIXES.md)

### 3. Anyone can change or delete your data: Firebase rules allow it

**Where:** `appcheck/firestore.rules:23` · **Rule:** `firebase-open-rules` · **Id:** `21603004`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 3 --copy` (also number 3 in LAUNCH_FIXES.md)

### 4. Anyone can change or delete your data: Firebase rules allow it

**Where:** `cloud-functions-start/firestore.rules:25` · **Rule:** `firebase-open-rules` · **Id:** `abe8a929`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 4 --copy` (also number 4 in LAUNCH_FIXES.md)

### 5. Anyone can change or delete your data: Firebase rules allow it

**Where:** `cloud-functions/firestore.rules:23` · **Rule:** `firebase-open-rules` · **Id:** `3fe9e39d`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 5 --copy` (also number 5 in LAUNCH_FIXES.md)

### 6. Anyone can change or delete your data: Firebase rules allow it

**Where:** `performance-monitoring-start/firestore.rules:25` · **Rule:** `firebase-open-rules` · **Id:** `c0babf4f`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 6 --copy` (also number 6 in LAUNCH_FIXES.md)

### 7. Anyone can change or delete your data: Firebase rules allow it

**Where:** `performance-monitoring/firestore.rules:25` · **Rule:** `firebase-open-rules` · **Id:** `3caeb5d5`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 7 --copy` (also number 7 in LAUNCH_FIXES.md)

### 8. Anyone can change or delete your data: Firebase rules allow it

**Where:** `web/firestore.rules:23` · **Rule:** `firebase-open-rules` · **Id:** `3559d8ef`

**This finding:** These rules allow anyone, even people who are not signed in, to change or delete your data.

**Why it matters:** Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.

**How to confirm:** In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.

**How to fix:** Write rules that require request.auth and check that the document belongs to the user.

**False alarm?** Rules files that are never deployed \(an old copy\) can be flagged. Check which file firebase.json points to.

**Fix prompt:** `npx launch-doctor prompt 8 --copy` (also number 8 in LAUNCH_FIXES.md)

## Warnings (5)

### 9. No error tracking

**Where:** the whole project · **Rule:** `no-error-tracking` · **Id:** `80636efe`

**This finding:** When your app breaks for a user, you won't know unless they bother to tell you. Most people don't — they just leave. We looked for code that uses an error tracker \(Sentry, PostHog, Bugsnag, Rollbar, Datadog and others\) and found none.

**Why it matters:** When something breaks for users, nobody tells you. You find out from a refund request or a bad review, days later.

**How to confirm:** Look for Sentry, PostHog, LogRocket, Bugsnag or similar in the dependencies.

**How to fix:** Add an error tracker \(Sentry has a free tier\) to the frontend and the server.

**False alarm?** Error tracking set up only in your hosting provider’s dashboard can’t be seen in code.

**Fix prompt:** `npx launch-doctor prompt 9 --copy` (also number 9 in LAUNCH_FIXES.md)

### 10. No privacy policy page

**Where:** the whole project · **Rule:** `no-privacy-policy` · **Id:** `9817e8ca`

**This finding:** Your app collects personal data \(accounts, emails, payments or analytics\). Privacy laws like GDPR and India's DPDP Act expect a privacy policy, and Google sign-in, Stripe and app stores ask for one.

**Why it matters:** Collecting emails or using analytics without one breaks the GDPR and similar laws, and app stores and payment providers require one.

**How to confirm:** Look for a /privacy page or a link to one in the footer.

**How to fix:** Publish a privacy policy that says what you collect, why, which services get it, and how to get it deleted.

**False alarm?** A policy hosted elsewhere \(Termly, Notion\) and linked by a full URL may be missed.

**Fix prompt:** `npx launch-doctor prompt 10 --copy` (also number 10 in LAUNCH_FIXES.md)

### 11. No terms of service page

**Where:** the whole project · **Rule:** `no-terms` · **Id:** `6c65557b`

**This finding:** Terms set the rules: what people may do with your app, what you are and aren't responsible for, and when you can close an account. Payment providers usually expect them too.

**Why it matters:** Without terms you have no stated rules for refunds, abuse or liability, and payment providers ask for them.

**How to confirm:** Look for a /terms page or a link to one.

**How to fix:** Publish terms of service and link them from the footer and the sign-up page.

**False alarm?** Terms hosted elsewhere and linked by a full URL may be missed.

**Fix prompt:** `npx launch-doctor prompt 11 --copy` (also number 11 in LAUNCH_FIXES.md)

### 12. Users can't delete their account

**Where:** the whole project · **Rule:** `no-account-deletion` · **Id:** `6d1e79e1`

**This finding:** Privacy laws give people the right to have their data deleted, and the Apple and Google app stores require an in-app way to delete accounts.

**Why it matters:** The GDPR gives users the right to have their data deleted, and the App Store requires in-app account deletion.

**How to confirm:** Sign in and look for a delete-account option in the settings.

**How to fix:** Add a delete-account action that removes the user and their data \(and cancels any subscription\).

**False alarm?** Deletion handled by email request can satisfy the law for web apps, but not the App Store.

**Fix prompt:** `npx launch-doctor prompt 12 --copy` (also number 12 in LAUNCH_FIXES.md)

### 13. No preview image when your link is shared

**Where:** the whole project · **Rule:** `no-social-preview` · **Id:** `cd26b3aa`

**This finding:** When someone shares your link on WhatsApp, X or LinkedIn, it shows an empty card instead of an image and title, so fewer people click.

**Why it matters:** Links shared on X, LinkedIn or Slack show no image, so fewer people click them.

**How to confirm:** Paste your URL into a link preview tool.

**How to fix:** Add og:image \(and twitter:image\) with a 1200x630 image.

**False alarm?** An image generated at runtime \(Next.js opengraph-image\) may not be recognised.

**Fix prompt:** `npx launch-doctor prompt 13 --copy` (also number 13 in LAUNCH_FIXES.md)

## Check by hand (9)

Things Launch Doctor can't see from your code:

- [ ] **Restrict your Google Maps / Firebase key to your own domain** - This key is public by design, but unrestricted anyone can use it on their own site at your cost. In Google Cloud → APIs &amp; Services → Credentials, set "Websites" \(HTTP referrers\) to your domain and limit it to the APIs you use.
- [ ] **Use separate keys for testing and for the live app** - Use test-mode keys on your laptop and live keys only in your hosting dashboard \(Vercel, Netlify, Render…\). If you ever pasted a key into a chat, screenshot or public repo, rotate it.
- [ ] **Turn on automatic backups and test a restore** - Turn on scheduled Firestore backups \(Google Cloud → Firestore → Disaster recovery\), then restore one into a test project once.
- [ ] **Try to open another user's data** - Create two test accounts. Signed in as the second one, open, edit and delete the first one's records by changing the id in the URL or in the request \(your browser's network tab shows it\). Every attempt should fail with "not found" or "forbidden". Also try your admin pages and API while signed in as a normal user.
- [ ] **Set up a free uptime monitor** - UptimeRobot or Better Stack can check your site every few minutes and text or email you when it goes down.
- [ ] **Know where to find your server logs** - Find the logs page for your host \(Vercel → Logs, Netlify → Functions, Supabase → Logs\) before something breaks, not during.
- [ ] **Add a friendly "page not found" screen** - Visit a made-up URL on your live site. It should show your own 404 page with a link back home, not a blank or generic error page.
- [ ] **Add robots.txt and a sitemap so Google can find your pages** - Then add your site to Google Search Console and submit the sitemap.
- [ ] **Open your live site on a real phone** - Most visitors will be on mobile. Check sign-up, the main feature and checkout on a phone screen, with slow mobile data.

---

_Written by `launch-doctor --report`. It is rewritten on every run with `--report`; .launchdoctor/ can go in .gitignore. A wrong finding or a missed problem? Please [report it](https://github.com/SHARAJ379/Launch-Doctor/issues/new/choose)._
