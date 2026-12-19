/**
 * What each rule means, written once and used by `explain`, the MCP server and the report file.
 *
 * Plain data keyed by rule id (the finding `id`), with no code in the entries, so it can move into the 0.5.0 rule
 * definitions as it is. test/explanations.test.ts fails if a rule has no entry.
 *
 * - title: the rule in a few words.
 * - whyItMatters: what an attacker, a stranger or a surprise bill does with it, in plain words.
 * - howToConfirm: how to check by hand that the finding is real.
 * - howToFix: the fix in short (the finding's fix prompt has the details for this project).
 * - falsePositiveHint: when the finding is wrong, and what to do then.
 */
export interface RuleExplanation {
  title: string;
  whyItMatters: string;
  howToConfirm: string;
  howToFix: string;
  falsePositiveHint: string;
}

const IGNORE_HINT =
  'If it really is fine, add the rule id to .launchdoctorignore or put a launch-doctor-ignore comment on the line.';

/** A leaked key: the same advice for every provider, with what the key unlocks. */
function keyRule(name: string, unlocks: string, testKey = false): RuleExplanation {
  return {
    title: `${name} in the code`,
    whyItMatters: testKey
      ? `A ${name} is not your live account, but anyone who copies it can still ${unlocks}, and it shows the habit of keeping keys in code, which leaks the live key next.`
      : `Anyone who can see this file (a visitor's browser, a public repository, a collaborator, an AI tool) can copy the key and ${unlocks}. Bots scan GitHub and websites for keys within minutes of them appearing.`,
    howToConfirm:
      'Open the file at the line shown and check that the value is a real key, not a placeholder. Then check the provider dashboard: if the key is listed there as active, it is live.',
    howToFix:
      'Rotate the key first in the provider dashboard (it has already leaked), then move the new one into an environment variable that only server code reads, and remove every copy from the code.',
    falsePositiveHint: `A documented example key, a key in a test fixture that was never valid, or a revoked key is not a risk. ${IGNORE_HINT}`,
  };
}

export const RULE_EXPLANATIONS: Record<string, RuleExplanation> = {
  // ---------- secrets ----------
  'stripe-live-key': keyRule('Stripe live secret key', 'charge cards, issue refunds and read your customers'),
  'stripe-test-key': keyRule('Stripe test secret key', 'create test data in your account', true),
  'anthropic-key': keyRule('Anthropic API key', 'run Claude on your bill'),
  'openrouter-key': keyRule('OpenRouter API key', 'run AI models on your bill'),
  'openai-key': keyRule('OpenAI API key', 'run AI models on your bill, often thousands of dollars in a day'),
  'supabase-secret-key': keyRule(
    'Supabase secret key',
    'read, change and delete every row, skipping your security rules',
  ),
  'stripe-webhook-secret': keyRule(
    'Stripe webhook signing secret',
    'send fake "payment succeeded" events your server will trust',
  ),
  'groq-key': keyRule('Groq API key', 'run AI models on your bill'),
  'huggingface-token': keyRule('Hugging Face token', 'use your Hugging Face account and its private models and data'),
  'aws-key': keyRule('AWS access key', 'use your AWS account, up to starting servers that mine crypto on your bill'),
  'github-token': keyRule('GitHub token', 'read and change your repositories'),
  'slack-token': keyRule('Slack token', 'post and read messages as your Slack app'),
  'sendgrid-key': keyRule('SendGrid API key', 'send email from your domain, ruining its reputation with spam'),
  'resend-key': keyRule('Resend API key', 'send email from your domain, ruining its reputation with spam'),
  'private-key': keyRule('private key', 'act as whatever service the key belongs to (signing, logins, cloud accounts)'),
  'paddle-live-key': keyRule('Paddle live API key', 'manage your products, prices and customers'),
  'paddle-sandbox-key': keyRule('Paddle sandbox API key', 'change your sandbox account', true),
  'convex-deploy-key': keyRule('Convex deploy key', 'deploy their own code to your backend and read all its data'),
  'appwrite-api-key': keyRule('Appwrite API key', 'read and change your Appwrite data with the key’s full permissions'),
  'clerk-secret-key': keyRule('Clerk secret key', 'create, change and delete your users and sign in as them'),
  'clerk-test-secret-key': keyRule(
    'Clerk development secret key',
    'manage the users of your development instance',
    true,
  ),
  'google-api-key': keyRule('Google API key', 'spend money on your Google account, for example on Gemini'),
  'lemonsqueezy-api-key': keyRule('Lemon Squeezy API key', 'manage your store, orders and customers'),
  'database-password': {
    title: 'Database password in the code',
    whyItMatters:
      'Anyone who sees the connection string can log straight into your database and read, change or delete everything, without going through your app.',
    howToConfirm:
      'Check that the host in the connection string is your real database (not localhost) and that the password works.',
    howToFix:
      'Change the database password in your provider dashboard, then read the connection string from an environment variable such as DATABASE_URL, only on the server.',
    falsePositiveHint: `A connection string for a local or throwaway database (a Docker container in a test setup) is not a risk. ${IGNORE_HINT}`,
  },
  'supabase-service-role-key': {
    title: 'Supabase service_role key in the code',
    whyItMatters:
      'The service_role key skips every Row Level Security rule. Anyone who finds it can read and delete every row in every table.',
    howToConfirm: 'Decode the key (it is a JWT): if its role is service_role and the project ref is yours, it is real.',
    howToFix:
      'Roll the key in the Supabase dashboard, keep the new one only in server code (an Edge Function or API route) and use the anon key in the browser.',
    falsePositiveHint: `The keys "supabase start" prints for a local database are public and are already skipped. ${IGNORE_HINT}`,
  },
  'public-secret-variable': {
    title: 'Secret in a public environment variable',
    whyItMatters:
      'Variables starting with NEXT_PUBLIC_, VITE_, REACT_APP_, EXPO_PUBLIC_ and similar are copied into the JavaScript every visitor downloads. A key in one is public, so anyone can use it on your bill.',
    howToConfirm:
      "Build the app and search the output (or your live site's JavaScript) for the variable's value. If it is there, it is public.",
    howToFix:
      'Rename the variable without the public prefix and move the code that uses it into a server route the browser calls. Rotate the key if it was ever set to a real value in a build that was deployed; a name that only appears in .env.example, or that was never given a value, has not leaked anything.',
    falsePositiveHint: `Some values are meant to be public (a Supabase anon key, a Stripe publishable key, a site URL). If the name only sounds secret, ${IGNORE_HINT.charAt(0).toLowerCase()}${IGNORE_HINT.slice(1)}`,
  },
  'env-committed': {
    title: '.env file saved in git',
    whyItMatters:
      'Everyone who can clone the repository gets the keys in it, and they stay in git history even after the file is deleted.',
    howToConfirm:
      'Run "git ls-files .env*". If the file is listed and holds real keys, they are exposed to everyone with access to the repository.',
    howToFix:
      'Rotate every real key in the file, run "git rm --cached" on it, add it to .gitignore and keep a .env.example with empty values instead.',
    falsePositiveHint:
      'A committed .env that only holds placeholders and public settings is reported as a warning, not critical. Keep real keys out of it.',
  },
  'env-not-ignored': {
    title: '.env file not in .gitignore',
    whyItMatters: 'The next "git add ." uploads your keys with your code, and from then on they are in git history.',
    howToConfirm: 'Run "git check-ignore -v .env". If it prints nothing, the file is not ignored.',
    howToFix: 'Add ".env*" and "!.env.example" to .gitignore.',
    falsePositiveHint:
      'If your project is not in git and never will be, it does not matter yet; it will the day you push it.',
  },
  'secret-in-history': {
    title: 'Key still in git history',
    whyItMatters:
      'The key was removed from the code, but anyone who can clone the repository can find it in old commits and use it.',
    howToConfirm: 'Run "git log -p -S <the first characters of the key>" to see the commit that added it.',
    howToFix:
      'Rotate the key: that is what matters. Rewriting history (git filter-repo) only helps if nobody has copied it yet, and needs a force-push.',
    falsePositiveHint: 'A key that was revoked long ago is harmless. Rotate anything you are not sure about.',
  },

  // ---------- database ----------
  'supabase-rls-missing': {
    title: 'Supabase table without Row Level Security',
    whyItMatters:
      'Your Supabase anon key is in your website, which is normal. Without Row Level Security, anyone holding that key can read, change or delete every row in the table from their browser console.',
    howToConfirm:
      'In the Supabase dashboard, open Table Editor: tables without RLS are marked. Or run "select relname from pg_class where relrowsecurity = false".',
    howToFix:
      'Enable Row Level Security on the table and add policies so users can only read and change their own rows (auth.uid() = user_id).',
    falsePositiveHint:
      'A table enabled in a later migration, or in the dashboard, can be missed. If RLS is on in the dashboard, add the rule id to .launchdoctorignore.',
  },
  'supabase-open-policy': {
    title: 'Supabase policy that lets anyone write',
    whyItMatters:
      'A policy with "true" as its rule lets anyone, even signed-out visitors, add, edit or delete rows. It is as open as having no RLS at all.',
    howToConfirm:
      'In the dashboard under Authentication > Policies, look for the policy named in the finding and check its USING and WITH CHECK expressions.',
    howToFix:
      'In a new migration, replace it with a policy that checks ownership, for example "using (auth.uid() = user_id)".',
    falsePositiveHint: `A table that really is meant to be written by anyone (a public guestbook) is rare; add rate limits and ${IGNORE_HINT.charAt(0).toLowerCase()}${IGNORE_HINT.slice(1)}`,
  },
  'supabase-self-escalation-policy': {
    title: 'Users can edit a role, plan or credits column on their own row',
    whyItMatters:
      'Row Level Security decides which rows a user can update, not which columns. If they may update their own row, they may be able to set role to admin or give themselves credits, with your public key and one request.',
    howToConfirm:
      'Signed in as a test user, update the column on your own row from the browser console and read the row back.',
    howToFix:
      'Revoke UPDATE on the table from authenticated and grant it for the safe columns only, or add a BEFORE UPDATE trigger that refuses changes to the protected ones, or move them to a table users cannot write.',
    falsePositiveHint: `A column that only sounds privileged (a "role" that is a job title, a "plan" that is free text) is fine, and so is a guard that was added in the dashboard. ${IGNORE_HINT}`,
  },
  'supabase-signed-in-write-policy': {
    title: 'Any signed-in user can change every row',
    whyItMatters:
      'Anyone can sign up, so "any signed-in user" means anyone. They can edit or delete other people’s rows.',
    howToConfirm: 'Sign in as a second test user and try to update a row that belongs to the first.',
    howToFix: 'Check ownership in the policy: "using (auth.uid() = user_id) with check (auth.uid() = user_id)".',
    falsePositiveHint: `A shared table that every member really should be able to edit (a team board) is fine. ${IGNORE_HINT}`,
  },
  'supabase-signed-in-read-policy': {
    title: 'Any signed-in user can read every row',
    whyItMatters: 'Anyone can sign up and then read every row, including other users’ private data.',
    howToConfirm:
      'Sign in as a second test user and query the table: if you see the first user’s rows, the data is open.',
    howToFix: 'Limit reads to the owner ("using (auth.uid() = user_id)"), or to members of the same team.',
    falsePositiveHint: `Data that every user is meant to see (a product catalogue, public posts) is fine. ${IGNORE_HINT}`,
  },
  'supabase-public-read-policy': {
    title: 'Anyone can read every row of a table that sounds personal',
    whyItMatters:
      'A "for select using (true)" policy lets anyone with your public anon key (which is in your website) read the whole table, even without signing in. If the rows belong to users (orders, messages, profiles), that is a data leak.',
    howToConfirm:
      'In a private browser window, signed out, query the table with the anon key (or open the REST URL /rest/v1/<table>?select=* with the apikey header): if rows come back, anyone can read them.',
    howToFix:
      'Replace the policy with one that limits reads to the owner ("to authenticated using (auth.uid() = user_id)"), or to members of the same team.',
    falsePositiveHint: `The warning comes from the table's name. If the table really is public (nothing in it belongs to a user), it is fine. ${IGNORE_HINT}`,
  },
  'supabase-public-bucket': {
    title: 'Public Supabase Storage bucket with private-sounding files',
    whyItMatters:
      'Files in a public bucket can be downloaded by anyone who has or guesses the URL. Invoices, IDs or uploads in it are exposed.',
    howToConfirm: 'In Storage, check whether the bucket is marked Public and what is stored in it.',
    howToFix: 'Make the bucket private and hand out signed URLs (createSignedUrl) that expire.',
    falsePositiveHint: `Avatars, product images and other files meant for everyone belong in a public bucket. ${IGNORE_HINT}`,
  },
  'supabase-storage-open-write': {
    title: 'Storage policy lets people upload, replace or delete files',
    whyItMatters:
      'Anyone it covers can overwrite or delete other people’s files, or fill your bucket (and your bill) with their own, including malware hosted on your domain.',
    howToConfirm:
      'Read the policy on storage.objects named in the finding: it checks the bucket but not who owns the file.',
    howToFix:
      'Add an ownership check, for example that the first folder of the path is the user’s id ((storage.foldername(name))[1] = auth.uid()::text).',
    falsePositiveHint: `An upload-only bucket for a public form can be intended; add size limits and a captcha. ${IGNORE_HINT}`,
  },
  'firebase-signed-in-rules': {
    title: 'Firebase rules let every signed-in user read or change everything',
    whyItMatters:
      'With open sign-up, "signed in" means anyone on the internet. A rule on /{document=**} that only checks request.auth != null covers every document, including other people’s.',
    howToConfirm:
      'In the Firebase console, open the Rules Playground and try another user’s document as a different signed-in user.',
    howToFix:
      'Write one rule per collection that compares request.auth.uid with the owner of the document, and deny the rest.',
    falsePositiveHint: `An internal tool where sign-up is closed and every account is trusted can be fine. ${IGNORE_HINT}`,
  },
  'firebase-open-rules': {
    title: 'Firebase rules let anyone read or write',
    whyItMatters:
      'Test-mode or open rules let anyone on the internet read and change all your data. Test mode also expires on a date, and then your app stops working for everyone.',
    howToConfirm:
      'In the Firebase console, open the Rules tab and use the Rules Playground with an unauthenticated request.',
    howToFix: 'Write rules that require request.auth and check that the document belongs to the user.',
    falsePositiveHint:
      'Rules files that are never deployed (an old copy) can be flagged. Check which file firebase.json points to.',
  },
  'convex-public-mutation': {
    title: 'Convex function anyone can call',
    whyItMatters:
      'Public Convex mutations and actions can be called by anyone with your deployment URL, without signing in.',
    howToConfirm: 'Look for ctx.auth.getUserIdentity() (or your auth helper) at the start of the function.',
    howToFix:
      'Check the identity at the start, or make the function internal (internalMutation) if only your backend calls it.',
    falsePositiveHint: `Functions meant for signed-out visitors (a contact form) are fine with a rate limit. ${IGNORE_HINT}`,
  },
  'appwrite-open-permission': {
    title: 'Appwrite permission for anyone',
    whyItMatters:
      'A permission granted to "any" or "guests" lets anyone use your public project id to change or delete documents without signing in.',
    howToConfirm: 'In the Appwrite console, open the collection’s Settings > Permissions and look for Any or Guests.',
    howToFix: 'Grant write permissions to Role.user(id) for the document’s owner instead.',
    falsePositiveHint: `Create-only permission for a public form can be intended; add a captcha. ${IGNORE_HINT}`,
  },
  'appwrite-signed-in-write': {
    title: 'Every signed-in Appwrite user can change data',
    whyItMatters: 'Anyone can create an account, so Role.users() means anyone can change or delete these documents.',
    howToConfirm: 'Sign in as a second test user and try to update the first user’s document.',
    howToFix: 'Give update and delete permission to Role.user(ownerId) per document.',
    falsePositiveHint: `Data shared by all members on purpose is fine. ${IGNORE_HINT}`,
  },
  'sqlite-on-serverless': {
    title: 'SQLite on serverless hosting',
    whyItMatters:
      'Serverless hosts (Vercel, Netlify) give each request a fresh, temporary disk. Data written to SQLite disappears, or each instance sees different data.',
    howToConfirm: 'Write a record in production, redeploy, and check whether it is still there.',
    howToFix: 'Use a hosted database (Postgres, Turso, PlanetScale, Supabase) instead of a local file.',
    falsePositiveHint:
      'Read-only SQLite files shipped with the app, or hosting with a persistent disk (a VPS, Fly volumes), are fine.',
  },
  'prisma-db-push': {
    title: 'prisma db push or --accept-data-loss in a deploy script',
    whyItMatters:
      'db push changes the production schema without migrations, and --accept-data-loss drops columns and their data without asking.',
    howToConfirm: 'Check which script your host runs on deploy (package.json scripts, build command).',
    howToFix: 'Use "prisma migrate dev" locally and "prisma migrate deploy" in production.',
    falsePositiveHint: 'db push in a script used only for local development or a throwaway preview database is fine.',
  },

  // ---------- access control ----------
  'server-action-no-auth': {
    title: 'Server Action changes data without checking who calls it',
    whyItMatters:
      'Server Actions are public endpoints: anyone can call them with any arguments, signed in or not, even if the button is hidden.',
    howToConfirm: 'Look for a session or user check at the start of the action, before the database write.',
    howToFix:
      'Get the user at the start (auth(), getServerSession, supabase.auth.getUser) and return an error if there is none or they may not do this.',
    falsePositiveHint: `Checks in a shared wrapper or a data layer the scanner can't see, or an action meant for visitors (a contact form), can be flagged. ${IGNORE_HINT}`,
  },
  'open-admin-endpoint': {
    title: 'Anyone can call a handler that uses your admin key',
    whyItMatters:
      'An admin client (the Supabase service role, auth.admin.*) skips every database rule. With no sign-in check, anyone can delete users or read everything.',
    howToConfirm: 'Call the URL with curl and no login. If it does its work, it is open.',
    howToFix:
      'Check who is calling before anything else, act only on that person’s records, or require a secret that only your server knows.',
    falsePositiveHint: `A gateway or private network in front of it can't be seen from the code. ${IGNORE_HINT}`,
  },
  'open-email-relay': {
    title: 'Anyone can send email from your domain',
    whyItMatters: 'Bots use an open mail route to send spam, which costs money and ruins your sending reputation.',
    howToConfirm: 'Call the route with curl and your own second address. If the mail arrives, anyone can do it.',
    howToFix:
      'Require sign-in and mail only that person, or add a captcha. A rate limit helps but is not enough alone.',
    falsePositiveHint: `A captcha or bot check set up at your host or gateway can't be seen from the code. ${IGNORE_HINT}`,
  },
  'weak-secret-value': {
    title: 'A secret set to a value anyone can guess',
    whyItMatters:
      'Values like "supersecretkey" or "changeme" are the first thing an attacker tries. If your app signs logins or sessions with one, they can forge a login as any user.',
    howToConfirm:
      'Look at the value in the file named in the finding and check whether production uses it or a real secret from your host.',
    howToFix:
      "Generate a long random value (openssl rand -base64 48), set it in your host's environment settings, read it from there, and stop the app at start-up if it is missing.",
    falsePositiveHint: `A Compose file that is only used for local development can be flagged. ${IGNORE_HINT}`,
  },
  'hardcoded-fallback-secret': {
    title: 'Secret written into the code',
    whyItMatters:
      'A value in the code, even as a fallback, is known to everyone who sees the code. With it they can forge logins.',
    howToConfirm: 'Look at the line: is there a quoted value after the name, or after "||", "??" or "or"?',
    howToFix: 'Read it only from the environment and fail at start-up when it is missing. Then use a new value.',
    falsePositiveHint: `A value used only for local development still ships with the code. ${IGNORE_HINT}`,
  },
  'api-list-no-auth': {
    title: 'Endpoint lists people to anyone',
    whyItMatters: 'Every user, subscriber or order can be downloaded by anyone who finds the URL.',
    howToConfirm: 'Open the URL in a private browser window, signed out, and see what comes back.',
    howToFix: 'Require a signed-in admin, or return only the records of the person who is signed in.',
    falsePositiveHint: `Middleware in another file, a gateway in front of the app, or records that are meant to be public can be flagged. ${IGNORE_HINT}`,
  },
  'api-write-no-auth': {
    title: 'API route changes data without checking who calls it',
    whyItMatters: 'Anyone who finds the URL can call it with curl and change or delete data, no account needed.',
    howToConfirm: 'Call the route without being signed in (for example with curl). If it succeeds, it is open.',
    howToFix:
      'Check the session at the start of the handler (or in middleware that really covers this route) and reject requests without one.',
    falsePositiveHint: `Middleware in another file, a gateway in front of the app, or a route meant to be public (webhooks, sign-up) can be flagged. ${IGNORE_HINT}`,
  },
  'missing-ownership-check': {
    title: 'Record loaded by id with no owner check (IDOR)',
    whyItMatters:
      'A signed-in user can change the id in the request and read or change someone else’s order, invoice or profile.',
    howToConfirm: 'Sign in as user A, take the id of user B’s record and request it. If you get it, it is open.',
    howToFix:
      'Filter by owner as well as id ("where id = ? and user_id = currentUser"), or compare the owner before returning or changing the record.',
    falsePositiveHint: `Ownership checked in a helper, an ORM extension or a database rule the scanner can't see, or data that is meant to be shared, can be flagged. ${IGNORE_HINT}`,
  },
  'user-metadata-role': {
    title: 'Role or plan read from user-editable metadata',
    whyItMatters:
      'Users can change their own Supabase user_metadata and Clerk unsafeMetadata from the browser, so anyone can make themselves an admin or a paying customer.',
    howToConfirm:
      'In the browser console, call supabase.auth.updateUser({ data: { role: "admin" } }) as a normal user and see if you get admin access.',
    howToFix:
      'Keep roles in app_metadata (Supabase) or publicMetadata (Clerk), which only the server can change, or in your own table.',
    falsePositiveHint: `Metadata that only drives cosmetic things (a theme, a display name) is fine. ${IGNORE_HINT}`,
  },
  'mass-assignment': {
    title: 'Whole request body saved to the database',
    whyItMatters:
      'A user can add fields the form never shows, such as role, isAdmin, credits or userId, and the server saves them.',
    howToConfirm: 'Send the same request with an extra field like "role": "admin" and check whether it was saved.',
    howToFix: 'Pick the allowed fields explicitly (or validate with a schema such as zod) before saving.',
    falsePositiveHint: `If the body is already validated against a strict schema elsewhere, it is fine. ${IGNORE_HINT}`,
  },
  'client-only-admin-check': {
    title: 'Admin check only in browser code',
    whyItMatters:
      'Anything in the browser can be changed with the developer tools. Hiding the admin page does not protect the API behind it.',
    howToConfirm: 'Call the admin API routes directly as a normal user. If they work, the check is only cosmetic.',
    howToFix: 'Check the role on the server, in every admin route or in middleware.',
    falsePositiveHint: `If every admin API route already checks the role on the server, the browser check is just for display. ${IGNORE_HINT}`,
  },
  'jwt-not-verified': {
    title: 'JWT decoded without verifying it',
    whyItMatters: 'Decoding is not verifying: anyone can write a token that says they are any user or an admin.',
    howToConfirm: 'Look for jwt.decode (or jwtDecode) used to decide who the user is, without jwt.verify.',
    howToFix: 'Use jwt.verify (or your auth library’s verify function) with your secret or public key.',
    falsePositiveHint: `Decoding only to show something (an expiry time) after the server has verified the token is fine. ${IGNORE_HINT}`,
  },
  'jwt-none-algorithm': {
    title: 'Tokens with no signature are accepted',
    whyItMatters: 'With the "none" algorithm, a token needs no signature, so anyone can sign in as any user.',
    howToConfirm: 'Look at the algorithms option of the verify call.',
    howToFix: 'Allow only the algorithm your tokens are signed with (HS256 or RS256).',
    falsePositiveHint: 'This is almost never intended outside a test.',
  },
  'jwt-no-expiry': {
    title: 'Login tokens that never expire',
    whyItMatters: 'A token with no expiry time, or one verified without checking it, keeps working after it leaks.',
    howToConfirm:
      'Look for an expiresIn or setExpirationTime where the token is signed, and for ignoreExpiration where it is verified.',
    howToFix: 'Sign tokens with a short expiry time, and leave the expiry check on when verifying.',
    falsePositiveHint: `A token that is meant to be permanent, such as an unsubscribe link, can stay as it is. ${IGNORE_HINT}`,
  },
  'supabase-getsession-server': {
    title: 'supabase.auth.getSession() trusted on the server',
    whyItMatters:
      'On the server, getSession reads the cookie without checking it, so a forged cookie passes as a signed-in user.',
    howToConfirm:
      'Look for getSession() in server code (middleware, route handlers, server components) used to allow access.',
    howToFix: 'Use supabase.auth.getUser() (or getClaims()) on the server, which checks the token with Supabase.',
    falsePositiveHint: `getSession used only to read display data, after getUser has run, is fine. ${IGNORE_HINT}`,
  },

  // ---------- payments ----------
  'webhook-missing-signature-fallback': {
    title: 'Webhook skips the signature check when no signature is sent',
    whyItMatters:
      'The sender chooses which headers to send. If a missing signature header means "use the body as it is", anyone can leave it out and your app acts on a made-up message.',
    howToConfirm:
      'On a test copy of the app, send the webhook URL a made-up event with no signature header. If it is accepted, the check can be skipped.',
    howToFix: 'Return a 400 response when the header is missing, and only use the event the signature check returns.',
    falsePositiveHint: `If something in front of the handler already refuses requests without a valid signature, this is safe. ${IGNORE_HINT}`,
  },
  'webhook-verify-fallback': {
    title: 'Webhook ignores a failed signature check',
    whyItMatters:
      'When the check fails, the code reads the body anyway, so anyone can send a made-up message to the webhook URL and your app acts on it.',
    howToConfirm:
      'Look at the catch (or except) block around the signature check: it parses the request body instead of refusing the request.',
    howToFix: 'Return a 400 response when the signature check fails, and only use the event the check returns.',
    falsePositiveHint: `A fallback that can only run on your own machine, behind a check this rule does not recognise, can be flagged. ${IGNORE_HINT}`,
  },
  ...webhookRules('Stripe', 'stripe'),
  ...webhookRules('Lemon Squeezy', 'lemonsqueezy'),
  ...webhookRules('Paddle', 'paddle'),
  'razorpay-unverified': {
    title: 'Razorpay payments not verified on the server',
    whyItMatters:
      'Without checking Razorpay’s signature on the server, someone can fake a successful payment from the browser and get your product free.',
    howToConfirm: 'Look for a server-side HMAC check of razorpay_order_id|razorpay_payment_id with your key secret.',
    howToFix: 'Verify razorpay_signature on the server (or use a verified webhook) before marking the order paid.',
    falsePositiveHint: `Verification in a backend that is not in this repository can be flagged. ${IGNORE_HINT}`,
  },

  // ---------- AI and API costs ----------
  'ai-in-browser': {
    title: 'Paid AI or SMS API called from the browser',
    whyItMatters:
      'For the call to work, the secret key has to be in the browser too, so anyone can copy it and run up your bill. Bots look for exactly this.',
    howToConfirm:
      'Open your site, look at the network tab: if requests go straight to api.openai.com (or similar) with your key, it is exposed.',
    howToFix: 'Move the call into a server route that checks the user and rate-limits, and rotate the key.',
    falsePositiveHint: `Calls through your own proxy URL, or a browser SDK with per-user keys, are fine. ${IGNORE_HINT}`,
  },
  'ai-endpoint-no-auth': {
    title: 'AI endpoint with no sign-in check',
    whyItMatters: 'Anyone can call your AI route in a loop, and every call is on your bill.',
    howToConfirm: 'Call the route with curl while signed out. If you get an AI answer, it is open.',
    howToFix: 'Require a signed-in user, and add a per-user rate limit and a spending cap with your provider.',
    falsePositiveHint: `A free public demo can be intended; then a strict rate limit and a provider spending cap are a must. ${IGNORE_HINT}`,
  },
  'no-rate-limit': {
    title: 'No rate limiting on AI features',
    whyItMatters:
      'One user or bot can send thousands of requests an hour, which can cost hundreds or thousands of dollars.',
    howToConfirm:
      'Look for a rate limiter (Upstash Ratelimit, express-rate-limit, a per-user counter) on the AI routes.',
    howToFix:
      'Add a per-user and per-IP limit on every route that calls a paid API, and set a monthly cap with the provider.',
    falsePositiveHint: `Limits at a gateway, a CDN or the provider level can't be seen in code. ${IGNORE_HINT}`,
  },

  // ---------- email ----------
  'email-test-sender': {
    title: 'Emails sent from the provider’s test address',
    whyItMatters:
      'Resend’s onboarding@resend.dev only delivers to your own address. Real users never get sign-up or receipt emails.',
    howToConfirm: 'Send an email to an address that is not yours and see whether it arrives.',
    howToFix: 'Verify your own domain with the email provider and send from an address on it.',
    falsePositiveHint: 'In local development the test sender is fine; make sure production uses your domain.',
  },
  'email-personal-gmail': {
    title: 'Personal Gmail used to send app email',
    whyItMatters:
      'Gmail limits how much you can send, and app email from a personal account lands in spam or gets the account locked.',
    howToConfirm: 'Look for smtp.gmail.com in the mail settings.',
    howToFix: 'Use a transactional email service (Resend, Postmark, SendGrid, SES) with your own domain.',
    falsePositiveHint: 'A tool that emails only you (an admin alert) can be fine.',
  },
  'email-domain-not-found': {
    title: 'Sender domain does not exist',
    whyItMatters: 'Email from a domain with no DNS records is rejected or lands in spam.',
    howToConfirm: 'Look up the domain (for example with "nslookup -type=ns yourdomain.com").',
    howToFix: 'Send from a domain you own and have set up with your email provider.',
    falsePositiveHint: 'A temporary DNS failure can cause this; run the check again.',
  },
  'email-no-spf': {
    title: 'No SPF record for the sender domain',
    whyItMatters:
      'Without SPF, mailbox providers can’t tell your email is really from you, so it goes to spam, and others can spoof your domain.',
    howToConfirm: 'Run "nslookup -type=txt yourdomain.com" and look for a record starting with v=spf1.',
    howToFix: 'Add the SPF record your email provider gives you.',
    falsePositiveHint: 'Some providers publish SPF on a bounce subdomain instead; the check knows the common ones.',
  },
  'email-no-dmarc': {
    title: 'No DMARC record for the sender domain',
    whyItMatters:
      'Gmail and Yahoo require DMARC for bulk senders; without it email lands in spam and your domain is easier to spoof.',
    howToConfirm: 'Run "nslookup -type=txt _dmarc.yourdomain.com".',
    howToFix:
      'Add a TXT record at _dmarc with at least "v=DMARC1; p=none; rua=mailto:you@yourdomain.com", then tighten it later.',
    falsePositiveHint: 'A temporary DNS failure can cause this; run the check again.',
  },

  // ---------- monitoring ----------
  'no-error-tracking': {
    title: 'No error tracking',
    whyItMatters:
      'When something breaks for users, nobody tells you. You find out from a refund request or a bad review, days later.',
    howToConfirm: 'Look for Sentry, PostHog, LogRocket, Bugsnag or similar in the dependencies.',
    howToFix: 'Add an error tracker (Sentry has a free tier) to the frontend and the server.',
    falsePositiveHint: 'Error tracking set up only in your hosting provider’s dashboard can’t be seen in code.',
  },
  'no-error-boundary': {
    title: 'No friendly error screen',
    whyItMatters: 'One crash in a component shows users a blank white page with no way back.',
    howToConfirm: 'Throw an error in a component on purpose and see what the page shows.',
    howToFix:
      'Add an error boundary (in Next.js, app/error.tsx and app/global-error.tsx) with a message and a way to retry.',
    falsePositiveHint: 'An error boundary from a library or a custom name may not be recognised.',
  },

  // ---------- legal ----------
  'no-privacy-policy': {
    title: 'No privacy policy',
    whyItMatters:
      'Collecting emails or using analytics without one breaks the GDPR and similar laws, and app stores and payment providers require one.',
    howToConfirm: 'Look for a /privacy page or a link to one in the footer.',
    howToFix:
      'Publish a privacy policy that says what you collect, why, which services get it, and how to get it deleted.',
    falsePositiveHint: 'A policy hosted elsewhere (Termly, Notion) and linked by a full URL may be missed.',
  },
  'no-terms': {
    title: 'No terms of service',
    whyItMatters:
      'Without terms you have no stated rules for refunds, abuse or liability, and payment providers ask for them.',
    howToConfirm: 'Look for a /terms page or a link to one.',
    howToFix: 'Publish terms of service and link them from the footer and the sign-up page.',
    falsePositiveHint: 'Terms hosted elsewhere and linked by a full URL may be missed.',
  },
  'no-refund-policy': {
    title: 'No refund or cancellation policy',
    whyItMatters:
      'Without a clear policy, unhappy customers go straight to a chargeback, which costs fees and can get your Stripe account reviewed.',
    howToConfirm: 'Look for a refund section in the terms or a /refund page.',
    howToFix: 'State how refunds and cancellations work and link it near the checkout.',
    falsePositiveHint: 'A refund section inside the terms page may not be recognised.',
  },
  'no-contact': {
    title: 'No contact page or email',
    whyItMatters: 'Users with a problem can’t reach you, so they complain publicly or dispute the charge.',
    howToConfirm: 'Look for a contact page, a support email or a chat widget.',
    howToFix: 'Add a contact email or form and link it in the footer.',
    falsePositiveHint: 'A chat widget loaded from a script tag may not be recognised.',
  },
  'no-account-deletion': {
    title: 'Users can’t delete their account',
    whyItMatters:
      'The GDPR gives users the right to have their data deleted, and the App Store requires in-app account deletion.',
    howToConfirm: 'Sign in and look for a delete-account option in the settings.',
    howToFix: 'Add a delete-account action that removes the user and their data (and cancels any subscription).',
    falsePositiveHint: 'Deletion handled by email request can satisfy the law for web apps, but not the App Store.',
  },

  // ---------- first impressions ----------
  'default-title': {
    title: 'Browser tab still shows the template title',
    whyItMatters:
      'A tab that says "Vite + React" tells every visitor the app is unfinished, and it is what search results show.',
    howToConfirm: 'Open the site and look at the tab title.',
    howToFix: 'Set the <title> (or the metadata title in Next.js) to your product name.',
    falsePositiveHint: 'If the title is set at runtime by your router, the template title only shows for a moment.',
  },
  'lovable-default-meta': {
    title: 'Lovable default meta tags',
    whyItMatters: 'Shared links show Lovable’s default description and image instead of your product.',
    howToConfirm: 'Paste your URL into a link preview tool or a chat app.',
    howToFix: 'Replace the description and og: tags in index.html with your own.',
    falsePositiveHint: 'None expected, unless the text is really yours.',
  },
  'default-favicon': {
    title: 'Site icon is still the framework logo',
    whyItMatters: 'The tab and bookmark show the Vite or Next.js logo instead of yours.',
    howToConfirm: 'Look at the browser tab icon.',
    howToFix: 'Replace the favicon file with your own icon.',
    falsePositiveHint: 'A file with the default name but your own image may be flagged.',
  },
  'no-description': {
    title: 'No page description',
    whyItMatters: 'Search engines and link previews make up a description from random page text.',
    howToConfirm: 'Look for <meta name="description"> in the page head.',
    howToFix: 'Add a one-sentence description of the product.',
    falsePositiveHint: 'A description set at runtime by a head manager may be missed.',
  },
  'no-social-preview': {
    title: 'No social preview image',
    whyItMatters: 'Links shared on X, LinkedIn or Slack show no image, so fewer people click them.',
    howToConfirm: 'Paste your URL into a link preview tool.',
    howToFix: 'Add og:image (and twitter:image) with a 1200x630 image.',
    falsePositiveHint: 'An image generated at runtime (Next.js opengraph-image) may not be recognised.',
  },
  'hardcoded-localhost': {
    title: 'App calls localhost',
    whyItMatters: 'In production, localhost is the visitor’s own computer, so the feature is broken for everyone.',
    howToConfirm: 'Open the live site with the network tab and look for requests to localhost.',
    howToFix: 'Read the API address from an environment variable, or use a relative path like /api/...',
    falsePositiveHint: 'Code that only runs in development (behind a NODE_ENV check) is fine.',
  },
  'mobile-placeholder-app-id': {
    title: 'Placeholder app id',
    whyItMatters:
      'App stores reject placeholder ids such as com.anonymous..., and the id can’t be changed after the first release.',
    howToConfirm: 'Check the bundle identifier (iOS) and package (Android) in the Expo config.',
    howToFix: 'Set a reverse-domain id you own, such as com.yourcompany.app, before the first upload.',
    falsePositiveHint: 'None expected for a store app.',
  },
  'android-cleartext-traffic': {
    title: 'Plain http allowed on Android',
    whyItMatters: 'Traffic over plain http can be read and changed by anyone on the same Wi-Fi.',
    howToConfirm: 'Look for usesCleartextTraffic="true" in the manifest or the Expo config.',
    howToFix: 'Remove it and use https everywhere; allow http only for development builds.',
    falsePositiveHint: 'A setting that only applies to debug builds is fine.',
  },
  'ios-arbitrary-loads': {
    title: 'NSAllowsArbitraryLoads on iOS',
    whyItMatters: 'It turns off iOS’s https requirement for every connection, and App Review asks you to justify it.',
    howToConfirm: 'Look in Info.plist or the Expo config under NSAppTransportSecurity.',
    howToFix: 'Remove it and use https, or allow a single domain with an exception.',
    falsePositiveHint: 'Exceptions limited to a local development host are fine.',
  },

  // ---------- live site scan ----------
  'live-exposed-env': {
    title: '.env file downloadable from the live site',
    whyItMatters: 'Anyone can download it and get every key and password in it.',
    howToConfirm: 'Open https://your-site/.env in a private window.',
    howToFix: 'Rotate every key in it, then make sure the file is not in the public or build folder.',
    falsePositiveHint: 'The content is checked before this is reported, so it is rarely wrong.',
  },
  'live-exposed-git': {
    title: '.git folder downloadable from the live site',
    whyItMatters: 'Anyone can rebuild your whole source code and its history, including any key ever committed.',
    howToConfirm: 'Open https://your-site/.git/HEAD in a private window.',
    howToFix: 'Stop deploying the .git folder, and rotate keys that were ever in the history.',
    falsePositiveHint: 'The content is checked before this is reported, so it is rarely wrong.',
  },
  'live-exposed-backup': {
    title: 'Database backup downloadable from the live site',
    whyItMatters: 'Anyone can download your users’ data.',
    howToConfirm: 'Open the path shown in a private window.',
    howToFix: 'Delete the file from the server and keep backups in private storage.',
    falsePositiveHint: 'The content is checked before this is reported, so it is rarely wrong.',
  },
  'live-source-maps': {
    title: 'Public source maps',
    whyItMatters:
      'They give anyone your original source code, comments included, which makes it easy to find weak spots.',
    howToConfirm: 'Open one of your JavaScript files with .map added to the URL.',
    howToFix: 'Turn off production source maps, or upload them to your error tracker without serving them.',
    falsePositiveHint: 'Open-source apps may publish them on purpose.',
  },
  'live-secret-in-bundle': {
    title: 'API key in the live JavaScript',
    whyItMatters: 'Every visitor downloads it, so anyone can copy the key and use your account.',
    howToConfirm: 'Search your site’s JavaScript (view source, or the Sources tab) for the start of the key.',
    howToFix: 'Rotate the key, move the code that uses it to the server and redeploy.',
    falsePositiveHint: 'Publishable keys are not reported; a test key may be.',
  },
  'live-supabase-service-role': {
    title: 'Supabase service_role key in the live site',
    whyItMatters: 'It skips every database rule, so anyone who copies it can read, change and delete all your data.',
    howToConfirm: 'Search the site’s JavaScript for a JWT and decode it: the role says service_role.',
    howToFix: 'Roll the key in Supabase now, and use only the anon key in the browser.',
    falsePositiveHint: 'None expected.',
  },
  'live-supabase-open-table': {
    title: 'Supabase table readable by anyone',
    whyItMatters: 'Anyone with your public anon key (it is in your page) can download the rows.',
    howToConfirm: 'In a private window, query the table with the anon key, or check RLS in the dashboard.',
    howToFix: 'Enable Row Level Security with owner-only read policies.',
    falsePositiveHint: 'Tables meant to be public (a product list) are fine.',
  },
  'live-no-https': {
    title: 'Site served over plain http',
    whyItMatters:
      'Logins and data can be read and changed by anyone on the same network, and browsers mark the site "Not secure".',
    howToConfirm: 'Open the site and look at the address bar.',
    howToFix: 'Turn on HTTPS at your host (usually one click) and redirect http to https.',
    falsePositiveHint: 'None expected for a public site.',
  },
  'live-http-no-redirect': {
    title: 'http does not redirect to https',
    whyItMatters: 'People who type the address without https stay on the insecure version.',
    howToConfirm: 'Open http://your-site and see whether it switches to https.',
    howToFix: 'Turn on the http-to-https redirect at your host.',
    falsePositiveHint: 'None expected.',
  },
  'live-missing-hsts': {
    title: 'No HSTS header',
    whyItMatters: 'Without it, a first visit over http can be intercepted before the redirect.',
    howToConfirm: 'Look for Strict-Transport-Security in the response headers.',
    howToFix: 'Send "Strict-Transport-Security: max-age=31536000; includeSubDomains".',
    falsePositiveHint: 'Some hosts add it only on the custom domain, not on preview URLs.',
  },
  'live-missing-csp': {
    title: 'No Content-Security-Policy',
    whyItMatters: 'A CSP limits what an injected script can do; without one, one XSS bug can steal sessions.',
    howToConfirm: 'Look for Content-Security-Policy in the response headers.',
    howToFix: 'Start with a report-only policy, then enforce it.',
    falsePositiveHint: 'A CSP set by a meta tag is not seen in headers.',
  },
  'live-missing-basic-headers': {
    title: 'Missing basic security headers',
    whyItMatters:
      'Without X-Content-Type-Options, frame protection and Referrer-Policy, your site can be framed for clickjacking and leaks full URLs to other sites.',
    howToConfirm: 'Look at the response headers in the network tab.',
    howToFix: 'Add the headers in your host or framework config (next.config headers, vercel.json, netlify.toml).',
    falsePositiveHint: 'None expected.',
  },
  'live-partly-read': {
    title: 'A file on your site was too large to read in full',
    whyItMatters:
      'The live scan reads only the start of each file (3 MB), so an API key further into a very large page or script would not be found, and "no API keys found" covers only the part that was read.',
    howToConfirm:
      'Open the named file (or your build output) and search it for keys such as sk_live_, sk-, or service_role.',
    howToFix: 'Search the whole file yourself; splitting very large bundles also makes them faster to load.',
    falsePositiveHint: 'This is a reminder, not a problem: nothing was found in the part that was read.',
  },
};

/** The three webhook rules every payment provider shares. */
function webhookRules(name: string, prefix: string): Record<string, RuleExplanation> {
  return {
    [`${prefix}-webhook-unverified`]: {
      title: `${name} webhook does not check the signature`,
      whyItMatters: `Anyone can send a fake "payment succeeded" message to your webhook URL and get your product free. ${name} signs every webhook; unchecked, the signature protects nothing.`,
      howToConfirm: `Look for the signature check (${name === 'Stripe' ? 'stripe.webhooks.constructEvent' : 'an HMAC of the raw body with your webhook secret'}) before the event is used.`,
      howToFix: `Verify the signature on the raw request body with your ${name} webhook secret, and reject the request if it fails.`,
      falsePositiveHint: `Verification in a shared helper in another file can be missed. ${IGNORE_HINT}`,
    },
    [`${prefix}-webhook-parsed-body`]: {
      title: `${name} webhook body parsed before the signature check`,
      whyItMatters:
        'The signature is over the exact raw bytes. Once the body is parsed and re-encoded, the check fails for real events, and people "fix" that by turning the check off.',
      howToConfirm: 'Look for express.json() (or req.json()) running before the signature check on the webhook route.',
      howToFix: 'Read the raw body (express.raw on that route, or req.text() in Next.js) and verify that.',
      falsePositiveHint: `A raw-body parser set up for this route in another file can be missed. ${IGNORE_HINT}`,
    },
    [`${prefix}-no-webhook`]: {
      title: `${name} used but no webhook`,
      whyItMatters:
        'Without a webhook, the app only learns about payments from the redirect page. Closed tabs, failed renewals, refunds and cancellations are missed, so people keep access they no longer pay for.',
      howToConfirm: `Check whether ${name} sends events to an endpoint in your app (in the ${name} dashboard, Webhooks).`,
      howToFix:
        'Add a webhook route that verifies the signature and updates the user on payment, renewal, failure, refund and cancellation.',
      falsePositiveHint: `A webhook handled by another service or repository can't be seen here. ${IGNORE_HINT}`,
    },
  };
}

/** Checklist-only ids: things to check by hand, never reported as findings, so they have no rule explanation. */
export const CHECKLIST_IDS = new Set([
  'server-actions-middleware-only',
  'test-other-users-data',
  'express-unresolved',
  'spending-limits',
  'twilio-geo',
  'supabase-rls-dashboard',
  'supabase-storage-dashboard',
  'supabase-public-read',
  'firebase-rules-console',
  'appwrite-permissions-console',
  'backups',
  'email-dns',
  'email-spf-return-path',
  'email-dkim',
  'supabase-smtp',
  'email-real-inbox',
  'not-found-page',
  'robots-sitemap',
  'phone-test',
  'store-review-account',
  'device-test',
  'cookie-consent',
  'store-crash-reports',
  'other-provider-webhooks',
  'separate-keys',
  'live-test-purchase',
  'failed-and-cancelled',
  'uptime-monitor',
  'know-your-logs',
  'store-listing',
  'store-privacy-labels',
  'clerk-production-instance',
]);

/** The explanation of a rule, or null for an unknown id. */
export function explainRule(ruleId: string): RuleExplanation | null {
  return RULE_EXPLANATIONS[ruleId] ?? null;
}
