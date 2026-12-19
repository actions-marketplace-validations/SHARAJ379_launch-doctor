# Launch Doctor report for my-weekend-saas

Launch Doctor 0.0.0, 2026-01-01. Not ready to launch: fix 6 critical issues first.

**Security basics:** F · **Launch readiness:** D · overall F (38/100)

6 critical problems · 16 warnings · 14 to check by hand

## What was checked

- 12 files checked.
- Not checked from the code: dashboard settings \(Supabase, Stripe, hosting\), production environment variables, backups and real sign-ins.

## What it cannot see

- A webhook route whose own file never mentions Stripe is not flagged as an unverified Stripe webhook, because the route path alone does not say whose it is.
- Production environment variables \(Vercel, Netlify, Render and others\) are invisible, so a wrong key, a malformed URL or a bad model name in production is not caught.
- Settings made in the Supabase, Firebase or Stripe dashboards are invisible. Tables created in the Supabase dashboard cannot be checked for Row Level Security from the code, so you only get a reminder.
- It does not run your app, call your API or read your logs, so errors that only happen at runtime are not found.
- The access checks look for specific, common patterns, one handler at a time. A sign-in check, an owner filter or a permission check done where they cannot see it \(a shared data layer, a database rule set in a dashboard\) can cause a false alarm, and a handler that checks the wrong thing can pass.
- Chained routes are read when the path is written in the call, as in app.route\("/notes"\).post\(...\). With the path in a variable they are not analysed.
- Fastify plugins are not followed: prefixes and sign-in added with register, and routes declared with fastify.route\({ ... }\).
- Routes are read on objects named app, router, routes or ending in Router; others, such as authRoutes, are not analysed.
- Methods of class controllers passed as handlers are not followed; they are listed as not checked.
- On a route judged only because a named handler or mounted router was followed, a record with no owner field is taken to be shared.
- On those routes, ownership by email address \(such as customerEmail\) is not recognised.
- Creating a record under another user's parent, such as a task on someone else's board, is not checked.
- It does not look for XSS, SQL injection, CSRF, SSRF or similar code-level vulnerabilities.
- Unless you run --online, which covers only npm packages the code imports, it does not check your dependencies for known vulnerabilities: use npm audit, pip-audit or Dependabot.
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
- Symlinks, FIFOs and other special files are not read.

## Critical (6)

### 1. Anyone can use your Stripe account: the live secret key is in your code

**Where:** `.cursor/mcp.json:6` · **Rule:** `stripe-live-key` · **Id:** `xxxxxxxx`

**This finding:** Anyone who can see your code \(GitHub, collaborators, AI tools\) can copy this key \(sk\_live\_…exe9\) and use your account. Keys belong in environment variables.

**Why it matters:** Anyone who can see this file \(a visitor's browser, a public repository, a collaborator, an AI tool\) can copy the key and charge cards, issue refunds and read your customers. Bots scan GitHub and websites for keys within minutes of them appearing.

**How to confirm:** Open the file at the line shown and check that the value is a real key, not a placeholder. Then check the provider dashboard: if the key is listed there as active, it is live.

**How to fix:** Rotate the key first in the provider dashboard \(it has already leaked\), then move the new one into an environment variable that only server code reads, and remove every copy from the code.

**False alarm?** A documented example key, a key in a test fixture that was never valid, or a revoked key is not a risk. If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Rotate the key first:** <https://dashboard.stripe.com/apikeys>

**Check whether someone used it:** <https://dashboard.stripe.com/logs>

**Fix prompt:** `npx launch-doctor prompt 1 --copy` (also number 1 in LAUNCH_FIXES.md)

### 2. Anyone can run up your OpenAI bill: the key is public in your website

**Where:** `.env:3` · **Rule:** `public-secret-variable` · **Id:** `xxxxxxxx`

**This finding:** Anything starting with VITE\_ gets copied into your website's JavaScript, so every visitor can read it. That prefix is only for values that are safe to be public.

**Why it matters:** Variables starting with NEXT\_PUBLIC\_, VITE\_, REACT\_APP\_, EXPO\_PUBLIC\_ and similar are copied into the JavaScript every visitor downloads. A key in one is public, so anyone can use it on your bill.

**How to confirm:** Build the app and search the output \(or your live site's JavaScript\) for the variable's value. If it is there, it is public.

**How to fix:** Rename the variable without the public prefix and move the code that uses it into a server route the browser calls. Rotate the key if it was ever set to a real value in a build that was deployed; a name that only appears in .env.example, or that was never given a value, has not leaked anything.

**False alarm?** Some values are meant to be public \(a Supabase anon key, a Stripe publishable key, a site URL\). If the name only sounds secret, if it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Rotate the key first:** <https://platform.openai.com/api-keys>

**Check whether someone used it:** <https://platform.openai.com/usage>

**Fix prompt:** `npx launch-doctor prompt 2 --copy` (also number 2 in LAUNCH_FIXES.md)

### 3. Anyone can read, change or delete every row in the profiles table

**Where:** `supabase/migrations/20260101000000_init.sql:1` · **Rule:** `supabase-rls-missing` · **Id:** `xxxxxxxx`

**This finding:** Your Supabase public \(anon\) key is inside your website, which is normal. But without Row Level Security, anyone holding that key can read, change or delete every row in these tables.

**Why it matters:** Your Supabase anon key is in your website, which is normal. Without Row Level Security, anyone holding that key can read, change or delete every row in the table from their browser console.

**How to confirm:** In the Supabase dashboard, open Table Editor: tables without RLS are marked. Or run "select relname from pg\_class where relrowsecurity = false".

**How to fix:** Enable Row Level Security on the table and add policies so users can only read and change their own rows \(auth.uid\(\) = user\_id\).

**False alarm?** A table enabled in a later migration, or in the dashboard, can be missed. If RLS is on in the dashboard, add the rule id to .launchdoctorignore.

**Fix prompt:** `npx launch-doctor prompt 3 --copy` (also number 3 in LAUNCH_FIXES.md)

### 4. Anyone can add, edit or delete rows in the notes table

**Where:** `supabase/migrations/20260101000000_init.sql:13` · **Rule:** `supabase-open-policy` · **Id:** `xxxxxxxx`

**This finding:** This policy uses "true" as its rule, so anyone \(even people who are not signed in\) can add, edit or delete rows. That is as bad as having no Row Level Security at all.

**Why it matters:** A policy with "true" as its rule lets anyone, even signed-out visitors, add, edit or delete rows. It is as open as having no RLS at all.

**How to confirm:** In the dashboard under Authentication &gt; Policies, look for the policy named in the finding and check its USING and WITH CHECK expressions.

**How to fix:** In a new migration, replace it with a policy that checks ownership, for example "using \(auth.uid\(\) = user\_id\)".

**False alarm?** A table that really is meant to be written by anyone \(a public guestbook\) is rare; add rate limits and if it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Fix prompt:** `npx launch-doctor prompt 4 --copy` (also number 4 in LAUNCH_FIXES.md)

### 5. Anyone can fake a Stripe payment: your webhook doesn't check signatures

**Where:** `supabase/functions/stripe-webhook/index.ts:3` · **Rule:** `stripe-webhook-unverified` · **Id:** `xxxxxxxx`

**This finding:** Anyone can send a fake "payment succeeded" message to your webhook URL and get your product for free. Stripe signs every webhook; your code has to verify that signature.

**Why it matters:** Anyone can send a fake "payment succeeded" message to your webhook URL and get your product free. Stripe signs every webhook; unchecked, the signature protects nothing.

**How to confirm:** Look for the signature check \(stripe.webhooks.constructEvent\) before the event is used.

**How to fix:** Verify the signature on the raw request body with your Stripe webhook secret, and reject the request if it fails.

**False alarm?** Verification in a shared helper in another file can be missed. If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Fix prompt:** `npx launch-doctor prompt 5 --copy` (also number 5 in LAUNCH_FIXES.md)

### 6. Anyone can run up your AI bill: a paid AI API is called from the browser

**Where:** `src/lib/ai.ts:1` · **Rule:** `ai-in-browser` · **Id:** `xxxxxxxx`

**This finding:** For that to work, your secret API key has to be in the browser too, so anyone can copy it and run up your bill. Bots scan websites for exactly this.

**Why it matters:** For the call to work, the secret key has to be in the browser too, so anyone can copy it and run up your bill. Bots look for exactly this.

**How to confirm:** Open your site, look at the network tab: if requests go straight to api.openai.com \(or similar\) with your key, it is exposed.

**How to fix:** Move the call into a server route that checks the user and rate-limits, and rotate the key.

**False alarm?** Calls through your own proxy URL, or a browser SDK with per-user keys, are fine. If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Fix prompt:** `npx launch-doctor prompt 6 --copy` (also number 6 in LAUNCH_FIXES.md)

## Warnings (16)

### 7. .env is not in .gitignore

**Where:** `.env` · **Rule:** `env-not-ignored` · **Id:** `xxxxxxxx`

**This finding:** As soon as you put this project on GitHub, your secret keys will be uploaded with it.

**Why it matters:** The next "git add ." uploads your keys with your code, and from then on they are in git history.

**How to confirm:** Run "git check-ignore -v .env". If it prints nothing, the file is not ignored.

**How to fix:** Add ".env\*" and "\!.env.example" to .gitignore.

**False alarm?** If your project is not in git and never will be, it does not matter yet; it will the day you push it.

**Fix prompt:** `npx launch-doctor prompt 7 --copy` (also number 7 in LAUNCH_FIXES.md)

### 8. Admin access is only checked in the browser \(src/pages/Admin.tsx\)

**Where:** `src/pages/Admin.tsx:2` · **Rule:** `client-only-admin-check` · **Id:** `xxxxxxxx`

**This finding:** Code in the browser can be changed by anyone using it, so a check like role === "admin" or a list of admin emails there only hides buttons. We found no matching admin check on your server or in your database rules, so the data behind those screens may be open to every user. If your admin data is protected by rules set up in your database dashboard, you can ignore this.

**Why it matters:** Anything in the browser can be changed with the developer tools. Hiding the admin page does not protect the API behind it.

**How to confirm:** Call the admin API routes directly as a normal user. If they work, the check is only cosmetic.

**How to fix:** Check the role on the server, in every admin route or in middleware.

**False alarm?** If every admin API route already checks the role on the server, the browser check is just for display. If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Fix prompt:** `npx launch-doctor prompt 8 --copy` (also number 8 in LAUNCH_FIXES.md)

### 9. No rate limiting on your AI features

**Where:** the whole project · **Rule:** `no-rate-limit` · **Id:** `xxxxxxxx`

**This finding:** One user — or one bot — can send thousands of requests a minute, and you pay for every one. A simple limit per user \(say 20 a minute\) protects your wallet. We looked for a rate-limit package being used, or your own limit check that answers with HTTP 429 "Too Many Requests", and found neither.

**Why it matters:** One user or bot can send thousands of requests an hour, which can cost hundreds or thousands of dollars.

**How to confirm:** Look for a rate limiter \(Upstash Ratelimit, express-rate-limit, a per-user counter\) on the AI routes.

**How to fix:** Add a per-user and per-IP limit on every route that calls a paid API, and set a monthly cap with the provider.

**False alarm?** Limits at a gateway, a CDN or the provider level can't be seen in code. If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.

**Fix prompt:** `npx launch-doctor prompt 9 --copy` (also number 9 in LAUNCH_FIXES.md)

### 10. Emails are sent from Resend's test address \(onboarding@​resend.dev\)

**Where:** `supabase/functions/welcome-email/index.ts:4` · **Rule:** `email-test-sender` · **Id:** `xxxxxxxx`

**This finding:** Resend's onboarding@​resend.dev address only delivers to your own account email. Real users won't receive anything.

**Why it matters:** Resend’s onboarding@​resend.dev only delivers to your own address. Real users never get sign-up or receipt emails.

**How to confirm:** Send an email to an address that is not yours and see whether it arrives.

**How to fix:** Verify your own domain with the email provider and send from an address on it.

**False alarm?** In local development the test sender is fine; make sure production uses your domain.

**Fix prompt:** `npx launch-doctor prompt 10 --copy` (also number 10 in LAUNCH_FIXES.md)

### 11. No error tracking

**Where:** the whole project · **Rule:** `no-error-tracking` · **Id:** `xxxxxxxx`

**This finding:** When your app breaks for a user, you won't know unless they bother to tell you. Most people don't — they just leave. We looked for code that uses an error tracker \(Sentry, PostHog, Bugsnag, Rollbar, Datadog and others\) and found none.

**Why it matters:** When something breaks for users, nobody tells you. You find out from a refund request or a bad review, days later.

**How to confirm:** Look for Sentry, PostHog, LogRocket, Bugsnag or similar in the dependencies.

**How to fix:** Add an error tracker \(Sentry has a free tier\) to the frontend and the server.

**False alarm?** Error tracking set up only in your hosting provider’s dashboard can’t be seen in code.

**Fix prompt:** `npx launch-doctor prompt 11 --copy` (also number 11 in LAUNCH_FIXES.md)

### 12. No friendly error screen

**Where:** the whole project · **Rule:** `no-error-boundary` · **Id:** `xxxxxxxx`

**This finding:** If one part of a React app crashes, the whole page goes blank white. An error screen shows "Something went wrong — try again" and keeps the rest of the app usable.

**Why it matters:** One crash in a component shows users a blank white page with no way back.

**How to confirm:** Throw an error in a component on purpose and see what the page shows.

**How to fix:** Add an error boundary \(in Next.js, app/error.tsx and app/global-error.tsx\) with a message and a way to retry.

**False alarm?** An error boundary from a library or a custom name may not be recognised.

**Fix prompt:** `npx launch-doctor prompt 12 --copy` (also number 12 in LAUNCH_FIXES.md)

### 13. No privacy policy page

**Where:** the whole project · **Rule:** `no-privacy-policy` · **Id:** `xxxxxxxx`

**This finding:** Your app collects personal data \(accounts, emails, payments or analytics\). Privacy laws like GDPR and India's DPDP Act expect a privacy policy, and Google sign-in, Stripe and app stores ask for one.

**Why it matters:** Collecting emails or using analytics without one breaks the GDPR and similar laws, and app stores and payment providers require one.

**How to confirm:** Look for a /privacy page or a link to one in the footer.

**How to fix:** Publish a privacy policy that says what you collect, why, which services get it, and how to get it deleted.

**False alarm?** A policy hosted elsewhere \(Termly, Notion\) and linked by a full URL may be missed.

**Fix prompt:** `npx launch-doctor prompt 13 --copy` (also number 13 in LAUNCH_FIXES.md)

### 14. No terms of service page

**Where:** the whole project · **Rule:** `no-terms` · **Id:** `xxxxxxxx`

**This finding:** Terms set the rules: what people may do with your app, what you are and aren't responsible for, and when you can close an account. Payment providers usually expect them too.

**Why it matters:** Without terms you have no stated rules for refunds, abuse or liability, and payment providers ask for them.

**How to confirm:** Look for a /terms page or a link to one.

**How to fix:** Publish terms of service and link them from the footer and the sign-up page.

**False alarm?** Terms hosted elsewhere and linked by a full URL may be missed.

**Fix prompt:** `npx launch-doctor prompt 14 --copy` (also number 14 in LAUNCH_FIXES.md)

### 15. No refund or cancellation policy

**Where:** the whole project · **Rule:** `no-refund-policy` · **Id:** `xxxxxxxx`

**This finding:** Payment providers \(Razorpay in particular, and Stripe for some businesses\) expect a refund/cancellation policy on your site before live payments, and a clear policy means fewer angry chargebacks.

**Why it matters:** Without a clear policy, unhappy customers go straight to a chargeback, which costs fees and can get your Stripe account reviewed.

**How to confirm:** Look for a refund section in the terms or a /refund page.

**How to fix:** State how refunds and cancellations work and link it near the checkout.

**False alarm?** A refund section inside the terms page may not be recognised.

**Fix prompt:** `npx launch-doctor prompt 15 --copy` (also number 15 in LAUNCH_FIXES.md)

### 16. No contact page or email

**Where:** the whole project · **Rule:** `no-contact` · **Id:** `xxxxxxxx`

**This finding:** People paying you need a way to reach you. Without one they go straight to a chargeback, and payment providers may refuse to activate your account.

**Why it matters:** Users with a problem can’t reach you, so they complain publicly or dispute the charge.

**How to confirm:** Look for a contact page, a support email or a chat widget.

**How to fix:** Add a contact email or form and link it in the footer.

**False alarm?** A chat widget loaded from a script tag may not be recognised.

**Fix prompt:** `npx launch-doctor prompt 16 --copy` (also number 16 in LAUNCH_FIXES.md)

### 17. Users can't delete their account

**Where:** the whole project · **Rule:** `no-account-deletion` · **Id:** `xxxxxxxx`

**This finding:** Privacy laws give people the right to have their data deleted, and the Apple and Google app stores require an in-app way to delete accounts.

**Why it matters:** The GDPR gives users the right to have their data deleted, and the App Store requires in-app account deletion.

**How to confirm:** Sign in and look for a delete-account option in the settings.

**How to fix:** Add a delete-account action that removes the user and their data \(and cancels any subscription\).

**False alarm?** Deletion handled by email request can satisfy the law for web apps, but not the App Store.

**Fix prompt:** `npx launch-doctor prompt 17 --copy` (also number 17 in LAUNCH_FIXES.md)

### 18. Your browser tab still says "Vite + React + TS"

**Where:** `index.html:5` · **Rule:** `default-title` · **Id:** `xxxxxxxx`

**This finding:** That's the starter template's title. It shows in browser tabs, Google results and shared links, and makes the app look unfinished.

**Why it matters:** A tab that says "Vite + React" tells every visitor the app is unfinished, and it is what search results show.

**How to confirm:** Open the site and look at the tab title.

**How to fix:** Set the &lt;title&gt; \(or the metadata title in Next.js\) to your product name.

**False alarm?** If the title is set at runtime by your router, the template title only shows for a moment.

**Fix prompt:** `npx launch-doctor prompt 18 --copy` (also number 18 in LAUNCH_FIXES.md)

### 19. Your site icon is still the Vite logo

**Where:** `index.html:4` · **Rule:** `default-favicon` · **Id:** `xxxxxxxx`

**This finding:** The little icon in the browser tab and bookmarks is the template's, not yours.

**Why it matters:** The tab and bookmark show the Vite or Next.js logo instead of yours.

**How to confirm:** Look at the browser tab icon.

**How to fix:** Replace the favicon file with your own icon.

**False alarm?** A file with the default name but your own image may be flagged.

**Fix prompt:** `npx launch-doctor prompt 19 --copy` (also number 19 in LAUNCH_FIXES.md)

### 20. No page description

**Where:** the whole project · **Rule:** `no-description` · **Id:** `xxxxxxxx`

**This finding:** Google shows the description under your link in search results. Without one it picks random text from the page.

**Why it matters:** Search engines and link previews make up a description from random page text.

**How to confirm:** Look for &lt;meta name="description"&gt; in the page head.

**How to fix:** Add a one-sentence description of the product.

**False alarm?** A description set at runtime by a head manager may be missed.

**Fix prompt:** `npx launch-doctor prompt 20 --copy` (also number 20 in LAUNCH_FIXES.md)

### 21. No preview image when your link is shared

**Where:** the whole project · **Rule:** `no-social-preview` · **Id:** `xxxxxxxx`

**This finding:** When someone shares your link on WhatsApp, X or LinkedIn, it shows an empty card instead of an image and title, so fewer people click.

**Why it matters:** Links shared on X, LinkedIn or Slack show no image, so fewer people click them.

**How to confirm:** Paste your URL into a link preview tool.

**How to fix:** Add og:image \(and twitter:image\) with a 1200x630 image.

**False alarm?** An image generated at runtime \(Next.js opengraph-image\) may not be recognised.

**Fix prompt:** `npx launch-doctor prompt 21 --copy` (also number 21 in LAUNCH_FIXES.md)

### 22. Your app calls localhost

**Where:** `src/api.ts:1` · **Rule:** `hardcoded-localhost` · **Id:** `xxxxxxxx`

**This finding:** "localhost" means "this computer". It works while you develop, but for real users it points at their own device, so the feature breaks.

**Why it matters:** In production, localhost is the visitor’s own computer, so the feature is broken for everyone.

**How to confirm:** Open the live site with the network tab and look for requests to localhost.

**How to fix:** Read the API address from an environment variable, or use a relative path like /api/...

**False alarm?** Code that only runs in development \(behind a NODE\_ENV check\) is fine.

**Fix prompt:** `npx launch-doctor prompt 22 --copy` (also number 22 in LAUNCH_FIXES.md)

## Check by hand (14)

Things Launch Doctor can't see from your code:

- [ ] **Use separate keys for testing and for the live app** - Use test-mode keys on your laptop and live keys only in your hosting dashboard \(Vercel, Netlify, Render…\). If you ever pasted a key into a chat, screenshot or public repo, rotate it.
- [ ] **Turn on automatic backups and test a restore** - In Supabase → Database → Backups, check that backups exist for your plan \(free projects may not include them\). Download or restore one once to be sure it works.
- [ ] **Try to open another user's data** - Create two test accounts. Signed in as the second one, open, edit and delete the first one's records by changing the id in the URL or in the request \(your browser's network tab shows it\). Every attempt should fail with "not found" or "forbidden". Also try your admin pages and API while signed in as a normal user.
- [ ] **Make one real purchase in live mode, then refund it** - Test mode hides problems with live keys, live webhooks and tax settings. Buy your own product with a real card once after deploying.
- [ ] **Check what happens when a payment fails or a subscription is cancelled** - Use test cards that decline \(e.g. 4000 0000 0000 0002 on Stripe\) and cancel a test subscription. The user should lose access, and nothing should crash.
- [ ] **Set a monthly spending limit with your AI and hosting providers** - Set hard limits and email alerts in OpenAI / Anthropic / Google AI billing, and in your host \(e.g. Vercel Spend Management, Supabase spend cap\). A leaked key or a bug then costs a little, not a lot.
- [ ] **Set up SPF, DKIM and DMARC for the domain you send email from** - Run launch-doctor again with --domain yourdomain.com to check these automatically.
- [ ] **Set up custom SMTP for Supabase Auth emails** - Supabase's built-in email sender is for testing only and is heavily rate-limited, so sign-up and password-reset emails stop arriving once real users show up. Add your own SMTP \(e.g. Resend\) in Supabase → Authentication → Emails.
- [ ] **Send yourself every email from the live app** - Sign up, reset your password and trigger every notification using a real Gmail and Outlook address. Check they arrive, aren't in spam, and the links work.
- [ ] **Set up a free uptime monitor** - UptimeRobot or Better Stack can check your site every few minutes and text or email you when it goes down.
- [ ] **Know where to find your server logs** - Find the logs page for your host \(Vercel → Logs, Netlify → Functions, Supabase → Logs\) before something breaks, not during.
- [ ] **Add a friendly "page not found" screen** - Visit a made-up URL on your live site. It should show your own 404 page with a link back home, not a blank or generic error page.
- [ ] **Add robots.txt and a sitemap so Google can find your pages** - Then add your site to Google Search Console and submit the sitemap.
- [ ] **Open your live site on a real phone** - Most visitors will be on mobile. Check sign-up, the main feature and checkout on a phone screen, with slow mobile data.

---

_Written by `launch-doctor --report`. It is rewritten on every run with `--report`; .launchdoctor/ can go in .gitignore. A wrong finding or a missed problem? Please [report it](https://github.com/SHARAJ379/Launch-Doctor/issues/new/choose)._
